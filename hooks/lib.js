'use strict';
// Shared runtime helpers for every DealMaker (Quota Quincy) hook:
// levels, personas (quincy|quinn), unified $CREW_CONFIG_DIR resolver, per-session atomic state,
// guard telemetry counters, bounded hook I/O, and 13-persona ensemble exports.
// Zero external dependencies, no network calls, writes only its own state files.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createHash } = require('crypto');
const {
  DEFAULT_MAX_CONFIG_BYTES,
  isPlainObject,
  assertNotSymlinkIfExists,
  readBoundedFileIfExistsNoFollow,
  writeFileAtomic,
} = require('../lib/fs-safe');
const {
  CREW_PIPELINE_ORDER,
  CORE_PERSONA_PRIORITIES,
  CREW_STORE_FILES,
  loadPersonaRegistry,
  getDynamicStoreFiles,
  getSiblingStoreFiles,
  detectCrewEnsemble,
  formatEnsembleRules,
} = require('./ensemble');
const {
  VALID_TOOLING_MODES,
  normalizeToolingMode,
  resolveToolingPolicy,
  evaluateToolingRuntime,
  loadToolingPrompt,
  formatShellCommand,
  formatToolingDirective,
} = require('./tooling');

const LEVELS = ['lite', 'full', 'paranoid'];
const DEFAULT_LEVEL = 'full';
const PERSONAS = ['quincy', 'quinn'];
const DEFAULT_PERSONA = 'quincy';
const MAX_INPUT = 4 * 1024 * 1024;

function normalizeLevel(value) {
  const v = String(value || '').trim().toLowerCase();
  if (v === 'ultra') return 'paranoid';
  return v === 'off' || LEVELS.includes(v) ? v : null;
}

function normalizePersona(value) {
  const v = String(value || '').trim().toLowerCase();
  if (v === 'quincy' || v === 'quota' || v === 'quota-quincy' || v === 'quota_quincy') return 'quincy';
  if (v === 'quinn' || v === 'quota-quinn' || v === 'quota_quinn') return 'quinn';
  return null;
}

function personaLabel(persona) {
  const resolved = normalizePersona(persona) || DEFAULT_PERSONA;
  return resolved === 'quinn' ? 'Quota Quinn' : 'Quota Quincy';
}

function homeDir(env = process.env) {
  return env.HOME || env.USERPROFILE || os.homedir();
}

function configBase(env = process.env) {
  return env.XDG_CONFIG_HOME || path.join(homeDir(env), '.config');
}

function crewConfigDir(env = process.env) {
  return env.CREW_CONFIG_DIR || path.join(configBase(env), 'crew');
}

function claudeDir(env = process.env) {
  const explicit =
    env && typeof env.CLAUDE_CONFIG_DIR === 'string' && env.CLAUDE_CONFIG_DIR.trim()
      ? env.CLAUDE_CONFIG_DIR.trim()
      : '';
  return explicit ? path.resolve(explicit) : path.join(homeDir(env), '.claude');
}

function claudeDirs(env = process.env) {
  const primary = path.resolve(claudeDir(env));
  const fallback = path.resolve(path.join(homeDir(env), '.claude'));
  return primary !== fallback ? [primary, fallback] : [primary];
}

function agentConfigPath(env = process.env) {
  return path.join(crewConfigDir(env), 'agents', 'dealmaker', 'config.json');
}

function readAgentConfig(env = process.env) {
  try {
    const raw = readBoundedFileIfExistsNoFollow(
      agentConfigPath(env),
      DEFAULT_MAX_CONFIG_BYTES,
      'agent config'
    );
    if (raw === null) return {};
    const parsed = JSON.parse(raw);
    return isPlainObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function defaultLevel(env = process.env) {
  const fromEnv = normalizeLevel(env.DEALMAKER_LEVEL);
  if (fromEnv) return fromEnv;
  const cfg = readAgentConfig(env);
  return normalizeLevel(cfg.defaultLevel) || DEFAULT_LEVEL;
}

function defaultPersona(env = process.env) {
  const fromEnv = normalizePersona(env.DEALMAKER_PERSONA);
  if (fromEnv) return fromEnv;
  const cfg = readAgentConfig(env);
  return normalizePersona(cfg.defaultPersona) || DEFAULT_PERSONA;
}

function stateDir(env = process.env) {
  const uid = typeof process.getuid === 'function' ? process.getuid() : 'u';
  return env.DEALMAKER_STATE_DIR || path.join(os.tmpdir(), `dealmaker-${uid}`);
}

function statePath(sessionId, env = process.env) {
  if (!sessionId) return null;
  const key = createHash('sha256').update(String(sessionId)).digest('hex').slice(0, 32);
  return path.join(stateDir(env), key);
}

function personaStatePath(sessionId, env = process.env) {
  if (!sessionId) return null;
  const key = createHash('sha256').update(`persona:${String(sessionId)}`).digest('hex').slice(0, 32);
  return path.join(stateDir(env), `${key}.persona`);
}

function writeAtomic(filePath, content) {
  const dir = path.dirname(filePath);
  assertNotSymlinkIfExists(dir, 'dealmaker state parent directory');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileAtomic(filePath, content, {
    mode: 0o600,
    ensureDir: false,
    label: 'dealmaker state',
  });
}

function readLevel(sessionId, env = process.env) {
  const file = statePath(sessionId, env);
  if (file) {
    try {
      const raw = readBoundedFileIfExistsNoFollow(file, 4096, 'level state');
      const value = raw !== null ? normalizeLevel(raw) : null;
      if (value) return value;
    } catch {
      // No state written yet
    }
  }
  return defaultLevel(env);
}

function writeLevel(sessionId, level, env = process.env) {
  const normalized = normalizeLevel(level);
  if (!normalized) return;
  const file = statePath(sessionId, env);
  if (file) {
    writeAtomic(file, normalized);
  }
  try {
    writeAtomic(path.join(stateDir(env), '.dealmaker-active'), normalized);
  } catch {
    // Best-effort marker update
  }
}

function readPersona(sessionId, env = process.env) {
  const file = personaStatePath(sessionId, env);
  if (file) {
    try {
      const raw = readBoundedFileIfExistsNoFollow(file, 4096, 'persona state');
      const value = raw !== null ? normalizePersona(raw) : null;
      if (value) return value;
    } catch {
      // No persona state written yet
    }
  }
  return defaultPersona(env);
}

function writePersona(sessionId, persona, env = process.env) {
  const normalized = normalizePersona(persona);
  if (!normalized) return;
  const file = personaStatePath(sessionId, env);
  if (file) {
    writeAtomic(file, normalized);
  }
  try {
    writeAtomic(path.join(stateDir(env), '.dealmaker-persona'), normalized);
  } catch {
    // Best-effort marker update
  }
}

function guardStatsPath(env = process.env) {
  return path.join(stateDir(env), 'guard-stats.json');
}

function recordGuardBlock(sessionId, kind, cwd = process.cwd(), env = process.env) {
  try {
    const file = guardStatsPath(env);
    let data = { total: 0, sessions: {}, projects: {} };
    try {
      const raw = readBoundedFileIfExistsNoFollow(file, DEFAULT_MAX_CONFIG_BYTES, 'guard stats');
      if (raw !== null) {
        const parsed = JSON.parse(raw);
        if (isPlainObject(parsed)) data = parsed;
      }
    } catch {
      // Fresh stats store
    }
    data.total = (Number(data.total) || 0) + 1;
    const sid = String(sessionId || 'default');
    const proj = path.basename(path.resolve(cwd || process.cwd())) || 'default';
    if (!data.sessions || typeof data.sessions !== 'object') data.sessions = {};
    if (!data.projects || typeof data.projects !== 'object') data.projects = {};
    data.sessions[sid] = (Number(data.sessions[sid]) || 0) + 1;
    if (!data.projects[proj]) data.projects[proj] = { blocks: 0, byKind: {} };
    if (!data.projects[proj].byKind || typeof data.projects[proj].byKind !== 'object') {
      data.projects[proj].byKind = {};
    }
    data.projects[proj].blocks = (Number(data.projects[proj].blocks) || 0) + 1;
    const blockKind = String(kind || 'unknown');
    data.projects[proj].byKind[blockKind] = (Number(data.projects[proj].byKind[blockKind]) || 0) + 1;
    writeAtomic(file, JSON.stringify(data));
  } catch {
    // Best-effort telemetry recording
  }
}

function readGuardStats(env = process.env) {
  try {
    const raw = readBoundedFileIfExistsNoFollow(
      guardStatsPath(env),
      DEFAULT_MAX_CONFIG_BYTES,
      'guard stats'
    );
    if (raw === null) return { total: 0, sessions: {}, projects: {} };
    const parsed = JSON.parse(raw);
    return isPlainObject(parsed) ? parsed : { total: 0, sessions: {}, projects: {} };
  } catch {
    return { total: 0, sessions: {}, projects: {} };
  }
}

function readInput(timeoutMs = 1000) {
  return new Promise((resolve) => {
    const chunks = [];
    let totalBytes = 0;
    let done = false;
    let timer = null;

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      process.stdin.removeListener('data', onData);
      process.stdin.removeListener('end', finish);
      process.stdin.removeListener('error', finish);
    };

    const finish = () => {
      if (done) return;
      done = true;
      cleanup();
      const raw = Buffer.concat(chunks, totalBytes).toString('utf8').replace(/^\uFEFF/, '');
      try {
        resolve(JSON.parse(raw || '{}'));
      } catch {
        resolve({});
      }
    };

    const onData = (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
      const remaining = MAX_INPUT - totalBytes;
      if (remaining > 0) {
        const slice = buf.length > remaining ? buf.subarray(0, remaining) : buf;
        chunks.push(slice);
        totalBytes += slice.length;
      }
      if (totalBytes >= MAX_INPUT) finish();
    };

    process.stdin.on('data', onData);
    process.stdin.on('end', finish);
    process.stdin.on('error', finish);
    timer = setTimeout(finish, timeoutMs);
    timer.unref();
  });
}

function emitContext(event, text) {
  if (!text) return;
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: event,
        additionalContext: text,
      },
    })
  );
}

function emitDeny(reason) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: reason,
      },
    })
  );
}

const SKILL_PATH = path.join(__dirname, '..', 'skills', 'dealmaker', 'SKILL.md');
const AGENTS_PATH = path.join(__dirname, '..', 'AGENTS.md');
const FALLBACK_PITCH =
  'B2B ICP targeting, warm and hyper-personalized outreach, discovery prep, objection playbooks, and proposal decks — grounded in shipped reality and explicit outbound confirmation.';

function rules(level = DEFAULT_LEVEL, persona = DEFAULT_PERSONA) {
  const normalizedLevel = normalizeLevel(level) || DEFAULT_LEVEL;
  let body = '';
  try {
    const skillRaw = readBoundedFileIfExistsNoFollow(SKILL_PATH, DEFAULT_MAX_CONFIG_BYTES, 'SKILL.md');
    if (skillRaw !== null) {
      body = skillRaw.replace(/^---[\s\S]{0,16384}?---\s*/, '');
    }
  } catch {
    // Fall through to AGENTS.md
  }
  if (!body) {
    try {
      const agentsRaw = readBoundedFileIfExistsNoFollow(AGENTS_PATH, DEFAULT_MAX_CONFIG_BYTES, 'AGENTS.md');
      if (agentsRaw !== null) {
        body = agentsRaw;
      }
    } catch {
      // Fall through to FALLBACK_PITCH
    }
  }
  if (!body) {
    body = FALLBACK_PITCH;
  }
  const label = personaLabel(persona);
  return (
    `DEALMAKER MODE ACTIVE (${label}), level: ${normalizedLevel}. ` +
    'Switch: /dealmaker|/quota|/quincy|/quinn [lite|full|paranoid|off].\n\n' +
    body.trim()
  );
}

module.exports = {
  LEVELS,
  DEFAULT_LEVEL,
  PERSONAS,
  DEFAULT_PERSONA,
  MAX_INPUT,
  normalizeLevel,
  normalizePersona,
  personaLabel,
  personaDisplayName: personaLabel,
  configBase,
  crewConfigDir,
  claudeDir,
  claudeDirs,
  agentConfigPath,
  defaultLevel,
  defaultPersona,
  stateDir,
  statePath,
  personaStatePath,
  readLevel,
  writeLevel,
  readPersona,
  writePersona,
  guardStatsPath,
  recordGuardBlock,
  readGuardStats,
  readInput,
  emitContext,
  emitDeny,
  rules,
  CREW_PIPELINE_ORDER,
  CORE_PERSONA_PRIORITIES,
  CREW_STORE_FILES,
  loadPersonaRegistry,
  getDynamicStoreFiles,
  getSiblingStoreFiles,
  detectCrewEnsemble,
  formatEnsembleRules,
  VALID_TOOLING_MODES,
  normalizeToolingMode,
  resolveToolingPolicy,
  evaluateToolingRuntime,
  loadToolingPrompt,
  formatShellCommand,
  formatToolingDirective,
};
