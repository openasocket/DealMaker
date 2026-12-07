'use strict';

// DealMaker Offline SHA-256-Verified Dataset Loader (engine/datasets.js).
// Zero external npm dependencies (Node.js >= 18).
//
// Integrates Crew's offline dataset store under $CREW_CONFIG_DIR/datasets/<id>/<version>/
// (current.json pointer + pinned SHA-256 manifest verification) for:
//   1. compliance-rubrics      — SOC2 / ISO 27001 / CMMC / HIPAA / FedRAMP control-readiness rubrics
//   2. csa-caiq-sig-lite       — CSA CAIQ / SIG Lite / HECVAT security-questionnaire control banks
//   3. naics-sic-firmographics — NAICS / SIC industry taxonomy, segment normalization & regulated flags
//
// Hard security & context-cost invariants:
// - Strict symlink & path-escape rejection via lib/fs-safe.js (assertNoSymlinksUnderRoot + O_NOFOLLOW)
// - Fail-closed SHA-256 checksum verification before reading/parsing (status: "corrupt_checksum")
// - Graceful compact local fallback (< 6 KiB) when dataset is not yet synced (never on tampering)
// - Enclave isolation (--enclave or regulated compartments cmmc/finsec/hipaa): zero outbound network,
//   remote URLs forbidden, DuckDB INSTALL/LOAD and remote extensions rejected
// - Optional DuckDB Parquet/JSONL acceleration with shell: false, scrubbed child env, and pure Node
//   JSON/JSONL fallback when duckdb is absent
// - Hard <= 8192-byte UTF-8 JSON output cap on every query response; zero local absolute paths leaked

const childProcess = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {
  isPlainObject,
  assertNotSymlinkIfExists,
  assertNoSymlinksUnderRoot,
  readJsonObjectNoFollow,
} = require('../lib/fs-safe');
const {
  resolveCrewConfigDir,
  findBinaryOnPath,
} = require('../hooks/tooling');
const {
  ALLOWED_COMPARTMENTS,
  REGULATED_COMPARTMENTS,
  scrubSensitiveText,
} = require('../hooks/memory');
const {
  HARD_COPY_LOCK_RECOMMENDATION,
} = require('../hooks/ledger');

const MAX_DATASET_OUTPUT_BYTES = 8192;
const MAX_MANIFEST_BYTES = 512 * 1024; // 512 KiB ceiling for current.json / manifest.json
const MAX_DATASET_FILE_BYTES = 32 * 1024 * 1024; // 32 MiB ceiling for offline dataset bundles
const MAX_FALLBACK_BYTES = 6144; // Hard < 6 KiB ceiling for builtin minimal fallback data
const READ_CHUNK_BYTES = 64 * 1024;
const DUCKDB_TIMEOUT_MS = 10000;
const DUCKDB_MAX_BUFFER_BYTES = 2 * 1024 * 1024;
const DUCKDB_MAX_SCAN_ROWS = 5000;
const O_NOFOLLOW = typeof fs.constants.O_NOFOLLOW === 'number' ? fs.constants.O_NOFOLLOW : 0;

const SAFE_DATASET_ID_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const SAFE_VERSION_RE = /^[a-zA-Z0-9](?:[a-zA-Z0-9._-]{0,62}[a-zA-Z0-9])?$/;
const SHA256_HEX_RE = /^(?:sha256:)?([a-f0-9]{64})$/i;
const REMOTE_URL_RE = /(?:^|[\s'"(=])(?:https?|s3a?|s3n|gs|gcs|az|abfs|abfss|hf|r2|ftp|ftps|sftp|httpfs|file|oss|cos|webdav|smb):\/\//i;
const DRIVE_PREFIX_RE = /^[a-zA-Z]:/;
const CONTROL_CHAR_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const GLOB_METACHAR_RE = /[*?[\]]/;

const DUCKDB_ENCLAVE_INIT_SQL =
  'SET autoinstall_known_extensions=false; SET autoload_known_extensions=false; SET allow_community_extensions=false; SET allow_unsigned_extensions=false;';

const DUCKDB_FORBIDDEN_EXTENSION_RE =
  /\b(?:install|load)\b/i;

const DUCKDB_FORBIDDEN_MUTATION_RE =
  /\b(?:install|load|attach|detach|copy|create|drop|alter|insert|update|delete|merge|truncate|pragma|call|set|reset|export|import|force|checkpoint|vacuum|secret)\b/i;

const DUCKDB_REMOTE_EXTENSION_NAMES_RE =
  /\b(?:httpfs|aws|azure|iceberg|delta|postgres_scanner|mysql_scanner|sqlite_scanner|ducklake)\b/i;

const DUCKDB_FORBIDDEN_FUNCTIONS_RE =
  /\b(?:(?:pragma|duckdb)_[a-z0-9_]+|[a-z0-9_]+_scan|read_(?!parquet\b|json_auto\b)[a-z0-9_]+|st_read|sniff_csv|glob|getenv|current_setting|parquet_metadata|parquet_schema|parquet_file_metadata|parquet_kv_metadata|http_get|http_post|which_secret|concat|concat_ws|chr|ascii|format|printf|replace|regexp_replace|base64|from_base64|decode)\s*\(/i;

const ALLOWED_CHILD_ENV_KEYS = Object.freeze([
  'PATH',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TZ',
  'TMPDIR',
  'TMP',
  'TEMP',
  'SYSTEMROOT',
  'COMSPEC',
]);

const ALLOWED_CHILD_ENV_SET = new Set(ALLOWED_CHILD_ENV_KEYS);

const SCRUBBED_ENV_KEYS = Object.freeze([
  'NODE_OPTIONS',
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'BASH_ENV',
  'ENV',
  'PROMPT_COMMAND',
  'GIT_SSH_COMMAND',
  'GIT_EXEC_PATH',
]);

const ENCLAVE_STRIPPED_ENV_KEYS = Object.freeze([
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'FTP_PROXY',
  'NO_PROXY',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SESSION_TOKEN',
  'AZURE_STORAGE_KEY',
  'AZURE_STORAGE_SAS_TOKEN',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'GITHUB_TOKEN',
  'GH_TOKEN',
  'HF_TOKEN',
]);

// ---------------------------------------------------------------------------
// Typed Dataset Descriptors (DEALMAKER_DATASETS)
// ---------------------------------------------------------------------------

const DEALMAKER_DATASETS = Object.freeze({
  'compliance-rubrics': Object.freeze({
    id: 'compliance-rubrics',
    title: 'Compliance Control-Readiness Rubrics',
    sharedCrewDataset: true,
    description:
      'SOC 2, ISO 27001, CMMC 2.0, HIPAA, and FedRAMP control-readiness rubric mappings (readiness-only; subject to INV-DC-10 Hard Copy Lock).',
    frameworks: Object.freeze(['soc2', 'iso-27001', 'cmmc', 'hipaa', 'fedramp']),
    supportedFormats: Object.freeze(['json', 'jsonl', 'parquet']),
    defaultDataFiles: Object.freeze([
      'data.jsonl',
      'rubrics.jsonl',
      'data.json',
      'rubrics.json',
      'data.parquet',
      'rubrics.parquet',
    ]),
    syncHint: 'crew datasets sync --dataset compliance-rubrics',
    enclaveCompatible: true,
    schema: Object.freeze({
      controlId: 'string',
      framework: 'string',
      domain: 'string',
      title: 'string',
      readinessCriteria: 'string',
      peerSources: 'string[]',
      repoEvidence: 'string[]',
      enclaveCompartment: 'string|null',
      posture: 'readiness-only',
    }),
  }),
  'csa-caiq-sig-lite': Object.freeze({
    id: 'csa-caiq-sig-lite',
    title: 'Security Questionnaire Control Banks (CSA CAIQ / SIG Lite / HECVAT)',
    sharedCrewDataset: false,
    description:
      'Structured CSA CAIQ, SIG Lite, and HECVAT security-questionnaire control banks mapped to verifiable evidence domains and compliance rubrics.',
    frameworks: Object.freeze(['csa-caiq', 'sig-lite', 'hecvat']),
    supportedFormats: Object.freeze(['json', 'jsonl', 'parquet']),
    defaultDataFiles: Object.freeze([
      'data.jsonl',
      'questions.jsonl',
      'data.json',
      'questions.json',
      'data.parquet',
      'questions.parquet',
    ]),
    syncHint: 'crew datasets sync --dataset csa-caiq-sig-lite',
    enclaveCompatible: true,
    schema: Object.freeze({
      id: 'string',
      framework: 'string',
      domain: 'string',
      topic: 'string',
      targetFramework: 'string|null',
      question: 'string',
      rubricControlIds: 'string[]',
    }),
  }),
  'naics-sic-firmographics': Object.freeze({
    id: 'naics-sic-firmographics',
    title: 'NAICS / SIC Firmographic Industry Taxonomy',
    sharedCrewDataset: false,
    description:
      'NAICS and SIC industry taxonomy, canonical B2B segment normalization, and regulated-sector enclave indicators (cmmc/finsec/hipaa).',
    frameworks: Object.freeze(['naics', 'sic']),
    supportedFormats: Object.freeze(['json', 'jsonl', 'parquet']),
    defaultDataFiles: Object.freeze([
      'data.jsonl',
      'naics-sic.jsonl',
      'data.json',
      'naics-sic.json',
      'data.parquet',
      'naics-sic.parquet',
    ]),
    syncHint: 'crew datasets sync --dataset naics-sic-firmographics',
    enclaveCompatible: true,
    schema: Object.freeze({
      naics: 'string',
      sic: 'string',
      title: 'string',
      sector: 'string',
      canonicalSegment: 'string',
      regulatedSector: 'boolean',
      compartments: 'string[]',
      enclaveRecommended: 'boolean',
      complianceFrameworks: 'string[]',
    }),
  }),
});

const DATASET_IDS = Object.freeze(Object.keys(DEALMAKER_DATASETS));

// ---------------------------------------------------------------------------
// Compact Built-In Minimal Fallback Schema (< 6 KiB total serialized)
// Used ONLY when $CREW_CONFIG_DIR/datasets/<id>/ has not been synced yet.
// Never used to mask checksum tampering, symlink violations, or path escapes.
// ---------------------------------------------------------------------------

const BUILTIN_FALLBACK_DATASETS = Object.freeze({
  'compliance-rubrics': Object.freeze([
    {
      controlId: 'SOC2-CC6.1',
      framework: 'soc2',
      domain: 'access-control',
      title: 'Logical Access & Least Privilege',
      readinessCriteria: 'RBAC, MFA/SSO, and least-privilege controls verified in peer stores or SECURITY.md',
      peerSources: ['redline', 'infrasmith', 'tinfoil'],
      repoEvidence: ['SECURITY.md'],
      enclaveCompartment: null,
      posture: 'readiness-only',
    },
    {
      controlId: 'SOC2-CC6.7',
      framework: 'soc2',
      domain: 'encryption',
      title: 'Encryption In Transit & At Rest',
      readinessCriteria: 'TLS 1.2+ transport and AES-256/KMS storage controls documented',
      peerSources: ['infrasmith', 'tinfoil', 'redline'],
      repoEvidence: ['SECURITY.md'],
      enclaveCompartment: null,
      posture: 'readiness-only',
    },
    {
      controlId: 'ISO27001-A.8.8',
      framework: 'iso-27001',
      domain: 'vulnerability-management',
      title: 'Vulnerability Management',
      readinessCriteria: 'Disclosure policy, patching workflow, and CI security checks verified',
      peerSources: ['tinfoil', 'redline'],
      repoEvidence: ['SECURITY.md'],
      enclaveCompartment: null,
      posture: 'readiness-only',
    },
    {
      controlId: 'CMMC-AC.L2-3.1.1',
      framework: 'cmmc',
      domain: 'access-control',
      title: 'Authorized CUI Access Control',
      readinessCriteria: 'CMMC enclave isolation and authorized CUI access readiness documented',
      peerSources: ['redline', 'infrasmith'],
      repoEvidence: ['SECURITY.md'],
      enclaveCompartment: 'cmmc',
      posture: 'readiness-only',
    },
    {
      controlId: 'HIPAA-164.312(e)',
      framework: 'hipaa',
      domain: 'encryption',
      title: 'ePHI Transmission Security',
      readinessCriteria: 'Encrypted ePHI transport and HIPAA compartment boundary readiness verified',
      peerSources: ['redline', 'infrasmith'],
      repoEvidence: ['PRIVACY.md'],
      enclaveCompartment: 'hipaa',
      posture: 'readiness-only',
    },
    {
      controlId: 'FEDRAMP-CP-9',
      framework: 'fedramp',
      domain: 'backup-dr',
      title: 'System Backup & Continuity',
      readinessCriteria: 'Backup cadence, restore tests, and RTO/RPO targets documented',
      peerSources: ['infrasmith', 'redline'],
      repoEvidence: ['SLA.md'],
      enclaveCompartment: null,
      posture: 'readiness-only',
    },
  ]),
  'csa-caiq-sig-lite': Object.freeze([
    {
      id: 'A&A-01',
      framework: 'csa-caiq',
      domain: 'compliance',
      topic: 'certification-general',
      targetFramework: 'soc2',
      question: 'Are independent compliance audits or certifications active?',
      rubricControlIds: ['SOC2-CC6.1', 'ISO27001-A.8.8'],
    },
    {
      id: 'CEK-03',
      framework: 'csa-caiq',
      domain: 'encryption',
      topic: 'encryption',
      targetFramework: null,
      question: 'Are encryption controls applied in transit and at rest?',
      rubricControlIds: ['SOC2-CC6.7', 'HIPAA-164.312(e)'],
    },
    {
      id: 'IAM-02',
      framework: 'csa-caiq',
      domain: 'access-control',
      topic: 'access-control',
      targetFramework: null,
      question: 'Are IAM and least-privilege access controls enforced?',
      rubricControlIds: ['SOC2-CC6.1', 'CMMC-AC.L2-3.1.1'],
    },
    {
      id: 'SIG-01',
      framework: 'sig-lite',
      domain: 'compliance',
      topic: 'certification-soc2',
      targetFramework: 'soc2',
      question: 'Does the vendor hold an active SOC 2 Type II or ISO 27001 certification?',
      rubricControlIds: ['SOC2-CC6.1', 'ISO27001-A.8.8'],
    },
    {
      id: 'SIG-02',
      framework: 'sig-lite',
      domain: 'encryption',
      topic: 'encryption',
      targetFramework: null,
      question: 'Are customer data encryption controls implemented at rest and in transit?',
      rubricControlIds: ['SOC2-CC6.7'],
    },
    {
      id: 'COMP-01',
      framework: 'hecvat',
      domain: 'compliance',
      topic: 'certification-hecvat',
      targetFramework: 'soc2',
      question: 'Can the vendor provide active third-party attestation or readiness docs?',
      rubricControlIds: ['SOC2-CC6.1', 'FEDRAMP-CP-9'],
    },
    {
      id: 'DATA-02',
      framework: 'hecvat',
      domain: 'encryption',
      topic: 'encryption',
      targetFramework: null,
      question: 'How is institutional data encrypted in transit and at rest?',
      rubricControlIds: ['SOC2-CC6.7'],
    },
  ]),
  'naics-sic-firmographics': Object.freeze([
    {
      naics: '511210',
      sic: '7372',
      title: 'Software Publishers',
      sector: 'Information Technology',
      canonicalSegment: 'b2b-saas',
      regulatedSector: false,
      compartments: ['commercial'],
      enclaveRecommended: false,
      complianceFrameworks: ['soc2'],
    },
    {
      naics: '541512',
      sic: '7373',
      title: 'Computer Systems Design Services',
      sector: 'Information Technology',
      canonicalSegment: 'enterprise-it',
      regulatedSector: false,
      compartments: ['commercial'],
      enclaveRecommended: false,
      complianceFrameworks: ['soc2', 'iso-27001'],
    },
    {
      naics: '518210',
      sic: '7374',
      title: 'Computing Infrastructure & Data Processing',
      sector: 'Cloud Infrastructure',
      canonicalSegment: 'cloud-infrastructure',
      regulatedSector: false,
      compartments: ['commercial'],
      enclaveRecommended: false,
      complianceFrameworks: ['soc2', 'iso-27001'],
    },
    {
      naics: '522110',
      sic: '6021',
      title: 'Commercial Banking',
      sector: 'Financial Services',
      canonicalSegment: 'financial-services',
      regulatedSector: true,
      compartments: ['finsec'],
      enclaveRecommended: true,
      complianceFrameworks: ['soc2', 'iso-27001', 'pci-dss'],
    },
    {
      naics: '622110',
      sic: '8062',
      title: 'General Medical & Surgical Hospitals',
      sector: 'Healthcare',
      canonicalSegment: 'healthcare-hospital',
      regulatedSector: true,
      compartments: ['hipaa'],
      enclaveRecommended: true,
      complianceFrameworks: ['hipaa', 'soc2'],
    },
    {
      naics: '336411',
      sic: '3721',
      title: 'Aircraft & Aerospace Manufacturing',
      sector: 'Defense & Aerospace',
      canonicalSegment: 'defense-aerospace',
      regulatedSector: true,
      compartments: ['cmmc'],
      enclaveRecommended: true,
      complianceFrameworks: ['cmmc', 'fedramp'],
    },
    {
      naics: '928110',
      sic: '9711',
      title: 'National Security & Defense',
      sector: 'Public Sector Defense',
      canonicalSegment: 'federal-defense',
      regulatedSector: true,
      compartments: ['cmmc'],
      enclaveRecommended: true,
      complianceFrameworks: ['cmmc', 'fedramp'],
    },
    {
      naics: '611310',
      sic: '8221',
      title: 'Colleges & Universities',
      sector: 'Higher Education',
      canonicalSegment: 'higher-education',
      regulatedSector: false,
      compartments: ['commercial'],
      enclaveRecommended: false,
      complianceFrameworks: ['hecvat', 'soc2'],
    },
  ]),
});

const BUILTIN_FALLBACK_BYTES = Buffer.byteLength(JSON.stringify(BUILTIN_FALLBACK_DATASETS), 'utf8');

// ---------------------------------------------------------------------------
// Utility & Hygiene Helpers
// ---------------------------------------------------------------------------

function toPosixRel(relPath) {
  return String(relPath || '').split(path.sep).join('/');
}

function sanitizeDatasetText(value, maxLength = 240) {
  if (value === null || value === undefined) return '';
  let text = String(value).replace(CONTROL_CHAR_RE, ' ');
  text = scrubSensitiveText(text, { preserveNewlines: false });
  // Scrub generic POSIX and Windows absolute filesystem paths if present in OS/CLI/DuckDB messages
  text = text.replace(
    /(?:^|[\s"'(=:])\/(?:opt|usr|etc|var|tmp|root|srv|mnt|media|Volumes|home|Users|private|github|runner|workspace)\/[^\s"'<>)]+/gi,
    (m) => (/^[\s"'(=:]/.test(m) ? `${m[0]}[REDACTED]` : '[REDACTED]')
  );
  text = text.replace(/\b[A-Za-z]:\\[^\s"'<>)]+/g, '[REDACTED]');
  text = text.replace(/\s+/g, ' ').trim();
  if (text.length > maxLength) {
    return `${sliceCodePointSafe(text, Math.max(0, maxLength - 3))}...`;
  }
  return text;
}

function sanitizeStringArray(values, maxItems = 12, maxLen = 80) {
  if (!Array.isArray(values)) return [];
  const out = [];
  const seen = new Set();
  for (const item of values) {
    if (out.length >= maxItems) break;
    const cleaned = sanitizeDatasetText(item, maxLen);
    if (cleaned && !seen.has(cleaned)) {
      seen.add(cleaned);
      out.push(cleaned);
    }
  }
  return out;
}

function sliceCodePointSafe(str, maxUnits) {
  const s = String(str == null ? '' : str);
  const cap = Math.max(0, Math.floor(maxUnits));
  if (s.length <= cap) return s;
  let end = cap;
  if (end > 0) {
    const code = s.charCodeAt(end - 1);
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
 * Enforces the hard <= 8192-byte UTF-8 JSON output cap for dataset responses.
 * Always converges strictly <= limit UTF-8 bytes without splitting surrogate pairs.
 */
function enforceDatasetOutputBudget(payload, { maxBytes = MAX_DATASET_OUTPUT_BYTES } = {}) {
  const limit = Math.max(512, Math.floor(Number(maxBytes) || MAX_DATASET_OUTPUT_BYTES));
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
  clone.overflowHint =
    'Output exceeded 8192 bytes and was compacted. Narrow --q/--limit or pass --out <path> for full extract.';

  const MAX_BUDGET_NODES = 10000;
  let budgetNodes = 0;

  const findArrayRefs = (obj, prefix = '', depth = 0, out = [], seen = new WeakSet()) => {
    if (!obj || typeof obj !== 'object' || depth > 3 || Array.isArray(obj)) return out;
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

  const arrayRefs = findArrayRefs(clone);
  for (const cap of [20, 10, 5, 3, 1, 0]) {
    if (Buffer.byteLength(JSON.stringify(clone), 'utf8') <= limit) break;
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
      if (ref.key === 'results' && typeof clone.returnedCount === 'number') {
        clone.returnedCount = ref.parent[ref.key].length;
      }
      if (Buffer.byteLength(JSON.stringify(clone), 'utf8') <= limit) break;
    }
  }

  if (truncatedFields.length > 0) {
    clone.truncatedFields = truncatedFields.slice(0, 12);
    clone.originalCounts = originalCounts;
  }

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

  for (const strCap of [200, 100, 56, 28]) {
    if (Buffer.byteLength(JSON.stringify(clone), 'utf8') <= limit) break;
    trimStrings(clone, strCap);
  }

  let finalJson = JSON.stringify(clone);
  let finalBytes = Buffer.byteLength(finalJson, 'utf8');

  if (finalBytes > limit) {
    const backstop = {
      ok: Boolean(payload && payload.ok !== false),
      datasetId: payload && payload.datasetId ? truncateStringToJsonBytes(String(payload.datasetId), 64) : null,
      status: payload && payload.status ? truncateStringToJsonBytes(String(payload.status), 48) : 'compacted',
      source: payload && payload.source ? truncateStringToJsonBytes(String(payload.source), 48) : null,
      truncated: true,
      maxOutputBytes: limit,
      originalBytes: initialBytes,
      totalMatches: typeof (payload && payload.totalMatches) === 'number' ? payload.totalMatches : undefined,
      returnedCount: 0,
      results: [],
      overflowHint: 'Compacted to fit byte budget; narrow --q/--limit or pass --out <path>.',
    };
    finalJson = JSON.stringify(backstop);
    finalBytes = Buffer.byteLength(finalJson, 'utf8');
    if (finalBytes > limit) {
      delete backstop.overflowHint;
      finalJson = JSON.stringify(backstop);
      finalBytes = Buffer.byteLength(finalJson, 'utf8');
    }
    if (finalBytes > limit) {
      const minimal = {
        ok: Boolean(payload && payload.ok !== false),
        truncated: true,
        maxOutputBytes: limit,
        results: [],
      };
      finalJson = JSON.stringify(minimal);
      finalBytes = Buffer.byteLength(finalJson, 'utf8');
      return { json: finalJson, bytes: finalBytes, truncated: true, payload: minimal };
    }
    return { json: finalJson, bytes: finalBytes, truncated: true, payload: backstop };
  }

  return { json: finalJson, bytes: finalBytes, truncated: true, payload: clone };
}

function hasRemoteUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return false;
  return REMOTE_URL_RE.test(value);
}

function resolveEnclaveContext(opts = {}) {
  const env = opts.env && typeof opts.env === 'object' ? opts.env : process.env;
  let compartment = 'commercial';
  if (typeof opts.compartment === 'string' && opts.compartment.trim()) {
    const norm = opts.compartment.trim().toLowerCase();
    if (ALLOWED_COMPARTMENTS.includes(norm)) {
      compartment = norm;
    }
  } else if (typeof opts.enclave === 'string' && opts.enclave.trim()) {
    const norm = opts.enclave.trim().toLowerCase();
    if (ALLOWED_COMPARTMENTS.includes(norm)) {
      compartment = norm;
    }
  }

  const enclaveId =
    typeof opts.enclaveId === 'string' && opts.enclaveId.trim()
      ? opts.enclaveId.trim()
      : null;

  const isRegulated = REGULATED_COMPARTMENTS.includes(compartment);
  const envEnclave = String(env.CREW_ENCLAVE || '').trim() === '1';
  const enclaveMode = Boolean(opts.enclave === true || isRegulated || enclaveId || envEnclave);

  return {
    enclaveMode,
    compartment,
    enclaveId,
    isRegulated,
  };
}

function scrubChildEnv(env = process.env, { enclave = false } = {}) {
  void enclave; // Strict allowlist applies unconditionally (enclave and non-enclave)
  const source = env && typeof env === 'object' ? env : process.env;
  const clean = {};
  for (const [key, val] of Object.entries(source)) {
    if (val === undefined || val === null) continue;
    const upper = key.toUpperCase();
    if (!ALLOWED_CHILD_ENV_SET.has(upper)) {
      continue;
    }
    clean[key] = String(val);
  }
  clean.DUCKDB_AGENT_MODE = '0';
  return clean;
}

// ---------------------------------------------------------------------------
// Bounded O_NOFOLLOW Binary Reader & SHA-256 Verification
// ---------------------------------------------------------------------------

function readBoundedBufferNoFollow(filePath, maxBytes = MAX_DATASET_FILE_BYTES, label = 'dataset file') {
  if (typeof filePath !== 'string' || !filePath || filePath.includes('\0')) {
    throw new Error(`Invalid ${label}: path must be a non-empty string without NUL bytes`);
  }
  const limit = Math.floor(Number(maxBytes));
  if (!Number.isFinite(limit) || limit <= 0) {
    throw new Error(`Invalid maxBytes for ${label}`);
  }

  const lstat = fs.lstatSync(filePath);
  if (lstat.isSymbolicLink()) {
    throw new Error(`Refusing to follow symlink for ${label}`);
  }
  if (!lstat.isFile()) {
    throw new Error(`Refusing to read non-regular file for ${label}`);
  }

  const fd = fs.openSync(filePath, fs.constants.O_RDONLY | O_NOFOLLOW);
  try {
    const fdStat = fs.fstatSync(fd);
    if (!fdStat.isFile()) {
      throw new Error(`Refusing to read non-regular file for ${label}`);
    }
    if (fdStat.size > limit) {
      throw new Error(`${label} exceeds maximum size of ${limit} bytes (${fdStat.size} bytes)`);
    }

    const chunks = [];
    let totalRead = 0;
    const scratchSize = Math.min(READ_CHUNK_BYTES, limit + 1);
    const scratch = Buffer.allocUnsafe(scratchSize);

    while (true) {
      const remaining = limit + 1 - totalRead;
      const toRead = Math.min(scratch.length, remaining);
      const bytesRead = fs.readSync(fd, scratch, 0, toRead, null);
      if (bytesRead === 0) break;
      totalRead += bytesRead;
      if (totalRead > limit) {
        throw new Error(`${label} exceeds maximum size of ${limit} bytes`);
      }
      chunks.push(Buffer.from(scratch.subarray(0, bytesRead)));
    }

    return {
      buffer: Buffer.concat(chunks, totalRead),
      stat: fdStat,
    };
  } finally {
    fs.closeSync(fd);
  }
}

function normalizeSha256Hex(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const match = trimmed.match(SHA256_HEX_RE);
  if (!match) return null;
  return match[1].toLowerCase();
}

function sha256Hex(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function sha256Matches(expectedHex, actualHex) {
  if (typeof expectedHex !== 'string' || typeof actualHex !== 'string') return false;
  if (expectedHex.length !== 64 || actualHex.length !== 64) return false;
  const a = Buffer.from(expectedHex.toLowerCase(), 'utf8');
  const b = Buffer.from(actualHex.toLowerCase(), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function validateDatasetId(datasetId) {
  if (typeof datasetId !== 'string') {
    return { ok: false, status: 'security_error', errorCode: 'INVALID_DATASET_ID', error: 'Dataset ID must be a non-empty string' };
  }
  const trimmed = datasetId.trim();
  if (
    !trimmed ||
    trimmed.includes('\0') ||
    trimmed.includes('..') ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    hasRemoteUrl(trimmed) ||
    !SAFE_DATASET_ID_RE.test(trimmed)
  ) {
    return {
      ok: false,
      status: 'security_error',
      errorCode: 'INVALID_DATASET_ID',
      error: 'Invalid dataset ID: path traversal, separators, or unsafe characters rejected',
    };
  }
  if (!Object.prototype.hasOwnProperty.call(DEALMAKER_DATASETS, trimmed)) {
    return {
      ok: false,
      status: 'unknown_dataset',
      errorCode: 'UNKNOWN_DATASET',
      error: `Unknown DealMaker dataset "${trimmed}". Supported: ${DATASET_IDS.join(', ')}`,
    };
  }
  return { ok: true, id: trimmed, descriptor: DEALMAKER_DATASETS[trimmed] };
}

function validateVersionSlug(version) {
  if (typeof version !== 'string') return null;
  const trimmed = version.trim();
  if (
    !trimmed ||
    trimmed.includes('\0') ||
    trimmed.includes('..') ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    hasRemoteUrl(trimmed) ||
    !SAFE_VERSION_RE.test(trimmed)
  ) {
    return null;
  }
  return trimmed;
}

function validateRelativeBundlePath(rawRelPath, { enclaveMode = false } = {}) {
  if (typeof rawRelPath !== 'string' || !rawRelPath.trim()) {
    return { ok: false, status: 'invalid_manifest', errorCode: 'INVALID_BUNDLE_PATH', error: 'Bundle file path must be a non-empty relative string' };
  }
  const trimmed = rawRelPath.trim();
  if (hasRemoteUrl(trimmed)) {
    return {
      ok: false,
      status: enclaveMode ? 'enclave_violation' : 'security_error',
      errorCode: 'REMOTE_URL_FORBIDDEN',
      error: 'Refusing remote URL in offline dataset bundle path',
    };
  }
  if (
    trimmed.includes('\0') ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('\\') ||
    DRIVE_PREFIX_RE.test(trimmed)
  ) {
    return {
      ok: false,
      status: 'security_error',
      errorCode: 'PATH_ESCAPE_REJECTED',
      error: 'Refusing absolute or malformed dataset bundle file path',
    };
  }
  if (GLOB_METACHAR_RE.test(trimmed)) {
    return {
      ok: false,
      status: 'security_error',
      errorCode: 'UNSAFE_BUNDLE_PATH',
      error: 'Refusing glob metacharacters in dataset bundle file path',
    };
  }
  const posixSegments = trimmed.replace(/\\/g, '/').split('/');
  if (posixSegments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    return {
      ok: false,
      status: 'security_error',
      errorCode: 'PATH_ESCAPE_REJECTED',
      error: 'Refusing relative traversal segment in dataset bundle file path',
    };
  }
  return { ok: true, relPosix: posixSegments.join('/') };
}

function detectFileFormat(relPosix, declaredFormat) {
  const explicit = typeof declaredFormat === 'string' ? declaredFormat.trim().toLowerCase() : '';
  if (explicit === 'json' || explicit === 'jsonl' || explicit === 'ndjson' || explicit === 'parquet') {
    return explicit === 'ndjson' ? 'jsonl' : explicit;
  }
  const lower = String(relPosix || '').toLowerCase();
  if (lower.endsWith('.parquet')) return 'parquet';
  if (lower.endsWith('.jsonl') || lower.endsWith('.ndjson')) return 'jsonl';
  if (lower.endsWith('.json')) return 'json';
  return 'unknown';
}

function resolveDatasetsDir(opts = {}) {
  const enclaveCtx = resolveEnclaveContext(opts);
  const env = opts.env && typeof opts.env === 'object' ? opts.env : process.env;

  if (opts.datasetsDir !== undefined && opts.datasetsDir !== null && String(opts.datasetsDir).trim() !== '') {
    const rawDir = String(opts.datasetsDir).trim();
    if (rawDir.includes('\0')) {
      return {
        ok: false,
        status: 'security_error',
        errorCode: 'INVALID_DATASETS_DIR',
        error: 'Invalid --datasets-dir: NUL byte rejected',
      };
    }
    if (hasRemoteUrl(rawDir)) {
      return {
        ok: false,
        status: enclaveCtx.enclaveMode ? 'enclave_violation' : 'security_error',
        errorCode: 'REMOTE_URL_FORBIDDEN',
        error: 'Remote URLs are forbidden for offline datasets directory',
      };
    }
    return {
      ok: true,
      dir: path.resolve(rawDir),
      source: 'explicit-datasets-dir',
      enclaveCtx,
    };
  }

  const crewDir = resolveCrewConfigDir(opts.homeDir, env);
  return {
    ok: true,
    dir: path.join(crewDir, 'datasets'),
    boundaryDir: crewDir,
    source: 'crew-config-dir',
    enclaveCtx,
  };
}

function extractPinnedFileEntries(currentObj, manifestObj, { enclaveMode = false } = {}) {
  const entries = [];
  const seen = new Map();

  const pushEntry = (rawPath, rawHash, rawFormat) => {
    const pathCheck = validateRelativeBundlePath(rawPath, { enclaveMode });
    if (!pathCheck.ok) {
      return pathCheck;
    }
    const expectedSha256 = normalizeSha256Hex(rawHash);
    if (!expectedSha256) {
      return {
        ok: false,
        status: 'invalid_manifest',
        errorCode: 'MISSING_OR_INVALID_SHA256',
        error: `Dataset bundle file "${pathCheck.relPosix}" is missing a valid 64-hex SHA-256 checksum`,
      };
    }
    if (seen.has(pathCheck.relPosix)) {
      if (!sha256Matches(seen.get(pathCheck.relPosix), expectedSha256)) {
        return {
          ok: false,
          status: 'corrupt_checksum',
          errorCode: 'CONFLICTING_CHECKSUM',
          error: `Conflicting SHA-256 checksum declarations for "${pathCheck.relPosix}"`,
        };
      }
      return { ok: true };
    }
    seen.set(pathCheck.relPosix, expectedSha256);
    entries.push({
      relPosix: pathCheck.relPosix,
      expectedSha256,
      format: detectFileFormat(pathCheck.relPosix, rawFormat),
    });
    return { ok: true };
  };

  const inspectContainer = (obj) => {
    if (!isPlainObject(obj)) return { ok: true };

    // Enclave/offline safety: reject remote fetch directives
    for (const remoteField of ['remoteUrl', 'fetchUrl', 'downloadUrl', 'endpoint']) {
      if (typeof obj[remoteField] === 'string' && hasRemoteUrl(obj[remoteField]) && enclaveMode) {
        return {
          ok: false,
          status: 'enclave_violation',
          errorCode: 'REMOTE_URL_FORBIDDEN',
          error: `Enclave mode forbids remote URL in dataset metadata field "${remoteField}"`,
        };
      }
    }

    const filesSource = obj.files !== undefined ? obj.files : obj.artifacts;
    if (Array.isArray(filesSource)) {
      for (const item of filesSource) {
        if (!isPlainObject(item)) {
          return {
            ok: false,
            status: 'invalid_manifest',
            errorCode: 'INVALID_FILE_ENTRY',
            error: 'Each entry in manifest files[] must be a JSON object',
          };
        }
        if (enclaveMode && typeof item.url === 'string' && hasRemoteUrl(item.url)) {
          return {
            ok: false,
            status: 'enclave_violation',
            errorCode: 'REMOTE_URL_FORBIDDEN',
            error: 'Enclave mode forbids remote file URLs inside dataset manifest',
          };
        }
        const rel = item.path || item.file || item.name;
        const hash = item.sha256 || item.checksum || item.digest;
        const res = pushEntry(rel, hash, item.format);
        if (!res.ok) return res;
      }
    } else if (isPlainObject(filesSource)) {
      for (const [relKey, spec] of Object.entries(filesSource)) {
        if (typeof spec === 'string') {
          const res = pushEntry(relKey, spec, null);
          if (!res.ok) return res;
        } else if (isPlainObject(spec)) {
          if (enclaveMode && typeof spec.url === 'string' && hasRemoteUrl(spec.url)) {
            return {
              ok: false,
              status: 'enclave_violation',
              errorCode: 'REMOTE_URL_FORBIDDEN',
              error: 'Enclave mode forbids remote file URLs inside dataset manifest',
            };
          }
          const res = pushEntry(relKey, spec.sha256 || spec.checksum || spec.digest, spec.format);
          if (!res.ok) return res;
        } else {
          return {
            ok: false,
            status: 'invalid_manifest',
            errorCode: 'INVALID_FILE_ENTRY',
            error: `Invalid checksum descriptor for "${relKey}"`,
          };
        }
      }
    }

    // Single-file manifest/current shorthand: { file|dataFile|path, sha256|checksum }
    const singleFile = obj.dataFile || obj.file || obj.path;
    const singleHash = obj.sha256 || obj.checksum || obj.digest;
    if (singleFile !== undefined || singleHash !== undefined) {
      if (singleFile !== undefined) {
        const res = pushEntry(singleFile, singleHash, obj.format);
        if (!res.ok) return res;
      }
    }

    return { ok: true };
  };

  // Inspect current.json (trust anchor) before manifest.json; conflicting hashes fail closed
  const cRes = inspectContainer(currentObj);
  if (!cRes.ok) return cRes;
  if (manifestObj) {
    const mRes = inspectContainer(manifestObj);
    if (!mRes.ok) return mRes;
  }

  if (entries.length === 0) {
    return {
      ok: false,
      status: 'invalid_manifest',
      errorCode: 'MISSING_CHECKSUM',
      error: 'Dataset manifest must pin at least one file with a valid SHA-256 checksum',
    };
  }

  return { ok: true, entries };
}

function makeFallbackBundle(descriptor, enclaveCtx, reason = 'not_synced') {
  const result = {
    ok: true,
    datasetId: descriptor.id,
    status: 'not_synced',
    synced: false,
    fallbackUsed: true,
    fallbackReason: reason,
    source: 'builtin-minimal-fallback',
    version: 'builtin-minimal-v1',
    format: 'builtin-json',
    sha256: null,
    fileCount: 0,
    verifiedFiles: [],
    enclaveMode: enclaveCtx.enclaveMode,
    compartment: enclaveCtx.compartment,
    syncHint: descriptor.syncHint,
  };
  Object.defineProperty(result, '_internal', {
    enumerable: false,
    value: {
      mode: 'fallback',
      records: BUILTIN_FALLBACK_DATASETS[descriptor.id] || [],
      primaryFormat: 'builtin-json',
      primaryBuffer: null,
      primaryAbsPath: null,
      versionDir: null,
    },
  });
  return result;
}

/**
 * Resolves and SHA-256-verifies an offline dataset bundle under
 * $CREW_CONFIG_DIR/datasets/<id>/<version>/ (or explicit opts.datasetsDir mirror).
 *
 * Security behavior:
 * - Rejects traversal/symlinks via assertNoSymlinksUnderRoot + O_NOFOLLOW (fail closed)
 * - Rejects tampered files via SHA-256 comparison (status: "corrupt_checksum", fail closed)
 * - Falls back gracefully to builtin-minimal-fallback ONLY when the dataset is not yet synced
 */
function resolveDatasetBundle(datasetId, opts = {}) {
  const idCheck = validateDatasetId(datasetId);
  const enclaveCtx = resolveEnclaveContext(opts);
  if (!idCheck.ok) {
    return {
      ok: false,
      datasetId: sanitizeDatasetText(String(datasetId || ''), 64),
      status: idCheck.status,
      errorCode: idCheck.errorCode,
      synced: false,
      fallbackUsed: false,
      source: null,
      enclaveMode: enclaveCtx.enclaveMode,
      compartment: enclaveCtx.compartment,
      error: idCheck.error,
    };
  }

  const descriptor = idCheck.descriptor;
  const dirCheck = resolveDatasetsDir(opts);
  if (!dirCheck.ok) {
    return {
      ok: false,
      datasetId: descriptor.id,
      status: dirCheck.status,
      errorCode: dirCheck.errorCode,
      synced: false,
      fallbackUsed: false,
      source: null,
      enclaveMode: enclaveCtx.enclaveMode,
      compartment: enclaveCtx.compartment,
      syncHint: descriptor.syncHint,
      error: dirCheck.error,
    };
  }

  const datasetsRoot = dirCheck.dir;
  const maxFileBytes =
    typeof opts.maxFileBytes === 'number' && Number.isFinite(opts.maxFileBytes) && opts.maxFileBytes > 0
      ? Math.min(Math.floor(opts.maxFileBytes), MAX_DATASET_FILE_BYTES)
      : MAX_DATASET_FILE_BYTES;

  // 1. Validate datasetsRoot itself (fail closed if symlink or non-directory; fallback if absent)
  let rootStat;
  try {
    rootStat = dirCheck.boundaryDir
      ? assertNoSymlinksUnderRoot(datasetsRoot, dirCheck.boundaryDir, 'datasets root directory')
      : assertNotSymlinkIfExists(datasetsRoot, 'datasets root directory');
  } catch (err) {
    return {
      ok: false,
      datasetId: descriptor.id,
      status: 'security_error',
      errorCode: 'SYMLINK_REJECTED',
      synced: false,
      fallbackUsed: false,
      source: null,
      enclaveMode: enclaveCtx.enclaveMode,
      compartment: enclaveCtx.compartment,
      syncHint: descriptor.syncHint,
      error: sanitizeDatasetText(err.message, 200),
    };
  }

  if (!rootStat) {
    return makeFallbackBundle(descriptor, enclaveCtx, 'datasets_dir_missing');
  }
  if (!rootStat.isDirectory()) {
    return {
      ok: false,
      datasetId: descriptor.id,
      status: 'security_error',
      errorCode: 'INVALID_DATASETS_DIR',
      synced: false,
      fallbackUsed: false,
      source: null,
      enclaveMode: enclaveCtx.enclaveMode,
      compartment: enclaveCtx.compartment,
      syncHint: descriptor.syncHint,
      error: 'Datasets root path exists but is not a directory',
    };
  }

  // 2. Validate <datasetsRoot>/<datasetId> via assertNoSymlinksUnderRoot
  const datasetDir = path.join(datasetsRoot, descriptor.id);
  let datasetDirStat;
  try {
    datasetDirStat = assertNoSymlinksUnderRoot(datasetDir, datasetsRoot, 'dataset directory');
  } catch (err) {
    return {
      ok: false,
      datasetId: descriptor.id,
      status: 'security_error',
      errorCode: 'SYMLINK_OR_TRAVERSAL_REJECTED',
      synced: false,
      fallbackUsed: false,
      source: null,
      enclaveMode: enclaveCtx.enclaveMode,
      compartment: enclaveCtx.compartment,
      syncHint: descriptor.syncHint,
      error: sanitizeDatasetText(err.message, 200),
    };
  }

  if (!datasetDirStat) {
    return makeFallbackBundle(descriptor, enclaveCtx, 'dataset_not_synced');
  }
  if (!datasetDirStat.isDirectory()) {
    return {
      ok: false,
      datasetId: descriptor.id,
      status: 'security_error',
      errorCode: 'INVALID_DATASET_DIR',
      synced: false,
      fallbackUsed: false,
      source: null,
      enclaveMode: enclaveCtx.enclaveMode,
      compartment: enclaveCtx.compartment,
      syncHint: descriptor.syncHint,
      error: `Dataset path for "${descriptor.id}" is not a directory`,
    };
  }

  // 3. Validate and read <datasetsRoot>/<datasetId>/current.json
  const currentJsonPath = path.join(datasetDir, 'current.json');
  let currentStat;
  try {
    currentStat = assertNoSymlinksUnderRoot(currentJsonPath, datasetsRoot, 'dataset current.json');
  } catch (err) {
    return {
      ok: false,
      datasetId: descriptor.id,
      status: 'security_error',
      errorCode: 'SYMLINK_OR_TRAVERSAL_REJECTED',
      synced: false,
      fallbackUsed: false,
      source: null,
      enclaveMode: enclaveCtx.enclaveMode,
      compartment: enclaveCtx.compartment,
      syncHint: descriptor.syncHint,
      error: sanitizeDatasetText(err.message, 200),
    };
  }

  if (!currentStat) {
    return makeFallbackBundle(descriptor, enclaveCtx, 'current_pointer_missing');
  }

  let currentObj;
  try {
    currentObj = readJsonObjectNoFollow(currentJsonPath, {
      maxBytes: MAX_MANIFEST_BYTES,
      label: 'dataset current.json',
      allowMissing: false,
    });
  } catch (err) {
    return {
      ok: false,
      datasetId: descriptor.id,
      status: 'invalid_manifest',
      errorCode: 'INVALID_CURRENT_JSON',
      synced: false,
      fallbackUsed: false,
      source: null,
      enclaveMode: enclaveCtx.enclaveMode,
      compartment: enclaveCtx.compartment,
      syncHint: descriptor.syncHint,
      error: sanitizeDatasetText(err.message, 200),
    };
  }

  // 4. Validate version slug before any path join (rejects .. / \ NUL)
  const version = validateVersionSlug(currentObj.version);
  if (!version) {
    return {
      ok: false,
      datasetId: descriptor.id,
      status: 'security_error',
      errorCode: 'INVALID_VERSION',
      synced: false,
      fallbackUsed: false,
      source: null,
      enclaveMode: enclaveCtx.enclaveMode,
      compartment: enclaveCtx.compartment,
      syncHint: descriptor.syncHint,
      error: 'Invalid dataset version in current.json: traversal or disallowed characters rejected',
    };
  }

  // Optional dataset ID consistency check
  if (currentObj.datasetId !== undefined && String(currentObj.datasetId).trim() !== descriptor.id) {
    return {
      ok: false,
      datasetId: descriptor.id,
      status: 'invalid_manifest',
      errorCode: 'DATASET_ID_MISMATCH',
      synced: false,
      fallbackUsed: false,
      source: null,
      version,
      enclaveMode: enclaveCtx.enclaveMode,
      compartment: enclaveCtx.compartment,
      syncHint: descriptor.syncHint,
      error: `current.json datasetId mismatch for "${descriptor.id}"`,
    };
  }

  // 5. Validate <datasetsRoot>/<datasetId>/<version>/ directory
  const versionDir = path.join(datasetDir, version);
  let versionDirStat;
  try {
    versionDirStat = assertNoSymlinksUnderRoot(versionDir, datasetsRoot, 'dataset version directory');
  } catch (err) {
    return {
      ok: false,
      datasetId: descriptor.id,
      status: 'security_error',
      errorCode: 'SYMLINK_OR_TRAVERSAL_REJECTED',
      synced: false,
      fallbackUsed: false,
      source: null,
      version,
      enclaveMode: enclaveCtx.enclaveMode,
      compartment: enclaveCtx.compartment,
      syncHint: descriptor.syncHint,
      error: sanitizeDatasetText(err.message, 200),
    };
  }

  if (!versionDirStat || !versionDirStat.isDirectory()) {
    return {
      ok: false,
      datasetId: descriptor.id,
      status: 'invalid_manifest',
      errorCode: 'MISSING_VERSION_DIR',
      synced: false,
      fallbackUsed: false,
      source: null,
      version,
      enclaveMode: enclaveCtx.enclaveMode,
      compartment: enclaveCtx.compartment,
      syncHint: descriptor.syncHint,
      error: `Pinned dataset version directory "${version}" does not exist or is not a directory`,
    };
  }

  // 6. Read optional manifest.json inside versionDir (only when declared/pinned or current.json has no direct file pins)
  let manifestObj = null;
  const hasExplicitManifestField =
    Object.prototype.hasOwnProperty.call(currentObj, 'manifest') && currentObj.manifest !== undefined;
  const hasManifestShaField =
    Object.prototype.hasOwnProperty.call(currentObj, 'manifestSha256') &&
    currentObj.manifestSha256 !== undefined;
  const hasManifestChecksumField =
    Object.prototype.hasOwnProperty.call(currentObj, 'manifestChecksum') &&
    currentObj.manifestChecksum !== undefined;
  const hasManifestPin = hasManifestShaField || hasManifestChecksumField;
  const currentPinsDirectFiles =
    currentObj.files !== undefined ||
    currentObj.artifacts !== undefined ||
    currentObj.dataFile !== undefined ||
    currentObj.file !== undefined ||
    currentObj.path !== undefined;

  if (hasManifestPin) {
    const rawManifestHash = hasManifestShaField ? currentObj.manifestSha256 : currentObj.manifestChecksum;
    if (!normalizeSha256Hex(rawManifestHash)) {
      return {
        ok: false,
        datasetId: descriptor.id,
        status: 'invalid_manifest',
        errorCode: 'INVALID_MANIFEST_SHA256',
        synced: false,
        fallbackUsed: false,
        source: null,
        version,
        enclaveMode: enclaveCtx.enclaveMode,
        compartment: enclaveCtx.compartment,
        syncHint: descriptor.syncHint,
        error: 'Invalid manifestSha256 format in current.json',
      };
    }
  }

  const shouldLoadManifest = hasExplicitManifestField || hasManifestPin || !currentPinsDirectFiles;
  if (shouldLoadManifest) {
    const declaredManifestRel = hasExplicitManifestField
      ? typeof currentObj.manifest === 'string'
        ? currentObj.manifest.trim()
        : ''
      : 'manifest.json';

    const manifestPathCheck = validateRelativeBundlePath(declaredManifestRel, {
      enclaveMode: enclaveCtx.enclaveMode,
    });
    if (!manifestPathCheck.ok) {
      return {
        ok: false,
        datasetId: descriptor.id,
        status: manifestPathCheck.status,
        errorCode: manifestPathCheck.errorCode,
        synced: false,
        fallbackUsed: false,
        source: null,
        version,
        enclaveMode: enclaveCtx.enclaveMode,
        compartment: enclaveCtx.compartment,
        syncHint: descriptor.syncHint,
        error: manifestPathCheck.error,
      };
    }

    const manifestAbsPath = path.join(versionDir, ...manifestPathCheck.relPosix.split('/'));
    let manifestStat;
    try {
      manifestStat = assertNoSymlinksUnderRoot(manifestAbsPath, versionDir, 'dataset manifest.json');
    } catch (err) {
      return {
        ok: false,
        datasetId: descriptor.id,
        status: 'security_error',
        errorCode: 'SYMLINK_OR_TRAVERSAL_REJECTED',
        synced: false,
        fallbackUsed: false,
        source: null,
        version,
        enclaveMode: enclaveCtx.enclaveMode,
        compartment: enclaveCtx.compartment,
        syncHint: descriptor.syncHint,
        error: sanitizeDatasetText(err.message, 200),
      };
    }

    const pinnedManifestHash = hasManifestShaField
      ? currentObj.manifestSha256
      : hasManifestChecksumField
        ? currentObj.manifestChecksum
        : undefined;
    if (hasManifestPin && !manifestStat) {
      return {
        ok: false,
        datasetId: descriptor.id,
        status: 'corrupt_checksum',
        errorCode: 'MANIFEST_MISSING',
        synced: false,
        fallbackUsed: false,
        source: null,
        version,
        file: manifestPathCheck.relPosix,
        enclaveMode: enclaveCtx.enclaveMode,
        compartment: enclaveCtx.compartment,
        syncHint: descriptor.syncHint,
        error: 'Pinned manifest.json is missing',
      };
    }

    if (manifestStat) {
      try {
        const { buffer: manifestBuf } = readBoundedBufferNoFollow(
          manifestAbsPath,
          MAX_MANIFEST_BYTES,
          'dataset manifest.json'
        );
        if (hasManifestPin) {
          const expectedManifestSha = normalizeSha256Hex(pinnedManifestHash);
          if (!expectedManifestSha) {
            return {
              ok: false,
              datasetId: descriptor.id,
              status: 'invalid_manifest',
              errorCode: 'INVALID_MANIFEST_SHA256',
              synced: false,
              fallbackUsed: false,
              source: null,
              version,
              enclaveMode: enclaveCtx.enclaveMode,
              compartment: enclaveCtx.compartment,
              syncHint: descriptor.syncHint,
              error: 'Invalid manifestSha256 format in current.json',
            };
          }
          const actualManifestSha = sha256Hex(manifestBuf);
          if (!sha256Matches(expectedManifestSha, actualManifestSha)) {
            return {
              ok: false,
              datasetId: descriptor.id,
              status: 'corrupt_checksum',
              errorCode: 'MANIFEST_CHECKSUM_MISMATCH',
              synced: false,
              fallbackUsed: false,
              source: null,
              version,
              file: manifestPathCheck.relPosix,
              expectedSha256: expectedManifestSha,
              actualSha256: actualManifestSha,
              enclaveMode: enclaveCtx.enclaveMode,
              compartment: enclaveCtx.compartment,
              syncHint: descriptor.syncHint,
              error: 'SHA-256 checksum mismatch for dataset manifest.json',
            };
          }
        }
        const parsedManifest = JSON.parse(manifestBuf.toString('utf8'));
        if (!isPlainObject(parsedManifest)) {
          throw new Error('manifest.json must be a JSON object');
        }
        manifestObj = parsedManifest;
      } catch (err) {
        return {
          ok: false,
          datasetId: descriptor.id,
          status: 'invalid_manifest',
          errorCode: 'INVALID_MANIFEST_JSON',
          synced: false,
          fallbackUsed: false,
          source: null,
          version,
          enclaveMode: enclaveCtx.enclaveMode,
          compartment: enclaveCtx.compartment,
          syncHint: descriptor.syncHint,
          error: sanitizeDatasetText(err.message, 200),
        };
      }
    }
  }

  // 7. Extract and verify EVERY pinned file's SHA-256 before serving any data
  const pinnedCheck = extractPinnedFileEntries(currentObj, manifestObj, {
    enclaveMode: enclaveCtx.enclaveMode,
  });
  if (!pinnedCheck.ok) {
    return {
      ok: false,
      datasetId: descriptor.id,
      status: pinnedCheck.status,
      errorCode: pinnedCheck.errorCode,
      synced: false,
      fallbackUsed: false,
      source: null,
      version,
      enclaveMode: enclaveCtx.enclaveMode,
      compartment: enclaveCtx.compartment,
      syncHint: descriptor.syncHint,
      error: pinnedCheck.error,
    };
  }

  const verifiedFiles = [];
  const verifiedPayloads = [];

  for (const entry of pinnedCheck.entries) {
    const absFilePath = path.join(versionDir, ...entry.relPosix.split('/'));
    let fileStat;
    try {
      fileStat = assertNoSymlinksUnderRoot(absFilePath, versionDir, `dataset file (${entry.relPosix})`);
    } catch (err) {
      return {
        ok: false,
        datasetId: descriptor.id,
        status: 'security_error',
        errorCode: 'SYMLINK_OR_TRAVERSAL_REJECTED',
        synced: false,
        fallbackUsed: false,
        source: null,
        version,
        file: entry.relPosix,
        enclaveMode: enclaveCtx.enclaveMode,
        compartment: enclaveCtx.compartment,
        syncHint: descriptor.syncHint,
        error: sanitizeDatasetText(err.message, 200),
      };
    }

    if (!fileStat) {
      return {
        ok: false,
        datasetId: descriptor.id,
        status: 'corrupt_checksum',
        errorCode: 'BUNDLE_FILE_MISSING',
        synced: false,
        fallbackUsed: false,
        source: null,
        version,
        file: entry.relPosix,
        expectedSha256: entry.expectedSha256,
        actualSha256: null,
        enclaveMode: enclaveCtx.enclaveMode,
        compartment: enclaveCtx.compartment,
        syncHint: descriptor.syncHint,
        error: `Pinned dataset file "${entry.relPosix}" is missing`,
      };
    }

    let readResult;
    try {
      readResult = readBoundedBufferNoFollow(
        absFilePath,
        maxFileBytes,
        `dataset file (${entry.relPosix})`
      );
    } catch (err) {
      return {
        ok: false,
        datasetId: descriptor.id,
        status: 'security_error',
        errorCode: 'UNSAFE_FILE_READ',
        synced: false,
        fallbackUsed: false,
        source: null,
        version,
        file: entry.relPosix,
        enclaveMode: enclaveCtx.enclaveMode,
        compartment: enclaveCtx.compartment,
        syncHint: descriptor.syncHint,
        error: sanitizeDatasetText(err.message, 200),
      };
    }

    const actualSha256 = sha256Hex(readResult.buffer);
    if (!sha256Matches(entry.expectedSha256, actualSha256)) {
      return {
        ok: false,
        datasetId: descriptor.id,
        status: 'corrupt_checksum',
        errorCode: 'CHECKSUM_MISMATCH',
        synced: false,
        fallbackUsed: false,
        source: null,
        version,
        file: entry.relPosix,
        expectedSha256: entry.expectedSha256,
        actualSha256,
        enclaveMode: enclaveCtx.enclaveMode,
        compartment: enclaveCtx.compartment,
        syncHint: descriptor.syncHint,
        error: `SHA-256 checksum mismatch for "${entry.relPosix}": failing closed without reading unverified data`,
      };
    }

    verifiedFiles.push({
      file: entry.relPosix,
      format: entry.format,
      bytes: readResult.buffer.length,
      sha256: actualSha256,
    });
    verifiedPayloads.push({
      relPosix: entry.relPosix,
      absPath: absFilePath,
      format: entry.format,
      sha256: actualSha256,
      buffer: readResult.buffer,
    });
  }

  // Pick primary data file (prefer jsonl/json/parquet over auxiliary files)
  const primary =
    verifiedPayloads.find((p) => p.format === 'jsonl' || p.format === 'json' || p.format === 'parquet') ||
    verifiedPayloads[0];

  const result = {
    ok: true,
    datasetId: descriptor.id,
    status: 'verified',
    synced: true,
    fallbackUsed: false,
    source: 'crew-offline-dataset',
    version,
    format: primary.format,
    primaryFile: primary.relPosix,
    sha256: primary.sha256,
    fileCount: verifiedFiles.length,
    verifiedFiles,
    enclaveMode: enclaveCtx.enclaveMode,
    compartment: enclaveCtx.compartment,
    syncHint: descriptor.syncHint,
  };

  Object.defineProperty(result, '_internal', {
    enumerable: false,
    value: {
      mode: 'verified',
      primaryFormat: primary.format,
      primaryBuffer: primary.buffer,
      primaryAbsPath: primary.absPath,
      primaryRelPosix: primary.relPosix,
      primarySha256: primary.sha256,
      versionDir,
      datasetsRoot,
      verifiedPayloads,
    },
  });

  return result;
}

// ---------------------------------------------------------------------------
// DuckDB Read-Only SQL Guard & Optional Acceleration
// ---------------------------------------------------------------------------

/**
 * Tokenizes SQL string literals ('...') and double-quoted identifiers ("..."),
 * rejecting unbalanced quotes, C-style escape strings (E'...'), dollar-quoted strings
 * ($$...$$ / $tag$...$tag$), backticks, and unsafe characters inside double-quoted
 * identifiers (', ;, $, \, `, --, /*, *\/). Double-quoted identifiers are unwrapped
 * into plain tokens so quoted keywords/functions (e.g. "read_text", "INSTALL") cannot
 * bypass downstream keyword/function denylists.
 */
function stripSqlSingleQuotedLiterals(sql) {
  let out = '';
  let inSingle = false;
  let inDouble = false;
  let currentLiteral = '';
  const literals = [];

  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    if (inSingle) {
      if (ch === '\'') {
        if (sql[i + 1] === '\'') {
          currentLiteral += '\'';
          i += 1; // Escaped '' inside literal
          continue;
        }
        inSingle = false;
        literals.push(currentLiteral);
        currentLiteral = '';
        out += '\'';
      } else {
        currentLiteral += ch;
      }
    } else if (inDouble) {
      if (ch === '"') {
        if (sql[i + 1] === '"') {
          return null; // Reject escaped quotes inside identifiers
        }
        inDouble = false;
        out += ' ';
      } else if (
        ch === '\'' ||
        ch === ';' ||
        ch === '$' ||
        ch === '\\' ||
        ch === '`' ||
        (ch === '-' && sql[i + 1] === '-') ||
        (ch === '/' && sql[i + 1] === '*') ||
        (ch === '*' && sql[i + 1] === '/')
      ) {
        return null; // Reject quote/comment/statement-smuggling inside double-quoted identifier
      } else {
        out += ch;
      }
    } else if (ch === '\'') {
      // Reject PostgreSQL/DuckDB C-style escape string literals (E'...' / e'...')
      if (/(?:^|[^a-zA-Z0-9_])[eE]$/.test(out)) {
        return null;
      }
      inSingle = true;
      currentLiteral = '';
      out += '\'';
    } else if (ch === '"') {
      inDouble = true;
      out += ' ';
    } else if (ch === '$' || ch === '`') {
      // Reject dollar-quoted strings ($$...$$ / $tag$...$tag$), parameters, and backticks
      return null;
    } else {
      out += ch;
    }
  }
  if (inSingle || inDouble) {
    return null; // Unbalanced quote
  }
  return { stripped: out, literals };
}

/**
 * Validates that a DuckDB SQL statement is strictly read-only and enclave-safe.
 * Always rejects INSTALL, LOAD, mutating DDL/DML, multi-statement chaining,
 * remote URLs, remote extension names, arbitrary local file/metadata/env functions,
 * string-concatenation URL obfuscation, and unsafe quoting constructs.
 */
function validateDuckDbSql(sql, { enclave = false } = {}) {
  if (typeof sql !== 'string' || !sql.trim()) {
    return {
      ok: false,
      status: 'invalid_query',
      errorCode: 'EMPTY_SQL',
      error: 'DuckDB query must be a non-empty SQL string',
    };
  }
  const raw = sql.trim();
  if (raw.includes('\0')) {
    return {
      ok: false,
      status: 'security_error',
      errorCode: 'NUL_IN_SQL',
      error: 'NUL byte rejected in DuckDB SQL',
    };
  }

  // Always check raw SQL (including quoted literals) for remote URLs before stripping literals
  if (hasRemoteUrl(raw)) {
    return {
      ok: false,
      status: enclave ? 'enclave_violation' : 'security_error',
      errorCode: enclave ? 'ENCLAVE_REMOTE_SQL_BLOCKED' : 'REMOTE_URL_FORBIDDEN',
      error: 'Remote URLs are strictly forbidden in offline DuckDB queries',
    };
  }

  // Strip trailing single semicolon only
  const trimmedEnd = raw.trimEnd();
  const normalized = trimmedEnd.endsWith(';') ? trimmedEnd.slice(0, -1) : raw;
  const tokenized = stripSqlSingleQuotedLiterals(normalized);
  if (tokenized === null) {
    return {
      ok: false,
      status: enclave ? 'enclave_violation' : 'security_error',
      errorCode: 'UNSAFE_SQL_SYNTAX',
      error: 'Unsafe or unbalanced SQL quoting construct rejected',
    };
  }
  const { stripped, literals } = tokenized;

  if (
    stripped.includes(';') ||
    stripped.includes('--') ||
    stripped.includes('/*') ||
    stripped.includes('*/') ||
    stripped.includes('||') ||
    /''\s+''/.test(stripped) ||
    /\b(?:from|join)[\s(]*''/i.test(stripped)
  ) {
    return {
      ok: false,
      status: enclave ? 'enclave_violation' : 'security_error',
      errorCode: 'UNSAFE_SQL_SYNTAX',
      error: 'Multi-statement SQL, comments, replacement scans, and string concatenation are forbidden',
    };
  }

  if (DUCKDB_FORBIDDEN_EXTENSION_RE.test(stripped)) {
    return {
      ok: false,
      status: enclave ? 'enclave_violation' : 'security_error',
      errorCode: enclave ? 'ENCLAVE_EXTENSION_BLOCKED' : 'DUCKDB_EXTENSION_BLOCKED',
      error: 'DuckDB INSTALL and LOAD extension statements are strictly forbidden',
    };
  }

  if (DUCKDB_REMOTE_EXTENSION_NAMES_RE.test(stripped)) {
    return {
      ok: false,
      status: enclave ? 'enclave_violation' : 'security_error',
      errorCode: enclave ? 'ENCLAVE_REMOTE_SQL_BLOCKED' : 'REMOTE_URL_FORBIDDEN',
      error: 'Remote DuckDB extensions are strictly forbidden',
    };
  }

  if (DUCKDB_FORBIDDEN_FUNCTIONS_RE.test(stripped)) {
    return {
      ok: false,
      status: enclave ? 'enclave_violation' : 'security_error',
      errorCode: enclave ? 'ENCLAVE_FUNCTION_BLOCKED' : 'FORBIDDEN_DUCKDB_FUNCTION',
      error: 'Arbitrary file, environment, metadata, and string-obfuscation DuckDB functions are forbidden',
    };
  }

  // Ensure read_parquet / read_json_auto only receive a single literal path without glob metacharacters
  const readerCallRe = /\bread_(?:parquet|json_auto)\s*\(/gi;
  let readerMatch;
  while ((readerMatch = readerCallRe.exec(stripped)) !== null) {
    const rest = stripped.slice(readerMatch.index);
    if (!/^read_(?:parquet|json_auto)\s*\(\s*''\s*\)/i.test(rest)) {
      return {
        ok: false,
        status: enclave ? 'enclave_violation' : 'security_error',
        errorCode: 'UNSAFE_SQL_SYNTAX',
        error: 'DuckDB dataset reader must take a single single-quoted literal path',
      };
    }
  }
  if (/\bread_(?:parquet|json_auto)\s*\(/i.test(stripped)) {
    for (const lit of literals) {
      if (GLOB_METACHAR_RE.test(lit)) {
        return {
          ok: false,
          status: enclave ? 'enclave_violation' : 'security_error',
          errorCode: 'UNSAFE_DUCKDB_PATH',
          error: 'Glob metacharacters are forbidden in DuckDB dataset reader paths',
        };
      }
    }
  }

  if (DUCKDB_FORBIDDEN_MUTATION_RE.test(stripped)) {
    return {
      ok: false,
      status: enclave ? 'enclave_violation' : 'security_error',
      errorCode: 'READONLY_SQL_VIOLATION',
      error: 'Only read-only SELECT/WITH queries are permitted against offline datasets',
    };
  }

  if (!/^(?:select|with)\b/i.test(stripped)) {
    return {
      ok: false,
      status: 'security_error',
      errorCode: 'READONLY_SQL_VIOLATION',
      error: 'DuckDB query must start with SELECT or WITH',
    };
  }

  return { ok: true, sql: normalized };
}

function escapeSqlSingleQuoted(value) {
  return String(value).replace(/'/g, "''");
}

/**
 * Executes a validated read-only DuckDB query with shell: false and scrubbed child env.
 */
function runDuckDbReadOnlyQuery(sql, opts = {}) {
  const enclaveCtx = resolveEnclaveContext(opts);
  const check = validateDuckDbSql(sql, { enclave: enclaveCtx.enclaveMode });
  if (!check.ok) {
    return {
      ok: false,
      status: check.status,
      errorCode: check.errorCode,
      enclaveMode: enclaveCtx.enclaveMode,
      error: check.error,
      rows: [],
    };
  }

  const env = opts.env && typeof opts.env === 'object' ? opts.env : process.env;
  const finder =
    typeof opts.findBinary === 'function'
      ? opts.findBinary
      : (name) => findBinaryOnPath(name, env);
  const duckdbBin = finder('duckdb');
  if (!duckdbBin) {
    return {
      ok: false,
      status: 'duckdb_unavailable',
      errorCode: 'DUCKDB_NOT_FOUND',
      enclaveMode: enclaveCtx.enclaveMode,
      error: 'duckdb binary not found on PATH (install optionally via: node scripts/install-tools.js --category data)',
      rows: [],
    };
  }

  const runner =
    typeof opts.execFileSync === 'function'
      ? opts.execFileSync
      : childProcess.execFileSync;

  const argv = [
    ':memory:',
    '-batch',
    '-no-init',
    '-no-stdin',
    '-json',
    '-cmd',
    DUCKDB_ENCLAVE_INIT_SQL,
    '-c',
    check.sql,
  ];

  try {
    const stdout = runner(duckdbBin, argv, {
      shell: false,
      env: scrubChildEnv(env, { enclave: enclaveCtx.enclaveMode }),
      timeout: Number(opts.timeoutMs) > 0 ? Math.floor(Number(opts.timeoutMs)) : DUCKDB_TIMEOUT_MS,
      maxBuffer: DUCKDB_MAX_BUFFER_BYTES,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const trimmed = String(stdout || '').trim();
    if (!trimmed) {
      return { ok: true, status: 'ok', queryBackend: 'duckdb', rows: [] };
    }
    const parsed = JSON.parse(trimmed);
    if (!Array.isArray(parsed)) {
      return {
        ok: false,
        status: 'query_error',
        errorCode: 'INVALID_DUCKDB_OUTPUT',
        error: 'DuckDB returned non-array JSON output',
        rows: [],
      };
    }
    return { ok: true, status: 'ok', queryBackend: 'duckdb', rows: parsed };
  } catch (err) {
    return {
      ok: false,
      status: 'query_error',
      errorCode: 'DUCKDB_EXEC_FAILED',
      error: sanitizeDatasetText((err && err.message) || 'DuckDB execution failed', 200),
      rows: [],
    };
  }
}

// ---------------------------------------------------------------------------
// Record Loading (Pure Node.js JSON/JSONL + Optional DuckDB Parquet/JSONL)
// ---------------------------------------------------------------------------

const MAX_JSONL_RECORDS = 100000;

function parseVerifiedJsonRecords(buffer, format) {
  const raw = buffer.toString('utf8');
  if (format === 'jsonl') {
    const records = [];
    const lines = raw.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i].trim();
      if (!line) continue;
      if (records.length >= MAX_JSONL_RECORDS) {
        return {
          ok: false,
          status: 'invalid_manifest',
          errorCode: 'MAX_RECORDS_EXCEEDED',
          error: `JSONL record count exceeds maximum allowed (${MAX_JSONL_RECORDS})`,
        };
      }
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch (err) {
        return {
          ok: false,
          status: 'invalid_manifest',
          errorCode: 'INVALID_JSONL_RECORD',
          error: `Invalid JSONL record on line ${i + 1}: ${err.message}`,
        };
      }
      if (!isPlainObject(parsed)) {
        return {
          ok: false,
          status: 'invalid_manifest',
          errorCode: 'INVALID_JSONL_RECORD',
          error: `Expected JSON object on JSONL line ${i + 1}`,
        };
      }
      records.push(parsed);
    }
    return { ok: true, records };
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return {
      ok: false,
      status: 'invalid_manifest',
      errorCode: 'INVALID_JSON_DATA',
      error: `Invalid JSON dataset payload: ${err.message}`,
    };
  }

  if (Array.isArray(parsed)) {
    return { ok: true, records: parsed.filter((r) => isPlainObject(r)) };
  }
  if (isPlainObject(parsed)) {
    for (const key of ['records', 'items', 'entries', 'rubrics', 'questions', 'rows', 'data']) {
      if (Array.isArray(parsed[key])) {
        return { ok: true, records: parsed[key].filter((r) => isPlainObject(r)) };
      }
    }
  }
  return {
    ok: false,
    status: 'invalid_manifest',
    errorCode: 'UNEXPECTED_JSON_SHAPE',
    error: 'Dataset JSON must be an array of objects or an object containing records/items/entries/data[]',
  };
}

function loadBundleRecords(bundle, opts = {}) {
  const internal = bundle && bundle._internal;
  if (!internal) {
    return {
      ok: false,
      status: 'internal_error',
      errorCode: 'MISSING_BUNDLE_STATE',
      error: 'Dataset bundle missing internal verification state',
    };
  }

  if (internal.mode === 'fallback') {
    return {
      ok: true,
      queryBackend: 'builtin-minimal-fallback',
      records: internal.records.map((r) => Object.assign({}, r)),
    };
  }

  const enclaveCtx = resolveEnclaveContext(opts);
  const format = internal.primaryFormat;
  const preferDuckDb = Boolean(opts.preferDuckDb || opts.useDuckDb);

  // If caller supplied explicit DuckDB SQL, validate it first (fail closed on INSTALL/LOAD/remote URL)
  if (typeof opts.sql === 'string' && opts.sql.trim()) {
    const sqlCheck = validateDuckDbSql(opts.sql, { enclave: enclaveCtx.enclaveMode });
    if (!sqlCheck.ok) {
      return sqlCheck;
    }
  }

  const shouldTryDuckDb = format === 'parquet' || (format === 'jsonl' && preferDuckDb);
  if (shouldTryDuckDb) {
    try {
      assertNoSymlinksUnderRoot(internal.primaryAbsPath, internal.versionDir, 'duckdb dataset file');
    } catch (err) {
      return {
        ok: false,
        status: 'security_error',
        errorCode: 'SYMLINK_OR_TRAVERSAL_REJECTED',
        error: sanitizeDatasetText(err.message, 200),
      };
    }

    if (GLOB_METACHAR_RE.test(internal.primaryAbsPath)) {
      return {
        ok: false,
        status: 'security_error',
        errorCode: 'UNSAFE_DUCKDB_PATH',
        error: 'Refusing DuckDB path containing glob metacharacters',
      };
    }

    const readerFn = format === 'parquet' ? 'read_parquet' : 'read_json_auto';
    const safePathLiteral = escapeSqlSingleQuoted(internal.primaryAbsPath);
    const scanSql = `SELECT * FROM ${readerFn}('${safePathLiteral}') LIMIT ${DUCKDB_MAX_SCAN_ROWS}`;
    const duckRes = runDuckDbReadOnlyQuery(scanSql, opts);
    if (duckRes.ok) {
      return {
        ok: true,
        queryBackend: 'duckdb',
        records: duckRes.rows.filter((r) => isPlainObject(r)),
      };
    }

    // For Parquet, DuckDB is required; fail cleanly without falling back to unverified data
    if (format === 'parquet') {
      return {
        ok: false,
        status: duckRes.status,
        errorCode: duckRes.errorCode,
        error: duckRes.error,
      };
    }
    // For JSONL when duckdb is unavailable, seamlessly fall through to pure Node.js parser
  }

  if (format === 'json' || format === 'jsonl') {
    const parsed = parseVerifiedJsonRecords(internal.primaryBuffer, format);
    if (!parsed.ok) return parsed;
    return {
      ok: true,
      queryBackend: 'node-json',
      records: parsed.records,
    };
  }

  return {
    ok: false,
    status: 'unsupported_format',
    errorCode: 'UNSUPPORTED_DATASET_FORMAT',
    error: `Unsupported dataset file format "${format}"`,
  };
}

// ---------------------------------------------------------------------------
// Normalization & Matching Helpers
// ---------------------------------------------------------------------------

function normalizeFrameworkFilter(raw) {
  if (!raw) return null;
  const s = String(raw).trim().toLowerCase().replace(/[_\s/]+/g, '-');
  if (s === 'soc-2' || s === 'soc2-type-2' || s === 'soc2-type-ii' || s === 'soc2-type-1' || s === 'soc2-type-i') {
    return 'soc2';
  }
  if (s === 'iso27001' || s === 'iso-iec-27001') return 'iso-27001';
  if (s === 'cmmc-2.0' || s === 'cmmc-2' || s.startsWith('cmmc-level-')) return 'cmmc';
  if (s === 'sig' || s === 'siglite') return 'sig-lite';
  if (s === 'caiq' || s === 'csacaiq') return 'csa-caiq';
  if (s === 'hecvat-lite' || s === 'hecvat-full') return 'hecvat';
  return s;
}

function normalizeLimitOffset(opts = {}, defaultLimit = 10, maxLimit = 50) {
  const rawLimit = opts.limit !== undefined ? Number(opts.limit) : defaultLimit;
  const limit = Number.isFinite(rawLimit) && rawLimit > 0
    ? Math.min(maxLimit, Math.floor(rawLimit))
    : defaultLimit;
  const rawOffset = opts.offset !== undefined ? Number(opts.offset) : 0;
  const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? Math.floor(rawOffset) : 0;
  return { limit, offset };
}

function tokenizeQuery(q) {
  return String(q || '')
    .trim()
    .toLowerCase()
    .split(/[^a-z0-9._&-]+/)
    .filter((t) => t.length >= 2);
}

function matchesTextQuery(haystack, q) {
  const trimmed = String(q || '').trim().toLowerCase();
  if (!trimmed) return true;
  const lower = String(haystack || '').toLowerCase();
  if (lower.includes(trimmed)) return true;
  const tokens = tokenizeQuery(trimmed);
  if (tokens.length === 0) return true;
  return tokens.every((tok) => lower.includes(tok));
}

function normalizeRubricRecord(rec) {
  const controlId = sanitizeDatasetText(rec.controlId || rec.control_id || rec.id || '', 48);
  const framework = normalizeFrameworkFilter(rec.framework || rec.standard || '') || 'unknown';
  const domain = sanitizeDatasetText(rec.domain || rec.category || '', 64).toLowerCase();
  const title = sanitizeDatasetText(rec.title || rec.name || '', 120);
  const readinessCriteria = sanitizeDatasetText(
    rec.readinessCriteria || rec.readiness_criteria || rec.criteria || rec.description || '',
    220
  );
  const peerSources = sanitizeStringArray(rec.peerSources || rec.peer_sources || [], 8, 32);
  const repoEvidence = sanitizeStringArray(rec.repoEvidence || rec.repo_evidence || rec.evidenceSources || [], 8, 64);
  const rawComp = rec.enclaveCompartment || rec.enclave_compartment || rec.compartment || null;
  const enclaveCompartment =
    rawComp && ALLOWED_COMPARTMENTS.includes(String(rawComp).trim().toLowerCase())
      ? String(rawComp).trim().toLowerCase()
      : null;

  return {
    controlId,
    framework,
    domain,
    title,
    readinessCriteria,
    peerSources,
    repoEvidence,
    enclaveCompartment,
    posture: 'readiness-only',
  };
}

function normalizeQuestionRecord(rec) {
  const id = sanitizeDatasetText(rec.id || rec.controlId || rec.control_id || '', 48);
  const framework = normalizeFrameworkFilter(rec.framework || rec.bank || 'sig-lite') || 'sig-lite';
  const domain = sanitizeDatasetText(rec.domain || rec.category || '', 64).toLowerCase();
  const topic = sanitizeDatasetText(rec.topic || domain || '', 64).toLowerCase();
  const targetFramework = rec.targetFramework || rec.target_framework
    ? normalizeFrameworkFilter(rec.targetFramework || rec.target_framework)
    : null;
  const question = sanitizeDatasetText(rec.question || rec.prompt || rec.text || '', 260);
  const rubricControlIds = sanitizeStringArray(
    rec.rubricControlIds || rec.rubric_control_ids || rec.mappedControls || [],
    8,
    48
  );

  return {
    id,
    framework,
    domain,
    topic,
    targetFramework,
    question,
    rubricControlIds,
  };
}

function normalizeNaicsSicRecord(rec) {
  const naics = String(rec.naics || rec.naicsCode || rec.naics_code || '').replace(/[^0-9]/g, '').slice(0, 6);
  const sic = String(rec.sic || rec.sicCode || rec.sic_code || '').replace(/[^0-9]/g, '').slice(0, 4);
  const title = sanitizeDatasetText(rec.title || rec.industryTitle || rec.name || '', 120);
  const sector = sanitizeDatasetText(rec.sector || rec.industrySector || '', 80);
  const canonicalSegment = sanitizeDatasetText(
    rec.canonicalSegment || rec.canonical_segment || rec.segment || '',
    64
  ).toLowerCase();
  const rawComps = Array.isArray(rec.compartments)
    ? rec.compartments
    : rec.compartment
      ? [rec.compartment]
      : [];
  const compartments = [];
  for (const c of rawComps) {
    const norm = String(c || '').trim().toLowerCase();
    if (ALLOWED_COMPARTMENTS.includes(norm) && !compartments.includes(norm)) {
      compartments.push(norm);
    }
  }
  const hasRegulatedComp = compartments.some((c) => REGULATED_COMPARTMENTS.includes(c));
  const regulatedSector = Boolean(rec.regulatedSector || rec.regulated_sector || hasRegulatedComp);
  if (compartments.length === 0) {
    compartments.push('commercial');
  }
  const enclaveRecommended = Boolean(rec.enclaveRecommended !== undefined ? rec.enclaveRecommended : regulatedSector);
  const complianceFrameworks = sanitizeStringArray(
    rec.complianceFrameworks || rec.compliance_frameworks || rec.frameworks || [],
    8,
    32
  ).map((fw) => normalizeFrameworkFilter(fw) || fw);

  return {
    naics: naics || null,
    sic: sic || null,
    title,
    sector,
    canonicalSegment: canonicalSegment || 'general-b2b',
    regulatedSector,
    compartments,
    enclaveRecommended,
    complianceFrameworks,
  };
}

function buildErrorEnvelope(datasetId, errObj, enclaveCtx, maxBytes) {
  const payload = {
    ok: false,
    datasetId: datasetId ? sanitizeDatasetText(datasetId, 64) : null,
    status: errObj.status || 'error',
    errorCode: errObj.errorCode || 'DATASET_ERROR',
    synced: false,
    fallbackUsed: false,
    source: null,
    enclaveMode: enclaveCtx.enclaveMode,
    compartment: enclaveCtx.compartment,
    error: sanitizeDatasetText(errObj.error || 'Dataset operation failed', 240),
    syncHint: datasetId && DEALMAKER_DATASETS[datasetId] ? DEALMAKER_DATASETS[datasetId].syncHint : null,
    results: [],
  };
  return enforceDatasetOutputBudget(payload, { maxBytes }).payload;
}

// ---------------------------------------------------------------------------
// Public Bounded Query Functions (<= 8192 UTF-8 bytes)
// ---------------------------------------------------------------------------

/**
 * Inspects readiness & SHA-256 verification status across DealMaker's offline datasets.
 */
function getDatasetStatus(opts = {}) {
  const enclaveCtx = resolveEnclaveContext(opts);
  const env = opts.env && typeof opts.env === 'object' ? opts.env : process.env;
  const maxBytes = opts.maxBytes || MAX_DATASET_OUTPUT_BYTES;

  // Optional single-dataset status filter
  let targetIds = DATASET_IDS;
  if (opts.dataset) {
    const idCheck = validateDatasetId(opts.dataset);
    if (!idCheck.ok) {
      return buildErrorEnvelope(String(opts.dataset || ''), idCheck, enclaveCtx, maxBytes);
    }
    targetIds = [idCheck.id];
  }

  const dirCheck = resolveDatasetsDir(opts);
  if (!dirCheck.ok) {
    return buildErrorEnvelope(opts.dataset || null, dirCheck, enclaveCtx, maxBytes);
  }

  const finder =
    typeof opts.findBinary === 'function'
      ? opts.findBinary
      : (name) => findBinaryOnPath(name, env);

  const duckdbAvailable = Boolean(finder('duckdb'));
  const jqAvailable = Boolean(finder('jq'));

  const datasets = [];
  let syncedCount = 0;
  let fallbackCount = 0;
  let corruptCount = 0;
  let securityErrorCount = 0;
  let failedCount = 0;

  for (const id of targetIds) {
    const bundle = resolveDatasetBundle(id, opts);
    if (bundle.ok && bundle.synced) {
      syncedCount += 1;
    } else if (bundle.ok && bundle.fallbackUsed) {
      fallbackCount += 1;
    } else {
      failedCount += 1;
      if (bundle.status === 'corrupt_checksum') corruptCount += 1;
      if (bundle.status === 'security_error' || bundle.status === 'enclave_violation') {
        securityErrorCount += 1;
      }
    }

    datasets.push({
      id,
      title: DEALMAKER_DATASETS[id].title,
      sharedCrewDataset: DEALMAKER_DATASETS[id].sharedCrewDataset,
      status: bundle.status,
      synced: Boolean(bundle.synced),
      fallbackUsed: Boolean(bundle.fallbackUsed),
      source: bundle.source,
      version: bundle.version || null,
      format: bundle.format || null,
      sha256: bundle.sha256 || null,
      fileCount: typeof bundle.fileCount === 'number' ? bundle.fileCount : 0,
      syncHint: DEALMAKER_DATASETS[id].syncHint,
      error: bundle.ok ? null : bundle.error || null,
    });
  }

  const payload = {
    ok: failedCount === 0,
    command: 'datasets-status',
    datasetsDirSource: dirCheck.source,
    enclaveMode: enclaveCtx.enclaveMode,
    compartment: enclaveCtx.compartment,
    enclaveId: enclaveCtx.enclaveId,
    maxOutputBytes: MAX_DATASET_OUTPUT_BYTES,
    builtinFallbackBytes: BUILTIN_FALLBACK_BYTES,
    tools: {
      duckdb: { available: duckdbAvailable },
      jq: { available: jqAvailable },
    },
    summary: {
      total: targetIds.length,
      verified: syncedCount,
      syncedCount,
      fallbackCount,
      corruptCount,
      securityErrorCount,
      failedCount,
      allSynced: syncedCount === targetIds.length && failedCount === 0,
    },
    datasets,
  };

  return enforceDatasetOutputBudget(payload, { maxBytes }).payload;
}

/**
 * Queries the offline compliance-rubrics dataset (SOC2 / ISO 27001 / CMMC / HIPAA / FedRAMP).
 */
function queryComplianceRubrics(opts = {}) {
  const datasetId = 'compliance-rubrics';
  const enclaveCtx = resolveEnclaveContext(opts);
  const maxBytes = opts.maxBytes || MAX_DATASET_OUTPUT_BYTES;

  if (typeof opts.sql === 'string' && opts.sql.trim()) {
    const sqlCheck = validateDuckDbSql(opts.sql, { enclave: enclaveCtx.enclaveMode });
    if (!sqlCheck.ok) {
      return buildErrorEnvelope(datasetId, sqlCheck, enclaveCtx, maxBytes);
    }
  }

  const bundle = resolveDatasetBundle(datasetId, opts);
  if (!bundle.ok) {
    return buildErrorEnvelope(datasetId, bundle, enclaveCtx, maxBytes);
  }

  const loaded = loadBundleRecords(bundle, opts);
  if (!loaded.ok) {
    return buildErrorEnvelope(datasetId, loaded, enclaveCtx, maxBytes);
  }

  const fwFilter = normalizeFrameworkFilter(opts.framework);
  const domainFilter = opts.domain ? String(opts.domain).trim().toLowerCase() : null;
  const controlIdFilter = opts.controlId ? String(opts.controlId).trim().toLowerCase() : null;
  const queryText = opts.q ? String(opts.q).trim() : '';

  const normalized = loaded.records.map(normalizeRubricRecord).filter((r) => r.controlId || r.title);
  const filtered = normalized.filter((rec) => {
    // Hard Compliance Compartment Wall: when scoped to a specific regulated compartment,
    // exclude rubrics pinned exclusively to a DIFFERENT regulated compartment.
    if (
      enclaveCtx.isRegulated &&
      rec.enclaveCompartment &&
      REGULATED_COMPARTMENTS.includes(rec.enclaveCompartment) &&
      rec.enclaveCompartment !== enclaveCtx.compartment
    ) {
      return false;
    }
    if (fwFilter && rec.framework !== fwFilter) return false;
    if (domainFilter && rec.domain !== domainFilter) return false;
    if (controlIdFilter && rec.controlId.toLowerCase() !== controlIdFilter) return false;
    if (queryText) {
      const hay = `${rec.controlId} ${rec.framework} ${rec.domain} ${rec.title} ${rec.readinessCriteria}`;
      if (!matchesTextQuery(hay, queryText)) return false;
    }
    return true;
  });

  const { limit, offset } = normalizeLimitOffset(opts, 10, 50);
  const page = filtered.slice(offset, offset + limit);

  const payload = {
    ok: true,
    datasetId,
    status: bundle.status,
    synced: bundle.synced,
    fallbackUsed: bundle.fallbackUsed,
    source: bundle.source,
    version: bundle.version,
    sha256: bundle.sha256,
    queryBackend: loaded.queryBackend,
    enclaveMode: enclaveCtx.enclaveMode,
    compartment: enclaveCtx.compartment,
    compliancePosture: HARD_COPY_LOCK_RECOMMENDATION,
    totalMatches: filtered.length,
    returnedCount: page.length,
    offset,
    limit,
    hasMore: offset + page.length < filtered.length,
    syncHint: bundle.syncHint,
    results: page,
  };

  return enforceDatasetOutputBudget(payload, { maxBytes }).payload;
}

/**
 * Queries the offline csa-caiq-sig-lite security questionnaire control bank dataset.
 */
function queryQuestionnaireBank(opts = {}) {
  const datasetId = 'csa-caiq-sig-lite';
  const enclaveCtx = resolveEnclaveContext(opts);
  const maxBytes = opts.maxBytes || MAX_DATASET_OUTPUT_BYTES;

  if (typeof opts.sql === 'string' && opts.sql.trim()) {
    const sqlCheck = validateDuckDbSql(opts.sql, { enclave: enclaveCtx.enclaveMode });
    if (!sqlCheck.ok) {
      return buildErrorEnvelope(datasetId, sqlCheck, enclaveCtx, maxBytes);
    }
  }

  const bundle = resolveDatasetBundle(datasetId, opts);
  if (!bundle.ok) {
    return buildErrorEnvelope(datasetId, bundle, enclaveCtx, maxBytes);
  }

  const loaded = loadBundleRecords(bundle, opts);
  if (!loaded.ok) {
    return buildErrorEnvelope(datasetId, loaded, enclaveCtx, maxBytes);
  }

  const fwFilter = normalizeFrameworkFilter(opts.framework);
  const domainFilter = opts.domain ? String(opts.domain).trim().toLowerCase() : null;
  const topicFilter = opts.topic ? String(opts.topic).trim().toLowerCase() : null;
  const idFilter = (opts.id || opts.controlId)
    ? String(opts.id || opts.controlId).trim().toLowerCase()
    : null;
  const queryText = opts.q ? String(opts.q).trim() : '';

  const normalized = loaded.records.map(normalizeQuestionRecord).filter((r) => r.id && r.question);
  const filtered = normalized.filter((rec) => {
    if (fwFilter && rec.framework !== fwFilter) return false;
    if (domainFilter && rec.domain !== domainFilter) return false;
    if (topicFilter && rec.topic !== topicFilter) return false;
    if (idFilter && rec.id.toLowerCase() !== idFilter) return false;
    if (queryText) {
      const hay = `${rec.id} ${rec.framework} ${rec.domain} ${rec.topic} ${rec.question} ${rec.rubricControlIds.join(' ')}`;
      if (!matchesTextQuery(hay, queryText)) return false;
    }
    return true;
  });

  const { limit, offset } = normalizeLimitOffset(opts, 15, 50);
  const page = filtered.slice(offset, offset + limit);

  const payload = {
    ok: true,
    datasetId,
    status: bundle.status,
    synced: bundle.synced,
    fallbackUsed: bundle.fallbackUsed,
    source: bundle.source,
    version: bundle.version,
    sha256: bundle.sha256,
    queryBackend: loaded.queryBackend,
    enclaveMode: enclaveCtx.enclaveMode,
    compartment: enclaveCtx.compartment,
    framework: fwFilter,
    totalMatches: filtered.length,
    returnedCount: page.length,
    offset,
    limit,
    hasMore: offset + page.length < filtered.length,
    syncHint: bundle.syncHint,
    results: page,
  };

  return enforceDatasetOutputBudget(payload, { maxBytes }).payload;
}

/**
 * Looks up NAICS / SIC industry taxonomy, canonical B2B segments, and regulated-sector flags.
 * Accepts either lookupNaicsSic({ naics, sic, code, q, ... }) or lookupNaicsSic('522110', opts).
 */
function lookupNaicsSic(inputOrOpts = {}, extraOpts = {}) {
  const opts =
    typeof inputOrOpts === 'string' || typeof inputOrOpts === 'number'
      ? Object.assign({}, extraOpts, { code: String(inputOrOpts) })
      : isPlainObject(inputOrOpts)
        ? inputOrOpts
        : {};

  const datasetId = 'naics-sic-firmographics';
  const enclaveCtx = resolveEnclaveContext(opts);
  const maxBytes = opts.maxBytes || MAX_DATASET_OUTPUT_BYTES;

  if (typeof opts.sql === 'string' && opts.sql.trim()) {
    const sqlCheck = validateDuckDbSql(opts.sql, { enclave: enclaveCtx.enclaveMode });
    if (!sqlCheck.ok) {
      return buildErrorEnvelope(datasetId, sqlCheck, enclaveCtx, maxBytes);
    }
  }

  const bundle = resolveDatasetBundle(datasetId, opts);
  if (!bundle.ok) {
    return buildErrorEnvelope(datasetId, bundle, enclaveCtx, maxBytes);
  }

  const loaded = loadBundleRecords(bundle, opts);
  if (!loaded.ok) {
    return buildErrorEnvelope(datasetId, loaded, enclaveCtx, maxBytes);
  }

  const naicsFilter = opts.naics ? String(opts.naics).replace(/[^0-9]/g, '') : '';
  const sicFilter = opts.sic ? String(opts.sic).replace(/[^0-9]/g, '') : '';
  const genericCode = opts.code ? String(opts.code).replace(/[^0-9]/g, '') : '';
  const sectorFilter = opts.sector ? String(opts.sector).trim().toLowerCase() : '';
  const segmentFilter = opts.segment ? String(opts.segment).trim().toLowerCase() : '';
  const regulatedOnly = Boolean(opts.regulatedOnly);
  const queryText = opts.q ? String(opts.q).trim() : '';

  const normalized = loaded.records.map(normalizeNaicsSicRecord).filter((r) => r.naics || r.sic || r.title);

  const scored = [];
  for (const rec of normalized) {
    let rank = 10;

    if (naicsFilter) {
      if (!rec.naics) continue;
      if (rec.naics === naicsFilter) {
        rank = 0;
      } else if (rec.naics.startsWith(naicsFilter) || naicsFilter.startsWith(rec.naics)) {
        rank = 2;
      } else {
        continue;
      }
    }

    if (sicFilter) {
      if (!rec.sic) continue;
      if (rec.sic === sicFilter) {
        rank = Math.min(rank, 0);
      } else if (rec.sic.startsWith(sicFilter) || sicFilter.startsWith(rec.sic)) {
        rank = Math.min(rank, 2);
      } else {
        continue;
      }
    }

    if (genericCode && !naicsFilter && !sicFilter) {
      const exactNaics = rec.naics && rec.naics === genericCode;
      const exactSic = rec.sic && rec.sic === genericCode;
      const prefixNaics = rec.naics && (rec.naics.startsWith(genericCode) || genericCode.startsWith(rec.naics));
      const prefixSic = rec.sic && (rec.sic.startsWith(genericCode) || genericCode.startsWith(rec.sic));
      if (exactNaics || exactSic) {
        rank = 0;
      } else if (prefixNaics || prefixSic) {
        rank = 2;
      } else {
        continue;
      }
    }

    if (sectorFilter && !rec.sector.toLowerCase().includes(sectorFilter)) continue;
    if (segmentFilter && !rec.canonicalSegment.toLowerCase().includes(segmentFilter)) continue;
    if (regulatedOnly && !rec.regulatedSector) continue;

    if (queryText) {
      const hay = `${rec.naics || ''} ${rec.sic || ''} ${rec.title} ${rec.sector} ${rec.canonicalSegment} ${rec.compartments.join(' ')} ${rec.complianceFrameworks.join(' ')}`;
      if (!matchesTextQuery(hay, queryText)) continue;
    }

    scored.push({ rec, rank });
  }

  scored.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    return String(a.rec.naics || a.rec.sic || '').localeCompare(String(b.rec.naics || b.rec.sic || ''));
  });

  const filtered = scored.map((s) => s.rec);
  const { limit, offset } = normalizeLimitOffset(opts, 10, 50);
  const page = filtered.slice(offset, offset + limit);
  const topMatch = filtered.length > 0 ? filtered[0] : null;

  const payload = {
    ok: true,
    datasetId,
    status: bundle.status,
    synced: bundle.synced,
    fallbackUsed: bundle.fallbackUsed,
    source: bundle.source,
    version: bundle.version,
    sha256: bundle.sha256,
    queryBackend: loaded.queryBackend,
    enclaveMode: enclaveCtx.enclaveMode,
    compartment: enclaveCtx.compartment,
    query: {
      naics: naicsFilter || null,
      sic: sicFilter || null,
      code: genericCode || null,
      q: queryText ? sanitizeDatasetText(queryText, 120) : null,
    },
    matched: Boolean(topMatch),
    match: topMatch,
    totalMatches: filtered.length,
    returnedCount: page.length,
    offset,
    limit,
    hasMore: offset + page.length < filtered.length,
    syncHint: bundle.syncHint,
    results: page,
  };

  return enforceDatasetOutputBudget(payload, { maxBytes }).payload;
}

/**
 * Unified dispatcher routing a dataset ID to its typed bounded query function.
 */
function queryDataset(datasetId, opts = {}) {
  const enclaveCtx = resolveEnclaveContext(opts);
  const maxBytes = opts.maxBytes || MAX_DATASET_OUTPUT_BYTES;
  const idCheck = validateDatasetId(datasetId);
  if (!idCheck.ok) {
    return buildErrorEnvelope(String(datasetId || ''), idCheck, enclaveCtx, maxBytes);
  }
  if (idCheck.id === 'compliance-rubrics') {
    return queryComplianceRubrics(opts);
  }
  if (idCheck.id === 'csa-caiq-sig-lite') {
    return queryQuestionnaireBank(opts);
  }
  if (idCheck.id === 'naics-sic-firmographics') {
    return lookupNaicsSic(opts);
  }
  return buildErrorEnvelope(idCheck.id, { status: 'unknown_dataset', error: 'Unsupported dataset' }, enclaveCtx, maxBytes);
}

module.exports = {
  DEALMAKER_DATASETS,
  DATASET_IDS,
  BUILTIN_FALLBACK_DATASETS,
  BUILTIN_FALLBACK_BYTES,
  MAX_DATASET_OUTPUT_BYTES,
  MAX_MANIFEST_BYTES,
  MAX_DATASET_FILE_BYTES,
  MAX_FALLBACK_BYTES,
  ALLOWED_CHILD_ENV_KEYS,
  SCRUBBED_ENV_KEYS,
  ENCLAVE_STRIPPED_ENV_KEYS,
  DUCKDB_ENCLAVE_INIT_SQL,
  resolveDatasetsDir,
  resolveEnclaveContext,
  scrubChildEnv,
  validateDatasetId,
  validateVersionSlug,
  validateRelativeBundlePath,
  validateDuckDbSql,
  runDuckDbReadOnlyQuery,
  enforceDatasetOutputBudget,
  resolveDatasetBundle,
  getDatasetStatus,
  queryComplianceRubrics,
  queryQuestionnaireBank,
  lookupNaicsSic,
  queryDataset,
};
