'use strict';
// Unified tri-state tooling contract (auto | enabled | disabled) for SlopTimize (`st`)
// and CrewGraph (`crew-graph`) graph navigation in standalone DealMaker sessions,
// including Option A solo-persona to CrewFlashMob graph ownership handoff.
// Zero external dependencies; pure <1ms PATH & filesystem probes (no child spawns).

const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  DEFAULT_MAX_CONFIG_BYTES,
  isPlainObject,
  assertNotSymlinkIfExists,
  assertNoSymlinksUnderRoot,
  readBoundedRegularFileNoFollow,
  readJsonObjectNoFollow,
  writeJsonAtomic,
} = require('../lib/fs-safe');

const VALID_TOOLING_MODES = new Set(['auto', 'enabled', 'disabled']);
const CONTROL_CHAR_RE = /[\r\n\0]/;
const OWNER_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const MAX_PROMPT_BYTES = 64 * 1024;
const MAX_OWNER_BYTES = 16 * 1024;
const MAX_JSON_BYTES = DEFAULT_MAX_CONFIG_BYTES;
const MAX_GRAPH_BYTES = 8 * 1024 * 1024;
const WINDOWS_SAFE_PATHEXT_LIST = ['.EXE', '.COM', '.CMD', '.BAT'];
const WINDOWS_SAFE_PATHEXT_SET = new Set(WINDOWS_SAFE_PATHEXT_LIST);

const CREW_GRAPH_BINARY = 'crew-graph';
const MIN_CREW_GRAPH_VERSION = '0.4.0';
const CREW_GRAPH_REPO_URL = 'https://github.com/openasocket/crew-graph';
const CREW_GRAPH_RELEASE_BASE_URL = `${CREW_GRAPH_REPO_URL}/releases/latest/download`;
const FLASHMOB_OWNER = 'crew-flashmob';
const DEALMAKER_OWNER = 'dealmaker';

// Code-graph discovery precedence (read-only fallback order):
//   1. .crew/graph.json                 (canonical crew-graph store, schema crew.code-graph.v1)
//   2. .propellerhead-graph/graph.json  (read-only legacy fallback)
//   3. rustygraphify-out/graph.json     (read-only legacy fallback ONLY)
const GRAPH_CANDIDATES = Object.freeze([
  Object.freeze({
    rel: '.crew/graph.json',
    dir: '.crew',
    file: 'graph.json',
    source: 'crew-graph',
  }),
  Object.freeze({
    rel: '.propellerhead-graph/graph.json',
    dir: '.propellerhead-graph',
    file: 'graph.json',
    source: 'propeller-graph',
  }),
  Object.freeze({
    rel: 'rustygraphify-out/graph.json',
    dir: 'rustygraphify-out',
    file: 'graph.json',
    source: 'rustygraphify',
  }),
]);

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

function isValidOwnerId(raw) {
  return typeof raw === 'string' && OWNER_ID_RE.test(raw.trim());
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

function isRegularNonSymlinkExecutable(filePath, boundaryDir, platform = process.platform) {
  if (typeof filePath !== 'string' || !filePath.trim() || CONTROL_CHAR_RE.test(filePath)) {
    return false;
  }
  try {
    const resolved = path.resolve(filePath);
    if (boundaryDir) {
      assertNoSymlinksUnderRoot(resolved, boundaryDir, 'crew-graph binary');
    }
    const st = fs.lstatSync(resolved);
    if (st.isSymbolicLink() || !st.isFile()) return false;
    if (platform !== 'win32') {
      fs.accessSync(resolved, fs.constants.X_OK);
    }
    return true;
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

function graphOwnerPath(homeDir, env = process.env) {
  return path.join(resolveCrewConfigDir(homeDir, env), 'graph-owner.json');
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

/**
 * Reads `$CREW_CONFIG_DIR/graph-owner.json` fail-closed.
 * Throws if `$CREW_CONFIG_DIR` or `graph-owner.json` is a symlink.
 */
function readGlobalGraphOwner(options = {}) {
  const env = options.env && typeof options.env === 'object' ? options.env : process.env;
  const home = resolveHomeDir(options.homeDir, env);
  const crewDir = resolveCrewConfigDir(home, env);
  const ownerFilePath = path.join(crewDir, 'graph-owner.json');

  assertNotSymlinkIfExists(crewDir, 'crew config dir');
  const st = assertNotSymlinkIfExists(ownerFilePath, 'graph-owner.json');
  if (!st || !st.isFile()) {
    return {
      exists: false,
      owner: null,
      ownedByFlashmob: false,
      version: null,
      binary: CREW_GRAPH_BINARY,
      storePath: '.crew/graph.json',
      repoUrl: CREW_GRAPH_REPO_URL,
      ownerFile: '$CREW_CONFIG_DIR/graph-owner.json',
    };
  }

  let parsed = null;
  try {
    parsed = readJsonObjectNoFollow(ownerFilePath, {
      maxBytes: MAX_OWNER_BYTES,
      label: 'graph-owner.json',
      allowMissing: false,
    });
  } catch (err) {
    if (err && /symlink/i.test(String(err.message || ''))) {
      throw err;
    }
    return {
      exists: true,
      invalid: true,
      owner: null,
      ownedByFlashmob: false,
      version: null,
      binary: CREW_GRAPH_BINARY,
      storePath: '.crew/graph.json',
      repoUrl: CREW_GRAPH_REPO_URL,
      ownerFile: '$CREW_CONFIG_DIR/graph-owner.json',
    };
  }

  const owner = isValidOwnerId(parsed.owner) ? parsed.owner.trim() : null;
  return {
    exists: true,
    owner,
    ownedByFlashmob: owner === FLASHMOB_OWNER,
    version: typeof parsed.version === 'string' ? parsed.version : null,
    binary: typeof parsed.binary === 'string' ? parsed.binary : CREW_GRAPH_BINARY,
    storePath: typeof parsed.storePath === 'string' ? parsed.storePath : '.crew/graph.json',
    repoUrl: typeof parsed.repoUrl === 'string' ? parsed.repoUrl : CREW_GRAPH_REPO_URL,
    ownerFile: '$CREW_CONFIG_DIR/graph-owner.json',
  };
}

function findCrewGraphBinary(
  binaryFinder,
  home,
  env = process.env,
  platform = process.platform,
  useDefaultFallback = true
) {
  const fromPath = binaryFinder(CREW_GRAPH_BINARY) || null;
  if (fromPath) return fromPath;
  if (!useDefaultFallback) return null;

  const effectiveEnv = env && typeof env === 'object' ? env : process.env;
  const binNames = platform === 'win32'
    ? ['crew-graph.exe', 'crew-graph']
    : ['crew-graph'];

  const fallbackDirs = [];
  try {
    const crewDir = resolveCrewConfigDir(home, effectiveEnv);
    fallbackDirs.push({ dir: path.join(crewDir, 'bin'), boundary: crewDir });
  } catch {
    // ignore
  }
  if (home && !CONTROL_CHAR_RE.test(home)) {
    const resolvedHome = path.resolve(home);
    fallbackDirs.push({ dir: path.join(resolvedHome, '.local', 'bin'), boundary: resolvedHome });
    fallbackDirs.push({ dir: path.join(resolvedHome, '.cargo', 'bin'), boundary: resolvedHome });
  }

  for (const { dir, boundary } of fallbackDirs) {
    for (const binName of binNames) {
      const candidate = path.join(dir, binName);
      if (isRegularNonSymlinkExecutable(candidate, boundary, platform)) {
        return candidate;
      }
    }
  }
  return null;
}

function detectLocalGraph(cwd = process.cwd()) {
  const resolvedCwd = path.resolve(cwd || process.cwd());
  for (const candidate of GRAPH_CANDIDATES) {
    const fullPath = path.join(resolvedCwd, candidate.dir, candidate.file);
    try {
      const st = assertNoSymlinksUnderRoot(fullPath, resolvedCwd, `code graph (${candidate.rel})`);
      if (st && st.isFile()) {
        return {
          path: fullPath,
          rel: candidate.rel,
          source: candidate.source,
        };
      }
    } catch {
      // Symlinked directory/file or invalid candidate: fail closed and skip.
      continue;
    }
  }
  return null;
}

function readRepoGraphOwnerField(cwd) {
  if (!cwd) return null;
  const resolvedCwd = path.resolve(cwd);
  const crewGraphFile = path.join(resolvedCwd, '.crew', 'graph.json');
  try {
    const st = assertNoSymlinksUnderRoot(crewGraphFile, resolvedCwd, 'code graph (.crew/graph.json)');
    if (!st || !st.isFile() || st.size === 0 || st.size > MAX_GRAPH_BYTES) {
      return null;
    }
    const parsed = readJsonObjectNoFollow(crewGraphFile, {
      maxBytes: MAX_GRAPH_BYTES,
      label: 'code graph (.crew/graph.json)',
      allowMissing: false,
    });
    return isValidOwnerId(parsed.owner) ? parsed.owner.trim() : null;
  } catch {
    return null;
  }
}

/**
 * Resolves Option A graph ownership across `$CREW_CONFIG_DIR/graph-owner.json`
 * and an existing `.crew/graph.json` `"owner"` field.
 * When `owner === "crew-flashmob"`, DealMaker yields all graph writes/installs
 * to CrewFlashMob and operates strictly read-only on `.crew/graph.json`.
 */
function readGraphOwnership(options = {}) {
  const env = options.env && typeof options.env === 'object' ? options.env : process.env;
  const home = resolveHomeDir(options.homeDir, env);
  const strict = Boolean(options.strict);

  let globalOwner;
  let symlinkRejected = false;
  try {
    globalOwner = readGlobalGraphOwner({ env, homeDir: home });
  } catch (err) {
    if (strict) throw err;
    symlinkRejected = true;
    globalOwner = {
      exists: false,
      owner: null,
      ownedByFlashmob: false,
      ownerFile: '$CREW_CONFIG_DIR/graph-owner.json',
    };
  }

  const repoOwner = options.cwd ? readRepoGraphOwnerField(options.cwd) : null;

  let owner = null;
  let ownerSource = 'solo_default';
  if (globalOwner.ownedByFlashmob) {
    owner = FLASHMOB_OWNER;
    ownerSource = 'global_config';
  } else if (repoOwner === FLASHMOB_OWNER) {
    owner = FLASHMOB_OWNER;
    ownerSource = 'repo_graph';
  } else if (globalOwner.owner) {
    owner = globalOwner.owner;
    ownerSource = 'global_config';
  } else if (repoOwner) {
    owner = repoOwner;
    ownerSource = 'repo_graph';
  } else {
    owner = DEALMAKER_OWNER;
    ownerSource = 'solo_default';
  }

  const ownedByFlashmob = owner === FLASHMOB_OWNER;
  return {
    owner,
    ownedByFlashmob,
    canWriteGraph: !ownedByFlashmob && !symlinkRejected,
    ownerSource,
    globalOwner: globalOwner.owner || null,
    repoOwner,
    symlinkRejected,
    ownerFile: '$CREW_CONFIG_DIR/graph-owner.json',
    recommendedRefreshCommand: ownedByFlashmob
      ? 'crew-flashmob graph refresh'
      : 'crew-graph build --json --owner dealmaker --respect-owner',
    recommendedBuildCommand: ownedByFlashmob
      ? 'crew-flashmob graph build'
      : 'crew-graph build --json --owner dealmaker --respect-owner',
  };
}

/**
 * Builds the Option A invocation plan for `crew-graph` (or delegates to
 * `crew-flashmob graph refresh` when CrewFlashMob owns the graph).
 */
function buildCrewGraphInvocation(subcommand = 'build', options = {}) {
  const cmd = String(subcommand || 'build').trim().toLowerCase();
  const ownership = options.ownership || readGraphOwnership({
    cwd: options.cwd,
    env: options.env,
    homeDir: options.homeDir,
    strict: Boolean(options.strict),
  });
  const isWriteCmd = cmd === 'build' || cmd === 'refresh' || cmd === 'rebuild' || cmd === 'init';

  if (isWriteCmd && ownership.ownedByFlashmob) {
    return {
      delegated: true,
      canWriteGraph: false,
      owner: FLASHMOB_OWNER,
      binary: 'crew-flashmob',
      args: ['graph', 'refresh'],
      command: 'crew-flashmob graph refresh',
      fallbackCommand: 'crew-flashmob graph build',
      reason: 'owned_by_crew_flashmob',
    };
  }

  const extraArgs = Array.isArray(options.extraArgs)
    ? options.extraArgs.map((a) => String(a))
    : [];
  const args = [cmd, '--json', '--owner', DEALMAKER_OWNER, '--respect-owner', ...extraArgs];
  return {
    delegated: false,
    canWriteGraph: ownership.canWriteGraph,
    owner: ownership.owner,
    binary: CREW_GRAPH_BINARY,
    args,
    command: `${CREW_GRAPH_BINARY} ${args.join(' ')}`,
    fallbackCommand: null,
    reason: ownership.ownedByFlashmob ? 'read_only_query' : 'solo_persona_owner',
  };
}

function parseCodeGraphPayload(raw, defaultSource = 'crew-graph') {
  if (!isPlainObject(raw)) {
    return null;
  }

  const schema = typeof raw.schema === 'string' && raw.schema.trim() ? raw.schema.trim() : null;
  const owner = isValidOwnerId(raw.owner) ? raw.owner.trim() : null;
  const rawNodes = Array.isArray(raw.nodes) ? raw.nodes : [];
  const rawEdges = Array.isArray(raw.edges)
    ? raw.edges
    : Array.isArray(raw.links)
      ? raw.links
      : [];

  const nodes = [];
  for (const entry of rawNodes) {
    if (!isPlainObject(entry)) continue;
    const file =
      typeof entry.file === 'string' && entry.file.trim()
        ? entry.file.trim()
        : typeof entry.path === 'string' && entry.path.trim()
          ? entry.path.trim()
          : typeof entry.id === 'string' && entry.id.trim()
            ? entry.id.trim()
            : null;
    const id =
      typeof entry.id === 'string' && entry.id.trim()
        ? entry.id.trim()
        : file;
    if (!id) continue;
    nodes.push({
      id,
      file: file || id,
      language: typeof entry.language === 'string' ? entry.language.trim() : null,
    });
  }

  const edges = [];
  for (const entry of rawEdges) {
    if (!isPlainObject(entry)) continue;
    const from =
      typeof entry.from === 'string' && entry.from.trim()
        ? entry.from.trim()
        : typeof entry.source === 'string' && entry.source.trim()
          ? entry.source.trim()
          : null;
    const to =
      typeof entry.to === 'string' && entry.to.trim()
        ? entry.to.trim()
        : typeof entry.target === 'string' && entry.target.trim()
          ? entry.target.trim()
          : null;
    if (!from || !to) continue;
    edges.push({
      from,
      to,
      relation:
        typeof entry.relation === 'string' && entry.relation.trim()
          ? entry.relation.trim()
          : typeof entry.type === 'string' && entry.type.trim()
            ? entry.type.trim()
            : 'imports',
      weight: typeof entry.weight === 'number' && Number.isFinite(entry.weight) ? entry.weight : 1,
    });
  }

  const resolvedSource =
    schema && schema.startsWith('crew.')
      ? 'crew-graph'
      : schema && schema.startsWith('propellerhead.')
        ? 'propeller-graph'
        : defaultSource;

  return {
    schema,
    owner,
    source: resolvedSource,
    nodeCount: nodes.length,
    edgeCount: edges.length,
    nodes,
    edges,
    summary: isPlainObject(raw.summary)
      ? raw.summary
      : isPlainObject(raw.stats)
        ? raw.stats
        : null,
  };
}

function readLocalCodeGraph(cwd = process.cwd(), options = {}) {
  const detected = detectLocalGraph(cwd);
  if (!detected) return null;

  const maxBytes =
    typeof options.maxBytes === 'number' && Number.isFinite(options.maxBytes) && options.maxBytes > 0
      ? Math.floor(options.maxBytes)
      : MAX_GRAPH_BYTES;

  try {
    const raw = readJsonObjectNoFollow(detected.path, {
      maxBytes,
      label: `code graph (${detected.rel})`,
      allowMissing: false,
    });
    const parsed = parseCodeGraphPayload(raw, detected.source);
    if (!parsed) return null;
    return {
      ok: true,
      path: detected.path,
      rel: detected.rel,
      ...parsed,
    };
  } catch {
    return null;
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
  const hasCustomFinder = typeof options.findBinary === 'function';
  const binaryFinder = hasCustomFinder
    ? options.findBinary
    : (name) => findBinaryOnPath(name, env, platform);

  const stBinary = binaryFinder('st') || null;
  const crewGraphBinary = findCrewGraphBinary(
    binaryFinder,
    home,
    env,
    platform,
    !hasCustomFinder
  );
  const propellerGraphBinary = binaryFinder('propeller-graph') || null;
  const rustygraphifyBinary = binaryFinder('rustygraphify') || null;
  const detectedGraph = detectLocalGraph(cwd);
  const hasLocalGraph = Boolean(detectedGraph);
  const ownership = readGraphOwnership({ cwd, env, homeDir: home });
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
  const hasGraphBinary = Boolean(crewGraphBinary || stBinary || propellerGraphBinary || rustygraphifyBinary);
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
      crewGraph: crewGraphBinary,
      propellerGraph: propellerGraphBinary,
      rustygraphify: rustygraphifyBinary,
    },
    repo: {
      hasLocalGraph,
      localGraphPath: detectedGraph ? detectedGraph.rel : null,
      localGraphSource: detectedGraph ? detectedGraph.source : null,
      localGraphOwner: ownership.repoOwner,
      hasSlopServer,
    },
    ownership,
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
      owner: ownership.owner,
      ownedByFlashmob: ownership.ownedByFlashmob,
      canWriteGraph: ownership.canWriteGraph,
      recommendedRefreshCommand: ownership.recommendedRefreshCommand,
      recommendedBuildCommand: ownership.recommendedBuildCommand,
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
      if (runtime.graphNavigation.ownedByFlashmob) {
        parts.push('graph-nav=active (read-only; owner=crew-flashmob; refresh via crew-flashmob graph refresh; lazy-load graph-navigation.md)');
      } else {
        parts.push('graph-nav=active (crew-graph --owner dealmaker --respect-owner; lazy-load graph-navigation.md for cross-file code checks)');
      }
    } else if (runtime.graphNavigation.mode === 'disabled') {
      parts.push('graph-nav=disabled (ordinary search/reads)');
    }
  }
  if (parts.length === 0) return '';
  return `Tooling: ${parts.join(' | ')}`;
}

module.exports = {
  VALID_TOOLING_MODES,
  CREW_GRAPH_BINARY,
  MIN_CREW_GRAPH_VERSION,
  CREW_GRAPH_REPO_URL,
  CREW_GRAPH_RELEASE_BASE_URL,
  FLASHMOB_OWNER,
  DEALMAKER_OWNER,
  GRAPH_CANDIDATES,
  normalizeToolingMode,
  isValidOwnerId,
  findBinaryOnPath,
  resolveVerifiedPromptPath,
  resolveCrewConfigDir,
  agentConfigPath,
  crewRegistryPath,
  graphOwnerPath,
  readGlobalGraphOwner,
  readGraphOwnership,
  buildCrewGraphInvocation,
  resolveToolingPolicy,
  persistToolingConfig,
  detectLocalGraph,
  parseCodeGraphPayload,
  readLocalCodeGraph,
  evaluateToolingRuntime,
  loadToolingPrompt,
  formatShellCommand,
  formatToolingDirective,
};
