#!/usr/bin/env node
'use strict';

const { migrateCodexConfig } = require('./codex-config');
// DealMaker (Quota Quincy) — Hermetic 1-Command Cross-Platform 9-Harness Installer & Updater
// Repository: https://github.com/openasocket/DealMaker
// Zero external dependencies (Node.js >= 18 built-ins only).
// Security invariants (RT-GATE-10):
//   - shell: false ALWAYS on every child process spawn.
//   - Safe Windows .cmd/.bat shim resolution into directory-contained Node.js script paths.
//   - Child environment scrubbing stripping loader, shell, and git injection variables.
//   - Fail-closed TOML/JSON parsing and O_NOFOLLOW/O_EXCL atomic filesystem primitives.
//   - Superseded cache-version & standalone-skill pruning without clobbering sibling Crew plugins.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const {
  DEFAULT_MAX_CONFIG_BYTES,
  isPlainObject,
  assertNotSymlinkIfExists,
  assertNoSymlinksInTree,
  assertNoSymlinksUnderRoot,
  readBoundedRegularFileNoFollow,
  readBoundedFileIfExistsNoFollow,
  readJsonObjectNoFollow,
  writeFileAtomic: fsWriteFileAtomic,
  writeJsonAtomic: fsWriteJsonAtomic,
  appendLineNoFollow,
  copyTreeSafe,
  removePathSafe,
} = require('../lib/fs-safe');
const { syncCursorHarness, mergeCursorHooksJson } = require('./cursor-sync');
const {
  normalizeAntigravityMode,
  resolveAntigravityMode,
  applyAntigravityPluginMode,
  syncAntigravityGlobalRule,
} = require('./antigravity-mode');
const {
  PERSONA_ID_RE,
  CORE_PERSONA_IDS,
  CORE_PERSONA_PRIORITIES,
  MAX_DESCRIPTOR_BYTES,
  MIN_NON_CORE_PRIORITY,
  RESERVED_PERSONA_IDS,
  findDescriptorSensitiveViolation,
} = require('../hooks/ensemble');
const {
  VALID_TOOLING_MODES,
  normalizeToolingMode,
  findBinaryOnPath,
  resolveToolingPolicy,
  persistToolingConfig,
} = require('../hooks/tooling');

const PLUGIN_ID = 'dealmaker';
const REPO_SLUG = 'openasocket/DealMaker';
const REPO_URL = 'https://github.com/openasocket/DealMaker';
const REPO_GIT_URL = `${REPO_URL}.git`;
const MAX_PRESENCE_LINE_BYTES = 4096;
const MAX_CMD_SHIM_BYTES = 64 * 1024;

const SYNC_ITEMS = [
  'AGENTS.md',
  'README.md',
  'INSTALL.md',
  'SPEC.md',
  'CREW_PROTOCOL.md',
  'LICENSE',
  'package.json',
  'plugin.json',
  'crew-persona.json',
  'gemini-extension.json',
  '.claude-plugin',
  '.cursor-plugin',
  'rules',
  '.codex-plugin',
  '.github/copilot-instructions.md',
  '.github/plugin',
  '.grok-plugin',
  '.opencode',
  '.crew/sparks.example.yaml',
  '.crew/universe-links.json',
  'pi-extension',
  'agents',
  'skills',
  'hooks',
  'lib',
  'engine',
  'connectors',
  'scripts/install-tools.js',
  'assets',
  'favicon.ico',
];

const HARNESS_IDS = [
  'claude',
  'codex',
  'grok',
  'antigravity',
  'gemini',
  'copilot',
  'pi',
  'opencode',
  'cursor',
];

const HARNESS_LABELS = Object.freeze({
  claude: 'Claude Code',
  codex: 'OpenAI Codex',
  copilot: 'GitHub Copilot CLI',
  grok: 'Grok CLI',
  antigravity: 'Antigravity CLI',
  gemini: 'Gemini CLI',
  pi: 'Pi / Oh My Pi',
  opencode: 'OpenCode / Kilo Code',
  cursor: 'Cursor',
});

const ALLOWED_HARNESS_IDS = new Set(HARNESS_IDS);

function lstatIfExists(targetPath) {
  try {
    return fs.lstatSync(targetPath);
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
}

function parseHarnessList(rawValue, flagName = '--harness') {
  if (typeof rawValue !== 'string') {
    throw new Error(`Missing value for ${flagName} (allowed: ${HARNESS_IDS.join(', ')})`);
  }
  const trimmed = rawValue.trim();
  if (!trimmed) {
    throw new Error(`Empty value for ${flagName} (allowed: ${HARNESS_IDS.join(', ')})`);
  }
  const parsed = [];
  for (const part of trimmed.split(',')) {
    const id = part.trim().toLowerCase();
    if (!id) {
      throw new Error(`Empty harness entry in ${flagName}="${rawValue}" (allowed: ${HARNESS_IDS.join(', ')})`);
    }
    if (!ALLOWED_HARNESS_IDS.has(id)) {
      throw new Error(`Unsupported harness "${id}" in ${flagName} (allowed: ${HARNESS_IDS.join(', ')})`);
    }
    if (!parsed.includes(id)) {
      parsed.push(id);
    }
  }
  return parsed;
}

function normalizeSelectedHarnesses(rawHarnesses) {
  if (rawHarnesses === undefined || rawHarnesses === null) {
    return null;
  }
  if (typeof rawHarnesses === 'string') {
    return parseHarnessList(rawHarnesses, '--harness');
  }
  if (Array.isArray(rawHarnesses)) {
    if (rawHarnesses.length === 0) {
      throw new Error(`Empty value for --harness (allowed: ${HARNESS_IDS.join(', ')})`);
    }
    const normalized = [];
    for (const entry of rawHarnesses) {
      for (const id of parseHarnessList(String(entry), '--harness')) {
        if (!normalized.includes(id)) normalized.push(id);
      }
    }
    return normalized;
  }
  throw new Error(`Invalid harness selection (allowed: ${HARNESS_IDS.join(', ')})`);
}

const SAFE_PERSONA_ID_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const SAFE_TOOLING_SLUG_RE = /^[a-z0-9](?:[a-z0-9_-]{0,62}[a-z0-9])?$/;
const SAFE_THIRD_PARTY_PLUGIN_ID_RE = /^[A-Za-z0-9@][A-Za-z0-9._/@-]{0,127}$/;
const SHELL_META_RE = /[&|;<>^%!`$\r\n\0"'()\t]/;
// Allows parentheses so legitimate Windows paths like "Program Files (x86)" are not falsely rejected.
const SHIM_PATH_META_RE = /[&|;<>^%!`$\r\n\0"'\t]/;
const CONTROL_CHAR_RE = /[\r\n\0]/;
const CMD_EXT_RE = /\.(?:cmd|bat)[ .]*$/i;
const UNSAFE_ALWAYS_SCRIPT_EXT_RE = /\.(?:ps1|vbs|vbe|js|jse|wsf|wsh|msc)[ .]*$/i;
const UNSAFE_WIN_SCRIPT_EXT_RE = /\.(?:ps1|vbs|vbe|js|jse|wsf|wsh|msc)[ .]*$/i;

const DANGEROUS_ENV_EXACT = new Set([
  'NODE_OPTIONS',
  'NODE_PATH',
  'NODE_REPL_EXTERNAL_MODULE',
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'LD_AUDIT',
  'LD_DEBUG',
  'DYLD_INSERT_LIBRARIES',
  'DYLD_LIBRARY_PATH',
  'DYLD_FRAMEWORK_PATH',
  'DYLD_FALLBACK_LIBRARY_PATH',
  'DYLD_FORCE_FLAT_NAMESPACE',
  'GIT_SSH_COMMAND',
  'GIT_SSH',
  'GIT_EXEC_PATH',
  'GIT_TEMPLATE_DIR',
  'GIT_EXTERNAL_DIFF',
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_COMMON_DIR',
  'GIT_CONFIG',
  'GIT_CONFIG_PARAMETERS',
  'GIT_CONFIG_COUNT',
  'GIT_CONFIG_GLOBAL',
  'GIT_CONFIG_SYSTEM',
  'GIT_EDITOR',
  'GIT_SEQUENCE_EDITOR',
  'GIT_PAGER',
  'BASH_ENV',
  'ENV',
  'CDPATH',
  'PROMPT_COMMAND',
  'ZDOTDIR',
  'IFS',
  'SHELLOPTS',
  'PS4',
  'PYTHONSTARTUP',
  'PYTHONPATH',
  'PERL5OPT',
  'PERL5LIB',
  'RUBYOPT',
  'RUBYLIB',
]);

const DANGEROUS_ENV_PREFIXES = [
  'LD_',
  'DYLD_',
  'BASH_FUNC_',
  'GIT_CONFIG_KEY_',
  'GIT_CONFIG_VALUE_',
];

function scrubChildEnv(env = process.env) {
  const source = env && typeof env === 'object' ? env : {};
  const clean = {};
  for (const [key, val] of Object.entries(source)) {
    if (val === undefined || val === null) continue;
    const upper = String(key).toUpperCase();
    if (DANGEROUS_ENV_EXACT.has(upper)) continue;
    if (DANGEROUS_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix))) continue;
    clean[key] = String(val);
  }
  return clean;
}

function hasTrailingSpaceOrDot(rawPath) {
  const s = String(rawPath || '');
  if (!s) return true;
  const segments = s.split(/[\\/]/);
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') continue;
    if (/[ .]$/.test(seg)) return true;
  }
  return /[ .]$/.test(s);
}

function validateWindowsShimPath(targetPath) {
  if (typeof targetPath !== 'string' || !targetPath.trim()) {
    throw new Error('Unsafe Windows shim path: path must be a non-empty string');
  }
  if (/[%"\r\n\0]/.test(targetPath) || targetPath.endsWith('\\')) {
    throw new Error(
      `Unsafe Windows shim path "${targetPath}": contains disallowed quote, percent, control character, or trailing backslash`
    );
  }
  return targetPath;
}

function isContainedWithin(parentDir, childPath) {
  const rel = path.relative(parentDir, childPath);
  if (!rel || rel === '' || rel === '.' || rel === '..') return false;
  if (rel.startsWith(`..${path.sep}`) || rel.startsWith('../') || rel.startsWith('..\\')) return false;
  if (path.isAbsolute(rel)) return false;
  return true;
}

function resolveCmdShim(cmdPath) {
  if (typeof cmdPath !== 'string' || !cmdPath.trim()) return null;
  if (CONTROL_CHAR_RE.test(cmdPath) || SHIM_PATH_META_RE.test(cmdPath)) return null;
  if (!CMD_EXT_RE.test(cmdPath)) return null;
  if (hasTrailingSpaceOrDot(cmdPath)) return null;
  try {
    validateWindowsShimPath(cmdPath);
  } catch {
    return null;
  }

  let resolvedShim;
  let content;
  try {
    resolvedShim = path.resolve(cmdPath);
    content = readBoundedRegularFileNoFollow(resolvedShim, MAX_CMD_SHIM_BYTES, 'cmd shim');
  } catch {
    return null;
  }

  if (content.includes('\0')) return null;

  // Match all %dp0%\... or %~dp0\... references (both quoted and unquoted)
  const refRe = /(?:"%(?:~dp0|dp0%)[\\/]([^"\r\n]+)"|%(?:~dp0|dp0%)[\\/]([^\s"\r\n]+))/gi;
  const candidates = [];
  let match;
  while ((match = refRe.exec(content)) !== null) {
    const rawRel = String(match[1] !== undefined ? match[1] : match[2] || '');
    if (!rawRel) continue;
    // Skip Windows bundled node.exe lookup lines inside npm shims
    if (/^node(?:\.exe)?$/i.test(rawRel.trim())) continue;
    candidates.push(rawRel);
  }

  if (candidates.length === 0) return null;

  // Select script entrypoints (.js, .mjs, .cjs), preserving trailing spaces/dots for rejection below
  const scriptRefs = candidates.filter((c) => /\.(?:c|m)?js[ .]*$/i.test(c));
  if (scriptRefs.length === 0) return null;

  const shimDir = path.dirname(resolvedShim);
  let realShimDir;
  try {
    realShimDir = fs.realpathSync(shimDir);
  } catch {
    return null;
  }

  for (const relRaw of scriptRefs) {
    // Reject shell metacharacters, control chars, traversal, drive letters, or trailing spaces/dots
    if (CONTROL_CHAR_RE.test(relRaw) || SHIM_PATH_META_RE.test(relRaw)) return null;
    if (hasTrailingSpaceOrDot(relRaw)) return null;
    if (/^[A-Za-z]:/.test(relRaw) || relRaw.startsWith('/') || relRaw.startsWith('\\')) return null;

    const normalizedSegments = relRaw.split(/[\\/]+/);
    if (normalizedSegments.some((seg) => seg === '..' || seg === '')) return null;

    const candidatePath = path.resolve(shimDir, ...normalizedSegments);
    if (!isContainedWithin(shimDir, candidatePath)) return null;

    let stat;
    try {
      stat = fs.statSync(candidatePath);
    } catch {
      return null;
    }
    if (!stat.isFile()) return null;

    let realCandidate;
    try {
      realCandidate = fs.realpathSync(candidatePath);
    } catch {
      return null;
    }
    if (!isContainedWithin(realShimDir, realCandidate)) return null;

    return {
      command: process.execPath,
      scriptPath: realCandidate,
    };
  }

  return null;
}

function buildSafeSpawnSpec(binPath, args = [], opts = {}) {
  const platform = (opts && opts.platform) || process.platform;
  if (typeof binPath !== 'string' || !binPath.trim()) {
    throw new Error('Safe spawn blocked: binPath must be a non-empty string');
  }
  if (CONTROL_CHAR_RE.test(binPath)) {
    throw new Error('Safe spawn blocked: binPath contains NUL/CR/LF control characters');
  }
  if (hasTrailingSpaceOrDot(binPath)) {
    throw new Error('Safe spawn blocked: binPath has trailing space or dot');
  }
  if (!Array.isArray(args)) {
    throw new Error('Safe spawn blocked: args must be an array');
  }

  if (UNSAFE_ALWAYS_SCRIPT_EXT_RE.test(binPath)) {
    throw new Error(`Safe spawn blocked: disallowed script extension in "${binPath}"`);
  }
  if (platform === 'win32') {
    if (UNSAFE_WIN_SCRIPT_EXT_RE.test(binPath)) {
      throw new Error(`Safe spawn blocked: disallowed Windows script extension in "${binPath}"`);
    }
    validateWindowsShimPath(binPath);
  }

  const cleanArgs = [];
  for (let i = 0; i < args.length; i++) {
    const arg = String(args[i]);
    if (CONTROL_CHAR_RE.test(arg)) {
      throw new Error(`Safe spawn blocked: arg[${i}] contains NUL/CR/LF control characters`);
    }
    cleanArgs.push(arg);
  }

  if (CMD_EXT_RE.test(binPath)) {
    if (hasTrailingSpaceOrDot(binPath)) {
      throw new Error('Safe spawn blocked: .cmd/.bat path has trailing space or dot');
    }
    if (SHIM_PATH_META_RE.test(binPath)) {
      throw new Error('Safe spawn blocked: .cmd/.bat path contains disallowed shell metacharacters');
    }
    validateWindowsShimPath(binPath);
    for (let i = 0; i < cleanArgs.length; i++) {
      if (SHELL_META_RE.test(cleanArgs[i])) {
        throw new Error(`Safe spawn blocked: arg[${i}] for .cmd/.bat contains disallowed shell metacharacters`);
      }
    }
    const resolved = resolveCmdShim(binPath);
    if (!resolved) {
      throw new Error(`Safe spawn blocked: unresolvable or unsafe .cmd/.bat shim "${binPath}"`);
    }
    return {
      command: resolved.command,
      args: [resolved.scriptPath, ...cleanArgs],
      shell: false,
      options: { shell: false },
    };
  }

  return {
    command: binPath,
    args: cleanArgs,
    shell: false,
    options: { shell: false },
  };
}

function runSafeSpawn(binPath, args = [], opts = {}) {
  const spec = buildSafeSpawnSpec(binPath, args, { platform: opts.platform });
  const env = scrubChildEnv(opts.env || process.env);
  return spawnSync(spec.command, spec.args, {
    cwd: opts.cwd || process.cwd(),
    env,
    encoding: 'utf8',
    timeout: Number(opts.timeout) > 0 ? Number(opts.timeout) : 15000,
    shell: false,
  });
}

function stripTomlCommentOutsideQuotes(line) {
  let inDouble = false;
  let inSingle = false;
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inDouble) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inDouble = false;
      }
    } else if (inSingle) {
      if (ch === "'") {
        inSingle = false;
      }
    } else {
      if (ch === '"') {
        inDouble = true;
      } else if (ch === "'") {
        inSingle = true;
      } else if (ch === '#') {
        return line.slice(0, i);
      }
    }
  }
  return line;
}

function advanceTomlMultilineState(line, currentDelim) {
  let delim = currentDelim;
  let inDouble = false;
  let inSingle = false;
  let escaped = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (delim === '"""') {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if (line.startsWith('"""', i)) {
        delim = null;
        i += 2;
      }
      continue;
    }
    if (delim === "'''") {
      if (line.startsWith("'''", i)) {
        delim = null;
        i += 2;
      }
      continue;
    }
    if (inDouble) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inDouble = false;
      }
      continue;
    }
    if (inSingle) {
      if (ch === "'") {
        inSingle = false;
      }
      continue;
    }
    if (ch === '#') {
      break;
    }
    if (line.startsWith('"""', i)) {
      delim = '"""';
      i += 2;
    } else if (line.startsWith("'''", i)) {
      delim = "'''";
      i += 2;
    } else if (ch === '"') {
      inDouble = true;
    } else if (ch === "'") {
      inSingle = true;
    }
  }
  return delim;
}

function parseTomlSectionHeader(code) {
  if (!code.startsWith('[')) return null;
  if (code.startsWith('[[')) {
    if (!code.endsWith(']]') || code.length <= 4) return null;
    const inner = code.slice(2, -2).trim();
    if (!inner) return null;
    return { name: inner, isArray: true };
  }
  if (!code.endsWith(']') || code.length <= 2) return null;
  const inner = code.slice(1, -1).trim();
  if (!inner) return null;
  return { name: inner, isArray: false };
}

function decodeTomlEscape(text, pos) {
  if (pos >= text.length) {
    throw new Error('Malformed [plugins].enabled in Grok config.toml: unterminated escape sequence');
  }
  const ch = text[pos];
  switch (ch) {
    case '"':
      return { value: '"', nextPos: pos + 1 };
    case '\\':
      return { value: '\\', nextPos: pos + 1 };
    case 'b':
      return { value: '\b', nextPos: pos + 1 };
    case 'f':
      return { value: '\f', nextPos: pos + 1 };
    case 'n':
      return { value: '\n', nextPos: pos + 1 };
    case 'r':
      return { value: '\r', nextPos: pos + 1 };
    case 't':
      return { value: '\t', nextPos: pos + 1 };
    case 'u': {
      const hex = text.slice(pos + 1, pos + 5);
      if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
        throw new Error('Malformed [plugins].enabled in Grok config.toml: invalid \\uXXXX escape');
      }
      const cp = parseInt(hex, 16);
      if (cp >= 0xd800 && cp <= 0xdfff) {
        throw new Error('Malformed [plugins].enabled in Grok config.toml: invalid surrogate code point');
      }
      return { value: String.fromCodePoint(cp), nextPos: pos + 5 };
    }
    case 'U': {
      const hex = text.slice(pos + 1, pos + 9);
      if (!/^[0-9a-fA-F]{8}$/.test(hex)) {
        throw new Error('Malformed [plugins].enabled in Grok config.toml: invalid \\UXXXXXXXX escape');
      }
      const cp = parseInt(hex, 16);
      if (cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
        throw new Error('Malformed [plugins].enabled in Grok config.toml: out-of-range Unicode scalar');
      }
      return { value: String.fromCodePoint(cp), nextPos: pos + 9 };
    }
    default:
      throw new Error(`Malformed [plugins].enabled in Grok config.toml: invalid escape "\\${ch}"`);
  }
}

function parseTomlEnabledArray(lines, startLineIdx, rhsStartRaw) {
  const remainingLines = [rhsStartRaw, ...lines.slice(startLineIdx + 1)];
  const text = remainingLines.join('\n');
  let pos = 0;
  let lineIdx = startLineIdx;

  // Skip horizontal whitespace on the starting line before '['
  while (pos < text.length && (text[pos] === ' ' || text[pos] === '\t')) {
    pos += 1;
  }
  if (pos >= text.length || text[pos] !== '[') {
    throw new Error(
      'Malformed [plugins].enabled in Grok config.toml: expected TOML string array starting with "["'
    );
  }
  pos += 1; // consume '['

  const items = [];
  let expecting = 'item_or_end'; // 'item_or_end' | 'comma_or_end'

  while (pos < text.length) {
    const ch = text[pos];

    // Whitespace
    if (ch === ' ' || ch === '\t') {
      pos += 1;
      continue;
    }
    if (ch === '\n') {
      pos += 1;
      lineIdx += 1;
      continue;
    }

    // Comment
    if (ch === '#') {
      while (pos < text.length && text[pos] !== '\n') {
        pos += 1;
      }
      continue;
    }

    // Closing ']'
    if (ch === ']') {
      pos += 1;
      // Only horizontal whitespace and an optional '#...' comment may follow ']' on the same line
      while (pos < text.length && text[pos] !== '\n') {
        const tail = text[pos];
        if (tail === ' ' || tail === '\t') {
          pos += 1;
          continue;
        }
        if (tail === '#') {
          while (pos < text.length && text[pos] !== '\n') {
            pos += 1;
          }
          break;
        }
        throw new Error(
          'Malformed [plugins].enabled in Grok config.toml: unexpected trailing content after "]"'
        );
      }
      return { items, endLineIdx: lineIdx };
    }

    if (expecting === 'comma_or_end') {
      if (ch !== ',') {
        throw new Error(
          'Malformed [plugins].enabled in Grok config.toml: expected "," or "]" between array elements'
        );
      }
      pos += 1;
      expecting = 'item_or_end';
      continue;
    }

    // expecting === 'item_or_end'
    if (ch === ',') {
      throw new Error(
        'Malformed [plugins].enabled in Grok config.toml: unexpected "," in string array'
      );
    }

    if (text.startsWith('"""', pos)) {
      pos += 3;
      if (text[pos] === '\n') {
        pos += 1;
        lineIdx += 1;
      }
      let val = '';
      let closed = false;
      while (pos < text.length) {
        if (text.startsWith('"""', pos)) {
          let quoteCount = 0;
          while (text[pos + quoteCount] === '"') quoteCount += 1;
          if (quoteCount > 5) {
            throw new Error(
              'Malformed [plugins].enabled in Grok config.toml: too many consecutive quotes in multiline basic string'
            );
          }
          val += '"'.repeat(quoteCount - 3);
          pos += quoteCount;
          closed = true;
          break;
        }
        const cur = text[pos];
        if (cur === '\\') {
          // Line-ending backslash trims trailing horizontal whitespace + newline + leading whitespace/newlines
          let look = pos + 1;
          while (look < text.length && (text[look] === ' ' || text[look] === '\t')) look += 1;
          if (text[look] === '\n') {
            pos = look + 1;
            lineIdx += 1;
            while (pos < text.length && (text[pos] === ' ' || text[pos] === '\t' || text[pos] === '\n')) {
              if (text[pos] === '\n') lineIdx += 1;
              pos += 1;
            }
            continue;
          }
          const esc = decodeTomlEscape(text, pos + 1);
          val += esc.value;
          pos = esc.nextPos;
          continue;
        }
        if (cur === '\n') {
          lineIdx += 1;
        }
        val += cur;
        pos += 1;
      }
      if (!closed) {
        throw new Error(
          'Malformed [plugins].enabled in Grok config.toml: unclosed multiline basic string'
        );
      }
      items.push(val);
      expecting = 'comma_or_end';
      continue;
    }

    if (text.startsWith("'''", pos)) {
      pos += 3;
      if (text[pos] === '\n') {
        pos += 1;
        lineIdx += 1;
      }
      let val = '';
      let closed = false;
      while (pos < text.length) {
        if (text.startsWith("'''", pos)) {
          let quoteCount = 0;
          while (text[pos + quoteCount] === "'") quoteCount += 1;
          if (quoteCount > 5) {
            throw new Error(
              'Malformed [plugins].enabled in Grok config.toml: too many consecutive quotes in multiline literal string'
            );
          }
          val += "'".repeat(quoteCount - 3);
          pos += quoteCount;
          closed = true;
          break;
        }
        if (text[pos] === '\n') {
          lineIdx += 1;
        }
        val += text[pos];
        pos += 1;
      }
      if (!closed) {
        throw new Error(
          'Malformed [plugins].enabled in Grok config.toml: unclosed multiline literal string'
        );
      }
      items.push(val);
      expecting = 'comma_or_end';
      continue;
    }

    if (ch === '"') {
      pos += 1;
      let val = '';
      let closed = false;
      while (pos < text.length) {
        const cur = text[pos];
        if (cur === '\n') {
          break;
        }
        if (cur === '\\') {
          const esc = decodeTomlEscape(text, pos + 1);
          val += esc.value;
          pos = esc.nextPos;
          continue;
        }
        if (cur === '"') {
          pos += 1;
          closed = true;
          break;
        }
        val += cur;
        pos += 1;
      }
      if (!closed) {
        throw new Error('Malformed [plugins].enabled in Grok config.toml: unclosed basic string');
      }
      items.push(val);
      expecting = 'comma_or_end';
      continue;
    }

    if (ch === "'") {
      pos += 1;
      let val = '';
      let closed = false;
      while (pos < text.length) {
        const cur = text[pos];
        if (cur === '\n') {
          break;
        }
        if (cur === "'") {
          pos += 1;
          closed = true;
          break;
        }
        val += cur;
        pos += 1;
      }
      if (!closed) {
        throw new Error('Malformed [plugins].enabled in Grok config.toml: unclosed literal string');
      }
      items.push(val);
      expecting = 'comma_or_end';
      continue;
    }

    throw new Error(
      'Malformed [plugins].enabled in Grok config.toml: array elements must be valid TOML strings'
    );
  }

  throw new Error('Malformed [plugins].enabled in Grok config.toml: unclosed array "["');
}

function mergeGrokEnabledPluginsToml(tomlText = '', pluginId = PLUGIN_ID) {
  const targetId = String(pluginId || '').trim();
  if (!SAFE_PERSONA_ID_RE.test(targetId)) {
    throw new Error(
      `Invalid Grok pluginId "${pluginId}": must match ${SAFE_PERSONA_ID_RE}`
    );
  }

  const normalized = String(tomlText == null ? '' : tomlText).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized === '' ? [] : normalized.split('\n');
  // Avoid trailing ghost empty element from trailing newline
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }

  const outLines = [];
  const extraPluginLines = [];
  const collectedIds = [];
  const seenIds = new Set();

  const addEntry = (candidate) => {
    if (typeof candidate !== 'string') return;
    if (!SAFE_THIRD_PARTY_PLUGIN_ID_RE.test(candidate) || candidate.includes('..')) return;
    if (!seenIds.has(candidate)) {
      seenIds.add(candidate);
      collectedIds.push(candidate);
    }
  };

  let currentSection = '';
  let currentSectionIsArray = false;
  let inDuplicatePlugins = false;
  let firstPluginsHeaderIdx = -1;
  let firstEnabledInsertIdx = -1;
  let multilineDelim = null;

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i];

    if (multilineDelim !== null) {
      multilineDelim = advanceTomlMultilineState(rawLine, multilineDelim);
      if (currentSection === 'plugins' && !currentSectionIsArray && inDuplicatePlugins) {
        extraPluginLines.push(rawLine);
      } else {
        outLines.push(rawLine);
      }
      continue;
    }

    const code = stripTomlCommentOutsideQuotes(rawLine).trim();
    const header = parseTomlSectionHeader(code);
    if (header) {
      currentSection = header.name;
      currentSectionIsArray = header.isArray;
      if (currentSection === 'plugins' && !currentSectionIsArray) {
        if (firstPluginsHeaderIdx === -1) {
          firstPluginsHeaderIdx = outLines.length;
          inDuplicatePlugins = false;
          outLines.push(rawLine);
        } else {
          inDuplicatePlugins = true;
        }
      } else {
        inDuplicatePlugins = false;
        outLines.push(rawLine);
      }
      continue;
    }

    if (currentSection === 'plugins' && !currentSectionIsArray) {
      const enabledMatch = rawLine.match(/^\s*enabled\s*=\s*([\s\S]*)$/);
      if (enabledMatch) {
        if (firstEnabledInsertIdx === -1 && !inDuplicatePlugins) {
          firstEnabledInsertIdx = outLines.length;
        }
        const parsed = parseTomlEnabledArray(lines, i, enabledMatch[1]);
        for (const item of parsed.items) {
          addEntry(item);
        }
        i = parsed.endLineIdx;
        // Drop old/duplicate enabled key; one normalized key will be inserted below
        continue;
      }
      if (inDuplicatePlugins) {
        multilineDelim = advanceTomlMultilineState(rawLine, null);
        if (rawLine.trim() !== '') {
          extraPluginLines.push(rawLine);
        }
        continue;
      }
    }

    multilineDelim = advanceTomlMultilineState(rawLine, null);
    outLines.push(rawLine);
  }

  addEntry(targetId);

  const normalizedLine = `enabled = [${collectedIds.map((id) => JSON.stringify(id)).join(', ')}]`;
  const insertBlock = [normalizedLine, ...extraPluginLines];

  if (firstPluginsHeaderIdx === -1) {
    if (outLines.length > 0 && outLines[outLines.length - 1].trim() !== '') {
      outLines.push('');
    }
    outLines.push('[plugins]');
    outLines.push(...insertBlock);
  } else if (firstEnabledInsertIdx >= 0) {
    outLines.splice(firstEnabledInsertIdx, 0, ...insertBlock);
  } else {
    outLines.splice(firstPluginsHeaderIdx + 1, 0, ...insertBlock);
  }

  return `${outLines.join('\n')}\n`;
}

function readPackageVersion(repoRoot) {
  try {
    const pkg = readJsonObjectNoFollow(path.join(repoRoot, 'package.json'), {
      maxBytes: DEFAULT_MAX_CONFIG_BYTES,
      label: 'package.json',
      allowMissing: true,
      fallback: null,
    });
    if (pkg && typeof pkg.version === 'string' && pkg.version.trim()) {
      return pkg.version.trim();
    }
  } catch {
    // Fallback below
  }
  return '0.2.5';
}

function syncBundleToDir(repoRoot, destDir, dryRun = false, boundaryDir = null) {
  const synced = [];
  if (!dryRun) {
    if (boundaryDir) {
      assertNoSymlinksUnderRoot(destDir, boundaryDir, 'sync destination dir');
    }
    assertNotSymlinkIfExists(destDir, 'sync destination dir');
    assertNoSymlinksInTree(destDir, 'sync destination dir');
    fs.mkdirSync(destDir, { recursive: true });
  }
  for (const item of SYNC_ITEMS) {
    const src = path.join(repoRoot, item);
    const srcStat = lstatIfExists(src);
    if (!srcStat) continue;
    if (srcStat.isSymbolicLink()) {
      throw new Error(`Refusing symlink in source bundle: ${src}`);
    }
    const dst = path.join(destDir, item);
    if (!dryRun) {
      copyTreeSafe(src, dst, {
        label: `bundle item ${item}`,
        boundaryDir: boundaryDir || destDir,
        excludeNames: ['.git', 'node_modules', '.DS_Store'],
      });
    }
    synced.push(item);
  }
  return synced;
}

function writeJsonAtomic(filePath, data, dryRun = false, opts = {}) {
  if (dryRun) {
    const serialized = JSON.stringify(data, null, 2);
    if (typeof serialized !== 'string') {
      throw new Error(`Cannot serialize ${opts.label || 'JSON file'} to JSON`);
    }
    return;
  }
  fsWriteJsonAtomic(filePath, data, { mode: 0o600, ...opts });
}

function writeTextAtomic(filePath, text, dryRun = false, opts = {}) {
  const normalized = String(text).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (dryRun) return;
  fsWriteFileAtomic(filePath, normalized, { mode: 0o600, ...opts });
}

function resolveCrewConfigDir(home, env = process.env) {
  const effectiveEnv = env && typeof env === 'object' ? env : process.env;
  if (typeof effectiveEnv.CREW_CONFIG_DIR === 'string' && effectiveEnv.CREW_CONFIG_DIR.trim()) {
    return path.resolve(effectiveEnv.CREW_CONFIG_DIR.trim());
  }
  const resolvedHome = path.resolve(home || effectiveEnv.HOME || effectiveEnv.USERPROFILE || os.homedir());
  const configBase =
    typeof effectiveEnv.XDG_CONFIG_HOME === 'string' && effectiveEnv.XDG_CONFIG_HOME.trim()
      ? path.resolve(effectiveEnv.XDG_CONFIG_HOME.trim())
      : path.join(resolvedHome, '.config');
  return path.join(configBase, 'crew');
}

function validateRepoRelativeToolingPath(rawPath, fieldName, repoRoot) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    throw new Error(`crew-persona.json ${fieldName} must be a non-empty relative path`);
  }
  if (rawPath !== rawPath.trim()) {
    throw new Error(`crew-persona.json ${fieldName} must not have leading or trailing whitespace`);
  }
  if (CONTROL_CHAR_RE.test(rawPath)) {
    throw new Error(`crew-persona.json ${fieldName} must not contain NUL or control characters`);
  }
  if (
    rawPath.startsWith('/') ||
    rawPath.startsWith('\\') ||
    rawPath.startsWith('~') ||
    rawPath.includes('\\') ||
    /^[A-Za-z]:/.test(rawPath) ||
    path.isAbsolute(rawPath) ||
    path.posix.isAbsolute(rawPath) ||
    path.win32.isAbsolute(rawPath)
  ) {
    throw new Error(
      `crew-persona.json ${fieldName} must be a relative repo-contained path (got "${rawPath}")`
    );
  }
  const segments = rawPath.split('/');
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    throw new Error(
      `crew-persona.json ${fieldName} must not contain traversal or empty path segments (got "${rawPath}")`
    );
  }
  if (hasTrailingSpaceOrDot(rawPath)) {
    throw new Error(
      `crew-persona.json ${fieldName} must not contain trailing spaces or dots (got "${rawPath}")`
    );
  }
  const resolvedRoot = path.resolve(repoRoot);
  const candidate = path.resolve(resolvedRoot, ...segments);
  if (!isContainedWithin(resolvedRoot, candidate)) {
    throw new Error(
      `crew-persona.json ${fieldName} escapes repository root (got "${rawPath}")`
    );
  }
  assertNoSymlinksUnderRoot(candidate, resolvedRoot, `crew-persona.json ${fieldName}`);
  return rawPath;
}

function validateToolingSlugArray(rawList, fieldName) {
  if (!Array.isArray(rawList)) {
    throw new Error(`crew-persona.json ${fieldName} must be an array of safe slug strings`);
  }
  for (let i = 0; i < rawList.length; i += 1) {
    const item = rawList[i];
    if (typeof item !== 'string' || !SAFE_TOOLING_SLUG_RE.test(item)) {
      throw new Error(
        `crew-persona.json ${fieldName}[${i}] must be a safe slug string matching ${SAFE_TOOLING_SLUG_RE}`
      );
    }
  }
  return rawList;
}

function loadAndValidatePersonaManifest(repoRoot) {
  const manifestPath = path.join(repoRoot, 'crew-persona.json');
  let rawText;
  try {
    rawText = readBoundedRegularFileNoFollow(manifestPath, MAX_DESCRIPTOR_BYTES, 'crew-persona.json');
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      throw new Error(`Missing crew-persona.json at ${manifestPath}`);
    }
    throw err;
  }

  if (rawText.includes('\0')) {
    throw new Error('crew-persona.json contains NUL byte');
  }
  const sensitive = findDescriptorSensitiveViolation(rawText);
  if (sensitive) {
    throw new Error(`crew-persona.json censorship violation (${sensitive})`);
  }

  let manifest;
  try {
    manifest = JSON.parse(rawText);
  } catch (err) {
    throw new Error(`crew-persona.json is invalid JSON: ${err.message}`);
  }

  if (!isPlainObject(manifest)) {
    throw new Error('crew-persona.json must be a JSON object');
  }
  if (manifest.schemaVersion !== 1) {
    throw new Error(`crew-persona.json schemaVersion must be 1 (got ${manifest.schemaVersion})`);
  }
  if (typeof manifest.id !== 'string' || !PERSONA_ID_RE.test(manifest.id) || RESERVED_PERSONA_IDS.has(manifest.id)) {
    throw new Error(`crew-persona.json invalid id "${manifest.id}"`);
  }
  if (typeof manifest.handle !== 'string' || !manifest.handle.trim()) {
    throw new Error('crew-persona.json handle must be a non-empty string');
  }
  if (typeof manifest.version !== 'string' || !manifest.version.trim()) {
    throw new Error('crew-persona.json version must be a non-empty string');
  }
  if (!['universal', 'domaincraft', 'community'].includes(manifest.kind)) {
    throw new Error(`crew-persona.json invalid kind "${manifest.kind}"`);
  }
  if (typeof manifest.squad !== 'string' || !manifest.squad.trim()) {
    throw new Error('crew-persona.json squad must be a non-empty string');
  }
  if (!Number.isInteger(manifest.pipelinePriority) || manifest.pipelinePriority <= 0) {
    throw new Error('crew-persona.json pipelinePriority must be a positive integer');
  }
  const isCoreUniversal = manifest.kind === 'universal' && CORE_PERSONA_IDS.has(manifest.id);
  if (isCoreUniversal) {
    if (manifest.pipelinePriority !== CORE_PERSONA_PRIORITIES[manifest.id]) {
      throw new Error(
        `crew-persona.json pipelinePriority for core persona "${manifest.id}" must be ${CORE_PERSONA_PRIORITIES[manifest.id]}`
      );
    }
  } else if (manifest.pipelinePriority < MIN_NON_CORE_PRIORITY) {
    throw new Error(
      `crew-persona.json non-core pipelinePriority must be >= ${MIN_NON_CORE_PRIORITY}`
    );
  }
  if (manifest.storeFile !== `.${manifest.id}.json`) {
    throw new Error(
      `crew-persona.json storeFile must equal ".${manifest.id}.json" (got "${manifest.storeFile}")`
    );
  }
  if (typeof manifest.wireEnvelope !== 'string' || !manifest.wireEnvelope.trim()) {
    throw new Error('crew-persona.json wireEnvelope must be a non-empty string');
  }
  if (
    !Array.isArray(manifest.alterEgos) ||
    manifest.alterEgos.length === 0 ||
    !manifest.alterEgos.every(
      (a) =>
        a &&
        typeof a === 'object' &&
        typeof a.id === 'string' &&
        a.id.trim().length > 0 &&
        typeof a.name === 'string' &&
        a.name.trim().length > 0
    )
  ) {
    throw new Error('crew-persona.json alterEgos must be a non-empty array of {id, name}');
  }
  if (typeof manifest.themePosture !== 'string' || !manifest.themePosture.trim()) {
    throw new Error('crew-persona.json themePosture must be a non-empty string');
  }
  if (
    !Array.isArray(manifest.gates) ||
    manifest.gates.length === 0 ||
    !manifest.gates.every((g) => typeof g === 'string' && g.trim().length > 0)
  ) {
    throw new Error('crew-persona.json gates must be a non-empty array of strings');
  }
  if (typeof manifest.pushbackDomain !== 'string' || !manifest.pushbackDomain.trim()) {
    throw new Error('crew-persona.json pushbackDomain must be a non-empty string');
  }
  if (
    !Array.isArray(manifest.skills) ||
    manifest.skills.length === 0 ||
    !manifest.skills.every((s) => typeof s === 'string' && s.trim().length > 0)
  ) {
    throw new Error('crew-persona.json skills must be a non-empty array of strings');
  }
  if (typeof manifest.memoryNamespace !== 'string' || !manifest.memoryNamespace.trim()) {
    throw new Error('crew-persona.json memoryNamespace must be a non-empty string');
  }
  if (typeof manifest.enclaveAware !== 'boolean') {
    throw new Error('crew-persona.json enclaveAware must be a boolean');
  }
  if (typeof manifest.installerScript !== 'string' || !manifest.installerScript.trim()) {
    throw new Error('crew-persona.json installerScript must be a non-empty string');
  }

  if (manifest.tooling !== undefined) {
    if (!isPlainObject(manifest.tooling)) {
      throw new Error('crew-persona.json tooling must be a plain object');
    }
    if (manifest.tooling.engine !== undefined) {
      validateRepoRelativeToolingPath(manifest.tooling.engine, 'tooling.engine', repoRoot);
    }
    if (manifest.tooling.toolInstaller !== undefined) {
      validateRepoRelativeToolingPath(manifest.tooling.toolInstaller, 'tooling.toolInstaller', repoRoot);
    }
    if (manifest.tooling.datasets !== undefined) {
      validateToolingSlugArray(manifest.tooling.datasets, 'tooling.datasets');
    }
    if (manifest.tooling.foundryBuiltins !== undefined) {
      validateToolingSlugArray(manifest.tooling.foundryBuiltins, 'tooling.foundryBuiltins');
    }
  }

  return manifest;
}

function registerCrewPresence({ repoRoot, home, env = process.env, dryRun = false }) {
  const manifest = loadAndValidatePersonaManifest(repoRoot);
  const crewDir = resolveCrewConfigDir(home, env);
  const registryDir = path.join(crewDir, 'registry');
  const personasDir = path.join(registryDir, 'personas');
  const descriptorPath = path.join(personasDir, `${manifest.id}.json`);
  const presencePath = path.join(registryDir, 'presence.jsonl');

  const presenceEvent = {
    tsIso: new Date().toISOString(),
    event: 'installed',
    id: manifest.id,
    handle: manifest.handle,
    version: manifest.version,
    pipelinePriority: manifest.pipelinePriority,
    storeFile: manifest.storeFile,
  };
  const presenceLine = `${JSON.stringify(presenceEvent)}\n`;
  if (presenceLine.includes('\r') || Buffer.byteLength(presenceLine, 'utf8') >= MAX_PRESENCE_LINE_BYTES) {
    throw new Error('Crew presence event must be LF-only and strictly < 4096 bytes');
  }

  const descriptor = { ...manifest };
  delete descriptor.installerTargets;

  if (!dryRun) {
    assertNotSymlinkIfExists(crewDir, 'crew config dir');
    assertNotSymlinkIfExists(registryDir, 'registry dir');
    assertNotSymlinkIfExists(personasDir, 'registry personas dir');
    assertNotSymlinkIfExists(descriptorPath, 'persona descriptor');
    assertNotSymlinkIfExists(presencePath, 'presence log');

    writeJsonAtomic(descriptorPath, descriptor, false, {
      label: 'persona descriptor',
      boundaryDir: crewDir,
    });
    appendLineNoFollow(presencePath, presenceLine, {
      mode: 0o600,
      label: 'presence log',
      boundaryDir: crewDir,
    });
  }

  return {
    status: dryRun ? 'would-register' : 'registered',
    id: manifest.id,
    handle: manifest.handle,
    version: manifest.version,
    pipelinePriority: manifest.pipelinePriority,
    storeFile: manifest.storeFile,
    crewConfigDir: crewDir,
    descriptorPath,
    presencePath,
    presenceEvent,
  };
}

function pruneSupersededVersions(versionParentDir, keepVersion, dryRun = false, boundaryDir = null) {
  const pruned = [];
  const effectiveBoundary = boundaryDir || versionParentDir;
  const parentStat = boundaryDir
    ? assertNoSymlinksUnderRoot(versionParentDir, boundaryDir, 'version parent dir')
    : assertNotSymlinkIfExists(versionParentDir, 'version parent dir');
  if (!parentStat || !parentStat.isDirectory()) return pruned;
  const entries = fs.readdirSync(versionParentDir, { withFileTypes: true });
  for (const ent of entries) {
    if (ent.name === keepVersion) continue;
    const full = path.join(versionParentDir, ent.name);
    if (!dryRun) {
      removePathSafe(full, {
        label: 'superseded version',
        recursive: true,
        boundaryDir: effectiveBoundary,
      });
    }
    pruned.push(full);
  }
  return pruned;
}

function prunePrefixedEntries(parentDir, prefix, exactKeep = null, dryRun = false, boundaryDir = null) {
  const pruned = [];
  const effectiveBoundary = boundaryDir || parentDir;
  const parentStat = boundaryDir
    ? assertNoSymlinksUnderRoot(parentDir, boundaryDir, 'prune parent dir')
    : assertNotSymlinkIfExists(parentDir, 'prune parent dir');
  if (!parentStat || !parentStat.isDirectory()) return pruned;
  const entries = fs.readdirSync(parentDir, { withFileTypes: true });
  for (const ent of entries) {
    if (!ent.name.startsWith(prefix)) continue;
    if (exactKeep && ent.name === exactKeep) continue;
    const full = path.join(parentDir, ent.name);
    if (!dryRun) {
      removePathSafe(full, {
        label: 'prefixed entry',
        recursive: true,
        boundaryDir: effectiveBoundary,
      });
    }
    pruned.push(full);
  }
  return pruned;
}

function syncOrPruneStandaloneSkills(
  repoRoot,
  skillsRoot,
  { mirrorSkills = false, dryRun = false, boundaryDir = null } = {}
) {
  const mirrored = [];
  const pruned = [];
  const effectiveBoundary = boundaryDir || skillsRoot;

  if (mirrorSkills) {
    const srcSkills = path.join(repoRoot, 'skills');
    const srcSkillsStat = lstatIfExists(srcSkills);
    if (!srcSkillsStat || !srcSkillsStat.isDirectory()) {
      return { mirrored, pruned };
    }
    if (!dryRun) {
      if (boundaryDir) {
        assertNoSymlinksUnderRoot(skillsRoot, boundaryDir, 'standalone skills dir');
      }
      assertNotSymlinkIfExists(skillsRoot, 'standalone skills dir');
      fs.mkdirSync(skillsRoot, { recursive: true });
    }
    for (const ent of fs.readdirSync(srcSkills, { withFileTypes: true })) {
      if (!ent.isDirectory() || ent.isSymbolicLink()) continue;
      if (ent.name !== PLUGIN_ID && !ent.name.startsWith(`${PLUGIN_ID}-`)) continue;
      const skillSrc = path.join(srcSkills, ent.name);
      const skillMd = lstatIfExists(path.join(skillSrc, 'SKILL.md'));
      if (!skillMd || !skillMd.isFile()) continue;
      const target = path.join(skillsRoot, ent.name);
      if (!dryRun) {
        copyTreeSafe(skillSrc, target, {
          label: `standalone skill ${ent.name}`,
          boundaryDir: effectiveBoundary,
          excludeNames: ['.git', 'node_modules', '.DS_Store'],
        });
      }
      mirrored.push(target);
    }
    return { mirrored, pruned };
  }

  // Default (mirrorSkills === false): prune stale standalone dealmaker / dealmaker-* dirs without touching siblings.
  const rootStat = boundaryDir
    ? assertNoSymlinksUnderRoot(skillsRoot, boundaryDir, 'standalone skills dir')
    : assertNotSymlinkIfExists(skillsRoot, 'standalone skills dir');
  if (!rootStat || !rootStat.isDirectory()) {
    return { mirrored, pruned };
  }
  for (const ent of fs.readdirSync(skillsRoot, { withFileTypes: true })) {
    if (ent.name !== PLUGIN_ID && !ent.name.startsWith(`${PLUGIN_ID}-`)) continue;
    const full = path.join(skillsRoot, ent.name);
    if (!dryRun) {
      removePathSafe(full, {
        label: 'stale standalone skill',
        recursive: true,
        boundaryDir: effectiveBoundary,
      });
    }
    pruned.push(full);
  }
  return { mirrored, pruned };
}

function readRepoCommitSha(repoRoot, env = process.env) {
  try {
    if (!fs.existsSync(path.join(repoRoot, '.git'))) return '';
    const gitBin = findBinaryOnPath('git', env);
    if (!gitBin) return '';
    const res = runSafeSpawn(gitBin, ['-C', repoRoot, 'rev-parse', '--short', 'HEAD'], { env });
    if (res.status === 0) {
      const sha = String(res.stdout || '').trim();
      if (/^[0-9a-fA-F]{7,64}$/.test(sha)) return sha;
    }
  } catch {
    // Fallback to HEAD
  }
  return '';
}

function mergeCodexConfigToml(tomlText = '', pluginId = PLUGIN_ID, repoGitUrl = REPO_GIT_URL) {
  const targetId = String(pluginId || '').trim();
  if (!SAFE_PERSONA_ID_RE.test(targetId)) {
    throw new Error(`Invalid Codex pluginId "${pluginId}": must match ${SAFE_PERSONA_ID_RE}`);
  }
  const normalized = String(tomlText == null ? '' : tomlText).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized === '' ? [] : normalized.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }

  const mpHeader = `marketplaces.${targetId}`;
  const pluginHeader = `plugins."${targetId}@${targetId}"`;
  const outLines = [];

  let currentSection = '';
  let currentSectionIsArray = false;
  let sawMarketplace = false;
  let sawPlugin = false;
  let wroteMpFields = false;
  let sawPluginEnabled = false;
  let multilineDelim = null;

  const flushMarketplaceIfNeeded = () => {
    if (!currentSectionIsArray && currentSection === mpHeader && !wroteMpFields) {
      outLines.push('source_type = "git"');
      outLines.push(`source = "${repoGitUrl}"`);
      wroteMpFields = true;
    }
  };

  const flushPluginIfNeeded = () => {
    if (!currentSectionIsArray && currentSection === pluginHeader && !sawPluginEnabled) {
      outLines.push('enabled = true');
      sawPluginEnabled = true;
    }
  };

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i];

    if (multilineDelim !== null) {
      multilineDelim = advanceTomlMultilineState(rawLine, multilineDelim);
      outLines.push(rawLine);
      continue;
    }

    const code = stripTomlCommentOutsideQuotes(rawLine).trim();
    const header = parseTomlSectionHeader(code);
    if (header) {
      flushMarketplaceIfNeeded();
      flushPluginIfNeeded();
      currentSection = header.name;
      currentSectionIsArray = header.isArray;
      if (!currentSectionIsArray && currentSection === mpHeader) {
        sawMarketplace = true;
        wroteMpFields = false;
      } else if (!currentSectionIsArray && currentSection === pluginHeader) {
        sawPlugin = true;
        sawPluginEnabled = false;
      }
      outLines.push(rawLine);
      continue;
    }

    if (!currentSectionIsArray && currentSection === mpHeader) {
      if (/^(?:source_type|source|path)\s*=/.test(code)) {
        if (!wroteMpFields) {
          outLines.push('source_type = "git"');
          outLines.push(`source = "${repoGitUrl}"`);
          wroteMpFields = true;
        }
        multilineDelim = advanceTomlMultilineState(rawLine, null);
        continue;
      }
    }

    if (!currentSectionIsArray && currentSection === pluginHeader) {
      if (/^enabled\s*=/.test(code)) {
        if (!sawPluginEnabled) {
          outLines.push('enabled = true');
          sawPluginEnabled = true;
        }
        multilineDelim = advanceTomlMultilineState(rawLine, null);
        continue;
      }
    }

    multilineDelim = advanceTomlMultilineState(rawLine, null);
    outLines.push(rawLine);
  }

  flushMarketplaceIfNeeded();
  flushPluginIfNeeded();

  if (!sawMarketplace) {
    if (outLines.length > 0 && outLines[outLines.length - 1].trim() !== '') {
      outLines.push('');
    }
    outLines.push(`[${mpHeader}]`);
    outLines.push('source_type = "git"');
    outLines.push(`source = "${repoGitUrl}"`);
  }

  if (!sawPlugin) {
    if (outLines.length > 0 && outLines[outLines.length - 1].trim() !== '') {
      outLines.push('');
    }
    outLines.push(`[${pluginHeader}]`);
    outLines.push('enabled = true');
  }

  return `${outLines.join('\n')}\n`;
}

function updateGrokRegistryFile(
  registryPath,
  installDir,
  version,
  dryRun = false,
  commitSha = '',
  boundaryDir = null
) {
  if (boundaryDir) {
    assertNoSymlinksUnderRoot(registryPath, boundaryDir, 'Grok registry.json');
  }
  const prunedKeys = [];
  const canonicalKey = `${PLUGIN_ID}-local`;
  const rawObj = readJsonObjectNoFollow(registryPath, {
    maxBytes: DEFAULT_MAX_CONFIG_BYTES,
    label: 'Grok registry.json',
    allowMissing: true,
    fallback: {},
  });

  // Strip stray top-level dealmaker / dealmaker-* keys outside reg.repos
  for (const key of Object.keys(rawObj)) {
    if (key !== 'version' && key !== 'repos' && (key === PLUGIN_ID || /^dealmaker-/i.test(key))) {
      prunedKeys.push(key);
    }
  }

  if (rawObj.repos !== undefined && !isPlainObject(rawObj.repos)) {
    throw new Error(`Expected JSON object for "repos" in Grok registry.json (${registryPath})`);
  }
  const repos = isPlainObject(rawObj.repos) ? { ...rawObj.repos } : {};

  for (const key of Object.keys(repos)) {
    if (key !== canonicalKey && (key === PLUGIN_ID || /^dealmaker-/i.test(key))) {
      delete repos[key];
      prunedKeys.push(key);
    }
  }

  const nowIso = new Date().toISOString();
  const existing = isPlainObject(repos[canonicalKey]) ? repos[canonicalKey] : null;
  repos[canonicalKey] = {
    kind: {
      type: 'Git',
      url: REPO_URL,
      commit: commitSha || (existing && isPlainObject(existing.kind) && existing.kind.commit) || 'HEAD',
    },
    installed_at: (existing && typeof existing.installed_at === 'string' && existing.installed_at) || nowIso,
    updated_at: nowIso,
    path: installDir,
    plugins: { [PLUGIN_ID]: {} },
  };

  const next = {
    version: typeof rawObj.version === 'number' ? rawObj.version : 1,
    repos,
  };
  writeJsonAtomic(registryPath, next, dryRun, {
    label: 'Grok registry.json',
    ...(boundaryDir ? { boundaryDir } : {}),
  });

  return prunedKeys;
}

function isClaudeProfileDirectory(dirPath) {
  try {
    const st = fs.lstatSync(dirPath);
    if (st.isSymbolicLink() || !st.isDirectory()) return false;
    for (const marker of ['settings.json', '.claude.json', 'plugins', 'projects']) {
      if (lstatIfExists(path.join(dirPath, marker)) !== null) return true;
    }
    return false;
  } catch {
    return false;
  }
}

function discoverClaudeConfigRoots(home, env = process.env, binaryPath = null) {
  const explicit =
    env && typeof env.CLAUDE_CONFIG_DIR === 'string' && env.CLAUDE_CONFIG_DIR.trim()
      ? env.CLAUDE_CONFIG_DIR.trim()
      : '';
  if (explicit) {
    const root = path.resolve(explicit);
    return lstatIfExists(root) !== null || binaryPath ? [root] : [];
  }

  const roots = [];
  const defaultRoot = path.join(home, '.claude');
  if (lstatIfExists(defaultRoot) !== null || binaryPath) {
    roots.push(defaultRoot);
  }

  try {
    const homeSt = fs.lstatSync(home);
    if (!homeSt.isSymbolicLink() && homeSt.isDirectory()) {
      const entries = fs.readdirSync(home).sort();
      for (const name of entries) {
        if (!/^\.claude-[A-Za-z0-9._-]+$/.test(name)) continue;
        const candidate = path.join(home, name);
        if (isClaudeProfileDirectory(candidate)) {
          roots.push(candidate);
        }
      }
    }
  } catch {
    // Ignore unreadable home directory
  }

  return roots;
}

function syncSingleClaudeConfigRoot({
  repoRoot,
  version,
  claudeRoot,
  dryRun,
  mirrorSkills = false,
  noHooks = false,
}) {
  const marketplaceDir = path.join(claudeRoot, 'plugins', 'marketplaces', PLUGIN_ID);
  const cacheParentDir = path.join(claudeRoot, 'plugins', 'cache', PLUGIN_ID, PLUGIN_ID);
  const cacheVersionDir = path.join(cacheParentDir, version);
  const settingsPath = path.join(claudeRoot, 'settings.json');
  const installedPath = path.join(claudeRoot, 'plugins', 'installed_plugins.json');
  const knownMarketplacesPath = path.join(claudeRoot, 'plugins', 'known_marketplaces.json');
  const standaloneSkillsDir = path.join(claudeRoot, 'skills');

  assertNotSymlinkIfExists(claudeRoot, 'Claude config dir');
  assertNoSymlinksUnderRoot(settingsPath, claudeRoot, 'Claude settings.json');
  assertNoSymlinksUnderRoot(installedPath, claudeRoot, 'Claude installed_plugins.json');
  assertNoSymlinksUnderRoot(knownMarketplacesPath, claudeRoot, 'Claude known_marketplaces.json');
  assertNoSymlinksUnderRoot(marketplaceDir, claudeRoot, 'Claude marketplace dir');
  assertNoSymlinksUnderRoot(cacheVersionDir, claudeRoot, 'Claude versioned cache dir');
  assertNoSymlinksUnderRoot(standaloneSkillsDir, claudeRoot, 'Claude standalone skills dir');

  // Validate existing JSON files fail-closed BEFORE mutating disk
  const settings = readJsonObjectNoFollow(settingsPath, {
    maxBytes: DEFAULT_MAX_CONFIG_BYTES,
    label: 'Claude settings.json',
    allowMissing: true,
    fallback: {},
  });
  if (settings.enabledPlugins === undefined) {
    settings.enabledPlugins = {};
  } else if (!isPlainObject(settings.enabledPlugins)) {
    throw new Error(`Expected JSON object for "enabledPlugins" in Claude settings.json (${settingsPath})`);
  }

  const installed = readJsonObjectNoFollow(installedPath, {
    maxBytes: DEFAULT_MAX_CONFIG_BYTES,
    label: 'Claude installed_plugins.json',
    allowMissing: true,
    fallback: { version: 2, plugins: {} },
  });
  if (installed.version === undefined) {
    installed.version = 2;
  }
  if (installed.plugins === undefined) {
    installed.plugins = {};
  } else if (!isPlainObject(installed.plugins)) {
    throw new Error(`Expected JSON object for "plugins" in Claude installed_plugins.json (${installedPath})`);
  }

  const knownMarketplaces = readJsonObjectNoFollow(knownMarketplacesPath, {
    maxBytes: DEFAULT_MAX_CONFIG_BYTES,
    label: 'Claude known_marketplaces.json',
    allowMissing: true,
    fallback: {},
  });

  const actions = [];
  syncBundleToDir(repoRoot, marketplaceDir, dryRun, claudeRoot);
  actions.push(`sync marketplace -> ${marketplaceDir}`);
  syncBundleToDir(repoRoot, cacheVersionDir, dryRun, claudeRoot);
  actions.push(`sync versioned cache -> ${cacheVersionDir}`);

  const prunedVersions = pruneSupersededVersions(cacheParentDir, version, dryRun, claudeRoot);
  if (prunedVersions.length > 0) {
    actions.push(`prune ${prunedVersions.length} superseded cache version(s)`);
  }

  const skillRes = syncOrPruneStandaloneSkills(repoRoot, standaloneSkillsDir, {
    mirrorSkills,
    dryRun,
    boundaryDir: claudeRoot,
  });
  if (skillRes.mirrored.length > 0) {
    actions.push(`mirror ${skillRes.mirrored.length} standalone skill(s) -> ${standaloneSkillsDir}`);
  }
  if (skillRes.pruned.length > 0) {
    actions.push(`prune ${skillRes.pruned.length} stale standalone skill(s)`);
  }

  const nowIso = new Date().toISOString();

  settings.enabledPlugins[`${PLUGIN_ID}@${PLUGIN_ID}`] = !noHooks;
  writeJsonAtomic(settingsPath, settings, dryRun, {
    label: 'Claude settings.json',
    boundaryDir: claudeRoot,
  });
  actions.push(
    noHooks
      ? `keep ${PLUGIN_ID}@${PLUGIN_ID} disabled in settings.json (--no-hooks)`
      : `enable ${PLUGIN_ID}@${PLUGIN_ID} in settings.json`
  );

  const prevList = Array.isArray(installed.plugins[`${PLUGIN_ID}@${PLUGIN_ID}`])
    ? installed.plugins[`${PLUGIN_ID}@${PLUGIN_ID}`]
    : [];
  const prevEntry = prevList.find((e) => isPlainObject(e) && e.scope === 'user');
  installed.plugins[`${PLUGIN_ID}@${PLUGIN_ID}`] = [
    {
      scope: 'user',
      installPath: cacheVersionDir,
      version,
      installedAt: (prevEntry && typeof prevEntry.installedAt === 'string' && prevEntry.installedAt) || nowIso,
      lastUpdated: nowIso,
    },
  ];
  writeJsonAtomic(installedPath, installed, dryRun, {
    label: 'Claude installed_plugins.json',
    boundaryDir: claudeRoot,
  });
  actions.push('update installed_plugins.json');

  knownMarketplaces[PLUGIN_ID] = {
    source: { source: 'directory', path: marketplaceDir },
    installLocation: marketplaceDir,
    lastUpdated: nowIso,
  };
  writeJsonAtomic(knownMarketplacesPath, knownMarketplaces, dryRun, {
    label: 'Claude known_marketplaces.json',
    boundaryDir: claudeRoot,
  });
  actions.push('update known_marketplaces.json');

  return {
    claudeRoot,
    targetDir: cacheVersionDir,
    pruned: [...prunedVersions, ...skillRes.pruned],
    actions,
  };
}

function syncClaudeHarness({ repoRoot, version, home, env, dryRun, mirrorSkills = false, noHooks = false }) {
  const binaryPath = findBinaryOnPath('claude', env);
  const roots = discoverClaudeConfigRoots(home, env, binaryPath);
  const defaultClaudeRoot = path.join(home, '.claude');
  const defaultTargetDir = path.join(defaultClaudeRoot, 'plugins', 'cache', PLUGIN_ID, PLUGIN_ID, version);

  if (roots.length === 0) {
    return {
      id: 'claude',
      name: 'Claude Code',
      detected: false,
      binaryPath: null,
      status: 'skipped',
      targetDir: defaultTargetDir,
      profiles: [],
      pruned: [],
      actions: [],
    };
  }

  const syncedRoots = [];
  const allPruned = [];
  const allActions = [];
  for (const claudeRoot of roots) {
    const res = syncSingleClaudeConfigRoot({
      repoRoot,
      version,
      claudeRoot,
      dryRun,
      mirrorSkills,
      noHooks,
    });
    syncedRoots.push(res);
    allPruned.push(...res.pruned);
    allActions.push(...res.actions);
  }

  const profiles = roots.map((r) => path.basename(r));
  if (roots.length > 1) {
    allActions.unshift(`sync across ${roots.length} profiles (${profiles.join(', ')})`);
  }

  return {
    id: 'claude',
    name: 'Claude Code',
    detected: true,
    binaryPath,
    status: dryRun ? 'would-sync' : 'synced',
    targetDir: syncedRoots[0].targetDir,
    profiles,
    pruned: allPruned,
    actions: allActions,
  };
}

function syncCodexHarness({ repoRoot, version, home, env, dryRun, mirrorSkills = false }) {
  const codexRoot = env.CODEX_HOME || path.join(home, '.codex');
  const binaryPath = findBinaryOnPath('codex', env);
  const detected = Boolean(binaryPath) || lstatIfExists(codexRoot) !== null;

  const pluginsRoot = path.join(codexRoot, 'plugins');
  const cacheRoot = path.join(pluginsRoot, 'cache');
  const cacheParentDir = path.join(cacheRoot, PLUGIN_ID, PLUGIN_ID);
  const cacheVersionDir = path.join(cacheParentDir, version);
  const marketplacesRoot = path.join(pluginsRoot, 'marketplaces');
  const marketplaceDir = path.join(marketplacesRoot, PLUGIN_ID);
  const configTomlPath = path.join(codexRoot, 'config.toml');
  const standaloneSkillsDir = path.join(codexRoot, 'skills');

  if (!detected) {
    return {
      id: 'codex',
      name: 'OpenAI Codex',
      detected: false,
      binaryPath: null,
      status: 'skipped',
      targetDir: cacheVersionDir,
      pruned: [],
      actions: [],
    };
  }

  assertNotSymlinkIfExists(codexRoot, 'Codex config dir');
  assertNoSymlinksUnderRoot(pluginsRoot, codexRoot, 'Codex plugins dir');
  assertNoSymlinksUnderRoot(cacheVersionDir, codexRoot, 'Codex versioned cache dir');
  assertNoSymlinksUnderRoot(marketplaceDir, codexRoot, 'Codex marketplace dir');
  assertNoSymlinksUnderRoot(configTomlPath, codexRoot, 'Codex config.toml');
  assertNoSymlinksUnderRoot(standaloneSkillsDir, codexRoot, 'Codex standalone skills dir');

  migrateCodexConfig({ home, env, binary: binaryPath, dryRun });

  const actions = [];
  syncBundleToDir(repoRoot, cacheVersionDir, dryRun, codexRoot);
  actions.push(`sync versioned cache -> ${cacheVersionDir}`);

  const marketplacesStat = assertNoSymlinksUnderRoot(marketplacesRoot, codexRoot, 'Codex marketplaces dir');
  if (marketplacesStat) {
    syncBundleToDir(repoRoot, marketplaceDir, dryRun, codexRoot);
    actions.push(`sync marketplace -> ${marketplaceDir}`);
  }

  const existingCodexToml =
    readBoundedFileIfExistsNoFollow(configTomlPath, DEFAULT_MAX_CONFIG_BYTES, 'Codex config.toml') || '';
  const mergedCodexToml = mergeCodexConfigToml(existingCodexToml, PLUGIN_ID, REPO_GIT_URL);
  if (mergedCodexToml !== existingCodexToml) {
    writeTextAtomic(configTomlPath, mergedCodexToml, dryRun, {
      label: 'Codex config.toml',
      boundaryDir: codexRoot,
    });
    actions.push(`merge [marketplaces.${PLUGIN_ID}] (source_type = "git") in config.toml`);
  }

  const skillRes = syncOrPruneStandaloneSkills(repoRoot, standaloneSkillsDir, {
    mirrorSkills,
    dryRun,
    boundaryDir: codexRoot,
  });
  if (skillRes.mirrored.length > 0) {
    actions.push(`mirror ${skillRes.mirrored.length} standalone skill(s) -> ${standaloneSkillsDir}`);
  }
  if (skillRes.pruned.length > 0) {
    actions.push(`prune ${skillRes.pruned.length} stale standalone skill(s)`);
  }

  const prunedVersions = pruneSupersededVersions(cacheParentDir, version, dryRun, codexRoot);
  const prunedTempCache = prunePrefixedEntries(cacheRoot, 'plugin-install-', null, dryRun, codexRoot);
  const prunedTempPlugins = prunePrefixedEntries(pluginsRoot, 'plugin-install-', null, dryRun, codexRoot);
  const pruned = [...prunedVersions, ...prunedTempCache, ...prunedTempPlugins, ...skillRes.pruned];
  if (prunedVersions.length + prunedTempCache.length + prunedTempPlugins.length > 0) {
    actions.push(
      `prune ${prunedVersions.length + prunedTempCache.length + prunedTempPlugins.length} superseded version / stale temp dir(s)`
    );
  }

  return {
    id: 'codex',
    name: 'OpenAI Codex',
    detected: true,
    binaryPath,
    status: dryRun ? 'would-sync' : 'synced',
    targetDir: cacheVersionDir,
    pruned,
    actions,
  };
}

function syncGrokHarness({ repoRoot, version, home, env, dryRun }) {
  const grokRoot = path.join(home, '.grok');
  const binaryPath = findBinaryOnPath('grok', env);
  const detected = Boolean(binaryPath) || lstatIfExists(grokRoot) !== null;

  const canonicalFolder = `${PLUGIN_ID}-local`;
  const installedRoot = path.join(grokRoot, 'installed-plugins');
  const installDir = path.join(installedRoot, canonicalFolder);
  const configTomlPath = path.join(grokRoot, 'config.toml');
  const installedRegistryPath = path.join(installedRoot, 'registry.json');

  if (!detected) {
    return {
      id: 'grok',
      name: 'Grok CLI',
      detected: false,
      binaryPath: null,
      status: 'skipped',
      targetDir: installDir,
      pruned: [],
      actions: [],
    };
  }

  assertNotSymlinkIfExists(grokRoot, 'Grok config dir');
  assertNoSymlinksUnderRoot(configTomlPath, grokRoot, 'Grok config.toml');
  assertNoSymlinksUnderRoot(installedRoot, grokRoot, 'Grok installed-plugins dir');
  assertNoSymlinksUnderRoot(installDir, grokRoot, 'Grok install dir');
  assertNoSymlinksUnderRoot(installedRegistryPath, grokRoot, 'Grok registry.json');

  // Validate existing config.toml & registry.json fail-closed before mutating disk
  const existingToml =
    readBoundedFileIfExistsNoFollow(configTomlPath, DEFAULT_MAX_CONFIG_BYTES, 'Grok config.toml') || '';
  const mergedToml = mergeGrokEnabledPluginsToml(existingToml, PLUGIN_ID);

  // Validate registry.json structure before modifying disk
  const existingRegCheck = readJsonObjectNoFollow(installedRegistryPath, {
    maxBytes: DEFAULT_MAX_CONFIG_BYTES,
    label: 'Grok registry.json',
    allowMissing: true,
    fallback: {},
  });
  if (existingRegCheck.repos !== undefined && !isPlainObject(existingRegCheck.repos)) {
    throw new Error(`Expected JSON object for "repos" in Grok registry.json (${installedRegistryPath})`);
  }

  const actions = [];
  syncBundleToDir(repoRoot, installDir, dryRun, grokRoot);
  actions.push(`sync installed plugin -> ${installDir}`);

  const prunedDirs = prunePrefixedEntries(installedRoot, `${PLUGIN_ID}-`, canonicalFolder, dryRun, grokRoot);
  const legacyPlainDir = path.join(installedRoot, PLUGIN_ID);
  const legacyStat = lstatIfExists(legacyPlainDir);
  if (legacyStat) {
    if (!dryRun) {
      removePathSafe(legacyPlainDir, {
        label: 'Grok legacy plugin dir',
        recursive: true,
        boundaryDir: grokRoot,
      });
    }
    prunedDirs.push(legacyPlainDir);
  }
  const prunedKeys = [];

  writeTextAtomic(configTomlPath, mergedToml, dryRun, {
    label: 'Grok config.toml',
    boundaryDir: grokRoot,
  });
  actions.push('merge [plugins].enabled in config.toml');

  const commitSha = readRepoCommitSha(repoRoot, env);
  const regKeys = updateGrokRegistryFile(
    installedRegistryPath,
    installDir,
    version,
    dryRun,
    commitSha,
    grokRoot
  );
  prunedKeys.push(...regKeys);
  actions.push(`update installed-plugins/registry.json (repos["${canonicalFolder}"])`);

  const pruned = [...prunedDirs, ...prunedKeys.map((k) => `registry:${k}`)];
  if (pruned.length > 0) {
    actions.push(`prune ${pruned.length} duplicate dealmaker dir/key(s)`);
  }

  return {
    id: 'grok',
    name: 'Grok CLI',
    detected: true,
    binaryPath,
    status: dryRun ? 'would-sync' : 'synced',
    targetDir: installDir,
    pruned,
    actions,
  };
}

function syncAntigravityHarness({ repoRoot, home, env, dryRun, antigravityMode }) {
  const geminiRoot = path.join(home, '.gemini');
  const pluginsRoot = path.join(geminiRoot, 'config', 'plugins');
  const agyCliDir = path.join(geminiRoot, 'antigravity-cli');
  const binaryPath = findBinaryOnPath('agy', env) || findBinaryOnPath('antigravity', env);
  const detected =
    Boolean(binaryPath) || lstatIfExists(pluginsRoot) !== null || lstatIfExists(agyCliDir) !== null;
  const targetDir = path.join(pluginsRoot, PLUGIN_ID);
  const resolvedMode = normalizeAntigravityMode(antigravityMode, '--antigravity-mode');

  if (!detected) {
    return {
      id: 'antigravity',
      name: 'Antigravity CLI',
      detected: false,
      binaryPath: null,
      status: 'skipped',
      targetDir,
      antigravityMode: resolvedMode,
      pruned: [],
      actions: [],
    };
  }

  assertNotSymlinkIfExists(geminiRoot, 'Gemini config dir');
  assertNoSymlinksUnderRoot(pluginsRoot, geminiRoot, 'Antigravity plugins dir');
  assertNoSymlinksUnderRoot(targetDir, geminiRoot, 'Antigravity plugin dir');
  assertNoSymlinksUnderRoot(path.join(targetDir, 'agents'), geminiRoot, 'Antigravity agents dir');
  const disabledAgentsDir = path.join(targetDir, 'agents.disabled');
  assertNoSymlinksUnderRoot(disabledAgentsDir, geminiRoot, 'Antigravity disabled agents dir');
  assertNoSymlinksUnderRoot(path.join(geminiRoot, 'GEMINI.md'), geminiRoot, 'Antigravity GEMINI.md');

  const actions = [`sync plugin bundle -> ${targetDir} (mode=${resolvedMode})`];

  if (!dryRun) {
    if (resolvedMode === 'agents' && lstatIfExists(disabledAgentsDir)) {
      removePathSafe(disabledAgentsDir, {
        label: 'Antigravity disabled agents dir',
        recursive: true,
        boundaryDir: geminiRoot,
      });
    }
    syncBundleToDir(repoRoot, targetDir, false, geminiRoot);
    applyAntigravityPluginMode(targetDir, resolvedMode);
    if (lstatIfExists(targetDir)) {
      syncAntigravityGlobalRule(home, resolvedMode);
    }
  }

  actions.push(
    resolvedMode === 'skills'
      ? `apply mode=${resolvedMode} (agents -> agents.disabled, sync GEMINI.md rule)`
      : `apply mode=${resolvedMode} (agents active, remove GEMINI.md 1x rule)`
  );

  return {
    id: 'antigravity',
    name: 'Antigravity CLI',
    detected: true,
    binaryPath,
    status: dryRun ? 'would-sync' : 'synced',
    targetDir,
    antigravityMode: resolvedMode,
    pruned: [],
    actions,
  };
}

function syncGeminiHarness({ repoRoot, home, env, dryRun }) {
  const geminiRoot = path.join(home, '.gemini');
  const extensionsRoot = path.join(geminiRoot, 'extensions');
  const binaryPath = findBinaryOnPath('gemini', env);
  const detected = Boolean(binaryPath) || lstatIfExists(extensionsRoot) !== null;
  const targetDir = path.join(extensionsRoot, PLUGIN_ID);

  if (!detected) {
    return {
      id: 'gemini',
      name: 'Gemini CLI',
      detected: false,
      binaryPath: null,
      status: 'skipped',
      targetDir,
      pruned: [],
      actions: [],
    };
  }

  assertNotSymlinkIfExists(geminiRoot, 'Gemini config dir');
  assertNoSymlinksUnderRoot(extensionsRoot, geminiRoot, 'Gemini extensions dir');
  assertNoSymlinksUnderRoot(targetDir, geminiRoot, 'Gemini extension target dir');

  syncBundleToDir(repoRoot, targetDir, dryRun, geminiRoot);
  return {
    id: 'gemini',
    name: 'Gemini CLI',
    detected: true,
    binaryPath,
    status: dryRun ? 'would-sync' : 'synced',
    targetDir,
    pruned: [],
    actions: [`sync extension bundle -> ${targetDir}`],
  };
}

function syncCopilotHarness({ repoRoot, home, env, dryRun }) {
  const copilotRoot = path.join(home, '.copilot');
  const xdgConfig = env.XDG_CONFIG_HOME || path.join(home, '.config');
  const xdgCopilot = path.join(xdgConfig, 'github-copilot');
  const binaryPath = findBinaryOnPath('copilot', env);
  const detected =
    Boolean(binaryPath) || lstatIfExists(copilotRoot) !== null || lstatIfExists(xdgCopilot) !== null;
  const targetDir = path.join(copilotRoot, 'plugins', PLUGIN_ID);

  if (!detected) {
    return {
      id: 'copilot',
      name: 'GitHub Copilot CLI',
      detected: false,
      binaryPath: null,
      status: 'skipped',
      targetDir,
      pruned: [],
      actions: [],
    };
  }

  assertNotSymlinkIfExists(copilotRoot, 'Copilot config dir');
  assertNoSymlinksUnderRoot(targetDir, copilotRoot, 'Copilot plugin target dir');

  syncBundleToDir(repoRoot, targetDir, dryRun, copilotRoot);
  return {
    id: 'copilot',
    name: 'GitHub Copilot CLI',
    detected: true,
    binaryPath,
    status: dryRun ? 'would-sync' : 'synced',
    targetDir,
    pruned: [],
    actions: [`sync copilot plugin -> ${targetDir}`],
  };
}

function syncPiHarness({ repoRoot, home, env, dryRun }) {
  const piRoot = path.join(home, '.pi');
  const ompRoot = path.join(home, '.omp');
  const binaryPath = findBinaryOnPath('pi', env) || findBinaryOnPath('omp', env);
  const detected = Boolean(binaryPath) || lstatIfExists(piRoot) !== null || lstatIfExists(ompRoot) !== null;
  const targetDir = path.join(piRoot, 'agent', 'extensions', PLUGIN_ID);

  if (!detected) {
    return {
      id: 'pi',
      name: 'Pi / Oh My Pi',
      detected: false,
      binaryPath: null,
      status: 'skipped',
      targetDir,
      pruned: [],
      actions: [],
    };
  }

  assertNotSymlinkIfExists(piRoot, 'Pi config dir');
  assertNoSymlinksUnderRoot(targetDir, piRoot, 'Pi extension target dir');

  const hasOmp = lstatIfExists(ompRoot) !== null;
  const ompTarget = path.join(ompRoot, 'agent', 'extensions', PLUGIN_ID);
  if (hasOmp) {
    assertNotSymlinkIfExists(ompRoot, 'Oh My Pi config dir');
    assertNoSymlinksUnderRoot(ompTarget, ompRoot, 'Oh My Pi extension target dir');
  }

  const actions = [];
  syncBundleToDir(repoRoot, targetDir, dryRun, piRoot);
  actions.push(`sync pi extension bundle -> ${targetDir}`);

  if (hasOmp) {
    syncBundleToDir(repoRoot, ompTarget, dryRun, ompRoot);
    actions.push(`sync oh-my-pi extension bundle -> ${ompTarget}`);
  }

  return {
    id: 'pi',
    name: 'Pi / Oh My Pi',
    detected: true,
    binaryPath,
    status: dryRun ? 'would-sync' : 'synced',
    targetDir,
    pruned: [],
    actions,
  };
}

function syncOpenCodeHarness({ repoRoot, home, env, dryRun }) {
  const xdgConfig = env.XDG_CONFIG_HOME || path.join(home, '.config');
  const opencodeRoot = path.join(xdgConfig, 'opencode');
  const legacyOpencodeRoot = path.join(home, '.config', 'opencode');
  const binaryPath = findBinaryOnPath('opencode', env) || findBinaryOnPath('kilo', env);
  const detected =
    Boolean(binaryPath) ||
    lstatIfExists(opencodeRoot) !== null ||
    lstatIfExists(legacyOpencodeRoot) !== null;

  const activeRoot =
    lstatIfExists(opencodeRoot) !== null
      ? opencodeRoot
      : lstatIfExists(legacyOpencodeRoot) !== null
        ? legacyOpencodeRoot
        : opencodeRoot;

  const bundleDir = path.join(activeRoot, PLUGIN_ID);
  const pluginEntryFile = path.join(activeRoot, 'plugins', `${PLUGIN_ID}.mjs`);

  if (!detected) {
    return {
      id: 'opencode',
      name: 'OpenCode / Kilo Code',
      detected: false,
      binaryPath: null,
      status: 'skipped',
      targetDir: pluginEntryFile,
      pruned: [],
      actions: [],
    };
  }

  assertNotSymlinkIfExists(activeRoot, 'OpenCode config dir');
  assertNoSymlinksUnderRoot(bundleDir, activeRoot, 'OpenCode bundle dir');
  assertNoSymlinksUnderRoot(pluginEntryFile, activeRoot, 'OpenCode ESM plugin shim');

  syncBundleToDir(repoRoot, bundleDir, dryRun, activeRoot);
  const shimSource = [
    '// Auto-synced by DealMaker install-all.js — preserves relative hooks/ and skills/ resolution.',
    `export { assembleContextPayload, loadBundledSkills, default } from '../${PLUGIN_ID}/.opencode/plugins/${PLUGIN_ID}.mjs';`,
    '',
  ].join('\n');
  writeTextAtomic(pluginEntryFile, shimSource, dryRun, {
    label: 'OpenCode ESM plugin shim',
    boundaryDir: activeRoot,
  });

  return {
    id: 'opencode',
    name: 'OpenCode / Kilo Code',
    detected: true,
    binaryPath,
    status: dryRun ? 'would-sync' : 'synced',
    targetDir: pluginEntryFile,
    pruned: [],
    actions: [
      `sync bundle -> ${bundleDir}`,
      `write ESM plugin shim -> ${pluginEntryFile}`,
    ],
  };
}

function maybePullRepo({ repoRoot, env = process.env, dryRun = false, noPull = true } = {}) {
  if (dryRun || noPull) {
    return { attempted: false, status: 'skipped', reason: dryRun ? 'dry-run' : 'no-pull' };
  }
  if (!fs.existsSync(path.join(repoRoot, '.git'))) {
    return { attempted: false, status: 'skipped', reason: 'not-a-git-repo' };
  }
  const gitBin = findBinaryOnPath('git', env);
  if (!gitBin) {
    return { attempted: false, status: 'skipped', reason: 'git-not-found' };
  }

  const branchRes = runSafeSpawn(gitBin, ['-C', repoRoot, 'rev-parse', '--abbrev-ref', 'HEAD'], { env });
  if (branchRes.error || branchRes.status !== 0) {
    return { attempted: false, status: 'skipped', reason: 'git-branch-error' };
  }
  const branch = String(branchRes.stdout || '').trim();
  if (branch !== 'main') {
    return { attempted: false, status: 'skipped', reason: 'not-on-main-branch', branch };
  }

  const remoteRes = runSafeSpawn(gitBin, ['-C', repoRoot, 'remote', 'get-url', 'origin'], { env });
  if (remoteRes.error || remoteRes.status !== 0 || !String(remoteRes.stdout || '').trim()) {
    return { attempted: false, status: 'skipped', reason: 'no-origin-remote' };
  }

  const statusRes = runSafeSpawn(gitBin, ['-C', repoRoot, 'status', '--porcelain'], { env });
  if (statusRes.error || statusRes.status !== 0) {
    return { attempted: false, status: 'skipped', reason: 'git-status-error' };
  }
  if (String(statusRes.stdout || '').trim() !== '') {
    return { attempted: false, status: 'skipped', reason: 'dirty-working-tree' };
  }

  const pullRes = runSafeSpawn(gitBin, ['-C', repoRoot, 'pull', '--ff-only', 'origin', 'main', '--tags'], { env });
  const ok = !pullRes.error && pullRes.status === 0;
  return {
    attempted: true,
    status: ok ? 'updated' : 'failed',
    code: pullRes.status,
    ...(pullRes.error ? { error: String(pullRes.error.message || pullRes.error) } : {}),
  };
}

function syncAllHarnesses(options = {}) {
  const env = options.env && typeof options.env === 'object' ? options.env : process.env;
  const repoRoot = path.resolve(options.repoRoot || path.resolve(__dirname, '..'));
  const home = path.resolve(options.homeDir || env.HOME || env.USERPROFILE || os.homedir());
  const dryRun = Boolean(options.dryRun);
  // autoPull defaults OFF unless explicitly opted in via pull: true or noPull: false.
  const noPull = options.noPull !== undefined ? Boolean(options.noPull) : !Boolean(options.pull);
  const mirrorSkills = Boolean(options.mirrorSkills);
  const noHooks =
    options.noHooks === true || String((env && env.CREW_MANAGED_INSTALL) || '').trim() === '1';

  // Pull BEFORE reading package version so an updated checkout is reflected in the versioned cache path.
  const pull = maybePullRepo({ repoRoot, env, dryRun, noPull });
  const version = readPackageVersion(repoRoot);

  const toolingPolicy = resolveToolingPolicy({
    sloptimizeMode: options.sloptimizeMode,
    graphNavigationMode: options.graphNavigationMode,
    env,
    homeDir: home,
  });
  const antigravityMode = resolveAntigravityMode(options, env);

  const selectedHarnesses = normalizeSelectedHarnesses(
    options.harnesses !== undefined ? options.harnesses : options.harness
  );
  const selectedSet = selectedHarnesses ? new Set(selectedHarnesses) : null;
  const ctx = { repoRoot, version, home, env, dryRun, antigravityMode, mirrorSkills, noHooks };

  const harnessRunners = [
    { id: 'claude', run: () => syncClaudeHarness(ctx) },
    { id: 'codex', run: () => syncCodexHarness(ctx) },
    { id: 'grok', run: () => syncGrokHarness(ctx) },
    { id: 'antigravity', run: () => syncAntigravityHarness(ctx) },
    { id: 'gemini', run: () => syncGeminiHarness(ctx) },
    { id: 'copilot', run: () => syncCopilotHarness(ctx) },
    { id: 'pi', run: () => syncPiHarness(ctx) },
    { id: 'opencode', run: () => syncOpenCodeHarness(ctx) },
    {
      id: 'cursor',
      run: () => {
        const res = syncCursorHarness({
          rootDir: ctx.repoRoot,
          pluginId: PLUGIN_ID,
          version: ctx.version,
          env: ctx.env,
          home: ctx.home,
          dryRun: ctx.dryRun,
          noHooks: ctx.noHooks,
          syncItems: SYNC_ITEMS,
        });
        return {
          ...res,
          name: res.name || res.harness || HARNESS_LABELS.cursor,
          actions: Array.isArray(res.actions) ? res.actions : res.action ? [res.action] : [],
        };
      },
    },
  ];

  const harnesses = harnessRunners.map(({ id, run }) => {
    if (selectedSet && !selectedSet.has(id)) {
      return {
        id,
        name: HARNESS_LABELS[id] || id,
        detected: false,
        selected: false,
        binaryPath: null,
        status: 'skipped',
        targetDir: null,
        pruned: [],
        actions: ['skipped (not selected)'],
      };
    }
    try {
      const result = run();
      return {
        ...result,
        name: result.name || result.harness || HARNESS_LABELS[id] || id,
        selected: true,
      };
    } catch (err) {
      return {
        id,
        name: HARNESS_LABELS[id] || id,
        detected: true,
        selected: true,
        binaryPath: null,
        status: 'error',
        error: err && err.message ? String(err.message) : String(err),
        targetDir: null,
        pruned: [],
        actions: [],
      };
    }
  });

  // Shared standalone skills directory (~/.agents/skills): mirror if --mirror-skills, otherwise prune stale dealmaker dirs.
  const sharedAgentsDir = path.join(home, '.agents');
  const sharedSkillsDir = path.join(sharedAgentsDir, 'skills');
  let sharedSkills = { dir: sharedSkillsDir, mirrored: [], pruned: [] };
  if (mirrorSkills || lstatIfExists(sharedSkillsDir) !== null) {
    try {
      assertNotSymlinkIfExists(sharedAgentsDir, 'shared agents dir');
      assertNoSymlinksUnderRoot(sharedSkillsDir, sharedAgentsDir, 'shared standalone skills dir');
      const res = syncOrPruneStandaloneSkills(repoRoot, sharedSkillsDir, {
        mirrorSkills,
        dryRun,
        boundaryDir: sharedAgentsDir,
      });
      sharedSkills = { dir: sharedSkillsDir, ...res };
    } catch (err) {
      sharedSkills = {
        dir: sharedSkillsDir,
        mirrored: [],
        pruned: [],
        error: err && err.message ? String(err.message) : String(err),
      };
    }
  }

  const registry = registerCrewPresence({ repoRoot, home, env, dryRun });
  const tooling = persistToolingConfig({ homeDir: home, env, tooling: toolingPolicy, dryRun });

  const detectedCount = harnesses.filter((h) => h.detected).length;
  const syncedCount = harnesses.filter((h) => h.status === 'synced' || h.status === 'would-sync').length;
  const failedCount = harnesses.filter((h) => h.status === 'error').length;
  const prunedCount =
    harnesses.reduce((sum, h) => sum + (h.pruned ? h.pruned.length : 0), 0) +
    (sharedSkills.pruned ? sharedSkills.pruned.length : 0);

  return {
    plugin: PLUGIN_ID,
    repo: REPO_SLUG,
    repoUrl: REPO_URL,
    version,
    dryRun,
    noPull,
    noHooks,
    mirrorSkills,
    selectedHarnesses,
    antigravityMode,
    shell: false,
    syncItemsCount: SYNC_ITEMS.length,
    pull,
    sharedSkills,
    registry,
    tooling,
    summary: {
      totalHarnesses: harnesses.length,
      detectedCount,
      syncedCount,
      failedCount,
      prunedCount,
    },
    harnesses,
  };
}

function formatSyncReport(report) {
  if (!report || typeof report !== 'object') return '';
  const mode = report.dryRun ? 'DRY-RUN' : 'LIVE';
  const failedSuffix =
    report.summary && report.summary.failedCount > 0
      ? ` · ${report.summary.failedCount} failed`
      : '';
  const lines = [
    `DealMaker (${report.repo} v${report.version}) — 9-Harness Installer [${mode} | shell:false]`,
    `Harnesses: ${report.summary.detectedCount}/${report.summary.totalHarnesses} detected · ${report.summary.syncedCount} ${report.dryRun ? 'would-sync' : 'synced'}${failedSuffix} · ${report.summary.prunedCount} pruned`,
    '',
  ];
  if (report.pull) {
    const pullMarker =
      report.pull.status === 'updated'
        ? '[OK ]'
        : report.pull.status === 'failed'
          ? '[ERR]'
          : '[---]';
    const pullDetail = report.pull.reason
      ? `${report.pull.status} (${report.pull.reason})`
      : report.pull.status;
    lines.push(`${pullMarker} Git Pull: ${pullDetail}`);
  }
  for (const h of report.harnesses || []) {
    const marker =
      h.status === 'error'
        ? '[ERR]'
        : h.detected
          ? report.dryRun
            ? '[DRY]'
            : '[OK ]'
          : '[---]';
    const label = h.name || h.harness || HARNESS_LABELS[h.id] || h.id;
    const detail =
      h.status === 'error'
        ? h.error || 'unknown error'
        : h.actions && h.actions.length > 0
          ? h.actions.join('; ')
          : h.action || 'not detected';
    lines.push(`${marker} ${label} (${h.id}): ${h.status} — ${detail}`);
  }
  if (report.registry) {
    const regMarker = report.dryRun ? '[DRY]' : '[OK ]';
    lines.push(
      `${regMarker} Crew Presence Registry (${report.registry.id}): ${report.registry.status} -> ${report.registry.descriptorPath} (presence log: ${report.registry.presencePath})`
    );
  }
  if (report.tooling) {
    const toolMarker = report.dryRun ? '[DRY]' : '[OK ]';
    lines.push(
      `${toolMarker} Tooling Policy: sloptimize=${report.tooling.sloptimize} · graph-nav=${report.tooling.graphNavigation} (${report.tooling.status} -> ${report.tooling.configPath})`
    );
  }
  if (report.antigravityMode) {
    const agyHarness = (report.harnesses || []).find((h) => h.id === 'antigravity');
    const agyMarker = agyHarness && agyHarness.detected ? (report.dryRun ? '[DRY]' : '[OK ]') : '[---]';
    lines.push(
      `${agyMarker} Antigravity Mode: ${report.antigravityMode} (${report.antigravityMode === 'skills' ? '1x quota-safe skills' : '4x custom agents'})`
    );
  }
  return `${lines.join('\n')}\n`;
}

function parseCliArgs(argv = process.argv.slice(2)) {
  const opts = {
    dryRun: false,
    json: false,
    noPull: true,
    noHooks: false,
    mirrorSkills: false,
    help: false,
    harnesses: null,
    sloptimizeMode: undefined,
    graphNavigationMode: undefined,
    antigravityMode: undefined,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '--pull') opts.noPull = false;
    else if (arg === '--no-pull') opts.noPull = true;
    else if (arg === '--no-hooks') opts.noHooks = true;
    else if (arg === '--mirror-skills') opts.mirrorSkills = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--harness' || arg === '--harnesses') {
      const next = argv[i + 1];
      if (typeof next !== 'string' || next.startsWith('-')) {
        throw new Error(`Missing value for ${arg} (allowed: ${HARNESS_IDS.join(', ')})`);
      }
      const parsed = parseHarnessList(next, arg);
      if (!opts.harnesses) opts.harnesses = [];
      for (const id of parsed) {
        if (!opts.harnesses.includes(id)) opts.harnesses.push(id);
      }
      i += 1;
    } else if (arg.startsWith('--harness=') || arg.startsWith('--harnesses=')) {
      const eqIdx = arg.indexOf('=');
      const flagName = arg.slice(0, eqIdx);
      const rawVal = arg.slice(eqIdx + 1);
      const parsed = parseHarnessList(rawVal, flagName);
      if (!opts.harnesses) opts.harnesses = [];
      for (const id of parsed) {
        if (!opts.harnesses.includes(id)) opts.harnesses.push(id);
      }
    } else if (arg === '--sloptimize') {
      const next = argv[i + 1];
      if (typeof next === 'string' && !next.startsWith('-')) {
        opts.sloptimizeMode = normalizeToolingMode(next, '--sloptimize', { allowEmpty: false });
        i += 1;
      } else {
        opts.sloptimizeMode = 'enabled';
      }
    } else if (arg === '--no-sloptimize') {
      opts.sloptimizeMode = 'disabled';
    } else if (arg.startsWith('--sloptimize=')) {
      opts.sloptimizeMode = normalizeToolingMode(
        arg.slice('--sloptimize='.length),
        '--sloptimize',
        { allowEmpty: false }
      );
    } else if (arg === '--graph-nav') {
      const next = argv[i + 1];
      if (typeof next === 'string' && !next.startsWith('-')) {
        opts.graphNavigationMode = normalizeToolingMode(next, '--graph-nav', { allowEmpty: false });
        i += 1;
      } else {
        opts.graphNavigationMode = 'enabled';
      }
    } else if (arg === '--no-graph-nav') {
      opts.graphNavigationMode = 'disabled';
    } else if (arg.startsWith('--graph-nav=')) {
      opts.graphNavigationMode = normalizeToolingMode(
        arg.slice('--graph-nav='.length),
        '--graph-nav',
        { allowEmpty: false }
      );
    } else if (arg === '--antigravity-mode') {
      const next = argv[i + 1];
      if (typeof next !== 'string' || next.startsWith('-')) {
        normalizeAntigravityMode('', '--antigravity-mode', { requireValue: true });
      }
      opts.antigravityMode = normalizeAntigravityMode(next, '--antigravity-mode', {
        requireValue: true,
      });
      i += 1;
    } else if (arg.startsWith('--antigravity-mode=')) {
      opts.antigravityMode = normalizeAntigravityMode(
        arg.slice('--antigravity-mode='.length),
        '--antigravity-mode',
        { requireValue: true }
      );
    } else if (arg === '--antigravity-skills') {
      opts.antigravityMode = 'skills';
    } else if (arg === '--antigravity-agents') {
      opts.antigravityMode = 'agents';
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option "${arg}". Run with --help for usage.`);
    }
  }
  return opts;
}

function main() {
  let opts;
  try {
    opts = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`Error: ${err.message}\n`);
    process.exitCode = 1;
    return;
  }

  if (opts.help) {
    process.stdout.write(
      [
        'DealMaker 9-Harness Installer & Updater (Quota Quincy)',
        'Usage: node scripts/install-all.js [--dry-run] [--json] [--pull] [--no-pull] [--no-hooks] [--mirror-skills] [--harness <id[,id...]>] [--sloptimize[=auto|enabled|disabled]] [--no-sloptimize] [--graph-nav[=auto|enabled|disabled]] [--no-graph-nav] [--antigravity-mode=<skills|agents>] [--antigravity-skills] [--antigravity-agents]',
        '',
        'Options:',
        '  --dry-run                         Preview detected harnesses and planned updates without mutating files',
        '  --json                            Emit machine-readable JSON report covering all harnesses and tooling policy',
        '  --pull                            Opt-in git pull --ff-only origin main --tags before syncing (default: off)',
        '  --no-pull                         Skip git pull before syncing (default; kept for compatibility)',
        '  --no-hooks                        Managed install mode: sync plugin cache/skills without enabling standalone Claude/Cursor hooks (also honored via CREW_MANAGED_INSTALL=1)',
        '  --mirror-skills                   Mirror skills/dealmaker* into ~/.claude/skills, ~/.codex/skills, and ~/.agents/skills (default: prune stale standalone copies)',
        '  --harness <id[,id...]>            Sync only selected harness(es) (repeatable/csv; alias: --harnesses; allowed: claude, codex, copilot, grok, antigravity, gemini, pi, opencode, cursor)',
        '  --sloptimize[=auto|enabled|disabled]  Configure SlopTimize (st) token-savings mode (default: CREW_SLOPTIMIZE_MODE or auto)',
        '  --no-sloptimize                   Disable SlopTimize (st) prefixing cleanly (alias for --sloptimize=disabled)',
        '  --graph-nav[=auto|enabled|disabled]   Configure CrewGraph (crew-graph) graph-navigation mode (default: CREW_GRAPH_NAVIGATION_MODE or auto)',
        '  --no-graph-nav                    Disable graph navigation cleanly (alias for --graph-nav=disabled)',
        '  --antigravity-mode=<skills|agents>    Toggle Antigravity 1x skills mode vs 4x custom agents (default: CREW_ANTIGRAVITY_MODE or skills)',
        '  --antigravity-skills              Alias for --antigravity-mode=skills (1x quota-safe skills)',
        '  --antigravity-agents              Alias for --antigravity-mode=agents (re-enable Antigravity custom agents)',
        '',
      ].join('\n')
    );
    return;
  }

  let report;
  try {
    report = syncAllHarnesses({
      dryRun: opts.dryRun,
      noPull: opts.noPull,
      noHooks: opts.noHooks,
      mirrorSkills: opts.mirrorSkills,
      harnesses: opts.harnesses,
      sloptimizeMode: opts.sloptimizeMode,
      graphNavigationMode: opts.graphNavigationMode,
      antigravityMode: opts.antigravityMode,
    });
  } catch (err) {
    process.stderr.write(`Error: ${err.message}\n`);
    process.exitCode = 1;
    return;
  }

  if (opts.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(formatSyncReport(report));
  }
}

module.exports = {
  syncCursorHarness,
  mergeCursorHooksJson,
  PLUGIN_ID,
  REPO_SLUG,
  SYNC_ITEMS,
  HARNESS_IDS,
  HARNESS_LABELS,
  ALLOWED_HARNESS_IDS,
  parseHarnessList,
  normalizeSelectedHarnesses,
  SAFE_PERSONA_ID_RE,
  SHELL_META_RE,
  VALID_TOOLING_MODES,
  normalizeToolingMode,
  resolveToolingPolicy,
  persistToolingConfig,
  normalizeAntigravityMode,
  resolveAntigravityMode,
  applyAntigravityPluginMode,
  syncAntigravityGlobalRule,
  parseCliArgs,
  findBinaryOnPath,
  scrubChildEnv,
  validateWindowsShimPath,
  resolveCmdShim,
  buildSafeSpawnSpec,
  runSafeSpawn,
  mergeCodexConfigToml,
  mergeGrokEnabledPluginsToml,
  updateGrokRegistryFile,
  syncBundleToDir,
  pruneSupersededVersions,
  prunePrefixedEntries,
  syncOrPruneStandaloneSkills,
  maybePullRepo,
  resolveCrewConfigDir,
  loadAndValidatePersonaManifest,
  registerCrewPresence,
  isClaudeProfileDirectory,
  discoverClaudeConfigRoots,
  syncAllHarnesses,
  formatSyncReport,
};

if (require.main === module) {
  main();
}
