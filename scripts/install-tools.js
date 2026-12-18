#!/usr/bin/env node
'use strict';

// DealMaker Cross-Platform Local CLI Tool Installer (macOS / Linux / Windows).
// Explicit, user-invoked installer for optional local data, proposal-export,
// and standalone code-graph utilities (jq, duckdb, pandoc, typst, crew-graph).
// Never invoked automatically by hooks or engine commands.
//
// Option A Graph Ownership Handoff:
//   - Solo DealMaker mode: installs `crew-graph` from `openasocket/crew-graph`
//     (preferring SHA-256-verified prebuilt GitHub Release binaries, with
//     `cargo install --git https://github.com/openasocket/crew-graph.git --locked crew-graph` fallback).
//   - CrewFlashMob mode (`$CREW_CONFIG_DIR/graph-owner.json` has `owner: "crew-flashmob"`):
//     yields graph ownership cleanly to CrewFlashMob without overwriting or fighting over installs.
//
// Security invariants (TinFoil parity):
//   - shell: false everywhere (strict argv arrays, zero piped remote shell installers)
//   - scrubbed child environment stripping loader, shell, and git hijack keys + all DYLD_*
//   - SHA-256 verification against SHA256SUMS.txt for prebuilt GitHub Release binaries (HTTPS allowlist)
//   - fail-closed exit code 2 on unknown tools, unknown categories, or malformed options
//   - supports --check, --list, --dry-run, --category, --tools, --no-sudo, --json, --help
//   - optional headless Chrome / CDP PDF preview flags require --use-mock-keychain and --password-store=basic

const crypto = require('node:crypto');
const fs = require('node:fs');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { spawnSync } = require('node:child_process');
const {
  assertNotSymlinkIfExists,
  assertNoSymlinksUnderRoot,
  writeFileAtomic,
} = require('../lib/fs-safe');
const {
  findBinaryOnPath,
  resolveCrewConfigDir,
  readGraphOwnership,
  CREW_GRAPH_REPO_URL,
  CREW_GRAPH_RELEASE_BASE_URL,
  MIN_CREW_GRAPH_VERSION,
  FLASHMOB_OWNER,
} = require('../hooks/tooling');

const MAX_JSON_REPORT_BYTES = 8192;
const DEFAULT_TIMEOUT_MS = 300000;
const DEFAULT_HTTPS_TIMEOUT_MS = 30000;
const MAX_RELEASE_REDIRECTS = 5;
const MAX_CHECKSUMS_BYTES = 256 * 1024;
const MAX_RELEASE_ARCHIVE_BYTES = 16 * 1024 * 1024;
const MAX_RELEASE_BINARY_BYTES = 8 * 1024 * 1024;
const HEX_SHA256_RE = /^[a-fA-F0-9]{64}$/;
const SAFE_ASSET_NAME_RE = /^[A-Za-z0-9._-]+$/;
const VALID_CATEGORIES = Object.freeze(new Set(['data', 'export', 'graph', 'all']));

const ALLOWED_RELEASE_HOSTS = Object.freeze([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com',
]);
const ALLOWED_RELEASE_HOST_SET = new Set(ALLOWED_RELEASE_HOSTS);

const CREW_GRAPH_RELEASE_TARGETS = Object.freeze({
  'darwin:arm64': Object.freeze({
    target: 'aarch64-apple-darwin',
    archiveExt: '.tar.gz',
    archiveFormat: 'tar.gz',
    binaryName: 'crew-graph',
  }),
  'darwin:x64': Object.freeze({
    target: 'x86_64-apple-darwin',
    archiveExt: '.tar.gz',
    archiveFormat: 'tar.gz',
    binaryName: 'crew-graph',
  }),
  'linux:x64': Object.freeze({
    target: 'x86_64-unknown-linux-gnu',
    archiveExt: '.tar.gz',
    archiveFormat: 'tar.gz',
    binaryName: 'crew-graph',
  }),
  'linux:arm64': Object.freeze({
    target: 'aarch64-unknown-linux-gnu',
    archiveExt: '.tar.gz',
    archiveFormat: 'tar.gz',
    binaryName: 'crew-graph',
  }),
  'win32:x64': Object.freeze({
    target: 'x86_64-pc-windows-msvc',
    archiveExt: '.zip',
    archiveFormat: 'zip',
    binaryName: 'crew-graph.exe',
  }),
});

// Keys stripped from every child subprocess environment (case-insensitive).
// In addition, scrubChildEnv strips EVERY key starting with DYLD_, LD_, or BASH_FUNC_ (case-insensitive).
const SCRUBBED_ENV_KEYS = Object.freeze(new Set([
  'NODE_OPTIONS',
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'LD_AUDIT',
  'DYLD_INSERT_LIBRARIES',
  'DYLD_LIBRARY_PATH',
  'DYLD_FALLBACK_LIBRARY_PATH',
  'BASH_ENV',
  'ENV',
  'PROMPT_COMMAND',
  'GIT_SSH_COMMAND',
  'GIT_EXEC_PATH',
  'GIT_EXTERNAL_DIFF',
  'GIT_ASKPASS',
  'GIT_CONFIG_PARAMETERS',
  'RUBYOPT',
  'RUBYLIB',
  'RUSTC_WRAPPER',
  'CARGO_BUILD_RUSTC_WRAPPER',
  'PERL5OPT',
  'PYTHONSTARTUP',
  'ZDOTDIR',
]));

// Mandatory flags for any optional headless Chrome / CDP HTML-to-PDF preview invocation
// so Chromium never touches the host OS keychain or credential store.
const HEADLESS_CHROME_PDF_FLAGS = Object.freeze([
  '--headless=new',
  '--disable-gpu',
  '--no-first-run',
  '--no-default-browser-check',
  '--use-mock-keychain',
  '--password-store=basic',
]);

const TOOL_CATALOG = Object.freeze({
  jq: Object.freeze({
    id: 'jq',
    category: 'data',
    binaries: Object.freeze(['jq']),
    description: 'JSON filtering, transformation, and compact payload extraction',
    homepage: 'https://jqlang.org/download/',
  }),
  duckdb: Object.freeze({
    id: 'duckdb',
    category: 'data',
    binaries: Object.freeze(['duckdb']),
    description: 'Local SQL analytics over offline Parquet and JSONL datasets',
    homepage: 'https://duckdb.org/docs/installation/',
  }),
  pandoc: Object.freeze({
    id: 'pandoc',
    category: 'export',
    binaries: Object.freeze(['pandoc']),
    description: 'Local Markdown, HTML, DOCX, and PDF proposal export',
    homepage: 'https://pandoc.org/installing.html',
  }),
  typst: Object.freeze({
    id: 'typst',
    category: 'export',
    binaries: Object.freeze(['typst']),
    description: 'Deterministic local PDF proposal compilation',
    homepage: 'https://github.com/typst/typst',
  }),
  'crew-graph': Object.freeze({
    id: 'crew-graph',
    category: 'graph',
    binaries: Object.freeze(['crew-graph']),
    minVersion: MIN_CREW_GRAPH_VERSION,
    description: 'Standalone pure-Rust 25-language code-graph builder (AGPL-3.0-only) producing .crew/graph.json',
    homepage: CREW_GRAPH_REPO_URL,
  }),
});

// Strict argv-array install recipes per OS (shell: false, zero piped remote scripts).
// On Linux, system package managers carry needsRoot: true so --no-sudo cleanly skips
// them and falls back to user-space managers (brew, cargo) or manual guidance.
const TOOL_INSTALL_RECIPES = Object.freeze({
  jq: Object.freeze({
    homepage: TOOL_CATALOG.jq.homepage,
    darwin: Object.freeze([
      Object.freeze({ manager: 'brew', args: Object.freeze(['install', 'jq']), needsRoot: false }),
    ]),
    linux: Object.freeze([
      Object.freeze({ manager: 'apt', args: Object.freeze(['install', '-y', 'jq']), needsRoot: true }),
      Object.freeze({ manager: 'dnf', args: Object.freeze(['install', '-y', 'jq']), needsRoot: true }),
      Object.freeze({ manager: 'pacman', args: Object.freeze(['-S', '--noconfirm', 'jq']), needsRoot: true }),
      Object.freeze({ manager: 'brew', args: Object.freeze(['install', 'jq']), needsRoot: false }),
    ]),
    win32: Object.freeze([
      Object.freeze({
        manager: 'winget',
        args: Object.freeze(['install', '--id', 'jqlang.jq', '-e', '--accept-package-agreements', '--accept-source-agreements']),
        needsRoot: false,
      }),
      Object.freeze({ manager: 'scoop', args: Object.freeze(['install', 'jq']), needsRoot: false }),
      Object.freeze({ manager: 'choco', args: Object.freeze(['install', 'jq', '-y']), needsRoot: true }),
    ]),
  }),
  duckdb: Object.freeze({
    homepage: TOOL_CATALOG.duckdb.homepage,
    darwin: Object.freeze([
      Object.freeze({ manager: 'brew', args: Object.freeze(['install', 'duckdb']), needsRoot: false }),
    ]),
    linux: Object.freeze([
      Object.freeze({ manager: 'apt', args: Object.freeze(['install', '-y', 'duckdb']), needsRoot: true }),
      Object.freeze({ manager: 'dnf', args: Object.freeze(['install', '-y', 'duckdb']), needsRoot: true }),
      Object.freeze({ manager: 'pacman', args: Object.freeze(['-S', '--noconfirm', 'duckdb']), needsRoot: true }),
      Object.freeze({ manager: 'brew', args: Object.freeze(['install', 'duckdb']), needsRoot: false }),
    ]),
    win32: Object.freeze([
      Object.freeze({
        manager: 'winget',
        args: Object.freeze(['install', '--id', 'DuckDB.cli', '-e', '--accept-package-agreements', '--accept-source-agreements']),
        needsRoot: false,
      }),
      Object.freeze({ manager: 'scoop', args: Object.freeze(['install', 'duckdb']), needsRoot: false }),
      Object.freeze({ manager: 'choco', args: Object.freeze(['install', 'duckdb', '-y']), needsRoot: true }),
    ]),
  }),
  pandoc: Object.freeze({
    homepage: TOOL_CATALOG.pandoc.homepage,
    darwin: Object.freeze([
      Object.freeze({ manager: 'brew', args: Object.freeze(['install', 'pandoc']), needsRoot: false }),
    ]),
    linux: Object.freeze([
      Object.freeze({ manager: 'apt', args: Object.freeze(['install', '-y', 'pandoc']), needsRoot: true }),
      Object.freeze({ manager: 'dnf', args: Object.freeze(['install', '-y', 'pandoc']), needsRoot: true }),
      Object.freeze({ manager: 'pacman', args: Object.freeze(['-S', '--noconfirm', 'pandoc']), needsRoot: true }),
      Object.freeze({ manager: 'brew', args: Object.freeze(['install', 'pandoc']), needsRoot: false }),
    ]),
    win32: Object.freeze([
      Object.freeze({
        manager: 'winget',
        args: Object.freeze(['install', '--id', 'JohnMacFarlane.Pandoc', '-e', '--accept-package-agreements', '--accept-source-agreements']),
        needsRoot: false,
      }),
      Object.freeze({ manager: 'scoop', args: Object.freeze(['install', 'pandoc']), needsRoot: false }),
      Object.freeze({ manager: 'choco', args: Object.freeze(['install', 'pandoc', '-y']), needsRoot: true }),
    ]),
  }),
  typst: Object.freeze({
    homepage: TOOL_CATALOG.typst.homepage,
    darwin: Object.freeze([
      Object.freeze({ manager: 'brew', args: Object.freeze(['install', 'typst']), needsRoot: false }),
      Object.freeze({ manager: 'cargo', args: Object.freeze(['install', '--locked', 'typst-cli']), needsRoot: false }),
    ]),
    linux: Object.freeze([
      Object.freeze({ manager: 'pacman', args: Object.freeze(['-S', '--noconfirm', 'typst']), needsRoot: true }),
      Object.freeze({ manager: 'brew', args: Object.freeze(['install', 'typst']), needsRoot: false }),
      Object.freeze({ manager: 'cargo', args: Object.freeze(['install', '--locked', 'typst-cli']), needsRoot: false }),
    ]),
    win32: Object.freeze([
      Object.freeze({
        manager: 'winget',
        args: Object.freeze(['install', '--id', 'Typst.Typst', '-e', '--accept-package-agreements', '--accept-source-agreements']),
        needsRoot: false,
      }),
      Object.freeze({ manager: 'scoop', args: Object.freeze(['install', 'typst']), needsRoot: false }),
      Object.freeze({ manager: 'choco', args: Object.freeze(['install', 'typst', '-y']), needsRoot: true }),
      Object.freeze({ manager: 'cargo', args: Object.freeze(['install', '--locked', 'typst-cli']), needsRoot: false }),
    ]),
  }),
  'crew-graph': Object.freeze({
    homepage: CREW_GRAPH_REPO_URL,
    darwin: Object.freeze([
      Object.freeze({
        manager: 'github-release',
        args: Object.freeze(['download', 'openasocket/crew-graph', '--verify-sha256']),
        needsRoot: false,
        note: 'Downloads SHA-256-verified prebuilt crew-graph binary from https://github.com/openasocket/crew-graph/releases/latest/download/ into ~/.local/bin.',
      }),
      Object.freeze({
        manager: 'cargo',
        args: Object.freeze(['install', '--git', `${CREW_GRAPH_REPO_URL}.git`, '--locked', 'crew-graph']),
        needsRoot: false,
        note: 'Builds crew-graph (25 languages, zero C deps) from source into ~/.cargo/bin.',
      }),
    ]),
    linux: Object.freeze([
      Object.freeze({
        manager: 'github-release',
        args: Object.freeze(['download', 'openasocket/crew-graph', '--verify-sha256']),
        needsRoot: false,
        note: 'Downloads SHA-256-verified prebuilt crew-graph binary from https://github.com/openasocket/crew-graph/releases/latest/download/ into ~/.local/bin.',
      }),
      Object.freeze({
        manager: 'cargo',
        args: Object.freeze(['install', '--git', `${CREW_GRAPH_REPO_URL}.git`, '--locked', 'crew-graph']),
        needsRoot: false,
        note: 'Builds crew-graph (25 languages, zero C deps) from source into ~/.cargo/bin.',
      }),
    ]),
    win32: Object.freeze([
      Object.freeze({
        manager: 'github-release',
        args: Object.freeze(['download', 'openasocket/crew-graph', '--verify-sha256']),
        needsRoot: false,
        note: 'Downloads SHA-256-verified prebuilt crew-graph.exe from https://github.com/openasocket/crew-graph/releases/latest/download/ into %USERPROFILE%\\.local\\bin.',
      }),
      Object.freeze({
        manager: 'cargo',
        args: Object.freeze(['install', '--git', `${CREW_GRAPH_REPO_URL}.git`, '--locked', 'crew-graph']),
        needsRoot: false,
        note: 'Builds crew-graph (25 languages, zero C deps) from source into %USERPROFILE%\\.cargo\\bin.',
      }),
    ]),
  }),
});

const PACKAGE_MANAGER_BINARIES = Object.freeze({
  'github-release': Object.freeze(['node']),
  brew: Object.freeze(['brew']),
  apt: Object.freeze(['apt-get']),
  dnf: Object.freeze(['dnf']),
  pacman: Object.freeze(['pacman']),
  cargo: Object.freeze(['cargo']),
  winget: Object.freeze(['winget']),
  scoop: Object.freeze(['scoop']),
  choco: Object.freeze(['choco']),
  sudo: Object.freeze(['sudo']),
});

function makeUsageError(message) {
  const err = new Error(message);
  err.code = 'INVALID_USAGE';
  err.exitCode = 2;
  return err;
}

function scrubChildEnv(env = process.env) {
  const clean = {};
  if (!env || typeof env !== 'object') {
    return clean;
  }
  for (const [key, value] of Object.entries(env)) {
    const upper = String(key).toUpperCase();
    if (
      SCRUBBED_ENV_KEYS.has(upper) ||
      upper.startsWith('DYLD_') ||
      upper.startsWith('LD_') ||
      upper.startsWith('BASH_FUNC_')
    ) {
      continue;
    }
    clean[key] = value;
  }
  return clean;
}

function platformBasename(binPath, platform) {
  const raw = String(binPath || '');
  if (!raw) return '';
  return platform === 'win32'
    ? path.win32.basename(raw)
    : path.posix.basename(raw);
}

function isEnclaveMode(env = process.env, explicitEnclave) {
  if (explicitEnclave === true) return true;
  if (explicitEnclave === false) return false;
  return Boolean(env && String(env.CREW_ENCLAVE || '').trim() === '1');
}

function normalizePlatform(rawPlatform) {
  const p = String(rawPlatform || process.platform).trim().toLowerCase();
  if (p === 'darwin' || p === 'macos' || p === 'mac' || p === 'osx') return 'darwin';
  if (p === 'linux') return 'linux';
  if (p === 'win32' || p === 'windows' || p === 'win') return 'win32';
  throw makeUsageError(`Unsupported platform "${rawPlatform}". Expected darwin, linux, or win32.`);
}

function normalizeArch(rawArch) {
  const a = String(rawArch || process.arch).trim().toLowerCase();
  if (a === 'arm64' || a === 'aarch64') return 'arm64';
  if (a === 'x64' || a === 'x86_64' || a === 'amd64') return 'x64';
  return a || process.arch;
}

function getCrewGraphReleaseAsset(rawPlatform = process.platform, rawArch = process.arch) {
  const platform = normalizePlatform(rawPlatform);
  const arch = normalizeArch(rawArch);
  const key = `${platform}:${arch}`;
  const spec = Object.prototype.hasOwnProperty.call(CREW_GRAPH_RELEASE_TARGETS, key)
    ? CREW_GRAPH_RELEASE_TARGETS[key]
    : null;
  if (!spec) {
    return null;
  }
  const assetName = `crew-graph-${spec.target}${spec.archiveExt}`;
  const checksumsName = 'SHA256SUMS.txt';
  return Object.freeze({
    platform,
    arch,
    target: spec.target,
    binaryName: spec.binaryName,
    assetName,
    archiveFormat: spec.archiveFormat,
    checksumsName,
    downloadUrl: `${CREW_GRAPH_RELEASE_BASE_URL}/${assetName}`,
    checksumsUrl: `${CREW_GRAPH_RELEASE_BASE_URL}/${checksumsName}`,
  });
}

function parseSha256Sums(checksumsText, assetName) {
  if (typeof checksumsText !== 'string' || checksumsText.trim().length === 0) {
    throw new Error('Empty or invalid SHA256SUMS.txt content');
  }
  if (Buffer.byteLength(checksumsText, 'utf8') > MAX_CHECKSUMS_BYTES) {
    throw new Error(`Oversized SHA256SUMS.txt content (> ${MAX_CHECKSUMS_BYTES} bytes)`);
  }
  const targetAsset = String(assetName || '').trim();
  if (
    !targetAsset ||
    !SAFE_ASSET_NAME_RE.test(targetAsset) ||
    targetAsset.includes('..') ||
    targetAsset === '.'
  ) {
    throw new Error(`Invalid release asset name for SHA-256 lookup: "${String(assetName)}"`);
  }

  let matchedHash = null;
  for (const rawLine of checksumsText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.match(/^([a-fA-F0-9]{64})\s+\*?(\S+)$/);
    if (!parts) continue;
    const hash = parts[1].toLowerCase();
    const entryFile = parts[2].replace(/^\.\//, '');
    if (entryFile.includes('/') || entryFile.includes('\\') || entryFile.includes('..')) {
      continue;
    }
    if (entryFile === targetAsset) {
      if (matchedHash && matchedHash !== hash) {
        throw new Error(`Conflicting SHA-256 entries in SHA256SUMS.txt for ${targetAsset}`);
      }
      matchedHash = hash;
    }
  }

  if (!matchedHash) {
    throw new Error(`Missing SHA-256 entry in SHA256SUMS.txt for ${targetAsset}`);
  }
  return matchedHash;
}

function verifyBinarySha256(binaryData, expectedOrChecksums, assetName = null) {
  let buf;
  if (Buffer.isBuffer(binaryData)) {
    buf = binaryData;
  } else if (binaryData instanceof Uint8Array) {
    buf = Buffer.from(binaryData);
  } else {
    throw new Error('Invalid binary payload for SHA-256 verification: expected Buffer or Uint8Array');
  }
  if (buf.length === 0) {
    throw new Error('Refusing empty binary payload during SHA-256 verification');
  }

  let expectedHex = '';
  let resolvedAsset = typeof assetName === 'string' && assetName.trim() ? assetName.trim() : null;
  if (expectedOrChecksums && typeof expectedOrChecksums === 'object' && !Array.isArray(expectedOrChecksums)) {
    if (expectedOrChecksums.assetName && !resolvedAsset) {
      resolvedAsset = String(expectedOrChecksums.assetName).trim();
    }
    const sumsText = expectedOrChecksums.checksumsText ?? expectedOrChecksums.sha256Sums;
    if (sumsText !== undefined && sumsText !== null) {
      expectedHex = parseSha256Sums(String(sumsText), resolvedAsset);
    } else if (typeof expectedOrChecksums.expectedSha256 === 'string') {
      const candidate = expectedOrChecksums.expectedSha256.trim();
      if (!HEX_SHA256_RE.test(candidate)) {
        throw new Error('Invalid expected SHA-256 digest: expected 64 hex characters');
      }
      expectedHex = candidate.toLowerCase();
    } else {
      throw new Error('Missing expectedSha256 or checksumsText for SHA-256 verification');
    }
  } else if (typeof expectedOrChecksums === 'string') {
    const trimmed = expectedOrChecksums.trim();
    if (HEX_SHA256_RE.test(trimmed)) {
      expectedHex = trimmed.toLowerCase();
    } else if (resolvedAsset) {
      expectedHex = parseSha256Sums(expectedOrChecksums, resolvedAsset);
    } else {
      throw new Error('Invalid expected SHA-256 digest: expected 64 hex characters');
    }
  } else {
    throw new Error('Missing expected SHA-256 digest or SHA256SUMS.txt content');
  }

  const actualHex = crypto.createHash('sha256').update(buf).digest('hex').toLowerCase();
  const actualBuf = Buffer.from(actualHex, 'hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
    const label = resolvedAsset ? ` for ${resolvedAsset}` : '';
    throw new Error(`SHA-256 verification failed${label}: expected ${expectedHex}, got ${actualHex}`);
  }

  return {
    ok: true,
    sha256: actualHex,
    bytes: buf.length,
    ...(resolvedAsset ? { assetName: resolvedAsset } : {}),
  };
}

function readTarString(block, start, length) {
  const slice = block.subarray(start, start + length);
  const nulIdx = slice.indexOf(0);
  return (nulIdx === -1 ? slice : slice.subarray(0, nulIdx)).toString('utf8').trim();
}

function extractBinaryFromTarGz(archiveBuf, binaryName, maxBinaryBytes = MAX_RELEASE_BINARY_BYTES) {
  const maxTarBytes = Math.max(maxBinaryBytes + 1024 * 1024, 4 * 1024 * 1024);
  const tarBuf = zlib.gunzipSync(archiveBuf, { maxOutputLength: maxTarBytes });
  let offset = 0;

  while (offset + 512 <= tarBuf.length) {
    const header = tarBuf.subarray(offset, offset + 512);
    let allZero = true;
    for (let i = 0; i < 512; i += 1) {
      if (header[i] !== 0) {
        allZero = false;
        break;
      }
    }
    if (allZero) break;

    const name = readTarString(header, 0, 100);
    const prefix = readTarString(header, 345, 155);
    const fullName = (prefix ? `${prefix}/${name}` : name).replace(/\\/g, '/');
    const sizeRaw = readTarString(header, 124, 12);
    const size = sizeRaw ? parseInt(sizeRaw, 8) : 0;
    if (!Number.isFinite(size) || size < 0 || offset + 512 + size > tarBuf.length) {
      throw new Error('Malformed tar archive header in crew-graph release asset');
    }

    const typeByte = header[156];
    const isRegular = typeByte === 0 || typeByte === 0x30;
    const isSymlink = typeByte === 0x32 || typeByte === 0x31;
    const segments = fullName.split('/').filter(Boolean);
    if (segments.includes('..')) {
      throw new Error(`Refusing path-traversal tar entry: ${fullName}`);
    }
    const base = segments.length > 0 ? segments[segments.length - 1] : '';
    if (base === binaryName) {
      if (isSymlink || !isRegular) {
        throw new Error(`Refusing non-regular tar entry for ${binaryName}`);
      }
      if (size === 0 || size > maxBinaryBytes) {
        throw new Error(`Refusing invalid ${binaryName} binary size (${size} bytes)`);
      }
      return Buffer.from(tarBuf.subarray(offset + 512, offset + 512 + size));
    }

    const padded = Math.ceil(size / 512) * 512;
    offset += 512 + padded;
  }

  throw new Error(`Binary "${binaryName}" not found inside .tar.gz release archive`);
}

function extractBinaryFromZip(archiveBuf, binaryName, maxBinaryBytes = MAX_RELEASE_BINARY_BYTES) {
  if (archiveBuf.length < 22) {
    throw new Error('Malformed zip archive: too small');
  }
  const minEocdOffset = Math.max(0, archiveBuf.length - 65557);
  let eocdOffset = -1;
  for (let pos = archiveBuf.length - 22; pos >= minEocdOffset; pos -= 1) {
    if (archiveBuf.readUInt32LE(pos) === 0x06054b50) {
      eocdOffset = pos;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('Malformed zip archive: End of Central Directory not found');
  }

  const totalEntries = archiveBuf.readUInt16LE(eocdOffset + 10);
  const cdSize = archiveBuf.readUInt32LE(eocdOffset + 12);
  const cdOffset = archiveBuf.readUInt32LE(eocdOffset + 16);
  if (cdOffset + cdSize > archiveBuf.length) {
    throw new Error('Malformed zip archive: Central Directory out of bounds');
  }

  let ptr = cdOffset;
  for (let i = 0; i < totalEntries; i += 1) {
    if (ptr + 46 > archiveBuf.length || archiveBuf.readUInt32LE(ptr) !== 0x02014b4d) {
      throw new Error('Malformed zip archive: invalid Central Directory entry');
    }
    const method = archiveBuf.readUInt16LE(ptr + 10);
    const compSize = archiveBuf.readUInt32LE(ptr + 20);
    const uncompSize = archiveBuf.readUInt32LE(ptr + 24);
    const nameLen = archiveBuf.readUInt16LE(ptr + 28);
    const extraLen = archiveBuf.readUInt16LE(ptr + 30);
    const commentLen = archiveBuf.readUInt16LE(ptr + 32);
    const externalAttrs = archiveBuf.readUInt32LE(ptr + 38);
    const localHeaderOffset = archiveBuf.readUInt32LE(ptr + 42);

    if (ptr + 46 + nameLen + extraLen + commentLen > archiveBuf.length) {
      throw new Error('Malformed zip archive: truncated entry metadata');
    }
    const entryName = archiveBuf.subarray(ptr + 46, ptr + 46 + nameLen).toString('utf8').replace(/\\/g, '/');
    ptr += 46 + nameLen + extraLen + commentLen;

    const segments = entryName.split('/').filter(Boolean);
    if (segments.includes('..')) {
      throw new Error(`Refusing path-traversal zip entry: ${entryName}`);
    }
    const base = segments.length > 0 ? segments[segments.length - 1] : '';
    if (base !== binaryName || entryName.endsWith('/')) continue;

    const unixFileType = (externalAttrs >>> 16) & 0o170000;
    if (unixFileType === 0o120000) {
      throw new Error(`Refusing symlink zip entry for ${binaryName}`);
    }
    if (uncompSize === 0 || uncompSize > maxBinaryBytes) {
      throw new Error(`Refusing invalid ${binaryName} binary size (${uncompSize} bytes)`);
    }
    if (localHeaderOffset + 30 > archiveBuf.length || archiveBuf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error('Malformed zip archive: invalid Local File Header');
    }
    const localNameLen = archiveBuf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = archiveBuf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > archiveBuf.length) {
      throw new Error('Malformed zip archive: compressed data out of bounds');
    }
    const rawData = archiveBuf.subarray(dataStart, dataEnd);
    let extracted;
    if (method === 0) {
      extracted = Buffer.from(rawData);
    } else if (method === 8) {
      extracted = zlib.inflateRawSync(rawData, { maxOutputLength: maxBinaryBytes });
    } else {
      throw new Error(`Unsupported zip compression method ${method} for ${binaryName}`);
    }
    if (extracted.length !== uncompSize) {
      throw new Error(`Zip size mismatch for ${binaryName}: expected ${uncompSize}, got ${extracted.length}`);
    }
    return extracted;
  }

  throw new Error(`Binary "${binaryName}" not found inside .zip release archive`);
}

function extractReleaseBinary(assetBuffer, releaseAsset, options = {}) {
  if (!Buffer.isBuffer(assetBuffer) || assetBuffer.length === 0) {
    throw new Error('Invalid or empty release asset buffer');
  }
  const maxBinaryBytes = Number(options.maxBinaryBytes) > 0 ? Number(options.maxBinaryBytes) : MAX_RELEASE_BINARY_BYTES;
  const assetName = String((releaseAsset && releaseAsset.assetName) || '');
  const binaryName = String((releaseAsset && releaseAsset.binaryName) || 'crew-graph');

  if (assetName.endsWith('.tar.gz') || assetName.endsWith('.tgz')) {
    return extractBinaryFromTarGz(assetBuffer, binaryName, maxBinaryBytes);
  }
  if (assetName.endsWith('.zip')) {
    return extractBinaryFromZip(assetBuffer, binaryName, maxBinaryBytes);
  }
  if (assetBuffer.length > maxBinaryBytes) {
    throw new Error(`Refusing oversized release binary (${assetBuffer.length} > ${maxBinaryBytes} bytes)`);
  }
  return Buffer.from(assetBuffer);
}

function validateReleaseHttpsUrl(rawUrl, allowedHosts = ALLOWED_RELEASE_HOST_SET) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || ''));
  } catch {
    throw new Error(`Invalid release download URL: ${String(rawUrl)}`);
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`Refusing non-HTTPS release URL: ${parsed.protocol}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('Refusing release URL containing embedded credentials');
  }
  const host = parsed.hostname.toLowerCase();
  if (!allowedHosts.has(host)) {
    throw new Error(`Refusing untrusted release host "${host}"`);
  }
  return parsed;
}

function fetchHttpsBufferAsync(rawUrl, options = {}) {
  if (options.enclave === true) {
    return Promise.reject(new Error('Refusing network release download in --enclave offline mode'));
  }
  const maxBytes = Number(options.maxBytes) > 0 ? Number(options.maxBytes) : MAX_RELEASE_ARCHIVE_BYTES;
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : DEFAULT_HTTPS_TIMEOUT_MS;
  const maxRedirects = Number.isInteger(options.maxRedirects) ? options.maxRedirects : MAX_RELEASE_REDIRECTS;
  const allowedHosts = options.allowedHosts instanceof Set
    ? options.allowedHosts
    : ALLOWED_RELEASE_HOST_SET;
  const httpsGet = options.httpsGetFn || https.get;

  return new Promise((resolve, reject) => {
    const step = (targetUrl, redirectsRemaining) => {
      let parsedUrl;
      try {
        parsedUrl = validateReleaseHttpsUrl(targetUrl, allowedHosts);
      } catch (err) {
        reject(err);
        return;
      }

      let settled = false;
      const finishErr = (err) => {
        if (settled) return;
        settled = true;
        reject(err);
      };
      const finishOk = (buf) => {
        if (settled) return;
        settled = true;
        resolve(buf);
      };

      const req = httpsGet(
        parsedUrl,
        {
          headers: {
            'User-Agent': 'dealmaker-install-tools',
            Accept: 'application/octet-stream, text/plain, */*',
          },
          rejectUnauthorized: true,
          timeout: timeoutMs,
        },
        (res) => {
          const status = Number(res.statusCode || 0);
          if (status >= 300 && status < 400) {
            res.resume();
            if (redirectsRemaining <= 0) {
              finishErr(new Error(`Redirect error: exceeded maximum ${maxRedirects} redirects`));
              return;
            }
            const location = res.headers && res.headers.location;
            if (typeof location !== 'string' || !location.trim()) {
              finishErr(new Error(`Redirect error: HTTP ${status} missing Location header`));
              return;
            }
            let nextUrl;
            try {
              nextUrl = new URL(location, parsedUrl).toString();
              validateReleaseHttpsUrl(nextUrl, allowedHosts);
            } catch (redirectErr) {
              finishErr(new Error(`Redirect error: ${redirectErr.message}`));
              return;
            }
            step(nextUrl, redirectsRemaining - 1);
            return;
          }

          if (status < 200 || status >= 300) {
            res.resume();
            finishErr(new Error(`HTTP ${status} downloading release asset from ${parsedUrl.hostname}`));
            return;
          }

          const chunks = [];
          let totalBytes = 0;
          res.on('data', (chunk) => {
            totalBytes += chunk.length;
            if (totalBytes > maxBytes) {
              req.destroy();
              finishErr(new Error(`Release download exceeded maximum size of ${maxBytes} bytes`));
              return;
            }
            chunks.push(chunk);
          });
          res.on('end', () => finishOk(Buffer.concat(chunks, totalBytes)));
          res.on('error', (err) => finishErr(err));
        }
      );

      req.on('timeout', () => {
        req.destroy();
        finishErr(new Error(`Timed out downloading release asset after ${timeoutMs}ms`));
      });
      req.on('error', (err) => finishErr(err));
    };

    step(rawUrl, maxRedirects);
  });
}

function resolveCrewGraphInstallDir(env = process.env) {
  const home = path.resolve(getHomeDir(env));
  const installDir = path.join(home, '.local', 'bin');
  assertNoSymlinksUnderRoot(installDir, home, 'crew-graph install dir');
  const existing = assertNotSymlinkIfExists(installDir, 'crew-graph install dir');
  if (existing && !existing.isDirectory()) {
    throw new Error(`Refusing non-directory crew-graph install path: ${installDir}`);
  }
  return { home, installDir };
}

async function installCrewGraphFromReleaseAsync(options = {}) {
  const env = options.env && typeof options.env === 'object' ? options.env : process.env;
  const platform = normalizePlatform(options.platform || process.platform);
  const arch = normalizeArch(options.arch || process.arch);
  const enclave = isEnclaveMode(env, options.enclave);
  if (enclave) {
    throw new Error('Refusing network release download in --enclave offline mode');
  }

  const asset = getCrewGraphReleaseAsset(platform, arch);
  if (!asset) {
    throw new Error(`No prebuilt crew-graph release asset defined for ${platform}/${arch}`);
  }

  const fetchBuf = typeof options.fetchBufferFn === 'function'
    ? options.fetchBufferFn
    : (url, opts) => fetchHttpsBufferAsync(url, { ...opts, enclave, httpsGetFn: options.httpsGetFn });

  const checksumsBuf = await fetchBuf(asset.checksumsUrl, { maxBytes: MAX_CHECKSUMS_BYTES });
  const checksumsText = Buffer.isBuffer(checksumsBuf) ? checksumsBuf.toString('utf8') : String(checksumsBuf || '');
  const archiveBuf = await fetchBuf(asset.downloadUrl, { maxBytes: MAX_RELEASE_ARCHIVE_BYTES });
  const verification = verifyBinarySha256(archiveBuf, checksumsText, asset.assetName);
  const binaryBuf = extractReleaseBinary(archiveBuf, asset);

  const { home, installDir } = options.installDir
    ? { home: path.dirname(path.resolve(options.installDir)), installDir: path.resolve(options.installDir) }
    : resolveCrewGraphInstallDir(env);
  const destPath = path.join(installDir, asset.binaryName);
  writeFileAtomic(destPath, binaryBuf, {
    mode: 0o755,
    ensureDir: true,
    label: 'crew-graph binary',
    boundaryDir: home,
  });

  return {
    ok: true,
    status: 'installed',
    assetName: asset.assetName,
    sha256: verification.sha256,
    bytes: binaryBuf.length,
    installPath: destPath,
  };
}

function getHomeDir(env = process.env) {
  const effectiveEnv = env && typeof env === 'object' ? env : process.env;
  return effectiveEnv.HOME || effectiveEnv.USERPROFILE || os.homedir();
}

function getDefaultSearchDirs(env = process.env, platform = process.platform) {
  const effectiveEnv = env && typeof env === 'object' ? env : process.env;
  const home = getHomeDir(effectiveEnv);
  const crewBinDirs = [];
  try {
    crewBinDirs.push(path.join(resolveCrewConfigDir(home, effectiveEnv), 'bin'));
  } catch {
    // ignore
  }
  if (platform === 'win32') {
    return [
      ...crewBinDirs,
      path.join(home, 'scoop', 'shims'),
      path.join(home, '.cargo', 'bin'),
      path.join(home, '.local', 'bin'),
    ];
  }
  const dirs = [...crewBinDirs];
  if (typeof effectiveEnv.HOMEBREW_PREFIX === 'string' && effectiveEnv.HOMEBREW_PREFIX.trim()) {
    dirs.push(path.join(effectiveEnv.HOMEBREW_PREFIX.trim(), 'bin'));
  }
  dirs.push(
    '/opt/homebrew/bin',
    '/usr/local/bin',
    path.join(path.sep, 'home', 'linuxbrew', '.linuxbrew', 'bin'),
    path.join(home, '.cargo', 'bin'),
    path.join(home, '.local', 'bin')
  );
  return dirs;
}

function findExecutable(binName, env = process.env, options = {}) {
  const effectiveEnv = env && typeof env === 'object' ? env : process.env;
  const platform = options.platform ? normalizePlatform(options.platform) : process.platform;

  if (typeof options.findBinary === 'function') {
    return options.findBinary(binName, effectiveEnv, platform) || null;
  }

  const direct = findBinaryOnPath(binName, effectiveEnv, platform);
  if (direct) return direct;

  if (options.includeDefaultDirs === false) {
    return null;
  }

  const delimiter = platform === 'win32' ? ';' : ':';
  const fallbackDirs = getDefaultSearchDirs(effectiveEnv, platform);
  const fallbackEnv = { ...effectiveEnv, PATH: fallbackDirs.join(delimiter) };
  if (platform === 'win32') {
    for (const k of Object.keys(fallbackEnv)) {
      if (k !== 'PATH' && k.toUpperCase() === 'PATH') {
        delete fallbackEnv[k];
      }
    }
  }
  return findBinaryOnPath(binName, fallbackEnv, platform);
}

function detectPackageManagers(env = process.env, options = {}) {
  const platform = options.platform ? normalizePlatform(options.platform) : process.platform;
  const arch = normalizeArch(options.arch || process.arch);
  const detected = {};
  if (options.includeGithubRelease !== false && getCrewGraphReleaseAsset(platform, arch)) {
    detected['github-release'] = 'builtin:https-sha256';
  }
  for (const [manager, binaries] of Object.entries(PACKAGE_MANAGER_BINARIES)) {
    if (manager === 'github-release') continue;
    for (const bin of binaries) {
      const found = findExecutable(bin, env, {
        platform,
        includeDefaultDirs: options.includeDefaultDirs,
        findBinary: options.findBinary,
      });
      if (found) {
        detected[manager] = found;
        break;
      }
    }
  }
  return detected;
}

function detectToolBinary(toolId, env = process.env, options = {}) {
  const spec = TOOL_CATALOG[toolId];
  if (!spec) return null;
  for (const bin of spec.binaries) {
    const found = findExecutable(bin, env, options);
    if (found) return found;
  }
  return null;
}

function parseCsvFlagValue(raw, flagName) {
  if (raw === undefined || raw === null) {
    throw makeUsageError(`Missing value for ${flagName}.`);
  }
  const items = String(raw)
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (items.length === 0) {
    throw makeUsageError(`Empty value for ${flagName}.`);
  }
  return items;
}

function selectTargetTools({ tools = [], categories = [], category } = {}) {
  const allIds = Object.keys(TOOL_CATALOG);
  const normalizedCategories = [];
  if (category !== undefined && category !== null && String(category).trim() !== '') {
    normalizedCategories.push(...parseCsvFlagValue(category, '--category'));
  }
  if (Array.isArray(categories)) {
    for (const entry of categories) {
      normalizedCategories.push(...parseCsvFlagValue(entry, '--category'));
    }
  } else if (typeof categories === 'string' && categories.trim() !== '') {
    normalizedCategories.push(...parseCsvFlagValue(categories, '--category'));
  }

  for (const cat of normalizedCategories) {
    if (!VALID_CATEGORIES.has(cat)) {
      throw makeUsageError(
        `Unknown category "${cat}". Valid categories: data, export, graph, all`
      );
    }
  }

  const normalizedTools = [];
  if (Array.isArray(tools)) {
    for (const entry of tools) {
      normalizedTools.push(...parseCsvFlagValue(entry, '--tools'));
    }
  } else if (typeof tools === 'string' && tools.trim() !== '') {
    normalizedTools.push(...parseCsvFlagValue(tools, '--tools'));
  }

  const unknownTools = normalizedTools.filter((id) => !TOOL_CATALOG[id]);
  if (unknownTools.length > 0) {
    throw makeUsageError(
      `Unknown tool ID(s): ${unknownTools.join(', ')}. Valid tools: ${allIds.join(', ')}`
    );
  }

  const uniqueTools = [...new Set(normalizedTools)];
  const hasSpecificCategories =
    normalizedCategories.length > 0 && !normalizedCategories.includes('all');
  const wantedCats = new Set(normalizedCategories);

  if (uniqueTools.length > 0) {
    if (hasSpecificCategories) {
      return uniqueTools.filter((id) => wantedCats.has(TOOL_CATALOG[id].category));
    }
    return uniqueTools;
  }

  if (!hasSpecificCategories) {
    return allIds;
  }

  return allIds.filter((id) => wantedCats.has(TOOL_CATALOG[id].category));
}

const CREW_GRAPH_VERSION_RE = /\b(\d{1,4})\.(\d{1,4})\.(\d{1,4})\b/;

function parseSemver(raw) {
  if (typeof raw !== 'string') return null;
  const m = raw.slice(0, 256).match(CREW_GRAPH_VERSION_RE);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function compareSemver(a, b) {
  const pa = Array.isArray(a) ? a : parseSemver(a);
  const pb = Array.isArray(b) ? b : parseSemver(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1;
  }
  return 0;
}

function getCrewGraphVersion(binaryPath, options = {}) {
  if (typeof binaryPath !== 'string' || !binaryPath.trim()) return null;
  const hasCustomSpawn = typeof options.spawnFn === 'function';
  if (!hasCustomSpawn && !fs.existsSync(binaryPath)) {
    return null;
  }
  const spawner = hasCustomSpawn ? options.spawnFn : spawnSync;
  const cleanEnv = scrubChildEnv(options.env && typeof options.env === 'object' ? options.env : process.env);
  try {
    const res = spawner(binaryPath, ['--version'], {
      env: cleanEnv,
      encoding: 'utf8',
      timeout: 3000,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (!res || res.error || res.status !== 0) return null;
    const combined = `${res.stdout || ''}\n${res.stderr || ''}`;
    const parsed = parseSemver(combined);
    return parsed ? `${parsed[0]}.${parsed[1]}.${parsed[2]}` : null;
  } catch {
    return null;
  }
}

function parseArgs(argv = []) {
  const args = Array.isArray(argv) ? argv : [];
  const opts = {
    check: false,
    list: false,
    dryRun: false,
    upgrade: false,
    noSudo: false,
    json: false,
    failFast: false,
    enclave: false,
    help: false,
    platform: null,
    categories: [],
    tools: [],
    mode: 'install',
  };

  for (let i = 0; i < args.length; i += 1) {
    const token = String(args[i]);
    if (token === '--check') {
      opts.check = true;
      opts.dryRun = true;
    } else if (token === '--list') {
      opts.list = true;
      opts.dryRun = true;
    } else if (token === '--dry-run') {
      opts.dryRun = true;
    } else if (token === '--upgrade' || token === '--update') {
      opts.upgrade = true;
    } else if (token === '--no-sudo') {
      opts.noSudo = true;
    } else if (token === '--json') {
      opts.json = true;
    } else if (token === '--fail-fast') {
      opts.failFast = true;
    } else if (token === '--enclave') {
      opts.enclave = true;
    } else if (token === '-h' || token === '--help') {
      opts.help = true;
    } else if (token === '--platform') {
      const next = args[i + 1];
      if (next === undefined || String(next).startsWith('-')) {
        throw makeUsageError('Missing value for --platform. Expected darwin, linux, or win32.');
      }
      opts.platform = normalizePlatform(next);
      i += 1;
    } else if (token.startsWith('--platform=')) {
      const val = token.slice('--platform='.length);
      if (!val) {
        throw makeUsageError('Missing value for --platform. Expected darwin, linux, or win32.');
      }
      opts.platform = normalizePlatform(val);
    } else if (token === '--category' || token === '--categories') {
      const next = args[i + 1];
      if (next === undefined || String(next).startsWith('-')) {
        throw makeUsageError(`Missing value for ${token}. Valid categories: data, export, graph, all`);
      }
      opts.categories.push(...parseCsvFlagValue(next, token));
      i += 1;
    } else if (token.startsWith('--category=') || token.startsWith('--categories=')) {
      const val = token.slice(token.indexOf('=') + 1);
      opts.categories.push(...parseCsvFlagValue(val, token.slice(0, token.indexOf('='))));
    } else if (token === '--tools' || token === '--tool') {
      const next = args[i + 1];
      if (next === undefined || String(next).startsWith('-')) {
        throw makeUsageError(`Missing value for ${token}. Valid tools: ${Object.keys(TOOL_CATALOG).join(', ')}`);
      }
      opts.tools.push(...parseCsvFlagValue(next, token));
      i += 1;
    } else if (token.startsWith('--tools=') || token.startsWith('--tool=')) {
      const val = token.slice(token.indexOf('=') + 1);
      opts.tools.push(...parseCsvFlagValue(val, token.slice(0, token.indexOf('='))));
    } else {
      throw makeUsageError(`Unknown option: ${token}`);
    }
  }

  // Validate categories and tool IDs up-front (fail-closed exit code 2).
  if (!opts.help) {
    selectTargetTools({ tools: opts.tools, categories: opts.categories });
  }

  if (opts.list) {
    opts.mode = 'list';
  } else if (opts.check) {
    opts.mode = 'check';
  } else if (opts.dryRun) {
    opts.mode = 'dry-run';
  } else {
    opts.mode = 'install';
  }

  return opts;
}

function resolveInstallCommand(toolId, {
  platform = process.platform,
  arch = process.arch,
  managers = {},
  noSudo = false,
  isRoot = (typeof process.getuid === 'function' ? process.getuid() === 0 : false),
} = {}) {
  const plat = normalizePlatform(platform);
  const resolvedArch = normalizeArch(arch);
  const recipe = TOOL_INSTALL_RECIPES[toolId];
  if (!recipe) {
    throw makeUsageError(`Unknown tool ID: ${toolId}`);
  }
  const strategies = recipe[plat] || [];

  for (const strat of strategies) {
    if (strat.needsRoot && noSudo) {
      continue;
    }
    const mgrBin = managers[strat.manager];
    if (!mgrBin) {
      continue;
    }

    if (strat.manager === 'github-release') {
      const asset = getCrewGraphReleaseAsset(plat, resolvedArch);
      if (!asset) {
        continue;
      }
      return {
        manager: 'github-release',
        binary: 'builtin:https-sha256',
        args: [...strat.args],
        display: `https-sha256 ${asset.downloadUrl} (verify ${asset.checksumsName})`,
        needsRoot: false,
        usesSudo: false,
        releaseAsset: asset,
        note: strat.note || null,
        homepage: recipe.homepage,
      };
    }

    if (strat.needsRoot && plat === 'linux' && !isRoot) {
      if (!managers.sudo) {
        continue;
      }
      return {
        manager: strat.manager,
        binary: managers.sudo,
        args: [mgrBin, ...strat.args],
        display: `sudo ${platformBasename(mgrBin, plat)} ${strat.args.join(' ')}`,
        needsRoot: true,
        usesSudo: true,
        note: strat.note || null,
        homepage: recipe.homepage,
      };
    }

    return {
      manager: strat.manager,
      binary: mgrBin,
      args: [...strat.args],
      display: `${platformBasename(mgrBin, plat)} ${strat.args.join(' ')}`,
      needsRoot: Boolean(strat.needsRoot),
      usesSudo: false,
      note: strat.note || null,
      homepage: recipe.homepage,
    };
  }

  const eligibleStrategies = noSudo
    ? strategies.filter((s) => !s.needsRoot)
    : strategies;
  const suggestedManagers = [
    ...new Set((eligibleStrategies.length > 0 ? eligibleStrategies : strategies).map((s) => s.manager)),
  ];

  const reasonPrefix = noSudo
    ? `No non-root package manager found on PATH for ${toolId} on ${plat} (--no-sudo)`
    : `No supported package manager found on PATH for ${toolId} on ${plat}`;

  return {
    manager: null,
    binary: null,
    args: [],
    display: null,
    needsRoot: false,
    usesSudo: false,
    note: `${reasonPrefix}. Install manually: ${recipe.homepage}`,
    homepage: recipe.homepage,
    suggestedManagers,
  };
}

function resolveInstallPlan(options = {}) {
  const env = options.env && typeof options.env === 'object' ? options.env : process.env;
  const platform = normalizePlatform(options.platform || process.platform);
  const arch = normalizeArch(options.arch || process.arch);
  const noSudo = Boolean(options.noSudo);
  const upgrade = Boolean(options.upgrade);
  const enclave = isEnclaveMode(env, options.enclave);
  const isRoot = typeof options.isRoot === 'boolean'
    ? options.isRoot
    : (typeof process.getuid === 'function' ? process.getuid() === 0 : false);

  const selectedIds = selectTargetTools({
    tools: options.tools || [],
    categories: options.categories || [],
    category: options.category,
  });

  const graphOwnership = options.graphOwnership && typeof options.graphOwnership === 'object'
    ? options.graphOwnership
    : readGraphOwnership({ env, homeDir: options.homeDir, cwd: options.cwd });

  const managers = options.managers && typeof options.managers === 'object'
    ? { ...options.managers }
    : detectPackageManagers(env, {
      platform,
      arch,
      includeDefaultDirs: options.includeDefaultDirs,
      includeGithubRelease: options.includeGithubRelease,
      findBinary: options.findBinary,
    });

  const lookupInstalled = (id) => {
    if (options.skipDetectInstalled) return null;
    if (typeof options.installedTools === 'function') {
      return options.installedTools(id) || null;
    }
    if (options.installedTools instanceof Set) {
      return options.installedTools.has(id) ? id : null;
    }
    if (options.installedTools && typeof options.installedTools === 'object') {
      const val = options.installedTools[id];
      if (!val) return null;
      return typeof val === 'string' ? val : id;
    }
    return detectToolBinary(id, env, {
      platform,
      includeDefaultDirs: options.includeDefaultDirs,
      findBinary: options.findBinary,
    });
  };

  const items = selectedIds.map((id) => {
    const spec = TOOL_CATALOG[id];
    const installedPath = lookupInstalled(id);
    const minVersion = spec.minVersion || null;
    const installedVersion =
      installedPath && id === 'crew-graph' && !options.skipVersionProbe
        ? getCrewGraphVersion(installedPath, { env, spawnFn: options.versionSpawnFn })
        : null;
    const outdated = Boolean(
      installedVersion && minVersion && compareSemver(installedVersion, minVersion) < 0
    );
    const versionFields = {
      ...(installedVersion ? { installedVersion } : {}),
      ...(minVersion ? { minVersion } : {}),
      ...(minVersion ? { outdated } : {}),
    };

    // Option A ownership takeover: when CrewFlashMob owns graph tooling in
    // $CREW_CONFIG_DIR/graph-owner.json (or .crew/graph.json), DealMaker yields
    // graph installs/management cleanly without overwriting or fighting over it.
    if (id === 'crew-graph' && graphOwnership && graphOwnership.ownedByFlashmob) {
      const outdatedHint = outdated
        ? ` (v${installedVersion} < v${minVersion}; upgrade via: crew-flashmob graph upgrade)`
        : '';
      return {
        id,
        category: spec.category,
        description: spec.description,
        binaries: [...spec.binaries],
        installed: Boolean(installedPath),
        installedPath: installedPath || null,
        ...versionFields,
        action: 'delegated-to-flashmob',
        managedBy: FLASHMOB_OWNER,
        owner: FLASHMOB_OWNER,
        manager: null,
        binary: null,
        args: [],
        command: outdated ? 'crew-flashmob graph upgrade' : 'crew-flashmob graph refresh',
        needsRoot: false,
        usesSudo: false,
        note: `Graph tooling is owned by crew-flashmob ($CREW_CONFIG_DIR/graph-owner.json); manage via: crew-flashmob graph status | crew-flashmob graph build | crew-flashmob graph upgrade${outdatedHint}`,
        homepage: spec.homepage,
        suggestedManagers: [],
      };
    }

    const cmd = resolveInstallCommand(id, { platform, arch, managers, noSudo, isRoot });
    const wantsUpgrade = Boolean(installedPath && upgrade);
    const effectiveArgs = cmd
      ? (wantsUpgrade && cmd.manager === 'cargo' && !cmd.args.includes('--force')
        ? [...cmd.args.slice(0, -1), '--force', cmd.args[cmd.args.length - 1]]
        : [...cmd.args])
      : [];
    const effectiveCommand = cmd && cmd.display
      ? (wantsUpgrade && cmd.manager === 'cargo' && !cmd.args.includes('--force')
        ? `${cmd.manager} ${effectiveArgs.join(' ')}`
        : cmd.display)
      : null;

    if ((!installedPath || wantsUpgrade) && enclave) {
      return {
        id,
        category: spec.category,
        description: spec.description,
        binaries: [...spec.binaries],
        installed: Boolean(installedPath),
        installedPath: installedPath || null,
        ...versionFields,
        action: 'enclave-offline-check-only',
        manager: null,
        binary: null,
        args: [],
        command: null,
        needsRoot: false,
        usesSudo: false,
        note: wantsUpgrade
          ? 'Enclave mode active (--enclave / CREW_ENCLAVE=1): remote tool upgrade disabled; offline local check only.'
          : 'Enclave mode active (--enclave / CREW_ENCLAVE=1): remote tool installation disabled; offline local check only.',
        homepage: spec.homepage,
        suggestedManagers: [],
      };
    }

    const action = installedPath && !wantsUpgrade
      ? 'already-installed'
      : (cmd && cmd.binary ? (wantsUpgrade ? 'upgrade' : 'install') : 'manual-required');
    const outdatedNote = outdated && !wantsUpgrade
      ? `Installed crew-graph v${installedVersion} < v${minVersion}; upgrade via: node scripts/install-tools.js --tools crew-graph --upgrade (or crew-flashmob graph upgrade).`
      : null;

    return {
      id,
      category: spec.category,
      description: spec.description,
      binaries: [...spec.binaries],
      installed: Boolean(installedPath),
      installedPath: installedPath || null,
      ...versionFields,
      action,
      manager: cmd ? cmd.manager : null,
      binary: cmd ? cmd.binary : null,
      args: effectiveArgs,
      command: effectiveCommand,
      needsRoot: cmd ? Boolean(cmd.needsRoot) : false,
      usesSudo: cmd ? Boolean(cmd.usesSudo) : false,
      note: outdatedNote || (cmd ? cmd.note : null),
      homepage: spec.homepage,
      suggestedManagers: (cmd && cmd.suggestedManagers) || [],
    };
  });

  const delegatedCount = items.filter((item) => item.action === 'delegated-to-flashmob').length;
  const outdatedCount = items.filter((item) => Boolean(item.outdated)).length;

  return {
    platform,
    arch,
    noSudo,
    upgrade,
    enclave,
    graphOwner: graphOwnership ? graphOwnership.owner : null,
    graphOwnedByFlashmob: Boolean(graphOwnership && graphOwnership.ownedByFlashmob),
    managers: Object.keys(managers).sort(),
    totalSelected: items.length,
    alreadyInstalled: items.filter((item) => item.installed && item.action !== 'upgrade').length,
    toInstall: items.filter((item) => item.action === 'install' || item.action === 'upgrade').length,
    manualRequired: items.filter((item) => item.action === 'manual-required').length,
    ...(outdatedCount > 0 ? { outdatedCount } : {}),
    ...(delegatedCount > 0 ? { delegatedToFlashmob: delegatedCount } : {}),
    ...(enclave
      ? { enclaveOfflineOnly: items.filter((item) => item.action === 'enclave-offline-check-only').length }
      : {}),
    items,
  };
}

function resolveWindowsSafeInvocation(binary, args, env = process.env, options = {}) {
  const platform = options.platform ? normalizePlatform(options.platform) : process.platform;
  if (platform !== 'win32' || typeof binary !== 'string') {
    return { binary, args: Array.isArray(args) ? [...args] : [] };
  }
  const lower = binary.toLowerCase();
  if (!lower.endsWith('.cmd') && !lower.endsWith('.bat')) {
    return { binary, args: Array.isArray(args) ? [...args] : [] };
  }
  const siblingPs1 = `${binary.slice(0, -4)}.ps1`;
  let exists = false;
  if (typeof options.existsSync === 'function') {
    exists = Boolean(options.existsSync(siblingPs1));
  } else {
    try {
      const st = fs.lstatSync(siblingPs1);
      exists = !st.isSymbolicLink() && st.isFile();
    } catch {
      exists = false;
    }
  }
  if (exists) {
    const pwsh =
      findExecutable('pwsh', env, { platform, findBinary: options.findBinary }) ||
      findExecutable('powershell', env, { platform, findBinary: options.findBinary }) ||
      'powershell.exe';
    return {
      binary: pwsh,
      args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', siblingPs1, ...(Array.isArray(args) ? args : [])],
    };
  }
  return { binary, args: Array.isArray(args) ? [...args] : [] };
}

function sanitizeTextForReport(text, maxLength = 240) {
  return String(text || '')
    .replace(
      /(https?:\/\/[^\s"'<>|]+)|((?:^|[\s"'(=:,\[])(?:[A-Za-z]:\\[^\s:'"`<>|]+|\/(?:[^\s:'"`<>|/]+\/)+[^\s:'"`<>|]*))/g,
      (match, url, localPathMatch) => {
        if (url) return url;
        if (localPathMatch && /^[\s"'(=:,\[]/.test(localPathMatch)) {
          return `${localPathMatch[0]}<local-path>`;
        }
        return '<local-path>';
      }
    )
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function buildInstallerReport(plan, results, { mode, dryRun, enclaveActive, isCheckOrList }) {
  const newlyInstalledCount = results.filter((r) => !isCheckOrList && r.status === 'installed').length;
  const delegatedCount = results.filter((r) => r.status === 'delegated-to-flashmob').length;
  const missingCount = results.filter(
    (r) => !r.installed && r.status !== 'installed' && r.status !== 'delegated-to-flashmob'
  ).length;
  const wouldInstallCount = results.filter((r) => r.status === 'would-install' || r.status === 'would-upgrade').length;
  const outdatedCount = results.filter((r) => Boolean(r.outdated)).length;
  const failedCount = results.filter((r) => r.status === 'failed').length;
  const manualCount = results.filter((r) => r.status === 'manual-required').length;
  const enclaveOnlyCount = results.filter((r) => r.status === 'enclave-offline-check-only').length;
  const ok = dryRun ? true : (failedCount === 0 && manualCount === 0);

  return {
    ok,
    exitCode: ok ? 0 : 1,
    mode,
    platform: plan.platform,
    dryRun,
    noSudo: Boolean(plan.noSudo),
    ...(plan.upgrade ? { upgrade: true } : {}),
    enclave: enclaveActive,
    ...(plan.graphOwner ? { graphOwner: plan.graphOwner } : {}),
    graphOwnedByFlashmob: Boolean(plan.graphOwnedByFlashmob),
    managers: plan.managers,
    summary: {
      total: plan.totalSelected,
      alreadyInstalled: plan.alreadyInstalled,
      installed: newlyInstalledCount,
      missing: missingCount,
      wouldInstall: wouldInstallCount,
      failed: failedCount,
      manualRequired: manualCount,
      ...(outdatedCount > 0 ? { outdated: outdatedCount } : {}),
      ...(delegatedCount > 0 ? { delegatedToFlashmob: delegatedCount } : {}),
      ...(enclaveOnlyCount > 0 ? { enclaveOfflineOnly: enclaveOnlyCount } : {}),
    },
    results,
  };
}

function runInstaller(options = {}) {
  const parsed = Array.isArray(options.argv) ? parseArgs(options.argv) : null;
  const mode = options.mode
    || (parsed ? parsed.mode : null)
    || (options.list ? 'list' : options.check ? 'check' : options.dryRun ? 'dry-run' : 'install');
  const dryRun = Boolean(
    options.dryRun || options.check || options.list || (parsed && parsed.dryRun) || mode !== 'install'
  );
  const rawEnv = options.env && typeof options.env === 'object' ? options.env : process.env;
  const cleanEnv = scrubChildEnv(rawEnv);
  const spawnFn = typeof options.spawnFn === 'function' ? options.spawnFn : spawnSync;
  const downloadReleaseFn = typeof options.downloadReleaseFn === 'function' ? options.downloadReleaseFn : null;
  const failFast = Boolean(options.failFast || (parsed && parsed.failFast));
  const timeoutMs = Math.max(10000, Number(options.timeoutMs) || DEFAULT_TIMEOUT_MS);
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;

  const plan = options.plan || resolveInstallPlan({
    env: rawEnv,
    homeDir: options.homeDir,
    cwd: options.cwd,
    platform: options.platform || (parsed && parsed.platform) || process.platform,
    arch: options.arch || process.arch,
    categories: options.categories || (parsed && parsed.categories) || [],
    category: options.category,
    tools: options.tools || (parsed && parsed.tools) || [],
    noSudo: options.noSudo !== undefined ? options.noSudo : Boolean(parsed && parsed.noSudo),
    upgrade: options.upgrade !== undefined ? options.upgrade : Boolean(parsed && parsed.upgrade),
    isRoot: options.isRoot,
    enclave: options.enclave !== undefined ? options.enclave : (parsed && parsed.enclave ? true : undefined),
    graphOwnership: options.graphOwnership,
    managers: options.managers,
    installedTools: options.installedTools,
    skipDetectInstalled: options.skipDetectInstalled,
    skipVersionProbe: options.skipVersionProbe,
    versionSpawnFn: options.versionSpawnFn,
    includeDefaultDirs: options.includeDefaultDirs,
    includeGithubRelease: options.includeGithubRelease,
    findBinary: options.findBinary,
  });

  const enclaveActive = Boolean(plan.enclave) || isEnclaveMode(rawEnv, options.enclave);
  const isCheckOrList = mode === 'check' || mode === 'list';
  const results = [];

  for (const item of plan.items || []) {
    if (item.action === 'delegated-to-flashmob') {
      const rec = { ...item, status: 'delegated-to-flashmob', ok: true };
      results.push(rec);
      if (onProgress) onProgress(rec);
      continue;
    }

    if (isCheckOrList) {
      const status = item.installed
        ? 'installed'
        : (enclaveActive ? 'enclave-offline-check-only' : 'missing');
      const rec = { ...item, status, ok: true };
      results.push(rec);
      if (onProgress) onProgress(rec);
      continue;
    }

    if (item.action === 'already-installed') {
      const rec = { ...item, status: 'skipped-installed', ok: true };
      results.push(rec);
      if (onProgress) onProgress(rec);
      continue;
    }

    if (item.action === 'enclave-offline-check-only' || enclaveActive) {
      const rec = {
        ...item,
        status: 'enclave-offline-check-only',
        ok: true,
        note: item.note || 'Enclave mode active: remote tool installation disabled.',
      };
      results.push(rec);
      if (onProgress) onProgress(rec);
      continue;
    }

    if (item.action === 'manual-required' || !item.binary) {
      const rec = { ...item, status: 'manual-required', ok: false };
      results.push(rec);
      if (onProgress) onProgress(rec);
      continue;
    }

    if (dryRun) {
      const rec = { ...item, status: item.action === 'upgrade' ? 'would-upgrade' : 'would-install', ok: true };
      results.push(rec);
      if (onProgress) onProgress(rec);
      continue;
    }

    if (item.manager === 'github-release') {
      if (downloadReleaseFn) {
        try {
          const dlRes = downloadReleaseFn(item, {
            env: cleanEnv,
            platform: plan.platform,
            arch: plan.arch,
            enclave: enclaveActive,
          });
          const ok = Boolean(dlRes && dlRes.ok !== false);
          const rec = {
            ...item,
            status: ok ? 'installed' : 'failed',
            ok,
            error: ok ? null : sanitizeTextForReport((dlRes && dlRes.error) || 'Release download failed', 240),
          };
          results.push(rec);
          if (onProgress) onProgress(rec);
          if (!ok && failFast) break;
          continue;
        } catch (err) {
          const rec = {
            ...item,
            status: 'failed',
            ok: false,
            error: sanitizeTextForReport((err && err.message) || 'Release download failed', 240),
          };
          results.push(rec);
          if (onProgress) onProgress(rec);
          if (failFast) break;
          continue;
        }
      }
      const rec = {
        ...item,
        status: 'failed',
        ok: false,
        error: 'Async release download required: use runInstallerAsync or CLI invocation',
      };
      results.push(rec);
      if (onProgress) onProgress(rec);
      if (failFast) break;
      continue;
    }

    const inv = resolveWindowsSafeInvocation(item.binary, item.args, cleanEnv, {
      platform: plan.platform,
      findBinary: options.findBinary,
    });
    const res = spawnFn(inv.binary, inv.args, {
      env: cleanEnv,
      encoding: 'utf8',
      timeout: timeoutMs,
      shell: false,
      stdio: options.inheritStdio ? 'inherit' : ['ignore', 'pipe', 'pipe'],
    });
    const ok = Boolean(res && !res.error && res.status === 0);
    const rec = {
      ...item,
      status: ok ? 'installed' : 'failed',
      ok,
      exitCode: res && typeof res.status === 'number' ? res.status : -1,
      error: res && res.error
        ? sanitizeTextForReport(res.error.message, 240)
        : (!ok ? sanitizeTextForReport((res && (res.stderr || res.stdout)) || '', 240) : null),
    };
    results.push(rec);
    if (onProgress) onProgress(rec);
    if (!ok && failFast) {
      break;
    }
  }

  return buildInstallerReport(plan, results, { mode, dryRun, enclaveActive, isCheckOrList });
}

async function runInstallerAsync(options = {}) {
  const parsed = Array.isArray(options.argv) ? parseArgs(options.argv) : null;
  const mode = options.mode
    || (parsed ? parsed.mode : null)
    || (options.list ? 'list' : options.check ? 'check' : options.dryRun ? 'dry-run' : 'install');
  const dryRun = Boolean(
    options.dryRun || options.check || options.list || (parsed && parsed.dryRun) || mode !== 'install'
  );
  const rawEnv = options.env && typeof options.env === 'object' ? options.env : process.env;
  const cleanEnv = scrubChildEnv(rawEnv);
  const spawnFn = typeof options.spawnFn === 'function' ? options.spawnFn : spawnSync;
  const downloadReleaseFn = typeof options.downloadReleaseFn === 'function'
    ? options.downloadReleaseFn
    : (_item, ctx) => installCrewGraphFromReleaseAsync({
      env: ctx.env,
      platform: ctx.platform,
      arch: ctx.arch,
      enclave: ctx.enclave,
      fetchBufferFn: options.fetchBufferFn,
      httpsGetFn: options.httpsGetFn,
      installDir: options.installDir,
    });
  const failFast = Boolean(options.failFast || (parsed && parsed.failFast));
  const timeoutMs = Math.max(10000, Number(options.timeoutMs) || DEFAULT_TIMEOUT_MS);
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;

  const plan = options.plan || resolveInstallPlan({
    env: rawEnv,
    homeDir: options.homeDir,
    cwd: options.cwd,
    platform: options.platform || (parsed && parsed.platform) || process.platform,
    arch: options.arch || process.arch,
    categories: options.categories || (parsed && parsed.categories) || [],
    category: options.category,
    tools: options.tools || (parsed && parsed.tools) || [],
    noSudo: options.noSudo !== undefined ? options.noSudo : Boolean(parsed && parsed.noSudo),
    upgrade: options.upgrade !== undefined ? options.upgrade : Boolean(parsed && parsed.upgrade),
    isRoot: options.isRoot,
    enclave: options.enclave !== undefined ? options.enclave : (parsed && parsed.enclave ? true : undefined),
    graphOwnership: options.graphOwnership,
    managers: options.managers,
    installedTools: options.installedTools,
    skipDetectInstalled: options.skipDetectInstalled,
    skipVersionProbe: options.skipVersionProbe,
    versionSpawnFn: options.versionSpawnFn,
    includeDefaultDirs: options.includeDefaultDirs,
    includeGithubRelease: options.includeGithubRelease,
    findBinary: options.findBinary,
  });

  const enclaveActive = Boolean(plan.enclave) || isEnclaveMode(rawEnv, options.enclave);
  const isCheckOrList = mode === 'check' || mode === 'list';
  const results = [];

  for (const item of plan.items || []) {
    if (item.action === 'delegated-to-flashmob') {
      const rec = { ...item, status: 'delegated-to-flashmob', ok: true };
      results.push(rec);
      if (onProgress) onProgress(rec);
      continue;
    }

    if (isCheckOrList || item.action === 'already-installed' || item.action === 'enclave-offline-check-only' || enclaveActive || item.action === 'manual-required' || !item.binary || dryRun) {
      const single = runInstaller({
        ...options,
        plan: { ...plan, items: [item] },
        mode,
        dryRun,
        onProgress,
      });
      if (single.results[0]) results.push(single.results[0]);
      continue;
    }

    if (item.manager === 'github-release') {
      try {
        const dlRes = await downloadReleaseFn(item, {
          env: cleanEnv,
          platform: plan.platform,
          arch: plan.arch,
          enclave: enclaveActive,
        });
        const ok = Boolean(dlRes && dlRes.ok !== false);
        const rec = {
          ...item,
          status: ok ? 'installed' : 'failed',
          ok,
          ...(dlRes && dlRes.sha256 ? { sha256: dlRes.sha256 } : {}),
          error: ok ? null : sanitizeTextForReport((dlRes && dlRes.error) || 'Release download failed', 240),
        };
        results.push(rec);
        if (onProgress) onProgress(rec);
        if (!ok && failFast) break;
        continue;
      } catch (err) {
        const rec = {
          ...item,
          status: 'failed',
          ok: false,
          error: sanitizeTextForReport((err && err.message) || 'Release download failed', 240),
        };
        results.push(rec);
        if (onProgress) onProgress(rec);
        if (failFast) break;
        continue;
      }
    }

    const inv = resolveWindowsSafeInvocation(item.binary, item.args, cleanEnv, {
      platform: plan.platform,
      findBinary: options.findBinary,
    });
    const res = spawnFn(inv.binary, inv.args, {
      env: cleanEnv,
      encoding: 'utf8',
      timeout: timeoutMs,
      shell: false,
      stdio: options.inheritStdio ? 'inherit' : ['ignore', 'pipe', 'pipe'],
    });
    const ok = Boolean(res && !res.error && res.status === 0);
    const rec = {
      ...item,
      status: ok ? 'installed' : 'failed',
      ok,
      exitCode: res && typeof res.status === 'number' ? res.status : -1,
      error: res && res.error
        ? sanitizeTextForReport(res.error.message, 240)
        : (!ok ? sanitizeTextForReport((res && (res.stderr || res.stdout)) || '', 240) : null),
    };
    results.push(rec);
    if (onProgress) onProgress(rec);
    if (!ok && failFast) {
      break;
    }
  }

  return buildInstallerReport(plan, results, { mode, dryRun, enclaveActive, isCheckOrList });
}

function toPublicJsonResult(rec, platform = process.platform) {
  const publicArgs = Array.isArray(rec.args)
    ? rec.args.map((arg, idx) => {
      const s = String(arg);
      if (idx === 0 && rec.usesSudo) {
        return platformBasename(s, platform);
      }
      return sanitizeTextForReport(s, 200);
    })
    : [];

  return {
    id: rec.id,
    category: rec.category,
    description: rec.description,
    binaries: rec.binaries,
    installed: Boolean(rec.installed),
    action: rec.action,
    status: rec.status,
    ok: Boolean(rec.ok),
    manager: rec.manager || null,
    command: rec.command ? sanitizeTextForReport(rec.command, 240) : null,
    args: publicArgs,
    needsRoot: Boolean(rec.needsRoot),
    usesSudo: Boolean(rec.usesSudo),
    homepage: rec.homepage || null,
    ...(rec.installedVersion ? { installedVersion: rec.installedVersion } : {}),
    ...(rec.minVersion ? { minVersion: rec.minVersion } : {}),
    ...(typeof rec.outdated === 'boolean' ? { outdated: rec.outdated } : {}),
    ...(rec.managedBy ? { managedBy: rec.managedBy } : {}),
    ...(rec.owner ? { owner: rec.owner } : {}),
    ...(rec.note ? { note: sanitizeTextForReport(rec.note, 220) } : {}),
    ...(Array.isArray(rec.suggestedManagers) && rec.suggestedManagers.length > 0
      ? { suggestedManagers: rec.suggestedManagers }
      : {}),
    ...(rec.error ? { error: sanitizeTextForReport(rec.error, 200) } : {}),
    ...(typeof rec.exitCode === 'number' ? { exitCode: rec.exitCode } : {}),
  };
}

function formatJsonReport(report, options = {}) {
  const maxBytes = Math.max(512, Number(options.maxBytes) || MAX_JSON_REPORT_BYTES);
  const byteLen = (str) => Buffer.byteLength(str, 'utf8');
  const plat = report && report.platform ? report.platform : process.platform;

  const payload = {
    ok: Boolean(report.ok),
    mode: report.mode,
    platform: report.platform,
    dryRun: Boolean(report.dryRun),
    noSudo: Boolean(report.noSudo),
    enclave: Boolean(report.enclave),
    ...(report.graphOwner ? { graphOwner: report.graphOwner } : {}),
    ...(report.graphOwnedByFlashmob ? { graphOwnedByFlashmob: true } : {}),
    managers: Array.isArray(report.managers) ? report.managers : [],
    summary: report.summary,
    results: (report.results || []).map((rec) => toPublicJsonResult(rec, plat)),
  };

  const pretty = `${JSON.stringify(payload, null, 2)}\n`;
  if (byteLen(pretty) <= maxBytes) return pretty;

  const compact = `${JSON.stringify(payload)}\n`;
  if (byteLen(compact) <= maxBytes) return compact;

  const slim = {
    ...payload,
    results: payload.results.map((r) => ({
      id: r.id,
      category: r.category,
      installed: r.installed,
      action: r.action,
      status: r.status,
      ok: r.ok,
      ...(r.manager ? { manager: r.manager } : {}),
      ...(r.command && !r.installed ? { command: r.command } : {}),
      ...(r.error ? { error: r.error.slice(0, 120) } : {}),
    })),
  };
  let out = `${JSON.stringify(slim)}\n`;
  if (byteLen(out) <= maxBytes) return out;

  slim.truncated = true;
  while (slim.results.length > 0 && byteLen(`${JSON.stringify(slim)}\n`) > maxBytes) {
    slim.results.pop();
  }
  return `${JSON.stringify(slim)}\n`;
}

function printUsage(write = (s) => process.stdout.write(`${s}\n`)) {
  write([
    'DealMaker Cross-Platform Local CLI Tool Installer (macOS / Linux / Windows)',
    '',
    'Usage: node scripts/install-tools.js [options]  (or: npm run install-tools -- [options])',
    '',
    'Options:',
    '  --check                         Check installed vs. missing tool status without installing',
    '  --list                          List supported local tools, categories, and availability',
    '  --dry-run                       Preview exact install plan without executing subprocesses',
    '  --upgrade, --update             Upgrade installed tools (e.g., crew-graph via release/cargo --force; blocked in --enclave)',
    '  --category <data|export|graph|all> Filter by category (comma-separated)',
    '  --tools <id[,id...]>            Select specific tool IDs (jq, duckdb, pandoc, typst, crew-graph)',
    '  --no-sudo                       Skip root-requiring package managers (use user-space managers only)',
    '  --platform <darwin|linux|win32> Override OS target for --dry-run / --check inspection',
    '  --enclave                       Air-gapped enclave mode: refuse remote installs, local check only',
    '  --fail-fast                     Stop on first install failure (default: continue remaining)',
    '  --json                          Output compact machine-readable JSON summary (<= 8 KiB)',
    '  -h, --help                      Show this help text',
    '',
    'Categories & tools:',
    '  data   : jq, duckdb',
    '  export : pandoc, typst',
    '  graph  : crew-graph (openasocket/crew-graph; yields to crew-flashmob when installed)',
    '',
    'Optional headless Chrome / CDP HTML-to-PDF preview flags:',
    `  ${HEADLESS_CHROME_PDF_FLAGS.join(' ')}`,
    '',
    'Note: DealMaker NEVER silently installs tools during sessions; this script is strictly user-invoked.',
  ].join('\n'));
}

function main(argv = process.argv.slice(2)) {
  const wantsJson = Array.isArray(argv) && argv.includes('--json');

  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    const exitCode = Number.isInteger(err && err.exitCode) ? err.exitCode : 2;
    const safeMsg = sanitizeTextForReport((err && err.message) || 'Invalid arguments', 300);
    if (wantsJson) {
      process.stderr.write(`${JSON.stringify({ ok: false, error: safeMsg, exitCode })}\n`);
    } else {
      process.stderr.write(`[dealmaker-install-tools] ${safeMsg}\n`);
    }
    return exitCode;
  }

  if (opts.help) {
    if (opts.json) {
      process.stdout.write(`${JSON.stringify({
        ok: true,
        mode: 'help',
        categories: ['data', 'export', 'graph', 'all'],
        tools: Object.keys(TOOL_CATALOG),
        headlessChromePdfFlags: HEADLESS_CHROME_PDF_FLAGS,
      }, null, 2)}\n`);
    } else {
      printUsage();
    }
    return 0;
  }

  let report;
  try {
    const plan = resolveInstallPlan({
      platform: opts.platform || process.platform,
      categories: opts.categories,
      tools: opts.tools,
      noSudo: opts.noSudo,
      upgrade: opts.upgrade,
      enclave: opts.enclave ? true : undefined,
    });

    if (!opts.json) {
      process.stdout.write(
        `DealMaker Tool Installer (${plan.platform}${plan.noSudo ? ', no-sudo' : ''}${plan.enclave ? ', enclave' : ''}) — detected package managers: ${plan.managers.join(', ') || 'none'}\n`
      );
    }

    report = runInstaller({
      plan,
      mode: opts.mode,
      dryRun: opts.dryRun,
      failFast: opts.failFast,
      enclave: opts.enclave ? true : undefined,
      inheritStdio: !opts.json && !opts.dryRun,
      onProgress: (rec) => {
        if (opts.json) return;
        const idCol = rec.id.padEnd(10);
        const catCol = rec.category.padEnd(6);
        if (rec.status === 'delegated-to-flashmob') {
          const verHint = rec.outdated
            ? ` (v${rec.installedVersion} < v${rec.minVersion}; use: crew-flashmob graph upgrade)`
            : ' (use: crew-flashmob graph build | refresh | upgrade)';
          process.stdout.write(`  [owner  ] ${idCol} (${catCol}) managed by ${rec.managedBy || FLASHMOB_OWNER}${verHint}\n`);
        } else if (rec.status === 'installed' || rec.status === 'skipped-installed') {
          const verb = opts.mode === 'install' && rec.status === 'installed' ? 'added' : 'ok';
          const verSuffix = rec.installedVersion
            ? ` (v${rec.installedVersion}${rec.outdated ? `, OUTDATED < v${rec.minVersion}; run --upgrade or crew-flashmob graph upgrade` : ''})`
            : '';
          process.stdout.write(`  [${verb.padEnd(7)}] ${idCol} (${catCol}) ${rec.description}${verSuffix}\n`);
        } else if (rec.status === 'missing') {
          const hint = rec.command ? `install via: ${rec.command}` : rec.note;
          process.stdout.write(`  [missing] ${idCol} (${catCol}) ${hint}\n`);
        } else if (rec.status === 'would-install' || rec.status === 'would-upgrade') {
          process.stdout.write(`  [plan   ] ${idCol} (${catCol}) -> ${rec.command}\n`);
        } else if (rec.status === 'enclave-offline-check-only') {
          process.stdout.write(`  [enclave] ${idCol} (${catCol}) not installed (remote install disabled)\n`);
        } else if (rec.status === 'manual-required') {
          process.stdout.write(`  [manual ] ${idCol} (${catCol}) ${rec.note}\n`);
        } else {
          process.stdout.write(`  [failed ] ${idCol} (${catCol}) ${rec.command || ''} -> ${rec.error || `exit ${rec.exitCode}`}\n`);
        }
      },
    });
  } catch (err) {
    const exitCode = Number.isInteger(err && err.exitCode) ? err.exitCode : 1;
    const safeMsg = sanitizeTextForReport((err && err.message) || 'Installer failed', 300);
    if (wantsJson) {
      process.stderr.write(`${JSON.stringify({ ok: false, error: safeMsg, exitCode })}\n`);
    } else {
      process.stderr.write(`[dealmaker-install-tools] ${safeMsg}\n`);
    }
    return exitCode;
  }

  if (opts.json) {
    process.stdout.write(formatJsonReport(report, { maxBytes: MAX_JSON_REPORT_BYTES }));
  } else {
    const s = report.summary;
    process.stdout.write('\n');
    process.stdout.write(
      `Summary: total=${s.total} installed=${s.alreadyInstalled + s.installed} missing=${s.missing}`
      + (opts.dryRun ? ` wouldInstall=${s.wouldInstall}` : ` newlyInstalled=${s.installed} failed=${s.failed}`)
      + ` manualRequired=${s.manualRequired}`
      + (s.enclaveOfflineOnly ? ` enclaveOfflineOnly=${s.enclaveOfflineOnly}` : '')
      + '\n'
    );
  }

  return report.exitCode;
}

async function mainAsync(argv = process.argv.slice(2)) {
  const wantsJson = Array.isArray(argv) && argv.includes('--json');

  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    const exitCode = Number.isInteger(err && err.exitCode) ? err.exitCode : 2;
    const safeMsg = sanitizeTextForReport((err && err.message) || 'Invalid arguments', 300);
    if (wantsJson) {
      process.stderr.write(`${JSON.stringify({ ok: false, error: safeMsg, exitCode })}\n`);
    } else {
      process.stderr.write(`[dealmaker-install-tools] ${safeMsg}\n`);
    }
    return exitCode;
  }

  if (opts.help || opts.dryRun || opts.mode !== 'install') {
    return main(argv);
  }

  let report;
  try {
    const plan = resolveInstallPlan({
      platform: opts.platform || process.platform,
      categories: opts.categories,
      tools: opts.tools,
      noSudo: opts.noSudo,
      upgrade: opts.upgrade,
      enclave: opts.enclave ? true : undefined,
    });

    if (!opts.json) {
      process.stdout.write(
        `DealMaker Tool Installer (${plan.platform}${plan.noSudo ? ', no-sudo' : ''}${plan.enclave ? ', enclave' : ''}) — detected package managers: ${plan.managers.join(', ') || 'none'}\n`
      );
    }

    report = await runInstallerAsync({
      plan,
      mode: opts.mode,
      dryRun: opts.dryRun,
      failFast: opts.failFast,
      enclave: opts.enclave ? true : undefined,
      inheritStdio: !opts.json && !opts.dryRun,
      onProgress: (rec) => {
        if (opts.json) return;
        const idCol = rec.id.padEnd(10);
        const catCol = rec.category.padEnd(6);
        if (rec.status === 'delegated-to-flashmob') {
          process.stdout.write(`  [owner  ] ${idCol} (${catCol}) managed by ${rec.managedBy || FLASHMOB_OWNER} (use: crew-flashmob graph refresh)\n`);
        } else if (rec.status === 'installed' || rec.status === 'skipped-installed') {
          const verb = opts.mode === 'install' && rec.status === 'installed' ? 'added' : 'ok';
          process.stdout.write(`  [${verb.padEnd(7)}] ${idCol} (${catCol}) ${rec.description}\n`);
        } else if (rec.status === 'enclave-offline-check-only') {
          process.stdout.write(`  [enclave] ${idCol} (${catCol}) not installed (remote install disabled)\n`);
        } else if (rec.status === 'manual-required') {
          process.stdout.write(`  [manual ] ${idCol} (${catCol}) ${rec.note}\n`);
        } else {
          process.stdout.write(`  [failed ] ${idCol} (${catCol}) ${rec.command || ''} -> ${rec.error || `exit ${rec.exitCode}`}\n`);
        }
      },
    });
  } catch (err) {
    const exitCode = Number.isInteger(err && err.exitCode) ? err.exitCode : 1;
    const safeMsg = sanitizeTextForReport((err && err.message) || 'Installer failed', 300);
    if (wantsJson) {
      process.stderr.write(`${JSON.stringify({ ok: false, error: safeMsg, exitCode })}\n`);
    } else {
      process.stderr.write(`[dealmaker-install-tools] ${safeMsg}\n`);
    }
    return exitCode;
  }

  if (opts.json) {
    process.stdout.write(formatJsonReport(report, { maxBytes: MAX_JSON_REPORT_BYTES }));
  } else {
    const s = report.summary;
    process.stdout.write('\n');
    process.stdout.write(
      `Summary: total=${s.total} installed=${s.alreadyInstalled + s.installed} missing=${s.missing}`
      + ` newlyInstalled=${s.installed} failed=${s.failed}`
      + ` manualRequired=${s.manualRequired}`
      + (s.delegatedToFlashmob ? ` delegatedToFlashmob=${s.delegatedToFlashmob}` : '')
      + (s.enclaveOfflineOnly ? ` enclaveOfflineOnly=${s.enclaveOfflineOnly}` : '')
      + '\n'
    );
  }

  return report.exitCode;
}

if (require.main === module) {
  Promise.resolve(mainAsync(process.argv.slice(2)))
    .then((code) => {
      process.exit(typeof code === 'number' ? code : 0);
    })
    .catch((err) => {
      process.stderr.write(`[dealmaker-install-tools] ${sanitizeTextForReport((err && err.message) || 'Installer failed', 300)}\n`);
      process.exit(1);
    });
}

module.exports = {
  MIN_CREW_GRAPH_VERSION,
  TOOL_CATALOG,
  parseSemver,
  compareSemver,
  getCrewGraphVersion,
  TOOL_INSTALL_RECIPES,
  PACKAGE_MANAGER_BINARIES,
  CREW_GRAPH_RELEASE_TARGETS,
  ALLOWED_RELEASE_HOSTS,
  VALID_CATEGORIES,
  SCRUBBED_ENV_KEYS,
  HEADLESS_CHROME_PDF_FLAGS,
  MAX_JSON_REPORT_BYTES,
  scrubChildEnv,
  isEnclaveMode,
  normalizePlatform,
  normalizeArch,
  getCrewGraphReleaseAsset,
  parseSha256Sums,
  verifyBinarySha256,
  extractBinaryFromTarGz,
  extractBinaryFromZip,
  extractReleaseBinary,
  validateReleaseHttpsUrl,
  fetchHttpsBufferAsync,
  resolveCrewGraphInstallDir,
  installCrewGraphFromReleaseAsync,
  findExecutable,
  detectPackageManagers,
  detectToolBinary,
  selectTargetTools,
  parseArgs,
  resolveInstallCommand,
  resolveInstallPlan,
  resolveWindowsSafeInvocation,
  runInstaller,
  runInstallerAsync,
  formatJsonReport,
  printUsage,
  main,
  mainAsync,
};
