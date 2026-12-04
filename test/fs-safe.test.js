'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  DEFAULT_MAX_CONFIG_BYTES,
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
} = require('../lib/fs-safe');

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dealmaker-fs-safe-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('lib/fs-safe', () => {
  describe('constants & isPlainObject', () => {
    it('exports DEFAULT_MAX_CONFIG_BYTES as 1 MiB', () => {
      assert.equal(DEFAULT_MAX_CONFIG_BYTES, 1024 * 1024);
    });

    it('identifies plain objects and rejects null, arrays, and primitives', () => {
      assert.equal(isPlainObject({}), true);
      assert.equal(isPlainObject({ a: 1 }), true);
      assert.equal(isPlainObject(Object.create(null)), true);
      assert.equal(isPlainObject(null), false);
      assert.equal(isPlainObject(undefined), false);
      assert.equal(isPlainObject([]), false);
      assert.equal(isPlainObject([1, 2]), false);
      assert.equal(isPlainObject('str'), false);
      assert.equal(isPlainObject(123), false);
      assert.equal(isPlainObject(true), false);
    });
  });

  describe('assertNotSymlinkIfExists', () => {
    it('returns Stats for regular files and directories, null for missing paths', () => {
      withTempDir((dir) => {
        const filePath = path.join(dir, 'regular.txt');
        const subDir = path.join(dir, 'subdir');
        fs.writeFileSync(filePath, 'ok', 'utf8');
        fs.mkdirSync(subDir);

        const fileStat = assertNotSymlinkIfExists(filePath, 'regular file');
        assert.ok(fileStat && fileStat.isFile());

        const dirStat = assertNotSymlinkIfExists(subDir, 'subdir');
        assert.ok(dirStat && dirStat.isDirectory());

        assert.equal(assertNotSymlinkIfExists(path.join(dir, 'missing.txt')), null);
      });
    });

    it('rejects live symlinks and dangling symlinks', () => {
      withTempDir((dir) => {
        const target = path.join(dir, 'target.txt');
        fs.writeFileSync(target, 'secret', 'utf8');

        const liveLink = path.join(dir, 'live-link');
        fs.symlinkSync(target, liveLink);
        assert.throws(() => assertNotSymlinkIfExists(liveLink, 'config'), /symlink/i);

        const danglingLink = path.join(dir, 'dangling-link');
        fs.symlinkSync(path.join(dir, 'does-not-exist'), danglingLink);
        assert.equal(fs.existsSync(danglingLink), false);
        assert.throws(() => assertNotSymlinkIfExists(danglingLink, 'dangling target'), /symlink/i);
      });
    });
  });

  describe('assertNoSymlinksInTree', () => {
    it('passes on clean nested trees and missing directories', () => {
      withTempDir((dir) => {
        const nested = path.join(dir, 'a', 'b', 'c');
        fs.mkdirSync(nested, { recursive: true });
        fs.writeFileSync(path.join(nested, 'ok.txt'), 'clean', 'utf8');

        const st = assertNoSymlinksInTree(dir, 'workspace');
        assert.ok(st && st.isDirectory());
        assert.equal(assertNoSymlinksInTree(path.join(dir, 'absent')), null);
      });
    });

    it('catches deeply nested symlinks (a/b/c/evil-link) and dangling symlinks', () => {
      withTempDir((dir) => {
        const outside = path.join(dir, 'outside.txt');
        fs.writeFileSync(outside, 'outside', 'utf8');

        const tree = path.join(dir, 'tree');
        const deep = path.join(tree, 'a', 'b', 'c');
        fs.mkdirSync(deep, { recursive: true });
        const evilLink = path.join(deep, 'evil-link');
        fs.symlinkSync(outside, evilLink);

        assert.throws(() => assertNoSymlinksInTree(tree, 'install dir'), /symlink/i);

        fs.unlinkSync(evilLink);
        const dangling = path.join(deep, 'dangling-evil');
        fs.symlinkSync(path.join(dir, 'nonexistent'), dangling);

        assert.throws(() => assertNoSymlinksInTree(tree, 'install dir'), /symlink/i);
      });
    });

    it('respects excludeNames when scanning', () => {
      withTempDir((dir) => {
        const tree = path.join(dir, 'tree');
        fs.mkdirSync(path.join(tree, 'ignored'), { recursive: true });
        fs.symlinkSync(path.join(dir, 'nonexistent'), path.join(tree, 'ignored', 'link'));

        assert.throws(() => assertNoSymlinksInTree(tree, 'tree'), /symlink/i);
        assert.doesNotThrow(() =>
          assertNoSymlinksInTree(tree, 'tree', { excludeNames: ['ignored'] })
        );
      });
    });
  });

  describe('assertNoSymlinksUnderRoot', () => {
    it('allows clean paths under boundaryDir even when boundaryDir is under /tmp on macOS', () => {
      const tmpParent = fs.existsSync('/tmp') ? '/tmp' : os.tmpdir();
      const boundary = fs.mkdtempSync(path.join(tmpParent, 'dealmaker-boundary-'));
      try {
        const nested = path.join(boundary, 'x', 'y');
        fs.mkdirSync(nested, { recursive: true });
        const file = path.join(nested, 'data.json');
        fs.writeFileSync(file, '{}', 'utf8');

        const st = assertNoSymlinksUnderRoot(file, boundary, 'config');
        assert.ok(st && st.isFile());

        // Non-existent path under clean boundary returns null
        assert.equal(
          assertNoSymlinksUnderRoot(path.join(boundary, 'x', 'future', 'new.json'), boundary),
          null
        );
      } finally {
        fs.rmSync(boundary, { recursive: true, force: true });
      }
    });

    it('rejects intermediate symlinks and paths escaping boundaryDir', () => {
      withTempDir((dir) => {
        const boundary = path.join(dir, 'root');
        const outside = path.join(dir, 'outside');
        fs.mkdirSync(boundary);
        fs.mkdirSync(outside);
        fs.symlinkSync(outside, path.join(boundary, 'escape'));

        assert.throws(
          () => assertNoSymlinksUnderRoot(path.join(boundary, 'escape', 'file.txt'), boundary),
          /symlink/i
        );
        assert.throws(
          () => assertNoSymlinksUnderRoot(path.join(boundary, '..', 'outside', 'file.txt'), boundary),
          /outside boundary/i
        );
        assert.throws(
          () => assertNoSymlinksUnderRoot(`${boundary}-evil`, boundary),
          /outside boundary/i
        );
      });
    });
  });

  describe('readBoundedRegularFileNoFollow & readBoundedFileIfExistsNoFollow', () => {
    it('reads valid regular files up to exact maxBytes including empty files', () => {
      withTempDir((dir) => {
        const file = path.join(dir, 'ok.txt');
        fs.writeFileSync(file, 'hello12345', 'utf8');
        assert.equal(readBoundedRegularFileNoFollow(file, 10, 'exact'), 'hello12345');

        const empty = path.join(dir, 'empty.txt');
        fs.writeFileSync(empty, '', 'utf8');
        assert.equal(readBoundedRegularFileNoFollow(empty, 10, 'empty'), '');
      });
    });

    it('rejects non-positive maxBytes, symlinks, dangling symlinks, oversized files, and directories', () => {
      withTempDir((dir) => {
        const file = path.join(dir, 'data.txt');
        fs.writeFileSync(file, '0123456789X', 'utf8'); // 11 bytes

        assert.throws(() => readBoundedRegularFileNoFollow(file, 0), /positive/i);
        assert.throws(() => readBoundedRegularFileNoFollow(file, -10), /positive/i);
        assert.throws(() => readBoundedRegularFileNoFollow(file, Number.NaN), /positive/i);
        assert.throws(() => readBoundedRegularFileNoFollow(file, 10, 'cfg'), /exceeds maximum size/i);

        // Multi-byte UTF-8 byte boundary check (4 bytes per emoji, 3 emojis = 12 bytes)
        const utf8File = path.join(dir, 'utf8.txt');
        fs.writeFileSync(utf8File, '😀😀😀', 'utf8');
        assert.throws(() => readBoundedRegularFileNoFollow(utf8File, 10), /exceeds maximum size/i);
        assert.equal(readBoundedRegularFileNoFollow(utf8File, 12), '😀😀😀');

        const liveLink = path.join(dir, 'link.txt');
        fs.symlinkSync(file, liveLink);
        assert.throws(() => readBoundedRegularFileNoFollow(liveLink, 1024), /symlink/i);

        const dangling = path.join(dir, 'dangling.txt');
        fs.symlinkSync(path.join(dir, 'missing-target'), dangling);
        assert.throws(() => readBoundedRegularFileNoFollow(dangling, 1024), /symlink/i);
        assert.throws(() => readBoundedFileIfExistsNoFollow(dangling, 1024), /symlink/i);

        const subDir = path.join(dir, 'subdir');
        fs.mkdirSync(subDir);
        assert.throws(() => readBoundedRegularFileNoFollow(subDir, 1024), /non-regular/i);
        assert.throws(() => readBoundedFileIfExistsNoFollow(subDir, 1024), /non-regular/i);
      });
    });

    it('returns null on ENOENT for readBoundedFileIfExistsNoFollow and throws ENOENT for strict reader', () => {
      withTempDir((dir) => {
        const missing = path.join(dir, 'absent.txt');
        assert.equal(readBoundedFileIfExistsNoFollow(missing, 1024), null);
        assert.throws(
          () => readBoundedRegularFileNoFollow(missing, 1024),
          (err) => err && err.code === 'ENOENT'
        );
      });
    });
  });

  describe('readJsonObjectNoFollow', () => {
    it('parses valid JSON objects and returns fallback when missing and allowMissing is true', () => {
      withTempDir((dir) => {
        const file = path.join(dir, 'state.json');
        fs.writeFileSync(file, JSON.stringify({ version: 1, ok: true }), 'utf8');
        assert.deepEqual(readJsonObjectNoFollow(file), { version: 1, ok: true });

        const missing = path.join(dir, 'missing.json');
        assert.equal(readJsonObjectNoFollow(missing), null);
        assert.deepEqual(readJsonObjectNoFollow(missing, { fallback: { empty: true } }), {
          empty: true,
        });
        assert.throws(
          () => readJsonObjectNoFollow(missing, { allowMissing: false }),
          (err) => err && err.code === 'ENOENT'
        );
      });
    });

    it('rejects corrupt JSON, arrays, primitives, null, symlinks, and oversized files without wiping', () => {
      withTempDir((dir) => {
        const corrupt = path.join(dir, 'corrupt.json');
        fs.writeFileSync(corrupt, '{bad json', 'utf8');
        assert.throws(() => readJsonObjectNoFollow(corrupt, { label: 'ledger' }), /Invalid JSON/i);
        assert.equal(fs.readFileSync(corrupt, 'utf8'), '{bad json');

        for (const [name, payload] of [
          ['array.json', '[]'],
          ['string.json', '"str"'],
          ['number.json', '123'],
          ['bool.json', 'true'],
          ['null.json', 'null'],
        ]) {
          const p = path.join(dir, name);
          fs.writeFileSync(p, payload, 'utf8');
          assert.throws(
            () => readJsonObjectNoFollow(p, { label: name }),
            /Expected JSON object/i,
            `should reject ${name}`
          );
          assert.equal(fs.readFileSync(p, 'utf8'), payload);
        }

        const valid = path.join(dir, 'valid.json');
        fs.writeFileSync(valid, '{"a":1}', 'utf8');
        const link = path.join(dir, 'link.json');
        fs.symlinkSync(valid, link);
        assert.throws(() => readJsonObjectNoFollow(link), /symlink/i);

        const dangling = path.join(dir, 'dangling.json');
        fs.symlinkSync(path.join(dir, 'nope.json'), dangling);
        assert.throws(() => readJsonObjectNoFollow(dangling, { allowMissing: true }), /symlink/i);

        const big = path.join(dir, 'big.json');
        fs.writeFileSync(big, JSON.stringify({ data: 'x'.repeat(200) }), 'utf8');
        assert.throws(
          () => readJsonObjectNoFollow(big, { maxBytes: 50 }),
          /exceeds maximum size/i
        );
      });
    });
  });

  describe('writeFileAtomic & writeJsonAtomic', () => {
    it('writes files atomically with exclusive temp creation, default 0o600 mode, and no leftover .tmp', () => {
      withTempDir((dir) => {
        const target = path.join(dir, 'nested', 'state.json');
        writeJsonAtomic(target, { deals: 3, active: true });

        assert.equal(
          fs.readFileSync(target, 'utf8'),
          `${JSON.stringify({ deals: 3, active: true }, null, 2)}\n`
        );
        if (process.platform !== 'win32') {
          const st = fs.lstatSync(target);
          assert.equal(st.mode & 0o777, 0o600);
        }

        const entries = fs.readdirSync(path.dirname(target));
        assert.deepEqual(entries, ['state.json']);

        // Overwrite existing file cleanly
        writeFileAtomic(target, '{"deals":4}\n');
        assert.equal(fs.readFileSync(target, 'utf8'), '{"deals":4}\n');
        assert.deepEqual(fs.readdirSync(path.dirname(target)), ['state.json']);
      });
    });

    it('uses crypto.randomBytes (not Math.random) and O_EXCL/O_NOFOLLOW', () => {
      const src = fs.readFileSync(path.resolve(__dirname, '../lib/fs-safe.js'), 'utf8');
      assert.equal(src.includes('Math.random'), false);
      assert.equal(src.includes('crypto.randomBytes'), true);
      assert.equal(src.includes('O_EXCL'), true);
      assert.equal(src.includes('O_NOFOLLOW'), true);
    });

    it('rejects live symlink, dangling symlink, and symlink parent directory without touching targets', () => {
      withTempDir((dir) => {
        const victim = path.join(dir, 'victim.txt');
        fs.writeFileSync(victim, 'original', 'utf8');

        const liveLink = path.join(dir, 'dest-link.txt');
        fs.symlinkSync(victim, liveLink);
        assert.throws(() => writeFileAtomic(liveLink, 'pwned'), /symlink/i);
        assert.equal(fs.readFileSync(victim, 'utf8'), 'original');

        const danglingLink = path.join(dir, 'dangling-dest.txt');
        fs.symlinkSync(path.join(dir, 'never-create.txt'), danglingLink);
        assert.throws(() => writeFileAtomic(danglingLink, 'pwned'), /symlink/i);
        assert.equal(fs.existsSync(path.join(dir, 'never-create.txt')), false);

        const realDir = path.join(dir, 'real-dir');
        fs.mkdirSync(realDir);
        const dirLink = path.join(dir, 'dir-link');
        fs.symlinkSync(realDir, dirLink);
        assert.throws(() => writeFileAtomic(path.join(dirLink, 'file.txt'), 'pwned'), /symlink/i);
        assert.deepEqual(fs.readdirSync(realDir), []);

        const leftoverTmps = fs.readdirSync(dir).filter((name) => name.endsWith('.tmp'));
        assert.deepEqual(leftoverTmps, []);
      });
    });

    it('leaves zero .tmp files when rename fails (target is an existing directory)', () => {
      withTempDir((dir) => {
        const dirTarget = path.join(dir, 'existing-dir');
        fs.mkdirSync(dirTarget);

        assert.throws(() => writeFileAtomic(dirTarget, 'cannot overwrite dir'));

        const entries = fs.readdirSync(dir);
        assert.deepEqual(entries, ['existing-dir']);
        assert.deepEqual(
          entries.filter((name) => name.endsWith('.tmp')),
          []
        );
      });
    });

    it('rejects non-serializable values in writeJsonAtomic', () => {
      withTempDir((dir) => {
        const target = path.join(dir, 'undef.json');
        assert.throws(() => writeJsonAtomic(target, undefined), /not JSON-serializable/i);
        assert.equal(fs.existsSync(target), false);
      });
    });
  });

  describe('appendLineNoFollow', () => {
    it('appends lines to regular files and rejects symlinks, dangling symlinks, and directories', () => {
      withTempDir((dir) => {
        const logPath = path.join(dir, 'logs', 'events.jsonl');
        appendLineNoFollow(logPath, '{"seq":1}\n');
        appendLineNoFollow(logPath, '{"seq":2}\n');
        assert.equal(fs.readFileSync(logPath, 'utf8'), '{"seq":1}\n{"seq":2}\n');

        const victim = path.join(dir, 'victim.jsonl');
        fs.writeFileSync(victim, 'keep\n', 'utf8');
        const link = path.join(dir, 'link.jsonl');
        fs.symlinkSync(victim, link);

        assert.throws(() => appendLineNoFollow(link, 'evil\n'), /symlink/i);
        assert.equal(fs.readFileSync(victim, 'utf8'), 'keep\n');

        const dangling = path.join(dir, 'dangling.jsonl');
        fs.symlinkSync(path.join(dir, 'should-not-exist.jsonl'), dangling);
        assert.throws(() => appendLineNoFollow(dangling, 'evil\n'), /symlink/i);
        assert.equal(fs.existsSync(path.join(dir, 'should-not-exist.jsonl')), false);

        const subDir = path.join(dir, 'a-dir');
        fs.mkdirSync(subDir);
        assert.throws(() => appendLineNoFollow(subDir, 'evil\n'));
      });
    });
  });

  describe('copyTreeSafe', () => {
    it('rejects nested destination symlinks (dest/sub/link -> outside) without touching outside target', () => {
      withTempDir((dir) => {
        const outsideDir = path.join(dir, 'outside');
        fs.mkdirSync(outsideDir);
        const outsideFile = path.join(outsideDir, 'precious.txt');
        fs.writeFileSync(outsideFile, 'untouched', 'utf8');

        const src = path.join(dir, 'src');
        fs.mkdirSync(path.join(src, 'sub'), { recursive: true });
        fs.writeFileSync(path.join(src, 'sub', 'file.txt'), 'new content', 'utf8');

        const dest = path.join(dir, 'dest');
        fs.mkdirSync(path.join(dest, 'sub'), { recursive: true });
        fs.symlinkSync(outsideDir, path.join(dest, 'sub', 'link'));

        assert.throws(() => copyTreeSafe(src, dest, { label: 'plugin' }), /symlink/i);
        assert.equal(fs.readFileSync(outsideFile, 'utf8'), 'untouched');
        assert.deepEqual(fs.readdirSync(outsideDir), ['precious.txt']);

        const leftovers = fs
          .readdirSync(dir)
          .filter((n) => n.startsWith('.dealmaker-stage-') || n.startsWith('.dealmaker-old-'));
        assert.deepEqual(leftovers, []);
      });
    });

    it('rejects source symlinks by default and skips them when rejectSourceSymlinks is false', () => {
      withTempDir((dir) => {
        const outside = path.join(dir, 'outside.txt');
        fs.writeFileSync(outside, 'secret', 'utf8');

        const src = path.join(dir, 'src');
        fs.mkdirSync(src);
        fs.writeFileSync(path.join(src, 'good.txt'), 'hello', 'utf8');
        fs.symlinkSync(outside, path.join(src, 'evil.txt'));

        const dest = path.join(dir, 'dest');
        assert.throws(() => copyTreeSafe(src, dest), /symlink/i);
        assert.equal(fs.existsSync(dest), false);

        copyTreeSafe(src, dest, { rejectSourceSymlinks: false });
        assert.equal(fs.readFileSync(path.join(dest, 'good.txt'), 'utf8'), 'hello');
        assert.equal(fs.existsSync(path.join(dest, 'evil.txt')), false);
      });
    });

    it('atomically replaces an existing directory with zero stage/old leftovers and respects excludeNames', () => {
      withTempDir((dir) => {
        const src = path.join(dir, 'src');
        fs.mkdirSync(path.join(src, 'bin'), { recursive: true });
        fs.mkdirSync(path.join(src, '.git'), { recursive: true });
        fs.writeFileSync(path.join(src, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8');
        fs.writeFileSync(path.join(src, 'readme.txt'), 'v2', 'utf8');
        const execSrc = path.join(src, 'bin', 'run.sh');
        fs.writeFileSync(execSrc, '#!/bin/sh\necho hi\n', { mode: 0o755 });

        const dest = path.join(dir, 'dest');
        fs.mkdirSync(dest);
        fs.writeFileSync(path.join(dest, 'stale.txt'), 'v1', 'utf8');

        copyTreeSafe(src, dest, { excludeNames: ['.git'] });

        assert.equal(fs.readFileSync(path.join(dest, 'readme.txt'), 'utf8'), 'v2');
        assert.equal(fs.existsSync(path.join(dest, 'stale.txt')), false);
        assert.equal(fs.existsSync(path.join(dest, '.git')), false);
        assert.equal(fs.readFileSync(path.join(dest, 'bin', 'run.sh'), 'utf8'), '#!/bin/sh\necho hi\n');

        if (process.platform !== 'win32') {
          const execMode = fs.lstatSync(path.join(dest, 'bin', 'run.sh')).mode & 0o777;
          assert.equal(Boolean(execMode & 0o111), true);
          const textMode = fs.lstatSync(path.join(dest, 'readme.txt')).mode & 0o777;
          assert.equal(Boolean(textMode & 0o111), false);
          const dirMode = fs.lstatSync(dest).mode & 0o777;
          assert.equal(dirMode, 0o755);
        }

        const leftovers = fs
          .readdirSync(dir)
          .filter((n) => n.startsWith('.dealmaker-stage-') || n.startsWith('.dealmaker-old-'));
        assert.deepEqual(leftovers, []);
      });
    });

    it('copies single regular and executable files preserving binary bytes and mode', () => {
      withTempDir((dir) => {
        const binSrc = path.join(dir, 'icon.bin');
        const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff]);
        fs.writeFileSync(binSrc, pngHeader, { mode: 0o644 });

        const binDest = path.join(dir, 'out', 'icon.bin');
        copyTreeSafe(binSrc, binDest);
        assert.deepEqual(fs.readFileSync(binDest), pngHeader);

        const cliSrc = path.join(dir, 'tool.sh');
        fs.writeFileSync(cliSrc, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
        const cliDest = path.join(dir, 'out', 'tool.sh');
        copyTreeSafe(cliSrc, cliDest);
        assert.equal(fs.readFileSync(cliDest, 'utf8'), '#!/bin/sh\nexit 0\n');

        if (process.platform !== 'win32') {
          assert.equal(Boolean(fs.lstatSync(cliDest).mode & 0o111), true);
          assert.equal(Boolean(fs.lstatSync(binDest).mode & 0o111), false);
        }
      });
    });

    it('rejects copying a directory into itself or a descendant', () => {
      withTempDir((dir) => {
        const src = path.join(dir, 'src');
        fs.mkdirSync(src);
        assert.throws(() => copyTreeSafe(src, src), /into itself/i);
        assert.throws(() => copyTreeSafe(src, path.join(src, 'sub')), /descendant/i);
      });
    });
  });

  describe('removePathSafe', () => {
    it('removes files, directories, and dangling symlinks while leaving symlink targets intact', () => {
      withTempDir((dir) => {
        const file = path.join(dir, 'a.txt');
        fs.writeFileSync(file, 'bye', 'utf8');
        assert.equal(removePathSafe(file), true);
        assert.equal(fs.existsSync(file), false);
        assert.equal(removePathSafe(file), false);

        const dangling = path.join(dir, 'dangling');
        fs.symlinkSync(path.join(dir, 'missing'), dangling);
        assert.equal(removePathSafe(dangling), true);
        assert.throws(() => fs.lstatSync(dangling), (err) => err && err.code === 'ENOENT');

        const protectedDir = path.join(dir, 'protected');
        fs.mkdirSync(protectedDir);
        fs.writeFileSync(path.join(protectedDir, 'keep.txt'), 'safe', 'utf8');
        const linkToDir = path.join(dir, 'link-to-protected');
        fs.symlinkSync(protectedDir, linkToDir);

        assert.throws(
          () => removePathSafe(linkToDir, { rejectSymlink: true }),
          /symlink/i
        );
        assert.equal(removePathSafe(linkToDir), true);
        assert.equal(fs.readFileSync(path.join(protectedDir, 'keep.txt'), 'utf8'), 'safe');
      });
    });

    it('rejects removal inside a symlink parent directory', () => {
      withTempDir((dir) => {
        const realDir = path.join(dir, 'real');
        fs.mkdirSync(realDir);
        const victim = path.join(realDir, 'keep.txt');
        fs.writeFileSync(victim, 'important', 'utf8');

        const linkParent = path.join(dir, 'link-parent');
        fs.symlinkSync(realDir, linkParent);

        assert.throws(() => removePathSafe(path.join(linkParent, 'keep.txt')), /symlink/i);
        assert.equal(fs.readFileSync(victim, 'utf8'), 'important');
      });
    });

    it('rejects boundaryDir itself, boundaryDir/., boundaryDir/.., and escaping paths while leaving boundary and parent untouched', () => {
      withTempDir((dir) => {
        const parentMarker = path.join(dir, 'parent-marker.txt');
        fs.writeFileSync(parentMarker, 'parent-safe', 'utf8');

        const boundary = path.join(dir, 'boundary');
        fs.mkdirSync(boundary);
        const boundaryMarker = path.join(boundary, 'boundary-marker.txt');
        fs.writeFileSync(boundaryMarker, 'boundary-safe', 'utf8');

        const sibling = path.join(dir, 'boundary-evil');
        fs.mkdirSync(sibling);
        const siblingMarker = path.join(sibling, 'sibling.txt');
        fs.writeFileSync(siblingMarker, 'sibling-safe', 'utf8');

        // Use explicit string concatenation in addition to path.join so raw '/..' and '/.'
        // segments are tested without path.join normalizing them away first.
        const rawDotDot = `${boundary}${path.sep}..`;
        const rawDot = `${boundary}${path.sep}.`;

        for (const badTarget of [
          path.join(boundary, '..'),
          rawDotDot,
          path.join(boundary, '.'),
          rawDot,
          boundary,
          sibling,
          path.join(boundary, '..', 'parent-marker.txt'),
        ]) {
          assert.throws(
            () => removePathSafe(badTarget, { boundaryDir: boundary, label: 'install entry' }),
            /boundary/i,
            `should reject ${badTarget}`
          );
        }

        // Verify boundary, parent, and sibling remain completely untouched
        assert.equal(fs.existsSync(boundary), true);
        assert.equal(fs.readFileSync(boundaryMarker, 'utf8'), 'boundary-safe');
        assert.equal(fs.readFileSync(parentMarker, 'utf8'), 'parent-safe');
        assert.equal(fs.readFileSync(siblingMarker, 'utf8'), 'sibling-safe');

        // Removing a legitimate child inside boundary still succeeds
        const child = path.join(boundary, 'removable.txt');
        fs.writeFileSync(child, 'bye', 'utf8');
        assert.equal(removePathSafe(child, { boundaryDir: boundary }), true);
        assert.equal(fs.existsSync(child), false);
        assert.equal(fs.readFileSync(boundaryMarker, 'utf8'), 'boundary-safe');

        // Rejects removing through an intermediate symlink inside boundary
        const escapeLink = path.join(boundary, 'escape-dir');
        fs.symlinkSync(sibling, escapeLink);
        assert.throws(
          () => removePathSafe(path.join(escapeLink, 'sibling.txt'), { boundaryDir: boundary }),
          /symlink/i
        );
        assert.equal(fs.readFileSync(siblingMarker, 'utf8'), 'sibling-safe');
      });
    });
  });
});
