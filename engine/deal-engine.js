#!/usr/bin/env node
'use strict';

// DealMaker Deterministic Local Deal Engine (engine/deal-engine.js).
// Zero external dependencies (Node.js >= 18). Provides programmatic exports and an
// executable CLI for:
//   1. score-icp              — 0-100 deterministic ICP qualification rubric
//   2. calc-tco               — Proposal TCO, 30-day pilot ROI, MeasureUp floor & scope check
//   3. autofill-questionnaire — Evidence-grounded SIG Lite / CSA CAIQ / HECVAT autofiller
//   4. export-proposal        — Dual Adaptive Markdown/JSON proposal & 30-day pilot MAP exporter
//   5. lint-outreach          — Value-Not-Spam + Shipped-Truth + INV-DC-10 outreach pre-flight linter
//   6. audit-pipeline         — Pipeline-Truth forecast hygiene & closed_won handoff verifier
//   7. verify-objections      — Objection Playbook shipped-artifact & proof-source verifier
//   8. status                 — Compact workspace readiness, dataset sync & capability summary
//   9. datasets               — Offline SHA-256-verified dataset status & bounded queries
//  10. connectors             — Read-only CRM/firmographic connector templates (list|check|validate)
//
// Hard invariants:
// - Strict <= 8192-byte UTF-8 stdout JSON cap (MAX_ENGINE_OUTPUT_BYTES)
// - Strictly read-only toward sibling Crew peer stores & .ai-audit/
// - Fail-closed symlink & path traversal containment (lib/fs-safe.js)
// - INV-DC-10 Hard Copy Lock ("Control Readiness & Pre-Assessment Evidence")
// - ExternalMessage lock: every proposal & draft stays "draft-only" ("confirm-always")
// - Hard Compliance Compartment Wall (commercial vs cmmc/finsec/hipaa)
// - Zero local absolute user paths in stdout JSON or exported artifacts

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {
  DEFAULT_MAX_CONFIG_BYTES,
  isPlainObject,
  assertNotSymlinkIfExists,
  assertNoSymlinksUnderRoot,
  readBoundedFileIfExistsNoFollow,
  writeFileAtomic,
} = require('../lib/fs-safe');
const ledgerMod = require('../hooks/ledger');
const memoryMod = require('../hooks/memory');
const ensembleMod = require('../hooks/ensemble');
const evidenceMod = require('./evidence-loader');
const auditorsMod = require('./gate-auditors');
const datasetsMod = require('./datasets');
const connectorsMod = require('./connectors');
const {
  encodeToon,
  capToonPayload,
  parseOutputFormatFlag,
  resolveCliOutputFormat,
  ToonFormatError,
} = require('./toon-format');

const {
  loadConnectorTemplates,
  validateConnectorConfig,
  checkConnectorReadiness,
} = connectorsMod;

const {
  DATASET_IDS,
  getDatasetStatus,
  queryComplianceRubrics,
  queryQuestionnaireBank,
  lookupNaicsSic,
  queryDataset,
} = datasetsMod;

const {
  lintOutreach,
  auditPipeline,
  verifyObjections,
} = auditorsMod;

const {
  HARD_COPY_LOCK_RECOMMENDATION,
  computeIcpScore,
  detectRoadmapOverpromise,
  validateStorytellerAlignment,
  validateRedlinePreflight,
  validateMeasureUpMarginFloor,
  formatDealEnvelope,
} = ledgerMod;

const {
  ALLOWED_COMPARTMENTS,
  REGULATED_COMPARTMENTS,
  validateSlug,
} = memoryMod;

const {
  PEER_STORE_SPECS,
  OPTIONAL_PEER_STORES,
  normalizeCompartmentValue,
  normalizeFrameworkName,
  sanitizeText,
  sanitizeStringList,
  isFrameworkCertified,
  applyHardCopyLock,
  collectEvidence,
} = evidenceMod;

const ENGINE_VERSION = '1.0.0';
const MAX_ENGINE_OUTPUT_BYTES = 8192;
const MAX_QUESTIONNAIRE_QUESTIONS = 1000;
const LOCAL_EXPORT_DIR = '.local';
const EXTERNAL_MESSAGE_LOCK = 'draft-only';
const EXTERNAL_SEND_POLICY = 'confirm-always';
const SUPPORTED_FRAMEWORKS = Object.freeze(['sig-lite', 'csa-caiq', 'hecvat']);

const DUAL_ADAPTIVE_PALETTE = Object.freeze({
  briefingLight: Object.freeze({
    ground: '#FBF9F5',
    ink: '#111827',
    primary: '#0F766E',
    accent: '#B45309',
    guardrailSeal: '#E11D48',
  }),
  dealRoomDark: Object.freeze({
    ground: '#0B1120',
    parchment: '#F8FAFC',
    primary: '#14B8A6',
    accent: '#F59E0B',
    guardrailSeal: '#FB7185',
  }),
});

const PROTECTED_TOP_LEVEL_NAMES_LOWER = new Set(
  [
    '.git',
    '.ai-audit',
    '.crew',
    '.crew.json',
    '.maestro',
    '.sloptimize',
    '.propellerhead-graph',
    '.dealmaker.json',
    '.rainmaker-inbox.jsonl',
    '.tinfoil.json',
    ...Object.values(ensembleMod.CREW_STORE_FILES || {}),
    ...Object.values(PEER_STORE_SPECS),
    ...Object.values(OPTIONAL_PEER_STORES),
  ].map((name) => String(name).toLowerCase())
);
const PROTECTED_TOP_LEVEL_DOT_STORE_RE = /^\.[a-z0-9][a-z0-9._-]*\.jsonl?$/i;

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function toPosixRel(relPath) {
  return String(relPath || '').split(path.sep).join('/');
}

function clampNumber(val, min, max, fallback = 0) {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

function parseNonNegNumber(val, fallback = 0) {
  if (val === null || val === undefined || val === '') return fallback;
  const num = Number(val);
  if (!Number.isFinite(num) || num < 0) return fallback;
  return num;
}

function toSafeSlug(raw, fallback = 'proposal') {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+/, '')
    .replace(/(?<!-)-+$/, '')
    .slice(0, 64);
  if (!cleaned) return fallback;
  try {
    return validateSlug(cleaned, 'slug');
  } catch {
    return fallback;
  }
}

function resolveCompartmentContext(options = {}, input = {}) {
  const enclaveFlag = Boolean(options.enclave || (input && input.enclave));
  let requestedCompartment = options.compartment || (input && input.compartment) || undefined;
  if (typeof options.enclave === 'string' && ALLOWED_COMPARTMENTS.includes(options.enclave.toLowerCase())) {
    requestedCompartment = options.enclave.toLowerCase();
  }
  const requestedEnclaveId =
    options.enclaveId !== undefined
      ? options.enclaveId
      : input && input.enclaveId !== undefined
        ? input.enclaveId
        : undefined;

  if (requestedCompartment !== undefined) {
    requestedCompartment = normalizeCompartmentValue(requestedCompartment);
  }

  return {
    enclaveFlag,
    requestedCompartment,
    requestedEnclaveId,
  };
}

function loadEvidenceForRun(options = {}, input = {}) {
  if (options.evidence && isPlainObject(options.evidence) && options.evidence.schemaVersion === 1) {
    return options.evidence;
  }
  const ctx = resolveCompartmentContext(options, input);
  return collectEvidence({
    cwd: options.cwd || process.cwd(),
    env: options.env || process.env,
    compartment: ctx.requestedCompartment,
    enclaveId: ctx.requestedEnclaveId,
    now: options.now || new Date(),
    strictSymlinks: Boolean(options.strictSymlinks),
    timeoutMs: options.timeoutMs,
  });
}

function buildDatasetOptions(options = {}, input = {}, evidence = null) {
  const data = isPlainObject(input) ? input : {};
  const ctx = resolveCompartmentContext(options, data);
  const compartment =
    ctx.requestedCompartment ||
    (evidence && evidence.compartment) ||
    undefined;
  const enclaveId =
    ctx.requestedEnclaveId !== undefined
      ? ctx.requestedEnclaveId
      : evidence && evidence.enclaveId !== undefined
        ? evidence.enclaveId
        : undefined;
  const enclave = Boolean(
    ctx.enclaveFlag ||
      (evidence && evidence.isRegulated) ||
      (compartment && REGULATED_COMPARTMENTS.includes(compartment))
  );
  const datasetsDir =
    options.datasetsDir !== undefined
      ? options.datasetsDir
      : data.datasetsDir !== undefined
        ? data.datasetsDir
        : undefined;

  return {
    env: options.env || process.env,
    homeDir: options.homeDir,
    datasetsDir,
    enclave,
    compartment,
    enclaveId,
    findBinary: options.findBinary,
    execFileSync: options.execFileSync,
    maxBytes:
      options.outputFormat === 'toon'
        ? 256 * 1024
        : (options.maxOutputBytes || MAX_ENGINE_OUTPUT_BYTES),
    timeoutMs: options.timeoutMs,
  };
}

function loadDatasetRecordsPaged(queryFn, baseOpts, maxRecords = MAX_QUESTIONNAIRE_QUESTIONS) {
  const pageSize = 50;
  let offset = 0;
  let firstMeta = null;
  const records = [];
  const timeoutMs =
    baseOpts && Number.isFinite(Number(baseOpts.timeoutMs)) && Number(baseOpts.timeoutMs) > 0
      ? Math.floor(Number(baseOpts.timeoutMs))
      : 0;
  const deadlineMs = timeoutMs > 0 ? Date.now() + timeoutMs : 0;

  while (records.length < maxRecords) {
    if (deadlineMs > 0 && Date.now() >= deadlineMs) {
      return {
        ok: false,
        errorResult: {
          ok: false,
          status: 'timeout',
          errorCode: 'TIMEOUT_EXCEEDED',
          error: `Dataset pagination exceeded --timeout-ms deadline (${timeoutMs}ms)`,
        },
        records: [],
      };
    }
    const res = queryFn(
      Object.assign({}, baseOpts, {
        limit: Math.min(pageSize, maxRecords - records.length),
        offset,
        maxBytes: 256 * 1024,
      })
    );
    if (!res || !res.ok) {
      return {
        ok: false,
        errorResult: res || {
          ok: false,
          status: 'error',
          errorCode: 'DATASET_QUERY_FAILED',
          error: 'Dataset query failed',
        },
        records: [],
      };
    }
    if (!firstMeta) firstMeta = res;
    const batch = Array.isArray(res.results) ? res.results : [];
    records.push(...batch);
    if (!res.hasMore || batch.length === 0) break;
    offset += batch.length;
  }

  return {
    ok: true,
    meta: firstMeta,
    records,
  };
}

/**
 * Validates that an output path stays strictly inside workspace root, has no symlinks
 * along any segment, and never targets .git, .ai-audit, .dealmaker.json, or sibling Crew stores.
 */
function resolveSafeOutputPath(root, outArg, defaultRelPath) {
  const resolvedRoot = path.resolve(root || process.cwd());
  const rootStat = assertNotSymlinkIfExists(resolvedRoot, 'workspace root');
  if (!rootStat || !rootStat.isDirectory()) {
    throw new Error('Workspace root does not exist or is not a directory');
  }

  const rawTarget = outArg !== undefined && outArg !== null && String(outArg).trim() !== ''
    ? String(outArg).trim()
    : String(defaultRelPath || '').trim();

  if (!rawTarget || rawTarget.includes('\0')) {
    throw new Error('Invalid output path: empty or contains NUL byte');
  }

  let fullPath;
  if (path.isAbsolute(rawTarget)) {
    fullPath = path.resolve(rawTarget);
  } else {
    const normalized = path.normalize(rawTarget);
    if (
      normalized === '.' ||
      normalized === '..' ||
      normalized.startsWith(`..${path.sep}`) ||
      path.isAbsolute(normalized)
    ) {
      throw new Error('Refusing output path outside workspace boundary: traversal detected');
    }
    fullPath = path.resolve(resolvedRoot, normalized);
  }

  const rel = path.relative(resolvedRoot, fullPath);
  if (!rel || rel === '.' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error('Refusing output path outside workspace boundary');
  }

  const relPosix = toPosixRel(rel);
  const segments = relPosix.split('/');
  const topSegment = segments[0];
  const topSegmentLower = topSegment.toLowerCase();
  if (
    PROTECTED_TOP_LEVEL_NAMES_LOWER.has(topSegmentLower) ||
    segments.some((seg) => seg.toLowerCase() === '.git') ||
    (segments.length === 1 && PROTECTED_TOP_LEVEL_DOT_STORE_RE.test(topSegment))
  ) {
    throw new Error(`Refusing output write to protected Crew or Git path: ${topSegment}`);
  }

  // Verify no symlinks on any existing ancestor or target path
  assertNoSymlinksUnderRoot(fullPath, resolvedRoot, 'output path');

  return {
    resolvedRoot,
    absPath: fullPath,
    relPath: relPosix,
  };
}

/**
 * Reads an input JSON file safely within workspace root without following symlinks.
 */
function readSafeInputPayload(root, inputPath) {
  const resolvedRoot = path.resolve(root || process.cwd());
  const rawPath = String(inputPath || '').trim();
  if (!rawPath || rawPath.includes('\0')) {
    throw new Error('Invalid --input path: empty or contains NUL byte');
  }

  let fullPath;
  if (path.isAbsolute(rawPath)) {
    fullPath = path.resolve(rawPath);
  } else {
    const norm = path.normalize(rawPath);
    if (norm === '..' || norm.startsWith(`..${path.sep}`) || path.isAbsolute(norm)) {
      throw new Error('Refusing --input path outside workspace boundary: traversal detected');
    }
    fullPath = path.resolve(resolvedRoot, norm);
  }

  const rel = path.relative(resolvedRoot, fullPath);
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error('Refusing --input path outside workspace boundary');
  }

  assertNoSymlinksUnderRoot(fullPath, resolvedRoot, 'input file');
  const content = readBoundedFileIfExistsNoFollow(fullPath, DEFAULT_MAX_CONFIG_BYTES, 'input file');
  if (content === null) {
    throw new Error(`Input file not found: ${toPosixRel(rel)}`);
  }

  let parsed;
  try {
    parsed = JSON.parse(content);
  } catch (err) {
    throw new Error(`Invalid JSON in input file (${toPosixRel(rel)}): ${err.message}`);
  }
  if (!isPlainObject(parsed)) {
    throw new Error(`Expected JSON object in input file (${toPosixRel(rel)})`);
  }
  return parsed;
}

function sliceCodePointSafe(str, maxUnits) {
  const s = String(str == null ? '' : str);
  const cap = Math.max(0, Math.floor(maxUnits));
  if (s.length <= cap) return s;
  let end = cap;
  if (end > 0) {
    const code = s.charCodeAt(end - 1);
    // Avoid splitting a UTF-16 surrogate pair (high surrogate 0xD800..0xDBFF)
    if (code >= 0xd800 && code <= 0xdbff) {
      end -= 1;
    }
  }
  return s.slice(0, end);
}

function truncateStringToJsonBytes(str, maxJsonBytes) {
  const s = String(str == null ? '' : str);
  const limit = Math.max(2, Math.floor(maxJsonBytes));
  if (Buffer.byteLength(JSON.stringify(s), 'utf8') <= limit) return s;
  let lo = 0;
  let hi = s.length;
  let best = '';
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const candidate = sliceCodePointSafe(s, mid);
    if (Buffer.byteLength(JSON.stringify(candidate), 'utf8') <= limit) {
      best = candidate;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

/**
 * Enforces the hard <= 8192-byte UTF-8 JSON stdout budget.
 * Never exceeds maxBytes: compacts bulky arrays into counts + sliced previews,
 * trims oversized strings, and falls back to a minimal summary envelope if needed.
 */
function enforceOutputBudget(payload, { maxBytes = MAX_ENGINE_OUTPUT_BYTES, artifactPath = null } = {}) {
  const limit = Math.max(512, Math.floor(Number(maxBytes) || MAX_ENGINE_OUTPUT_BYTES));
  const initialJson = JSON.stringify(payload);
  const initialBytes = Buffer.byteLength(initialJson, 'utf8');

  if (initialBytes <= limit) {
    return {
      json: initialJson,
      bytes: initialBytes,
      truncated: false,
      payload,
    };
  }

  const clone = JSON.parse(initialJson);
  const truncatedFields = [];
  const originalCounts = {};

  clone.truncated = true;
  clone.maxOutputBytes = limit;
  if (artifactPath) {
    clone.artifactPath = truncateStringToJsonBytes(String(artifactPath), Math.min(256, Math.floor(limit / 4)));
  } else if (!clone.overflowHint) {
    clone.overflowHint = 'Output exceeded 8192 bytes and was compacted. Pass --out <path> (or .local/) for full artifact.';
  }

  const MAX_BUDGET_NODES = 10000;
  let budgetNodes = 0;

  // Helper to collect array locations up to depth 3
  const findArrayRefs = (obj, prefix = '', depth = 0, out = [], seen = new WeakSet()) => {
    if (!obj || typeof obj !== 'object' || depth > 3) return out;
    if (Array.isArray(obj)) return out;
    if (seen.has(obj) || budgetNodes >= MAX_BUDGET_NODES) return out;
    seen.add(obj);
    budgetNodes += 1;
    for (const key of Object.keys(obj)) {
      if (budgetNodes >= MAX_BUDGET_NODES) break;
      const val = obj[key];
      const fieldPath = prefix ? `${prefix}.${key}` : key;
      if (Array.isArray(val) && val.length > 0) {
        out.push({ parent: obj, key, fieldPath, _bytes: 0 });
      } else if (isPlainObject(val)) {
        findArrayRefs(val, fieldPath, depth + 1, out, seen);
      }
    }
    return out;
  };

  // Pass 1: Iteratively trim largest arrays until under budget
  const arrayRefs = findArrayRefs(clone);
  for (const cap of [24, 12, 6, 3, 1, 0]) {
    if (Buffer.byteLength(JSON.stringify(clone), 'utf8') <= limit) break;
    // Compute serialized sizes once per pass, then sort descending
    for (const ref of arrayRefs) {
      ref._bytes = Buffer.byteLength(JSON.stringify(ref.parent[ref.key]), 'utf8');
    }
    arrayRefs.sort((a, b) => b._bytes - a._bytes);
    for (const ref of arrayRefs) {
      const arr = ref.parent[ref.key];
      if (!Array.isArray(arr) || arr.length <= cap) continue;
      if (originalCounts[ref.fieldPath] === undefined) {
        originalCounts[ref.fieldPath] = arr.length;
      }
      if (!truncatedFields.includes(ref.fieldPath)) {
        truncatedFields.push(ref.fieldPath);
      }
      ref.parent[ref.key] = arr.slice(0, cap);
      if (Buffer.byteLength(JSON.stringify(clone), 'utf8') <= limit) break;
    }
  }

  if (truncatedFields.length > 0) {
    clone.truncatedFields = truncatedFields.slice(0, 16);
    clone.originalCounts = originalCounts;
  }

  // Pass 2: Trim long strings recursively (surrogate-pair-safe) if still over budget
  const trimStrings = (node, maxLen, depth = 0, seen = new WeakSet(), state = { nodes: 0 }) => {
    if (depth > 5 || !node || typeof node !== 'object') return;
    if (seen.has(node) || state.nodes >= MAX_BUDGET_NODES) return;
    seen.add(node);
    state.nodes += 1;
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i += 1) {
        if (state.nodes >= MAX_BUDGET_NODES) break;
        if (typeof node[i] === 'string' && node[i].length > maxLen) {
          node[i] = `${sliceCodePointSafe(node[i], Math.max(0, maxLen - 3))}...`;
        } else if (node[i] && typeof node[i] === 'object') {
          trimStrings(node[i], maxLen, depth + 1, seen, state);
        }
      }
      return;
    }
    for (const k of Object.keys(node)) {
      if (state.nodes >= MAX_BUDGET_NODES) break;
      if (typeof node[k] === 'string' && node[k].length > maxLen) {
        node[k] = `${sliceCodePointSafe(node[k], Math.max(0, maxLen - 3))}...`;
      } else if (node[k] && typeof node[k] === 'object') {
        trimStrings(node[k], maxLen, depth + 1, seen, state);
      }
    }
  };

  for (const strCap of [240, 120, 64, 32]) {
    if (Buffer.byteLength(JSON.stringify(clone), 'utf8') <= limit) break;
    trimStrings(clone, strCap);
  }

  let finalJson = JSON.stringify(clone);
  let finalBytes = Buffer.byteLength(finalJson, 'utf8');

  // Pass 3: Hard backstop envelope guaranteed to converge strictly <= limit UTF-8 bytes
  if (finalBytes > limit) {
    const rawCmd = String((payload && payload.command) || 'unknown');
    const rawArt = artifactPath || (clone.artifactPath ? String(clone.artifactPath) : null);
    const backstop = {
      ok: Boolean(payload && payload.ok !== false),
      command: truncateStringToJsonBytes(rawCmd, 64),
      truncated: true,
      maxOutputBytes: limit,
      originalBytes: initialBytes,
      externalMessageStatus: EXTERNAL_MESSAGE_LOCK,
      artifactPath: rawArt ? truncateStringToJsonBytes(String(rawArt), 160) : null,
      summary: isPlainObject(payload && payload.summary) ? payload.summary : undefined,
      originalCounts: Object.keys(originalCounts).length > 0 ? originalCounts : undefined,
      overflowHint: 'Full output exceeded 8192 bytes; re-run with --out <path> to write full artifact.',
    };
    const measure = () => {
      finalJson = JSON.stringify(backstop);
      finalBytes = Buffer.byteLength(finalJson, 'utf8');
      return finalBytes;
    };
    if (measure() > limit) {
      delete backstop.summary;
    }
    if (measure() > limit) {
      delete backstop.originalCounts;
    }
    if (measure() > limit) {
      backstop.overflowHint = 'Compacted to fit byte budget; pass --out <path>.';
    }
    if (measure() > limit && backstop.artifactPath) {
      const overhead = finalBytes - Buffer.byteLength(JSON.stringify(backstop.artifactPath), 'utf8');
      const avail = limit - overhead;
      backstop.artifactPath = avail >= 16 ? truncateStringToJsonBytes(backstop.artifactPath, avail) : null;
    }
    if (measure() > limit) {
      delete backstop.overflowHint;
    }
    if (measure() > limit) {
      const overhead = finalBytes - Buffer.byteLength(JSON.stringify(backstop.command), 'utf8');
      const avail = limit - overhead;
      backstop.command = avail >= 4 ? truncateStringToJsonBytes(backstop.command, avail) : 'cmd';
    }
    if (measure() > limit) {
      const minimal = {
        ok: Boolean(payload && payload.ok !== false),
        truncated: true,
        maxOutputBytes: limit,
        externalMessageStatus: EXTERNAL_MESSAGE_LOCK,
      };
      finalJson = JSON.stringify(minimal);
      finalBytes = Buffer.byteLength(finalJson, 'utf8');
      return { json: finalJson, bytes: finalBytes, truncated: true, payload: minimal };
    }
    return { json: finalJson, bytes: finalBytes, truncated: true, payload: backstop };
  }

  return { json: finalJson, bytes: finalBytes, truncated: true, payload: clone };
}

// ---------------------------------------------------------------------------
// 1. Deterministic ICP Scorer (score-icp)
// ---------------------------------------------------------------------------

function normalizeTextTokens(text) {
  return String(text || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3);
}

function matchesCriterionList(candidateText, criteriaList) {
  const raw = String(candidateText || '').trim().toLowerCase();
  if (!raw || !Array.isArray(criteriaList) || criteriaList.length === 0) {
    return { matched: false, matchedItems: [] };
  }
  const matchedItems = [];
  for (const item of criteriaList) {
    const itemStr = String(item || '').trim();
    if (!itemStr) continue;
    const itemLower = itemStr.toLowerCase();
    if (raw.includes(itemLower) || itemLower.includes(raw)) {
      matchedItems.push(itemStr);
      continue;
    }
    const toks = normalizeTextTokens(itemStr);
    if (toks.length >= 2) {
      const hits = toks.filter((t) => raw.includes(t));
      if (hits.length >= Math.max(2, Math.ceil(toks.length * 0.5))) {
        matchedItems.push(itemStr);
      }
    }
  }
  return { matched: matchedItems.length > 0, matchedItems };
}

function resolveDimensionPoints(rawVal, maxPoints, mode) {
  if (typeof rawVal === 'boolean') {
    return rawVal ? maxPoints : 0;
  }
  const num = Number(rawVal);
  if (!Number.isFinite(num) || num <= 0) return 0;
  if (mode === 'ratio') {
    return Math.round(clampNumber(num, 0, 1, 0) * maxPoints);
  }
  if (mode === 'percent') {
    return Math.round((clampNumber(num, 0, 100, 0) / 100) * maxPoints);
  }
  return Math.round(clampNumber(num, 0, maxPoints, 0));
}

function detectIcpInputScale(input) {
  const explicit = String((input && input.scale) || '').trim().toLowerCase();
  if (explicit === 'points' || explicit === 'rubric') return 'points';
  if (explicit === 'ratio' || explicit === 'normalized') return 'ratio';
  if (explicit === 'percent' || explicit === 'percentage') return 'percent';

  const specs = [
    ['segmentMatch', 25],
    ['authorityMatch', 25],
    ['painTriggerVerified', 30],
    ['budgetTimelineFit', 20],
  ];

  const nums = [];
  let exceedsMax = false;
  let hasGreaterThanOne = false;

  for (const [key, max] of specs) {
    const v = input[key];
    if (typeof v === 'number' && Number.isFinite(v)) {
      nums.push({ key, v, max });
      if (v > 1) hasGreaterThanOne = true;
      if (v > max) exceedsMax = true;
    }
  }

  if (exceedsMax) return 'percent';
  if (hasGreaterThanOne) return 'points';
  return 'ratio';
}

const CANONICAL_SEGMENT_ALIASES = Object.freeze({
  'b2b-saas': Object.freeze(['b2b saas', 'saas', 'software publishers', 'software']),
  'enterprise-it': Object.freeze(['enterprise it', 'enterprise software', 'systems design', 'it services']),
  'cloud-infrastructure': Object.freeze(['cloud infrastructure', 'cloud', 'data processing', 'hosting']),
  'financial-services': Object.freeze(['financial services', 'fintech', 'regulated fintech', 'banking', 'finsec']),
  'healthcare-hospital': Object.freeze(['healthcare', 'hospital', 'medical', 'hipaa', 'healthtech', 'clinical']),
  'defense-aerospace': Object.freeze(['defense', 'aerospace', 'cmmc', 'dod', 'dib', 'regulated defense']),
  'federal-defense': Object.freeze(['federal', 'defense', 'national security', 'cmmc', 'gov', 'public sector']),
  'higher-education': Object.freeze(['higher education', 'education', 'university', 'college', 'edtech', 'hecvat']),
});

function buildFirmographicMatchBlob(rawSegment, matchRec) {
  if (!matchRec) return rawSegment || '';
  const canonical = String(matchRec.canonicalSegment || '').toLowerCase();
  const aliases = CANONICAL_SEGMENT_ALIASES[canonical] || [];
  const parts = [
    rawSegment,
    canonical,
    canonical.replace(/-/g, ' '),
    matchRec.title,
    matchRec.sector,
    matchRec.regulatedSector ? 'regulated' : '',
    ...(Array.isArray(matchRec.compartments) ? matchRec.compartments : []),
    ...(Array.isArray(matchRec.complianceFrameworks) ? matchRec.complianceFrameworks : []),
    ...aliases,
  ];
  return parts.filter(Boolean).join(' | ');
}

function scoreIcp(input = {}, options = {}) {
  const data = isPlainObject(input) ? input : {};
  const evidence = loadEvidenceForRun(options, data);
  const icpDef = (evidence.ledger && evidence.ledger.icpDefinition) || {
    targetSegments: [],
    buyerRoles: [],
    requiredPainTriggers: [],
    disqualifiers: [],
  };
  const enclaveMode = Boolean(options.enclave || data.enclave || evidence.isRegulated);
  const accountSlug = toSafeSlug(data.accountSlug || data.slug || data.account || 'acct-unspecified', 'acct-unspecified');
  const rawSegment = sanitizeText(data.segment || '', { maxLength: 120 });
  const buyerRole = sanitizeText(data.buyerRole || data.title || '', { maxLength: 120 });
  const painTrigger = sanitizeText(data.painTrigger || '', { maxLength: 200 });

  // Optional deterministic NAICS/SIC firmographic enrichment via offline dataset store
  const rawNaics =
    options.naics !== undefined ? options.naics : (data.naics !== undefined ? data.naics : data.naicsCode);
  const rawSic =
    options.sic !== undefined ? options.sic : (data.sic !== undefined ? data.sic : data.sicCode);
  const rawCode =
    options.code !== undefined ? options.code : (data.industryCode !== undefined ? data.industryCode : data.code);
  const hasFirmographicCode = Boolean(
    (rawNaics !== undefined && rawNaics !== null && String(rawNaics).trim() !== '') ||
    (rawSic !== undefined && rawSic !== null && String(rawSic).trim() !== '') ||
    (rawCode !== undefined && rawCode !== null && String(rawCode).trim() !== '')
  );

  let firmographics = null;
  let enclaveIndicators = null;
  let normalizedSegment = null;
  let firmographicMatchRec = null;

  if (hasFirmographicCode) {
    const dsOpts = buildDatasetOptions(options, data, evidence);
    const lookupRes = lookupNaicsSic(
      Object.assign({}, dsOpts, {
        naics: rawNaics !== undefined && rawNaics !== null ? String(rawNaics) : undefined,
        sic: rawSic !== undefined && rawSic !== null ? String(rawSic) : undefined,
        code: rawCode !== undefined && rawCode !== null ? String(rawCode) : undefined,
        limit: 5,
      })
    );
    if (!lookupRes.ok) {
      return {
        ok: false,
        command: 'score-icp',
        accountSlug,
        status: lookupRes.status || 'dataset_error',
        errorCode: lookupRes.errorCode || 'FIRMOGRAPHICS_LOOKUP_FAILED',
        error: lookupRes.error || 'Failed to verify naics-sic-firmographics dataset',
        compartment: evidence.compartment,
        enclaveId: evidence.enclaveId,
        enclaveMode,
        externalMessageStatus: EXTERNAL_MESSAGE_LOCK,
      };
    }

    if (lookupRes.matched && lookupRes.match) {
      const m = lookupRes.match;
      firmographicMatchRec = m;
      normalizedSegment = m.canonicalSegment;
      const regulatedIndicators = (Array.isArray(m.compartments) ? m.compartments : []).filter((c) =>
        REGULATED_COMPARTMENTS.includes(c)
      );
      const enclaveRecommended = Boolean(
        m.enclaveRecommended || m.regulatedSector || regulatedIndicators.length > 0
      );
      const recommendedCompartment = regulatedIndicators[0] || (m.compartments && m.compartments[0]) || 'commercial';
      const compartmentMismatch =
        regulatedIndicators.length > 0 && !regulatedIndicators.includes(evidence.compartment);

      firmographics = {
        source: lookupRes.source,
        datasetVersion: lookupRes.version,
        synced: Boolean(lookupRes.synced),
        fallbackUsed: Boolean(lookupRes.fallbackUsed),
        matched: true,
        naics: m.naics,
        sic: m.sic,
        title: m.title,
        sector: m.sector,
        canonicalSegment: m.canonicalSegment,
        regulatedSector: Boolean(m.regulatedSector),
        compartments: m.compartments,
        enclaveRecommended,
        complianceFrameworks: m.complianceFrameworks,
      };
      enclaveIndicators = {
        regulatedSector: Boolean(m.regulatedSector),
        enclaveRecommended,
        compartments: regulatedIndicators,
        recommendedCompartment,
        complianceFrameworks: m.complianceFrameworks,
        compartmentMismatch,
        recommendation:
          enclaveRecommended && compartmentMismatch
            ? `Regulated sector (${regulatedIndicators.join('/')}) detected via NAICS/SIC; run with --enclave --compartment ${recommendedCompartment} and isolate enclave memory.`
            : null,
      };
    } else {
      firmographics = {
        source: lookupRes.source,
        datasetVersion: lookupRes.version,
        synced: Boolean(lookupRes.synced),
        fallbackUsed: Boolean(lookupRes.fallbackUsed),
        matched: false,
        naics: lookupRes.query ? lookupRes.query.naics : null,
        sic: lookupRes.query ? lookupRes.query.sic : null,
        code: lookupRes.query ? lookupRes.query.code : null,
        syncHint: lookupRes.syncHint || null,
      };
    }
  }

  const segment = rawSegment || normalizedSegment || '';

  // Collect disqualifier hits (explicit flag, explicit list, or qualitative match against .dealmaker.json)
  const disqualifierReasons = [];
  let disqualifierHit = false;

  if (data.disqualifierHit === true) {
    disqualifierHit = true;
    disqualifierReasons.push(
      sanitizeText(data.disqualifierReason || 'Explicit disqualifier hit', { maxLength: 160 })
    );
  } else if (typeof data.disqualifierHit === 'string' && data.disqualifierHit.trim()) {
    disqualifierHit = true;
    disqualifierReasons.push(sanitizeText(data.disqualifierHit, { maxLength: 160 }));
  }

  const explicitDisqList = sanitizeStringList(
    data.disqualifiersHit || data.disqualifierReasons || [],
    null,
    16,
    160
  );
  if (explicitDisqList.length > 0) {
    disqualifierHit = true;
    for (const r of explicitDisqList) {
      if (!disqualifierReasons.includes(r)) disqualifierReasons.push(r);
    }
  }

  const qualitativeBlob = [
    segment,
    firmographicMatchRec ? `${firmographicMatchRec.title} ${firmographicMatchRec.sector} ${firmographicMatchRec.canonicalSegment}` : '',
    buyerRole,
    painTrigger,
    data.notes || '',
  ]
    .filter(Boolean)
    .join(' | ');
  if (qualitativeBlob && icpDef.disqualifiers.length > 0) {
    const matchedDisq = matchesCriterionList(qualitativeBlob, icpDef.disqualifiers);
    if (matchedDisq.matched) {
      disqualifierHit = true;
      for (const m of matchedDisq.matchedItems) {
        if (!disqualifierReasons.includes(m)) disqualifierReasons.push(m);
      }
    }
  }

  const maxPoints = {
    segmentMatch: 25,
    authorityMatch: 25,
    painTriggerVerified: 30,
    budgetTimelineFit: 20,
  };

  if (disqualifierHit) {
    // Delegate zeroing semantics to computeIcpScore for single source of truth
    const base = computeIcpScore({ disqualifierHit: true });
    return {
      ok: true,
      command: 'score-icp',
      accountSlug,
      segment: segment || 'unspecified',
      normalizedSegment,
      firmographics,
      enclaveIndicators,
      compartment: evidence.compartment,
      enclaveId: evidence.enclaveId,
      enclaveMode,
      score: base.score,
      verdict: base.verdict,
      disqualified: true,
      disqualifierHit: true,
      disqualifierReasons,
      breakdown: {
        segmentMatch: 0,
        authorityMatch: 0,
        painTriggerVerified: 0,
        budgetTimelineFit: 0,
      },
      maxPoints,
      missingVerificationQuestion: null,
      recommendedNextStep:
        'Disqualify cleanly, do not pad .dealmaker.json active pipeline, and log segment anti-pattern to dead-ends memory.',
      pushback: {
        id: 'PB-DM-ICP-01',
        severity: 'critical',
        reason: `Hard disqualifier hit (${disqualifierReasons.join('; ')}); score forced to 0.`,
      },
      externalMessageStatus: EXTERNAL_MESSAGE_LOCK,
    };
  }

  const scale = detectIcpInputScale(data);

  let segPts;
  let segmentMatchSource = 'unspecified';
  if (data.segmentMatch !== undefined && data.segmentMatch !== null) {
    segPts = resolveDimensionPoints(data.segmentMatch, 25, scale);
    segmentMatchSource = 'explicit';
  } else if (firmographicMatchRec) {
    const matchBlob = buildFirmographicMatchBlob(rawSegment, firmographicMatchRec);
    if (icpDef.targetSegments.length > 0) {
      const segCheck = matchesCriterionList(matchBlob, icpDef.targetSegments);
      segPts = segCheck.matched ? 25 : 5;
      segmentMatchSource = segCheck.matched ? 'naics-sic-target-match' : 'naics-sic-outside-target';
    } else {
      segPts = 15;
      segmentMatchSource = 'naics-sic-normalized-baseline';
    }
  } else if (segment && icpDef.targetSegments.length > 0) {
    const segCheck = matchesCriterionList(segment, icpDef.targetSegments);
    segPts = segCheck.matched ? 25 : 5;
    segmentMatchSource = segCheck.matched ? 'segment-target-match' : 'segment-outside-target';
  } else {
    segPts = 0;
  }

  let authPts;
  if (data.authorityMatch !== undefined && data.authorityMatch !== null) {
    authPts = resolveDimensionPoints(data.authorityMatch, 25, scale);
  } else if (buyerRole && icpDef.buyerRoles.length > 0) {
    authPts = matchesCriterionList(buyerRole, icpDef.buyerRoles).matched ? 25 : 5;
  } else {
    authPts = 0;
  }

  let painPts;
  if (data.painTriggerVerified !== undefined && data.painTriggerVerified !== null) {
    painPts = resolveDimensionPoints(data.painTriggerVerified, 30, scale);
  } else if (painTrigger && icpDef.requiredPainTriggers.length > 0) {
    painPts = matchesCriterionList(painTrigger, icpDef.requiredPainTriggers).matched ? 30 : 8;
  } else {
    painPts = 0;
  }

  let budgetPts;
  if (data.budgetTimelineFit !== undefined && data.budgetTimelineFit !== null) {
    budgetPts = resolveDimensionPoints(data.budgetTimelineFit, 20, scale);
  } else if (data.estimatedAcvUsd !== undefined && Number(data.estimatedAcvUsd) > 0) {
    const meetsMin =
      evidence.marginFloors.minPilotAcvUsd <= 0 ||
      Number(data.estimatedAcvUsd) >= evidence.marginFloors.minPilotAcvUsd;
    budgetPts = meetsMin ? 15 : 5;
  } else {
    budgetPts = 0;
  }

  const score = Math.min(100, Math.max(0, segPts + authPts + painPts + budgetPts));
  const verdict = score >= 70 ? 'QUALIFIED' : score >= 50 ? 'BORDERLINE' : 'DISQUALIFIED';

  // For BORDERLINE, identify the single weakest dimension to verify next
  let missingVerificationQuestion = null;
  if (verdict === 'BORDERLINE') {
    const gaps = [
      {
        dim: 'painTriggerVerified',
        ratio: painPts / 30,
        q: 'What concrete, time-bound pain event solvable by shippedCapabilities is forcing action this quarter?',
      },
      {
        dim: 'authorityMatch',
        ratio: authPts / 25,
        q: 'Who holds final budget and sign-off authority for a bounded 30-day paid pilot?',
      },
      {
        dim: 'segmentMatch',
        ratio: segPts / 25,
        q: 'Does the account match our target segment size, environment, and motion in .dealmaker.json?',
      },
      {
        dim: 'budgetTimelineFit',
        ratio: budgetPts / 20,
        q: 'Is there an active buying window and budget aligned with MeasureUp ACV/margin floors?',
      },
    ].sort((a, b) => a.ratio - b.ratio);
    missingVerificationQuestion = gaps[0].q;
  }

  let recommendedNextStep;
  if (verdict === 'QUALIFIED') {
    recommendedNextStep =
      'Eligible for warm intro / hyper-personalized value outreach (Draft-Only) or discovery prep.';
  } else if (verdict === 'BORDERLINE') {
    recommendedNextStep = `Hold outreach/proposal until single verification gap is answered: ${missingVerificationQuestion}`;
  } else {
    recommendedNextStep =
      'Disqualify early (score < 50), do not blast or pad pipeline, and log segment anti-pattern to dead-ends.';
  }

  return {
    ok: true,
    command: 'score-icp',
    accountSlug,
    segment: segment || 'unspecified',
    normalizedSegment,
    segmentMatchSource,
    firmographics,
    enclaveIndicators,
    compartment: evidence.compartment,
    enclaveId: evidence.enclaveId,
    enclaveMode,
    score,
    verdict,
    disqualified: verdict === 'DISQUALIFIED',
    disqualifierHit: false,
    disqualifierReasons: [],
    breakdown: {
      segmentMatch: segPts,
      authorityMatch: authPts,
      painTriggerVerified: painPts,
      budgetTimelineFit: budgetPts,
    },
    maxPoints,
    inputScale: scale,
    missingVerificationQuestion,
    recommendedNextStep,
    pushback:
      verdict === 'DISQUALIFIED'
        ? {
            id: 'PB-DM-ICP-01',
            severity: 'critical',
            reason: `ICP score ${score}/100 is below qualification floor (50); pursuing violates ICP-Qualified gate.`,
          }
        : null,
    externalMessageStatus: EXTERNAL_MESSAGE_LOCK,
  };
}

// ---------------------------------------------------------------------------
// 2. Proposal TCO & 30-Day Pilot ROI Calculator (calc-tco)
// ---------------------------------------------------------------------------

function calcTco(input = {}, options = {}) {
  const data = isPlainObject(input) ? input : {};
  const evidence = loadEvidenceForRun(options, data);
  const enclaveMode = Boolean(options.enclave || data.enclave || evidence.isRegulated);
  const accountSlug = toSafeSlug(data.accountSlug || data.slug || 'acct-unspecified', 'acct-unspecified');

  const seats = parseNonNegNumber(data.seats, 0);
  const pricePerSeatMonthlyUsd = parseNonNegNumber(data.pricePerSeatMonthlyUsd, 0);

  let listAnnualAcvUsd = parseNonNegNumber(
    data.listAnnualAcvUsd ?? data.listAcvUsd ?? data.annualListPriceUsd,
    -1
  );
  if (listAnnualAcvUsd < 0) {
    if (seats > 0 && pricePerSeatMonthlyUsd > 0) {
      listAnnualAcvUsd = round2(seats * pricePerSeatMonthlyUsd * 12);
    } else if (data.annualConversionAcvUsd !== undefined || data.estimatedAcvUsd !== undefined || data.annualAcvUsd !== undefined) {
      const targetNet = parseNonNegNumber(
        data.annualConversionAcvUsd ?? data.estimatedAcvUsd ?? data.annualAcvUsd,
        0
      );
      const rawDisc = clampNumber(data.discountPct, 0, 99.99, 0);
      listAnnualAcvUsd = rawDisc > 0 ? round2(targetNet / (1 - rawDisc / 100)) : round2(targetNet);
    } else {
      listAnnualAcvUsd = 0;
    }
  }

  const discountPct = round2(clampNumber(data.discountPct, 0, 100, 0));
  const annualConversionAcvUsd =
    data.annualConversionAcvUsd !== undefined && Number.isFinite(Number(data.annualConversionAcvUsd))
      ? round2(Math.max(0, Number(data.annualConversionAcvUsd)))
      : round2(listAnnualAcvUsd * (1 - discountPct / 100));

  const pilotDays = Math.max(1, Math.min(180, Math.round(Number(data.pilotDays) || 30)));
  const pilotCreditedToAnnual = data.pilotCreditedToAnnual !== false;
  const implementationFeeUsd = round2(parseNonNegNumber(data.implementationFeeUsd, 0));
  const termYears = Math.max(1, Math.min(10, Math.round(Number(data.termYears) || 1)));

  let pilotFeeUsd;
  if (data.pilotFeeUsd !== undefined && data.pilotFeeUsd !== null && Number.isFinite(Number(data.pilotFeeUsd))) {
    pilotFeeUsd = round2(Math.max(0, Number(data.pilotFeeUsd)));
  } else if (annualConversionAcvUsd > 0) {
    pilotFeeUsd = round2(Math.max(1500, Math.round((annualConversionAcvUsd * (pilotDays / 365)) * 1.25)));
  } else {
    pilotFeeUsd = 0;
  }

  const oneTimeFeesUsd = round2(
    implementationFeeUsd + (pilotCreditedToAnnual ? 0 : pilotFeeUsd)
  );
  const recurringAnnualCostUsd = annualConversionAcvUsd;
  const year1TotalCostUsd = round2(recurringAnnualCostUsd + oneTimeFeesUsd);
  const totalContractValueUsd = round2(
    recurringAnnualCostUsd * termYears + oneTimeFeesUsd
  );

  // Compute gross margin using explicit cogsUsd if provided, else MeasureUp baseGrossMarginPct
  let explicitGrossMarginPct = data.grossMarginPct;
  let annualCogsUsd = null;
  if (data.cogsUsd !== undefined && data.cogsUsd !== null && Number.isFinite(Number(data.cogsUsd))) {
    annualCogsUsd = round2(Math.max(0, Number(data.cogsUsd)));
    if (annualConversionAcvUsd > 0) {
      explicitGrossMarginPct = round2(((annualConversionAcvUsd - annualCogsUsd) / annualConversionAcvUsd) * 100);
    } else {
      explicitGrossMarginPct = 0;
    }
  } else if (annualConversionAcvUsd > 0) {
    const baseCogsRatio = Math.max(0, 100 - evidence.marginFloors.baseGrossMarginPct) / 100;
    annualCogsUsd = round2(listAnnualAcvUsd * baseCogsRatio);
  }

  const measureUpRes = validateMeasureUpMarginFloor(
    {
      discountPct,
      estimatedAcvUsd: annualConversionAcvUsd,
      grossMarginPct: explicitGrossMarginPct,
    },
    { measureup: evidence.marginFloors }
  );

  // Buyer value & ROI math
  const hoursSavedPerMonth = parseNonNegNumber(data.hoursSavedPerMonth, 0);
  const hourlyRateUsd = parseNonNegNumber(data.hourlyRateUsd, 0);
  const laborSavingsUsd = round2(hoursSavedPerMonth * hourlyRateUsd * 12);
  const estimatedAnnualSavingsUsd = parseNonNegNumber(data.estimatedAnnualSavingsUsd, 0);
  const estimatedAnnualRevenueLiftUsd = parseNonNegNumber(data.estimatedAnnualRevenueLiftUsd, 0);

  let annualBuyerValueUsd;
  if (
    data.annualBuyerValueUsd !== undefined &&
    data.annualBuyerValueUsd !== null &&
    Number.isFinite(Number(data.annualBuyerValueUsd))
  ) {
    annualBuyerValueUsd = round2(Math.max(0, Number(data.annualBuyerValueUsd)));
  } else {
    annualBuyerValueUsd = round2(estimatedAnnualSavingsUsd + estimatedAnnualRevenueLiftUsd + laborSavingsUsd);
  }

  const year1NetBenefitUsd = round2(annualBuyerValueUsd - year1TotalCostUsd);
  const recurringAnnualNetBenefitUsd = round2(annualBuyerValueUsd - recurringAnnualCostUsd);
  const multiYearBenefitUsd = round2(annualBuyerValueUsd * termYears - totalContractValueUsd);
  const roiMultiple =
    year1TotalCostUsd > 0 && annualBuyerValueUsd > 0
      ? round2(annualBuyerValueUsd / year1TotalCostUsd)
      : 0;
  const roiPct =
    year1TotalCostUsd > 0 && annualBuyerValueUsd > 0
      ? round2(((annualBuyerValueUsd - year1TotalCostUsd) / year1TotalCostUsd) * 100)
      : 0;
  const multiYearRoiMultiple =
    totalContractValueUsd > 0 && annualBuyerValueUsd > 0
      ? round2((annualBuyerValueUsd * termYears) / totalContractValueUsd)
      : 0;
  const multiYearRoiPct =
    totalContractValueUsd > 0 && annualBuyerValueUsd > 0
      ? round2(((annualBuyerValueUsd * termYears - totalContractValueUsd) / totalContractValueUsd) * 100)
      : 0;

  // Payback math:
  // - Year 1 (<= 12 mo): recovers Year 1 upfront cost (recurring ACV + one-time fees) linearly at V/12 per month.
  // - Year 2+ (> 12 mo): one-time fees (implementationFeeUsd + non-credited pilotFeeUsd) are NOT repeated in Year 2+;
  //   remaining Year 1 deficit is recovered from recurring Year 2+ net annual cashflow (V - recurringAnnualCostUsd).
  // - If V <= recurringAnnualCostUsd while V < year1TotalCostUsd, the deal never pays back (paybackMonths = null).
  let paybackMonths = null;
  let neverPaysBack = false;
  if (annualBuyerValueUsd > 0 && year1TotalCostUsd > 0) {
    if (annualBuyerValueUsd >= year1TotalCostUsd) {
      paybackMonths = round2((year1TotalCostUsd / annualBuyerValueUsd) * 12);
    } else if (annualBuyerValueUsd > recurringAnnualCostUsd) {
      const year1DeficitUsd = year1TotalCostUsd - annualBuyerValueUsd;
      const recurringNetAnnualUsd = annualBuyerValueUsd - recurringAnnualCostUsd;
      paybackMonths = round2(12 + (year1DeficitUsd / recurringNetAnnualUsd) * 12);
    } else {
      paybackMonths = null;
      neverPaysBack = true;
    }
  }

  const annualCashflows = [];
  for (let year = 1; year <= termYears; year += 1) {
    const annualCostUsd = year === 1 ? year1TotalCostUsd : recurringAnnualCostUsd;
    const cumulativeCostUsd = round2(recurringAnnualCostUsd * year + oneTimeFeesUsd);
    const cumulativeBuyerValueUsd = round2(annualBuyerValueUsd * year);
    annualCashflows.push({
      year,
      annualCostUsd,
      annualBuyerValueUsd,
      annualNetCashflowUsd: round2(annualBuyerValueUsd - annualCostUsd),
      cumulativeCostUsd,
      cumulativeBuyerValueUsd,
      cumulativeNetCashflowUsd: round2(cumulativeBuyerValueUsd - cumulativeCostUsd),
    });
  }

  const pilotProjectedValueUsd = round2(annualBuyerValueUsd * (pilotDays / 365));
  const pilotRoiMultiple =
    pilotFeeUsd > 0 && pilotProjectedValueUsd > 0
      ? round2(pilotProjectedValueUsd / pilotFeeUsd)
      : null;

  // Scope creep & roadmapDoNotPromise check
  const proposedScope = sanitizeStringList(
    data.scopeItems || data.deliverables || data.proposedScope || [],
    null,
    64,
    240
  );
  const claimsList = sanitizeStringList(data.claims || [], null, 32, 240);
  const narrativeText = [
    ...proposedScope,
    ...claimsList,
    sanitizeText(data.summary || '', { maxLength: 512 }),
    sanitizeText(data.notes || '', { maxLength: 512 }),
    sanitizeText(data.positioningNote || '', { maxLength: 512 }),
  ]
    .filter(Boolean)
    .join('\n');

  const roadmapItems = evidence.roadmapDoNotPromise.map((r) => r.item);
  const roadmapCheck = detectRoadmapOverpromise(narrativeText, {
    roadmapDoNotPromise: roadmapItems,
  });

  // Also explicitly match each proposed scope item against roadmapDoNotPromise
  const scopeRoadmapHits = [];
  for (const item of proposedScope) {
    const itemCheck = detectRoadmapOverpromise(item, { roadmapDoNotPromise: roadmapItems });
    if (itemCheck.matchedRoadmapItems.length > 0) {
      for (const hit of itemCheck.matchedRoadmapItems) {
        if (!scopeRoadmapHits.includes(hit)) scopeRoadmapHits.push(hit);
      }
    }
  }
  const allRoadmapMatches = Array.from(
    new Set([...roadmapCheck.matchedRoadmapItems, ...scopeRoadmapHits])
  );
  const roadmapViolations = [...roadmapCheck.violations];
  if (allRoadmapMatches.length > 0 && roadmapViolations.length === 0) {
    roadmapViolations.push(
      `Proposed scope includes unshipped roadmapDoNotPromise item(s): ${allRoadmapMatches.join('; ')}`
    );
  }

  // StoryTeller forbidden claims check
  const storytellerForbiddenHits = [];
  const storytellerViolations = [];
  if (narrativeText && evidence.peers.storyteller && evidence.peers.storyteller.forbiddenClaims.length > 0) {
    const stCheck = validateStorytellerAlignment(narrativeText, {
      storyteller: {
        forbiddenClaims: evidence.peers.storyteller.forbiddenClaims,
        // Avoid false-positive positioning drift on pure pricing inputs; check forbidden claims strictly
        proofPoints: [],
        positioning: [],
      },
    });
    for (const v of stCheck.violations) {
      storytellerViolations.push(v);
    }
    const lowerNarr = narrativeText.toLowerCase();
    for (const fc of evidence.peers.storyteller.forbiddenClaims) {
      if (lowerNarr.includes(fc.toLowerCase())) {
        storytellerForbiddenHits.push(fc);
      }
    }
  }

  // RedLine / INV-DC-10 check on any claims/notes
  const hardLockRes = applyHardCopyLock(narrativeText, evidence);
  const redlineViolations = [...hardLockRes.violations];
  if (narrativeText && evidence.peers.redline && evidence.peers.redline.blockedClaims.length > 0) {
    const lowerNarr = narrativeText.toLowerCase();
    for (const bc of evidence.peers.redline.blockedClaims) {
      if (lowerNarr.includes(bc.toLowerCase())) {
        redlineViolations.push(`RedLine blocked claim detected: "${bc}"`);
      }
    }
  }

  const warnings = [];
  if (pilotFeeUsd === 0 && annualConversionAcvUsd > 0) {
    warnings.push('Unpaid $0 pilot configured; DealMaker Revenue Truth Ladder prefers a bounded paid 30-day pilot.');
  }
  if (annualBuyerValueUsd === 0 && year1TotalCostUsd > 0) {
    warnings.push('No quantified buyer value provided; complete discovery quantification before issuing proposal.');
  }
  if (neverPaysBack) {
    warnings.push('Quantified annual buyer value does not exceed recurring annual cost; deal never reaches payback.');
  }

  const allViolations = [
    ...measureUpRes.violations,
    ...roadmapViolations,
    ...storytellerViolations,
    ...redlineViolations,
  ];
  const hardBlocked = redlineViolations.length > 0;
  const gateStatus = allViolations.length === 0 ? 'PASS' : 'BLOCKED';

  let pushback = null;
  if (allViolations.length > 0) {
    pushback = {
      id: hardBlocked ? 'PB-DM-PROP-01' : 'PB-DM-TCO-01',
      severity: hardBlocked ? 'hard-block' : 'critical',
      reason: allViolations.slice(0, 3).join(' | '),
    };
  }

  return {
    ok: true,
    command: 'calc-tco',
    accountSlug,
    compartment: evidence.compartment,
    enclaveId: evidence.enclaveId,
    enclaveMode,
    gateStatus,
    pricing: {
      listAnnualAcvUsd,
      discountPct,
      annualConversionAcvUsd,
      pilotDays,
      pilotFeeUsd,
      pilotCreditedToAnnual,
      implementationFeeUsd,
      oneTimeFeesUsd,
      recurringAnnualCostUsd,
      termYears,
      year1TotalCostUsd,
      totalContractValueUsd,
      annualCogsUsd,
      grossMarginPct: measureUpRes.effectiveGrossMarginPct,
    },
    roi: {
      annualBuyerValueUsd,
      year1NetBenefitUsd,
      recurringAnnualNetBenefitUsd,
      multiYearBenefitUsd,
      roiMultiple,
      roiPct,
      multiYearRoiMultiple,
      multiYearRoiPct,
      paybackMonths,
      neverPaysBack,
      pilotProjectedValueUsd,
      pilotRoiMultiple,
      annualCashflows,
    },
    measureUpCheck: {
      passed: measureUpRes.passed,
      source: evidence.marginFloors.source,
      discountPct: measureUpRes.discountPct,
      maxDiscountPct: measureUpRes.maxDiscountPct,
      effectiveGrossMarginPct: measureUpRes.effectiveGrossMarginPct,
      minGrossMarginPct: measureUpRes.minGrossMarginPct,
      minPilotAcvUsd: evidence.marginFloors.minPilotAcvUsd,
      violations: measureUpRes.violations,
    },
    scopeCheck: {
      passed: roadmapViolations.length === 0,
      proposedCount: proposedScope.length,
      matchedRoadmapItems: allRoadmapMatches,
      violations: roadmapViolations,
    },
    storytellerCheck: {
      passed: storytellerViolations.length === 0,
      forbiddenClaimHits: storytellerForbiddenHits,
      violations: storytellerViolations,
    },
    redlineCheck: {
      passed: redlineViolations.length === 0,
      hardBlocked,
      compliancePosture: evidence.attestationStatus.compliancePosture,
      recommendedCopy: HARD_COPY_LOCK_RECOMMENDATION,
      violations: redlineViolations,
    },
    warnings,
    pushback,
    externalMessageStatus: EXTERNAL_MESSAGE_LOCK,
  };
}

// ---------------------------------------------------------------------------
// 3. Evidence-Grounded Security Questionnaire Autofiller (autofill-questionnaire)
// ---------------------------------------------------------------------------

const QUESTIONNAIRE_BANKS = Object.freeze({
  'sig-lite': Object.freeze([
    {
      id: 'SIG-01',
      domain: 'compliance',
      topic: 'certification-soc2',
      targetFramework: 'soc2',
      question: 'Does the vendor hold an active, independent SOC 2 Type II or ISO 27001 certification?',
    },
    {
      id: 'SIG-02',
      domain: 'encryption',
      topic: 'encryption',
      question: 'Are customer data encryption controls implemented at rest and in transit?',
    },
    {
      id: 'SIG-03',
      domain: 'access-control',
      topic: 'access-control',
      question: 'What identity, authentication, and least-privilege access controls protect production systems?',
    },
    {
      id: 'SIG-04',
      domain: 'vulnerability-management',
      topic: 'vulnerability-management',
      question: 'Does the vendor maintain a documented vulnerability disclosure and remediation program?',
    },
    {
      id: 'SIG-05',
      domain: 'logging-monitoring',
      topic: 'logging-monitoring',
      question: 'Are security audit logs and operational monitoring controls maintained?',
    },
    {
      id: 'SIG-06',
      domain: 'availability',
      topic: 'sla-uptime',
      question: 'What is the vendor contractual uptime SLA and support response time?',
    },
    {
      id: 'SIG-07',
      domain: 'backup-dr',
      topic: 'backup-dr',
      question: 'What are the documented backup policy, RTO, and RPO targets?',
    },
    {
      id: 'SIG-08',
      domain: 'incident-response',
      topic: 'breach-notification',
      question: 'What is the documented security incident and data breach notification window?',
    },
    {
      id: 'SIG-09',
      domain: 'privacy',
      topic: 'privacy-dpa',
      question: 'Are a privacy policy, Data Processing Addendum (DPA), and data residency regions documented?',
    },
    {
      id: 'SIG-10',
      domain: 'ci-cd',
      topic: 'sdlc-supply-chain',
      question: 'Are automated testing, CI/CD security checks, and dependency/IaC controls enforced?',
    },
  ]),
  'csa-caiq': Object.freeze([
    {
      id: 'A&A-01',
      domain: 'compliance',
      topic: 'certification-general',
      targetFramework: 'soc2',
      question: 'Are independent third-party compliance audits or certifications (SOC 2 / ISO 27001 / CMMC / HIPAA) currently active?',
    },
    {
      id: 'CEK-03',
      domain: 'encryption',
      topic: 'encryption',
      question: 'Are cryptographic encryption controls applied to protect data in transit and at rest?',
    },
    {
      id: 'IAM-02',
      domain: 'access-control',
      topic: 'access-control',
      question: 'Are identity and access management policies enforced with least-privilege controls?',
    },
    {
      id: 'TVM-02',
      domain: 'vulnerability-management',
      topic: 'vulnerability-management',
      question: 'Is a vulnerability management and security disclosure policy established and enforced?',
    },
    {
      id: 'LOG-01',
      domain: 'logging-monitoring',
      topic: 'logging-monitoring',
      question: 'Are audit logging, observability, and tamper-evident provenance records enabled?',
    },
    {
      id: 'BCR-01',
      domain: 'availability',
      topic: 'sla-uptime',
      question: 'Are availability targets (uptime SLA) and support response SLAs documented and verified?',
    },
    {
      id: 'BCR-09',
      domain: 'backup-dr',
      topic: 'backup-dr',
      question: 'Are backup policies, disaster recovery plans, and RTO/RPO objectives defined?',
    },
    {
      id: 'SEF-03',
      domain: 'incident-response',
      topic: 'breach-notification',
      question: 'Is a formal security breach notification timeline documented for customer incidents?',
    },
    {
      id: 'DSP-04',
      domain: 'privacy',
      topic: 'privacy-dpa',
      question: 'Are data residency regions, DPA availability, and data handling policies defined?',
    },
    {
      id: 'CCC-01',
      domain: 'ci-cd',
      topic: 'sdlc-supply-chain',
      question: 'Are change management, reproducible IaC, rollback verification, and CI/CD gates in place?',
    },
  ]),
  hecvat: Object.freeze([
    {
      id: 'COMP-01',
      domain: 'compliance',
      topic: 'certification-hecvat',
      targetFramework: 'soc2',
      question: 'Can the vendor provide an active third-party attestation (SOC 2, ISO 27001, HIPAA, or CMMC) or readiness documentation?',
    },
    {
      id: 'DATA-02',
      domain: 'encryption',
      topic: 'encryption',
      question: 'How is institutional data encrypted in transit and at rest?',
    },
    {
      id: 'AAAI-01',
      domain: 'access-control',
      topic: 'access-control',
      question: 'What authentication, authorization, and access control safeguards are implemented?',
    },
    {
      id: 'VULN-01',
      domain: 'vulnerability-management',
      topic: 'vulnerability-management',
      question: 'How are vulnerabilities reported, tracked, and remediated?',
    },
    {
      id: 'AUDT-01',
      domain: 'logging-monitoring',
      topic: 'logging-monitoring',
      question: 'What audit logging and monitoring telemetry is captured?',
    },
    {
      id: 'AVAL-01',
      domain: 'availability',
      topic: 'sla-uptime',
      question: 'What uptime SLA and support response times are contractually documented?',
    },
    {
      id: 'DRBC-01',
      domain: 'backup-dr',
      topic: 'backup-dr',
      question: 'What backup, disaster recovery, RTO, and RPO commitments are documented?',
    },
    {
      id: 'INCD-01',
      domain: 'incident-response',
      topic: 'breach-notification',
      question: 'Within how many hours does the vendor notify customers of a confirmed data breach?',
    },
    {
      id: 'PRIV-01',
      domain: 'privacy',
      topic: 'privacy-dpa',
      question: 'What privacy policy, DPA, data residency, and subprocessor disclosures are available?',
    },
    {
      id: 'CHNG-01',
      domain: 'ci-cd',
      topic: 'sdlc-supply-chain',
      question: 'What SDLC, CI/CD testing, container hardening, and supply-chain security controls exist?',
    },
  ]),
});

function normalizeQuestionnaireFramework(raw) {
  const s = String(raw || 'sig-lite').trim().toLowerCase().replace(/[_\s]+/g, '-');
  if (s === 'sig-lite' || s === 'sig' || s === 'siglite') return 'sig-lite';
  if (s === 'csa-caiq' || s === 'caiq' || s === 'csacaiq') return 'csa-caiq';
  if (s === 'hecvat' || s === 'hecvat-lite' || s === 'hecvat-full') return 'hecvat';
  throw new Error(`Unsupported questionnaire framework "${raw}". Supported: ${SUPPORTED_FRAMEWORKS.join(', ')}`);
}

function getQuestionnaireBank(framework) {
  const norm = normalizeQuestionnaireFramework(framework);
  return QUESTIONNAIRE_BANKS[norm].map((q) => Object.assign({}, q));
}

function detectRequestedComplianceFramework(text) {
  const s = String(text || '');
  if (/\bsoc\s*2\s*type\s*(?:ii|2)\b/i.test(s)) return 'soc2-type-ii';
  if (/\bsoc\s*2\s*type\s*(?:i|1)\b/i.test(s)) return 'soc2-type-i';
  if (/\bsoc\s*2\b/i.test(s)) return 'soc2';
  if (/\bcmmc(?:\s*2\.0)?\s*level\s*([1-3])\b/i.test(s)) {
    const m = s.match(/level\s*([1-3])\b/i);
    return `cmmc-level-${m[1]}`;
  }
  if (/\bcmmc\b/i.test(s)) return 'cmmc';
  if (/\bhipaa\b/i.test(s)) return 'hipaa';
  if (/\biso\s*27001\b/i.test(s)) return 'iso-27001';
  if (/\bfedramp\b/i.test(s)) return 'fedramp';
  if (/\bpci[\s-]*dss\b/i.test(s)) return 'pci-dss';
  return null;
}

function classifyQuestionTopic(q) {
  const explicitTopic = String((q && q.topic) || '').trim().toLowerCase();
  if (explicitTopic) return explicitTopic;
  const domain = String((q && q.domain) || '').trim().toLowerCase();
  const text = `${domain} ${String((q && q.question) || '')}`.toLowerCase();

  if (
    domain === 'compliance' ||
    /\b(?:soc\s*2|cmmc|hipaa|iso\s*27001|fedramp|pci[\s-]*dss|certif\w*|attestation|auditor)\b/i.test(text)
  ) {
    return 'certification-general';
  }
  if (domain === 'incident-response' || /\b(?:breach|incident\s+notif\w*|notify\s+customers)\b/i.test(text)) {
    return 'breach-notification';
  }
  if (domain === 'availability' || /\b(?:uptime|availability|sla|support\s+response)\b/i.test(text)) {
    return 'sla-uptime';
  }
  if (domain === 'backup-dr' || /\b(?:backup|disaster\s+recovery|\brto\b|\brpo\b|restore)\b/i.test(text)) {
    return 'backup-dr';
  }
  if (domain === 'encryption' || /\b(?:encrypt\w*|tls|kms|aes|cryptograph\w*)\b/i.test(text)) {
    return 'encryption';
  }
  if (domain === 'access-control' || /\b(?:access\s+control|iam|rbac|mfa|sso|authenticat\w*|least[\s-]privilege)\b/i.test(text)) {
    return 'access-control';
  }
  if (domain === 'vulnerability-management' || /\b(?:vulnerabilit\w*|cve|disclosure|patch\w*|pen[\s-]?test)\b/i.test(text)) {
    return 'vulnerability-management';
  }
  if (domain === 'logging-monitoring' || /\b(?:log\w*|audit\s+trail|monitor\w*|observabilit\w*|siem|provenance)\b/i.test(text)) {
    return 'logging-monitoring';
  }
  if (domain === 'privacy' || /\b(?:privacy|dpa|gdpr|ccpa|residency|subprocessor|retention|data\s+handling)\b/i.test(text)) {
    return 'privacy-dpa';
  }
  if (
    domain === 'ci-cd' ||
    domain === 'supply-chain' ||
    domain === 'change-management' ||
    domain === 'container-security' ||
    /\b(?:ci\/cd|sdlc|supply[\s-]chain|dependenc\w*|dockerfile|container|iac|rollback|change\s+management)\b/i.test(text)
  ) {
    return 'sdlc-supply-chain';
  }
  if (domain === 'legal' || /\b(?:license|msa|contract|indemnif\w*)\b/i.test(text)) {
    return 'legal';
  }
  return 'unmapped';
}

function uniqueSources(list) {
  return Array.from(new Set(list.filter(Boolean)));
}

function resolveRubricMatchesForQuestion(q, domain, rubricCtx) {
  if (!rubricCtx) return [];
  const matched = [];
  const seen = new Set();
  const push = (rec) => {
    if (!rec || !rec.controlId) return;
    const key = rec.controlId.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      matched.push(rec);
    }
  };

  if (Array.isArray(q && q.rubricControlIds) && rubricCtx.rubricById) {
    for (const rawId of q.rubricControlIds) {
      const rec = rubricCtx.rubricById.get(String(rawId || '').trim().toLowerCase());
      if (rec) push(rec);
    }
  }

  if (matched.length === 0 && domain && domain !== 'unmapped' && rubricCtx.rubricsByDomain) {
    const domainList = rubricCtx.rubricsByDomain.get(domain) || [];
    for (const rec of domainList.slice(0, 3)) {
      push(rec);
    }
  }

  return matched;
}

function answerSingleQuestion(q, framework, evidence, rubricCtx = null) {
  const id = sanitizeText(q.id || 'Q-01', { maxLength: 48 });
  const questionText = sanitizeText(q.question || '', { maxLength: 320 });
  const topic = classifyQuestionTopic(q);
  const domain = sanitizeText(q.domain || topic, { maxLength: 48 }).toLowerCase();
  const controls = Array.isArray(evidence.controls) ? evidence.controls : [];
  const matchedRubrics = resolveRubricMatchesForQuestion(q, domain, rubricCtx);
  const rubricControlIds = uniqueSources(matchedRubrics.map((r) => r.controlId)).slice(0, 6);

  const finalize = ({
    status,
    answer,
    certified = false,
    hardCopyLockApplied = false,
    citations = [],
    evidenceGap = null,
    compliancePosture = null,
  }) => {
    let finalAnswer = answer ? sanitizeText(answer, { maxLength: 480 }) : null;
    let lockApplied = Boolean(hardCopyLockApplied);

    if (finalAnswer) {
      const lockCheck = applyHardCopyLock(finalAnswer, evidence);
      if (lockCheck.locked) {
        finalAnswer = lockCheck.safeText;
        lockApplied = true;
      }
    }

    const res = {
      id,
      framework,
      domain,
      question: questionText,
      status,
      answer: finalAnswer,
      certified: Boolean(certified),
      hardCopyLockApplied: lockApplied,
      citations: uniqueSources(citations),
      evidenceGap: evidenceGap ? sanitizeText(evidenceGap, { maxLength: 240 }) : null,
      compartment: evidence.compartment,
    };
    if (rubricCtx) {
      res.rubricControlIds = rubricControlIds;
    }
    if (compliancePosture) {
      res.compliancePosture = compliancePosture;
    }
    return res;
  };

  // 1. Compliance / Certification questions — strict INV-DC-10 Hard Copy Lock
  if (topic.startsWith('certification')) {
    const requestedFw =
      detectRequestedComplianceFramework(questionText) ||
      (q.targetFramework ? normalizeFrameworkName(q.targetFramework) : null);
    const att = evidence.attestationStatus;

    // Check if specific framework (or any active attestation when generic) is verified active
    const matchingActive = requestedFw
      ? att.activeAttestations.filter(
          (a) => a.normalizedFramework === requestedFw || a.normalizedFramework.startsWith(`${requestedFw}-`)
        )
      : att.activeAttestations;

    if (matchingActive.length > 0 && (requestedFw ? isFrameworkCertified(evidence, requestedFw) : att.certified)) {
      const desc = matchingActive
        .map((a) => `${a.framework} verified active (auditor: ${a.auditor}${a.expiresAt ? `, valid until ${a.expiresAt}` : ''})`)
        .join('; ');
      return finalize({
        status: 'ANSWERED',
        answer: `Verified active auditor attestation recorded in .redline.json: ${desc}.`,
        certified: true,
        hardCopyLockApplied: false,
        citations: ['.redline.json'],
        evidenceGap: null,
        compliancePosture: att.compliancePosture,
      });
    }

    // Not verified active -> enforce INV-DC-10 Hard Copy Lock and emit NEEDS_VERIFICATION
    const rl = evidence.peers.redline;
    const cites = rl && rl.present ? ['.redline.json'] : [];
    const readinessNotes =
      rl && rl.present && rl.approvedClaims.length > 0
        ? ` Approved RedLine readiness statements: ${rl.approvedClaims.slice(0, 3).join('; ')}.`
        : '';
    const fwLabel = requestedFw || 'external compliance certification';
    return finalize({
      status: 'NEEDS_VERIFICATION',
      answer: `${HARD_COPY_LOCK_RECOMMENDATION}. No verified active auditor attestation for ${fwLabel} is recorded in .redline.json.${readinessNotes}`,
      certified: false,
      hardCopyLockApplied: true,
      citations: cites,
      evidenceGap: `No verified active auditor attestation for ${fwLabel} in .redline.json; INV-DC-10 Hard Copy Lock enforces "${HARD_COPY_LOCK_RECOMMENDATION}".`,
      compliancePosture: HARD_COPY_LOCK_RECOMMENDATION,
    });
  }

  // 2. Availability / Uptime SLA & Support Response — never invent SLAs or gloss over peer conflicts
  if (topic === 'sla-uptime') {
    const sla = evidence.slaBounds;
    const slaConflicts = Array.isArray(sla.conflicts)
      ? sla.conflicts.filter((c) => c.metric === 'uptimeTargetPct' || c.metric === 'supportResponseHours')
      : [];
    if (slaConflicts.length > 0) {
      return finalize({
        status: 'NEEDS_VERIFICATION',
        answer: null,
        citations: uniqueSources(slaConflicts.flatMap((c) => c.sources || [])),
        evidenceGap: slaConflicts.map((c) => c.detail).join(' | '),
      });
    }
    const parts = [];
    if (sla.uptimeTargetPct !== null) {
      parts.push(`Documented uptime target: ${sla.uptimeTargetPct}%`);
    }
    if (sla.supportResponseHours !== null) {
      parts.push(`Documented support response SLA: ${sla.supportResponseHours} hours`);
    }
    const slaControls = controls.filter((c) => c.domain === 'availability' && c.verified);
    if (parts.length > 0) {
      const cites = uniqueSources([...sla.sources, ...slaControls.map((c) => c.source)]);
      return finalize({
        status: 'ANSWERED',
        answer: `${parts.join('; ')}.`,
        citations: cites,
      });
    }
    return finalize({
      status: 'NEEDS_VERIFICATION',
      answer: null,
      citations: [],
      evidenceGap: 'No verified uptimeTargetPct or supportResponseHours found in SLA.md, .redline.json, or .infrasmith.json.',
    });
  }

  // 3. Backup / DR / RTO / RPO — never invent RTO/RPO or gloss over peer conflicts
  if (topic === 'backup-dr') {
    const sla = evidence.slaBounds;
    const drConflicts = Array.isArray(sla.conflicts)
      ? sla.conflicts.filter((c) => c.metric === 'rtoHours' || c.metric === 'rpoHours')
      : [];
    if (drConflicts.length > 0) {
      return finalize({
        status: 'NEEDS_VERIFICATION',
        answer: null,
        citations: uniqueSources(drConflicts.flatMap((c) => c.sources || [])),
        evidenceGap: drConflicts.map((c) => c.detail).join(' | '),
      });
    }
    const parts = [];
    const cites = [];
    if (evidence.peers.infrasmith && evidence.peers.infrasmith.backupPolicy) {
      parts.push(`Backup policy: ${evidence.peers.infrasmith.backupPolicy}`);
      cites.push('.infrasmith.json');
    }
    if (sla.rtoHours !== null) {
      parts.push(`RTO: ${sla.rtoHours} hours`);
      cites.push(...sla.sources);
    }
    if (sla.rpoHours !== null) {
      parts.push(`RPO: ${sla.rpoHours} hours`);
      cites.push(...sla.sources);
    }
    const backupIac = controls.filter(
      (c) =>
        c.verified &&
        (c.domain === 'backup-dr' || (c.domain === 'infrastructure' && /backup\/versioning/i.test(c.summary)))
    );
    for (const c of backupIac) {
      if (!cites.includes(c.source)) cites.push(c.source);
      if (parts.length === 0) parts.push(c.summary);
    }
    if (parts.length > 0) {
      return finalize({
        status: 'ANSWERED',
        answer: `${parts.join('; ')}.`,
        citations: cites,
      });
    }
    return finalize({
      status: 'NEEDS_VERIFICATION',
      answer: null,
      citations: [],
      evidenceGap: 'No verified backup policy, RTO, or RPO found in .infrasmith.json, SLA.md, or IaC manifests.',
    });
  }

  // 4. Incident & Breach Notification Window — never invent hours or gloss over peer conflicts
  if (topic === 'breach-notification') {
    const sla = evidence.slaBounds;
    const breachConflicts = Array.isArray(sla.conflicts)
      ? sla.conflicts.filter((c) => c.metric === 'breachNotificationHours')
      : [];
    if (breachConflicts.length > 0) {
      return finalize({
        status: 'NEEDS_VERIFICATION',
        answer: null,
        citations: uniqueSources(breachConflicts.flatMap((c) => c.sources || [])),
        evidenceGap: breachConflicts.map((c) => c.detail).join(' | '),
      });
    }
    if (sla.breachNotificationHours !== null) {
      const relevantItems = sla.items.filter((i) => i.metric === 'breachNotificationHours');
      const cites = relevantItems.length > 0 ? relevantItems.map((i) => i.source) : sla.sources;
      return finalize({
        status: 'ANSWERED',
        answer: `Documented breach notification window: ${sla.breachNotificationHours} hours.`,
        citations: cites,
      });
    }
    return finalize({
      status: 'NEEDS_VERIFICATION',
      answer: null,
      citations: [],
      evidenceGap: 'No verified breachNotificationHours found in .redline.json, .tinfoil.json, or SECURITY.md.',
    });
  }

  // 5. Encryption controls
  if (topic === 'encryption') {
    const encControls = controls.filter(
      (c) =>
        c.verified &&
        (c.domain === 'encryption' ||
          (c.domain === 'infrastructure' && /encryption-at-rest|TLS\/encryption-in-transit/i.test(c.summary)))
    );
    if (encControls.length > 0) {
      return finalize({
        status: 'ANSWERED',
        answer: encControls.slice(0, 3).map((c) => c.summary).join(' | '),
        citations: encControls.map((c) => c.source),
      });
    }
    return finalize({
      status: 'NEEDS_VERIFICATION',
      answer: null,
      citations: [],
      evidenceGap: 'No verified encryption controls found in .tinfoil.json, .infrasmith.json, or IaC manifests.',
    });
  }

  // 6. Identity & Access Control
  if (topic === 'access-control') {
    const iamControls = controls.filter((c) => c.verified && c.domain === 'access-control');
    if (iamControls.length > 0) {
      return finalize({
        status: 'ANSWERED',
        answer: iamControls.slice(0, 3).map((c) => c.summary).join(' | '),
        citations: iamControls.map((c) => c.source),
      });
    }
    return finalize({
      status: 'NEEDS_VERIFICATION',
      answer: null,
      citations: [],
      evidenceGap: 'No verified identity/access control posture found in .tinfoil.json or workspace policy files.',
    });
  }

  // 7. Vulnerability Management & Disclosure
  if (topic === 'vulnerability-management') {
    const vulnControls = controls.filter(
      (c) =>
        c.verified &&
        (c.domain === 'vulnerability-management' ||
          (c.domain === 'ci-cd' && /security\/supply-chain scanning/i.test(c.summary)))
    );
    if (vulnControls.length > 0) {
      return finalize({
        status: 'ANSWERED',
        answer: vulnControls.slice(0, 3).map((c) => c.summary).join(' | '),
        citations: vulnControls.map((c) => c.source),
      });
    }
    return finalize({
      status: 'NEEDS_VERIFICATION',
      answer: null,
      citations: [],
      evidenceGap: 'No verified vulnerability disclosure or remediation policy found in SECURITY.md or .tinfoil.json.',
    });
  }

  // 8. Logging, Monitoring & Audit Provenance
  if (topic === 'logging-monitoring') {
    const logControls = controls.filter(
      (c) =>
        c.verified &&
        (c.domain === 'logging-monitoring' ||
          (c.domain === 'infrastructure' && /audit-logging/i.test(c.summary)))
    );
    if (logControls.length > 0) {
      return finalize({
        status: 'ANSWERED',
        answer: logControls.slice(0, 3).map((c) => c.summary).join(' | '),
        citations: logControls.map((c) => c.source),
      });
    }
    return finalize({
      status: 'NEEDS_VERIFICATION',
      answer: null,
      citations: [],
      evidenceGap: 'No verified audit logging or observability evidence found in .tinfoil.json, .infrasmith.json, or .ai-audit/.',
    });
  }

  // 9. Privacy, DPA & Data Residency
  if (topic === 'privacy-dpa') {
    const privControls = controls.filter(
      (c) => c.verified && (c.domain === 'privacy' || c.key === 'data-residency')
    );
    const parts = privControls.slice(0, 3).map((c) => c.summary);
    const cites = privControls.map((c) => c.source);
    if (evidence.slaBounds.dataResidency.length > 0 && !parts.some((p) => /residency|regions/i.test(p))) {
      parts.push(`Documented data residency regions: ${evidence.slaBounds.dataResidency.join(', ')}`);
      cites.push(...evidence.slaBounds.sources);
    }
    if (evidence.peers.redline && evidence.peers.redline.subprocessors.length > 0) {
      parts.push(`Documented subprocessors: ${evidence.peers.redline.subprocessors.slice(0, 6).join(', ')}`);
      cites.push('.redline.json');
    }
    if (parts.length > 0) {
      return finalize({
        status: 'ANSWERED',
        answer: parts.join(' | '),
        citations: cites,
      });
    }
    return finalize({
      status: 'NEEDS_VERIFICATION',
      answer: null,
      citations: [],
      evidenceGap: 'No verified privacy policy, DPA status, or data residency regions found in PRIVACY.md, .redline.json, .tinfoil.json, or .infrasmith.json.',
    });
  }

  // 10. SDLC, CI/CD, Container & Supply-Chain Security
  if (topic === 'sdlc-supply-chain') {
    const sdlcDomains = new Set([
      'ci-cd',
      'supply-chain',
      'change-management',
      'container-security',
      'secret-management',
    ]);
    const sdlcControls = controls.filter(
      (c) =>
        c.verified &&
        (sdlcDomains.has(c.domain) || (c.domain === 'infrastructure' && (c.key === 'iac-reproducible' || c.key === 'iac-manifest')))
    );
    if (sdlcControls.length > 0) {
      return finalize({
        status: 'ANSWERED',
        answer: sdlcControls.slice(0, 4).map((c) => c.summary).join(' | '),
        citations: sdlcControls.map((c) => c.source),
      });
    }
    return finalize({
      status: 'NEEDS_VERIFICATION',
      answer: null,
      citations: [],
      evidenceGap: 'No verified CI/CD workflows, package.json manifest, Dockerfile, or InfraSmith/TinFoil SDLC controls found.',
    });
  }

  // 11. Legal / License / MSA
  if (topic === 'legal') {
    const legalControls = controls.filter((c) => c.verified && c.domain === 'legal');
    const parts = legalControls.map((c) => c.summary);
    const cites = legalControls.map((c) => c.source);
    if (evidence.peers.redline && evidence.peers.redline.msaAvailable === true) {
      parts.push('Master Services Agreement (MSA) available per RedLine policy');
      cites.push('.redline.json');
    }
    if (parts.length > 0) {
      return finalize({
        status: 'ANSWERED',
        answer: parts.join(' | '),
        citations: cites,
      });
    }
    return finalize({
      status: 'NEEDS_VERIFICATION',
      answer: null,
      citations: [],
      evidenceGap: 'No verified license or MSA evidence found in LICENSE or .redline.json.',
    });
  }

  // Rubric-mapped extended control domains (when offline compliance-rubrics maps a control ID
  // outside the 11 core topics): only ANSWER when verified RedLine/InfraSmith/TinFoil/repo controls
  // exist for that rubric domain; otherwise fail closed with NEEDS_VERIFICATION & INV-DC-10 lock.
  if (matchedRubrics.length > 0) {
    const hasComplianceRubric = matchedRubrics.some((r) => r.domain === 'compliance');
    if (hasComplianceRubric) {
      const rl = evidence.peers.redline;
      const cites = rl && rl.present ? ['.redline.json'] : [];
      return finalize({
        status: 'NEEDS_VERIFICATION',
        answer: `${HARD_COPY_LOCK_RECOMMENDATION}. Mapped rubric controls (${rubricControlIds.join(', ')}) require verified active auditor attestation in .redline.json.`,
        certified: false,
        hardCopyLockApplied: true,
        citations: cites,
        evidenceGap: `No verified active auditor attestation for rubric control(s) ${rubricControlIds.join(', ')}; INV-DC-10 Hard Copy Lock enforces "${HARD_COPY_LOCK_RECOMMENDATION}".`,
        compliancePosture: HARD_COPY_LOCK_RECOMMENDATION,
      });
    }

    const rubricDomains = new Set(matchedRubrics.map((r) => r.domain).filter(Boolean));
    const allowedPeerFiles = new Set(
      matchedRubrics
        .flatMap((r) => (Array.isArray(r.peerSources) ? r.peerSources : []))
        .map((p) => `.${String(p).toLowerCase()}.json`)
    );
    const allowedRepoFiles = new Set(
      matchedRubrics
        .flatMap((r) => (Array.isArray(r.repoEvidence) ? r.repoEvidence : []))
        .map((f) => String(f).toLowerCase())
    );

    const rubricBackedControls = controls.filter((c) => {
      if (!c || !c.verified) return false;
      if (!rubricDomains.has(c.domain)) return false;
      if (allowedPeerFiles.size === 0 && allowedRepoFiles.size === 0) return true;
      const srcLower = String(c.source || '').toLowerCase();
      return (
        allowedPeerFiles.has(srcLower) ||
        allowedRepoFiles.has(srcLower) ||
        allowedRepoFiles.has(path.posix.basename(srcLower)) ||
        c.domain === domain
      );
    });

    if (rubricBackedControls.length > 0) {
      return finalize({
        status: 'ANSWERED',
        answer: rubricBackedControls.slice(0, 3).map((c) => c.summary).join(' | '),
        citations: rubricBackedControls.map((c) => c.source),
      });
    }

    return finalize({
      status: 'NEEDS_VERIFICATION',
      answer: null,
      citations: [],
      evidenceGap: `No verified RedLine, InfraSmith, TinFoil, or repo evidence satisfies rubric control(s) ${rubricControlIds.join(', ')}.`,
    });
  }

  // Unmapped / unsupported control — fail closed with NEEDS_VERIFICATION
  return finalize({
    status: 'NEEDS_VERIFICATION',
    answer: null,
    citations: [],
    evidenceGap: 'No verified workspace or Crew peer store evidence maps to this questionnaire item.',
  });
}

function renderQuestionnaireMarkdown(result) {
  const lines = [
    `# DealMaker Security Questionnaire Draft (${result.framework.toUpperCase()})`,
    '',
    `- **ExternalMessage Posture:** \`${EXTERNAL_MESSAGE_LOCK}\` (Human approval required before external delivery)`,
    `- **Compartment:** \`${result.compartment}\`${result.enclaveId ? ` (Enclave: \`${result.enclaveId}\`)` : ''}`,
    `- **Compliance Posture (INV-DC-10):** ${result.compliancePosture}`,
    `- **Summary:** ${result.summary.answered} answered, ${result.summary.needsVerification} needs verification (${result.summary.total} total)`,
  ];
  if (result.datasets && result.datasets.questionnaireBank && result.datasets.complianceRubrics) {
    lines.push(
      `- **Datasets:** bank=\`${result.datasets.questionnaireBank.source}\` (${result.datasets.questionnaireBank.version || 'n/a'}), rubrics=\`${result.datasets.complianceRubrics.source}\` (${result.datasets.complianceRubrics.version || 'n/a'})`
    );
  }
  lines.push(
    '',
    '| ID | Domain | Status | Answer / Readiness Statement | Citations | Evidence Gap |',
    '| :--- | :--- | :--- | :--- | :--- | :--- |'
  );

  const esc = (v) => String(v || '—').replace(/\|/g, '\\|').replace(/\n/g, ' ');
  for (const item of result.answers) {
    lines.push(
      `| ${esc(item.id)} | ${esc(item.domain)} | ${esc(item.status)} | ${esc(item.answer)} | ${esc(item.citations.join(', '))} | ${esc(item.evidenceGap)} |`
    );
  }
  lines.push('');
  return lines.join('\n');
}

function autofillQuestionnaire(input = {}, options = {}) {
  const data = isPlainObject(input) ? input : {};
  const framework = normalizeQuestionnaireFramework(
    options.framework || data.framework || 'sig-lite'
  );
  const evidence = loadEvidenceForRun(options, data);
  const enclaveMode = Boolean(options.enclave || data.enclave || evidence.isRegulated);

  // Load offline SHA-256-verified questionnaire control bank + compliance rubrics (fail closed on tamper/security error)
  const dsOpts = buildDatasetOptions(options, data, evidence);
  const bankLoad = loadDatasetRecordsPaged(
    queryQuestionnaireBank,
    Object.assign({}, dsOpts, { framework }),
    MAX_QUESTIONNAIRE_QUESTIONS
  );
  if (!bankLoad.ok) {
    const err = bankLoad.errorResult;
    return {
      ok: false,
      command: 'autofill-questionnaire',
      framework,
      datasetId: 'csa-caiq-sig-lite',
      status: err.status || 'dataset_error',
      errorCode: err.errorCode || 'QUESTIONNAIRE_BANK_ERROR',
      error: err.error || 'Failed to verify csa-caiq-sig-lite dataset',
      compartment: evidence.compartment,
      enclaveId: evidence.enclaveId,
      enclaveMode,
      externalMessageStatus: EXTERNAL_MESSAGE_LOCK,
    };
  }

  const rubricLoad = loadDatasetRecordsPaged(queryComplianceRubrics, dsOpts, 500);
  if (!rubricLoad.ok) {
    const err = rubricLoad.errorResult;
    return {
      ok: false,
      command: 'autofill-questionnaire',
      framework,
      datasetId: 'compliance-rubrics',
      status: err.status || 'dataset_error',
      errorCode: err.errorCode || 'COMPLIANCE_RUBRICS_ERROR',
      error: err.error || 'Failed to verify compliance-rubrics dataset',
      compartment: evidence.compartment,
      enclaveId: evidence.enclaveId,
      enclaveMode,
      externalMessageStatus: EXTERNAL_MESSAGE_LOCK,
    };
  }

  const bankMeta = bankLoad.meta;
  const rubricMeta = rubricLoad.meta;

  const bankById = new Map();
  for (const item of bankLoad.records) {
    if (item && item.id) {
      bankById.set(String(item.id).trim().toLowerCase(), item);
    }
  }

  const rubricById = new Map();
  const rubricsByDomain = new Map();
  for (const rec of rubricLoad.records) {
    if (!rec) continue;
    if (rec.controlId) {
      rubricById.set(String(rec.controlId).trim().toLowerCase(), rec);
    }
    if (rec.domain) {
      const domKey = String(rec.domain).trim().toLowerCase();
      if (!rubricsByDomain.has(domKey)) {
        rubricsByDomain.set(domKey, []);
      }
      rubricsByDomain.get(domKey).push(rec);
    }
  }
  const rubricCtx = { rubricById, rubricsByDomain };

  let rawQuestions;
  if (Array.isArray(data.questions) && data.questions.length > 0) {
    rawQuestions = data.questions.slice(0, MAX_QUESTIONNAIRE_QUESTIONS).map((q, idx) => {
      const normalizedQ =
        typeof q === 'string'
          ? { id: `Q-${String(idx + 1).padStart(2, '0')}`, question: q }
          : isPlainObject(q)
            ? Object.assign({}, q)
            : { id: `Q-${String(idx + 1).padStart(2, '0')}`, question: String(q) };
      const lookupId = String(normalizedQ.id || normalizedQ.controlId || '').trim().toLowerCase();
      const bankMatch = lookupId ? bankById.get(lookupId) : null;
      if (bankMatch) {
        if (!normalizedQ.id) normalizedQ.id = bankMatch.id;
        if (!normalizedQ.domain && bankMatch.domain) normalizedQ.domain = bankMatch.domain;
        if (!normalizedQ.topic && bankMatch.topic) normalizedQ.topic = bankMatch.topic;
        if (!normalizedQ.targetFramework && bankMatch.targetFramework) {
          normalizedQ.targetFramework = bankMatch.targetFramework;
        }
        if (!normalizedQ.question && bankMatch.question) normalizedQ.question = bankMatch.question;
        if (
          (!Array.isArray(normalizedQ.rubricControlIds) || normalizedQ.rubricControlIds.length === 0) &&
          Array.isArray(bankMatch.rubricControlIds) &&
          bankMatch.rubricControlIds.length > 0
        ) {
          normalizedQ.rubricControlIds = [...bankMatch.rubricControlIds];
        }
      }
      return normalizedQ;
    });
  } else if (bankMeta && bankMeta.synced && bankLoad.records.length > 0) {
    rawQuestions = bankLoad.records.map((item) => Object.assign({}, item));
  } else {
    // Graceful fallback: retain full 10-domain core bank while attaching rubric mappings from fallback dataset
    rawQuestions = getQuestionnaireBank(framework).map((q) => {
      const bankMatch = q.id ? bankById.get(String(q.id).trim().toLowerCase()) : null;
      if (bankMatch && Array.isArray(bankMatch.rubricControlIds) && bankMatch.rubricControlIds.length > 0) {
        return Object.assign({}, q, { rubricControlIds: [...bankMatch.rubricControlIds] });
      }
      return q;
    });
  }

  const totalAvailableQuestions = rawQuestions.length;
  const rawOffset = options.offset !== undefined ? options.offset : data.offset;
  const rawLimit = options.limit !== undefined ? options.limit : data.limit;
  const parsedOffset =
    rawOffset !== undefined && rawOffset !== null && Number.isFinite(Number(rawOffset))
      ? Math.max(0, Math.floor(Number(rawOffset)))
      : 0;
  const parsedLimit =
    rawLimit !== undefined && rawLimit !== null && Number.isFinite(Number(rawLimit)) && Number(rawLimit) > 0
      ? Math.min(MAX_QUESTIONNAIRE_QUESTIONS, Math.floor(Number(rawLimit)))
      : null;
  const pagedQuestions =
    parsedLimit !== null
      ? rawQuestions.slice(parsedOffset, parsedOffset + parsedLimit)
      : rawQuestions.slice(parsedOffset);

  const answers = pagedQuestions.map((q) => answerSingleQuestion(q, framework, evidence, rubricCtx));
  const answeredCount = answers.filter((a) => a.status === 'ANSWERED').length;
  const needsVerificationCount = answers.filter((a) => a.status === 'NEEDS_VERIFICATION').length;
  const hardCopyLockCount = answers.filter((a) => a.hardCopyLockApplied).length;
  const rubricMappedCount = answers.filter(
    (a) => Array.isArray(a.rubricControlIds) && a.rubricControlIds.length > 0
  ).length;
  const hasMoreQuestions = parsedOffset + answers.length < totalAvailableQuestions;

  const result = {
    ok: true,
    command: 'autofill-questionnaire',
    framework,
    compartment: evidence.compartment,
    enclaveId: evidence.enclaveId,
    enclaveMode,
    compliancePosture: evidence.attestationStatus.compliancePosture,
    certified: evidence.attestationStatus.certified,
    hardCopyLock: evidence.attestationStatus.hardCopyLock,
    recommendedCopy: HARD_COPY_LOCK_RECOMMENDATION,
    pagination: {
      totalQuestions: totalAvailableQuestions,
      offset: parsedOffset,
      limit: parsedLimit,
      returned: answers.length,
      hasMore: hasMoreQuestions,
      nextOffset: hasMoreQuestions ? parsedOffset + answers.length : null,
    },
    datasets: {
      questionnaireBank: {
        datasetId: 'csa-caiq-sig-lite',
        status: bankMeta.status,
        synced: Boolean(bankMeta.synced),
        fallbackUsed: Boolean(bankMeta.fallbackUsed),
        source: bankMeta.source,
        version: bankMeta.version || null,
        sha256: bankMeta.sha256 || null,
      },
      complianceRubrics: {
        datasetId: 'compliance-rubrics',
        status: rubricMeta.status,
        synced: Boolean(rubricMeta.synced),
        fallbackUsed: Boolean(rubricMeta.fallbackUsed),
        source: rubricMeta.source,
        version: rubricMeta.version || null,
        sha256: rubricMeta.sha256 || null,
        loadedCount: rubricLoad.records.length,
        mappedQuestionsCount: rubricMappedCount,
      },
    },
    summary: {
      total: answers.length,
      totalAvailable: totalAvailableQuestions,
      answered: answeredCount,
      needsVerification: needsVerificationCount,
      hardCopyLockAppliedCount: hardCopyLockCount,
      rubricMappedCount,
      conflictsCount: Array.isArray(evidence.conflicts) ? evidence.conflicts.length : 0,
      sourcesUsed: uniqueSources(answers.flatMap((a) => a.citations)),
    },
    answers,
    artifactPath: null,
    externalMessageStatus: EXTERNAL_MESSAGE_LOCK,
  };

  // Optional artifact export when --out or exportArtifact is requested
  const outArg = options.out || data.out || null;
  if (outArg || data.exportArtifact === true) {
    const extFormat = String(options.format || data.format || '').trim().toLowerCase();
    const isJsonOut =
      extFormat === 'json' || (outArg && String(outArg).toLowerCase().endsWith('.json'));
    const defaultRel = `${LOCAL_EXPORT_DIR}/${framework}-questionnaire.${isJsonOut ? 'json' : 'md'}`;
    const safeOut = resolveSafeOutputPath(options.cwd || process.cwd(), outArg, defaultRel);
    const content = isJsonOut
      ? `${JSON.stringify(result, null, 2)}\n`
      : renderQuestionnaireMarkdown(result);
    writeFileAtomic(safeOut.absPath, content, {
      boundaryDir: safeOut.resolvedRoot,
      ensureDir: true,
      mode: 0o600,
      label: 'questionnaire export',
    });
    result.artifactPath = safeOut.relPath;
  }

  return result;
}

// ---------------------------------------------------------------------------
// 4. Dual Adaptive Proposal & 30-Day Pilot MAP Exporter (export-proposal)
// ---------------------------------------------------------------------------

function buildProposalDocument(input, evidence, icpRes, tcoRes, enclaveMode) {
  const data = isPlainObject(input) ? input : {};
  const accountSlug = toSafeSlug(data.accountSlug || data.slug || data.dealId || 'acct-proposal', 'acct-proposal');
  const dealId = sanitizeText(data.dealId || `DEAL-${accountSlug.toUpperCase().slice(0, 16)}`, {
    maxLength: 48,
  });
  const segment = sanitizeText(data.segment || 'B2B Enterprise', { maxLength: 120 });
  const buyerRole = sanitizeText(data.buyerRole || 'Technical & Economic Buyer', { maxLength: 120 });
  const painTriggerRaw = sanitizeText(
    data.painTrigger || 'Quantified operational pain verified in discovery',
    { maxLength: 280 }
  );
  const painTriggerLocked = applyHardCopyLock(painTriggerRaw, evidence);
  const painTrigger = painTriggerLocked.safeText;

  // Filter shipped scope strictly (exclude anything matching roadmapDoNotPromise)
  const roadmapList = evidence.roadmapDoNotPromise.map((r) => r.item);
  const requestedScope = sanitizeStringList(
    data.scopeItems || data.deliverables || data.shippedScope || [],
    null,
    48,
    240
  );
  const evidenceShipped = evidence.shippedCapabilities.map((s) => s.capability);
  const candidateScope = requestedScope.length > 0 ? requestedScope : evidenceShipped;

  const inScopeShipped = [];
  const excludedScopeItems = [...roadmapList];

  for (const item of candidateScope) {
    const check = detectRoadmapOverpromise(item, { roadmapDoNotPromise: roadmapList });
    if (check.matchedRoadmapItems.length > 0) {
      if (!excludedScopeItems.includes(item)) excludedScopeItems.push(item);
    } else {
      const locked = applyHardCopyLock(item, evidence);
      inScopeShipped.push(locked.safeText);
    }
  }

  // Default 30-day pilot MAP weeks (buyer-overridable, sanitized)
  const defaultMap = [
    {
      week: 'Week 1',
      milestone: 'Environment setup, security readiness packet review, and baseline KPI capture',
      vendorOwner: 'DealMaker + Solutions Engineering',
      buyerOwner: 'Technical Champion + Security Reviewer',
      exitSignal: 'Workspace deployed with shipped scope and baseline metrics logged',
    },
    {
      week: 'Week 2',
      milestone: 'Production-like workflow validation against verified discovery pain trigger',
      vendorOwner: 'Solutions Engineering',
      buyerOwner: 'Technical Champion',
      exitSignal: 'Primary workflow completes end-to-end with zero unshipped dependencies',
    },
    {
      week: 'Week 3',
      milestone: 'ROI & operational telemetry checkpoint plus RedLine DPA/MSA alignment',
      vendorOwner: 'DealMaker + RedLine',
      buyerOwner: 'Economic Buyer + Legal/Procurement',
      exitSignal: 'Measured time/cost delta meets agreed pilot success threshold',
    },
    {
      week: 'Week 4',
      milestone: 'Executive readout, binary exit criteria verification, and annual conversion decision',
      vendorOwner: 'DealMaker + UserChamp',
      buyerOwner: 'Economic Buyer + Champion',
      exitSignal: 'Signed conversion order form or clean documented off-ramp',
    },
  ];

  const rawPilotMap =
    Array.isArray(data.pilotMap) && data.pilotMap.length > 0
      ? data.pilotMap.slice(0, 12).map((row, idx) => ({
          week: sanitizeText((row && row.week) || `Week ${idx + 1}`, { maxLength: 32 }),
          milestone: sanitizeText((row && row.milestone) || '', { maxLength: 240 }),
          vendorOwner: sanitizeText((row && row.vendorOwner) || 'Vendor', { maxLength: 96 }),
          buyerOwner: sanitizeText((row && row.buyerOwner) || 'Buyer Champion', { maxLength: 96 }),
          exitSignal: sanitizeText((row && row.exitSignal) || '', { maxLength: 200 }),
        }))
      : defaultMap;

  const extraHardCopyViolations = [...painTriggerLocked.violations];
  const rawProposalTexts = [painTriggerRaw];

  const pilotMap = rawPilotMap.map((row) => {
    rawProposalTexts.push(row.milestone, row.exitSignal);
    const msLock = applyHardCopyLock(row.milestone, evidence);
    const exLock = applyHardCopyLock(row.exitSignal, evidence);
    extraHardCopyViolations.push(...msLock.violations, ...exLock.violations);
    return {
      week: row.week,
      milestone: msLock.safeText,
      vendorOwner: row.vendorOwner,
      buyerOwner: row.buyerOwner,
      exitSignal: exLock.safeText,
    };
  });

  const rawExitCriteria = sanitizeStringList(
    data.exitCriteria || [
      'Shipped pilot deliverables operate in buyer environment with zero unshipped dependencies',
      'Quantified pilot value validates positive payback within 12 months',
      'RedLine security/DPA readiness review signed off by buyer security stakeholder',
    ],
    null,
    12,
    240
  );
  const exitCriteria = rawExitCriteria.map((item) => {
    rawProposalTexts.push(item);
    const locked = applyHardCopyLock(item, evidence);
    extraHardCopyViolations.push(...locked.violations);
    return locked.safeText;
  });

  const executiveSummaryRaw = sanitizeText(
    data.executiveSummary ||
      `Scoped ${tcoRes.pricing.pilotDays}-day paid pilot proposal for ${accountSlug} (${segment}) addressing: ${painTrigger}. Every deliverable is strictly limited to verified shipped capabilities with transparent commercial terms and explicit binary exit criteria.`,
    { maxLength: 600 }
  );
  const execSummaryLocked = applyHardCopyLock(executiveSummaryRaw, evidence);
  extraHardCopyViolations.push(...execSummaryLocked.violations);

  const redlinePreflight = validateRedlinePreflight(
    {
      proposalText: [executiveSummaryRaw, ...inScopeShipped, ...rawProposalTexts].join('\n'),
      redlinePreflightStatus: data.redlinePreflightStatus || (evidence.peers.redline.present ? 'verified' : 'pending-review'),
    },
    {
      redline: {
        approvedClaims: evidence.peers.redline.approvedClaims,
        blockedClaims: evidence.peers.redline.blockedClaims,
        requiredClauses: evidence.peers.redline.requiredClauses,
        verifiedCertifications: evidence.attestationStatus.activeAttestations.map((a) => a.framework),
        compliancePosture: evidence.attestationStatus.compliancePosture,
      },
    }
  );
  if (extraHardCopyViolations.length > 0) {
    const existing = Array.isArray(redlinePreflight.violations) ? redlinePreflight.violations : [];
    for (const v of extraHardCopyViolations) {
      if (!existing.includes(v)) existing.push(v);
    }
    redlinePreflight.violations = existing;
    redlinePreflight.passed = false;
    redlinePreflight.hardBlocked = true;
  }

  const complianceSummary = evidence.attestationStatus.certified
    ? `Verified active auditor attestations recorded in .redline.json: ${evidence.attestationStatus.activeAttestations.map((a) => `${a.framework} (${a.auditor})`).join('; ')}.`
    : `${HARD_COPY_LOCK_RECOMMENDATION}. No unverified third-party certification is claimed; all security controls are backed by verifiable workspace/peer evidence.`;

  const slaSummary = evidence.slaBounds.verified
    ? {
        verified: true,
        uptimeTargetPct: evidence.slaBounds.uptimeTargetPct,
        rtoHours: evidence.slaBounds.rtoHours,
        rpoHours: evidence.slaBounds.rpoHours,
        supportResponseHours: evidence.slaBounds.supportResponseHours,
        breachNotificationHours: evidence.slaBounds.breachNotificationHours,
        dataResidency: evidence.slaBounds.dataResidency,
        sources: evidence.slaBounds.sources,
      }
    : {
        verified: false,
        note: 'NEEDS_VERIFICATION — no verified SLA bounds present in SLA.md, .redline.json, or .infrasmith.json; do not invent SLAs.',
      };

  const dealEnvelope = formatDealEnvelope({
    id: dealId,
    stage: 'proposal',
    icpScore: icpRes.score,
    externalMessageStatus: EXTERNAL_MESSAGE_LOCK,
    accountSlug,
    segment,
    painTrigger,
    verifiedExitCriteria: exitCriteria[0] || '',
    nextAction: 'Human confirms ExternalMessage send before external delivery',
    storytellerAligned: tcoRes.storytellerCheck.passed,
    redlinePreflightStatus: redlinePreflight.passed ? 'verified' : 'pending-review',
    winProbabilityPct: clampNumber(data.winProbabilityPct, 0, 100, 40),
  });

  return {
    schemaVersion: 1,
    artifactType: 'dealmaker-proposal',
    externalMessageStatus: EXTERNAL_MESSAGE_LOCK,
    externalSendPolicy: EXTERNAL_SEND_POLICY,
    themePosture: 'dual-adaptive',
    palette: DUAL_ADAPTIVE_PALETTE,
    compartment: evidence.compartment,
    enclaveId: evidence.enclaveId,
    enclaveMode,
    crossCustomerCommercialAnecdotesAllowed: !enclaveMode && !evidence.isRegulated,
    dealId,
    accountSlug,
    segment,
    buyerRole,
    painTrigger,
    executiveSummary: execSummaryLocked.safeText,
    icp: {
      score: icpRes.score,
      verdict: icpRes.verdict,
      breakdown: icpRes.breakdown,
    },
    shippedScope: inScopeShipped,
    explicitNonGoals: excludedScopeItems,
    vibesReadOnlyProvenance: evidence.vibes.present
      ? {
          present: true,
          attestationsCount: evidence.vibes.attestationsCount,
          annotationsCount: evidence.vibes.annotationsCount,
          note: 'Local read-only .ai-audit/ readiness provenance only; not external certification.',
        }
      : { present: false },
    pilotMap,
    exitCriteria,
    commercialTerms: {
      pricing: tcoRes.pricing,
      roi: tcoRes.roi,
      measureUpCheck: tcoRes.measureUpCheck,
    },
    securityAndComplianceAppendix: {
      compliancePosture: evidence.attestationStatus.compliancePosture,
      certified: evidence.attestationStatus.certified,
      hardCopyLock: evidence.attestationStatus.hardCopyLock,
      summary: complianceSummary,
      slaBounds: slaSummary,
      dpaAvailable: evidence.peers.redline.dpaAvailable,
      msaAvailable: evidence.peers.redline.msaAvailable,
      requiredClauses: evidence.peers.redline.requiredClauses,
    },
    preflight: {
      gateStatus:
        tcoRes.gateStatus === 'PASS' && !redlinePreflight.hardBlocked && icpRes.verdict !== 'DISQUALIFIED'
          ? 'READY_FOR_HUMAN_REVIEW'
          : 'NEEDS_REMEDIATION',
      icpVerdict: icpRes.verdict,
      measureUpPassed: tcoRes.measureUpCheck.passed,
      storytellerPassed: tcoRes.storytellerCheck.passed,
      roadmapClean: tcoRes.scopeCheck.passed,
      redlinePassed: redlinePreflight.passed,
      redlineHardBlocked: redlinePreflight.hardBlocked,
      hardCopyLockEnforced: evidence.attestationStatus.hardCopyLock,
    },
    dealEnvelope,
  };
}

function renderProposalMarkdown(doc) {
  const lines = [
    `# Proposal & ${doc.commercialTerms.pricing.pilotDays}-Day Pilot Mutual Action Plan — \`${doc.accountSlug}\``,
    '',
    `> **ExternalMessage Lock:** \`${doc.externalMessageStatus}\` (\`${doc.externalSendPolicy}\`) — Human confirmation is strictly required before sending externally.`,
    `> **Dual Adaptive Theme:** Briefing Light (\`${doc.palette.briefingLight.ground}\` / \`${doc.palette.briefingLight.primary}\` / \`${doc.palette.briefingLight.accent}\`) · Deal-Room Dark (\`${doc.palette.dealRoomDark.ground}\` / \`${doc.palette.dealRoomDark.primary}\` / \`${doc.palette.dealRoomDark.accent}\`)`,
    `> **Compartment Posture:** \`${doc.compartment}\`${doc.enclaveId ? ` · Enclave \`${doc.enclaveId}\`` : ''}${doc.enclaveMode ? ' · Enclave isolation active (zero cross-customer commercial anecdotes)' : ''}`,
    '',
    '## 1. Executive Summary & Quantified Pain',
    '',
    doc.executiveSummary,
    '',
    `- **Account Slug:** \`${doc.accountSlug}\` (${doc.segment})`,
    `- **Buyer Role:** ${doc.buyerRole}`,
    `- **Verified Pain Trigger:** ${doc.painTrigger}`,
    `- **ICP Qualification:** ${doc.icp.verdict} (${doc.icp.score}/100)`,
    '',
    '## 2. Shipped Capabilities Included (In Scope)',
    '',
  ];

  if (doc.shippedScope.length > 0) {
    for (const item of doc.shippedScope) {
      lines.push(`- ${item}`);
    }
  } else {
    lines.push('- *NEEDS_VERIFICATION: Populate `shippedCapabilities` in `.dealmaker.json` before finalizing scope.*');
  }

  if (doc.vibesReadOnlyProvenance.present) {
    lines.push(
      `- *Release Provenance (read-only \`.ai-audit/\`):* ${doc.vibesReadOnlyProvenance.attestationsCount} attestations, ${doc.vibesReadOnlyProvenance.annotationsCount} annotations (local readiness provenance only).`
    );
  }

  lines.push('', '## 3. Explicit Non-Goals (Out of Scope)', '');
  if (doc.explicitNonGoals.length > 0) {
    for (const item of doc.explicitNonGoals) {
      lines.push(`- **Excluded (Roadmap / Out of Scope):** ${item}`);
    }
  } else {
    lines.push('- Any unbuilt roadmap features, custom forks, or unverified third-party certifications are explicitly excluded.');
  }

  lines.push(
    '',
    `## 4. ${doc.commercialTerms.pricing.pilotDays}-Day Pilot Mutual Action Plan (MAP)`,
    '',
    '| Week | Milestone | Vendor Owner | Buyer Owner | Binary Exit Signal |',
    '| :--- | :--- | :--- | :--- | :--- |'
  );
  const esc = (v) => String(v || '—').replace(/\|/g, '\\|').replace(/\n/g, ' ');
  for (const row of doc.pilotMap) {
    lines.push(
      `| ${esc(row.week)} | ${esc(row.milestone)} | ${esc(row.vendorOwner)} | ${esc(row.buyerOwner)} | ${esc(row.exitSignal)} |`
    );
  }

  lines.push('', '### Binary Pilot-to-Annual Conversion Exit Criteria', '');
  for (const crit of doc.exitCriteria) {
    lines.push(`- [ ] ${crit}`);
  }

  const p = doc.commercialTerms.pricing;
  const r = doc.commercialTerms.roi;
  const mu = doc.commercialTerms.measureUpCheck;
  lines.push(
    '',
    '## 5. Commercial Terms & ROI Case',
    '',
    '| Metric | Value |',
    '| :--- | :--- |',
    `| List Annual ACV | $${p.listAnnualAcvUsd.toLocaleString('en-US')} |`,
    `| Discount | ${p.discountPct}% (MeasureUp ceiling <= ${mu.maxDiscountPct}%) |`,
    `| Annual Conversion ACV | $${p.annualConversionAcvUsd.toLocaleString('en-US')} |`,
    `| ${p.pilotDays}-Day Paid Pilot Fee | $${p.pilotFeeUsd.toLocaleString('en-US')} (${p.pilotCreditedToAnnual ? 'credited to Year 1' : 'separate'}) |`,
    `| Year 1 Total Cost (TCO) | $${p.year1TotalCostUsd.toLocaleString('en-US')} |`,
    `| ${p.termYears}-Year Total Contract Value | $${p.totalContractValueUsd.toLocaleString('en-US')} |`,
    `| Effective Gross Margin | ${p.grossMarginPct}% (MeasureUp floor >= ${mu.minGrossMarginPct}%) |`,
    `| Quantified Annual Buyer Value | $${r.annualBuyerValueUsd.toLocaleString('en-US')} |`,
    `| Year 1 ROI Multiple | ${r.roiMultiple}x (${r.roiPct}%) |`,
    `| Estimated Payback | ${r.paybackMonths !== null ? `${r.paybackMonths} months` : (r.neverPaysBack ? 'Never (negative/zero recurring net benefit)' : 'NEEDS_VERIFICATION')} |`,
    `| MeasureUp Margin Pre-Flight | ${mu.passed ? 'PASS' : `BLOCKED (${mu.violations.join('; ')})`} |`,
    '',
    '## 6. Security & Compliance Readiness Appendix (`INV-DC-10`)',
    '',
    `- **Compliance Posture:** ${doc.securityAndComplianceAppendix.compliancePosture}`,
    `- **Attestation Summary:** ${doc.securityAndComplianceAppendix.summary}`,
    `- **DPA Available:** ${doc.securityAndComplianceAppendix.dpaAvailable === null ? 'NEEDS_VERIFICATION' : String(doc.securityAndComplianceAppendix.dpaAvailable)}`,
    `- **MSA Available:** ${doc.securityAndComplianceAppendix.msaAvailable === null ? 'NEEDS_VERIFICATION' : String(doc.securityAndComplianceAppendix.msaAvailable)}`,
    `- **SLA Bounds:** ${doc.securityAndComplianceAppendix.slaBounds.verified ? `Uptime ${doc.securityAndComplianceAppendix.slaBounds.uptimeTargetPct ?? 'N/A'}% | RTO ${doc.securityAndComplianceAppendix.slaBounds.rtoHours ?? 'N/A'}h | RPO ${doc.securityAndComplianceAppendix.slaBounds.rpoHours ?? 'N/A'}h | Support ${doc.securityAndComplianceAppendix.slaBounds.supportResponseHours ?? 'N/A'}h | Breach Notice ${doc.securityAndComplianceAppendix.slaBounds.breachNotificationHours ?? 'N/A'}h` : doc.securityAndComplianceAppendix.slaBounds.note}`,
    '',
    '---',
    '',
    '```text',
    doc.dealEnvelope,
    '```',
    ''
  );

  return lines.join('\n');
}

function exportProposal(input = {}, options = {}) {
  const data = isPlainObject(input) ? input : {};
  const evidence = loadEvidenceForRun(options, data);
  const enclaveMode = Boolean(options.enclave || data.enclave || evidence.isRegulated);
  const accountSlug = toSafeSlug(data.accountSlug || data.slug || data.dealId || 'acct-proposal', 'acct-proposal');

  // If ICP rubric scores weren't passed directly, look up matching deal in .dealmaker.json or default
  let icpInput = data;
  if (
    data.segmentMatch === undefined &&
    data.authorityMatch === undefined &&
    data.painTriggerVerified === undefined &&
    data.budgetTimelineFit === undefined &&
    Array.isArray(evidence.ledger.deals)
  ) {
    const existingDeal = evidence.ledger.deals.find(
      (d) => d.accountSlug === accountSlug || (data.dealId && d.id === data.dealId)
    );
    if (existingDeal && existingDeal.icpScore > 0) {
      icpInput = Object.assign({}, data, {
        segmentMatch: Math.round((existingDeal.icpScore / 100) * 25),
        authorityMatch: Math.round((existingDeal.icpScore / 100) * 25),
        painTriggerVerified: Math.round((existingDeal.icpScore / 100) * 30),
        budgetTimelineFit: Math.round((existingDeal.icpScore / 100) * 20),
        scale: 'points',
      });
    }
  }

  const icpRes = scoreIcp(icpInput, Object.assign({}, options, { evidence }));
  if (!icpRes || icpRes.ok === false) {
    return Object.assign(
      {},
      icpRes || { ok: false, status: 'error', error: 'ICP scoring failed' },
      { command: 'export-proposal' }
    );
  }
  const tcoRes = calcTco(data, Object.assign({}, options, { evidence }));
  const doc = buildProposalDocument(data, evidence, icpRes, tcoRes, enclaveMode);

  const outArg = options.out || data.out || null;
  let format = String(options.format || data.format || '').trim().toLowerCase();
  if (!format) {
    if (outArg && String(outArg).toLowerCase().endsWith('.json')) {
      format = 'json';
    } else {
      format = 'md';
    }
  }
  if (!['md', 'markdown', 'json', 'both'].includes(format)) {
    throw new Error(`Unsupported proposal export format "${format}". Allowed: md, json, both`);
  }
  const normalizedFormat = format === 'markdown' ? 'md' : format;

  const cwd = options.cwd || process.cwd();
  const artifacts = [];

  const writeArtifact = (targetOut, defaultRel, content, fmt) => {
    const safeOut = resolveSafeOutputPath(cwd, targetOut, defaultRel);
    const buf = Buffer.from(content, 'utf8');
    writeFileAtomic(safeOut.absPath, buf, {
      boundaryDir: safeOut.resolvedRoot,
      ensureDir: true,
      mode: 0o600,
      label: `proposal ${fmt} export`,
    });
    artifacts.push({
      path: safeOut.relPath,
      format: fmt,
      bytes: buf.length,
      sha256: crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16),
    });
  };

  if (normalizedFormat === 'both') {
    const baseOut = outArg ? String(outArg).replace(/\.(?:md|json)$/i, '') : null;
    writeArtifact(
      baseOut ? `${baseOut}.md` : null,
      `${LOCAL_EXPORT_DIR}/${accountSlug}-proposal.md`,
      renderProposalMarkdown(doc),
      'md'
    );
    writeArtifact(
      baseOut ? `${baseOut}.json` : null,
      `${LOCAL_EXPORT_DIR}/${accountSlug}-proposal.json`,
      `${JSON.stringify(doc, null, 2)}\n`,
      'json'
    );
  } else if (normalizedFormat === 'json') {
    writeArtifact(
      outArg,
      `${LOCAL_EXPORT_DIR}/${accountSlug}-proposal.json`,
      `${JSON.stringify(doc, null, 2)}\n`,
      'json'
    );
  } else {
    writeArtifact(
      outArg,
      `${LOCAL_EXPORT_DIR}/${accountSlug}-proposal.md`,
      renderProposalMarkdown(doc),
      'md'
    );
  }

  return {
    ok: true,
    command: 'export-proposal',
    accountSlug,
    dealId: doc.dealId,
    compartment: evidence.compartment,
    enclaveId: evidence.enclaveId,
    enclaveMode,
    externalMessageStatus: EXTERNAL_MESSAGE_LOCK,
    externalSendPolicy: EXTERNAL_SEND_POLICY,
    themePosture: doc.themePosture,
    format: normalizedFormat,
    artifactPath: artifacts[0] ? artifacts[0].path : null,
    artifacts,
    preflight: doc.preflight,
    tcoSummary: {
      annualConversionAcvUsd: doc.commercialTerms.pricing.annualConversionAcvUsd,
      pilotFeeUsd: doc.commercialTerms.pricing.pilotFeeUsd,
      year1TotalCostUsd: doc.commercialTerms.pricing.year1TotalCostUsd,
      grossMarginPct: doc.commercialTerms.pricing.grossMarginPct,
      roiMultiple: doc.commercialTerms.roi.roiMultiple,
      paybackMonths: doc.commercialTerms.roi.paybackMonths,
    },
    compliancePosture: doc.securityAndComplianceAppendix.compliancePosture,
  };
}

// ---------------------------------------------------------------------------
// 5. Status Command (status)
// ---------------------------------------------------------------------------

function getStatus(options = {}) {
  const evidence = loadEvidenceForRun(options, {});
  const enclaveMode = Boolean(options.enclave || evidence.isRegulated);
  const dsStatus = getDatasetStatus(buildDatasetOptions(options, {}, evidence));
  const dsSummary = isPlainObject(dsStatus && dsStatus.summary) ? dsStatus.summary : null;

  return {
    ok: true,
    command: 'status',
    engineVersion: ENGINE_VERSION,
    externalMessageStatus: EXTERNAL_MESSAGE_LOCK,
    externalSendPolicy: EXTERNAL_SEND_POLICY,
    maxOutputBytes: MAX_ENGINE_OUTPUT_BYTES,
    exportDir: LOCAL_EXPORT_DIR,
    capabilities: Object.keys(ENGINE_COMMANDS),
    supportedQuestionnaires: [...SUPPORTED_FRAMEWORKS],
    compartment: {
      active: evidence.compartment,
      enclaveId: evidence.enclaveId,
      isRegulated: evidence.isRegulated,
      enclaveMode,
      crossCustomerCommercialAnecdotesAllowed: !enclaveMode && !evidence.isRegulated,
    },
    attestation: {
      status: evidence.attestationStatus.status,
      certified: evidence.attestationStatus.certified,
      hardCopyLock: evidence.attestationStatus.hardCopyLock,
      compliancePosture: evidence.attestationStatus.compliancePosture,
      certifiedFrameworks: evidence.attestationStatus.certifiedFrameworks,
    },
    peers: {
      ledgerPresent: evidence.ledgerPresent,
      detected: evidence.detectedPeers,
      redline: evidence.peers.redline.present,
      infrasmith: evidence.peers.infrasmith.present,
      tinfoil: evidence.peers.tinfoil.present,
      storyteller: evidence.peers.storyteller.present,
      measureup: evidence.peers.measureup.present,
    },
    evidenceReadiness: {
      verified: evidence.verified,
      sourcesLoaded: evidence.summary.sourcesLoaded,
      peerStoresLoaded: evidence.summary.peerStoresLoaded,
      repoFilesLoaded: evidence.summary.repoFilesLoaded,
      controlsCount: evidence.summary.controlsCount,
      factsCount: evidence.summary.factsCount,
      shippedCapabilitiesCount: evidence.shippedCapabilities.length,
      roadmapDoNotPromiseCount: evidence.roadmapDoNotPromise.length,
      rejectedCount: evidence.summary.rejectedCount,
      vibesPresent: evidence.vibes.present,
      slaVerified: evidence.slaBounds.verified,
    },
    datasets: {
      ok: Boolean(dsStatus && dsStatus.ok),
      datasetsDirSource: (dsStatus && dsStatus.datasetsDirSource) || null,
      total: dsSummary ? dsSummary.total : DATASET_IDS.length,
      syncedCount: dsSummary ? dsSummary.syncedCount : 0,
      fallbackCount: dsSummary ? dsSummary.fallbackCount : 0,
      corruptCount: dsSummary ? dsSummary.corruptCount : 0,
      securityErrorCount: dsSummary ? dsSummary.securityErrorCount : 0,
      failedCount: dsSummary ? dsSummary.failedCount : (dsStatus && dsStatus.ok ? 0 : DATASET_IDS.length),
      allSynced: Boolean(dsSummary && dsSummary.allSynced),
      tools: (dsStatus && dsStatus.tools) || { duckdb: { available: false }, jq: { available: false } },
      items: Array.isArray(dsStatus && dsStatus.datasets)
        ? dsStatus.datasets.map((d) => ({
            id: d.id,
            status: d.status,
            synced: Boolean(d.synced),
            fallbackUsed: Boolean(d.fallbackUsed),
            source: d.source,
            version: d.version || null,
          }))
        : [],
      error: dsStatus && !dsStatus.ok && dsStatus.error ? dsStatus.error : null,
    },
    marginFloors: {
      source: evidence.marginFloors.source,
      maxDiscountPct: evidence.marginFloors.maxDiscountPct,
      minGrossMarginPct: evidence.marginFloors.minGrossMarginPct,
      baseGrossMarginPct: evidence.marginFloors.baseGrossMarginPct,
      minPilotAcvUsd: evidence.marginFloors.minPilotAcvUsd,
    },
  };
}

// ---------------------------------------------------------------------------
// 6. Offline Datasets Subcommand (datasets [status|query])
// ---------------------------------------------------------------------------

function runDatasetsCommand(input = {}, options = {}) {
  const data = isPlainObject(input) ? input : {};
  const subargs = Array.isArray(options.subargs) ? options.subargs : [];
  const rawAction =
    (subargs[0] ? String(subargs[0]).trim().toLowerCase() : '') ||
    (options.action ? String(options.action).trim().toLowerCase() : '') ||
    (data.action ? String(data.action).trim().toLowerCase() : '');

  const hasQueryParams = Boolean(
    options.q !== undefined ||
      data.q !== undefined ||
      options.naics !== undefined ||
      data.naics !== undefined ||
      options.sic !== undefined ||
      data.sic !== undefined ||
      options.code !== undefined ||
      data.code !== undefined ||
      options.domain !== undefined ||
      data.domain !== undefined ||
      options.controlId !== undefined ||
      data.controlId !== undefined ||
      options.sql !== undefined ||
      data.sql !== undefined
  );

  const action = rawAction || (hasQueryParams ? 'query' : 'status');
  if (action !== 'status' && action !== 'query') {
    const err = new Error(`Unknown datasets subcommand "${action}". Expected "status" or "query".`);
    err.exitCode = 2;
    throw err;
  }

  const dsOpts = buildDatasetOptions(options, data);
  const datasetId =
    options.dataset ||
    data.dataset ||
    data.datasetId ||
    (subargs[1] ? String(subargs[1]).trim() : null) ||
    null;

  if (action === 'status') {
    const res = getDatasetStatus(
      Object.assign({}, dsOpts, {
        dataset: datasetId || undefined,
      })
    );
    const wrapped = Object.assign({}, res, {
      command: 'datasets',
      action: 'status',
      externalMessageStatus: EXTERNAL_MESSAGE_LOCK,
    });
    if (wrapped.status === 'unknown_dataset') {
      wrapped.exitCode = 2;
    }
    if (options.out && wrapped.ok) {
      return maybeWriteAuditorArtifact(wrapped, options, `${LOCAL_EXPORT_DIR}/datasets-status.json`);
    }
    return wrapped;
  }

  if (!datasetId) {
    return {
      ok: false,
      command: 'datasets',
      action: 'query',
      datasetId: null,
      status: 'invalid_query',
      errorCode: 'MISSING_DATASET_ID',
      error: `Specify --dataset <${DATASET_IDS.join('|')}> for datasets query`,
      results: [],
      exitCode: 2,
      externalMessageStatus: EXTERNAL_MESSAGE_LOCK,
    };
  }

  const queryRes = queryDataset(
    datasetId,
    Object.assign({}, dsOpts, {
      q: options.q !== undefined ? options.q : data.q,
      limit: options.limit !== undefined ? options.limit : data.limit,
      offset: options.offset !== undefined ? options.offset : data.offset,
      framework: options.framework !== undefined ? options.framework : data.framework,
      domain: options.domain !== undefined ? options.domain : data.domain,
      controlId:
        options.controlId !== undefined
          ? options.controlId
          : (data.controlId !== undefined ? data.controlId : data.id),
      naics: options.naics !== undefined ? options.naics : data.naics,
      sic: options.sic !== undefined ? options.sic : data.sic,
      code: options.code !== undefined ? options.code : data.code,
      sql: options.sql !== undefined ? options.sql : data.sql,
      regulatedOnly: Boolean(options.regulatedOnly || data.regulatedOnly),
      maxBytes:
        options.out || options.outputFormat === 'toon'
          ? 256 * 1024
          : (options.maxOutputBytes || MAX_ENGINE_OUTPUT_BYTES),
    })
  );

  const wrapped = Object.assign({}, queryRes, {
    command: 'datasets',
    action: 'query',
    externalMessageStatus: EXTERNAL_MESSAGE_LOCK,
  });
  if (wrapped.status === 'unknown_dataset') {
    wrapped.exitCode = 2;
  }
  if (options.out && wrapped.ok) {
    return maybeWriteAuditorArtifact(
      wrapped,
      options,
      `${LOCAL_EXPORT_DIR}/${toSafeSlug(datasetId, 'dataset')}-query.json`
    );
  }
  return wrapped;
}

// ---------------------------------------------------------------------------
// 7. Read-Only CRM & Firmographic Connectors Subcommand (connectors [list|check|validate])
// ---------------------------------------------------------------------------

function hasCustomConnectorConfigPayload(data) {
  if (!isPlainObject(data)) return false;
  const metaOnlyKeys = new Set(['action', 'connector', 'connectorId', 'enclave', 'compartment', 'enclaveId', 'templatesPath']);
  return Object.keys(data).some((k) => !metaOnlyKeys.has(k));
}

function runConnectorsCommand(input = {}, options = {}) {
  const data = isPlainObject(input) ? input : {};
  const subargs = Array.isArray(options.subargs) ? options.subargs : [];
  const rawAction =
    (subargs[0] ? String(subargs[0]).trim().toLowerCase() : '') ||
    (options.action ? String(options.action).trim().toLowerCase() : '') ||
    (data.action ? String(data.action).trim().toLowerCase() : '');

  const action = rawAction || 'list';
  if (action !== 'list' && action !== 'check' && action !== 'validate') {
    const err = new Error(
      `Unknown connectors subcommand "${action}". Expected "list", "check", or "validate".`
    );
    err.exitCode = 2;
    throw err;
  }

  const envObj = options.env || process.env;
  const ctx = resolveCompartmentContext(options, data);
  const envEnclave = String((envObj && envObj.CREW_ENCLAVE) || '').trim() === '1';
  const rawEnvCompartment =
    !options.compartment && !data.compartment && envObj && typeof envObj.CREW_COMPARTMENT === 'string' && envObj.CREW_COMPARTMENT.trim()
      ? envObj.CREW_COMPARTMENT.trim().toLowerCase()
      : null;
  const compartment = ctx.requestedCompartment || rawEnvCompartment || 'commercial';
  const enclaveMode = Boolean(
    ctx.enclaveFlag || envEnclave || REGULATED_COMPARTMENTS.includes(compartment) || !ALLOWED_COMPARTMENTS.includes(compartment)
  );
  const connectorId =
    options.connector ||
    data.connector ||
    data.connectorId ||
    (subargs[1] ? String(subargs[1]).trim().toLowerCase() : null) ||
    null;

  const workspaceRoot = path.resolve(options.cwd || process.cwd());
  let templatesPath = options.templates || data.templatesPath || undefined;
  let templatesBoundaryDir;
  if (templatesPath) {
    templatesBoundaryDir = workspaceRoot;
    if (!path.isAbsolute(String(templatesPath))) {
      templatesPath = path.resolve(workspaceRoot, String(templatesPath));
    }
  }

  if (action === 'list') {
    const loaded = loadConnectorTemplates({ templatesPath, boundaryDir: templatesBoundaryDir });
    if (!loaded.ok) {
      return {
        ok: false,
        command: 'connectors',
        action: 'list',
        status: loaded.status,
        error: loaded.error,
        violations: loaded.violations,
        enclaveMode,
        compartment,
        count: 0,
        connectors: [],
        externalMessageStatus: EXTERNAL_MESSAGE_LOCK,
      };
    }

    let items = loaded.templates;
    if (connectorId) {
      items = items.filter((t) => t.id === connectorId);
      if (items.length === 0) {
        return {
          ok: false,
          command: 'connectors',
          action: 'list',
          status: 'unknown_connector',
          exitCode: 2,
          error: `Unknown connector "${sanitizeText(connectorId, { maxLength: 64 })}"`,
          enclaveMode,
          compartment,
          count: 0,
          connectors: [],
          externalMessageStatus: EXTERNAL_MESSAGE_LOCK,
        };
      }
    }

    const wrapped = {
      ok: true,
      command: 'connectors',
      action: 'list',
      schemaVersion: loaded.schemaVersion,
      contract: loaded.contract,
      defaultReadOnly: loaded.defaultReadOnly,
      enclavePolicy: loaded.enclavePolicy,
      enclaveMode,
      compartment,
      maxOutputBytes: MAX_ENGINE_OUTPUT_BYTES,
      count: items.length,
      connectors: items.map((t) => ({
        id: t.id,
        name: t.name,
        category: t.category,
        transport: t.transport,
        readOnly: t.readOnly,
        requiredEnvVars: t.requiredEnvVars,
        optionalEnvVars: t.optionalEnvVars,
        allowedReadOperations: t.allowedReadOperations,
        blockedWriteOperations: t.blockedWriteOperations,
        enclaveAllowed: t.enclaveAllowed,
        maxResponseBytes: t.maxResponseBytes,
        fenceTag: t.fenceTag,
      })),
      externalMessageStatus: EXTERNAL_MESSAGE_LOCK,
    };

    if (options.out) {
      return maybeWriteAuditorArtifact(wrapped, options, `${LOCAL_EXPORT_DIR}/connectors-list.json`);
    }
    return wrapped;
  }

  if (action === 'check') {
    const res = checkConnectorReadiness(envObj, {
      enclave: enclaveMode,
      compartment,
      connectorId,
      templatesPath,
      boundaryDir: templatesBoundaryDir,
    });
    const wrapped = Object.assign({}, res, {
      command: 'connectors',
      action: 'check',
      externalMessageStatus: EXTERNAL_MESSAGE_LOCK,
    });
    if (options.out && wrapped.ok) {
      return maybeWriteAuditorArtifact(wrapped, options, `${LOCAL_EXPORT_DIR}/connectors-check.json`);
    }
    return wrapped;
  }

  // action === 'validate'
  if (hasCustomConnectorConfigPayload(data)) {
    if (Array.isArray(data.connectors)) {
      const results = data.connectors.map((cfg, idx) => {
        const v = validateConnectorConfig(cfg, { enclave: enclaveMode, compartment });
        return Object.assign({ index: idx }, v);
      });
      const validCount = results.filter((r) => r.ok).length;
      const wrapped = {
        ok: validCount === results.length,
        command: 'connectors',
        action: 'validate',
        enclaveMode,
        compartment,
        count: results.length,
        validCount,
        invalidCount: results.length - validCount,
        results,
        externalMessageStatus: EXTERNAL_MESSAGE_LOCK,
      };
      if (options.out && wrapped.ok) {
        return maybeWriteAuditorArtifact(wrapped, options, `${LOCAL_EXPORT_DIR}/connectors-validate.json`);
      }
      return wrapped;
    }

    const res = validateConnectorConfig(data, { enclave: enclaveMode, compartment });
    const wrapped = Object.assign({}, res, {
      command: 'connectors',
      action: 'validate',
      compartment,
      externalMessageStatus: EXTERNAL_MESSAGE_LOCK,
    });
    if (options.out && wrapped.ok) {
      return maybeWriteAuditorArtifact(wrapped, options, `${LOCAL_EXPORT_DIR}/connectors-validate.json`);
    }
    return wrapped;
  }

  const loaded = loadConnectorTemplates({ templatesPath, boundaryDir: templatesBoundaryDir });
  if (!loaded.ok) {
    return {
      ok: false,
      command: 'connectors',
      action: 'validate',
      status: loaded.status,
      error: loaded.error,
      violations: loaded.violations,
      enclaveMode,
      compartment,
      count: 0,
      validCount: 0,
      invalidCount: 0,
      results: [],
      externalMessageStatus: EXTERNAL_MESSAGE_LOCK,
    };
  }

  let targets = loaded.templates;
  if (connectorId) {
    targets = targets.filter((t) => t.id === connectorId);
    if (targets.length === 0) {
      return {
        ok: false,
        command: 'connectors',
        action: 'validate',
        status: 'unknown_connector',
        exitCode: 2,
        error: `Unknown connector "${sanitizeText(connectorId, { maxLength: 64 })}"`,
        enclaveMode,
        compartment,
        count: 0,
        validCount: 0,
        invalidCount: 0,
        results: [],
        externalMessageStatus: EXTERNAL_MESSAGE_LOCK,
      };
    }
  }

  const results = targets.map((tpl) =>
    validateConnectorConfig(tpl, {
      enclave: enclaveMode,
      compartment,
      isTemplate: true,
    })
  );
  const validCount = results.filter((r) => r.ok).length;
  const wrapped = {
    ok: validCount === results.length,
    command: 'connectors',
    action: 'validate',
    enclaveMode,
    compartment,
    count: results.length,
    validCount,
    invalidCount: results.length - validCount,
    results,
    externalMessageStatus: EXTERNAL_MESSAGE_LOCK,
  };
  if (options.out && wrapped.ok) {
    return maybeWriteAuditorArtifact(wrapped, options, `${LOCAL_EXPORT_DIR}/connectors-validate.json`);
  }
  return wrapped;
}

// ---------------------------------------------------------------------------
// Extensible Subcommand Registry & CLI Runner
// ---------------------------------------------------------------------------

function maybeWriteAuditorArtifact(result, options = {}, defaultRelPath = null) {
  const outArg = options && options.out ? String(options.out).trim() : '';
  if (!outArg) return result;
  const cwd = (options && options.cwd) || process.cwd();
  const safeOut = resolveSafeOutputPath(cwd, outArg, defaultRelPath || `${LOCAL_EXPORT_DIR}/audit.json`);
  const content = `${JSON.stringify(result, null, 2)}\n`;
  const buf = Buffer.from(content, 'utf8');
  writeFileAtomic(safeOut.absPath, buf, {
    boundaryDir: safeOut.resolvedRoot,
    ensureDir: true,
    mode: 0o600,
    label: `${result.command || 'auditor'} JSON export`,
  });
  return Object.assign({}, result, {
    artifactPath: safeOut.relPath,
    artifactBytes: buf.length,
    artifactSha256: crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16),
  });
}

const ENGINE_COMMANDS = {
  'score-icp': (input, opts) => scoreIcp(input, opts),
  'calc-tco': (input, opts) => calcTco(input, opts),
  'autofill-questionnaire': (input, opts) => autofillQuestionnaire(input, opts),
  'export-proposal': (input, opts) => exportProposal(input, opts),
  'lint-outreach': (input, opts) =>
    maybeWriteAuditorArtifact(lintOutreach(input, opts), opts, `${LOCAL_EXPORT_DIR}/outreach-lint.json`),
  'audit-pipeline': (input, opts) =>
    maybeWriteAuditorArtifact(auditPipeline(input, opts), opts, `${LOCAL_EXPORT_DIR}/pipeline-audit.json`),
  'verify-objections': (input, opts) =>
    maybeWriteAuditorArtifact(verifyObjections(input, opts), opts, `${LOCAL_EXPORT_DIR}/objections-audit.json`),
  datasets: (input, opts) => runDatasetsCommand(input, opts),
  connectors: (input, opts) => runConnectorsCommand(input, opts),
  status: (_input, opts) => getStatus(opts),
};

function parseCliArgs(argv) {
  const args = Array.isArray(argv) ? argv : [];
  const opts = {
    command: null,
    subargs: [],
    json: false,
    toon: false,
    cwd: process.cwd(),
    inputFile: null,
    inputJson: null,
    out: null,
    enclave: false,
    compartment: undefined,
    enclaveId: undefined,
    framework: undefined,
    format: undefined,
    dataset: undefined,
    q: undefined,
    limit: undefined,
    offset: undefined,
    datasetsDir: undefined,
    domain: undefined,
    controlId: undefined,
    naics: undefined,
    sic: undefined,
    code: undefined,
    sql: undefined,
    regulatedOnly: false,
    connector: undefined,
    templates: undefined,
    timeoutMs: undefined,
    help: false,
  };

  const valueFlags = new Set([
    '--cwd',
    '--input',
    '--input-json',
    '--out',
    '--compartment',
    '--enclave-id',
    '--framework',
    '--format',
    '--dataset',
    '--q',
    '--limit',
    '--offset',
    '--datasets-dir',
    '--domain',
    '--control-id',
    '--naics',
    '--sic',
    '--code',
    '--sql',
    '--connector',
    '--templates',
    '--timeout-ms',
  ]);

  let i = 0;
  while (i < args.length) {
    const token = String(args[i]);

    if (token === '--help' || token === '-h') {
      opts.help = true;
      i += 1;
      continue;
    }
    if (token === '--json') {
      opts.json = true;
      i += 1;
      continue;
    }
    if (token === '--toon') {
      opts.toon = true;
      i += 1;
      continue;
    }
    if (token === '--enclave') {
      opts.enclave = true;
      i += 1;
      continue;
    }
    if (token === '--regulated-only') {
      opts.regulatedOnly = true;
      i += 1;
      continue;
    }
    if (token.startsWith('--enclave=')) {
      const val = token.slice('--enclave='.length).trim();
      opts.enclave = val ? val : true;
      i += 1;
      continue;
    }

    // Handle --flag=value syntax
    const eqIdx = token.indexOf('=');
    if (token.startsWith('--') && eqIdx > 2) {
      const flagName = token.slice(0, eqIdx);
      const flagVal = token.slice(eqIdx + 1);
      if (valueFlags.has(flagName)) {
        assignValueFlag(opts, flagName, flagVal);
        i += 1;
        continue;
      }
      throw new Error(`Unknown CLI flag: ${flagName}`);
    }

    if (valueFlags.has(token)) {
      if (i + 1 >= args.length) {
        throw new Error(`Missing value for CLI flag: ${token}`);
      }
      assignValueFlag(opts, token, String(args[i + 1]));
      i += 2;
      continue;
    }

    if (token.startsWith('-')) {
      throw new Error(`Unknown CLI flag: ${token}`);
    }

    if (!opts.command) {
      opts.command = token.trim().toLowerCase();
    } else {
      opts.subargs.push(token);
    }
    i += 1;
  }

  return opts;
}

function assignValueFlag(opts, flagName, value) {
  switch (flagName) {
    case '--cwd':
      opts.cwd = value;
      break;
    case '--input':
      opts.inputFile = value;
      break;
    case '--input-json':
      opts.inputJson = value;
      break;
    case '--out':
      opts.out = value;
      break;
    case '--compartment':
      opts.compartment = value;
      break;
    case '--enclave-id':
      opts.enclaveId = value;
      break;
    case '--framework':
      opts.framework = value;
      break;
    case '--format':
      opts.format = value;
      break;
    case '--dataset':
      opts.dataset = value;
      break;
    case '--q':
      opts.q = value;
      break;
    case '--limit':
      opts.limit = Number(value);
      break;
    case '--offset':
      opts.offset = Number(value);
      break;
    case '--datasets-dir':
      opts.datasetsDir = value;
      break;
    case '--domain':
      opts.domain = value;
      break;
    case '--control-id':
      opts.controlId = value;
      break;
    case '--naics':
      opts.naics = value;
      break;
    case '--sic':
      opts.sic = value;
      break;
    case '--code':
      opts.code = value;
      break;
    case '--sql':
      opts.sql = value;
      break;
    case '--connector':
      opts.connector = value;
      break;
    case '--templates':
      opts.templates = value;
      break;
    case '--timeout-ms': {
      const n = Number(value);
      if (!Number.isFinite(n) || n < 0) {
        throw new Error(`Invalid --timeout-ms value: ${value}`);
      }
      opts.timeoutMs = Math.floor(n);
      break;
    }
    default:
      throw new Error(`Unknown CLI flag: ${flagName}`);
  }
}

function loadCliInput(opts) {
  if (opts.inputFile && opts.inputJson) {
    throw new Error('Specify either --input <file> or --input-json <json>, not both');
  }
  if (opts.inputJson !== null) {
    let parsed;
    try {
      parsed = JSON.parse(opts.inputJson);
    } catch (err) {
      throw new Error(`Invalid JSON in --input-json: ${err.message}`);
    }
    if (!isPlainObject(parsed)) {
      throw new Error('Expected JSON object for --input-json');
    }
    return parsed;
  }
  if (opts.inputFile) {
    return readSafeInputPayload(opts.cwd, opts.inputFile);
  }
  return {};
}

function formatHelpText() {
  return [
    `DealMaker Deterministic Local Deal Engine v${ENGINE_VERSION}`,
    '',
    'Usage:',
    '  node engine/deal-engine.js <command> [options]',
    '',
    'Commands:',
    '  score-icp                Score an account on the 0-100 deterministic ICP rubric',
    '  calc-tco                 Compute TCO, 30-day pilot ROI, MeasureUp floor & scope checks',
    '  autofill-questionnaire   Autofill sig-lite | csa-caiq | hecvat from verified workspace evidence',
    '  export-proposal          Export Dual Adaptive Markdown/JSON proposal & pilot MAP to .local/',
    '  lint-outreach            Lint outbound draft for spam/slop, brevity, StoryTeller, roadmap & INV-DC-10',
    '  audit-pipeline           Audit .dealmaker.json weighted ACV, happy-ears, floors & closed_won handoffs',
    '  verify-objections        Verify objectionPlaybook shipped/peer proofSource paths & truthfulness',
    '  datasets [status|query]  Inspect or query offline SHA-256-verified datasets (<= 8192B JSON cap)',
    '  connectors [list|check|validate] Inspect, check env readiness, or validate read-only connector configs',
    '  status                   Emit compact JSON summary of peers, evidence, datasets, and capabilities',
    '',
    'Options:',
    '  --json                   Emit compact JSON to stdout (capped at <= 8192 bytes)',
    '  --format <json|toon>     Stdout format: json (default) or toon (<= 8192B); export-proposal also accepts md|both',
    '  --toon                   Shorthand for --format toon (encode-only tabular TOON stdout, <= 8192 bytes)',
    '  --cwd <dir>              Workspace root directory (default: process.cwd())',
    '  --input <file>           Workspace-contained JSON input file',
    '  --input-json <json>      Inline JSON object payload',
    '  --out <path>             Workspace-contained output path (default: .local/<slug>-proposal.md)',
    '  --enclave                Enable regulated enclave isolation posture',
    '  --compartment <name>     Compartment: commercial | cmmc | finsec | hipaa',
    '  --enclave-id <slug>      Regulated enclave identifier slug',
    '  --framework <name>       Questionnaire framework: sig-lite | csa-caiq | hecvat',
    '  --dataset <id>           Dataset ID: compliance-rubrics | csa-caiq-sig-lite | naics-sic-firmographics',
    '  --q <term>               Search query term for datasets query',
    '  --limit <n>              Max result rows per page (default 10-15, max 50)',
    '  --offset <n>             Pagination offset for datasets query',
    '  --datasets-dir <dir>     Explicit offline datasets mirror root (default: $CREW_CONFIG_DIR/datasets)',
    '  --domain <name>          Filter rubrics/questionnaire bank by control domain',
    '  --control-id <id>        Filter rubrics/questionnaire bank by exact control ID',
    '  --naics <code>           NAICS code for score-icp / firmographics lookup',
    '  --sic <code>             SIC code for score-icp / firmographics lookup',
    '  --code <code>            Generic NAICS/SIC code for score-icp / firmographics lookup',
    '  --regulated-only         Filter naics-sic-firmographics to regulated sectors only',
    '  --sql <query>            Read-only DuckDB SELECT/WITH guard check (enclave-safe)',
    '  --connector <id>         Filter connectors list/check/validate by connector ID',
    '  --templates <path>       Custom connector templates JSON file path (O_NOFOLLOW bounded)',
    '  --timeout-ms <ms>        Wall-clock deadline in milliseconds for scans/queries (default: 15000)',
    '  --help, -h               Show this help text',
  ].join('\n');
}

function resolveDealEngineFormats(parsed) {
  const cmd = parsed.command || '';
  const rawFormat = parsed.format;
  const normFormat =
    rawFormat !== undefined && rawFormat !== null ? String(rawFormat).trim().toLowerCase() : null;

  if (
    cmd === 'export-proposal' &&
    (normFormat === 'md' || normFormat === 'markdown' || normFormat === 'both')
  ) {
    const stdoutFormat = resolveCliOutputFormat({
      format: undefined,
      toon: parsed.toon,
      json: parsed.json,
    });
    return { stdoutFormat, exportFormat: normFormat };
  }
  if (cmd === 'autofill-questionnaire' && (normFormat === 'md' || normFormat === 'markdown')) {
    const stdoutFormat = resolveCliOutputFormat({
      format: undefined,
      toon: parsed.toon,
      json: parsed.json,
    });
    return { stdoutFormat, exportFormat: normFormat };
  }

  const stdoutFormat = resolveCliOutputFormat({
    format: rawFormat,
    toon: parsed.toon,
    json: parsed.json,
  });
  const exportFormat = stdoutFormat === 'toon' ? undefined : normFormat === 'json' ? 'json' : undefined;
  return { stdoutFormat, exportFormat };
}

function runCommand(command, input = {}, options = {}) {
  const cmd = String(command || '').trim().toLowerCase();
  const handler = ENGINE_COMMANDS[cmd];
  if (!handler) {
    const err = new Error(
      `Unknown command "${command}". Available commands: ${Object.keys(ENGINE_COMMANDS).join(', ')}`
    );
    err.exitCode = 2;
    throw err;
  }
  const outputFormat =
    options.outputFormat !== undefined && options.outputFormat !== null
      ? parseOutputFormatFlag(options.outputFormat)
      : 'json';
  const maxBytes = options.maxOutputBytes || MAX_ENGINE_OUTPUT_BYTES;
  const handlerOpts =
    outputFormat === 'toon' ? Object.assign({}, options, { outputFormat: 'toon' }) : options;
  const result = handler(input, handlerOpts);
  if (outputFormat === 'toon') {
    const rawToonBytes = Buffer.byteLength(encodeToon(result), 'utf8');
    const toon = capToonPayload(result, maxBytes);
    const bytes = Buffer.byteLength(toon, 'utf8');
    return {
      result,
      outputFormat: 'toon',
      budgeted: {
        format: 'toon',
        toon,
        output: toon,
        bytes,
        truncated: rawToonBytes > maxBytes,
        payload: result,
      },
    };
  }
  const budgeted = enforceOutputBudget(result, {
    maxBytes,
    artifactPath: result && result.artifactPath ? result.artifactPath : null,
  });
  return {
    result,
    outputFormat: 'json',
    budgeted,
  };
}

function main(argv = process.argv.slice(2)) {
  // Reserve 1 byte for trailing newline so total stdout/stderr frame stays strictly <= MAX_ENGINE_OUTPUT_BYTES
  const cliMaxJsonBytes = MAX_ENGINE_OUTPUT_BYTES - 1;
  let parsed;
  let formatResolution;
  try {
    parsed = parseCliArgs(argv);
    formatResolution = resolveDealEngineFormats(parsed);
  } catch (err) {
    const safeMsg = sanitizeText(err.message, { maxLength: 320 });
    const out = enforceOutputBudget(
      {
        ok: false,
        command: null,
        error: safeMsg,
        externalMessageStatus: EXTERNAL_MESSAGE_LOCK,
      },
      { maxBytes: cliMaxJsonBytes }
    );
    process.stderr.write(`${out.json}\n`);
    return 2;
  }

  const { stdoutFormat, exportFormat } = formatResolution;

  if (parsed.help || !parsed.command) {
    const helpPayload = {
      ok: true,
      command: 'help',
      engineVersion: ENGINE_VERSION,
      capabilities: Object.keys(ENGINE_COMMANDS),
      maxOutputBytes: MAX_ENGINE_OUTPUT_BYTES,
    };
    if (stdoutFormat === 'toon') {
      process.stdout.write(`${capToonPayload(helpPayload, cliMaxJsonBytes)}\n`);
    } else if (parsed.json || (parsed.format && String(parsed.format).trim().toLowerCase() === 'json')) {
      const out = enforceOutputBudget(helpPayload, { maxBytes: cliMaxJsonBytes });
      process.stdout.write(`${out.json}\n`);
    } else {
      process.stdout.write(`${formatHelpText()}\n`);
    }
    return parsed.help ? 0 : 2;
  }

  try {
    const input = loadCliInput(parsed);
    const { result, budgeted } = runCommand(parsed.command, input, {
      cwd: parsed.cwd,
      out: parsed.out,
      enclave: parsed.enclave,
      compartment: parsed.compartment,
      enclaveId: parsed.enclaveId,
      framework: parsed.framework,
      format: exportFormat,
      outputFormat: stdoutFormat,
      dataset: parsed.dataset,
      q: parsed.q,
      limit: parsed.limit,
      offset: parsed.offset,
      datasetsDir: parsed.datasetsDir,
      domain: parsed.domain,
      controlId: parsed.controlId,
      naics: parsed.naics,
      sic: parsed.sic,
      code: parsed.code,
      sql: parsed.sql,
      regulatedOnly: parsed.regulatedOnly,
      connector: parsed.connector,
      templates: parsed.templates,
      timeoutMs: parsed.timeoutMs,
      subargs: parsed.subargs,
      strictSymlinks: false,
      maxOutputBytes: cliMaxJsonBytes,
    });
    const rendered = stdoutFormat === 'toon' ? budgeted.toon : budgeted.json;
    process.stdout.write(`${rendered}\n`);
    if (result && result.ok === false) {
      return Number.isInteger(result.exitCode) ? result.exitCode : 1;
    }
    return 0;
  } catch (err) {
    const exitCode =
      err instanceof ToonFormatError
        ? 2
        : Number.isInteger(err && err.exitCode)
          ? err.exitCode
          : 1;
    const safeMsg = sanitizeText((err && err.message) || 'Deal engine execution failed', {
      maxLength: 320,
    });
    const safeCmd = parsed.command ? sanitizeText(parsed.command, { maxLength: 64 }) : null;
    const out = enforceOutputBudget(
      {
        ok: false,
        command: safeCmd,
        error: safeMsg,
        externalMessageStatus: EXTERNAL_MESSAGE_LOCK,
      },
      { maxBytes: cliMaxJsonBytes }
    );
    process.stderr.write(`${out.json}\n`);
    return exitCode;
  }
}

if (require.main === module) {
  const code = main(process.argv.slice(2));
  process.exit(code);
}

module.exports = {
  ENGINE_VERSION,
  MAX_ENGINE_OUTPUT_BYTES,
  MAX_QUESTIONNAIRE_QUESTIONS,
  LOCAL_EXPORT_DIR,
  EXTERNAL_MESSAGE_LOCK,
  EXTERNAL_SEND_POLICY,
  SUPPORTED_FRAMEWORKS,
  DUAL_ADAPTIVE_PALETTE,
  ENGINE_COMMANDS,
  enforceOutputBudget,
  resolveSafeOutputPath,
  readSafeInputPayload,
  normalizeQuestionnaireFramework,
  getQuestionnaireBank,
  scoreIcp,
  calcTco,
  autofillQuestionnaire,
  exportProposal,
  lintOutreach,
  auditPipeline,
  verifyObjections,
  runDatasetsCommand,
  runConnectorsCommand,
  getStatus,
  parseCliArgs,
  resolveDealEngineFormats,
  runCommand,
  main,
};
