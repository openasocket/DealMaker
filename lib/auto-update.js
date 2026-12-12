#!/usr/bin/env node
'use strict';
/**
 * Zero-dependency, zero-token daily (24-hour) solo auto-update checker &
 * CLI-harness updater for DealMaker.
 *
 * Design & Safety Contract:
 * - Defers automatically to CrewFlashMob (status: "deferred_to_flashmob") when
 *   `$CREW_CONFIG_DIR/registry/personas/flashmob.json` exists AND CrewFlashMob
 *   auto-update is enabled with persona updates on (`$CREW_CONFIG_DIR/auto-update.json`
 *   does not disable `enabled` or `updatePersonas`), ensuring zero race/duplication
 *   with CrewFlashMob's 8-hour updater.
 * - Persists state atomically (0o600, symlink fail-closed via lstatSync & O_NOFOLLOW)
 *   in `$CREW_CONFIG_DIR/auto-update/dealmaker.json` with an exclusive `wx` lockfile
 *   (`dealmaker.lock`, 5-minute stale guard).
 * - Default cadence: 24 hours (`DEFAULT_INTERVAL_HOURS = 24`, configurable 1..168h;
 *   disableable via `CREW_AUTO_UPDATE=0`, `DEALMAKER_AUTO_UPDATE=0`, or config).
 * - Fast (<1 ms) zero-stdout background trigger for SessionStart/activation hooks:
 *   spawns a detached unref'd background updater ONLY when >= intervalHours elapsed,
 *   inside a supported CLI harness (never inside Crew Desktop `CREW_APP=1`), not in
 *   test context, and not under `CREW_ENCLAVE=1` / `CREW_NO_NETWORK=1`.
 * - HTTPS-only GitHub release check (`https://api.github.com/repos/openasocket/DealMaker/releases/latest`,
 *   strict semver tag check, 5s timeout, <=256 KiB body cap).
 * - Never overwrites a dirty local git worktree (reports `update_available`).
 * - For standalone installs, shallow-clones `v<latest>` into a private 0o700 temp dir
 *   with hardened git flags (`core.hooksPath=/dev/null`, `core.fsmonitor=false`,
 *   `core.symlinks=false`, `protocol.file.allow=never`, `shell: false`), verifies
 *   manifest version matches the tag, and syncs installed harness copies via
 *   `scripts/install-all.js --no-pull`.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const https = require('node:https');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');

const {
  isPlainObject,
  assertNotSymlinkIfExists,
  assertNoSymlinksUnderRoot,
  readBoundedRegularFileNoFollow,
  writeJsonAtomic,
} = require('./fs-safe');

const ROOT = path.resolve(__dirname, '..');
const CLI_ENTRY_PATH = __filename;

const PLUGIN_ID = 'dealmaker';
const AUTO_UPDATE_SCHEMA_VERSION = 1;
const DEFAULT_INTERVAL_HOURS = 24;
const MIN_INTERVAL_HOURS = 1;
const MAX_INTERVAL_HOURS = 168;
const MAX_STATE_FILE_BYTES = 16 * 1024;
const MAX_GITHUB_RESPONSE_BYTES = 256 * 1024;
const DEFAULT_HTTP_TIMEOUT_MS = 5000;
const DEFAULT_GIT_TIMEOUT_MS = 20000;
const DEFAULT_INSTALL_TIMEOUT_MS = 45000;
const LOCK_STALE_MS = 5 * 60 * 1000;
const MAX_AUTO_UPDATE_CLI_BYTES = 8192;

const REPO_SLUG = 'openasocket/DealMaker';
const REPO_GIT_URL = `https://github.com/${REPO_SLUG}.git`;
const GITHUB_LATEST_RELEASE_URL = `https://api.github.com/repos/${REPO_SLUG}/releases/latest`;

const O_NOFOLLOW = typeof fs.constants.O_NOFOLLOW === 'number' ? fs.constants.O_NOFOLLOW : 0;

const CLI_HARNESS_IDS = Object.freeze(
  new Set([
    'claude',
    'codex',
    'antigravity',
    'grok',
    'gemini',
    'copilot',
    'pi',
    'opencode',
    'cursor',
  ])
);

const VALID_HARNESS_OVERRIDES = Object.freeze(
  new Set([...CLI_HARNESS_IDS, 'crew'])
);

const HARNESS_ENV_PROBES = Object.freeze([
  {
    host: 'antigravity',
    vars: [
      'ANTIGRAVITY_CLI',
      'AGY_SESSION_ID',
      'ANTIGRAVITY_SESSION_ID',
      'ANTIGRAVITY_CONVERSATION_ID',
      'ANTIGRAVITY_AGENT',
      'AGY_CONFIG_DIR',
    ],
  },
  { host: 'claude', vars: ['CLAUDE_PLUGIN_ROOT', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT'] },
  { host: 'codex', vars: ['CODEX_THREAD_ID', 'CODEX_SANDBOX', 'CODEX_CI'] },
  { host: 'grok', vars: ['GROK_SESSION_ID', 'GROK_HOOK_EVENT', 'GROK_WORKSPACE_ROOT', 'GROK_LEADER_SOCKET'] },
  { host: 'cursor', vars: ['CURSOR_PLUGIN_ROOT', 'CURSOR_AGENT', 'CURSOR_TRACE_ID'] },
  { host: 'gemini', vars: ['GEMINI_CLI', 'GEMINI_EXTENSION_DIR'] },
  { host: 'copilot', vars: ['COPILOT_CLI', 'GITHUB_COPILOT_CLI'] },
  { host: 'opencode', vars: ['OPENCODE', 'OPENCODE_SESSION_ID'] },
  { host: 'pi', vars: ['PI_CODING_AGENT', 'OMP_SESSION_ID'] },
]);

const HARDENED_GIT_FLAGS = Object.freeze([
  '-c', 'core.hooksPath=/dev/null',
  '-c', 'core.fsmonitor=false',
  '-c', 'core.symlinks=false',
  '-c', 'protocol.file.allow=never',
]);

const DANGEROUS_CHILD_ENV_EXACT = Object.freeze(
  new Set([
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
    'GIT_SSH',
    'GIT_SSH_COMMAND',
    'GIT_EXEC_PATH',
    'GIT_TEMPLATE_DIR',
    'GIT_CONFIG_PARAMETERS',
    'GIT_CONFIG_COUNT',
    'GIT_CONFIG_GLOBAL',
    'GIT_CONFIG_SYSTEM',
    'GIT_EXTERNAL_DIFF',
    'GIT_ASKPASS',
    'SSH_ASKPASS',
    'BASH_ENV',
    'ENV',
    'ZDOTDIR',
  ])
);

// Strictly linear-time semver validator (no nested quantifiers / ReDoS-safe)
const VALID_SEMVER_RE = /^v?(\d{1,5})\.(\d{1,5})\.(\d{1,5})(?:-([0-9A-Za-z][0-9A-Za-z.-]{0,31}))?$/;

function hasNonEmptyEnv(env, name) {
  return Boolean(env && env[name] !== undefined && env[name] !== null && String(env[name]).trim() !== '');
}

function parseEnvBool(raw) {
  if (raw === undefined || raw === null) return null;
  const s = String(raw).trim().toLowerCase();
  if (s === '1' || s === 'true' || s === 'yes' || s === 'on') return true;
  if (s === '0' || s === 'false' || s === 'no' || s === 'off') return false;
  return null;
}

function scrubChildEnv(env = process.env) {
  const safeEnv = env && typeof env === 'object' ? env : process.env;
  const out = {};
  for (const [k, v] of Object.entries(safeEnv)) {
    if (v === undefined || v === null) continue;
    const upper = k.toUpperCase();
    if (DANGEROUS_CHILD_ENV_EXACT.has(upper)) continue;
    if (upper.startsWith('BASH_FUNC_') || upper.startsWith('GIT_CONFIG_KEY_') || upper.startsWith('GIT_CONFIG_VALUE_')) {
      continue;
    }
    out[k] = String(v);
  }
  out.GIT_TERMINAL_PROMPT = '0';
  return out;
}

function resolveCrewConfigDir(env = process.env) {
  const safeEnv = env && typeof env === 'object' ? env : process.env;
  if (hasNonEmptyEnv(safeEnv, 'CREW_CONFIG_DIR')) {
    return path.resolve(String(safeEnv.CREW_CONFIG_DIR).trim());
  }
  const home =
    (hasNonEmptyEnv(safeEnv, 'HOME') && String(safeEnv.HOME).trim()) ||
    (hasNonEmptyEnv(safeEnv, 'USERPROFILE') && String(safeEnv.USERPROFILE).trim()) ||
    os.homedir();
  const base = hasNonEmptyEnv(safeEnv, 'XDG_CONFIG_HOME')
    ? String(safeEnv.XDG_CONFIG_HOME).trim()
    : path.join(home, '.config');
  return path.resolve(path.join(base, 'crew'));
}

function resolveAutoUpdatePaths(env = process.env) {
  const cfgDir = resolveCrewConfigDir(env);
  const autoUpdateDir = path.join(cfgDir, 'auto-update');
  return {
    cfgDir,
    autoUpdateDir,
    statePath: path.join(autoUpdateDir, `${PLUGIN_ID}.json`),
    lockPath: path.join(autoUpdateDir, `${PLUGIN_ID}.lock`),
    flashmobRegistryPath: path.join(cfgDir, 'registry', 'personas', 'flashmob.json'),
    flashmobAutoUpdatePath: path.join(cfgDir, 'auto-update.json'),
  };
}

function normalizeSemver(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const match = VALID_SEMVER_RE.exec(trimmed);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }
  const pre = match[4] ? `-${match[4]}` : '';
  return `${major}.${minor}.${patch}${pre}`;
}

function parseSemverParts(raw) {
  const norm = normalizeSemver(raw);
  if (!norm) return null;
  const match = VALID_SEMVER_RE.exec(norm);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] || '',
  };
}

/**
 * Compare two semver strings (`a` vs `b`).
 * Returns 1 if a > b, -1 if a < b, 0 if equal, or null if either is invalid.
 */
function compareSemver(a, b) {
  const pa = parseSemverParts(a);
  const pb = parseSemverParts(b);
  if (!pa || !pb) return null;
  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;
  // Stable release > prerelease of same core version
  if (!pa.prerelease && pb.prerelease) return 1;
  if (pa.prerelease && !pb.prerelease) return -1;
  if (pa.prerelease === pb.prerelease) return 0;
  return pa.prerelease > pb.prerelease ? 1 : -1;
}

function parseIntervalHours(raw, fallback = DEFAULT_INTERVAL_HOURS) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < MIN_INTERVAL_HOURS || n > MAX_INTERVAL_HOURS) {
    throw new Error(
      `Invalid auto-update interval "${raw}": expected integer hours between ${MIN_INTERVAL_HOURS} and ${MAX_INTERVAL_HOURS}`
    );
  }
  return n;
}

function sanitizeShortText(raw, maxLen = 160) {
  if (raw === undefined || raw === null) return null;
  let cleaned = '';
  const str = String(raw);
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    cleaned += code < 0x20 || code === 0x7f ? ' ' : str[i];
  }
  cleaned = cleaned.trim();
  if (!cleaned) return null;
  return cleaned.length <= maxLen ? cleaned : `${cleaned.slice(0, maxLen - 1)}…`;
}

function readManifestVersionSafe(rootDir, filename) {
  try {
    const resolvedRoot = path.resolve(rootDir);
    const filePath = path.join(resolvedRoot, filename);
    assertNoSymlinksUnderRoot(filePath, resolvedRoot, filename);
    const raw = readBoundedRegularFileNoFollow(filePath, 65536, filename);
    const parsed = JSON.parse(raw);
    if (!isPlainObject(parsed)) return null;
    return normalizeSemver(parsed.version);
  } catch {
    return null;
  }
}

function readInstalledVersion(rootDir = ROOT) {
  return (
    readManifestVersionSafe(rootDir, 'package.json') ||
    readManifestVersionSafe(rootDir, 'crew-persona.json') ||
    '0.0.0'
  );
}

function isEnclaveOrNoNetwork(env = process.env) {
  const safeEnv = env && typeof env === 'object' ? env : process.env;
  return (
    parseEnvBool(safeEnv.CREW_ENCLAVE) === true ||
    parseEnvBool(safeEnv.CREW_NO_NETWORK) === true
  );
}

function isCrewDesktop(env = process.env) {
  const safeEnv = env && typeof env === 'object' ? env : process.env;
  if (!hasNonEmptyEnv(safeEnv, 'CREW_APP')) return false;
  return parseEnvBool(safeEnv.CREW_APP) !== false;
}

function isTestContext(env = process.env) {
  const safeEnv = env && typeof env === 'object' ? env : process.env;
  return (
    hasNonEmptyEnv(safeEnv, 'NODE_TEST_CONTEXT') ||
    hasNonEmptyEnv(safeEnv, 'VITEST') ||
    hasNonEmptyEnv(safeEnv, 'JEST_WORKER_ID') ||
    hasNonEmptyEnv(safeEnv, 'MOCHA_COLORS')
  );
}

function isRunningInCliHarness(env = process.env, explicitHarness = null) {
  const safeEnv = env && typeof env === 'object' ? env : process.env;
  // Crew Desktop (`CREW_APP=1`) MUST NEVER run solo CLI auto-updates
  if (isCrewDesktop(safeEnv)) {
    return { isCliHarness: false, harness: 'crew', source: 'env:CREW_APP' };
  }

  if (explicitHarness !== null && explicitHarness !== undefined && String(explicitHarness).trim() !== '') {
    const host = String(explicitHarness).trim().toLowerCase();
    if (VALID_HARNESS_OVERRIDES.has(host)) {
      return {
        isCliHarness: CLI_HARNESS_IDS.has(host),
        harness: host,
        source: 'explicit',
      };
    }
    return { isCliHarness: false, harness: 'unknown', source: 'invalid' };
  }

  if (hasNonEmptyEnv(safeEnv, 'CREW_HARNESS')) {
    const host = String(safeEnv.CREW_HARNESS).trim().toLowerCase();
    if (host !== 'auto') {
      if (VALID_HARNESS_OVERRIDES.has(host)) {
        return {
          isCliHarness: CLI_HARNESS_IDS.has(host),
          harness: host,
          source: 'env:CREW_HARNESS',
        };
      }
      return { isCliHarness: false, harness: 'unknown', source: 'invalid' };
    }
  }

  for (const probe of HARNESS_ENV_PROBES) {
    for (const varName of probe.vars) {
      if (hasNonEmptyEnv(safeEnv, varName)) {
        return {
          isCliHarness: CLI_HARNESS_IDS.has(probe.host),
          harness: probe.host,
          source: `env:${varName}`,
        };
      }
    }
  }

  return { isCliHarness: false, harness: 'unknown', source: 'undetected' };
}

/**
 * Defer to CrewFlashMob's 8-hour updater whenever CrewFlashMob is installed
 * (`$CREW_CONFIG_DIR/registry/personas/flashmob.json` exists) AND CrewFlashMob
 * auto-update is enabled with persona updates on (`$CREW_CONFIG_DIR/auto-update.json`
 * does not disable `enabled` or `updatePersonas`).
 */
function shouldDeferToFlashMob(env = process.env) {
  const safeEnv = env && typeof env === 'object' ? env : process.env;
  const { cfgDir, flashmobRegistryPath, flashmobAutoUpdatePath } = resolveAutoUpdatePaths(safeEnv);

  // 1. Check whether CrewFlashMob presence descriptor exists (symlink fail-closed)
  let regStat;
  try {
    regStat = assertNoSymlinksUnderRoot(flashmobRegistryPath, cfgDir, 'flashmob persona registry');
  } catch {
    return { defer: false, reason: 'flashmob_registry_untrusted' };
  }
  if (!regStat || !regStat.isFile()) {
    return { defer: false, reason: 'flashmob_not_installed' };
  }

  // 2. Check env-level kill-switches for CrewFlashMob persona auto-updates
  if (parseEnvBool(safeEnv.CREW_AUTO_UPDATE_PERSONAS) === false) {
    return { defer: false, reason: 'flashmob_personas_disabled' };
  }

  // 3. Inspect `$CREW_CONFIG_DIR/auto-update.json` (CrewFlashMob's updater config)
  let fmStat;
  try {
    fmStat = assertNoSymlinksUnderRoot(flashmobAutoUpdatePath, cfgDir, 'flashmob auto-update config');
  } catch {
    // Symlink tampering on CrewFlashMob's auto-update.json -> fail closed (do not trust)
    return { defer: false, reason: 'flashmob_config_untrusted' };
  }

  if (!fmStat) {
    // Absent auto-update.json means CrewFlashMob runs with defaults: enabled=true, updatePersonas=true
    return { defer: true, reason: 'flashmob_active' };
  }

  if (!fmStat.isFile()) {
    return { defer: false, reason: 'flashmob_config_untrusted' };
  }

  try {
    const raw = readBoundedRegularFileNoFollow(
      flashmobAutoUpdatePath,
      MAX_STATE_FILE_BYTES,
      'flashmob auto-update config'
    );
    const parsed = JSON.parse(raw);
    if (isPlainObject(parsed)) {
      if (parsed.enabled === false) {
        return { defer: false, reason: 'flashmob_auto_update_disabled' };
      }
      if (parsed.updatePersonas === false) {
        return { defer: false, reason: 'flashmob_personas_disabled' };
      }
    }
    return { defer: true, reason: 'flashmob_active' };
  } catch {
    // Unparseable JSON falls back to CrewFlashMob's own default (enabled=true, updatePersonas=true)
    return { defer: true, reason: 'flashmob_active' };
  }
}

function defaultAutoUpdateState(rootDir = ROOT) {
  return {
    schemaVersion: AUTO_UPDATE_SCHEMA_VERSION,
    plugin: PLUGIN_ID,
    enabled: true,
    intervalHours: DEFAULT_INTERVAL_HOURS,
    installedVersion: readInstalledVersion(rootDir),
    latestVersion: null,
    lastCheckedAt: null,
    lastCheckStatus: 'idle',
    lastUpdatedAt: null,
    lastUpdatedFrom: null,
    lastHarness: null,
    lastError: null,
    sourceRepo: REPO_SLUG,
  };
}

function readAutoUpdateState(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const env = opts.env && typeof opts.env === 'object' ? opts.env : process.env;
  const rootDir = opts.rootDir || ROOT;
  const defaults = defaultAutoUpdateState(rootDir);
  const { cfgDir, statePath } = resolveAutoUpdatePaths(env);

  let merged = { ...defaults };
  try {
    const st = assertNoSymlinksUnderRoot(statePath, cfgDir, 'dealmaker auto-update state');
    if (st && st.isFile() && st.size > 0 && st.size <= MAX_STATE_FILE_BYTES) {
      const raw = readBoundedRegularFileNoFollow(
        statePath,
        MAX_STATE_FILE_BYTES,
        'dealmaker auto-update state'
      );
      const parsed = JSON.parse(raw);
      if (isPlainObject(parsed)) {
        const intervalHours =
          Number.isInteger(parsed.intervalHours) &&
          parsed.intervalHours >= MIN_INTERVAL_HOURS &&
          parsed.intervalHours <= MAX_INTERVAL_HOURS
            ? parsed.intervalHours
            : DEFAULT_INTERVAL_HOURS;
        merged = {
          ...defaults,
          enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : defaults.enabled,
          intervalHours,
          installedVersion: defaults.installedVersion,
          latestVersion: normalizeSemver(parsed.latestVersion),
          lastCheckedAt:
            typeof parsed.lastCheckedAt === 'string' && parsed.lastCheckedAt.trim()
              ? parsed.lastCheckedAt.trim()
              : null,
          lastCheckStatus:
            typeof parsed.lastCheckStatus === 'string' && parsed.lastCheckStatus.trim()
              ? sanitizeShortText(parsed.lastCheckStatus, 40)
              : 'idle',
          lastUpdatedAt:
            typeof parsed.lastUpdatedAt === 'string' && parsed.lastUpdatedAt.trim()
              ? parsed.lastUpdatedAt.trim()
              : null,
          lastUpdatedFrom: normalizeSemver(parsed.lastUpdatedFrom),
          lastHarness:
            typeof parsed.lastHarness === 'string' && parsed.lastHarness.trim()
              ? sanitizeShortText(parsed.lastHarness, 32)
              : null,
          lastError: sanitizeShortText(parsed.lastError, 160),
        };
      }
    }
  } catch {
    // Fail safe to defaults if absent, corrupted, or symlinked
  }

  // Env kill-switches (`CREW_AUTO_UPDATE=0` or `DEALMAKER_AUTO_UPDATE=0`) always disable
  if (parseEnvBool(env.CREW_AUTO_UPDATE) === false || parseEnvBool(env.DEALMAKER_AUTO_UPDATE) === false) {
    merged.enabled = false;
  }

  return merged;
}

function writeAutoUpdateState(nextState, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const env = opts.env && typeof opts.env === 'object' ? opts.env : process.env;
  const rootDir = opts.rootDir || ROOT;
  const { cfgDir, autoUpdateDir, statePath } = resolveAutoUpdatePaths(env);

  assertNotSymlinkIfExists(cfgDir, 'crew config dir');
  fs.mkdirSync(cfgDir, { recursive: true, mode: 0o700 });
  assertNoSymlinksUnderRoot(autoUpdateDir, cfgDir, 'auto-update dir');
  fs.mkdirSync(autoUpdateDir, { recursive: true, mode: 0o700 });
  assertNoSymlinksUnderRoot(statePath, cfgDir, 'dealmaker auto-update state');
  assertNotSymlinkIfExists(statePath, 'dealmaker auto-update state');

  const defaults = defaultAutoUpdateState(rootDir);
  const src = nextState && typeof nextState === 'object' ? nextState : {};
  const payload = {
    schemaVersion: AUTO_UPDATE_SCHEMA_VERSION,
    plugin: PLUGIN_ID,
    enabled: typeof src.enabled === 'boolean' ? src.enabled : defaults.enabled,
    intervalHours: parseIntervalHours(src.intervalHours, defaults.intervalHours),
    installedVersion: normalizeSemver(src.installedVersion) || defaults.installedVersion,
    latestVersion: normalizeSemver(src.latestVersion),
    lastCheckedAt:
      typeof src.lastCheckedAt === 'string' && src.lastCheckedAt.trim()
        ? src.lastCheckedAt.trim()
        : null,
    lastCheckStatus: sanitizeShortText(src.lastCheckStatus, 40) || 'idle',
    lastUpdatedAt:
      typeof src.lastUpdatedAt === 'string' && src.lastUpdatedAt.trim()
        ? src.lastUpdatedAt.trim()
        : null,
    lastUpdatedFrom: normalizeSemver(src.lastUpdatedFrom),
    lastHarness: sanitizeShortText(src.lastHarness, 32),
    lastError: sanitizeShortText(src.lastError, 160),
    sourceRepo: REPO_SLUG,
  };

  writeJsonAtomic(statePath, payload, {
    mode: 0o600,
    ensureDir: false,
    label: 'dealmaker auto-update state',
    boundaryDir: cfgDir,
  });
  return payload;
}

function updateAutoUpdateConfig(patch = {}, options = {}) {
  const current = readAutoUpdateState(options);
  const next = { ...current };
  if (patch.toggle === true) {
    next.enabled = !current.enabled;
  } else if (typeof patch.enabled === 'boolean') {
    next.enabled = patch.enabled;
  }
  if (patch.intervalHours !== undefined) {
    next.intervalHours = parseIntervalHours(patch.intervalHours, current.intervalHours);
  }
  return writeAutoUpdateState(next, options);
}

function isUpdateCheckDue(state, nowMs = Date.now()) {
  const s = state && typeof state === 'object' ? state : defaultAutoUpdateState();
  const intervalHours =
    Number.isInteger(s.intervalHours) &&
    s.intervalHours >= MIN_INTERVAL_HOURS &&
    s.intervalHours <= MAX_INTERVAL_HOURS
      ? s.intervalHours
      : DEFAULT_INTERVAL_HOURS;
  const intervalMs = intervalHours * 60 * 60 * 1000;

  if (!s.enabled) {
    return { due: false, reason: 'disabled', intervalMs, nextCheckAt: null };
  }
  if (!s.lastCheckedAt) {
    return { due: true, reason: 'never_checked', intervalMs, nextCheckAt: new Date(nowMs).toISOString() };
  }
  const lastMs = Date.parse(s.lastCheckedAt);
  if (!Number.isFinite(lastMs)) {
    return { due: true, reason: 'invalid_timestamp', intervalMs, nextCheckAt: new Date(nowMs).toISOString() };
  }
  const nextMs = lastMs + intervalMs;
  if (nowMs >= nextMs) {
    return { due: true, reason: 'interval_elapsed', intervalMs, nextCheckAt: new Date(nextMs).toISOString() };
  }
  return { due: false, reason: 'not_due', intervalMs, nextCheckAt: new Date(nextMs).toISOString() };
}

function tryAcquireUpdateLock(lockPath, cfgDir, nowMs = Date.now()) {
  try {
    assertNotSymlinkIfExists(cfgDir, 'crew config dir');
    fs.mkdirSync(cfgDir, { recursive: true, mode: 0o700 });
    const lockDir = path.dirname(lockPath);
    assertNoSymlinksUnderRoot(lockDir, cfgDir, 'dealmaker auto-update lock dir');
    fs.mkdirSync(lockDir, { recursive: true, mode: 0o700 });
    assertNoSymlinksUnderRoot(lockPath, cfgDir, 'dealmaker auto-update lock');
    const existing = assertNotSymlinkIfExists(lockPath, 'dealmaker auto-update lock');
    if (existing && existing.isFile()) {
      const ageMs = nowMs - existing.mtimeMs;
      if (ageMs < LOCK_STALE_MS) {
        return null;
      }
      try {
        fs.unlinkSync(lockPath);
      } catch {
        return null;
      }
    } else if (existing) {
      return null;
    }

    const openFlags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | O_NOFOLLOW;
    const fd = fs.openSync(lockPath, openFlags, 0o600);
    try {
      fs.writeSync(
        fd,
        JSON.stringify({ pid: process.pid, startedAt: new Date(nowMs).toISOString() })
      );
    } finally {
      fs.closeSync(fd);
    }

    return () => {
      try {
        const st = assertNotSymlinkIfExists(lockPath, 'dealmaker auto-update lock');
        if (st && st.isFile()) {
          fs.unlinkSync(lockPath);
        }
      } catch {
        // Ignore cleanup races
      }
    };
  } catch {
    return null;
  }
}

function fetchJsonHttps(
  urlString,
  { timeoutMs = DEFAULT_HTTP_TIMEOUT_MS, userAgent = `${PLUGIN_ID}/auto-update` } = {},
  redirectsLeft = 3
) {
  return new Promise((resolve, reject) => {
    let parsedUrl;
    try {
      parsedUrl = new URL(urlString);
    } catch (err) {
      reject(new Error(`Invalid URL: ${err.message}`));
      return;
    }
    if (parsedUrl.protocol !== 'https:') {
      reject(new Error('Refusing non-HTTPS update check URL'));
      return;
    }

    const req = https.get(
      parsedUrl,
      {
        headers: {
          'User-Agent': userAgent,
          Accept: 'application/vnd.github+json',
        },
        timeout: timeoutMs,
      },
      (res) => {
        const status = res.statusCode || 0;
        if (
          (status === 301 || status === 302 || status === 307 || status === 308) &&
          res.headers.location &&
          redirectsLeft > 0
        ) {
          res.resume();
          let nextUrl;
          try {
            nextUrl = new URL(res.headers.location, parsedUrl).toString();
          } catch (err) {
            reject(new Error(`Invalid redirect URL: ${err.message}`));
            return;
          }
          fetchJsonHttps(nextUrl, { timeoutMs, userAgent }, redirectsLeft - 1).then(resolve, reject);
          return;
        }
        if (status < 200 || status >= 300) {
          res.resume();
          reject(new Error(`HTTP ${status} from release check`));
          return;
        }
        const chunks = [];
        let total = 0;
        let exceeded = false;
        res.on('data', (chunk) => {
          if (exceeded) return;
          total += chunk.length;
          if (total > MAX_GITHUB_RESPONSE_BYTES) {
            exceeded = true;
            req.destroy(new Error('Release metadata exceeded 256 KiB cap'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          if (exceeded) return;
          try {
            const text = Buffer.concat(chunks, total).toString('utf8');
            resolve(JSON.parse(text));
          } catch (err) {
            reject(new Error(`Invalid release JSON: ${err.message}`));
          }
        });
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error(`Release check timed out after ${timeoutMs}ms`));
    });
    req.on('error', reject);
  });
}

function runGitSync(args, { cwd, env, timeoutMs = DEFAULT_GIT_TIMEOUT_MS } = {}) {
  const res = spawnSync('git', [...HARDENED_GIT_FLAGS, ...args], {
    cwd,
    env: scrubChildEnv(env),
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 512 * 1024,
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return {
    ok: Boolean(res && !res.error && res.status === 0),
    status: res && typeof res.status === 'number' ? res.status : 1,
    stdout: res && typeof res.stdout === 'string' ? res.stdout : '',
    stderr:
      res && typeof res.stderr === 'string'
        ? res.stderr
        : res && res.error
          ? res.error.message
          : '',
  };
}

function fetchLatestVersionViaGitTags({ env = process.env, timeoutMs = DEFAULT_GIT_TIMEOUT_MS, runGit = runGitSync } = {}) {
  const res = runGit(['ls-remote', '--tags', '--refs', REPO_GIT_URL, 'v*'], {
    env,
    timeoutMs,
  });
  if (!res || !res.ok || typeof res.stdout !== 'string') {
    return null;
  }
  let best = null;
  for (const line of res.stdout.split(/\r?\n/)) {
    const idx = line.indexOf('refs/tags/');
    if (idx < 0) continue;
    const tag = line.slice(idx + 'refs/tags/'.length).trim();
    const ver = normalizeSemver(tag);
    if (!ver || ver.includes('-')) continue;
    if (!best || compareSemver(ver, best) > 0) {
      best = ver;
    }
  }
  return best;
}

async function fetchLatestReleaseVersion(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const installedVersion = opts.installedVersion || readInstalledVersion(opts.rootDir || ROOT);
  const timeoutMs =
    Number.isInteger(opts.timeoutMs) && opts.timeoutMs > 0
      ? opts.timeoutMs
      : DEFAULT_HTTP_TIMEOUT_MS;
  const fetchJson = typeof opts.fetchJson === 'function' ? opts.fetchJson : fetchJsonHttps;

  try {
    const body = await fetchJson(GITHUB_LATEST_RELEASE_URL, {
      timeoutMs,
      userAgent: `${PLUGIN_ID}/${installedVersion}`,
    });
    const ver = normalizeSemver(body && (body.tag_name || body.name));
    if (ver && !ver.includes('-')) {
      return { ok: true, version: ver, source: 'github-releases' };
    }
    return { ok: false, version: null, error: 'Latest release did not contain a valid semver tag' };
  } catch (httpErr) {
    if (!opts.disableGitFallback) {
      const gitVer = fetchLatestVersionViaGitTags({
        env: opts.env || process.env,
        timeoutMs: Math.max(timeoutMs, 10000),
        runGit: typeof opts.runGit === 'function' ? opts.runGit : runGitSync,
      });
      if (gitVer) {
        return { ok: true, version: gitVer, source: 'git-tags' };
      }
    }
    return {
      ok: false,
      version: null,
      error: sanitizeShortText(httpErr && httpErr.message ? httpErr.message : String(httpErr), 140),
    };
  }
}

function runInstallAllScript(installScriptPath, { cwd, env, timeoutMs = DEFAULT_INSTALL_TIMEOUT_MS } = {}) {
  const res = spawnSync(process.execPath, [installScriptPath, '--no-pull'], {
    cwd,
    env: scrubChildEnv(env),
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 1024 * 1024,
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return {
    ok: Boolean(res && !res.error && res.status === 0),
    status: res && typeof res.status === 'number' ? res.status : 1,
    stdout: res && typeof res.stdout === 'string' ? res.stdout : '',
    stderr:
      res && typeof res.stderr === 'string'
        ? res.stderr
        : res && res.error
          ? res.error.message
          : '',
  };
}

function verifyClonedReleaseManifests(cloneDir, expectedVersion) {
  const pkgVer = readManifestVersionSafe(cloneDir, 'package.json');
  if (pkgVer !== expectedVersion) {
    return {
      ok: false,
      version: pkgVer || '0.0.0',
      error: `Cloned tag v${expectedVersion} package.json version mismatch (${pkgVer || 'missing'})`,
    };
  }
  const personaPath = path.join(cloneDir, 'crew-persona.json');
  if (fs.existsSync(personaPath)) {
    const personaVer = readManifestVersionSafe(cloneDir, 'crew-persona.json');
    if (personaVer !== expectedVersion) {
      return {
        ok: false,
        version: personaVer || '0.0.0',
        error: `Cloned tag v${expectedVersion} crew-persona.json version mismatch (${personaVer || 'missing'})`,
      };
    }
  }
  return { ok: true, version: pkgVer };
}

function applyDealMakerUpdate({
  latestVersion,
  rootDir = ROOT,
  env = process.env,
  runGit = runGitSync,
  runInstall = runInstallAllScript,
} = {}) {
  const resolvedRoot = path.resolve(rootDir);
  const hasGitDir = fs.existsSync(path.join(resolvedRoot, '.git'));

  // Strategy 1: Local git checkout — NEVER overwrite dirty worktrees or non-main branches
  if (hasGitDir) {
    const statusRes = runGit(['status', '--porcelain'], { cwd: resolvedRoot, env, timeoutMs: 3000 });
    if (!statusRes.ok || statusRes.stdout.trim() !== '') {
      return {
        ok: false,
        skippedDirtyWorktree: true,
        error: 'Local git checkout has uncommitted changes; skipping automatic git pull',
      };
    }

    const branchRes = runGit(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: resolvedRoot, env, timeoutMs: 3000 });
    const remotesRes = runGit(['remote'], { cwd: resolvedRoot, env, timeoutMs: 3000 });
    const remotes = remotesRes.ok
      ? remotesRes.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
      : [];

    if (!branchRes.ok || branchRes.stdout.trim() !== 'main' || !remotes.includes('origin')) {
      return {
        ok: false,
        skippedDirtyWorktree: true,
        error: 'Local git checkout is not on clean main with origin remote; skipping automatic git pull',
      };
    }

    const pullRes = runGit(['pull', '--ff-only', 'origin', 'main', '--tags'], {
      cwd: resolvedRoot,
      env,
      timeoutMs: DEFAULT_GIT_TIMEOUT_MS,
    });
    if (!pullRes.ok) {
      return {
        ok: false,
        error: sanitizeShortText(pullRes.stderr || 'git pull --ff-only failed', 140),
      };
    }

    const installScript = path.join(resolvedRoot, 'scripts', 'install-all.js');
    if (!fs.existsSync(installScript)) {
      return { ok: false, error: 'scripts/install-all.js missing after git pull' };
    }
    const syncRes = runInstall(installScript, { cwd: resolvedRoot, env });
    if (!syncRes.ok) {
      return {
        ok: false,
        error: sanitizeShortText(syncRes.stderr || 'install-all sync failed', 140),
      };
    }
    return {
      ok: true,
      method: 'git-ff-install',
      installedVersion: readInstalledVersion(resolvedRoot),
    };
  }

  // Strategy 2: Standalone / installed harness copy — shallow-clone release tag into a private 0o700 temp dir
  const safeVer = normalizeSemver(latestVersion);
  if (!safeVer || safeVer.includes('-')) {
    return { ok: false, error: 'Invalid target version for standalone update' };
  }

  const tmpDir = fs.mkdtempSync(
    path.join(os.tmpdir(), `dealmaker-auto-update-${crypto.randomBytes(4).toString('hex')}-`)
  );
  try {
    try {
      fs.chmodSync(tmpDir, 0o700);
    } catch {
      // Best-effort permission tightening on non-POSIX filesystems
    }
    const cloneDir = path.join(tmpDir, 'repo');
    const cloneRes = runGit(
      ['clone', '--depth', '1', '--branch', `v${safeVer}`, REPO_GIT_URL, cloneDir],
      { cwd: tmpDir, env, timeoutMs: DEFAULT_GIT_TIMEOUT_MS }
    );
    if (!cloneRes.ok) {
      return {
        ok: false,
        error: sanitizeShortText(cloneRes.stderr || `git clone v${safeVer} failed`, 140),
      };
    }

    const verified = verifyClonedReleaseManifests(cloneDir, safeVer);
    if (!verified.ok) {
      return { ok: false, error: verified.error };
    }

    const installScript = path.join(cloneDir, 'scripts', 'install-all.js');
    try {
      const st = assertNoSymlinksUnderRoot(installScript, cloneDir, 'install-all.js');
      if (!st || !st.isFile()) {
        return { ok: false, error: 'scripts/install-all.js missing in cloned release' };
      }
    } catch (err) {
      return { ok: false, error: sanitizeShortText(err.message || 'Invalid install-all.js', 140) };
    }

    const syncRes = runInstall(installScript, { cwd: cloneDir, env });
    if (!syncRes.ok) {
      return {
        ok: false,
        error: sanitizeShortText(syncRes.stderr || 'install-all sync failed', 140),
      };
    }

    return {
      ok: true,
      method: 'release-clone-install',
      installedVersion: verified.version,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Check for DealMaker updates (every `intervalHours`, default 24h) and apply
 * automatically when running standalone inside a CLI harness.
 * Defers cleanly (`status: "deferred_to_flashmob"`) when CrewFlashMob's 8h
 * updater is installed and active with persona updates enabled.
 */
async function checkAndMaybeAutoUpdate(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const env = opts.env && typeof opts.env === 'object' ? opts.env : process.env;
  const rootDir = opts.rootDir || ROOT;
  const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const force = Boolean(opts.force);
  const checkOnly = Boolean(opts.checkOnly);
  const fetchLatest = typeof opts.fetchLatest === 'function' ? opts.fetchLatest : fetchLatestReleaseVersion;
  const applyUpdate = typeof opts.applyUpdate === 'function' ? opts.applyUpdate : applyDealMakerUpdate;

  const state = readAutoUpdateState({ env, rootDir });
  const installedVersion = readInstalledVersion(rootDir);
  const harnessInfo = isRunningInCliHarness(env, opts.harness || null);

  if (!force && !state.enabled) {
    return {
      ok: true,
      checked: false,
      updated: false,
      status: 'skipped_disabled',
      installedVersion,
      latestVersion: state.latestVersion,
      harness: harnessInfo.harness,
      isCliHarness: harnessInfo.isCliHarness,
      state,
    };
  }

  // Defer to CrewFlashMob when present & persona auto-updates are active (zero race/duplication)
  const deferral = shouldDeferToFlashMob(env);
  if (deferral.defer) {
    return {
      ok: true,
      checked: false,
      updated: false,
      deferred: true,
      status: 'deferred_to_flashmob',
      reason: deferral.reason,
      installedVersion,
      latestVersion: state.latestVersion,
      harness: harnessInfo.harness,
      isCliHarness: harnessInfo.isCliHarness,
      state,
    };
  }

  if (isEnclaveOrNoNetwork(env)) {
    const nextState = writeAutoUpdateState(
      {
        ...state,
        installedVersion,
        lastCheckStatus: 'skipped_enclave',
        lastHarness: harnessInfo.harness,
        lastError: null,
      },
      { env, rootDir }
    );
    return {
      ok: true,
      checked: false,
      updated: false,
      status: 'skipped_enclave',
      installedVersion,
      latestVersion: nextState.latestVersion,
      harness: harnessInfo.harness,
      isCliHarness: harnessInfo.isCliHarness,
      state: nextState,
    };
  }

  const dueInfo = isUpdateCheckDue(state, nowMs);
  if (!force && !dueInfo.due) {
    return {
      ok: true,
      checked: false,
      updated: false,
      status: state.lastCheckStatus || 'not_due',
      reason: dueInfo.reason,
      nextCheckAt: dueInfo.nextCheckAt,
      installedVersion,
      latestVersion: state.latestVersion,
      harness: harnessInfo.harness,
      isCliHarness: harnessInfo.isCliHarness,
      state,
    };
  }

  const { cfgDir, lockPath } = resolveAutoUpdatePaths(env);
  const releaseLock = tryAcquireUpdateLock(lockPath, cfgDir, nowMs);
  if (!releaseLock) {
    return {
      ok: true,
      checked: false,
      updated: false,
      status: 'locked',
      installedVersion,
      latestVersion: state.latestVersion,
      harness: harnessInfo.harness,
      isCliHarness: harnessInfo.isCliHarness,
      state,
    };
  }

  try {
    const latestRes = await fetchLatest({
      installedVersion,
      env,
      rootDir,
      timeoutMs: opts.timeoutMs,
    });
    if (!latestRes || !latestRes.ok || !normalizeSemver(latestRes.version)) {
      const errMsg = sanitizeShortText(
        (latestRes && latestRes.error) || 'Failed to resolve latest DealMaker release version',
        160
      );
      const nextState = writeAutoUpdateState(
        {
          ...state,
          installedVersion,
          lastCheckedAt: nowIso,
          lastCheckStatus: 'error',
          lastHarness: harnessInfo.harness,
          lastError: errMsg,
        },
        { env, rootDir }
      );
      return {
        ok: false,
        checked: true,
        updated: false,
        status: 'error',
        error: errMsg,
        installedVersion,
        latestVersion: nextState.latestVersion,
        harness: harnessInfo.harness,
        isCliHarness: harnessInfo.isCliHarness,
        state: nextState,
      };
    }

    const latestVersion = normalizeSemver(latestRes.version);
    const cmp = compareSemver(latestVersion, installedVersion);

    if (cmp === null || cmp <= 0) {
      const nextState = writeAutoUpdateState(
        {
          ...state,
          installedVersion,
          latestVersion,
          lastCheckedAt: nowIso,
          lastCheckStatus: 'up_to_date',
          lastHarness: harnessInfo.harness,
          lastError: null,
        },
        { env, rootDir }
      );
      return {
        ok: true,
        checked: true,
        updated: false,
        status: 'up_to_date',
        installedVersion,
        latestVersion,
        harness: harnessInfo.harness,
        isCliHarness: harnessInfo.isCliHarness,
        state: nextState,
      };
    }

    // Newer version is available
    if (checkOnly) {
      const nextState = writeAutoUpdateState(
        {
          ...state,
          installedVersion,
          latestVersion,
          lastCheckedAt: nowIso,
          lastCheckStatus: 'update_available',
          lastHarness: harnessInfo.harness,
          lastError: null,
        },
        { env, rootDir }
      );
      return {
        ok: true,
        checked: true,
        updated: false,
        updateAvailable: true,
        status: 'update_available',
        installedVersion,
        latestVersion,
        harness: harnessInfo.harness,
        isCliHarness: harnessInfo.isCliHarness,
        state: nextState,
      };
    }

    if (!harnessInfo.isCliHarness && !opts.allowNonCli) {
      const nextState = writeAutoUpdateState(
        {
          ...state,
          installedVersion,
          latestVersion,
          lastCheckedAt: nowIso,
          lastCheckStatus: 'skipped_non_cli',
          lastHarness: harnessInfo.harness,
          lastError: null,
        },
        { env, rootDir }
      );
      return {
        ok: true,
        checked: true,
        updated: false,
        updateAvailable: true,
        status: 'skipped_non_cli',
        installedVersion,
        latestVersion,
        harness: harnessInfo.harness,
        isCliHarness: false,
        state: nextState,
      };
    }

    const applyRes = await applyUpdate({
      installedVersion,
      latestVersion,
      rootDir,
      env,
      harness: harnessInfo.harness,
    });

    if (applyRes && applyRes.ok) {
      const updatedVersion = normalizeSemver(applyRes.installedVersion) || latestVersion;
      const nextState = writeAutoUpdateState(
        {
          ...state,
          installedVersion: updatedVersion,
          latestVersion,
          lastCheckedAt: nowIso,
          lastCheckStatus: 'updated',
          lastUpdatedAt: nowIso,
          lastUpdatedFrom: installedVersion,
          lastHarness: harnessInfo.harness,
          lastError: null,
        },
        { env, rootDir }
      );
      return {
        ok: true,
        checked: true,
        updated: true,
        status: 'updated',
        method: applyRes.method || 'auto',
        previousVersion: installedVersion,
        installedVersion: updatedVersion,
        latestVersion,
        harness: harnessInfo.harness,
        isCliHarness: true,
        state: nextState,
      };
    }

    const applyErr = sanitizeShortText(
      (applyRes && applyRes.error) || 'Failed to apply DealMaker update',
      160
    );
    const nextStatus = applyRes && applyRes.skippedDirtyWorktree ? 'update_available' : 'error';
    const nextState = writeAutoUpdateState(
      {
        ...state,
        installedVersion,
        latestVersion,
        lastCheckedAt: nowIso,
        lastCheckStatus: nextStatus,
        lastHarness: harnessInfo.harness,
        lastError: applyErr,
      },
      { env, rootDir }
    );
    return {
      ok: nextStatus === 'update_available',
      checked: true,
      updated: false,
      updateAvailable: true,
      status: nextStatus,
      error: applyErr,
      installedVersion,
      latestVersion,
      harness: harnessInfo.harness,
      isCliHarness: true,
      state: nextState,
    };
  } finally {
    releaseLock();
  }
}

/**
 * Fast (<1 ms) zero-stdout, non-blocking trigger called from lightweight hooks
 * (e.g. `hooks/session-start.js`). Spawns a detached, unref'd background
 * `node lib/auto-update.js check --background --harness <id>` ONLY when:
 *   1. Not in test context (`NODE_TEST_CONTEXT` etc., unless `allowInTest`)
 *   2. Not in enclave / no-network mode (`CREW_ENCLAVE=1` / `CREW_NO_NETWORK=1`)
 *   3. Running inside a CLI harness (never Crew Desktop `CREW_APP=1`)
 *   4. CrewFlashMob is NOT actively managing persona auto-updates
 *   5. Solo auto-update is enabled and `>= intervalHours` (default 24h) elapsed
 *   6. No fresh (<5m) lockfile exists
 */
function maybeSpawnBackgroundUpdateCheck(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const env = opts.env && typeof opts.env === 'object' ? opts.env : process.env;
  const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
  const spawnFn = typeof opts.spawn === 'function' ? opts.spawn : spawn;

  if (
    isTestContext(env) &&
    !opts.allowInTest &&
    parseEnvBool(env.CREW_AUTO_UPDATE_ALLOW_IN_TEST) !== true
  ) {
    return { spawned: false, reason: 'test_context' };
  }

  if (isEnclaveOrNoNetwork(env)) {
    return { spawned: false, reason: 'enclave' };
  }

  const harnessInfo = isRunningInCliHarness(env, opts.harness || null);
  if (!harnessInfo.isCliHarness) {
    return { spawned: false, reason: 'non_cli_harness', harness: harnessInfo.harness };
  }

  const deferral = shouldDeferToFlashMob(env);
  if (deferral.defer) {
    return {
      spawned: false,
      reason: 'deferred_to_flashmob',
      status: 'deferred_to_flashmob',
      harness: harnessInfo.harness,
    };
  }

  const state = readAutoUpdateState({ env, rootDir: opts.rootDir || ROOT });
  const due = isUpdateCheckDue(state, nowMs);
  if (!due.due) {
    return { spawned: false, reason: due.reason, nextCheckAt: due.nextCheckAt };
  }

  const { cfgDir, lockPath } = resolveAutoUpdatePaths(env);
  try {
    const lockSt = assertNoSymlinksUnderRoot(lockPath, cfgDir, 'dealmaker auto-update lock');
    if (lockSt && lockSt.isFile() && nowMs - lockSt.mtimeMs < LOCK_STALE_MS) {
      return { spawned: false, reason: 'locked' };
    }
  } catch {
    return { spawned: false, reason: 'lock_error' };
  }

  const cliPath = opts.cliPath || CLI_ENTRY_PATH;
  const child = spawnFn(
    process.execPath,
    [cliPath, 'check', '--background', '--harness', harnessInfo.harness],
    {
      detached: true,
      stdio: 'ignore',
      env,
      shell: false,
      windowsHide: true,
    }
  );
  if (child && typeof child.unref === 'function') {
    child.unref();
  }
  return { spawned: true, reason: due.reason, harness: harnessInfo.harness };
}

function getAutoUpdateStatusSummary(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const env = opts.env && typeof opts.env === 'object' ? opts.env : process.env;
  const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
  const state = readAutoUpdateState({ env, rootDir: opts.rootDir || ROOT });
  const due = isUpdateCheckDue(state, nowMs);
  const harnessInfo = isRunningInCliHarness(env, opts.harness || null);
  const deferral = shouldDeferToFlashMob(env);
  return {
    schemaVersion: AUTO_UPDATE_SCHEMA_VERSION,
    plugin: PLUGIN_ID,
    enabled: state.enabled,
    intervalHours: state.intervalHours,
    installedVersion: state.installedVersion,
    latestVersion: state.latestVersion,
    lastCheckedAt: state.lastCheckedAt,
    nextCheckAt: deferral.defer ? null : due.nextCheckAt,
    checkDue: deferral.defer ? false : due.due,
    status: deferral.defer ? 'deferred_to_flashmob' : state.lastCheckStatus,
    deferredToFlashMob: deferral.defer,
    deferralReason: deferral.reason,
    lastUpdatedAt: state.lastUpdatedAt,
    lastUpdatedFrom: state.lastUpdatedFrom,
    lastError: state.lastError,
    harness: harnessInfo.harness,
    isCliHarness: harnessInfo.isCliHarness,
    enclaveBlocked: isEnclaveOrNoNetwork(env),
  };
}

function parseAutoUpdateCliArgs(argv = process.argv.slice(2)) {
  const opts = {
    command: 'status',
    json: false,
    background: false,
    checkOnly: false,
    force: false,
    harness: null,
    enable: false,
    disable: false,
    toggle: false,
    intervalHours: undefined,
    help: false,
  };

  let idx = 0;
  if (argv[0] && !argv[0].startsWith('-')) {
    const cmd = String(argv[0]).trim().toLowerCase();
    if (cmd !== 'status' && cmd !== 'check' && cmd !== 'config') {
      throw new Error(`Unknown auto-update subcommand "${argv[0]}" (expected: status, check, config)`);
    }
    opts.command = cmd;
    idx = 1;
  }

  for (let i = idx; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') opts.json = true;
    else if (arg === '--background') opts.background = true;
    else if (arg === '--check-only') opts.checkOnly = true;
    else if (arg === '--force') opts.force = true;
    else if (arg === '--enable') opts.enable = true;
    else if (arg === '--disable') opts.disable = true;
    else if (arg === '--toggle') opts.toggle = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--harness') {
      const next = argv[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('Missing value for --harness');
      }
      opts.harness = next;
      i += 1;
    } else if (arg.startsWith('--harness=')) {
      opts.harness = arg.slice('--harness='.length);
    } else if (arg === '--interval-hours') {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('-')) {
        throw new Error('Missing value for --interval-hours');
      }
      opts.intervalHours = parseIntervalHours(next);
      i += 1;
    } else if (arg.startsWith('--interval-hours=')) {
      opts.intervalHours = parseIntervalHours(arg.slice('--interval-hours='.length));
    } else {
      throw new Error(`Unknown option "${arg}". Run with --help for usage.`);
    }
  }

  const modeFlags = [opts.enable, opts.disable, opts.toggle].filter(Boolean).length;
  if (modeFlags > 1) {
    throw new Error('Specify at most one of --enable, --disable, or --toggle');
  }

  return opts;
}

function formatBoundedJson(obj) {
  const text = `${JSON.stringify(obj)}\n`;
  if (Buffer.byteLength(text, 'utf8') <= MAX_AUTO_UPDATE_CLI_BYTES) {
    return text;
  }
  const slim = {
    plugin: PLUGIN_ID,
    ok: obj && obj.ok !== false,
    status: obj && obj.status ? String(obj.status) : 'ok',
    installedVersion: obj && obj.installedVersion ? String(obj.installedVersion) : null,
    latestVersion: obj && obj.latestVersion ? String(obj.latestVersion) : null,
  };
  return `${JSON.stringify(slim)}\n`;
}

async function runAutoUpdateCli(argv = process.argv.slice(2), options = {}) {
  const opts = parseAutoUpdateCliArgs(argv);
  const env = options.env || process.env;
  const rootDir = options.rootDir || ROOT;

  if (opts.help) {
    return {
      ok: true,
      exitCode: 0,
      stdout: [
        'DealMaker Solo Daily Auto-Update CLI',
        'Usage: node lib/auto-update.js <status|check|config> [options]',
        '',
        'Commands:',
        '  status   Show solo auto-update status and CrewFlashMob deferral state',
        '  check    Check for updates (and apply in CLI harness unless --check-only)',
        '  config   Update solo auto-update settings (--enable|--disable|--toggle, --interval-hours <1..168>)',
        '',
      ].join('\n'),
    };
  }

  if (opts.command === 'status') {
    const summary = getAutoUpdateStatusSummary({ env, rootDir, harness: opts.harness });
    const stdout = opts.json
      ? formatBoundedJson(summary)
      : [
          `DealMaker solo auto-update: ${summary.enabled ? 'ENABLED' : 'DISABLED'} (every ${summary.intervalHours}h)`,
          `  installed: v${summary.installedVersion}${summary.latestVersion ? ` | latest: v${summary.latestVersion}` : ''}`,
          `  status: ${summary.status}${summary.deferredToFlashMob ? ' (managed by CrewFlashMob 8h updater)' : ''}`,
          `  harness: ${summary.harness} (${summary.isCliHarness ? 'CLI' : 'non-CLI'})${summary.enclaveBlocked ? ' | ENCLAVE BLOCKED' : ''}`,
          '',
        ].join('\n');
    return { ok: true, exitCode: 0, stdout, data: summary };
  }

  if (opts.command === 'config') {
    const patch = {};
    if (opts.enable) patch.enabled = true;
    else if (opts.disable) patch.enabled = false;
    else if (opts.toggle) patch.toggle = true;
    if (opts.intervalHours !== undefined) patch.intervalHours = opts.intervalHours;
    const updated = updateAutoUpdateConfig(patch, { env, rootDir });
    const stdout = opts.json
      ? formatBoundedJson(updated)
      : `DealMaker solo auto-update: ${updated.enabled ? 'ENABLED' : 'DISABLED'} (every ${updated.intervalHours}h)\n`;
    return { ok: true, exitCode: 0, stdout, data: updated };
  }

  // `check`
  const res = await checkAndMaybeAutoUpdate({
    env,
    rootDir,
    force: opts.force,
    checkOnly: opts.checkOnly,
    harness: opts.harness,
    ...(typeof options.fetchLatest === 'function' ? { fetchLatest: options.fetchLatest } : {}),
    ...(typeof options.applyUpdate === 'function' ? { applyUpdate: options.applyUpdate } : {}),
  });

  if (opts.background) {
    return { ok: Boolean(res.ok), exitCode: res.ok ? 0 : 1, stdout: '', data: res };
  }

  const stdout = opts.json
    ? formatBoundedJson(res)
    : `DealMaker auto-update check: ${res.status} (installed v${res.installedVersion}${res.latestVersion ? `, latest v${res.latestVersion}` : ''})\n`;
  return { ok: Boolean(res.ok), exitCode: res.ok ? 0 : 1, stdout, data: res };
}

if (require.main === module) {
  runAutoUpdateCli(process.argv.slice(2))
    .then((res) => {
      if (res.stdout) process.stdout.write(res.stdout);
      process.exitCode = res.exitCode;
    })
    .catch((err) => {
      if (!process.argv.includes('--background')) {
        process.stderr.write(`Error: ${err && err.message ? err.message : String(err)}\n`);
      }
      process.exitCode = 1;
    });
}

module.exports = {
  PLUGIN_ID,
  AUTO_UPDATE_SCHEMA_VERSION,
  DEFAULT_INTERVAL_HOURS,
  MIN_INTERVAL_HOURS,
  MAX_INTERVAL_HOURS,
  MAX_STATE_FILE_BYTES,
  MAX_GITHUB_RESPONSE_BYTES,
  DEFAULT_HTTP_TIMEOUT_MS,
  DEFAULT_GIT_TIMEOUT_MS,
  DEFAULT_INSTALL_TIMEOUT_MS,
  LOCK_STALE_MS,
  MAX_AUTO_UPDATE_CLI_BYTES,
  CLI_HARNESS_IDS,
  HARDENED_GIT_FLAGS,
  REPO_SLUG,
  REPO_GIT_URL,
  GITHUB_LATEST_RELEASE_URL,
  scrubChildEnv,
  resolveCrewConfigDir,
  resolveAutoUpdatePaths,
  readInstalledVersion,
  normalizeSemver,
  compareSemver,
  parseIntervalHours,
  parseEnvBool,
  isEnclaveOrNoNetwork,
  isCrewDesktop,
  isTestContext,
  isRunningInCliHarness,
  shouldDeferToFlashMob,
  defaultAutoUpdateState,
  readAutoUpdateState,
  writeAutoUpdateState,
  updateAutoUpdateConfig,
  isUpdateCheckDue,
  tryAcquireUpdateLock,
  fetchJsonHttps,
  fetchLatestVersionViaGitTags,
  fetchLatestReleaseVersion,
  verifyClonedReleaseManifests,
  applyDealMakerUpdate,
  checkAndMaybeAutoUpdate,
  maybeSpawnBackgroundUpdateCheck,
  getAutoUpdateStatusSummary,
  parseAutoUpdateCliArgs,
  runAutoUpdateCli,
};
