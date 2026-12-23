'use strict';
// Cross-platform Cursor IDE / CLI sync helper (scripts/cursor-sync.js).
// Zero external dependencies, zero shell interpolation, fail-closed symlink checks,
// and idempotent multi-persona merging into ~/.cursor/hooks.json.

const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  DEFAULT_MAX_CONFIG_BYTES,
  isPlainObject,
  assertNotSymlinkIfExists,
  assertNoSymlinksInTree,
  assertNoSymlinksUnderRoot,
  readJsonObjectNoFollow,
  writeJsonAtomic,
  copyTreeSafe,
} = require('../lib/fs-safe');

const SAFE_PERSONA_ID_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const UNSAFE_ADAPTER_PATH_RE = /["\r\n\0%$`!;|&<>]/;

const CURSOR_EVENTS = [
  { event: 'sessionStart' },
  { event: 'subagentStart' },
  { event: 'beforeSubmitPrompt' },
  { event: 'preToolUse', matcher: 'Write|Edit|MultiEdit|StrReplace|Shell|Bash' },
];

const DEFAULT_CURSOR_SYNC_ITEMS = [
  'AGENTS.md',
  'README.md',
  'package.json',
  'crew-persona.json',
  '.cursor-plugin',
  'rules',
  'skills',
  'agents',
  'hooks',
  'lib',
  'assets',
];

function lstatIfExists(targetPath) {
  try {
    return fs.lstatSync(targetPath);
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
}

function validatePluginId(pluginId) {
  const id = typeof pluginId === 'string' ? pluginId.trim() : '';
  if (!SAFE_PERSONA_ID_RE.test(id)) {
    throw new Error(`Invalid Cursor pluginId "${pluginId}": must match ${SAFE_PERSONA_ID_RE}`);
  }
  return id;
}

function validateAdapterPath(adapterPath) {
  if (typeof adapterPath !== 'string' || !adapterPath.trim()) {
    throw new Error('Unsafe Cursor adapter path: must be a non-empty string');
  }
  if (UNSAFE_ADAPTER_PATH_RE.test(adapterPath) || adapterPath.endsWith('\\')) {
    throw new Error(
      `Unsafe Cursor adapter path "${adapterPath}": contains disallowed shell or quote characters`
    );
  }
  return adapterPath;
}

function resolveCursorRoot(home, env = process.env) {
  if (env && env.CURSOR_CONFIG_DIR && String(env.CURSOR_CONFIG_DIR).trim()) {
    return path.resolve(String(env.CURSOR_CONFIG_DIR).trim());
  }
  return path.join(home || os.homedir(), '.cursor');
}

function getEnvPathValue(env, isWin) {
  if (!env || typeof env !== 'object') return '';
  if (!isWin) return String(env.PATH || '');
  if (typeof env.PATH === 'string' && env.PATH) return env.PATH;
  if (typeof env.Path === 'string' && env.Path) return env.Path;
  for (const [key, val] of Object.entries(env)) {
    if (key.toLowerCase() === 'path' && typeof val === 'string' && val) {
      return val;
    }
  }
  return '';
}

function isExecutableCandidate(candidate, isWin) {
  try {
    const st = fs.statSync(candidate);
    if (!st.isFile()) return false;
    if (!isWin) {
      fs.accessSync(candidate, fs.constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

function findCursorBinary(env = process.env, platform = process.platform) {
  const isWin = platform === 'win32';
  const home = (env && (env.HOME || env.USERPROFILE)) || os.homedir();
  const pathSep = isWin ? ';' : ':';
  const rawPath = getEnvPathValue(env, isWin);
  const rawDirs = rawPath
    .split(pathSep)
    .map((d) => d.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean);
  const extraDirs = isWin
    ? [path.join(home, 'AppData', 'Local', 'Programs', 'cursor', 'resources', 'app', 'bin')]
    : ['/usr/local/bin', '/opt/homebrew/bin', path.join(home, '.local', 'bin')];
  const dirs = [...new Set([...rawDirs, ...extraDirs])];
  // On Windows, prefer native .exe before .cmd/.bat shims and never resolve .ps1.
  const names = isWin
    ? ['cursor.exe', 'cursor.cmd', 'cursor.bat', 'cursor-agent.exe', 'cursor-agent.cmd', 'cursor-agent.bat']
    : ['cursor', 'cursor-agent'];
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (isExecutableCandidate(candidate, isWin)) {
        return candidate;
      }
    }
  }
  return null;
}

function mergeCursorHooksJson(existing, pluginId, pluginDir) {
  const safePluginId = validatePluginId(pluginId);
  if (existing !== undefined && existing !== null && !isPlainObject(existing)) {
    throw new Error('Expected plain JSON object for Cursor hooks.json');
  }
  const base = isPlainObject(existing) ? { ...existing } : {};
  base.version = 1;
  if (base.hooks !== undefined && !isPlainObject(base.hooks)) {
    throw new Error('Expected plain JSON object for "hooks" in Cursor hooks.json');
  }
  const hooks = isPlainObject(base.hooks) ? { ...base.hooks } : {};

  const adapterPath = validateAdapterPath(path.join(pluginDir, 'hooks', 'cursor-adapter.js'));
  const marker = `/${safePluginId}/hooks/cursor-adapter.js`;
  const winMarker = `\\${safePluginId}\\hooks\\cursor-adapter.js`;

  for (const spec of CURSOR_EVENTS) {
    const prev = Array.isArray(hooks[spec.event]) ? hooks[spec.event] : [];
    const filtered = prev.filter((item) => {
      if (!item || typeof item !== 'object') return true;
      const cmd = String(item.command || '');
      return !cmd.includes(marker) && !cmd.includes(winMarker) && item._crewPersona !== safePluginId;
    });
    const entry = {
      command: `node "${adapterPath}" ${spec.event}`,
      timeout: 10,
      _crewPersona: safePluginId,
    };
    if (spec.matcher) entry.matcher = spec.matcher;
    filtered.push(entry);
    hooks[spec.event] = filtered;
  }

  base.hooks = hooks;
  return base;
}

function syncCursorHarness({
  rootDir,
  pluginId,
  version,
  env = process.env,
  home,
  dryRun = false,
  noHooks = false,
  syncItems = [],
}) {
  const safePluginId = validatePluginId(pluginId);
  const resolvedHome = home || (env && (env.HOME || env.USERPROFILE)) || os.homedir();
  const cursorRoot = resolveCursorRoot(resolvedHome, env);
  const binPath = findCursorBinary(env);
  const rootStat = lstatIfExists(cursorRoot);
  const hasDir = rootStat !== null;

  if (!binPath && !hasDir) {
    return {
      harness: 'Cursor',
      name: 'Cursor',
      id: 'cursor',
      detected: false,
      status: 'skipped',
      pruned: [],
      targets: [],
      copiedCount: 0,
      action: 'skipped (not installed)',
    };
  }

  if (dryRun) {
    return {
      harness: 'Cursor',
      name: 'Cursor',
      id: 'cursor',
      detected: true,
      binary: binPath || cursorRoot,
      status: 'would-sync',
      pruned: [],
      targets: [cursorRoot],
      copiedCount: 0,
      action: noHooks
        ? `would sync plugin, rules, skills & agents (no-hooks) -> v${version}`
        : `would sync plugin, rules, skills, agents & hooks -> v${version}`,
    };
  }

  const pluginsDir = path.join(cursorRoot, 'plugins');
  const pluginDest = path.join(pluginsDir, safePluginId);
  const destSkills = path.join(cursorRoot, 'skills');
  const destAgents = path.join(cursorRoot, 'agents');
  const destRules = path.join(cursorRoot, 'rules');
  const hooksFile = path.join(cursorRoot, 'hooks.json');

  // Fail-closed intermediate-directory symlink validation BEFORE any read, mkdir, or copy.
  assertNotSymlinkIfExists(cursorRoot, 'cursor root');
  assertNoSymlinksUnderRoot(pluginsDir, cursorRoot, 'cursor plugins dir');
  assertNoSymlinksUnderRoot(pluginDest, cursorRoot, 'cursor plugin dir');
  assertNoSymlinksInTree(pluginDest, 'cursor plugin dir');
  assertNoSymlinksUnderRoot(destSkills, cursorRoot, 'cursor skills dir');
  assertNoSymlinksUnderRoot(destAgents, cursorRoot, 'cursor agents dir');
  assertNoSymlinksUnderRoot(destRules, cursorRoot, 'cursor rules dir');
  assertNoSymlinksUnderRoot(hooksFile, cursorRoot, 'cursor hooks.json');

  // Pre-validate adapterPath and existing hooks.json fail-closed BEFORE mutating any files on disk.
  let mergedHooks = null;
  if (!noHooks) {
    validateAdapterPath(path.join(pluginDest, 'hooks', 'cursor-adapter.js'));
    const existingHooks = readJsonObjectNoFollow(hooksFile, {
      maxBytes: DEFAULT_MAX_CONFIG_BYTES,
      label: 'cursor hooks.json',
      allowMissing: true,
      fallback: {},
    });
    mergedHooks = mergeCursorHooksJson(existingHooks, safePluginId, pluginDest);
  }

  fs.mkdirSync(cursorRoot, { recursive: true });
  fs.mkdirSync(pluginDest, { recursive: true });

  const items = syncItems.length > 0 ? syncItems : DEFAULT_CURSOR_SYNC_ITEMS;
  for (const item of items) {
    const src = path.join(rootDir, item);
    const srcStat = lstatIfExists(src);
    if (!srcStat) continue;
    copyTreeSafe(src, path.join(pluginDest, item), {
      label: `cursor plugin item ${item}`,
      boundaryDir: cursorRoot,
      excludeNames: ['.git', 'node_modules', '.DS_Store'],
    });
  }

  // Sync skills into ~/.cursor/skills/<skill-name>
  const srcSkills = path.join(rootDir, 'skills');
  const srcSkillsStat = lstatIfExists(srcSkills);
  if (srcSkillsStat && srcSkillsStat.isDirectory()) {
    assertNoSymlinksUnderRoot(destSkills, cursorRoot, 'cursor skills dir');
    fs.mkdirSync(destSkills, { recursive: true });
    for (const ent of fs.readdirSync(srcSkills, { withFileTypes: true })) {
      if (!ent.isDirectory() || ent.isSymbolicLink()) continue;
      const skillSrc = path.join(srcSkills, ent.name);
      const skillMdStat = lstatIfExists(path.join(skillSrc, 'SKILL.md'));
      if (!skillMdStat || !skillMdStat.isFile()) continue;
      const target = path.join(destSkills, ent.name);
      copyTreeSafe(skillSrc, target, {
        label: `cursor skill ${ent.name}`,
        boundaryDir: cursorRoot,
        excludeNames: ['.git', 'node_modules', '.DS_Store'],
      });
    }
  }

  // Sync agents into ~/.cursor/agents/
  const srcAgents = path.join(rootDir, 'agents');
  const srcAgentsStat = lstatIfExists(srcAgents);
  if (srcAgentsStat && srcAgentsStat.isDirectory()) {
    assertNoSymlinksUnderRoot(destAgents, cursorRoot, 'cursor agents dir');
    fs.mkdirSync(destAgents, { recursive: true });
    for (const ent of fs.readdirSync(srcAgents, { withFileTypes: true })) {
      if (!ent.isFile() || ent.isSymbolicLink() || !ent.name.endsWith('.md')) continue;
      const target = path.join(destAgents, ent.name);
      copyTreeSafe(path.join(srcAgents, ent.name), target, {
        label: `cursor agent ${ent.name}`,
        boundaryDir: cursorRoot,
      });
    }
  }

  // Sync Cursor MDC rule into ~/.cursor/rules/<pluginId>.mdc
  const srcRules = path.join(rootDir, 'rules');
  const srcRulesStat = lstatIfExists(srcRules);
  if (srcRulesStat && srcRulesStat.isDirectory()) {
    assertNoSymlinksUnderRoot(destRules, cursorRoot, 'cursor rules dir');
    fs.mkdirSync(destRules, { recursive: true });
    for (const ent of fs.readdirSync(srcRules, { withFileTypes: true })) {
      if (!ent.isFile() || ent.isSymbolicLink() || !ent.name.endsWith('.mdc')) continue;
      const target = path.join(destRules, ent.name);
      copyTreeSafe(path.join(srcRules, ent.name), target, {
        label: `cursor rule ${ent.name}`,
        boundaryDir: cursorRoot,
      });
    }
  }

  // Atomically write pre-validated & merged ~/.cursor/hooks.json unless --no-hooks / managed mode
  if (!noHooks && mergedHooks) {
    writeJsonAtomic(hooksFile, mergedHooks, {
      mode: 0o600,
      label: 'cursor hooks.json',
      boundaryDir: cursorRoot,
    });
  }

  return {
    harness: 'Cursor',
    name: 'Cursor',
    id: 'cursor',
    detected: true,
    binary: binPath || cursorRoot,
    status: 'synced',
    pruned: [],
    targets: [pluginDest],
    copiedCount: items.length,
    action: noHooks
      ? `synced plugin, rules, skills & agents (no-hooks) -> v${version}`
      : `synced plugin, rules, skills, agents & hooks -> v${version}`,
  };
}

module.exports = {
  SAFE_PERSONA_ID_RE,
  CURSOR_EVENTS,
  DEFAULT_CURSOR_SYNC_ITEMS,
  validateAdapterPath,
  resolveCursorRoot,
  findCursorBinary,
  mergeCursorHooksJson,
  syncCursorHarness,
};
