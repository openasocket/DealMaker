'use strict';
// Dynamic Self-Describing Crew Universe Ensemble Coexistence Helper (§4.5) for DealMaker (Quota Quincy).
// Discovers peers dynamically from $CREW_CONFIG_DIR/registry/personas/*.json merged with the
// built-in 13-persona universal fallback map (headhoncho:10 .. dealmaker:130), enforces all
// §4.5 anti-hijack security invariants on load, sorts deterministically by (pipelinePriority ASC, id ASC),
// and computes installedPeers, leaderId, isEnsembleLeader, and dynamic sibling store files for any N personas.
// Zero external dependencies (Node.js built-ins only).

const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  DEFAULT_MAX_CONFIG_BYTES,
  isPlainObject,
  assertNotSymlinkIfExists,
  assertNoSymlinksUnderRoot,
  readBoundedRegularFileNoFollow: readBoundedRegularFileSafe,
} = require('../lib/fs-safe');

const SUPPORTED_ENSEMBLE_HARNESSES = [
  'claude',
  'codex',
  'copilot',
  'grok',
  'antigravity',
  'gemini',
  'pi',
  'opencode',
  'cursor',
];

const HARNESS_ALIASES = Object.freeze({
  claude: 'claude',
  'claude-code': 'claude',
  claudecode: 'claude',
  codex: 'codex',
  'openai-codex': 'codex',
  grok: 'grok',
  'grok-cli': 'grok',
  antigravity: 'antigravity',
  agy: 'antigravity',
  'antigravity-cli': 'antigravity',
  cursor: 'cursor',
  'cursor-agent': 'cursor',
  copilot: 'copilot',
  'github-copilot': 'copilot',
  gemini: 'gemini',
  'gemini-cli': 'gemini',
  pi: 'pi',
  omp: 'pi',
  'oh-my-pi': 'pi',
  opencode: 'opencode',
  kilo: 'opencode',
  kilocode: 'opencode',
  crew: 'crew',
  'crew-app': 'crew',
});

/**
 * Layer 2 (<1 ms) runtime harness detection. Zero filesystem reads, zero child processes.
 * Precedence: CREW_HARNESS override -> active harness runtime env vars -> null.
 */
function detectHarness(env = process.env) {
  const safe = env || {};
  if (typeof safe.CREW_HARNESS === 'string' && safe.CREW_HARNESS.trim()) {
    const key = safe.CREW_HARNESS.trim().toLowerCase().replace(/[_\s]+/g, '-');
    return HARNESS_ALIASES[key] || key || null;
  }
  if (safe.CLAUDE_PLUGIN_ROOT || safe.CLAUDECODE || safe.CLAUDE_CODE_ENTRYPOINT) return 'claude';
  if (safe.CODEX_THREAD_ID || safe.CODEX_SANDBOX || safe.CODEX_CI) return 'codex';
  if (safe.GROK_SESSION_ID || safe.GROK_WORKSPACE_ROOT || safe.GROK_HOOK_EVENT) return 'grok';
  if (safe.ANTIGRAVITY_CLI || safe.ANTIGRAVITY_AGENT || safe.AGY_SESSION_ID) return 'antigravity';
  if (safe.CURSOR_PLUGIN_ROOT || safe.CURSOR_TRACE_ID) return 'cursor';
  if (safe.COPILOT_CLI || safe.GITHUB_COPILOT_CLI) return 'copilot';
  if (safe.GEMINI_CLI || safe.GEMINI_EXTENSION_ROOT) return 'gemini';
  if (safe.PI_CODING_AGENT_DIR || safe.OMP_SESSION_ID) return 'pi';
  if (safe.OPENCODE_SESSION_ID || safe.KILO_SESSION_ID) return 'opencode';
  if (safe.CREW_APP || safe.CREW_RUN_ID) return 'crew';
  return null;
}

function detectProviderTier(env = process.env, explicitHarness = undefined) {
  const harness = explicitHarness === undefined ? detectHarness(env) : explicitHarness;
  const providerByHarness = {
    claude: 'anthropic',
    codex: 'openai',
    grok: 'xai',
    antigravity: 'google',
    gemini: 'google',
    copilot: 'github',
    cursor: 'multi',
    pi: 'multi',
    opencode: 'multi',
    crew: 'multi',
  };
  return {
    harness: harness || 'unknown',
    provider: (harness && providerByHarness[harness]) || 'unknown',
  };
}

const CREW_PIPELINE_ORDER = [
  'headhoncho',
  'rainmaker',
  'propellerhead',
  'neckbeard',
  'hipster',
  'edgelord',
  'infrasmith',
  'storyteller',
  'cloutchaser',
  'userchamp',
  'redline',
  'measureup',
  'dealmaker',
];

const CORE_PERSONA_PRIORITIES = Object.freeze({
  headhoncho: 10,
  rainmaker: 20,
  propellerhead: 30,
  neckbeard: 40,
  hipster: 50,
  edgelord: 60,
  infrasmith: 70,
  storyteller: 80,
  cloutchaser: 90,
  userchamp: 100,
  redline: 110,
  measureup: 120,
  dealmaker: 130,
});

const CORE_PERSONA_IDS = new Set(CREW_PIPELINE_ORDER);

const CREW_STORE_FILES = {
  headhoncho: '.headhoncho.json',
  rainmaker: '.rainmaker.json',
  propellerhead: '.propellerhead.json',
  neckbeard: '.neckbeard.json',
  hipster: '.hipster.json',
  edgelord: '.edgelord.json',
  infrasmith: '.infrasmith.json',
  storyteller: '.storyteller.json',
  cloutchaser: '.cloutchaser.json',
  userchamp: '.userchamp.json',
  redline: '.redline.json',
  measureup: '.measureup.json',
  dealmaker: '.dealmaker.json',
};

const PERSONA_ID_RE = /^[a-z][a-z0-9-]{1,47}$/;
const MAX_DESCRIPTOR_BYTES = 32768;
const MAX_REGISTRY_FILES = 256;
const MIN_NON_CORE_PRIORITY = 200;
const RESERVED_PERSONA_IDS = new Set(['crew', 'ai-audit']);

const DESCRIPTOR_SENSITIVE_PATTERNS = [
  { name: 'private-key', re: /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY-----/ },
  { name: 'aws-key', re: /(?:^|[^A-Za-z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}(?=$|[^A-Za-z0-9])/ },
  { name: 'github-token', re: /(?:^|[^A-Za-z0-9])(?:(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})(?=$|[^A-Za-z0-9])/ },
  { name: 'slack-token', re: /(?:^|[^A-Za-z0-9])xox[baprs]-[A-Za-z0-9-]{10,}(?=$|[^A-Za-z0-9])/ },
  { name: 'stripe-key', re: /(?:^|[^A-Za-z0-9])(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}(?=$|[^A-Za-z0-9])/ },
  { name: 'anthropic-key', re: /(?:^|[^A-Za-z0-9])sk-ant-(?:api\d{2}-)?[A-Za-z0-9_-]{16,}(?=$|[^A-Za-z0-9])/ },
  { name: 'openai-key', re: /(?:^|[^A-Za-z0-9])sk-(?:(?:proj|svcacct|admin)-)?[A-Za-z0-9_-]{20,}(?=$|[^A-Za-z0-9])/ },
  { name: 'npm-token', re: /(?:^|[^A-Za-z0-9])npm_[A-Za-z0-9]{20,}(?=$|[^A-Za-z0-9])/ },
  { name: 'google-api-key', re: /(?:^|[^A-Za-z0-9])AIza[0-9A-Za-z_-]{35}(?=$|[^A-Za-z0-9])/ },
  { name: 'hubspot-token', re: /(?:^|[^A-Za-z0-9])pat-(?:na1|eu1)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?=$|[^A-Za-z0-9])/i },
  { name: 'salesforce-token', re: /(?:^|[^A-Za-z0-9])00D[A-Za-z0-9]{12,15}![A-Za-z0-9._]{20,}(?=$|[^A-Za-z0-9])/ },
  { name: 'sendgrid-key', re: /(?:^|[^A-Za-z0-9])SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}(?=$|[^A-Za-z0-9])/ },
  { name: 'url', re: /\bhttps?:\/\/[^\s"'<>]+/i },
  { name: 'email', re: /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/ },
  { name: 'ipv4', re: /\b(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\b/ },
  {
    name: 'internal-hostname',
    re: /(?<![a-z0-9.-])[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.(?:internal|corp|local|lan|amazonaws\.com|svc\.cluster\.local)\b/i,
  },
  {
    name: 'local-path',
    re: /(?:^|[\s"'(=:,\[])(?:(?<!\/)\/{1,3}(?:Users|home|private|var\/folders|root|Volumes|etc|tmp)\/[A-Za-z0-9._/@-]+|~\/[A-Za-z0-9._/@-]+)|\b[A-Za-z]:(?:\\|\/)(?:Users|Windows|Program Files|Temp|Documents)[^\s"'<>)]*/i,
  },
];

function getHomeDir(env = process.env) {
  return (env && (env.HOME || env.USERPROFILE)) || os.homedir();
}

function resolveCrewConfigDir(env = process.env) {
  if (env && typeof env.CREW_CONFIG_DIR === 'string' && env.CREW_CONFIG_DIR.trim()) {
    return path.resolve(env.CREW_CONFIG_DIR.trim());
  }
  return path.join(getHomeDir(env), '.config', 'crew');
}

function registryPersonasDir(env = process.env) {
  return path.join(resolveCrewConfigDir(env), 'registry', 'personas');
}

function decodeSimpleEscapes(raw) {
  const s = String(raw == null ? '' : raw);
  return s
    .replace(/\\u([0-9a-fA-F]{4})/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\x([0-9a-fA-F]{2})/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\\//g, '/');
}

function findDescriptorSensitiveViolation(rawText) {
  const str = String(rawText == null ? '' : rawText);
  if (!str) return null;
  const views = [str];
  const decoded = decodeSimpleEscapes(str);
  if (decoded !== str) views.push(decoded);
  for (const view of views) {
    for (const rule of DESCRIPTOR_SENSITIVE_PATTERNS) {
      if (rule.re.test(view)) {
        return rule.name;
      }
    }
  }
  return null;
}

function comparePersonas(a, b) {
  if (a.pipelinePriority !== b.pipelinePriority) {
    return a.pipelinePriority - b.pipelinePriority;
  }
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

function readBoundedRegularFileNoFollow(filePath, maxBytes = MAX_DESCRIPTOR_BYTES) {
  let lstat;
  try {
    lstat = fs.lstatSync(filePath);
  } catch {
    return { ok: false, reason: 'stat-failed' };
  }
  if (lstat.isSymbolicLink()) {
    return { ok: false, reason: 'symlink-rejected' };
  }
  if (!lstat.isFile()) {
    return { ok: false, reason: 'not-a-file' };
  }
  if (lstat.size > maxBytes) {
    return { ok: false, reason: `oversized:${lstat.size}` };
  }

  const openFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);
  let fd;
  try {
    fd = fs.openSync(filePath, openFlags);
    const fstat = fs.fstatSync(fd);
    if (!fstat.isFile()) {
      return { ok: false, reason: 'not-a-file' };
    }
    if (fstat.size > maxBytes) {
      return { ok: false, reason: `oversized:${fstat.size}` };
    }
    const buf = Buffer.alloc(maxBytes + 1);
    let total = 0;
    while (total <= maxBytes) {
      const n = fs.readSync(fd, buf, total, buf.length - total, null);
      if (n === 0) break;
      total += n;
      if (total > maxBytes) {
        return { ok: false, reason: `oversized:>${maxBytes}` };
      }
    }
    const text = buf.subarray(0, total).toString('utf8');
    if (text.includes('\0')) {
      return { ok: false, reason: 'nul-byte' };
    }
    return { ok: true, text, bytes: total };
  } catch (err) {
    if (err && (err.code === 'ELOOP' || err.code === 'EMLINK')) {
      return { ok: false, reason: 'symlink-rejected' };
    }
    return { ok: false, reason: 'read-failed' };
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close errors
      }
    }
  }
}

function validateRegistryDescriptor(parsed, options = {}) {
  const { rawText = null, fileName = null } = options || {};
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { valid: false, reason: 'invalid-object' };
  }

  if (parsed.schemaVersion !== undefined && parsed.schemaVersion !== 1) {
    return { valid: false, reason: `unsupported-schemaVersion:${parsed.schemaVersion}` };
  }

  if (typeof parsed.id !== 'string' || !PERSONA_ID_RE.test(parsed.id)) {
    return { valid: false, reason: `invalid-id:${String(parsed.id)}` };
  }

  const id = parsed.id;
  if (RESERVED_PERSONA_IDS.has(id)) {
    return { valid: false, reason: `reserved-id:${id}` };
  }

  const expectedStoreFile = `.${id}.json`;
  if (typeof parsed.storeFile !== 'string' || parsed.storeFile !== expectedStoreFile) {
    return { valid: false, reason: `invalid-storeFile:${String(parsed.storeFile)}` };
  }

  const checkText = rawText !== null ? String(rawText) : JSON.stringify(parsed);
  const sensitive = findDescriptorSensitiveViolation(checkText);
  if (sensitive) {
    return { valid: false, reason: `sensitive-content:${sensitive}` };
  }

  const kind = typeof parsed.kind === 'string' && parsed.kind.trim() ? parsed.kind.trim() : 'community';
  const isCoreId = CORE_PERSONA_IDS.has(id);

  // Prevent non-universal or mismatched-filename descriptors from spoofing or demoting a core persona
  if (isCoreId) {
    if (kind !== 'universal') {
      return { valid: false, reason: `core-id-non-universal:${id}` };
    }
    if (fileName && fileName !== `${id}.json`) {
      return { valid: false, reason: `core-id-filename-mismatch:${fileName}` };
    }
  }

  const isCoreUniversal = isCoreId && kind === 'universal';
  let pipelinePriority;
  let clamped = false;

  if (isCoreUniversal) {
    pipelinePriority = CORE_PERSONA_PRIORITIES[id];
  } else {
    const rawPri = parsed.pipelinePriority;
    if (typeof rawPri === 'number' && Number.isInteger(rawPri) && rawPri >= MIN_NON_CORE_PRIORITY) {
      pipelinePriority = rawPri;
    } else {
      pipelinePriority = MIN_NON_CORE_PRIORITY;
      clamped = true;
    }
  }

  const descriptor = {
    schemaVersion: 1,
    id,
    handle: typeof parsed.handle === 'string' && parsed.handle.trim() ? parsed.handle.trim() : id,
    version: typeof parsed.version === 'string' && parsed.version.trim() ? parsed.version.trim() : '0.0.0',
    kind,
    squad: typeof parsed.squad === 'string' && parsed.squad.trim() ? parsed.squad.trim() : 'custom',
    pipelinePriority,
    clamped,
    storeFile: expectedStoreFile,
    wireEnvelope: typeof parsed.wireEnvelope === 'string' ? parsed.wireEnvelope : '',
    alterEgos: Array.isArray(parsed.alterEgos)
      ? parsed.alterEgos
          .filter((a) => a && typeof a === 'object' && typeof a.id === 'string' && typeof a.name === 'string')
          .map((a) => ({ id: a.id, name: a.name }))
      : [],
    themePosture: typeof parsed.themePosture === 'string' ? parsed.themePosture : 'dual-adaptive',
    gates: Array.isArray(parsed.gates)
      ? parsed.gates.filter((g) => typeof g === 'string' && g.trim()).map((g) => g.trim())
      : [],
    pushbackDomain: typeof parsed.pushbackDomain === 'string' ? parsed.pushbackDomain : '',
    skills: Array.isArray(parsed.skills)
      ? parsed.skills.filter((s) => typeof s === 'string' && s.trim()).map((s) => s.trim())
      : [],
    memoryNamespace:
      typeof parsed.memoryNamespace === 'string' && parsed.memoryNamespace.trim()
        ? parsed.memoryNamespace.trim()
        : `memory/agents/${id}`,
    enclaveAware: Boolean(parsed.enclaveAware),
    installerScript: typeof parsed.installerScript === 'string' ? parsed.installerScript : '',
    source: 'registry',
  };

  return { valid: true, descriptor };
}

function buildCoreFallbackMap() {
  const map = new Map();
  for (const id of CREW_PIPELINE_ORDER) {
    map.set(id, {
      schemaVersion: 1,
      id,
      handle: id,
      version: '0.1.0',
      kind: 'universal',
      squad: 'core',
      pipelinePriority: CORE_PERSONA_PRIORITIES[id],
      clamped: false,
      storeFile: CREW_STORE_FILES[id],
      wireEnvelope: '',
      alterEgos: [],
      themePosture: 'dual-adaptive',
      gates: [],
      pushbackDomain: '',
      skills: [],
      memoryNamespace: `memory/agents/${id}`,
      enclaveAware: true,
      installerScript: 'scripts/install-all.js',
      source: 'builtin',
    });
  }
  return map;
}

function loadPersonaRegistry(env = process.env) {
  const crewRoot = resolveCrewConfigDir(env);
  const registryDir = path.join(crewRoot, 'registry');
  const personasDir = path.join(registryDir, 'personas');
  const merged = buildCoreFallbackMap();
  const registeredSet = new Set();
  const rejected = [];

  let dirReadable = false;
  try {
    const regStat = fs.lstatSync(registryDir);
    const dirStat = fs.lstatSync(personasDir);
    if (!regStat.isSymbolicLink() && regStat.isDirectory() && !dirStat.isSymbolicLink() && dirStat.isDirectory()) {
      dirReadable = true;
    } else if (regStat.isSymbolicLink() || dirStat.isSymbolicLink()) {
      rejected.push({ file: personasDir, reason: 'symlink-dir-rejected' });
    }
  } catch {
    // Registry directory absent — fall back cleanly to built-in 13 personas
  }

  if (dirReadable) {
    let entries = [];
    try {
      entries = fs.readdirSync(personasDir).sort();
    } catch {
      entries = [];
    }

    let scannedRegistryFiles = 0;
    for (const entry of entries) {
      if (!entry.endsWith('.json')) continue;
      scannedRegistryFiles += 1;
      if (scannedRegistryFiles > MAX_REGISTRY_FILES) {
        rejected.push({ file: entry, reason: `max-registry-files-exceeded:${MAX_REGISTRY_FILES}` });
        break;
      }
      const fullPath = path.join(personasDir, entry);
      const readRes = readBoundedRegularFileNoFollow(fullPath, MAX_DESCRIPTOR_BYTES);
      if (!readRes.ok) {
        rejected.push({ file: entry, reason: readRes.reason });
        continue;
      }

      let parsed;
      try {
        parsed = JSON.parse(readRes.text);
      } catch {
        rejected.push({ file: entry, reason: 'invalid-json' });
        continue;
      }

      const validation = validateRegistryDescriptor(parsed, {
        rawText: readRes.text,
        fileName: entry,
      });
      if (!validation.valid) {
        rejected.push({ file: entry, reason: validation.reason });
        continue;
      }

      const desc = validation.descriptor;
      merged.set(desc.id, desc);
      registeredSet.add(desc.id);
    }
  }

  const personas = Array.from(merged.values()).sort(comparePersonas);
  const byId = Object.create(null);
  const storeFiles = Object.create(null);
  const peerOrder = [];
  for (const p of personas) {
    byId[p.id] = p;
    storeFiles[p.id] = p.storeFile;
    peerOrder.push(p.id);
  }

  const registeredIds = peerOrder.filter((id) => registeredSet.has(id));

  return {
    personasDir,
    personas,
    byId,
    peerOrder,
    storeFiles,
    registeredIds,
    rejected,
  };
}

function getDynamicStoreFiles(env = process.env) {
  return loadPersonaRegistry(env).storeFiles;
}

function getSiblingStoreFiles(selfId = 'dealmaker', env = process.env) {
  const normalizedSelf = String(selfId || 'dealmaker').toLowerCase().trim();
  const selfStore = `.${normalizedSelf}.json`;
  const registry = loadPersonaRegistry(env);
  const siblings = new Set();
  for (const [id, fileName] of Object.entries(registry.storeFiles)) {
    if (id === normalizedSelf) continue;
    if (!fileName || fileName.toLowerCase() === selfStore) continue;
    siblings.add(fileName.toLowerCase());
  }
  return siblings;
}

function detectCrewEnsemble(selfId = 'dealmaker', cwd = process.cwd(), env = process.env) {
  const normalizedSelf = String(selfId || 'dealmaker').toLowerCase().trim();
  const registry = loadPersonaRegistry(env);

  if (env && env.CREW_SOLO_PERSONA && String(env.CREW_SOLO_PERSONA).toLowerCase().trim() === normalizedSelf) {
    const selfDesc = registry.byId[normalizedSelf] || null;
    return {
      selfId: normalizedSelf,
      installedPeers: [normalizedSelf],
      peerOrder: registry.peerOrder,
      peers: selfDesc ? [selfDesc] : [],
      storeFiles: registry.storeFiles,
      isEnsemble: false,
      isEnsembleLeader: true,
      leaderId: normalizedSelf,
    };
  }

  const home = getHomeDir(env);
  const explicitClaudeDir =
    env && typeof env.CLAUDE_CONFIG_DIR === 'string' && env.CLAUDE_CONFIG_DIR.trim()
      ? path.resolve(env.CLAUDE_CONFIG_DIR.trim())
      : '';
  const defaultClaudeRoot = path.resolve(path.join(home, '.claude'));
  const claudeRoot = explicitClaudeDir || defaultClaudeRoot;
  const claudeRoots =
    claudeRoot !== defaultClaudeRoot ? [claudeRoot, defaultClaudeRoot] : [claudeRoot];
  const codexRoot = (env && env.CODEX_HOME) || path.join(home, '.codex');
  const copilotRoot = path.join(home, '.copilot');
  const grokRoot = path.join(home, '.grok');
  const piExtDir = path.join(home, '.pi', 'agent', 'extensions');
  const piSkillsDir = path.join(home, '.pi', 'agent', 'skills');
  const ompExtDir = path.join(home, '.omp', 'agent', 'extensions');
  const xdgConfig = (env && env.XDG_CONFIG_HOME) || path.join(home, '.config');
  const cursorRoot = (env && env.CURSOR_CONFIG_DIR) ? path.resolve(String(env.CURSOR_CONFIG_DIR)) : path.join(home, '.cursor');
  const detected = new Set();

  if (registry.byId[normalizedSelf] || PERSONA_ID_RE.test(normalizedSelf)) {
    detected.add(normalizedSelf);
  }

  // Every valid persona registered in $CREW_CONFIG_DIR/registry/personas/*.json is dynamically discovered
  for (const id of registry.registeredIds) {
    detected.add(id);
  }

  // Layer 2 (<1 ms) harness scoping: when running inside a known harness, scan ONLY that
  // harness's config/plugin dir (+ current workspace stores) instead of stat'ing all 8 harnesses.
  // If CREW_HARNESS is not explicitly forced and the ambient harness root doesn't exist in this
  // HOME (e.g., running cross-harness tests from inside an Antigravity/Claude shell), fall back.
  const activeHarness = detectHarness(env);
  const explicitOverride = Boolean(env && env.CREW_HARNESS && String(env.CREW_HARNESS).trim());
  const harnessRootFor = {
    claude: claudeRoot,
    codex: codexRoot,
    copilot: copilotRoot,
    grok: grokRoot,
    antigravity: path.join(home, '.gemini', 'config', 'plugins'),
    gemini: path.join(home, '.gemini', 'extensions'),
    pi: path.join(home, '.pi'),
    opencode: path.join(xdgConfig, 'opencode', 'plugins'),
    cursor: cursorRoot,
  };
  const scopedHarness =
    activeHarness &&
    SUPPORTED_ENSEMBLE_HARNESSES.includes(activeHarness) &&
    (explicitOverride ||
      (activeHarness === 'claude'
        ? claudeRoots.some((r) => fs.existsSync(r))
        : harnessRootFor[activeHarness] && fs.existsSync(harnessRootFor[activeHarness])))
      ? activeHarness
      : null;
  const shouldScan = (h) => !scopedHarness || scopedHarness === h;

  const isRealDirUnderRoot = (targetPath, rootDir) => {
    try {
      const st = assertNoSymlinksUnderRoot(targetPath, rootDir, 'Claude plugin dir');
      return Boolean(st && st.isDirectory());
    } catch {
      return false;
    }
  };

  const claudeProfiles = [];
  if (shouldScan('claude')) {
    for (const rootDir of claudeRoots) {
      try {
        const rootSt = assertNotSymlinkIfExists(rootDir, 'Claude config dir');
        if (!rootSt || !rootSt.isDirectory()) continue;
      } catch {
        continue;
      }
      let enabled = null;
      const claudeSettingsPath = path.join(rootDir, 'settings.json');
      try {
        assertNoSymlinksUnderRoot(claudeSettingsPath, rootDir, 'Claude settings.json');
        const rawSettings = readBoundedRegularFileSafe(
          claudeSettingsPath,
          DEFAULT_MAX_CONFIG_BYTES,
          'Claude settings.json'
        );
        const settings = JSON.parse(rawSettings);
        if (isPlainObject(settings) && isPlainObject(settings.enabledPlugins)) {
          enabled = settings.enabledPlugins;
        }
      } catch {
        // Ignore missing, symlinked, oversized, or malformed settings.json
      }
      claudeProfiles.push({ rootDir, enabled });
    }
  }

  let grokEntries = null;
  if (shouldScan('grok')) {
    const grokInstalledDir = path.join(grokRoot, 'installed-plugins');
    if (fs.existsSync(grokInstalledDir)) {
      try {
        grokEntries = fs.readdirSync(grokInstalledDir).map((entry) => entry.toLowerCase());
      } catch {
        grokEntries = [];
      }
    }
  }

  for (const id of registry.peerOrder) {
    if (detected.has(id)) continue;

    if (shouldScan('claude') && claudeProfiles.length > 0) {
      const activeProfile = claudeProfiles[0];
      const explicitlyDisabledInActive =
        activeProfile.rootDir === claudeRoot &&
        activeProfile.enabled &&
        activeProfile.enabled[`${id}@${id}`] === false;

      let foundInClaude = false;
      if (!explicitlyDisabledInActive) {
        for (const profile of claudeProfiles) {
          if (profile.enabled && profile.enabled[`${id}@${id}`] === true) {
            foundInClaude = true;
            break;
          }
          const hasMarketplace = isRealDirUnderRoot(
            path.join(profile.rootDir, 'plugins', 'marketplaces', id),
            profile.rootDir
          );
          const hasCache = isRealDirUnderRoot(
            path.join(profile.rootDir, 'plugins', 'cache', id),
            profile.rootDir
          );
          if ((hasMarketplace || hasCache) && (!profile.enabled || profile.enabled[`${id}@${id}`] !== false)) {
            foundInClaude = true;
            break;
          }
        }
      }
      if (foundInClaude) {
        detected.add(id);
        continue;
      }
    }
    if (shouldScan('codex') && fs.existsSync(path.join(codexRoot, 'plugins', 'cache', id))) {
      detected.add(id);
      continue;
    }
    if (
      shouldScan('copilot') &&
      (fs.existsSync(path.join(copilotRoot, 'plugins', id)) ||
        fs.existsSync(path.join(copilotRoot, 'skills', id)) ||
        fs.existsSync(path.join(copilotRoot, 'agents', `${id}.md`)) ||
        fs.existsSync(path.join(copilotRoot, 'agents', `${id}.agent.md`)))
    ) {
      detected.add(id);
      continue;
    }
    if (shouldScan('antigravity') && fs.existsSync(path.join(home, '.gemini', 'config', 'plugins', id))) {
      detected.add(id);
      continue;
    }
    if (shouldScan('gemini') && fs.existsSync(path.join(home, '.gemini', 'extensions', id))) {
      detected.add(id);
      continue;
    }
    if (shouldScan('grok') && grokEntries && grokEntries.some((entry) => entry === id || entry.startsWith(`${id}-`))) {
      detected.add(id);
      continue;
    }
    if (
      shouldScan('pi') &&
      (fs.existsSync(path.join(piExtDir, id)) ||
        fs.existsSync(path.join(piExtDir, `${id}.ts`)) ||
        fs.existsSync(path.join(piExtDir, `${id}.js`)) ||
        fs.existsSync(path.join(piExtDir, `${id}.mjs`)) ||
        fs.existsSync(path.join(piSkillsDir, id)) ||
        fs.existsSync(path.join(ompExtDir, id)))
    ) {
      detected.add(id);
      continue;
    }
    if (
      shouldScan('opencode') &&
      (fs.existsSync(path.join(xdgConfig, 'opencode', 'plugins', `${id}.mjs`)) ||
        fs.existsSync(path.join(home, '.config', 'opencode', 'plugins', `${id}.mjs`)))
    ) {
      detected.add(id);
      continue;
    }
    // Cursor IDE / CLI (.cursor/plugins/<id> & .cursor/skills/<id>)
    if (
      shouldScan('cursor') &&
      (fs.existsSync(path.join(cursorRoot, 'plugins', id)) || fs.existsSync(path.join(cursorRoot, 'skills', id)))
    ) {
      detected.add(id);
      continue;
    }

    const storeFile = registry.storeFiles[id];
    if (cwd && storeFile && fs.existsSync(path.join(cwd, storeFile))) {
      detected.add(id);
    }
  }

  const installedPeers = registry.peerOrder.filter((id) => detected.has(id));
  if (!installedPeers.includes(normalizedSelf) && detected.has(normalizedSelf)) {
    installedPeers.push(normalizedSelf);
  }
  const peers = installedPeers.map((id) => registry.byId[id]).filter(Boolean);
  const leaderId = installedPeers[0] || normalizedSelf;
  const isEnsemble = installedPeers.length >= 2;
  const isEnsembleLeader = leaderId === normalizedSelf;

  return {
    selfId: normalizedSelf,
    installedPeers,
    peerOrder: registry.peerOrder,
    peers,
    storeFiles: registry.storeFiles,
    activeHarness: scopedHarness || activeHarness || null,
    isEnsemble,
    isEnsembleLeader,
    leaderId,
  };
}

function formatEnsembleRules(rawRulesText, ensembleInfo) {
  const text = String(rawRulesText || '');
  if (!ensembleInfo || !ensembleInfo.isEnsemble) {
    return text;
  }

  const adapted = text.replace(
    /End every reply with ([^.\n]+)\./i,
    'When acting as the lead specialist for this domain (or when invoked directly via its slash command / subagent), end your reply with $1.'
  );

  if (ensembleInfo.isEnsembleLeader) {
    const allCore = ensembleInfo.installedPeers.every((id) => CORE_PERSONA_IDS.has(id));
    const banner = allCore
      ? `[13-Persona Crew Ensemble Active: ${ensembleInfo.installedPeers.join(' -> ')}]\n`
      : `[Crew Ensemble Active (${ensembleInfo.installedPeers.length} peers): ${ensembleInfo.installedPeers.join(' -> ')}]\n`;
    const header =
      banner +
      'Multiple Crew Universe personas are installed in unison on this harness. Apply every active persona\'s 3 Gates to its domain (HeadHoncho for governance/charter, RainMaker for scope/cutline/ROI, PropellerHead for DAG decomposition & root-cause invariants, NeckBeard for Safe/Fast@Load/Done implementation, Hipster for <5s UX/DX & live-glass verification, EdgeLord for hostile red-team & chaos testing, InfraSmith for IaC/SRE/FinOps, StoryTeller for positioning/proof, CloutChaser for social/community voice, UserChamp for customer success/repro, RedLine for legal/privacy/policy readiness, MeasureUp for analytics/unit economics, DealMaker for ICP-Qualified/Value-Not-Spam/Pipeline-Truth sales & ExternalMessage confirmation, plus any registered DomainCraft specialists). Use the 3-line footer of the persona that owns the primary task domain rather than stacking competing footers on one reply.\n\n';
    return header + adapted;
  }

  return adapted;
}

module.exports = {
  SUPPORTED_ENSEMBLE_HARNESSES,
  detectHarness,
  detectProviderTier,
  CREW_PIPELINE_ORDER,
  CORE_PERSONA_PRIORITIES,
  CORE_PERSONA_IDS,
  CREW_STORE_FILES,
  PERSONA_ID_RE,
  MAX_DESCRIPTOR_BYTES,
  MIN_NON_CORE_PRIORITY,
  RESERVED_PERSONA_IDS,
  resolveCrewConfigDir,
  registryPersonasDir,
  findDescriptorSensitiveViolation,
  validateRegistryDescriptor,
  loadPersonaRegistry,
  getDynamicStoreFiles,
  getSiblingStoreFiles,
  detectCrewEnsemble,
  formatEnsembleRules,
};
