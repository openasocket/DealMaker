'use strict';
// Unified tri-state tooling contract (auto | enabled | disabled) for SlopTimize (`st`)
// and RustyGraphify graph navigation in standalone DealMaker sessions.
// Zero external dependencies; pure <1ms PATH & filesystem probes (no child spawns).

const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  DEFAULT_MAX_CONFIG_BYTES,
  isPlainObject,
  assertNotSymlinkIfExists,
  readBoundedRegularFileNoFollow,
  readJsonObjectNoFollow,
  writeJsonAtomic,
} = require('../lib/fs-safe');

const VALID_TOOLING_MODES = new Set(['auto', 'enabled', 'disabled']);
const CONTROL_CHAR_RE = /[\r\n\0]/;
const MAX_PROMPT_BYTES = 64 * 1024;
const MAX_JSON_BYTES = DEFAULT_MAX_CONFIG_BYTES;
const WINDOWS_SAFE_PATHEXT_LIST = ['.EXE', '.COM', '.CMD', '.BAT'];
const WINDOWS_SAFE_PATHEXT_SET = new Set(WINDOWS_SAFE_PATHEXT_LIST);

function normalizeToolingMode(raw, flagName = 'tooling mode', opts = {}) {
  const allowEmpty = opts.allowEmpty !== false;
  if (raw === undefined || raw === null || raw === '') {
    if (!allowEmpty) {
      throw new Error(`Invalid ${flagName}: expected auto, enabled, or disabled`);
    }
    return 'auto';
  }
  const normalized = String(raw).trim().toLowerCase();
  if (!normalized) {
    if (!allowEmpty) {
      throw new Error(`Invalid ${flagName}: expected auto, enabled, or disabled`);
    }
    return 'auto';
  }
  if (normalized === 'true' || normalized === 'on' || normalized === '1' || normalized === 'yes') {
    return 'enabled';
  }
  if (normalized === 'false' || normalized === 'off' || normalized === '0' || normalized === 'no') {
    return 'disabled';
  }
  if (!VALID_TOOLING_MODES.has(normalized)) {
    throw new Error(`Invalid ${flagName}: expected auto, enabled, or disabled`);
  }
  return normalized;
}

function tryNormalizeToolingMode(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return null;
  try {
    return normalizeToolingMode(raw, 'tooling mode', { allowEmpty: false });
  } catch {
    return null;
  }
}

function isExecutableFile(filePath, platform = process.platform) {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    if (platform === 'win32') return true;
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findBinaryOnPath(name, env = process.env, platform = process.platform) {
  const bin = String(name || '').trim();
  if (!bin || CONTROL_CHAR_RE.test(bin) || bin.includes('/') || bin.includes('\\') || bin.includes('..')) {
    return null;
  }

  const effectiveEnv = env && typeof env === 'object' ? env : process.env;
  let pathValue = '';
  if (platform === 'win32') {
    const pathKey = Object.keys(effectiveEnv).find((k) => k.toUpperCase() === 'PATH');
    pathValue = pathKey ? effectiveEnv[pathKey] : '';
  } else {
    pathValue = effectiveEnv.PATH || effectiveEnv.Path || '';
  }
  if (!pathValue) return null;

  const delimiter = platform === 'win32' ? ';' : ':';
  const dirs = String(pathValue)
    .split(delimiter)
    .map((d) => d.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean);

  let exts = [''];
  if (platform === 'win32') {
    const extMatch = bin.match(/(\.[A-Za-z0-9]+)$/);
    if (extMatch) {
      if (!WINDOWS_SAFE_PATHEXT_SET.has(extMatch[1].toUpperCase())) {
        return null;
      }
      exts = [''];
    } else {
      const pathextKey = Object.keys(effectiveEnv).find((k) => k.toUpperCase() === 'PATHEXT');
      const rawExt = String((pathextKey ? effectiveEnv[pathextKey] : '') || WINDOWS_SAFE_PATHEXT_LIST.join(';'))
        .split(';')
        .map((e) => e.trim())
        .filter(Boolean)
        .map((e) => (e.startsWith('.') ? e.toUpperCase() : `.${e.toUpperCase()}`))
        .filter((e) => WINDOWS_SAFE_PATHEXT_SET.has(e));

      const uniqueAllowed = Array.from(new Set(rawExt));
      const baseExts = uniqueAllowed.length > 0 ? uniqueAllowed : WINDOWS_SAFE_PATHEXT_LIST;
      const rank = (u) => {
        if (u === '.EXE') return 0;
        if (u === '.COM') return 1;
        if (u === '.CMD') return 2;
        if (u === '.BAT') return 3;
        return 4;
      };
      const sorted = baseExts.slice().sort((a, b) => rank(a) - rank(b));
      exts = [];
      for (const ext of sorted) {
        exts.push(ext);
        const lower = ext.toLowerCase();
        if (lower !== ext) {
          exts.push(lower);
        }
      }
    }
  }

  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, `${bin}${ext}`);
      if (isExecutableFile(candidate, platform)) {
        return candidate;
      }
    }
  }
  return null;
}

function isRegularNonSymlinkFile(filePath) {
  try {
    const st = fs.lstatSync(filePath);
    return !st.isSymbolicLink() && st.isFile();
  } catch {
    return false;
  }
}

function resolveVerifiedPromptPath(rawPath) {
  if (typeof rawPath !== 'string') return null;
  const trimmed = rawPath.trim();
  if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) return null;
  const resolved = path.resolve(trimmed);
  if (!isRegularNonSymlinkFile(resolved)) return null;
  try {
    const st = fs.lstatSync(resolved);
    if (st.size > MAX_PROMPT_BYTES) return null;
  } catch {
    return null;
  }
  return resolved;
}

function resolveHomeDir(homeDir, env = process.env) {
  const effectiveEnv = env && typeof env === 'object' ? env : process.env;
  return path.resolve(homeDir || effectiveEnv.HOME || effectiveEnv.USERPROFILE || os.homedir());
}

function resolveCrewConfigDir(homeDir, env = process.env) {
  const effectiveEnv = env && typeof env === 'object' ? env : process.env;
  if (typeof effectiveEnv.CREW_CONFIG_DIR === 'string' && effectiveEnv.CREW_CONFIG_DIR.trim()) {
    return path.resolve(effectiveEnv.CREW_CONFIG_DIR.trim());
  }
  const home = resolveHomeDir(homeDir, effectiveEnv);
  const configBase =
    typeof effectiveEnv.XDG_CONFIG_HOME === 'string' && effectiveEnv.XDG_CONFIG_HOME.trim()
      ? path.resolve(effectiveEnv.XDG_CONFIG_HOME.trim())
      : path.join(home, '.config');
  return path.join(configBase, 'crew');
}

function agentConfigPath(homeDir, env = process.env) {
  return path.join(resolveCrewConfigDir(homeDir, env), 'agents', 'dealmaker', 'config.json');
}

function crewRegistryPath(homeDir, env = process.env) {
  return path.join(resolveCrewConfigDir(homeDir, env), 'registry.json');
}

function readJsonObjectSafe(filePath) {
  try {
    return readJsonObjectNoFollow(filePath, {
      maxBytes: MAX_JSON_BYTES,
      label: 'tooling JSON config',
      allowMissing: true,
      fallback: {},
    });
  } catch {
    return {};
  }
}

function resolveToolingPolicy(options = {}) {
  const env = options.env && typeof options.env === 'object' ? options.env : process.env;
  const home = resolveHomeDir(options.homeDir, env);
  const cfgPath = agentConfigPath(home, env);
  const regPath = crewRegistryPath(home, env);

  const agentCfg = readJsonObjectSafe(cfgPath);
  const agentTooling =
    agentCfg.tooling && typeof agentCfg.tooling === 'object' && !Array.isArray(agentCfg.tooling)
      ? agentCfg.tooling
      : {};
  const crewReg = readJsonObjectSafe(regPath);
  const execModel =
    crewReg.executiveModel && typeof crewReg.executiveModel === 'object'
      ? crewReg.executiveModel
      : {};
  const regTooling =
    execModel.toolingIntegration && typeof execModel.toolingIntegration === 'object'
      ? execModel.toolingIntegration
      : {};

  let sloptimize;
  let sloptimizeSource;
  if (options.sloptimizeMode !== undefined) {
    sloptimize = normalizeToolingMode(options.sloptimizeMode, '--sloptimize', { allowEmpty: false });
    sloptimizeSource = 'cli';
  } else if (env.CREW_SLOPTIMIZE_MODE !== undefined && String(env.CREW_SLOPTIMIZE_MODE).trim() !== '') {
    sloptimize = normalizeToolingMode(env.CREW_SLOPTIMIZE_MODE, 'CREW_SLOPTIMIZE_MODE', { allowEmpty: false });
    sloptimizeSource = 'env';
  } else if (String(env.ST_DISABLED || '').trim() === '1') {
    sloptimize = 'disabled';
    sloptimizeSource = 'st_disabled_env';
  } else if (tryNormalizeToolingMode(agentTooling.sloptimize)) {
    sloptimize = tryNormalizeToolingMode(agentTooling.sloptimize);
    sloptimizeSource = 'agent_config';
  } else if (tryNormalizeToolingMode(regTooling.sloptimize)) {
    sloptimize = tryNormalizeToolingMode(regTooling.sloptimize);
    sloptimizeSource = 'crew_registry';
  } else {
    sloptimize = 'auto';
    sloptimizeSource = 'default';
  }

  let graphNavigation;
  let graphSource;
  if (options.graphNavigationMode !== undefined) {
    graphNavigation = normalizeToolingMode(options.graphNavigationMode, '--graph-nav', { allowEmpty: false });
    graphSource = 'cli';
  } else if (
    env.CREW_GRAPH_NAVIGATION_MODE !== undefined &&
    String(env.CREW_GRAPH_NAVIGATION_MODE).trim() !== ''
  ) {
    graphNavigation = normalizeToolingMode(
      env.CREW_GRAPH_NAVIGATION_MODE,
      'CREW_GRAPH_NAVIGATION_MODE',
      { allowEmpty: false }
    );
    graphSource = 'env';
  } else if (tryNormalizeToolingMode(agentTooling.graphNavigation)) {
    graphNavigation = tryNormalizeToolingMode(agentTooling.graphNavigation);
    graphSource = 'agent_config';
  } else if (tryNormalizeToolingMode(regTooling.graphNavigation)) {
    graphNavigation = tryNormalizeToolingMode(regTooling.graphNavigation);
    graphSource = 'crew_registry';
  } else {
    graphNavigation = 'auto';
    graphSource = 'default';
  }

  const sloptimizePromptPath =
    resolveVerifiedPromptPath(options.sloptimizePromptPath) ||
    resolveVerifiedPromptPath(env.CREW_SLOPTIMIZE_PROMPT) ||
    resolveVerifiedPromptPath(agentTooling.sloptimizePromptPath) ||
    resolveVerifiedPromptPath(execModel.sloptimizePromptPath) ||
    resolveVerifiedPromptPath(regTooling.sloptimizePromptPath) ||
    null;

  const graphNavigationPromptPath =
    resolveVerifiedPromptPath(options.graphNavigationPromptPath) ||
    resolveVerifiedPromptPath(env.CREW_GRAPH_NAVIGATION_PROMPT) ||
    resolveVerifiedPromptPath(agentTooling.graphNavigationPromptPath) ||
    resolveVerifiedPromptPath(execModel.graphNavigationPromptPath) ||
    resolveVerifiedPromptPath(regTooling.graphNavigationPromptPath) ||
    null;

  return {
    sloptimize,
    graphNavigation,
    sloptimizePromptPath,
    graphNavigationPromptPath,
    configPath: cfgPath,
    registryPath: regPath,
    sources: {
      sloptimize: sloptimizeSource,
      graphNavigation: graphSource,
    },
  };
}

function persistToolingConfig({ homeDir, env = process.env, tooling, dryRun = false }) {
  const effectiveEnv = env && typeof env === 'object' ? env : process.env;
  const home = resolveHomeDir(homeDir, effectiveEnv);
  const crewDir = resolveCrewConfigDir(home, effectiveEnv);
  const agentsDir = path.join(crewDir, 'agents');
  const dealmakerDir = path.join(agentsDir, 'dealmaker');
  const configPath = path.join(dealmakerDir, 'config.json');

  const resolved = tooling || resolveToolingPolicy({ homeDir: home, env: effectiveEnv });
  assertNotSymlinkIfExists(crewDir, 'crew config dir');
  assertNotSymlinkIfExists(agentsDir, 'agents config dir');
  assertNotSymlinkIfExists(dealmakerDir, 'dealmaker config dir');
  const existing = readJsonObjectNoFollow(configPath, {
    maxBytes: MAX_JSON_BYTES,
    label: 'tooling config',
    allowMissing: true,
    fallback: {},
  });
  if (existing.tooling !== undefined && !isPlainObject(existing.tooling)) {
    const kind = existing.tooling === null
      ? 'null'
      : Array.isArray(existing.tooling)
        ? 'array'
        : typeof existing.tooling;
    throw new Error(
      `Expected JSON object for tooling in tooling config (${configPath}), got ${kind}`
    );
  }
  const persistedTooling = {
    sloptimize: normalizeToolingMode(resolved.sloptimize, 'sloptimize', { allowEmpty: false }),
    graphNavigation: normalizeToolingMode(resolved.graphNavigation, 'graphNavigation', { allowEmpty: false }),
    sloptimizePromptPath: resolveVerifiedPromptPath(resolved.sloptimizePromptPath) || null,
    graphNavigationPromptPath: resolveVerifiedPromptPath(resolved.graphNavigationPromptPath) || null,
    updatedAt: new Date().toISOString(),
  };

  if (!dryRun) {
    assertNotSymlinkIfExists(crewDir, 'crew config dir');
    assertNotSymlinkIfExists(agentsDir, 'agents config dir');
    assertNotSymlinkIfExists(dealmakerDir, 'dealmaker config dir');
    assertNotSymlinkIfExists(configPath, 'dealmaker config.json');

    const nextConfig = {
      ...existing,
      tooling: {
        ...(existing.tooling || {}),
        ...persistedTooling,
      },
    };
    writeJsonAtomic(configPath, nextConfig, {
      mode: 0o600,
      ensureDir: true,
      label: 'dealmaker config.json',
    });
  }

  return {
    status: dryRun ? 'would-persist' : 'persisted',
    configPath,
    sloptimize: persistedTooling.sloptimize,
    graphNavigation: persistedTooling.graphNavigation,
    sloptimizePromptPath: persistedTooling.sloptimizePromptPath,
    graphNavigationPromptPath: persistedTooling.graphNavigationPromptPath,
    sources: resolved.sources || null,
  };
}

function evaluateToolingRuntime(options = {}) {
  const env = options.env && typeof options.env === 'object' ? options.env : process.env;
  const cwd = path.resolve(options.cwd || process.cwd());
  const home = resolveHomeDir(options.homeDir, env);
  const platform = options.platform || process.platform;
  const policy =
    options.policy ||
    resolveToolingPolicy({
      sloptimizeMode: options.sloptimizeMode,
      graphNavigationMode: options.graphNavigationMode,
      sloptimizePromptPath: options.sloptimizePromptPath,
      graphNavigationPromptPath: options.graphNavigationPromptPath,
      env,
      homeDir: home,
    });

  const stDisabledEnv = String(env.ST_DISABLED || '').trim() === '1';
  const binaryFinder =
    typeof options.findBinary === 'function'
      ? options.findBinary
      : (name) => findBinaryOnPath(name, env, platform);

  const stBinary = binaryFinder('st') || null;
  const rustygraphifyBinary = binaryFinder('rustygraphify') || null;
  const localGraphPath = path.join(cwd, 'rustygraphify-out', 'graph.json');
  const hasLocalGraph = isRegularNonSymlinkFile(localGraphPath);
  const hasSlopServer =
    Boolean(env.SLOP_SERVER_URL && String(env.SLOP_SERVER_URL).trim()) ||
    fs.existsSync(path.join(cwd, '.sloptimize'));

  const sloptimizeDisabled = stDisabledEnv || policy.sloptimize === 'disabled';
  const sloptimizeActive = !sloptimizeDisabled && Boolean(stBinary);
  const sloptimizeReason = stDisabledEnv
    ? 'st_disabled_env'
    : policy.sloptimize === 'disabled'
      ? 'policy_disabled'
      : stBinary
        ? 'verified'
        : 'st_binary_missing';

  const graphDisabled = policy.graphNavigation === 'disabled';
  const hasGraphBinary = Boolean(stBinary || rustygraphifyBinary);
  const hasActiveGraph = hasLocalGraph || (Boolean(stBinary) && hasSlopServer);
  const graphActive = !graphDisabled && hasGraphBinary && hasActiveGraph;
  const graphReason = graphDisabled
    ? 'policy_disabled'
    : !hasGraphBinary
      ? 'binaries_missing'
      : hasActiveGraph
        ? 'verified'
        : 'repo_graph_unconfigured';

  return {
    policy,
    stDisabledEnv,
    binaries: {
      st: stBinary,
      rustygraphify: rustygraphifyBinary,
    },
    repo: {
      hasLocalGraph,
      hasSlopServer,
    },
    sloptimize: {
      mode: policy.sloptimize,
      active: sloptimizeActive,
      stPrefix: sloptimizeActive,
      promptPath: sloptimizeActive ? policy.sloptimizePromptPath : null,
      reason: sloptimizeReason,
    },
    graphNavigation: {
      mode: policy.graphNavigation,
      active: graphActive,
      promptPath: graphActive ? policy.graphNavigationPromptPath : null,
      reason: graphReason,
    },
  };
}

function loadToolingPrompt(kind, runtimeOrOptions = {}) {
  const runtime =
    runtimeOrOptions && runtimeOrOptions.sloptimize && runtimeOrOptions.graphNavigation
      ? runtimeOrOptions
      : evaluateToolingRuntime(runtimeOrOptions);

  const normalizedKind =
    kind === 'sloptimize'
      ? 'sloptimize'
      : kind === 'graph-navigation' || kind === 'graphNavigation'
        ? 'graph-navigation'
        : null;
  if (!normalizedKind) return null;

  const target = normalizedKind === 'sloptimize' ? runtime.sloptimize : runtime.graphNavigation;
  if (!target || !target.active || !target.promptPath) {
    return null;
  }

  const verified = resolveVerifiedPromptPath(target.promptPath);
  if (!verified) return null;

  try {
    const content = readBoundedRegularFileNoFollow(verified, MAX_PROMPT_BYTES, `${normalizedKind} prompt`);
    return {
      kind: normalizedKind,
      path: verified,
      content,
    };
  } catch {
    return null;
  }
}

function formatShellCommand(command, runtime) {
  const raw = String(command || '').trim();
  if (!raw) return '';
  if (!runtime || !runtime.sloptimize || !runtime.sloptimize.active || !runtime.sloptimize.stPrefix) {
    return raw;
  }
  if (/^st(?:\s|$)/.test(raw)) {
    return raw;
  }
  return `st ${raw}`;
}

function formatToolingDirective(runtime) {
  if (!runtime || typeof runtime !== 'object') return '';
  const parts = [];
  if (runtime.sloptimize) {
    if (runtime.sloptimize.active) {
      parts.push('st=active (prefix shell cmds with st; lazy-load sloptimize.md when needed)');
    } else if (runtime.sloptimize.mode === 'disabled' || runtime.stDisabledEnv) {
      parts.push('st=disabled (ordinary shell cmds; zero st prefix)');
    }
  }
  if (runtime.graphNavigation) {
    if (runtime.graphNavigation.active) {
      parts.push('graph-nav=active (lazy-load graph-navigation.md for cross-file code checks)');
    } else if (runtime.graphNavigation.mode === 'disabled') {
      parts.push('graph-nav=disabled (ordinary search/reads)');
    }
  }
  if (parts.length === 0) return '';
  return `Tooling: ${parts.join(' | ')}`;
}

module.exports = {
  VALID_TOOLING_MODES,
  normalizeToolingMode,
  findBinaryOnPath,
  resolveVerifiedPromptPath,
  resolveCrewConfigDir,
  agentConfigPath,
  crewRegistryPath,
  resolveToolingPolicy,
  persistToolingConfig,
  evaluateToolingRuntime,
  loadToolingPrompt,
  formatShellCommand,
  formatToolingDirective,
};
