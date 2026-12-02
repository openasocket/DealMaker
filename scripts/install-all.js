#!/usr/bin/env node
'use strict';

const { migrateCodexConfig } = require('./codex-config');
// DealMaker (Quota Quinn) — Hermetic 1-Command Cross-Platform 8-Harness Installer & Updater
// Repository: https://github.com/openasocket/DealMaker
// Zero external dependencies (Node.js >= 18 built-ins only).
// Security invariants (RT-GATE-10):
//   - shell: false ALWAYS on every child process spawn.
//   - Safe Windows .cmd/.bat shim resolution into directory-contained Node.js script paths.
//   - Child environment scrubbing stripping loader, shell, and git injection variables.
//   - Strict ^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$ validation on Grok TOML plugin IDs.
//   - Superseded cache-version pruning without clobbering sibling Crew plugins.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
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

let atomicNonce = 0;

const SYNC_ITEMS = [
  'AGENTS.md',
  'README.md',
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
  '.github',
  '.grok-plugin',
  '.opencode',
  '.crew',
  'pi-extension',
  'agents',
  'skills',
  'hooks',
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
];

const SAFE_PERSONA_ID_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const SHELL_META_RE = /[&|;<>^%!`$\r\n\0"'()\t]/;
const CONTROL_CHAR_RE = /[\r\n\0]/;
const CMD_EXT_RE = /\.(?:cmd|bat)[ .]*$/i;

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

function isContainedWithin(parentDir, childPath) {
  const rel = path.relative(parentDir, childPath);
  if (!rel || rel === '' || rel === '.' || rel === '..') return false;
  if (rel.startsWith(`..${path.sep}`) || rel.startsWith('../') || rel.startsWith('..\\')) return false;
  if (path.isAbsolute(rel)) return false;
  return true;
}

function resolveCmdShim(cmdPath) {
  if (typeof cmdPath !== 'string' || !cmdPath.trim()) return null;
  if (CONTROL_CHAR_RE.test(cmdPath) || SHELL_META_RE.test(cmdPath)) return null;
  if (!CMD_EXT_RE.test(cmdPath)) return null;
  if (hasTrailingSpaceOrDot(cmdPath)) return null;

  let resolvedShim;
  try {
    resolvedShim = path.resolve(cmdPath);
    const stat = fs.statSync(resolvedShim);
    if (!stat.isFile()) return null;
  } catch {
    return null;
  }

  let content;
  try {
    content = fs.readFileSync(resolvedShim, 'utf8');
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
    realShimDir = shimDir;
  }

  for (const relRaw of scriptRefs) {
    // Reject shell metacharacters, control chars, traversal, drive letters, or trailing spaces/dots
    if (CONTROL_CHAR_RE.test(relRaw) || SHELL_META_RE.test(relRaw)) return null;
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

function buildSafeSpawnSpec(binPath, args = []) {
  if (typeof binPath !== 'string' || !binPath.trim()) {
    throw new Error('Safe spawn blocked: binPath must be a non-empty string');
  }
  if (CONTROL_CHAR_RE.test(binPath)) {
    throw new Error('Safe spawn blocked: binPath contains NUL/CR/LF control characters');
  }
  if (!Array.isArray(args)) {
    throw new Error('Safe spawn blocked: args must be an array');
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
    if (SHELL_META_RE.test(binPath)) {
      throw new Error('Safe spawn blocked: .cmd/.bat path contains disallowed shell metacharacters');
    }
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
  const spec = buildSafeSpawnSpec(binPath, args);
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

function parseTomlStringArray(rawArrayBody) {
  const items = [];
  let i = 0;
  const s = String(rawArrayBody || '');
  while (i < s.length) {
    const ch = s[i];
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      let val = '';
      let escaped = false;
      while (i < s.length) {
        const cur = s[i];
        if (quote === '"' && escaped) {
          if (cur === 'n') val += '\n';
          else if (cur === 'r') val += '\r';
          else if (cur === 't') val += '\t';
          else val += cur;
          escaped = false;
          i += 1;
          continue;
        }
        if (quote === '"' && cur === '\\') {
          escaped = true;
          i += 1;
          continue;
        }
        if (cur === quote) {
          i += 1;
          break;
        }
        val += cur;
        i += 1;
      }
      items.push(val);
    } else {
      i += 1;
    }
  }
  return items;
}

function countBracketDelta(codeLine) {
  let delta = 0;
  let inDouble = false;
  let inSingle = false;
  let escaped = false;
  for (let i = 0; i < codeLine.length; i++) {
    const ch = codeLine[i];
    if (inDouble) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inDouble = false;
    } else if (inSingle) {
      if (ch === "'") inSingle = false;
    } else {
      if (ch === '"') inDouble = true;
      else if (ch === "'") inSingle = true;
      else if (ch === '[') delta += 1;
      else if (ch === ']') delta -= 1;
    }
  }
  return delta;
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

  const addValidId = (candidate) => {
    const trimmed = String(candidate || '').trim();
    if (!SAFE_PERSONA_ID_RE.test(trimmed)) {
      return;
    }
    if (!seenIds.has(trimmed)) {
      seenIds.add(trimmed);
      collectedIds.push(trimmed);
    }
  };

  let currentSection = '';
  let inDuplicatePlugins = false;
  let firstPluginsHeaderIdx = -1;
  let firstEnabledInsertIdx = -1;

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const code = stripTomlCommentOutsideQuotes(rawLine).trim();

    const sectionMatch = code.match(/^\[([^\]]+)\]$/);
    if (sectionMatch) {
      currentSection = sectionMatch[1].trim();
      if (currentSection === 'plugins') {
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

    if (currentSection === 'plugins') {
      const enabledMatch = code.match(/^enabled\s*=\s*([\s\S]*)$/);
      if (enabledMatch) {
        if (firstEnabledInsertIdx === -1) {
          firstEnabledInsertIdx = outLines.length;
        }
        let expr = enabledMatch[1];
        let depth = countBracketDelta(expr);
        while (depth > 0 && i + 1 < lines.length) {
          i += 1;
          const nextCode = stripTomlCommentOutsideQuotes(lines[i]);
          expr += `\n${nextCode}`;
          depth += countBracketDelta(nextCode);
        }
        const openIdx = expr.indexOf('[');
        const closeIdx = expr.lastIndexOf(']');
        const body =
          openIdx >= 0 && closeIdx > openIdx
            ? expr.slice(openIdx + 1, closeIdx)
            : expr;
        for (const item of parseTomlStringArray(body)) {
          addValidId(item);
        }
        // Drop old/duplicate enabled key; one normalized key will be inserted below
        continue;
      }
      if (inDuplicatePlugins) {
        if (rawLine.trim() !== '') {
          extraPluginLines.push(rawLine);
        }
        continue;
      }
    }

    outLines.push(rawLine);
  }

  addValidId(targetId);

  const normalizedLine = `enabled = [${collectedIds.map((id) => `"${id}"`).join(', ')}]`;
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
    const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
    if (pkg && typeof pkg.version === 'string' && pkg.version.trim()) {
      return pkg.version.trim();
    }
  } catch {
    // Fallback below
  }
  return '0.1.0';
}

function copyItemRecursive(src, dest) {
  const stat = fs.lstatSync(src);
  if (stat.isSymbolicLink()) {
    return;
  }
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      if (entry === '.git' || entry === 'node_modules' || entry === '.DS_Store') continue;
      copyItemRecursive(path.join(src, entry), path.join(dest, entry));
    }
    return;
  }
  if (stat.isFile()) {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
}

function syncBundleToDir(repoRoot, destDir, dryRun = false) {
  const synced = [];
  if (!dryRun) {
    fs.mkdirSync(destDir, { recursive: true });
  }
  for (const item of SYNC_ITEMS) {
    const src = path.join(repoRoot, item);
    if (!fs.existsSync(src)) continue;
    const dst = path.join(destDir, item);
    if (!dryRun) {
      if (fs.existsSync(dst)) {
        fs.rmSync(dst, { recursive: true, force: true });
      }
      copyItemRecursive(src, dst);
    }
    synced.push(item);
  }
  return synced;
}

function writeJsonAtomic(filePath, data, dryRun = false) {
  const serialized = `${JSON.stringify(data, null, 2)}\n`;
  if (dryRun) return;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}-${++atomicNonce}.tmp`;
  fs.writeFileSync(tmp, serialized, 'utf8');
  fs.renameSync(tmp, filePath);
}

function writeTextAtomic(filePath, text, dryRun = false) {
  const normalized = String(text).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (dryRun) return;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}-${++atomicNonce}.tmp`;
  fs.writeFileSync(tmp, normalized, 'utf8');
  fs.renameSync(tmp, filePath);
}

function resolveCrewConfigDir(home, env = process.env) {
  if (env && typeof env.CREW_CONFIG_DIR === 'string' && env.CREW_CONFIG_DIR.trim()) {
    return path.resolve(env.CREW_CONFIG_DIR.trim());
  }
  return path.join(home, '.config', 'crew');
}

function assertNotSymlinkIfExists(targetPath, label) {
  let st;
  try {
    st = fs.lstatSync(targetPath);
  } catch (err) {
    if (err && err.code === 'ENOENT') return;
    throw err;
  }
  if (st.isSymbolicLink()) {
    throw new Error(`Refusing symlink for ${label}: ${targetPath}`);
  }
}

function loadAndValidatePersonaManifest(repoRoot) {
  const manifestPath = path.join(repoRoot, 'crew-persona.json');
  let st;
  try {
    st = fs.lstatSync(manifestPath);
  } catch {
    throw new Error(`Missing crew-persona.json at ${manifestPath}`);
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new Error(`Invalid crew-persona.json (must be a regular non-symlink file): ${manifestPath}`);
  }
  if (st.size > MAX_DESCRIPTOR_BYTES) {
    throw new Error(`crew-persona.json exceeds ${MAX_DESCRIPTOR_BYTES} bytes (${st.size} bytes)`);
  }

  const rawText = fs.readFileSync(manifestPath, 'utf8');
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

  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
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
    throw new Error(`crew-persona.json pipelinePriority must be a positive integer`);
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

  if (!dryRun) {
    assertNotSymlinkIfExists(registryDir, 'registry dir');
    assertNotSymlinkIfExists(personasDir, 'registry personas dir');
    assertNotSymlinkIfExists(descriptorPath, 'persona descriptor');
    assertNotSymlinkIfExists(presencePath, 'presence log');

    writeJsonAtomic(descriptorPath, manifest, false);
    fs.mkdirSync(registryDir, { recursive: true });
    fs.appendFileSync(presencePath, presenceLine, { encoding: 'utf8', flag: 'a' });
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

function readJsonSafe(filePath, fallback = {}) {
  if (!fs.existsSync(filePath)) return fallback;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function pruneSupersededVersions(versionParentDir, keepVersion, dryRun = false) {
  const pruned = [];
  if (!fs.existsSync(versionParentDir)) return pruned;
  let entries = [];
  try {
    entries = fs.readdirSync(versionParentDir, { withFileTypes: true });
  } catch {
    return pruned;
  }
  for (const ent of entries) {
    if (ent.name === keepVersion) continue;
    const full = path.join(versionParentDir, ent.name);
    if (!dryRun) {
      fs.rmSync(full, { recursive: true, force: true });
    }
    pruned.push(full);
  }
  return pruned;
}

function prunePrefixedEntries(parentDir, prefix, exactKeep = null, dryRun = false) {
  const pruned = [];
  if (!fs.existsSync(parentDir)) return pruned;
  let entries = [];
  try {
    entries = fs.readdirSync(parentDir, { withFileTypes: true });
  } catch {
    return pruned;
  }
  for (const ent of entries) {
    if (!ent.name.startsWith(prefix)) continue;
    if (exactKeep && ent.name === exactKeep) continue;
    const full = path.join(parentDir, ent.name);
    if (!dryRun) {
      fs.rmSync(full, { recursive: true, force: true });
    }
    pruned.push(full);
  }
  return pruned;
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
  let sawMarketplace = false;
  let sawPlugin = false;
  let wroteMpFields = false;
  let sawPluginEnabled = false;

  const flushMarketplaceIfNeeded = () => {
    if (currentSection === mpHeader && !wroteMpFields) {
      outLines.push('source_type = "git"');
      outLines.push(`source = "${repoGitUrl}"`);
      wroteMpFields = true;
    }
  };

  const flushPluginIfNeeded = () => {
    if (currentSection === pluginHeader && !sawPluginEnabled) {
      outLines.push('enabled = true');
      sawPluginEnabled = true;
    }
  };

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i];
    const code = stripTomlCommentOutsideQuotes(rawLine).trim();
    const sectionMatch = code.match(/^\[([^\]]+)\]$/);
    if (sectionMatch) {
      flushMarketplaceIfNeeded();
      flushPluginIfNeeded();
      currentSection = sectionMatch[1].trim();
      if (currentSection === mpHeader) {
        sawMarketplace = true;
        wroteMpFields = false;
      } else if (currentSection === pluginHeader) {
        sawPlugin = true;
        sawPluginEnabled = false;
      }
      outLines.push(rawLine);
      continue;
    }

    if (currentSection === mpHeader) {
      if (/^(?:source_type|source|path)\s*=/.test(code)) {
        if (!wroteMpFields) {
          outLines.push('source_type = "git"');
          outLines.push(`source = "${repoGitUrl}"`);
          wroteMpFields = true;
        }
        continue;
      }
    }

    if (currentSection === pluginHeader) {
      if (/^enabled\s*=/.test(code)) {
        if (!sawPluginEnabled) {
          outLines.push('enabled = true');
          sawPluginEnabled = true;
        }
        continue;
      }
    }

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

function updateGrokRegistryFile(registryPath, installDir, version, dryRun = false, commitSha = '') {
  const prunedKeys = [];
  const canonicalKey = `${PLUGIN_ID}-local`;
  const raw = readJsonSafe(registryPath, {});
  const rawObj = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};

  // Strip stray top-level dealmaker / dealmaker-* keys outside reg.repos
  for (const key of Object.keys(rawObj)) {
    if (key !== 'version' && key !== 'repos' && (key === PLUGIN_ID || /^dealmaker-/i.test(key))) {
      prunedKeys.push(key);
    }
  }

  const repos =
    rawObj.repos && typeof rawObj.repos === 'object' && !Array.isArray(rawObj.repos)
      ? { ...rawObj.repos }
      : {};

  for (const key of Object.keys(repos)) {
    if (key !== canonicalKey && (key === PLUGIN_ID || /^dealmaker-/i.test(key))) {
      delete repos[key];
      prunedKeys.push(key);
    }
  }

  const nowIso = new Date().toISOString();
  const existing = repos[canonicalKey];
  repos[canonicalKey] = {
    kind: {
      type: 'Git',
      url: REPO_URL,
      commit: commitSha || (existing && existing.kind && existing.kind.commit) || 'HEAD',
    },
    installed_at: (existing && existing.installed_at) || nowIso,
    updated_at: nowIso,
    path: installDir,
    plugins: { [PLUGIN_ID]: {} },
  };

  const next = {
    version: typeof rawObj.version === 'number' ? rawObj.version : 1,
    repos,
  };
  writeJsonAtomic(registryPath, next, dryRun);

  return prunedKeys;
}

function syncClaudeHarness({ repoRoot, version, home, env, dryRun }) {
  const claudeRoot = env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
  const binaryPath = findBinaryOnPath('claude', env);
  const detected = Boolean(binaryPath) || fs.existsSync(claudeRoot);

  const marketplaceDir = path.join(claudeRoot, 'plugins', 'marketplaces', PLUGIN_ID);
  const cacheParentDir = path.join(claudeRoot, 'plugins', 'cache', PLUGIN_ID, PLUGIN_ID);
  const cacheVersionDir = path.join(cacheParentDir, version);
  const settingsPath = path.join(claudeRoot, 'settings.json');
  const installedPath = path.join(claudeRoot, 'plugins', 'installed_plugins.json');

  if (!detected) {
    return {
      id: 'claude',
      name: 'Claude Code',
      detected: false,
      binaryPath: null,
      status: 'skipped',
      targetDir: cacheVersionDir,
      pruned: [],
      actions: [],
    };
  }

  const actions = [];
  syncBundleToDir(repoRoot, marketplaceDir, dryRun);
  actions.push(`sync marketplace -> ${marketplaceDir}`);
  syncBundleToDir(repoRoot, cacheVersionDir, dryRun);
  actions.push(`sync versioned cache -> ${cacheVersionDir}`);

  const pruned = pruneSupersededVersions(cacheParentDir, version, dryRun);
  if (pruned.length > 0) {
    actions.push(`prune ${pruned.length} superseded cache version(s)`);
  }

  const settings = readJsonSafe(settingsPath, {});
  if (!settings.enabledPlugins || typeof settings.enabledPlugins !== 'object') {
    settings.enabledPlugins = {};
  }
  settings.enabledPlugins[`${PLUGIN_ID}@${PLUGIN_ID}`] = true;
  writeJsonAtomic(settingsPath, settings, dryRun);
  actions.push(`enable ${PLUGIN_ID}@${PLUGIN_ID} in settings.json`);

  if (fs.existsSync(installedPath)) {
    const installed = readJsonSafe(installedPath, { version: 2, plugins: {} });
    if (!installed.plugins || typeof installed.plugins !== 'object') {
      installed.plugins = {};
    }
    installed.plugins[`${PLUGIN_ID}@${PLUGIN_ID}`] = [
      {
        scope: 'user',
        installPath: cacheVersionDir,
        version,
        installedAt: new Date().toISOString(),
        lastUpdated: new Date().toISOString(),
      },
    ];
    writeJsonAtomic(installedPath, installed, dryRun);
    actions.push('update installed_plugins.json');
  }

  return {
    id: 'claude',
    name: 'Claude Code',
    detected: true,
    binaryPath,
    status: dryRun ? 'would-sync' : 'synced',
    targetDir: cacheVersionDir,
    pruned,
    actions,
  };
}

function syncCodexHarness({ repoRoot, version, home, env, dryRun }) {
  const codexRoot = env.CODEX_HOME || path.join(home, '.codex');
  const binaryPath = findBinaryOnPath('codex', env);
  migrateCodexConfig({ home, env, binary: binaryPath, dryRun });
  const detected = Boolean(binaryPath) || fs.existsSync(codexRoot);

  const cacheRoot = path.join(codexRoot, 'plugins', 'cache');
  const cacheParentDir = path.join(cacheRoot, PLUGIN_ID, PLUGIN_ID);
  const cacheVersionDir = path.join(cacheParentDir, version);
  const marketplaceDir = path.join(codexRoot, 'plugins', 'marketplaces', PLUGIN_ID);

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

  const actions = [];
  syncBundleToDir(repoRoot, cacheVersionDir, dryRun);
  actions.push(`sync versioned cache -> ${cacheVersionDir}`);

  if (fs.existsSync(path.join(codexRoot, 'plugins', 'marketplaces'))) {
    syncBundleToDir(repoRoot, marketplaceDir, dryRun);
    actions.push(`sync marketplace -> ${marketplaceDir}`);
  }

  const configTomlPath = path.join(codexRoot, 'config.toml');
  const existingCodexToml = fs.existsSync(configTomlPath)
    ? fs.readFileSync(configTomlPath, 'utf8')
    : '';
  const mergedCodexToml = mergeCodexConfigToml(existingCodexToml, PLUGIN_ID, REPO_GIT_URL);
  if (mergedCodexToml !== existingCodexToml) {
    writeTextAtomic(configTomlPath, mergedCodexToml, dryRun);
    actions.push(`merge [marketplaces.${PLUGIN_ID}] (source_type = "git") in config.toml`);
  }

  const prunedVersions = pruneSupersededVersions(cacheParentDir, version, dryRun);
  const prunedTempCache = prunePrefixedEntries(cacheRoot, 'plugin-install-', null, dryRun);
  const prunedTempPlugins = prunePrefixedEntries(path.join(codexRoot, 'plugins'), 'plugin-install-', null, dryRun);
  const pruned = [...prunedVersions, ...prunedTempCache, ...prunedTempPlugins];
  if (pruned.length > 0) {
    actions.push(`prune ${pruned.length} superseded version / stale temp dir(s)`);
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
  const detected = Boolean(binaryPath) || fs.existsSync(grokRoot);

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

  const actions = [];
  syncBundleToDir(repoRoot, installDir, dryRun);
  actions.push(`sync installed plugin -> ${installDir}`);

  const prunedDirs = prunePrefixedEntries(installedRoot, `${PLUGIN_ID}-`, canonicalFolder, dryRun);
  const legacyPlainDir = path.join(installedRoot, PLUGIN_ID);
  if (fs.existsSync(legacyPlainDir)) {
    if (!dryRun) {
      fs.rmSync(legacyPlainDir, { recursive: true, force: true });
    }
    prunedDirs.push(legacyPlainDir);
  }
  const prunedKeys = [];

  const existingToml = fs.existsSync(configTomlPath)
    ? fs.readFileSync(configTomlPath, 'utf8')
    : '';
  const mergedToml = mergeGrokEnabledPluginsToml(existingToml, PLUGIN_ID);
  writeTextAtomic(configTomlPath, mergedToml, dryRun);
  actions.push('merge [plugins].enabled in config.toml');

  const commitSha = readRepoCommitSha(repoRoot, env);
  const regKeys = updateGrokRegistryFile(installedRegistryPath, installDir, version, dryRun, commitSha);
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
  const pluginsRoot = path.join(home, '.gemini', 'config', 'plugins');
  const agyCliDir = path.join(home, '.gemini', 'antigravity-cli');
  const binaryPath = findBinaryOnPath('agy', env) || findBinaryOnPath('antigravity', env);
  const detected = Boolean(binaryPath) || fs.existsSync(pluginsRoot) || fs.existsSync(agyCliDir);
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

  const actions = [`sync plugin bundle -> ${targetDir} (mode=${resolvedMode})`];

  if (!dryRun) {
    assertNotSymlinkIfExists(pluginsRoot, 'Antigravity plugins dir');
    assertNotSymlinkIfExists(targetDir, 'Antigravity plugin dir');
    assertNotSymlinkIfExists(path.join(targetDir, 'agents'), 'Antigravity agents dir');
    const disabledAgentsDir = path.join(targetDir, 'agents.disabled');
    assertNotSymlinkIfExists(disabledAgentsDir, 'Antigravity disabled agents dir');
    if (resolvedMode === 'agents' && fs.existsSync(disabledAgentsDir)) {
      fs.rmSync(disabledAgentsDir, { recursive: true, force: true });
    }
    syncBundleToDir(repoRoot, targetDir, false);
    applyAntigravityPluginMode(targetDir, resolvedMode);
    if (fs.existsSync(targetDir)) {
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
  const extensionsRoot = path.join(home, '.gemini', 'extensions');
  const binaryPath = findBinaryOnPath('gemini', env);
  const detected = Boolean(binaryPath) || fs.existsSync(extensionsRoot);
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

  syncBundleToDir(repoRoot, targetDir, dryRun);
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
  const detected = Boolean(binaryPath) || fs.existsSync(copilotRoot) || fs.existsSync(xdgCopilot);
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

  syncBundleToDir(repoRoot, targetDir, dryRun);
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
  const detected = Boolean(binaryPath) || fs.existsSync(piRoot) || fs.existsSync(ompRoot);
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

  const actions = [];
  syncBundleToDir(repoRoot, targetDir, dryRun);
  actions.push(`sync pi extension bundle -> ${targetDir}`);

  if (fs.existsSync(ompRoot)) {
    const ompTarget = path.join(ompRoot, 'agent', 'extensions', PLUGIN_ID);
    syncBundleToDir(repoRoot, ompTarget, dryRun);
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
    fs.existsSync(opencodeRoot) ||
    fs.existsSync(legacyOpencodeRoot);

  const activeRoot = fs.existsSync(opencodeRoot)
    ? opencodeRoot
    : fs.existsSync(legacyOpencodeRoot)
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

  syncBundleToDir(repoRoot, bundleDir, dryRun);
  const shimSource = [
    '// Auto-synced by DealMaker install-all.js — preserves relative hooks/ and skills/ resolution.',
    `export { assembleContextPayload, loadBundledSkills, default } from '../${PLUGIN_ID}/.opencode/plugins/${PLUGIN_ID}.mjs';`,
    '',
  ].join('\n');
  writeTextAtomic(pluginEntryFile, shimSource, dryRun);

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

function maybePullRepo({ repoRoot, env, dryRun, noPull }) {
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
  const statusRes = runSafeSpawn(gitBin, ['-C', repoRoot, 'status', '--porcelain'], { env });
  if (statusRes.status !== 0 || String(statusRes.stdout || '').trim() !== '') {
    return { attempted: false, status: 'skipped', reason: 'dirty-working-tree' };
  }
  const pullRes = runSafeSpawn(gitBin, ['-C', repoRoot, 'pull', '--ff-only'], { env });
  return {
    attempted: true,
    status: pullRes.status === 0 ? 'updated' : 'failed',
    code: pullRes.status,
  };
}

function syncAllHarnesses(options = {}) {
  const env = options.env && typeof options.env === 'object' ? options.env : process.env;
  const repoRoot = path.resolve(options.repoRoot || path.resolve(__dirname, '..'));
  const home = path.resolve(options.homeDir || env.HOME || env.USERPROFILE || os.homedir());
  const dryRun = Boolean(options.dryRun);
  const noPull = Boolean(options.noPull);
  const version = readPackageVersion(repoRoot);

  const toolingPolicy = resolveToolingPolicy({
    sloptimizeMode: options.sloptimizeMode,
    graphNavigationMode: options.graphNavigationMode,
    env,
    homeDir: home,
  });
  const antigravityMode = resolveAntigravityMode(options, env);

  const pull = maybePullRepo({ repoRoot, env, dryRun, noPull });
  const ctx = { repoRoot, version, home, env, dryRun, antigravityMode };

  const harnesses = [
    syncClaudeHarness(ctx),
    syncCodexHarness(ctx),
    syncGrokHarness(ctx),
    syncAntigravityHarness(ctx),
    syncGeminiHarness(ctx),
    syncCopilotHarness(ctx),
    syncPiHarness(ctx),
    syncOpenCodeHarness(ctx),
    syncCursorHarness({ rootDir: ctx.repoRoot, pluginId: 'dealmaker', version: ctx.version, env: ctx.env, home: ctx.home, dryRun: ctx.dryRun, syncItems: SYNC_ITEMS }),
  ];

  const registry = registerCrewPresence({ repoRoot, home, env, dryRun });
  const tooling = persistToolingConfig({ homeDir: home, env, tooling: toolingPolicy, dryRun });

  const detectedCount = harnesses.filter((h) => h.detected).length;
  const syncedCount = harnesses.filter((h) => h.status === 'synced' || h.status === 'would-sync').length;
  const prunedCount = harnesses.reduce((sum, h) => sum + (h.pruned ? h.pruned.length : 0), 0);

  return {
    plugin: PLUGIN_ID,
    repo: REPO_SLUG,
    repoUrl: REPO_URL,
    version,
    dryRun,
    noPull,
    antigravityMode,
    shell: false,
    syncItemsCount: SYNC_ITEMS.length,
    pull,
    registry,
    tooling,
    summary: {
      totalHarnesses: harnesses.length,
      detectedCount,
      syncedCount,
      prunedCount,
    },
    harnesses,
  };
}

function formatSyncReport(report) {
  if (!report || typeof report !== 'object') return '';
  const mode = report.dryRun ? 'DRY-RUN' : 'LIVE';
  const lines = [
    `DealMaker (${report.repo} v${report.version}) — 8-Harness Installer [${mode} | shell:false]`,
    `Harnesses: ${report.summary.detectedCount}/${report.summary.totalHarnesses} detected · ${report.summary.syncedCount} ${report.dryRun ? 'would-sync' : 'synced'} · ${report.summary.prunedCount} pruned`,
    '',
  ];
  for (const h of report.harnesses || []) {
    const marker = h.detected ? (report.dryRun ? '[DRY]' : '[OK ]') : '[---]';
    const detail = h.actions && h.actions.length > 0 ? h.actions.join('; ') : 'not detected';
    lines.push(`${marker} ${h.name} (${h.id}): ${h.status} — ${detail}`);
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
    noPull: false,
    help: false,
    sloptimizeMode: undefined,
    graphNavigationMode: undefined,
    antigravityMode: undefined,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '--no-pull') opts.noPull = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--sloptimize') {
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
        'DealMaker 8-Harness Installer & Updater (Quota Quinn)',
        'Usage: node scripts/install-all.js [--dry-run] [--json] [--no-pull] [--sloptimize[=auto|enabled|disabled]] [--no-sloptimize] [--graph-nav[=auto|enabled|disabled]] [--no-graph-nav] [--antigravity-mode=<skills|agents>] [--antigravity-skills] [--antigravity-agents]',
        '',
        'Options:',
        '  --dry-run                         Preview detected harnesses and planned updates without mutating files',
        '  --json                            Emit machine-readable JSON report covering all harnesses and tooling policy',
        '  --no-pull                         Skip git pull --ff-only before syncing',
        '  --sloptimize[=auto|enabled|disabled]  Configure SlopTimize (st) token-savings mode (default: CREW_SLOPTIMIZE_MODE or auto)',
        '  --no-sloptimize                   Disable SlopTimize (st) prefixing cleanly (alias for --sloptimize=disabled)',
        '  --graph-nav[=auto|enabled|disabled]   Configure RustyGraphify graph-navigation mode (default: CREW_GRAPH_NAVIGATION_MODE or auto)',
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
  resolveCmdShim,
  buildSafeSpawnSpec,
  runSafeSpawn,
  mergeCodexConfigToml,
  mergeGrokEnabledPluginsToml,
  updateGrokRegistryFile,
  pruneSupersededVersions,
  resolveCrewConfigDir,
  loadAndValidatePersonaManifest,
  registerCrewPresence,
  syncAllHarnesses,
  formatSyncReport,
};

if (require.main === module) {
  main();
}
