'use strict';

// Shared zero-dependency filesystem safety primitives for DealMaker.
// Enforces fail-closed symlink rejection (O_NOFOLLOW + lstatSync), bounded reads,
// strict JSON object parsing, O_EXCL/O_NOFOLLOW atomic writes with guaranteed .tmp
// cleanup, safe atomic tree copies, and dangling-symlink-aware removals.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_MAX_CONFIG_BYTES = 1024 * 1024; // 1 MiB
const DEFAULT_MAX_COPY_FILE_BYTES = 100 * 1024 * 1024; // 100 MiB safety ceiling
const DEFAULT_MAX_COPY_TOTAL_BYTES = 512 * 1024 * 1024; // 512 MiB total copy safety ceiling
const DEFAULT_MAX_TREE_DEPTH = 64;
const DEFAULT_MAX_TREE_ENTRIES = 50000;
const READ_CHUNK_BYTES = 64 * 1024;
const O_NOFOLLOW = typeof fs.constants.O_NOFOLLOW === 'number' ? fs.constants.O_NOFOLLOW : 0;

function dirCycleKey(st, fallbackPath) {
  if (st && typeof st.ino === 'number' && Number.isFinite(st.ino) && st.ino !== 0) {
    return `${st.dev}:${st.ino}`;
  }
  if (st && typeof st.ino === 'bigint' && st.ino !== 0n) {
    return `${st.dev}:${st.ino}`;
  }
  return `path:${path.resolve(fallbackPath)}`;
}

/**
 * Returns true iff value is a non-null, non-array object.
 * @param {unknown} value
 * @returns {boolean}
 */
function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Validates that targetPath is a non-empty string.
 * @param {unknown} targetPath
 * @param {string} label
 */
function assertNonEmptyPath(targetPath, label) {
  if (typeof targetPath !== 'string' || targetPath.length === 0) {
    throw new Error(`Invalid ${label}: path must be a non-empty string`);
  }
}

/**
 * Inspects targetPath via lstatSync without following symlinks.
 * Returns null if targetPath does not exist (ENOENT).
 * Throws if targetPath is a symlink (including dangling symlinks) or on any non-ENOENT error.
 * @param {string} targetPath
 * @param {string} [label='path']
 * @returns {fs.Stats | null}
 */
function assertNotSymlinkIfExists(targetPath, label = 'path') {
  assertNonEmptyPath(targetPath, label);
  let st;
  try {
    st = fs.lstatSync(targetPath);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return null;
    }
    throw err;
  }
  if (st.isSymbolicLink()) {
    throw new Error(`Refusing to follow symlink for ${label}: ${targetPath}`);
  }
  return st;
}

/**
 * Verifies that dirPath (if it exists) is not a symlink and, if it is a directory,
 * recursively walks every entry via readdirSync({ withFileTypes: true }) + lstatSync
 * to reject any symlink at any depth.
 * @param {string} dirPath
 * @param {string} [label='directory']
 * @param {{ excludeNames?: string[] }} [opts]
 * @returns {fs.Stats | null}
 */
function assertNoSymlinksInTree(dirPath, label = 'directory', opts = {}) {
  const rootStat = assertNotSymlinkIfExists(dirPath, label);
  if (!rootStat || !rootStat.isDirectory()) {
    return rootStat;
  }

  const excludeSet = new Set(Array.isArray(opts.excludeNames) ? opts.excludeNames : []);
  const maxDepth =
    typeof opts.maxDepth === 'number' && Number.isFinite(opts.maxDepth) && opts.maxDepth > 0
      ? Math.floor(opts.maxDepth)
      : DEFAULT_MAX_TREE_DEPTH;
  const maxEntries =
    typeof opts.maxEntries === 'number' && Number.isFinite(opts.maxEntries) && opts.maxEntries > 0
      ? Math.floor(opts.maxEntries)
      : DEFAULT_MAX_TREE_ENTRIES;
  const deadlineMs =
    typeof opts.timeoutMs === 'number' && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
      ? Date.now() + Math.floor(opts.timeoutMs)
      : 0;

  const visitedDirs = new Set([dirCycleKey(rootStat, dirPath)]);
  const stack = [{ dir: dirPath, depth: 0 }];
  let entryCount = 0;

  while (stack.length > 0) {
    if (deadlineMs > 0 && Date.now() > deadlineMs) {
      throw new Error(`Timed out walking ${label}: ${dirPath}`);
    }
    const { dir: current, depth } = stack.pop();
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      if (excludeSet.has(entry.name)) {
        continue;
      }
      entryCount += 1;
      if (entryCount > maxEntries) {
        throw new Error(`Refusing oversized directory tree for ${label} (>${maxEntries} entries): ${dirPath}`);
      }
      const entryPath = path.join(current, entry.name);
      const st = fs.lstatSync(entryPath);
      if (entry.isSymbolicLink() || st.isSymbolicLink()) {
        throw new Error(`Refusing symlink inside ${label}: ${entryPath}`);
      }
      if (st.isDirectory()) {
        if (depth + 1 > maxDepth) {
          throw new Error(`Refusing excessively deep directory tree for ${label} (depth > ${maxDepth}): ${entryPath}`);
        }
        const key = dirCycleKey(st, entryPath);
        if (visitedDirs.has(key)) {
          throw new Error(`Refusing directory cycle inside ${label}: ${entryPath}`);
        }
        visitedDirs.add(key);
        stack.push({ dir: entryPath, depth: depth + 1 });
      }
    }
  }

  return rootStat;
}

/**
 * Walks path components from boundaryDir down to targetPath (inclusive), verifying
 * none is a symlink. Does not inspect OS-level symlinks above boundaryDir
 * (e.g., macOS /tmp -> /private/tmp).
 * Throws if targetPath resolves outside boundaryDir.
 * @param {string} targetPath
 * @param {string} boundaryDir
 * @param {string} [label='path']
 * @returns {fs.Stats | null}
 */
function assertNoSymlinksUnderRoot(targetPath, boundaryDir, label = 'path') {
  assertNonEmptyPath(targetPath, label);
  assertNonEmptyPath(boundaryDir, `${label} boundary directory`);

  const resolvedBoundary = path.resolve(boundaryDir);
  const resolvedTarget = path.resolve(targetPath);
  const rel = path.relative(resolvedBoundary, resolvedTarget);

  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(
      `Refusing ${label} outside boundary (${resolvedBoundary}): ${resolvedTarget}`
    );
  }

  const rootStat = assertNotSymlinkIfExists(resolvedBoundary, label);
  if (!rootStat || !rel) {
    return rootStat;
  }

  const parts = rel.split(path.sep).filter(Boolean);
  let current = resolvedBoundary;
  let lastStat = rootStat;

  for (const part of parts) {
    current = path.join(current, part);
    lastStat = assertNotSymlinkIfExists(current, label);
    if (!lastStat) {
      return null;
    }
  }

  return lastStat;
}

/**
 * Internal helper: reads a regular file without following symlinks, enforcing a byte cap.
 * Returns { buffer, stat }.
 * @param {string} filePath
 * @param {number} maxBytes
 * @param {string} label
 * @returns {{ buffer: Buffer, stat: fs.Stats }}
 */
function readBoundedRegularBufferNoFollow(filePath, maxBytes, label) {
  assertNonEmptyPath(filePath, label);
  if (typeof maxBytes !== 'number' || !Number.isFinite(maxBytes) || maxBytes <= 0) {
    throw new Error(`Invalid maxBytes for ${label}: must be a positive finite number`);
  }
  const limit = Math.floor(maxBytes);
  if (limit <= 0) {
    throw new Error(`Invalid maxBytes for ${label}: must be at least 1 byte`);
  }

  const lstat = fs.lstatSync(filePath);
  if (lstat.isSymbolicLink()) {
    throw new Error(`Refusing to read symlink for ${label}: ${filePath}`);
  }
  if (!lstat.isFile()) {
    throw new Error(`Refusing to read non-regular file for ${label}: ${filePath}`);
  }

  const fd = fs.openSync(filePath, fs.constants.O_RDONLY | O_NOFOLLOW);
  try {
    const fdStat = fs.fstatSync(fd);
    if (!fdStat.isFile()) {
      throw new Error(`Refusing to read non-regular file for ${label}: ${filePath}`);
    }
    if (fdStat.size > limit) {
      throw new Error(
        `${label} exceeds maximum size of ${limit} bytes (${fdStat.size} bytes): ${filePath}`
      );
    }

    const chunks = [];
    let totalRead = 0;
    const scratchSize = Math.min(READ_CHUNK_BYTES, limit + 1);
    const scratch = Buffer.allocUnsafe(scratchSize);

    while (true) {
      const remaining = limit + 1 - totalRead;
      const toRead = Math.min(scratch.length, remaining);
      const bytesRead = fs.readSync(fd, scratch, 0, toRead, null);
      if (bytesRead === 0) {
        break;
      }
      totalRead += bytesRead;
      if (totalRead > limit) {
        throw new Error(`${label} exceeds maximum size of ${limit} bytes: ${filePath}`);
      }
      chunks.push(Buffer.from(scratch.subarray(0, bytesRead)));
    }

    return {
      buffer: Buffer.concat(chunks, totalRead),
      stat: fdStat,
    };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Reads a regular UTF-8 file without following symlinks and enforcing a strict byte limit.
 * Throws ENOENT if the file does not exist.
 * @param {string} filePath
 * @param {number} [maxBytes=DEFAULT_MAX_CONFIG_BYTES]
 * @param {string} [label='file']
 * @returns {string}
 */
function readBoundedRegularFileNoFollow(
  filePath,
  maxBytes = DEFAULT_MAX_CONFIG_BYTES,
  label = 'file'
) {
  const { buffer } = readBoundedRegularBufferNoFollow(filePath, maxBytes, label);
  return buffer.toString('utf8');
}

/**
 * Reads a regular UTF-8 file without following symlinks, returning null ONLY on ENOENT.
 * Dangling symlinks, non-regular files, oversized files, and permission errors throw.
 * @param {string} filePath
 * @param {number} [maxBytes=DEFAULT_MAX_CONFIG_BYTES]
 * @param {string} [label='file']
 * @returns {string | null}
 */
function readBoundedFileIfExistsNoFollow(
  filePath,
  maxBytes = DEFAULT_MAX_CONFIG_BYTES,
  label = 'file'
) {
  try {
    return readBoundedRegularFileNoFollow(filePath, maxBytes, label);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return null;
    }
    throw err;
  }
}

/**
 * Reads and parses a JSON file as a plain object without following symlinks.
 * Rejects corrupt JSON, arrays, null, and primitives (never silently wipes or coerces).
 * @param {string} filePath
 * @param {{
 *   maxBytes?: number,
 *   label?: string,
 *   allowMissing?: boolean,
 *   fallback?: unknown,
 * }} [opts]
 * @returns {Record<string, unknown> | unknown}
 */
function readJsonObjectNoFollow(
  filePath,
  {
    maxBytes = DEFAULT_MAX_CONFIG_BYTES,
    label = 'JSON file',
    allowMissing = true,
    fallback = null,
  } = {}
) {
  const raw = allowMissing
    ? readBoundedFileIfExistsNoFollow(filePath, maxBytes, label)
    : readBoundedRegularFileNoFollow(filePath, maxBytes, label);

  if (raw === null) {
    return fallback;
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Invalid JSON in ${label} (${filePath}): ${err.message}`);
  }

  if (!isPlainObject(parsed)) {
    const kind = parsed === null ? 'null' : Array.isArray(parsed) ? 'array' : typeof parsed;
    throw new Error(`Expected JSON object in ${label} (${filePath}), got ${kind}`);
  }

  return parsed;
}

/**
 * Ensures the immediate parent directory exists (when ensureDir is true) and is not a symlink.
 * @param {string} dirPath
 * @param {boolean} ensureDir
 * @param {string} label
 */
function ensureSafeParentDir(dirPath, ensureDir, label) {
  const parentLabel = `${label} parent directory`;
  assertNotSymlinkIfExists(dirPath, parentLabel);
  if (ensureDir) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
  const dirStat = assertNotSymlinkIfExists(dirPath, parentLabel);
  if (dirStat && !dirStat.isDirectory()) {
    throw new Error(`Expected directory for ${parentLabel}: ${dirPath}`);
  }
}

/**
 * Writes full Buffer contents to an open file descriptor, handling short writes.
 * @param {number} fd
 * @param {Buffer} buf
 * @param {string} label
 * @param {string} targetPath
 */
function writeAllSync(fd, buf, label, targetPath) {
  let offset = 0;
  while (offset < buf.length) {
    const written = fs.writeSync(fd, buf, offset, buf.length - offset);
    if (written <= 0) {
      throw new Error(`Short write while writing ${label}: ${targetPath}`);
    }
    offset += written;
  }
}

/**
 * Atomically writes content to filePath using an exclusive sibling temp file
 * (O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW) with cryptographic randomness,
 * fsync, rename, and guaranteed temp file cleanup on any failure.
 * @param {string} filePath
 * @param {string | Buffer} content
 * @param {{
 *   mode?: number,
 *   encoding?: BufferEncoding,
 *   ensureDir?: boolean,
 *   label?: string,
 *   boundaryDir?: string,
 * }} [opts]
 */
function writeFileAtomic(
  filePath,
  content,
  { mode = 0o600, encoding = 'utf8', ensureDir = true, label = 'file', boundaryDir } = {}
) {
  assertNonEmptyPath(filePath, label);
  if (boundaryDir) {
    assertNoSymlinksUnderRoot(filePath, boundaryDir, label);
  }
  assertNotSymlinkIfExists(filePath, label);

  const dir = path.dirname(filePath);
  ensureSafeParentDir(dir, ensureDir, label);

  const nonce = crypto.randomBytes(6).toString('hex');
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${nonce}.tmp`);
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content), encoding);
  const openFlags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | O_NOFOLLOW;

  let fd = null;
  let tmpCreated = false;
  try {
    fd = fs.openSync(tmpPath, openFlags, mode);
    tmpCreated = true;
    writeAllSync(fd, buf, label, tmpPath);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;

    assertNotSymlinkIfExists(filePath, label);
    fs.renameSync(tmpPath, filePath);
    tmpCreated = false;
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close errors during cleanup
      }
    }
    if (tmpCreated) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // Ignore unlink errors during cleanup
      }
    }
    throw err;
  }
}

/**
 * Atomically serializes data as formatted JSON (2-space indent + trailing newline).
 * @param {string} filePath
 * @param {unknown} data
 * @param {{
 *   mode?: number,
 *   encoding?: BufferEncoding,
 *   ensureDir?: boolean,
 *   label?: string,
 *   boundaryDir?: string,
 * }} [opts]
 */
function writeJsonAtomic(filePath, data, opts = {}) {
  const serialized = JSON.stringify(data, null, 2);
  if (typeof serialized !== 'string') {
    throw new Error(
      `Cannot serialize ${opts.label || 'JSON file'} to JSON: value is not JSON-serializable`
    );
  }
  writeFileAtomic(filePath, `${serialized}\n`, opts);
}

/**
 * Appends a UTF-8 string or Buffer to filePath without following symlinks.
 * Verifies the opened descriptor is a regular file before writing.
 * @param {string} filePath
 * @param {string | Buffer} line
 * @param {{
 *   mode?: number,
 *   ensureDir?: boolean,
 *   label?: string,
 *   boundaryDir?: string,
 * }} [opts]
 */
function appendLineNoFollow(
  filePath,
  line,
  { mode = 0o600, ensureDir = true, label = 'file', boundaryDir } = {}
) {
  assertNonEmptyPath(filePath, label);
  if (boundaryDir) {
    assertNoSymlinksUnderRoot(filePath, boundaryDir, label);
  }
  assertNotSymlinkIfExists(filePath, label);

  const dir = path.dirname(filePath);
  ensureSafeParentDir(dir, ensureDir, label);

  const buf = Buffer.isBuffer(line) ? line : Buffer.from(String(line), 'utf8');
  const openFlags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_APPEND | O_NOFOLLOW;

  const fd = fs.openSync(filePath, openFlags, mode);
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) {
      throw new Error(`Refusing to append to non-regular file for ${label}: ${filePath}`);
    }
    writeAllSync(fd, buf, label, filePath);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Recursively copies regular files and directories from srcDir into stageDir
 * without following symlinks.
 * @param {string} srcDir
 * @param {string} stageDir
 * @param {{
 *   label: string,
 *   rejectSourceSymlinks: boolean,
 *   excludeSet: Set<string>,
 *   maxFileBytes: number,
 * }} ctx
 */
function copyDirIntoStage(srcDir, stageDir, ctx, depth = 0) {
  if (ctx.deadlineMs > 0 && Date.now() > ctx.deadlineMs) {
    throw new Error(`Timed out copying ${ctx.label}: ${srcDir}`);
  }
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    if (ctx.excludeSet.has(entry.name)) {
      continue;
    }
    ctx.entryCount += 1;
    if (ctx.entryCount > ctx.maxEntries) {
      throw new Error(`Refusing oversized copy for ${ctx.label} (>${ctx.maxEntries} entries): ${srcDir}`);
    }
    const entrySrc = path.join(srcDir, entry.name);
    const entryDst = path.join(stageDir, entry.name);
    const st = fs.lstatSync(entrySrc);

    if (entry.isSymbolicLink() || st.isSymbolicLink()) {
      if (ctx.rejectSourceSymlinks) {
        throw new Error(`Refusing to copy symlink in ${ctx.label} source: ${entrySrc}`);
      }
      continue;
    }

    if (st.isDirectory()) {
      if (depth + 1 > ctx.maxDepth) {
        throw new Error(`Refusing excessively deep copy for ${ctx.label} (depth > ${ctx.maxDepth}): ${entrySrc}`);
      }
      const key = dirCycleKey(st, entrySrc);
      if (ctx.visitedDirs.has(key)) {
        throw new Error(`Refusing directory cycle in ${ctx.label} source: ${entrySrc}`);
      }
      ctx.visitedDirs.add(key);
      fs.mkdirSync(entryDst, { mode: 0o755 });
      copyDirIntoStage(entrySrc, entryDst, ctx, depth + 1);
    } else if (st.isFile()) {
      const { buffer, stat: fdStat } = readBoundedRegularBufferNoFollow(
        entrySrc,
        ctx.maxFileBytes,
        `${ctx.label} source file`
      );
      ctx.totalBytes += buffer.length;
      if (ctx.totalBytes > ctx.maxTotalBytes) {
        throw new Error(
          `Refusing copy for ${ctx.label}: total size exceeds ${ctx.maxTotalBytes} bytes`
        );
      }
      const fileMode = fdStat.mode & 0o111 ? 0o755 : 0o644;
      const openFlags =
        fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | O_NOFOLLOW;
      const fd = fs.openSync(entryDst, openFlags, fileMode);
      try {
        writeAllSync(fd, buffer, ctx.label, entryDst);
      } finally {
        fs.closeSync(fd);
      }
    } else {
      throw new Error(`Refusing to copy non-regular entry for ${ctx.label}: ${entrySrc}`);
    }
  }
}

/**
 * Safely copies a regular file or directory tree from srcPath to destPath.
 * Rejects symlinks in destination (including deeply nested symlinks) before any mutation,
 * stages directory copies into an exclusive sibling temp dir and atomically swaps with
 * rollback and guaranteed cleanup on failure.
 * @param {string} srcPath
 * @param {string} destPath
 * @param {{
 *   label?: string,
 *   rejectSourceSymlinks?: boolean,
 *   excludeNames?: string[],
 *   maxFileBytes?: number,
 *   boundaryDir?: string,
 * }} [opts]
 */
function copyTreeSafe(
  srcPath,
  destPath,
  {
    label = 'copy target',
    rejectSourceSymlinks = true,
    excludeNames = [],
    maxFileBytes = DEFAULT_MAX_COPY_FILE_BYTES,
    maxTotalBytes = DEFAULT_MAX_COPY_TOTAL_BYTES,
    maxDepth = DEFAULT_MAX_TREE_DEPTH,
    maxEntries = DEFAULT_MAX_TREE_ENTRIES,
    timeoutMs = 0,
    boundaryDir,
  } = {}
) {
  assertNonEmptyPath(srcPath, `${label} source`);
  assertNonEmptyPath(destPath, label);

  if (boundaryDir) {
    assertNoSymlinksUnderRoot(destPath, boundaryDir, label);
  }

  const srcStat = fs.lstatSync(srcPath);
  if (srcStat.isSymbolicLink()) {
    if (rejectSourceSymlinks) {
      throw new Error(`Refusing to copy symlink source for ${label}: ${srcPath}`);
    }
    return;
  }

  const resolvedSrc = path.resolve(srcPath);
  const resolvedDest = path.resolve(destPath);
  const relDest = path.relative(resolvedSrc, resolvedDest);
  if (relDest === '' || (!relDest.startsWith(`..${path.sep}`) && relDest !== '..' && !path.isAbsolute(relDest))) {
    throw new Error(`Refusing to copy ${label} into itself or a descendant: ${destPath}`);
  }

  const destStat = assertNotSymlinkIfExists(destPath, label);
  if (destStat && destStat.isDirectory()) {
    assertNoSymlinksInTree(destPath, label);
  }

  const parentDir = path.dirname(destPath);
  ensureSafeParentDir(parentDir, true, label);

  if (srcStat.isFile()) {
    const { buffer, stat: fdStat } = readBoundedRegularBufferNoFollow(
      srcPath,
      maxFileBytes,
      `${label} source file`
    );
    const fileMode = fdStat.mode & 0o111 ? 0o755 : 0o644;
    writeFileAtomic(destPath, buffer, { mode: fileMode, ensureDir: false, label });
    return;
  }

  if (!srcStat.isDirectory()) {
    throw new Error(`Refusing to copy unsupported file type for ${label}: ${srcPath}`);
  }

  if (rejectSourceSymlinks) {
    assertNoSymlinksInTree(srcPath, `${label} source`, { excludeNames });
  }

  const excludeSet = new Set(Array.isArray(excludeNames) ? excludeNames : []);
  const stageDir = fs.mkdtempSync(path.join(parentDir, '.dealmaker-stage-'));
  let stageMoved = false;

  try {
    copyDirIntoStage(srcPath, stageDir, {
      label,
      rejectSourceSymlinks,
      excludeSet,
      maxFileBytes,
      maxTotalBytes:
        typeof maxTotalBytes === 'number' && Number.isFinite(maxTotalBytes) && maxTotalBytes > 0
          ? Math.floor(maxTotalBytes)
          : DEFAULT_MAX_COPY_TOTAL_BYTES,
      maxDepth:
        typeof maxDepth === 'number' && Number.isFinite(maxDepth) && maxDepth > 0
          ? Math.floor(maxDepth)
          : DEFAULT_MAX_TREE_DEPTH,
      maxEntries:
        typeof maxEntries === 'number' && Number.isFinite(maxEntries) && maxEntries > 0
          ? Math.floor(maxEntries)
          : DEFAULT_MAX_TREE_ENTRIES,
      deadlineMs:
        typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0
          ? Date.now() + Math.floor(timeoutMs)
          : 0,
      visitedDirs: new Set([dirCycleKey(srcStat, srcPath)]),
      entryCount: 0,
      totalBytes: 0,
    });

    // Normalize staged root directory mode from mkdtemp's 0o700 to standard 0o755 before swap.
    fs.chmodSync(stageDir, 0o755);

    const currentDestStat = assertNotSymlinkIfExists(destPath, label);
    if (currentDestStat) {
      if (currentDestStat.isDirectory()) {
        assertNoSymlinksInTree(destPath, label);
      }
      const backupPath = path.join(
        parentDir,
        `.dealmaker-old-${process.pid}-${crypto.randomBytes(6).toString('hex')}`
      );
      fs.renameSync(destPath, backupPath);
      try {
        fs.renameSync(stageDir, destPath);
        stageMoved = true;
      } catch (swapErr) {
        try {
          fs.renameSync(backupPath, destPath);
        } catch {
          // Best-effort rollback
        }
        throw swapErr;
      }
      fs.rmSync(backupPath, { recursive: true, force: true });
    } else {
      fs.renameSync(stageDir, destPath);
      stageMoved = true;
    }
  } catch (err) {
    if (!stageMoved) {
      try {
        fs.rmSync(stageDir, { recursive: true, force: true });
      } catch {
        // Ignore stage cleanup errors
      }
    }
    throw err;
  }
}

/**
 * Safely removes targetPath using lstatSync (handling dangling symlinks properly).
 * Checks that the parent directory is not a symlink.
 * If rejectSymlink is true, throws when targetPath (or any descendant when recursive) is a symlink.
 * Returns true if something was removed, false if targetPath did not exist.
 * @param {string} targetPath
 * @param {{
 *   label?: string,
 *   recursive?: boolean,
 *   rejectSymlink?: boolean,
 *   boundaryDir?: string,
 * }} [opts]
 * @returns {boolean}
 */
function removePathSafe(
  targetPath,
  { label = 'path', recursive = true, rejectSymlink = false, boundaryDir } = {}
) {
  assertNonEmptyPath(targetPath, label);
  const resolvedTarget = path.resolve(targetPath);

  if (boundaryDir !== undefined && boundaryDir !== null) {
    assertNonEmptyPath(boundaryDir, `${label} boundary directory`);
    const resolvedBoundary = path.resolve(boundaryDir);
    const rel = path.relative(resolvedBoundary, resolvedTarget);
    if (
      !rel ||
      rel === '.' ||
      rel === '..' ||
      rel.startsWith(`..${path.sep}`) ||
      path.isAbsolute(rel)
    ) {
      throw new Error(
        `Refusing to remove ${label} at or outside boundary (${resolvedBoundary}): ${resolvedTarget}`
      );
    }
    assertNoSymlinksUnderRoot(
      path.dirname(resolvedTarget),
      resolvedBoundary,
      `${label} parent dir`
    );
  }
  assertNotSymlinkIfExists(path.dirname(resolvedTarget), `${label} parent dir`);

  let st;
  try {
    st = fs.lstatSync(resolvedTarget);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return false;
    }
    throw err;
  }

  if (st.isSymbolicLink()) {
    if (rejectSymlink) {
      throw new Error(`Refusing to remove symlink for ${label}: ${resolvedTarget}`);
    }
    fs.unlinkSync(resolvedTarget);
    return true;
  }

  if (rejectSymlink && st.isDirectory() && recursive) {
    assertNoSymlinksInTree(resolvedTarget, label);
  }

  fs.rmSync(resolvedTarget, { recursive, force: true });
  return true;
}

module.exports = {
  DEFAULT_MAX_CONFIG_BYTES,
  DEFAULT_MAX_COPY_FILE_BYTES,
  DEFAULT_MAX_COPY_TOTAL_BYTES,
  DEFAULT_MAX_TREE_DEPTH,
  DEFAULT_MAX_TREE_ENTRIES,
  dirCycleKey,
  isPlainObject,
  assertNotSymlinkIfExists,
  assertNoSymlinksInTree,
  assertNoSymlinksUnderRoot,
  readBoundedRegularFileNoFollow,
  readBoundedFileIfExistsNoFollow,
  readJsonObjectNoFollow,
  writeFileAtomic,
  writeJsonAtomic,
  appendLineNoFollow,
  copyTreeSafe,
  removePathSafe,
};
