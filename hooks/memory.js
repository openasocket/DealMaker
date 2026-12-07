'use strict';
// Unified Crew Universe 3-Tier Memory & Self-Improvement Engine for DealMaker (Quota Quincy).
// Rooted at $CREW_CONFIG_DIR (~/.config/crew default, overridable via CREW_CONFIG_DIR env var).
// Zero external dependencies; enforces < 4096-byte LF-only JSONL records, Hard Compliance
// Compartment Wall (commercial vs cmmc/finsec/hipaa enclaves), Memory Write Authority
// Anti-Memory-Poisoning Gate, Training-Free GRPO passive scoring, and Deviation-Driven Top-K injection.

const fs = require('fs');
const path = require('path');
const {
  DEFAULT_MAX_CONFIG_BYTES,
  isPlainObject,
  assertNotSymlinkIfExists,
  readBoundedFileIfExistsNoFollow,
  writeFileAtomic: writeFileAtomicSafe,
  appendLineNoFollow,
} = require('../lib/fs-safe');
const { crewConfigDir } = require('./lib');

const MAX_JSONL_FILE_BYTES = 2 * 1024 * 1024;
const MAX_JSONL_LINES = 10000;
const MAX_LEARNED_SKILL_SCAN = 256;

const PERSONA_ID = 'dealmaker';

const MAX_PREFERENCES = 24;
const MAX_INSIGHTS = 32;
const MAX_LEARNED_SKILLS = 16;
const MAX_DEAD_ENDS = 32;
const MAX_JSONL_LINE_BYTES = 4096;
const DIGEST_CHAR_BUDGET = 2400;
const INJECTION_CHAR_BUDGET = 6000;
const STALENESS_DAYS = 30;

const ALLOWED_COMPARTMENTS = ['commercial', 'cmmc', 'finsec', 'hipaa'];
const REGULATED_COMPARTMENTS = ['cmmc', 'finsec', 'hipaa'];
const SAFE_SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const UNTRUSTED_PAYLOAD_RE = /<\/?untrusted_(?:external_human|event|cross_effort)_data\b/i;

const BUCKET_LIMITS = {
  preferences: MAX_PREFERENCES,
  insights: MAX_INSIGHTS,
  'learned-skills': MAX_LEARNED_SKILLS,
  'dead-ends': MAX_DEAD_ENDS,
};

const GRPO_SIGNAL_DELTAS = {
  accepted: 0.06,
  replied: 0.08,
  stage_advanced: 0.1,
  won: 0.15,
  human_edited: -0.04,
  lost: -0.08,
  bounced: -0.1,
  breach: -0.2,
  vibes_prism_delta: 0,
};

// Strictly censors secrets, CRM/API tokens, emails, phones, URLs, IPv4, internal hostnames, and local paths.
const SENSITIVE_SCRUB_PATTERNS = [
  /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY-----[\s\S]{0,16384}?-----END [A-Z0-9 ]{0,40}PRIVATE KEY-----/g,
  /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY-----/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g,
  /\bsk-ant-[A-Za-z0-9_-]{16,}\b/g,
  /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/g,
  /\bnpm_[A-Za-z0-9]{20,}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\bpat-(?:na1|eu1)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
  /\b00D[A-Za-z0-9]{12,15}![A-Za-z0-9._]{20,}\b/g,
  /\bhttps?:\/\/[^\s"'<>]+/gi,
  /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g,
  /(?:\+\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\b\d{3})[\s.-]\d{3}[\s.-]\d{4}\b/g,
  /\b(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\b/g,
  /(?<![a-z0-9.-])[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.(?:internal|corp|local|lan|amazonaws\.com|svc\.cluster\.local)\b/gi,
  /(?:^|[\s"'(=])(?:\/Users\/|\/home\/|\/private\/(?:var|tmp|etc)\/)[^\s"'<>)]+/g,
  /\b[A-Za-z]:\\(?:Users|Windows|Program Files|Temp|Documents)[^\s"'<>)]*/gi,
];

function clamp(value, min, max) {
  const num = Number(value);
  if (!Number.isFinite(num)) return min;
  return Math.min(max, Math.max(min, num));
}

function round4(value) {
  return Math.round(value * 10000) / 10000;
}

function normalizeCompartment(value) {
  const v = String(value || 'commercial').trim().toLowerCase();
  if (!ALLOWED_COMPARTMENTS.includes(v)) {
    throw new Error(`Invalid compartment "${value}". Allowed: ${ALLOWED_COMPARTMENTS.join(', ')}`);
  }
  return v;
}

function validateSlug(slug, label = 'slug') {
  const s = String(slug || '').trim();
  if (!SAFE_SLUG_RE.test(s) || s.includes('..') || s.includes('/') || s.includes('\\')) {
    throw new Error(`Invalid ${label} "${slug}": must match ${SAFE_SLUG_RE}`);
  }
  return s;
}

function scrubSensitiveText(text, { preserveNewlines = false } = {}) {
  let out = String(text == null ? '' : text);
  // Strip untrusted boundary wrapper tags if any survived into a non-protected field
  out = out.replace(/<\/?untrusted_(?:external_human|event|cross_effort)_data\b[^>]*>/gi, '');
  for (const pattern of SENSITIVE_SCRUB_PATTERNS) {
    pattern.lastIndex = 0;
    out = out.replace(pattern, (match) => {
      if (/^[\s"'(=]/.test(match)) {
        return `${match[0]}[REDACTED]`;
      }
      return '[REDACTED]';
    });
  }
  out = out.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (!preserveNewlines) {
    out = out.replace(/\n+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  } else {
    out = out.trim();
  }
  return out;
}

function hasSensitiveText(text) {
  const str = String(text == null ? '' : text);
  for (const pattern of SENSITIVE_SCRUB_PATTERNS) {
    pattern.lastIndex = 0;
    if (pattern.test(str)) return true;
  }
  return false;
}

function writeFileAtomic(filePath, content) {
  const dir = path.dirname(filePath);
  assertNotSymlinkIfExists(dir, 'memory parent directory');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const normalized = String(content).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  writeFileAtomicSafe(filePath, normalized, {
    mode: 0o600,
    ensureDir: false,
    label: 'memory file',
  });
}

function appendJsonlLineSafe(filePath, line) {
  if (line.includes('\r') || line.includes('\n')) {
    throw new Error('JSONL record must be a single LF-only line without embedded CR/LF');
  }
  const withLf = `${line}\n`;
  const byteLen = Buffer.byteLength(withLf, 'utf8');
  if (byteLen >= MAX_JSONL_LINE_BYTES) {
    throw new Error(`JSONL line size ${byteLen} bytes violates strict < ${MAX_JSONL_LINE_BYTES} byte cap`);
  }
  const dir = path.dirname(filePath);
  assertNotSymlinkIfExists(dir, 'memory JSONL parent directory');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  appendLineNoFollow(filePath, withLf, {
    mode: 0o600,
    ensureDir: false,
    label: 'memory JSONL file',
  });
}

function resolveMemoryPaths(options = {}) {
  const { env = process.env, compartment, enclaveId, teamSlug } = options || {};
  const crewRoot = crewConfigDir(env);
  const rawCompartment = compartment ? normalizeCompartment(compartment) : 'commercial';
  const rawEnclave = enclaveId != null && String(enclaveId).trim() !== '' ? String(enclaveId).trim() : null;
  const isRegulated = REGULATED_COMPARTMENTS.includes(rawCompartment) || Boolean(rawEnclave);

  let resolvedEnclaveId = null;
  let resolvedCompartment = rawCompartment;
  if (isRegulated) {
    resolvedEnclaveId = validateSlug(rawEnclave || rawCompartment, 'enclaveId');
    if (resolvedCompartment === 'commercial') {
      // Infer regulated compartment from enclave prefix if caller supplied enclaveId without explicit compartment
      const prefix = REGULATED_COMPARTMENTS.find(
        (c) => resolvedEnclaveId === c || resolvedEnclaveId.startsWith(`${c}-`)
      );
      resolvedCompartment = prefix || 'cmmc';
    }
  }

  const resolvedTeamSlug = validateSlug(teamSlug || 'default', 'teamSlug');

  if (isRegulated) {
    const enclaveRoot = path.join(crewRoot, 'enclaves', resolvedEnclaveId);
    const agentDir = path.join(enclaveRoot, 'memory', 'agents', PERSONA_ID);
    const teamDir = path.join(enclaveRoot, 'team-memory');
    return {
      crewRoot,
      compartment: resolvedCompartment,
      isRegulated: true,
      enclaveId: resolvedEnclaveId,
      teamSlug: resolvedTeamSlug,
      scopeRoot: enclaveRoot,
      agentDir,
      preferencesFile: path.join(agentDir, 'preferences.jsonl'),
      insightsFile: path.join(agentDir, 'insights.jsonl'),
      learnedSkillsDir: path.join(agentDir, 'learned-skills'),
      deadEndsFile: path.join(agentDir, 'dead-ends.jsonl'),
      teamDir,
      canonTruthFile: path.join(teamDir, 'canon-truth.json'),
      causalGraphFile: path.join(teamDir, 'causal-graph.jsonl'),
      grpoFile: path.join(enclaveRoot, 'grpo-signals.jsonl'),
    };
  }

  const memoryRoot = path.join(crewRoot, 'memory');
  const agentDir = path.join(memoryRoot, 'agents', PERSONA_ID);
  const teamDir = path.join(memoryRoot, 'teams', resolvedTeamSlug);
  return {
    crewRoot,
    compartment: 'commercial',
    isRegulated: false,
    enclaveId: null,
    teamSlug: resolvedTeamSlug,
    scopeRoot: memoryRoot,
    agentDir,
    preferencesFile: path.join(agentDir, 'preferences.jsonl'),
    insightsFile: path.join(agentDir, 'insights.jsonl'),
    learnedSkillsDir: path.join(agentDir, 'learned-skills'),
    deadEndsFile: path.join(agentDir, 'dead-ends.jsonl'),
    teamDir,
    canonTruthFile: path.join(teamDir, 'canon-truth.json'),
    causalGraphFile: path.join(teamDir, 'causal-graph.jsonl'),
    grpoFile: path.join(memoryRoot, 'grpo-signals.jsonl'),
  };
}

function assertCompartmentCompatible(
  recordClassification,
  activeCompartment = 'commercial',
  recordEnclaveId = null,
  activeEnclaveId = null
) {
  const recClass = normalizeCompartment(recordClassification || 'commercial');
  const actClass = normalizeCompartment(activeCompartment || 'commercial');
  const recEnc = recordEnclaveId ? String(recordEnclaveId).trim() : null;
  const actEnc = activeEnclaveId ? String(activeEnclaveId).trim() : null;

  const recordIsRegulated = REGULATED_COMPARTMENTS.includes(recClass) || Boolean(recEnc);
  const activeIsRegulated = REGULATED_COMPARTMENTS.includes(actClass) || Boolean(actEnc);

  if (recordIsRegulated) {
    if (!activeIsRegulated) {
      throw new Error(
        `Hard Compliance Compartment Wall blocked: regulated "${recClass}" record${recEnc ? ` (${recEnc})` : ''} cannot enter commercial scope`
      );
    }
    if (REGULATED_COMPARTMENTS.includes(recClass) && actClass !== recClass) {
      throw new Error(
        `Hard Compliance Compartment Wall blocked: regulated classification "${recClass}" cannot enter "${actClass}" enclave`
      );
    }
    if (recEnc && actEnc && recEnc !== actEnc) {
      throw new Error(
        `Hard Compliance Compartment Wall blocked: enclave "${recEnc}" record cannot enter enclave "${actEnc}"`
      );
    }
    if (recEnc && !actEnc) {
      throw new Error(
        `Hard Compliance Compartment Wall blocked: enclave "${recEnc}" record requires matching active enclaveId`
      );
    }
  }

  return true;
}

function filterByCompartment(records, activeScope = {}) {
  if (!Array.isArray(records)) return [];
  const scopeObj =
    typeof activeScope === 'string'
      ? { compartment: activeScope }
      : activeScope || {};
  const activeCompartment = scopeObj.activeCompartment || scopeObj.compartment || 'commercial';
  const activeEnclaveId = scopeObj.activeEnclaveId !== undefined
    ? scopeObj.activeEnclaveId
    : (scopeObj.enclaveId || null);

  return records.filter((rec) => {
    if (!rec || typeof rec !== 'object') return false;
    const recClass = rec.classification || 'commercial';
    const recEnc = rec.enclaveId || null;
    if (rec.scope === 'enclave' && activeCompartment === 'commercial' && !activeEnclaveId) {
      return false;
    }
    try {
      assertCompartmentCompatible(recClass, activeCompartment, recEnc, activeEnclaveId);
      return true;
    } catch {
      return false;
    }
  });
}

function normalizeBucketName(bucket) {
  const b = String(bucket || '').trim().toLowerCase();
  if (b === 'learned_skills' || b === 'skills') return 'learned-skills';
  if (b === 'dead_ends' || b === 'deadends') return 'dead-ends';
  if (b === 'causal_graph') return 'causal-graph';
  if (b === 'grpo' || b === 'grpo_signals') return 'grpo-signals';
  return b;
}

function checkMemoryWriteAuthority(bucket, payload, opts = {}) {
  const normalizedBucket = normalizeBucketName(bucket);
  const protectedBucket = normalizedBucket === 'preferences' || normalizedBucket === 'learned-skills';
  if (!protectedBucket) return null;

  const rawText =
    typeof payload === 'string'
      ? payload
      : JSON.stringify(payload == null ? '' : payload);

  const trustTier = String(
    (payload && typeof payload === 'object' && payload.trustTier) ||
      (opts && opts.trustTier) ||
      ''
  )
    .trim()
    .toLowerCase();

  const source = String(
    (payload && typeof payload === 'object' && payload.source) ||
      (opts && opts.source) ||
      ''
  )
    .trim()
    .toLowerCase();

  if (UNTRUSTED_PAYLOAD_RE.test(rawText)) {
    return `Memory Write Authority blocked: untrusted payload wrapper detected; external/event data cannot directly mutate "${normalizedBucket}".`;
  }
  if (trustTier === 'untrusted') {
    return `Memory Write Authority blocked: trustTier="untrusted" cannot directly mutate "${normalizedBucket}".`;
  }
  if (
    ['external', 'untrusted', 'prospect-reply', 'webhook', 'event', 'cross-effort'].includes(source) &&
    !(opts && opts.humanVerified === true)
  ) {
    return `Memory Write Authority blocked: unverified source "${source}" cannot directly mutate "${normalizedBucket}".`;
  }

  return null;
}

function bucketFilePath(bucket, paths) {
  const b = normalizeBucketName(bucket);
  if (b === 'preferences') return paths.preferencesFile;
  if (b === 'insights') return paths.insightsFile;
  if (b === 'dead-ends') return paths.deadEndsFile;
  if (b === 'causal-graph') return paths.causalGraphFile;
  if (b === 'grpo-signals') return paths.grpoFile;
  throw new Error(`Unsupported JSONL bucket "${bucket}"`);
}

function defaultIdPrefix(bucket) {
  const b = normalizeBucketName(bucket);
  if (b === 'preferences') return 'PREF';
  if (b === 'insights') return 'INS';
  if (b === 'dead-ends') return 'DE';
  if (b === 'causal-graph') return 'EDGE';
  if (b === 'grpo-signals') return 'GRPO';
  return 'MEM';
}

function sanitizeTags(tags) {
  if (!Array.isArray(tags)) return [];
  const seen = new Set();
  const out = [];
  for (const tag of tags) {
    const clean = scrubSensitiveText(String(tag || ''))
      .toLowerCase()
      .replace(/[^a-z0-9._:-]+/g, '-')
      .replace(/^-+/, '')
      .replace(/(?<!-)-+$/, '')
      .slice(0, 48);
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
    if (out.length >= 12) break;
  }
  return out;
}

function buildUnifiedRecord(bucket, input, paths, existingCount = 0) {
  const normalizedBucket = normalizeBucketName(bucket);
  const nowIso = new Date().toISOString();
  const rec = typeof input === 'string' ? { summary: input } : Object.assign({}, input || {});

  const classification = rec.classification
    ? normalizeCompartment(rec.classification)
    : paths.compartment;
  const recordEnclaveId = rec.enclaveId !== undefined ? rec.enclaveId : paths.enclaveId;
  assertCompartmentCompatible(classification, paths.compartment, recordEnclaveId, paths.enclaveId);

  const idPrefix = defaultIdPrefix(normalizedBucket);
  const id = scrubSensitiveText(
    rec.id || `${idPrefix}-${String(existingCount + 1).padStart(2, '0')}`
  ).slice(0, 64);

  const scope =
    rec.scope ||
    (paths.isRegulated
      ? 'enclave'
      : normalizedBucket === 'causal-graph'
        ? 'team'
        : 'agent');

  const trustTier = scrubSensitiveText(rec.trustTier || 'verified-human').toLowerCase() || 'verified-human';
  const confidence = round4(clamp(rec.confidence !== undefined ? rec.confidence : 0.8, 0, 1));
  const grpoScore = round4(clamp(rec.grpoScore !== undefined ? rec.grpoScore : 0.5, 0, 1));
  const createdAtIso = rec.createdAtIso ? String(rec.createdAtIso).trim() : nowIso;
  const lastConfirmedIso = rec.lastConfirmedIso ? String(rec.lastConfirmedIso).trim() : nowIso;
  const summary = scrubSensitiveText(rec.summary || rec.title || rec.text || '');
  const tags = sanitizeTags(rec.tags);

  const envelope = {
    id,
    personaId: PERSONA_ID,
    bucket: normalizedBucket,
    scope,
    trustTier,
    classification,
    confidence,
    grpoScore,
    supersedes: rec.supersedes ? scrubSensitiveText(rec.supersedes).slice(0, 64) : null,
    createdAtIso,
    lastConfirmedIso,
    summary,
    tags,
  };

  if (paths.isRegulated || recordEnclaveId) {
    envelope.enclaveId = paths.enclaveId || recordEnclaveId;
  }
  if (rec.pinned !== undefined) envelope.pinned = Boolean(rec.pinned);

  // Optional compact bucket fields
  const optionalTextFields = [
    'context',
    'hypothesis',
    'action',
    'verifiedOutcome',
    'fromPersona',
    'toPersona',
    'relation',
    'dealId',
    'memoryId',
    'signalType',
  ];
  for (const field of optionalTextFields) {
    if (rec[field] !== undefined && rec[field] !== null && String(rec[field]).trim() !== '') {
      envelope[field] = scrubSensitiveText(rec[field]).slice(0, 512);
    }
  }
  if (rec.delta !== undefined && Number.isFinite(Number(rec.delta))) {
    envelope.delta = round4(clamp(Number(rec.delta), -1, 1));
  }

  return envelope;
}

function serializeJsonlRecord(record) {
  const clone = Object.assign({}, record);
  const fits = (obj) => {
    const str = JSON.stringify(obj);
    return !str.includes('\r') && !str.includes('\n') && Buffer.byteLength(`${str}\n`, 'utf8') < MAX_JSONL_LINE_BYTES;
  };

  if (fits(clone)) {
    return JSON.stringify(clone);
  }

  // Progressively trim optional long text fields then summary so we stay strictly < 4096 bytes.
  const trimFields = ['verifiedOutcome', 'action', 'hypothesis', 'context', 'summary'];
  for (const field of trimFields) {
    if (typeof clone[field] === 'string' && clone[field].length > 120) {
      let lo = 0;
      let hi = clone[field].length;
      const original = clone[field];
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        clone[field] = `${original.slice(0, mid)}...`;
        if (fits(clone)) {
          lo = mid;
        } else {
          hi = mid - 1;
        }
      }
      clone[field] = lo > 0 ? `${original.slice(0, lo)}...` : '';
      if (fits(clone)) return JSON.stringify(clone);
    }
  }

  if (Array.isArray(clone.tags) && clone.tags.length > 4) {
    clone.tags = clone.tags.slice(0, 4);
    if (fits(clone)) return JSON.stringify(clone);
  }

  const finalStr = JSON.stringify(clone);
  if (Buffer.byteLength(`${finalStr}\n`, 'utf8') >= MAX_JSONL_LINE_BYTES) {
    throw new Error(`Memory record "${clone.id}" exceeds strict < ${MAX_JSONL_LINE_BYTES}-byte JSONL limit`);
  }
  return finalStr;
}

function readJsonlFileRaw(filePath) {
  let raw;
  try {
    raw = readBoundedFileIfExistsNoFollow(filePath, MAX_JSONL_FILE_BYTES, 'memory JSONL file');
  } catch {
    return [];
  }
  if (raw === null) return [];
  const lines = raw.split('\n');
  const records = [];
  const lineLimit = Math.min(lines.length, MAX_JSONL_LINES);
  for (let i = 0; i < lineLimit; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object') {
        records.push(parsed);
      }
    } catch {
      // Skip malformed lines defensively
    }
  }
  return records;
}

function writeJsonlFileAtomic(filePath, records) {
  const lines = records.map((rec) => serializeJsonlRecord(rec));
  const payload = lines.length > 0 ? `${lines.join('\n')}\n` : '';
  writeFileAtomic(filePath, payload);
}

function readBucket(bucket, opts = {}) {
  const normalizedBucket = normalizeBucketName(bucket);
  if (normalizedBucket === 'learned-skills') {
    return readLearnedSkills(opts);
  }
  const paths = resolveMemoryPaths(opts);
  const filePath = bucketFilePath(normalizedBucket, paths);
  const raw = readJsonlFileRaw(filePath);
  return filterByCompartment(raw, {
    compartment: paths.compartment,
    enclaveId: paths.enclaveId,
  });
}

function evictToCap(records, limit) {
  if (!limit || records.length <= limit) return records;
  const indexed = records.map((rec, idx) => ({ rec, idx }));
  // Sort ascending by eviction priority: unpinned first, lower score first, older lastConfirmedIso first
  const candidates = indexed.slice().sort((a, b) => {
    const pinA = a.rec.pinned ? 1 : 0;
    const pinB = b.rec.pinned ? 1 : 0;
    if (pinA !== pinB) return pinA - pinB;
    const scoreA = (Number(a.rec.grpoScore) || 0.5) * 0.5 + (Number(a.rec.confidence) || 0.5) * 0.5;
    const scoreB = (Number(b.rec.grpoScore) || 0.5) * 0.5 + (Number(b.rec.confidence) || 0.5) * 0.5;
    if (scoreA !== scoreB) return scoreA - scoreB;
    const timeA = Date.parse(a.rec.lastConfirmedIso || a.rec.createdAtIso || 0) || 0;
    const timeB = Date.parse(b.rec.lastConfirmedIso || b.rec.createdAtIso || 0) || 0;
    if (timeA !== timeB) return timeA - timeB;
    return a.idx - b.idx;
  });

  const dropCount = records.length - limit;
  const dropIndices = new Set(candidates.slice(0, dropCount).map((c) => c.idx));
  return records.filter((_, idx) => !dropIndices.has(idx));
}

function appendBucketRecord(bucket, recordInput, opts = {}) {
  const normalizedBucket = normalizeBucketName(bucket);
  if (normalizedBucket === 'learned-skills') {
    const slug = (recordInput && (recordInput.slug || recordInput.id)) || 'skill-checklist';
    return writeLearnedSkillMd(slug, recordInput, opts);
  }

  const blockReason = checkMemoryWriteAuthority(normalizedBucket, recordInput, opts);
  if (blockReason) {
    throw new Error(blockReason);
  }

  const paths = resolveMemoryPaths(opts);
  const filePath = bucketFilePath(normalizedBucket, paths);
  const existing = readBucket(normalizedBucket, opts);

  const envelope = buildUnifiedRecord(normalizedBucket, recordInput, paths, existing.length);
  const limit = BUCKET_LIMITS[normalizedBucket] || 0;

  // Deduplicate by matching id or identical normalized summary
  const normSummary = envelope.summary.toLowerCase();
  const matchIdx = existing.findIndex(
    (item) =>
      item.id === envelope.id ||
      (normSummary && String(item.summary || '').toLowerCase() === normSummary)
  );

  let updatedList;
  let needsRewrite = false;
  let finalRecord = envelope;

  if (matchIdx >= 0) {
    const prev = existing[matchIdx];
    finalRecord = Object.assign({}, prev, envelope, {
      id: prev.id,
      createdAtIso: prev.createdAtIso || envelope.createdAtIso,
      lastConfirmedIso: envelope.lastConfirmedIso,
      pinned: envelope.pinned !== undefined ? envelope.pinned : Boolean(prev.pinned),
      confidence: round4(Math.max(Number(prev.confidence) || 0, Number(envelope.confidence) || 0)),
      grpoScore: round4(
        recordInput && recordInput.grpoScore !== undefined
          ? envelope.grpoScore
          : Number(prev.grpoScore) || envelope.grpoScore
      ),
      tags: Array.from(new Set([...(prev.tags || []), ...(envelope.tags || [])])).slice(0, 12),
    });
    updatedList = existing.slice();
    updatedList[matchIdx] = finalRecord;
    needsRewrite = true;
  } else {
    updatedList = existing.slice();
    if (envelope.supersedes) {
      const supIdx = updatedList.findIndex((item) => item.id === envelope.supersedes);
      if (supIdx >= 0) {
        updatedList.splice(supIdx, 1);
        needsRewrite = true;
      }
    }
    updatedList.push(finalRecord);
  }

  if (limit > 0 && updatedList.length > limit) {
    updatedList = evictToCap(updatedList, limit);
    needsRewrite = true;
  }

  if (needsRewrite) {
    writeJsonlFileAtomic(filePath, updatedList);
  } else {
    const line = serializeJsonlRecord(finalRecord);
    appendJsonlLineSafe(filePath, line);
  }

  return finalRecord;
}

function parseFrontmatterMd(rawText, slug, filePath) {
  const normalized = String(rawText || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const meta = {};
  let body = normalized.trim();
  let fmBlock = null;
  if (normalized.startsWith('---\n')) {
    const closeIdx = normalized.indexOf('\n---', 4);
    if (closeIdx >= 0) {
      const afterClose = closeIdx + 4;
      if (afterClose === normalized.length || normalized[afterClose] === '\n') {
        fmBlock = normalized.slice(4, closeIdx);
        body = normalized.slice(afterClose === normalized.length ? afterClose : afterClose + 1).trim();
      }
    }
  }
  if (fmBlock !== null) {
    const fmLines = fmBlock.split('\n');
    for (const line of fmLines) {
      const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
      if (!kv) continue;
      const key = kv[1].trim();
      const val = kv[2].trim();
      if (val === 'true') meta[key] = true;
      else if (val === 'false') meta[key] = false;
      else if (val === 'null' || val === '') meta[key] = null;
      else if (val.startsWith('[') && val.endsWith(']')) {
        meta[key] = val
          .slice(1, -1)
          .split(',')
          .map((s) => s.trim().replace(/^["']|["']$/g, ''))
          .filter(Boolean);
      } else if (/^-?\d+(?:\.\d+)?$/.test(val)) {
        meta[key] = Number(val);
      } else {
        meta[key] = val.replace(/^["']|["']$/g, '');
      }
    }
  }

  const headingMatch = body.match(/^#\s+(.+)$/m);
  const title = meta.title || (headingMatch ? headingMatch[1].trim() : slug);
  const firstContentLine = body
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith('#'));

  return {
    id: slug,
    slug,
    personaId: PERSONA_ID,
    bucket: 'learned-skills',
    scope: meta.scope || (meta.enclaveId ? 'enclave' : 'agent'),
    trustTier: meta.trustTier || 'verified-human',
    classification: meta.classification || 'commercial',
    enclaveId: meta.enclaveId || null,
    confidence: round4(clamp(meta.confidence !== undefined ? meta.confidence : 0.85, 0, 1)),
    grpoScore: round4(clamp(meta.grpoScore !== undefined ? meta.grpoScore : 0.6, 0, 1)),
    pinned: Boolean(meta.pinned),
    supersedes: meta.supersedes || null,
    createdAtIso: meta.createdAtIso || new Date(0).toISOString(),
    lastConfirmedIso: meta.lastConfirmedIso || meta.createdAtIso || new Date(0).toISOString(),
    title,
    summary: meta.summary || firstContentLine || title,
    tags: Array.isArray(meta.tags) ? meta.tags : [],
    body,
    filePath,
  };
}

function writeLearnedSkillMd(slug, contentOrSkill, opts = {}) {
  const safeSlug = validateSlug(slug, 'learned-skill slug');
  const blockReason = checkMemoryWriteAuthority('learned-skills', contentOrSkill, opts);
  if (blockReason) {
    throw new Error(blockReason);
  }

  const paths = resolveMemoryPaths(opts);
  const input =
    typeof contentOrSkill === 'string'
      ? { body: contentOrSkill, summary: contentOrSkill.split('\n')[0] || safeSlug }
      : Object.assign({}, contentOrSkill || {});

  const classification = input.classification
    ? normalizeCompartment(input.classification)
    : paths.compartment;
  const recordEnclaveId = input.enclaveId !== undefined ? input.enclaveId : paths.enclaveId;
  assertCompartmentCompatible(classification, paths.compartment, recordEnclaveId, paths.enclaveId);

  const targetFile = path.join(paths.learnedSkillsDir, `${safeSlug}.md`);
  const existingSkills = readLearnedSkills(opts);
  const alreadyExists = existingSkills.some((s) => s.slug === safeSlug);

  if (!alreadyExists && existingSkills.length >= MAX_LEARNED_SKILLS) {
    // Evict oldest unpinned learned skill to stay strictly <= MAX_LEARNED_SKILLS
    const sorted = existingSkills.slice().sort((a, b) => {
      const pinA = a.pinned ? 1 : 0;
      const pinB = b.pinned ? 1 : 0;
      if (pinA !== pinB) return pinA - pinB;
      const scoreA = (Number(a.grpoScore) || 0.5) * 0.5 + (Number(a.confidence) || 0.5) * 0.5;
      const scoreB = (Number(b.grpoScore) || 0.5) * 0.5 + (Number(b.confidence) || 0.5) * 0.5;
      if (scoreA !== scoreB) return scoreA - scoreB;
      return (Date.parse(a.lastConfirmedIso || 0) || 0) - (Date.parse(b.lastConfirmedIso || 0) || 0);
    });
    const toRemove = sorted.slice(0, existingSkills.length - MAX_LEARNED_SKILLS + 1);
    for (const victim of toRemove) {
      try {
        fs.unlinkSync(victim.filePath);
      } catch {
        // Ignore if already removed
      }
    }
  }

  const nowIso = new Date().toISOString();
  const prev = existingSkills.find((s) => s.slug === safeSlug);
  const title = scrubSensitiveText(input.title || (prev && prev.title) || safeSlug);
  const rawBody = input.body !== undefined ? input.body : input.checklist || input.summary || '';
  const body = scrubSensitiveText(rawBody, { preserveNewlines: true });
  const summary = scrubSensitiveText(
    input.summary || body.split('\n').find((l) => l.trim() && !l.trim().startsWith('#')) || title
  ).slice(0, 280);
  const tags = sanitizeTags(input.tags !== undefined ? input.tags : (prev && prev.tags) || []);
  const confidence = round4(
    clamp(input.confidence !== undefined ? input.confidence : (prev ? prev.confidence : 0.85), 0, 1)
  );
  const grpoScore = round4(
    clamp(input.grpoScore !== undefined ? input.grpoScore : (prev ? prev.grpoScore : 0.6), 0, 1)
  );
  const pinned = input.pinned !== undefined ? Boolean(input.pinned) : Boolean(prev && prev.pinned);
  const trustTier = scrubSensitiveText(input.trustTier || (prev && prev.trustTier) || 'verified-human').toLowerCase();
  const createdAtIso = (prev && prev.createdAtIso) || input.createdAtIso || nowIso;
  const lastConfirmedIso = input.lastConfirmedIso || nowIso;
  const scope = paths.isRegulated ? 'enclave' : 'agent';

  const bodySection = body.startsWith('#') ? body : `# ${title}\n\n${body}`;
  const md = [
    '---',
    `slug: ${safeSlug}`,
    `personaId: ${PERSONA_ID}`,
    'bucket: learned-skills',
    `scope: ${scope}`,
    `trustTier: ${trustTier}`,
    `classification: ${classification}`,
    `enclaveId: ${paths.enclaveId || 'null'}`,
    `confidence: ${confidence}`,
    `grpoScore: ${grpoScore}`,
    `pinned: ${pinned}`,
    `createdAtIso: ${createdAtIso}`,
    `lastConfirmedIso: ${lastConfirmedIso}`,
    `summary: "${summary.replace(/"/g, '\\"')}"`,
    `tags: [${tags.join(', ')}]`,
    '---',
    '',
    bodySection,
    '',
  ].join('\n');

  writeFileAtomic(targetFile, md);
  return parseFrontmatterMd(md, safeSlug, targetFile);
}

function readLearnedSkills(opts = {}) {
  const paths = resolveMemoryPaths(opts);
  let dirStat;
  try {
    dirStat = assertNotSymlinkIfExists(paths.learnedSkillsDir, 'learned-skills directory');
  } catch {
    return [];
  }
  if (!dirStat || !dirStat.isDirectory()) return [];
  let entries = [];
  try {
    entries = fs.readdirSync(paths.learnedSkillsDir).sort();
  } catch {
    return [];
  }
  const skills = [];
  let scanned = 0;
  for (const name of entries) {
    if (!name.endsWith('.md')) continue;
    scanned += 1;
    if (scanned > MAX_LEARNED_SKILL_SCAN) break;
    const slug = name.slice(0, -3);
    if (!SAFE_SLUG_RE.test(slug)) continue;
    const filePath = path.join(paths.learnedSkillsDir, name);
    try {
      const raw = readBoundedFileIfExistsNoFollow(
        filePath,
        DEFAULT_MAX_CONFIG_BYTES,
        'learned skill'
      );
      if (raw !== null) {
        skills.push(parseFrontmatterMd(raw, slug, filePath));
      }
    } catch {
      // Ignore unreadable, symlinked, or oversized skill files
    }
  }
  return filterByCompartment(skills, {
    compartment: paths.compartment,
    enclaveId: paths.enclaveId,
  });
}

function readTeamCanonTruth(opts = {}) {
  const paths = resolveMemoryPaths(opts);
  try {
    const raw = readBoundedFileIfExistsNoFollow(
      paths.canonTruthFile,
      DEFAULT_MAX_CONFIG_BYTES,
      'team canon truth'
    );
    if (raw === null) return {};
    const parsed = JSON.parse(raw);
    if (!isPlainObject(parsed)) return {};
    assertCompartmentCompatible(
      parsed.classification || paths.compartment,
      paths.compartment,
      parsed.enclaveId || null,
      paths.enclaveId
    );
    return parsed;
  } catch (err) {
    if (String(err && err.message).includes('Hard Compliance Compartment Wall')) {
      throw err;
    }
    return {};
  }
}

function writeTeamCanonTruth(truth, opts = {}) {
  const paths = resolveMemoryPaths(opts);
  const input = Object.assign({}, truth || {});
  const classification = input.classification
    ? normalizeCompartment(input.classification)
    : paths.compartment;
  const enclaveId = input.enclaveId !== undefined ? input.enclaveId : paths.enclaveId;
  assertCompartmentCompatible(classification, paths.compartment, enclaveId, paths.enclaveId);

  const sanitized = Object.assign({}, input, {
    classification,
    enclaveId: paths.enclaveId,
    teamSlug: paths.teamSlug,
    updatedAtIso: new Date().toISOString(),
  });
  writeFileAtomic(paths.canonTruthFile, `${JSON.stringify(sanitized, null, 2)}\n`);
  return sanitized;
}

function appendCausalGraphEdge(edge, opts = {}) {
  const paths = resolveMemoryPaths(opts);
  const existing = readBucket('causal-graph', opts);
  const envelope = buildUnifiedRecord(
    'causal-graph',
    Object.assign(
      {
        scope: paths.isRegulated ? 'enclave' : 'team',
        trustTier: 'crew-verified',
        fromPersona: PERSONA_ID,
      },
      edge || {}
    ),
    paths,
    existing.length
  );
  const line = serializeJsonlRecord(envelope);
  appendJsonlLineSafe(paths.causalGraphFile, line);
  return envelope;
}

function readCausalGraph(opts = {}) {
  return readBucket('causal-graph', opts);
}

function readGrpoSignals(opts = {}) {
  return readBucket('grpo-signals', opts);
}

function updateMemoryGrpoScore(memoryId, delta, opts = {}) {
  if (!memoryId) return null;
  const paths = resolveMemoryPaths(opts);

  // Search JSONL buckets
  const jsonlBuckets = ['preferences', 'insights', 'dead-ends'];
  for (const bucket of jsonlBuckets) {
    const records = readBucket(bucket, opts);
    const idx = records.findIndex((r) => r.id === memoryId);
    if (idx >= 0) {
      const current = Number(records[idx].grpoScore);
      const base = Number.isFinite(current) ? current : 0.5;
      const nextScore = round4(clamp(base + delta, 0, 1));
      records[idx] = Object.assign({}, records[idx], {
        grpoScore: nextScore,
        lastConfirmedIso: delta > 0 ? new Date().toISOString() : records[idx].lastConfirmedIso,
      });
      writeJsonlFileAtomic(bucketFilePath(bucket, paths), records);
      return records[idx];
    }
  }

  // Search learned-skills
  const skills = readLearnedSkills(opts);
  const skill = skills.find((s) => s.slug === memoryId || s.id === memoryId);
  if (skill) {
    const base = Number.isFinite(Number(skill.grpoScore)) ? Number(skill.grpoScore) : 0.6;
    const nextScore = round4(clamp(base + delta, 0, 1));
    return writeLearnedSkillMd(
      skill.slug,
      Object.assign({}, skill, {
        grpoScore: nextScore,
        lastConfirmedIso: delta > 0 ? new Date().toISOString() : skill.lastConfirmedIso,
      }),
      opts
    );
  }

  return null;
}

function recordGrpoSignal(signal, opts = {}) {
  const paths = resolveMemoryPaths(opts);
  const input = typeof signal === 'string' ? { signalType: signal } : Object.assign({}, signal || {});
  const signalType = String(input.signalType || input.type || 'accepted').trim().toLowerCase();
  const defaultDelta = Object.prototype.hasOwnProperty.call(GRPO_SIGNAL_DELTAS, signalType)
    ? GRPO_SIGNAL_DELTAS[signalType]
    : 0;
  const delta = round4(
    clamp(input.delta !== undefined ? Number(input.delta) : defaultDelta, -0.5, 0.5)
  );

  const updatedMemory = input.memoryId
    ? updateMemoryGrpoScore(input.memoryId, delta, opts)
    : null;

  const grpoScore = updatedMemory
    ? updatedMemory.grpoScore
    : round4(clamp((input.baseScore !== undefined ? Number(input.baseScore) : 0.5) + delta, 0, 1));

  const existingSignals = readGrpoSignals(opts);
  const envelope = buildUnifiedRecord(
    'grpo-signals',
    {
      id: input.id || `GRPO-${String(existingSignals.length + 1).padStart(3, '0')}`,
      scope: paths.isRegulated ? 'enclave' : 'agent',
      trustTier: 'system-observed',
      classification: input.classification || paths.compartment,
      enclaveId: input.enclaveId !== undefined ? input.enclaveId : paths.enclaveId,
      confidence: input.confidence !== undefined ? input.confidence : 0.9,
      grpoScore,
      summary:
        input.summary ||
        `GRPO signal ${signalType} (${delta >= 0 ? '+' : ''}${delta})${input.memoryId ? ` on ${input.memoryId}` : ''}`,
      tags: Array.isArray(input.tags) ? input.tags : ['grpo', signalType],
      memoryId: input.memoryId || undefined,
      signalType,
      delta,
    },
    paths,
    existingSignals.length
  );

  const line = serializeJsonlRecord(envelope);
  appendJsonlLineSafe(paths.grpoFile, line);
  return {
    signalRecord: envelope,
    updatedMemory,
    grpoScore,
  };
}

function applyStalenessDecay(recordsOrOpts, opts = {}) {
  const isArrayInput = Array.isArray(recordsOrOpts);
  const config = isArrayInput ? opts || {} : recordsOrOpts || {};
  const nowMs =
    config.nowMs !== undefined
      ? Number(config.nowMs)
      : config.now
        ? Date.parse(config.now)
        : Date.now();
  const maxAgeDays = Number(config.maxAgeDays) > 0 ? Number(config.maxAgeDays) : STALENESS_DAYS;
  const decayStep = Number(config.decayStep) > 0 ? Number(config.decayStep) : 0.1;
  const minConfidence = config.minConfidence !== undefined ? Number(config.minConfidence) : 0.2;
  const msPerPeriod = maxAgeDays * 24 * 60 * 60 * 1000;

  const decayRecord = (rec) => {
    if (!rec || typeof rec !== 'object' || rec.pinned === true) return { rec, changed: false };
    const ts = Date.parse(rec.lastConfirmedIso || rec.createdAtIso || '');
    if (!Number.isFinite(ts)) return { rec, changed: false };
    const ageMs = nowMs - ts;
    if (ageMs <= msPerPeriod) return { rec, changed: false };
    const periods = Math.floor(ageMs / msPerPeriod);
    const current = Number.isFinite(Number(rec.confidence)) ? Number(rec.confidence) : 0.8;
    const decayed = round4(Math.max(minConfidence, current - decayStep * periods));
    if (decayed >= current) return { rec, changed: false };
    return { rec: Object.assign({}, rec, { confidence: decayed }), changed: true };
  };

  if (isArrayInput) {
    return recordsOrOpts.map((rec) => decayRecord(rec).rec);
  }

  const paths = resolveMemoryPaths(config);
  const existing = readBucket('preferences', config);
  let decayedCount = 0;
  const updated = existing.map((rec) => {
    const res = decayRecord(rec);
    if (res.changed) decayedCount += 1;
    return res.rec;
  });

  if (decayedCount > 0 && !config.dryRun) {
    writeJsonlFileAtomic(paths.preferencesFile, updated);
  }
  return { decayedCount, records: updated };
}

function tokenizeQuery(text) {
  return String(text || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((tok) => tok.length >= 2);
}

function selectRelevantMemories(options = {}) {
  const {
    queryContext = '',
    activeCompartment,
    compartment,
    enclaveId = null,
    teamSlug = 'default',
    env = process.env,
    maxChars = INJECTION_CHAR_BUDGET,
    topK = 12,
    nowMs = Date.now(),
  } = options || {};

  const resolvedCompartment = activeCompartment || compartment || 'commercial';
  const scopeOpts = { env, compartment: resolvedCompartment, enclaveId, teamSlug };
  const paths = resolveMemoryPaths(scopeOpts);

  const prefs = applyStalenessDecay(readBucket('preferences', scopeOpts), { nowMs });
  const insights = readBucket('insights', scopeOpts);
  const skills = readLearnedSkills(scopeOpts);
  const deadEnds = readBucket('dead-ends', scopeOpts);

  const all = filterByCompartment([...prefs, ...insights, ...skills, ...deadEnds], {
    compartment: paths.compartment,
    enclaveId: paths.enclaveId,
  });

  const queryTokens = new Set(tokenizeQuery(queryContext));
  const scored = all.map((rec) => {
    const haystack = [
      rec.summary,
      rec.title,
      rec.context,
      rec.hypothesis,
      rec.action,
      rec.verifiedOutcome,
      ...(Array.isArray(rec.tags) ? rec.tags : []),
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();

    let matchHits = 0;
    if (queryTokens.size > 0) {
      const recTokens = new Set(tokenizeQuery(haystack));
      for (const tok of queryTokens) {
        if (recTokens.has(tok) || haystack.includes(tok)) matchHits += 1;
      }
    }
    const overlapRatio = queryTokens.size > 0 ? matchHits / queryTokens.size : 0;
    const grpo = clamp(rec.grpoScore !== undefined ? rec.grpoScore : 0.5, 0, 1);
    const conf = clamp(rec.confidence !== undefined ? rec.confidence : 0.7, 0, 1);
    const pinBonus = rec.pinned ? 0.5 : 0;
    const score = round4(overlapRatio * 2.0 + grpo * 0.9 + conf * 0.4 + pinBonus);
    return { rec, score, matchHits };
  });

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const pinDiff = (b.rec.pinned ? 1 : 0) - (a.rec.pinned ? 1 : 0);
    if (pinDiff !== 0) return pinDiff;
    return (Number(b.rec.grpoScore) || 0) - (Number(a.rec.grpoScore) || 0);
  });

  const budget = Math.min(Number(maxChars) || INJECTION_CHAR_BUDGET, INJECTION_CHAR_BUDGET);
  const header = `DealMaker 3-Tier Memory [${paths.compartment}${paths.enclaveId ? `:${paths.enclaveId}` : ''}]:\n`;
  let text = header;
  const selected = [];

  for (const entry of scored) {
    if (selected.length >= topK) break;
    const r = entry.rec;
    const pinTag = r.pinned ? ' [PIN]' : '';
    const tagStr = Array.isArray(r.tags) && r.tags.length > 0 ? ` {${r.tags.slice(0, 4).join(',')}}` : '';
    const line = `- [${r.bucket}/${r.id}]${pinTag} (grpo=${r.grpoScore}, conf=${r.confidence})${tagStr}: ${r.summary}\n`;
    if (text.length + line.length > budget) {
      if (selected.length === 0) {
        const remaining = budget - text.length - 4;
        if (remaining > 20) {
          text += `${line.slice(0, remaining)}...\n`;
          selected.push(r);
        }
      }
      break;
    }
    text += line;
    selected.push(r);
  }

  if (selected.length === 0) {
    text = `${header}- (no active memories in this scope)\n`.slice(0, budget);
  } else {
    text = text.slice(0, budget);
  }

  return {
    compartment: paths.compartment,
    enclaveId: paths.enclaveId,
    items: selected,
    text: text.trimEnd(),
    charCount: text.trimEnd().length,
  };
}

function formatMemoryDigest(input, maxChars = DIGEST_CHAR_BUDGET) {
  const budget = Math.min(Number(maxChars) || DIGEST_CHAR_BUDGET, DIGEST_CHAR_BUDGET);
  let snapshot;
  if (input && input.records && input.counts) {
    snapshot = input;
  } else {
    snapshot = inspectMemory(input || {});
  }

  const scopeLabel = `${snapshot.compartment}${snapshot.enclaveId ? `:${snapshot.enclaveId}` : ''}`;
  const lines = [
    `DealMaker Memory Digest [${scopeLabel}] — prefs:${snapshot.counts.preferences}/${MAX_PREFERENCES}, insights:${snapshot.counts.insights}/${MAX_INSIGHTS}, skills:${snapshot.counts['learned-skills']}/${MAX_LEARNED_SKILLS}, dead-ends:${snapshot.counts['dead-ends']}/${MAX_DEAD_ENDS}, grpo:${snapshot.counts['grpo-signals']}`,
  ];

  const appendBucketLines = (label, items, maxShow) => {
    if (!items || items.length === 0) return;
    lines.push(`${label}:`);
    for (const item of items.slice(0, maxShow)) {
      const pin = item.pinned ? ' [PIN]' : '';
      lines.push(`- ${item.id}${pin} (grpo=${item.grpoScore}, conf=${item.confidence}): ${item.summary}`);
    }
  };

  appendBucketLines('Preferences', snapshot.records.preferences, 6);
  appendBucketLines('Insights', snapshot.records.insights, 6);
  appendBucketLines('Learned Skills', snapshot.records['learned-skills'], 4);
  appendBucketLines('Dead Ends', snapshot.records['dead-ends'], 4);

  let out = '';
  for (const line of lines) {
    const next = out ? `${out}\n${line}` : line;
    if (next.length > budget) break;
    out = next;
  }
  return out.slice(0, budget);
}

function inspectMemory(opts = {}) {
  const paths = resolveMemoryPaths(opts);
  const preferences = readBucket('preferences', opts);
  const insights = readBucket('insights', opts);
  const learnedSkills = readLearnedSkills(opts);
  const deadEnds = readBucket('dead-ends', opts);
  const grpoSignals = readGrpoSignals(opts);
  const causalGraph = readCausalGraph(opts);
  const canonTruth = readTeamCanonTruth(opts);

  const result = {
    compartment: paths.compartment,
    enclaveId: paths.enclaveId,
    teamSlug: paths.teamSlug,
    paths,
    counts: {
      preferences: preferences.length,
      insights: insights.length,
      'learned-skills': learnedSkills.length,
      'dead-ends': deadEnds.length,
      'grpo-signals': grpoSignals.length,
      'causal-graph': causalGraph.length,
    },
    records: {
      preferences,
      insights,
      'learned-skills': learnedSkills,
      'dead-ends': deadEnds,
    },
    canonTruth,
  };
  result.digest = formatMemoryDigest(result, DIGEST_CHAR_BUDGET);
  return result;
}

function setPinState(id, pinned, opts = {}) {
  const targetId = String(id || '').trim();
  if (!targetId) return { ok: false, error: 'Missing memory id' };
  const paths = resolveMemoryPaths(opts);

  for (const bucket of ['preferences', 'insights', 'dead-ends']) {
    const records = readBucket(bucket, opts);
    const idx = records.findIndex((r) => r.id === targetId);
    if (idx >= 0) {
      records[idx] = Object.assign({}, records[idx], {
        pinned: Boolean(pinned),
        lastConfirmedIso: pinned ? new Date().toISOString() : records[idx].lastConfirmedIso,
      });
      writeJsonlFileAtomic(bucketFilePath(bucket, paths), records);
      return { ok: true, id: targetId, bucket, record: records[idx] };
    }
  }

  const skills = readLearnedSkills(opts);
  const skill = skills.find((s) => s.slug === targetId || s.id === targetId);
  if (skill) {
    const updated = writeLearnedSkillMd(
      skill.slug,
      Object.assign({}, skill, { pinned: Boolean(pinned) }),
      opts
    );
    return { ok: true, id: targetId, bucket: 'learned-skills', record: updated };
  }

  return { ok: false, id: targetId, error: `Memory record "${targetId}" not found` };
}

function pinMemory(id, opts = {}) {
  return setPinState(id, true, opts);
}

function unpinMemory(id, opts = {}) {
  return setPinState(id, false, opts);
}

function editMemory(id, newSummary, opts = {}) {
  const targetId = String(id || '').trim();
  if (!targetId) return { ok: false, error: 'Missing memory id' };
  if (!newSummary || !String(newSummary).trim()) {
    return { ok: false, id: targetId, error: 'Missing updated summary text' };
  }
  const paths = resolveMemoryPaths(opts);

  for (const bucket of ['preferences', 'insights', 'dead-ends']) {
    const records = readBucket(bucket, opts);
    const idx = records.findIndex((r) => r.id === targetId);
    if (idx >= 0) {
      const blockReason = checkMemoryWriteAuthority(bucket, newSummary, opts);
      if (blockReason) {
        return { ok: false, id: targetId, bucket, error: blockReason };
      }
      records[idx] = Object.assign({}, records[idx], {
        summary: scrubSensitiveText(newSummary),
        lastConfirmedIso: new Date().toISOString(),
      });
      writeJsonlFileAtomic(bucketFilePath(bucket, paths), records);
      return { ok: true, id: targetId, bucket, record: records[idx] };
    }
  }

  const skills = readLearnedSkills(opts);
  const skill = skills.find((s) => s.slug === targetId || s.id === targetId);
  if (skill) {
    const blockReason = checkMemoryWriteAuthority('learned-skills', newSummary, opts);
    if (blockReason) {
      return { ok: false, id: targetId, bucket: 'learned-skills', error: blockReason };
    }
    const updated = writeLearnedSkillMd(
      skill.slug,
      Object.assign({}, skill, {
        summary: scrubSensitiveText(newSummary),
        body: scrubSensitiveText(newSummary, { preserveNewlines: true }),
        lastConfirmedIso: new Date().toISOString(),
      }),
      opts
    );
    return { ok: true, id: targetId, bucket: 'learned-skills', record: updated };
  }

  return { ok: false, id: targetId, error: `Memory record "${targetId}" not found` };
}

function forgetMemory(id, opts = {}) {
  const targetId = String(id || '').trim();
  if (!targetId) return { ok: false, error: 'Missing memory id' };
  const paths = resolveMemoryPaths(opts);

  for (const bucket of ['preferences', 'insights', 'dead-ends']) {
    const records = readBucket(bucket, opts);
    const idx = records.findIndex((r) => r.id === targetId);
    if (idx >= 0) {
      const [removed] = records.splice(idx, 1);
      writeJsonlFileAtomic(bucketFilePath(bucket, paths), records);
      return { ok: true, id: targetId, bucket, removed };
    }
  }

  const skills = readLearnedSkills(opts);
  const skill = skills.find((s) => s.slug === targetId || s.id === targetId);
  if (skill) {
    try {
      fs.unlinkSync(skill.filePath);
    } catch {
      // Already removed
    }
    return { ok: true, id: targetId, bucket: 'learned-skills', removed: skill };
  }

  return { ok: false, id: targetId, error: `Memory record "${targetId}" not found` };
}

function resetMemory(bucketOrAll = 'all', opts = {}) {
  const paths = resolveMemoryPaths(opts);
  const target = normalizeBucketName(bucketOrAll || 'all');
  const cleared = [];

  const clearFile = (filePath, name) => {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
      cleared.push(name);
    }
  };

  const clearSkillsDir = () => {
    if (fs.existsSync(paths.learnedSkillsDir)) {
      for (const entry of fs.readdirSync(paths.learnedSkillsDir)) {
        if (entry.endsWith('.md')) {
          fs.unlinkSync(path.join(paths.learnedSkillsDir, entry));
        }
      }
      cleared.push('learned-skills');
    }
  };

  if (target === 'all') {
    clearFile(paths.preferencesFile, 'preferences');
    clearFile(paths.insightsFile, 'insights');
    clearFile(paths.deadEndsFile, 'dead-ends');
    clearSkillsDir();
  } else if (target === 'preferences') {
    clearFile(paths.preferencesFile, 'preferences');
  } else if (target === 'insights') {
    clearFile(paths.insightsFile, 'insights');
  } else if (target === 'dead-ends') {
    clearFile(paths.deadEndsFile, 'dead-ends');
  } else if (target === 'learned-skills') {
    clearSkillsDir();
  } else if (target === 'grpo-signals') {
    clearFile(paths.grpoFile, 'grpo-signals');
  } else if (target === 'causal-graph') {
    clearFile(paths.causalGraphFile, 'causal-graph');
  } else {
    return { ok: false, cleared: [], error: `Unknown memory bucket "${bucketOrAll}"` };
  }

  return { ok: true, compartment: paths.compartment, enclaveId: paths.enclaveId, cleared };
}

function handleMemoryAction(action = 'inspect', args = {}, opts = {}) {
  const verb = String(action || 'inspect').trim().toLowerCase();
  const payload = typeof args === 'string' ? { id: args, bucket: args } : args || {};
  if (verb === 'inspect' || verb === 'list') {
    const res = inspectMemory(opts);
    return Object.assign({ ok: true, action: verb }, res);
  }
  if (verb === 'pin') {
    return Object.assign({ action: 'pin' }, pinMemory(payload.id, opts));
  }
  if (verb === 'unpin') {
    return Object.assign({ action: 'unpin' }, unpinMemory(payload.id, opts));
  }
  if (verb === 'edit') {
    return Object.assign({ action: 'edit' }, editMemory(payload.id, payload.summary || payload.text, opts));
  }
  if (verb === 'forget' || verb === 'delete' || verb === 'rm') {
    return Object.assign({ action: 'forget' }, forgetMemory(payload.id, opts));
  }
  if (verb === 'reset') {
    return Object.assign({ action: 'reset' }, resetMemory(payload.bucket || 'all', opts));
  }
  return { ok: false, action: verb, error: `Unknown memory action "${action}". Use inspect|pin|unpin|edit|forget|reset.` };
}

module.exports = {
  PERSONA_ID,
  MAX_PREFERENCES,
  MAX_INSIGHTS,
  MAX_LEARNED_SKILLS,
  MAX_DEAD_ENDS,
  MAX_JSONL_LINE_BYTES,
  DIGEST_CHAR_BUDGET,
  INJECTION_CHAR_BUDGET,
  STALENESS_DAYS,
  ALLOWED_COMPARTMENTS,
  REGULATED_COMPARTMENTS,
  SAFE_SLUG_RE,
  UNTRUSTED_PAYLOAD_RE,
  BUCKET_LIMITS,
  GRPO_SIGNAL_DELTAS,
  validateSlug,
  scrubSensitiveText,
  hasSensitiveText,
  resolveMemoryPaths,
  assertCompartmentCompatible,
  filterByCompartment,
  checkMemoryWriteAuthority,
  serializeJsonlRecord,
  readBucket,
  appendBucketRecord,
  writeLearnedSkillMd,
  readLearnedSkills,
  readTeamCanonTruth,
  writeTeamCanonTruth,
  appendCausalGraphEdge,
  readCausalGraph,
  recordGrpoSignal,
  readGrpoSignals,
  applyStalenessDecay,
  selectRelevantMemories,
  formatMemoryDigest,
  inspectMemory,
  pinMemory,
  unpinMemory,
  editMemory,
  forgetMemory,
  resetMemory,
  handleMemoryAction,
};
