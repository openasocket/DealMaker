'use strict';

// DealMaker Zero-Dependency Read-Only Evidence Loader (engine/evidence-loader.js).
// Collects provenance-tagged workspace facts from .dealmaker.json, sibling Crew stores
// (.redline.json, .infrasmith.json, .tinfoil.json, .storyteller.json, .measureup.json),
// read-only .ai-audit/ VIBES provenance, and vetted repository evidence files
// (SECURITY.md, PRIVACY.md, SLA.md, LICENSE, package.json, .github/workflows/*.yml,
// Dockerfile, and shallow IaC manifests).
//
// Security & truth invariants:
// - Strictly read-only (zero writes, never mutates sibling Crew stores or .ai-audit/)
// - Fail-closed symlink & traversal rejection (assertNoSymlinksUnderRoot + O_NOFOLLOW)
// - Secret/PII/URL/IP/path stripping via scrubSensitiveText + findSensitiveViolation
// - INV-DC-10 Hard Copy Lock: compliance claims default to
//   "Control Readiness & Pre-Assessment Evidence" (certified: false) unless .redline.json
//   explicitly records a verified active auditor attestation.
// - Hard Compliance Compartment Wall (commercial vs cmmc/finsec/hipaa)

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {
  DEFAULT_MAX_CONFIG_BYTES,
  isPlainObject,
  dirCycleKey,
  assertNotSymlinkIfExists,
  assertNoSymlinksUnderRoot,
  readBoundedFileIfExistsNoFollow,
} = require('../lib/fs-safe');
const ledgerMod = require('../hooks/ledger');
const memoryMod = require('../hooks/memory');
const {
  MAX_TOON_OUTPUT_BYTES,
  capToonPayload,
  capJsonPayload,
  resolveCliOutputFormat,
  ToonFormatError,
} = require('./toon-format');

const {
  HARD_COPY_LOCK_RECOMMENDATION,
  SENSITIVE_PATTERNS,
  findSensitiveViolation,
  detectRoadmapOverpromise,
  readVibesSummary,
  defaultLedger,
  sanitizeLedger,
} = ledgerMod;

const {
  ALLOWED_COMPARTMENTS,
  REGULATED_COMPARTMENTS,
  validateSlug,
  scrubSensitiveText,
  resolveMemoryPaths,
  assertCompartmentCompatible,
  filterByCompartment,
} = memoryMod;

const CERTIFICATION_CLAIM_RE =
  /\b((?:SOC\s*2(?:\s*Type\s*(?:I{1,2}|1|2))?|CMMC(?:\s*2\.0)?(?:\s*Level\s*[1-3])?|HIPAA|ISO(?:\/IEC)?[\s-]*27001|PCI[\s-]*DSS|FedRAMP(?:\s*(?:Low|Moderate|High))?)\s+(?:certified|certification|compliant(?:\s+certification)?|authorized|accredited))\b/gi;

const MAX_EVIDENCE_FILE_BYTES = 256 * 1024; // 256 KiB cap for vetted repo text files
const MAX_TOTAL_EVIDENCE_BYTES = 4 * 1024 * 1024; // 4 MiB aggregate scan cap across repo files
const DEFAULT_TIMEOUT_MS = 15000;
const MAX_WORKFLOW_FILES = 16;
const MAX_IAC_FILES = 24;
const MAX_IAC_DEPTH = 2;
const MAX_FACTS = 256;
const MAX_EVIDENCE_LINE_LENGTH = 4096;

const SKIP_EVIDENCE_FILENAMES = new Set([
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lockb',
  'bun.lock',
  'cargo.lock',
  'poetry.lock',
  'pipfile.lock',
  'composer.lock',
  'gemfile.lock',
  'go.sum',
  'flake.lock',
]);

// Pre-compiled global variants of ledger SENSITIVE_PATTERNS (avoid per-call RegExp recompilation)
const SENSITIVE_GLOBAL_PATTERNS = SENSITIVE_PATTERNS.map((rule) => {
  const flags = rule.re.flags.includes('g') ? rule.re.flags : `${rule.re.flags}g`;
  return { name: rule.name, re: new RegExp(rule.re.source, flags) };
});

function isBinaryOrMinifiedText(content, { checkMinified = true } = {}) {
  if (typeof content !== 'string' || !content) return null;
  const sampleEnd = Math.min(content.length, 8192);
  if (content.indexOf('\u0000') !== -1 && content.indexOf('\u0000') < sampleEnd) {
    return 'binary-skipped';
  }
  if (checkMinified) {
    let lineStart = 0;
    while (lineStart < content.length) {
      const nl = content.indexOf('\n', lineStart);
      const lineEnd = nl === -1 ? content.length : nl;
      if (lineEnd - lineStart > MAX_EVIDENCE_LINE_LENGTH) {
        return 'minified-skipped';
      }
      if (nl === -1) break;
      lineStart = nl + 1;
    }
  }
  return null;
}

const PEER_STORE_SPECS = Object.freeze({
  redline: '.redline.json',
  infrasmith: '.infrasmith.json',
  tinfoil: '.tinfoil.json',
  storyteller: '.storyteller.json',
  measureup: '.measureup.json',
});

const OPTIONAL_PEER_STORES = Object.freeze({
  headhoncho: '.headhoncho.json',
  rainmaker: '.rainmaker.json',
  userchamp: '.userchamp.json',
  edgelord: '.edgelord.json',
});

const VETTED_SINGLE_FILES = Object.freeze([
  { relPath: 'SECURITY.md', category: 'security-policy' },
  { relPath: '.github/SECURITY.md', category: 'security-policy' },
  { relPath: 'PRIVACY.md', category: 'privacy-policy' },
  { relPath: 'PRIVACY_POLICY.md', category: 'privacy-policy' },
  { relPath: 'SLA.md', category: 'sla-policy' },
  { relPath: 'docs/SLA.md', category: 'sla-policy' },
  { relPath: 'LICENSE', category: 'license' },
  { relPath: 'LICENSE.md', category: 'license' },
  { relPath: 'LICENSE.txt', category: 'license' },
  { relPath: 'package.json', category: 'package-manifest' },
  { relPath: 'Dockerfile', category: 'container-config' },
]);

const VETTED_IAC_DIRS = Object.freeze([
  'infra',
  'infrastructure',
  'terraform',
  'iac',
  'deploy',
  'k8s',
  'kubernetes',
  'helm',
  'pulumi',
  'cloudformation',
]);

const VETTED_IAC_FILENAMES = new Set([
  'docker-compose.yml',
  'docker-compose.yaml',
  'compose.yml',
  'compose.yaml',
  'chart.yaml',
  'chart.yml',
  'pulumi.yaml',
  'pulumi.yml',
  'cdk.json',
  'serverless.yml',
  'serverless.yaml',
  'kustomization.yaml',
  'kustomization.yml',
  'template.yaml',
  'template.yml',
  'fly.toml',
  'render.yaml',
  'vercel.json',
  'netlify.toml',
]);

const INACTIVE_ATTESTATION_STATUSES = new Set([
  'expired',
  'revoked',
  'pending',
  'pending-review',
  'in-progress',
  'in_progress',
  'draft',
  'readiness',
  'readiness-only',
  'planned',
  'self-assessed',
  'self_assessed',
  'suspended',
  'failed',
  'none',
  'unverified',
]);

const SKIP_SCAN_DIRS = new Set([
  '.git',
  'node_modules',
  '.local',
  'coverage',
  '.propellerhead-graph',
  'rustygraphify-out',
  '.sloptimize',
  '.maestro',
  '.crew',
  '.ai-audit',
]);

function toPosixRel(relPath) {
  return String(relPath || '').split(path.sep).join('/');
}

function normalizeCompartmentValue(value) {
  const v = String(value || 'commercial').trim().toLowerCase();
  if (!ALLOWED_COMPARTMENTS.includes(v)) {
    throw new Error(`Invalid compartment "${value}". Allowed: ${ALLOWED_COMPARTMENTS.join(', ')}`);
  }
  return v;
}

function classifyReadError(err) {
  const msg = String((err && err.message) || '');
  const code = err && err.code;
  if (/symlink/i.test(msg) || code === 'ELOOP' || code === 'EMLINK') return 'symlink-rejected';
  if (/outside boundary|traversal/i.test(msg)) return 'boundary-escape';
  if (/exceeds maximum size/i.test(msg)) return 'oversized';
  if (/non-regular/i.test(msg)) return 'not-regular-file';
  if (/Invalid JSON/i.test(msg)) return 'invalid-json';
  if (/Expected JSON object/i.test(msg)) return 'invalid-json-object';
  return 'read-failed';
}

function sanitizeText(text, { preserveNewlines = false, counter = null, maxLength = 512 } = {}) {
  const raw = String(text == null ? '' : text);
  if (!raw) return '';

  let out = scrubSensitiveText(raw, { preserveNewlines });
  if (out !== raw && counter && out.includes('[REDACTED]')) {
    counter.count += 1;
  }

  // Secondary scrub pass covering all ledger SENSITIVE_PATTERNS (e.g. sendgrid-key, /tmp, /etc, ~/).
  for (const rule of SENSITIVE_GLOBAL_PATTERNS) {
    rule.re.lastIndex = 0;
    out = out.replace(rule.re, (match) => {
      if (counter) counter.count += 1;
      if (/^[\s"'(=:,[\]]/.test(match)) {
        return `${match[0]}[REDACTED]`;
      }
      return '[REDACTED]';
    });
    rule.re.lastIndex = 0;
  }

  // Final fail-closed multi-view gate (catches unicode/percent/base64 obfuscated secrets/PII).
  const violation = findSensitiveViolation(out);
  if (violation) {
    if (counter) counter.count += 1;
    return '[REDACTED:SENSITIVE_CONTENT]';
  }

  if (!preserveNewlines) {
    out = out.replace(/\s+/g, ' ').trim();
  } else {
    out = out.trim();
  }

  if (maxLength > 0 && out.length > maxLength) {
    out = `${out.slice(0, Math.max(0, maxLength - 3)).trimEnd()}...`;
  }
  return out;
}

function sanitizeStringList(items, counter = null, maxItems = 64, maxLength = 256) {
  if (!Array.isArray(items)) return [];
  const seen = new Set();
  const out = [];
  for (const item of items) {
    if (typeof item !== 'string' && typeof item !== 'number') continue;
    const clean = sanitizeText(String(item), { counter, maxLength });
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
    if (out.length >= maxItems) break;
  }
  return out;
}

function normalizeFrameworkName(name) {
  const s = String(name || '').trim().toLowerCase().replace(/[\s_/-]+/g, ' ');
  if (!s) return '';
  if (/^soc\s*2\s*type\s*(ii|2)$/.test(s)) return 'soc2-type-ii';
  if (/^soc\s*2\s*type\s*(i|1)$/.test(s)) return 'soc2-type-i';
  if (/^soc\s*2$/.test(s)) return 'soc2';
  if (/^cmmc(?:\s*2\.0)?\s*level\s*([1-3])$/.test(s)) {
    const m = s.match(/level\s*([1-3])$/);
    return `cmmc-level-${m[1]}`;
  }
  if (/^cmmc(?:\s*2\.0)?$/.test(s)) return 'cmmc';
  if (/^hipaa$/.test(s)) return 'hipaa';
  if (/^iso(?:\s*iec)?\s*27001$/.test(s)) return 'iso-27001';
  if (/^pci\s*dss$/.test(s)) return 'pci-dss';
  if (/^fedramp(?:\s*(low|moderate|high))?$/.test(s)) {
    const m = s.match(/(low|moderate|high)$/);
    return m ? `fedramp-${m[1]}` : 'fedramp';
  }
  return s.replace(/[^a-z0-9]+/g, '-').replace(/^-+/, '').replace(/(?<!-)-+$/, '');
}

/**
 * Strictly reads a workspace-contained relative file without following symlinks.
 * Rejects absolute paths, `..` traversal, NUL bytes, symlinks at any path segment,
 * non-regular files, and oversized files.
 */
function readSafeWorkspaceFile(
  root,
  relPath,
  { maxBytes = MAX_EVIDENCE_FILE_BYTES, label = 'workspace file' } = {}
) {
  const resolvedRoot = path.resolve(root || process.cwd());
  const rawRel = String(relPath || '');
  if (!rawRel || rawRel.includes('\0')) {
    throw new Error(`Invalid ${label}: empty or NUL path`);
  }
  if (path.isAbsolute(rawRel)) {
    throw new Error(`Refusing ${label} outside boundary: absolute path not allowed`);
  }
  const normalizedRel = path.normalize(rawRel);
  if (
    normalizedRel === '..' ||
    normalizedRel.startsWith(`..${path.sep}`) ||
    path.isAbsolute(normalizedRel)
  ) {
    throw new Error(`Refusing ${label} outside boundary: traversal detected`);
  }

  const fullPath = path.resolve(resolvedRoot, normalizedRel);
  assertNoSymlinksUnderRoot(fullPath, resolvedRoot, label);

  const content = readBoundedFileIfExistsNoFollow(fullPath, maxBytes, label);
  if (content === null) {
    return {
      exists: false,
      relPath: toPosixRel(normalizedRel),
      content: null,
      bytes: 0,
      sha256: null,
    };
  }

  const buf = Buffer.from(content, 'utf8');
  return {
    exists: true,
    relPath: toPosixRel(normalizedRel),
    content,
    bytes: buf.length,
    sha256: crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16),
  };
}

function readSafeWorkspaceJson(
  root,
  relPath,
  { maxBytes = DEFAULT_MAX_CONFIG_BYTES, label = 'workspace JSON' } = {}
) {
  const res = readSafeWorkspaceFile(root, relPath, { maxBytes, label });
  if (!res.exists) {
    return { exists: false, relPath: res.relPath, data: null, bytes: 0, sha256: null };
  }
  let parsed;
  try {
    parsed = JSON.parse(res.content);
  } catch (err) {
    throw new Error(`Invalid JSON in ${label}: ${err.message}`);
  }
  if (!isPlainObject(parsed)) {
    const kind = parsed === null ? 'null' : Array.isArray(parsed) ? 'array' : typeof parsed;
    throw new Error(`Expected JSON object in ${label}, got ${kind}`);
  }
  return {
    exists: true,
    relPath: res.relPath,
    data: parsed,
    bytes: res.bytes,
    sha256: res.sha256,
  };
}

/**
 * Evaluates .redline.json auditor attestations under INV-DC-10 Hard Copy Lock.
 * Unless .redline.json explicitly records a verified active auditor attestation
 * (framework + non-empty auditor + active/verified status + non-expired date),
 * compliance claims are locked to "Control Readiness & Pre-Assessment Evidence" (certified: false).
 */
function evaluateAuditorAttestations(redlineStore, { now = new Date(), counter = null } = {}) {
  const rl = isPlainObject(redlineStore) ? redlineStore : null;
  const nowMs = now instanceof Date ? now.getTime() : Date.parse(String(now || '')) || Date.now();

  const activeAttestations = [];
  const inactiveAttestations = [];
  const certifiedFrameworkSet = new Set();
  const revokedFrameworkSet = new Set();
  const attestationConflicts = [];

  if (rl) {
    const rawEntries = [];
    if (Array.isArray(rl.auditorAttestations)) rawEntries.push(...rl.auditorAttestations);
    if (Array.isArray(rl.attestations)) rawEntries.push(...rl.attestations);
    if (isPlainObject(rl.auditorAttestation)) rawEntries.push(rl.auditorAttestation);
    if (Array.isArray(rl.verifiedCertifications)) {
      for (const entry of rl.verifiedCertifications) {
        if (isPlainObject(entry)) {
          rawEntries.push(entry);
        } else if (typeof entry === 'string' && entry.trim()) {
          // Bare string without auditor attestation metadata cannot bypass INV-DC-10 alone.
          inactiveAttestations.push({
            framework: sanitizeText(entry, { counter, maxLength: 96 }),
            normalizedFramework: normalizeFrameworkName(entry),
            status: 'unverified',
            verified: false,
            certified: false,
            reason: 'missing-auditor-attestation',
            source: '.redline.json',
          });
        }
      }
    }

    for (const raw of rawEntries) {
      if (!isPlainObject(raw)) continue;
      const rawFramework = raw.framework || raw.standard || raw.certification || raw.name || '';
      const framework = sanitizeText(rawFramework, { counter, maxLength: 96 });
      if (!framework) continue;
      const normalizedFramework = normalizeFrameworkName(framework);

      const rawAuditor = raw.auditor || raw.assessor || raw.issuer || raw.firm || '';
      const auditor = sanitizeText(rawAuditor, { counter, maxLength: 128 });

      const statusRaw = String(raw.status || (raw.active === true ? 'active' : '')).trim().toLowerCase();
      const verifiedFlag = raw.verified === true || raw.auditorVerified === true;
      const explicitlyFalse = raw.verified === false || raw.active === false;
      const statusIsInactive = statusRaw !== '' && INACTIVE_ATTESTATION_STATUSES.has(statusRaw);
      const statusIsActive = statusRaw === 'active' || statusRaw === 'verified' || raw.active === true;

      const expiryRaw = raw.expiresAt || raw.validUntil || raw.expiry || raw.expirationDate || null;
      let expiresAt = null;
      let isExpired = false;
      let invalidExpiry = false;
      if (expiryRaw !== null && expiryRaw !== undefined && String(expiryRaw).trim() !== '') {
        const parsedMs = Date.parse(String(expiryRaw));
        if (!Number.isFinite(parsedMs)) {
          invalidExpiry = true;
        } else {
          expiresAt = new Date(parsedMs).toISOString();
          if (parsedMs <= nowMs) {
            isExpired = true;
          }
        }
      }

      const isVerifiedActive =
        Boolean(auditor) &&
        !explicitlyFalse &&
        !statusIsInactive &&
        !isExpired &&
        !invalidExpiry &&
        verifiedFlag &&
        statusIsActive;

      if (isVerifiedActive) {
        certifiedFrameworkSet.add(normalizedFramework);
        activeAttestations.push({
          framework,
          normalizedFramework,
          auditor,
          status: 'active',
          verified: true,
          certified: true,
          expiresAt,
          reportId: raw.reportId ? sanitizeText(raw.reportId, { counter, maxLength: 64 }) : null,
          source: '.redline.json',
        });
      } else {
        let reason = 'not-verified-active';
        if (!auditor) reason = 'missing-auditor';
        else if (isExpired) reason = 'expired';
        else if (invalidExpiry) reason = 'invalid-expiry-date';
        else if (statusIsInactive || raw.active === false) reason = `status:${statusRaw || 'inactive'}`;
        else if (!verifiedFlag) reason = 'unverified-flag';

        if (statusRaw === 'revoked' || statusRaw === 'suspended' || statusRaw === 'failed') {
          revokedFrameworkSet.add(normalizedFramework);
        }

        inactiveAttestations.push({
          framework,
          normalizedFramework,
          auditor: auditor || null,
          status: statusRaw || 'unverified',
          verified: false,
          certified: false,
          expiresAt,
          reason,
          source: '.redline.json',
        });
      }
    }
  }

  // Fail-closed revocation conflict resolution: if .redline.json records both an active attestation
  // and a revoked/suspended/failed attestation for the same framework, revoke active status and lock.
  const filteredActive = [];
  for (const att of activeAttestations) {
    const isRevoked =
      revokedFrameworkSet.has(att.normalizedFramework) ||
      Array.from(revokedFrameworkSet).some(
        (rf) => att.normalizedFramework.startsWith(`${rf}-`) || rf.startsWith(`${att.normalizedFramework}-`)
      );
    if (isRevoked) {
      certifiedFrameworkSet.delete(att.normalizedFramework);
      inactiveAttestations.push(
        Object.assign({}, att, {
          status: 'revoked-conflict',
          verified: false,
          certified: false,
          reason: 'contradictory-revocation-in-redline',
        })
      );
      attestationConflicts.push({
        kind: 'attestation-revocation-conflict',
        framework: att.framework,
        normalizedFramework: att.normalizedFramework,
        sources: ['.redline.json'],
        resolution: 'fail-closed-hard-copy-lock',
        detail: `Contradictory .redline.json attestations for ${att.framework} (active alongside revoked/suspended/failed); INV-DC-10 Hard Copy Lock enforced.`,
      });
    } else {
      filteredActive.push(att);
    }
  }

  const certifiedFrameworks = Array.from(certifiedFrameworkSet).sort();
  const certified = filteredActive.length > 0;

  return {
    status: certified ? 'verified-active' : 'readiness-only',
    certified,
    hardCopyLock: !certified,
    compliancePosture: certified
      ? sanitizeText(
          (rl && rl.compliancePosture) || 'Verified Active Auditor Attestation',
          { counter, maxLength: 160 }
        )
      : HARD_COPY_LOCK_RECOMMENDATION,
    recommendedCopy: HARD_COPY_LOCK_RECOMMENDATION,
    activeAttestations: filteredActive,
    inactiveAttestations,
    certifiedFrameworks,
    conflicts: attestationConflicts,
    source: rl ? '.redline.json' : 'default-lock',
  };
}

function isFrameworkCertified(evidenceOrStatus, frameworkName) {
  const status =
    evidenceOrStatus && evidenceOrStatus.attestationStatus
      ? evidenceOrStatus.attestationStatus
      : evidenceOrStatus;
  if (!status || !status.certified || !Array.isArray(status.certifiedFrameworks)) {
    return false;
  }
  const target = normalizeFrameworkName(frameworkName);
  if (!target) return false;
  return status.certifiedFrameworks.some(
    (cf) => cf === target || cf.startsWith(`${target}-`)
  );
}

function applyHardCopyLock(text, evidenceOrStatus) {
  const raw = String(text == null ? '' : text);
  const violations = [];
  let safeText = raw;

  CERTIFICATION_CLAIM_RE.lastIndex = 0;
  let match;
  const replacements = [];
  while ((match = CERTIFICATION_CLAIM_RE.exec(raw)) !== null) {
    const claim = match[1];
    const prefixStart = Math.max(0, match.index - 24);
    const before = raw.slice(prefixStart, match.index).toLowerCase();
    const isNegated = /\b(?:not|no|never|without|avoid|cannot claim|don't claim)(?<!\s)\s+$/.test(before);
    if (isNegated) continue;

    const frameworkPart = claim.replace(
      /(?<!\s)\s+(?:certified|certification|compliant(?:\s+certification)?|authorized|accredited)$/i,
      ''
    );
    if (!isFrameworkCertified(evidenceOrStatus, frameworkPart)) {
      violations.push(
        `INV-DC-10 Hard Copy Lock blocked unverified compliance claim "${claim}"; use "${HARD_COPY_LOCK_RECOMMENDATION}".`
      );
      replacements.push({ claim, frameworkPart });
    }
  }
  CERTIFICATION_CLAIM_RE.lastIndex = 0;

  for (const r of replacements) {
    safeText = safeText.split(r.claim).join(`${r.frameworkPart} ${HARD_COPY_LOCK_RECOMMENDATION}`);
  }

  return {
    locked: violations.length > 0,
    certified: violations.length === 0 && Boolean(
      (evidenceOrStatus && evidenceOrStatus.attestationStatus
        ? evidenceOrStatus.attestationStatus.certified
        : evidenceOrStatus && evidenceOrStatus.certified)
    ),
    violations,
    safeText,
    recommendedCopy: HARD_COPY_LOCK_RECOMMENDATION,
  };
}

function checkStoreCompartment(storeObj, activeCompartment, activeEnclaveId) {
  if (!isPlainObject(storeObj)) return { allowed: true };
  const rawClass = storeObj.compartment || storeObj.classification || null;
  const rawEnc = storeObj.enclaveId || null;
  if (!rawClass && !rawEnc) return { allowed: true };

  let normalizedClass = 'commercial';
  if (rawClass) {
    try {
      normalizedClass = normalizeCompartmentValue(rawClass);
    } catch {
      return { allowed: false, reason: 'invalid-compartment' };
    }
  }
  try {
    assertCompartmentCompatible(normalizedClass, activeCompartment, rawEnc, activeEnclaveId);
    return { allowed: true, compartment: normalizedClass, enclaveId: rawEnc };
  } catch {
    return { allowed: false, reason: 'compartment-wall-blocked' };
  }
}

function filterControlsByCompartment(items, activeCompartment, activeEnclaveId) {
  if (!Array.isArray(items)) return [];
  const candidates = [];
  for (const item of items) {
    if (!isPlainObject(item)) continue;
    const compCheck = checkStoreCompartment(item, activeCompartment, activeEnclaveId);
    if (!compCheck.allowed) continue;
    candidates.push(
      Object.assign({}, item, {
        classification: item.classification || item.compartment || 'commercial',
      })
    );
  }
  return filterByCompartment(candidates, {
    compartment: activeCompartment,
    enclaveId: activeEnclaveId,
  });
}

function parseFiniteNumber(val) {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function extractNumericDurationHours(text, labelPattern) {
  const re = new RegExp(
    `${labelPattern}[^.\\n]{0,60}?(\\d+(?:\\.\\d+)?)\\s*(minutes?|mins?|hours?|hrs?|days?|business\\s+days?)`,
    'i'
  );
  const m = String(text || '').match(re);
  if (!m) return null;
  const num = Number(m[1]);
  if (!Number.isFinite(num) || num <= 0) return null;
  const unit = m[2].toLowerCase();
  if (unit.startsWith('min')) return Math.round((num / 60) * 100) / 100;
  if (unit.startsWith('business')) return Math.round(num * 24 * 100) / 100;
  if (unit.startsWith('day')) return Math.round(num * 24 * 100) / 100;
  return num;
}

function extractUptimePct(text) {
  const m = String(text || '').match(
    /(?:uptime|availability)[^.\n]{0,60}?(\b99(?:\.\d{1,3})?|\b100(?:\.0)?)\s*%/i
  );
  if (!m) return null;
  const pct = Number(m[1]);
  return Number.isFinite(pct) && pct > 0 && pct <= 100 ? pct : null;
}

function detectSpdxLicense(text) {
  const s = String(text || '');
  if (/MIT License|Permission is hereby granted, free of charge/i.test(s)) return 'MIT';
  if (/Apache License[\s\S]{0,80}Version 2\.0/i.test(s)) return 'Apache-2.0';
  if (/Mozilla Public License[\s\S]{0,40}2\.0/i.test(s)) return 'MPL-2.0';
  if (/GNU GENERAL PUBLIC LICENSE[\s\S]{0,40}Version 3/i.test(s)) return 'GPL-3.0';
  if (/ISC License/i.test(s)) return 'ISC';
  if (/Redistribution and use in source and binary forms/i.test(s)) {
    return /Neither the name of/i.test(s) ? 'BSD-3-Clause' : 'BSD-2-Clause';
  }
  return null;
}

function listWorkflowFilesSafe(resolvedRoot, rejectedSources, strictSymlinks) {
  const workflowsRel = '.github/workflows';
  const workflowsAbs = path.join(resolvedRoot, workflowsRel);
  try {
    const st = assertNoSymlinksUnderRoot(workflowsAbs, resolvedRoot, workflowsRel);
    if (!st || !st.isDirectory()) return [];
  } catch (err) {
    const reason = classifyReadError(err);
    rejectedSources.push({ source: workflowsRel, reason });
    if (strictSymlinks && (reason === 'symlink-rejected' || reason === 'boundary-escape')) {
      throw err;
    }
    return [];
  }

  let entries = [];
  try {
    entries = fs.readdirSync(workflowsAbs, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name)
    );
  } catch {
    return [];
  }

  const out = [];
  for (const entry of entries) {
    if (out.length >= MAX_WORKFLOW_FILES) break;
    if (!/\.ya?ml$/i.test(entry.name)) continue;
    const rel = `${workflowsRel}/${entry.name}`;
    if (entry.isSymbolicLink()) {
      rejectedSources.push({ source: rel, reason: 'symlink-rejected' });
      if (strictSymlinks) {
        throw new Error(`Refusing symlink in workflows: ${rel}`);
      }
      continue;
    }
    if (entry.isFile()) {
      out.push(rel);
    }
  }
  return out;
}

function isVettedIacFileName(name) {
  const lower = String(name || '').toLowerCase();
  if (SKIP_EVIDENCE_FILENAMES.has(lower) || lower.includes('.min.')) return false;
  if (VETTED_IAC_FILENAMES.has(lower)) return true;
  if (lower.endsWith('.tf') || lower.endsWith('.bicep')) return true;
  if (/^dockerfile\.[a-z0-9._-]+$/i.test(name)) return true;
  return false;
}

function listVettedIacFilesSafe(resolvedRoot, rejectedSources, strictSymlinks, { deadlineMs = 0 } = {}) {
  const found = [];
  const seenDirs = new Set();

  // 1. Scan workspace root for root-level IaC manifests & Dockerfile.*
  try {
    const rootEntries = fs.readdirSync(resolvedRoot, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name)
    );
    for (const entry of rootEntries) {
      if (found.length >= MAX_IAC_FILES) break;
      if (deadlineMs > 0 && Date.now() >= deadlineMs) break;
      if (!isVettedIacFileName(entry.name)) continue;
      if (entry.isSymbolicLink()) {
        rejectedSources.push({ source: entry.name, reason: 'symlink-rejected' });
        if (strictSymlinks) {
          throw new Error(`Refusing symlink IaC manifest: ${entry.name}`);
        }
        continue;
      }
      if (entry.isFile()) {
        found.push(entry.name);
      }
    }
  } catch (err) {
    if (strictSymlinks && classifyReadError(err) === 'symlink-rejected') throw err;
  }

  // 2. Scan shallow vetted IaC directories (depth <= MAX_IAC_DEPTH) with (dev, ino) cycle detection
  for (const dirName of VETTED_IAC_DIRS) {
    if (found.length >= MAX_IAC_FILES) break;
    if (deadlineMs > 0 && Date.now() >= deadlineMs) break;
    const dirAbs = path.join(resolvedRoot, dirName);
    let dirStat;
    try {
      dirStat = assertNoSymlinksUnderRoot(dirAbs, resolvedRoot, dirName);
    } catch (err) {
      const reason = classifyReadError(err);
      rejectedSources.push({ source: dirName, reason });
      if (strictSymlinks && (reason === 'symlink-rejected' || reason === 'boundary-escape')) {
        throw err;
      }
      continue;
    }
    if (!dirStat || !dirStat.isDirectory()) continue;

    const queue = [{ abs: dirAbs, rel: dirName, depth: 0 }];
    while (queue.length > 0 && found.length < MAX_IAC_FILES) {
      if (deadlineMs > 0 && Date.now() >= deadlineMs) break;
      const current = queue.shift();
      let curStat;
      try {
        curStat = assertNoSymlinksUnderRoot(current.abs, resolvedRoot, current.rel);
      } catch (err) {
        const reason = classifyReadError(err);
        rejectedSources.push({ source: current.rel, reason });
        if (strictSymlinks && (reason === 'symlink-rejected' || reason === 'boundary-escape')) {
          throw err;
        }
        continue;
      }
      if (!curStat || !curStat.isDirectory()) continue;
      const cycleKey = dirCycleKey(curStat);
      if (cycleKey) {
        if (seenDirs.has(cycleKey)) {
          rejectedSources.push({ source: current.rel, reason: 'directory-cycle' });
          continue;
        }
        seenDirs.add(cycleKey);
      }
      let entries = [];
      try {
        entries = fs.readdirSync(current.abs, { withFileTypes: true }).sort((a, b) =>
          a.name.localeCompare(b.name)
        );
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (found.length >= MAX_IAC_FILES) break;
        if (deadlineMs > 0 && Date.now() >= deadlineMs) break;
        const lowerName = entry.name.toLowerCase();
        if (SKIP_SCAN_DIRS.has(entry.name) || entry.name.startsWith('.') || SKIP_EVIDENCE_FILENAMES.has(lowerName) || lowerName.includes('.min.')) continue;
        const childRel = `${current.rel}/${entry.name}`;
        const childAbs = path.join(current.abs, entry.name);
        if (entry.isSymbolicLink()) {
          rejectedSources.push({ source: childRel, reason: 'symlink-rejected' });
          if (strictSymlinks) {
            throw new Error(`Refusing symlink inside IaC dir: ${childRel}`);
          }
          continue;
        }
        if (entry.isDirectory() && current.depth + 1 < MAX_IAC_DEPTH) {
          queue.push({ abs: childAbs, rel: childRel, depth: current.depth + 1 });
        } else if (
          entry.isFile() &&
          (isVettedIacFileName(entry.name) || /\.(?:ya?ml|json)$/i.test(entry.name))
        ) {
          found.push(childRel);
        }
      }
    }
  }

  return found;
}

function readVibesSafe(resolvedRoot, rejectedSources, strictSymlinks) {
  const emptyVibes = {
    present: false,
    manifestPresent: false,
    attestationsCount: 0,
    annotationsCount: 0,
    latestPrismRisk: null,
    readOnly: true,
  };

  const auditRel = '.ai-audit';
  const auditAbs = path.join(resolvedRoot, auditRel);
  try {
    const dirStat = assertNoSymlinksUnderRoot(auditAbs, resolvedRoot, auditRel);
    if (!dirStat) return emptyVibes;
    if (!dirStat.isDirectory()) {
      rejectedSources.push({ source: auditRel, reason: 'not-directory' });
      return emptyVibes;
    }
    for (const sub of ['manifest.json', 'annotations.jsonl', 'attestations']) {
      assertNoSymlinksUnderRoot(path.join(auditAbs, sub), resolvedRoot, `${auditRel}/${sub}`);
    }
  } catch (err) {
    const reason = classifyReadError(err);
    rejectedSources.push({ source: auditRel, reason });
    if (strictSymlinks && (reason === 'symlink-rejected' || reason === 'boundary-escape')) {
      throw err;
    }
    return emptyVibes;
  }

  const summary = readVibesSummary(resolvedRoot);
  if (summary && typeof summary.latestPrismRisk === 'string' && summary.latestPrismRisk.trim()) {
    summary.latestPrismRisk = sanitizeText(summary.latestPrismRisk, { maxLength: 64 }) || null;
  }
  return summary;
}

/**
 * Collects strictly read-only, provenance-tagged, secret-scrubbed evidence for a workspace.
 * Never mutates any file, sibling Crew store, or .ai-audit/ directory.
 */
function collectEvidence(options = {}) {
  const {
    cwd = process.cwd(),
    env = process.env,
    compartment: requestedCompartment,
    enclaveId: requestedEnclaveId,
    now = new Date(),
    strictSymlinks = false,
    maxFileBytes = MAX_EVIDENCE_FILE_BYTES,
    maxTotalBytes = MAX_TOTAL_EVIDENCE_BYTES,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  } = options || {};

  const resolvedTimeoutMs =
    Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) >= 0 ? Math.floor(Number(timeoutMs)) : DEFAULT_TIMEOUT_MS;
  const deadlineMs = resolvedTimeoutMs > 0 ? Date.now() + resolvedTimeoutMs : 0;
  const resolvedMaxTotalBytes =
    Number.isFinite(Number(maxTotalBytes)) && Number(maxTotalBytes) > 0
      ? Math.floor(Number(maxTotalBytes))
      : MAX_TOTAL_EVIDENCE_BYTES;
  let totalBytesScanned = 0;
  let timedOut = false;

  const isDeadlineExceeded = () => {
    if (deadlineMs > 0 && Date.now() >= deadlineMs) {
      timedOut = true;
      return true;
    }
    return false;
  };

  const resolvedRoot = path.resolve(cwd || process.cwd());
  const rootStat = assertNotSymlinkIfExists(resolvedRoot, 'workspace root');
  if (!rootStat || !rootStat.isDirectory()) {
    throw new Error('Workspace root does not exist or is not a directory');
  }

  const counter = { count: 0 };
  const rejectedSources = [];
  const controls = [];
  const facts = [];
  const repoFiles = [];

  const pushFact = (fact) => {
    if (facts.length >= MAX_FACTS) return;
    facts.push(fact);
  };

  const pushControl = ({
    id,
    domain,
    key,
    summary,
    status = 'documented',
    verified = true,
    certified = false,
    source,
    compartment: comp,
  }) => {
    const cleanSummary = sanitizeText(summary, { counter, maxLength: 320 });
    if (!cleanSummary) return;
    const item = {
      id: sanitizeText(id || `CTRL-${controls.length + 1}`, { counter, maxLength: 64 }),
      domain: sanitizeText(domain || 'general', { counter, maxLength: 48 }).toLowerCase(),
      key: sanitizeText(key || domain || 'control', { counter, maxLength: 64 }).toLowerCase(),
      summary: cleanSummary,
      status: sanitizeText(status, { counter, maxLength: 48 }).toLowerCase(),
      verified: Boolean(verified),
      certified: Boolean(certified),
      source,
      compartment: comp,
    };
    controls.push(item);
    pushFact({
      id: `FACT-${facts.length + 1}`,
      category: 'control',
      key: `${item.domain}:${item.key}`,
      summary: item.summary,
      value: item.status,
      source: item.source,
      verified: item.verified,
      certified: item.certified,
      compartment: item.compartment,
    });
  };

  // 1. Inspect optional .crew.json (read-only) for enclave lock / compartment defaults
  let crewPolicy = null;
  try {
    const crewRes = readSafeWorkspaceJson(resolvedRoot, '.crew.json', { label: '.crew.json' });
    if (crewRes.exists) crewPolicy = crewRes.data;
  } catch (err) {
    const reason = classifyReadError(err);
    rejectedSources.push({ source: '.crew.json', reason });
    if (strictSymlinks && (reason === 'symlink-rejected' || reason === 'boundary-escape')) {
      throw err;
    }
  }

  // 2. Inspect workspace .dealmaker.json strictly read-only
  let rawLedgerObj = null;
  let ledgerPresent = false;
  try {
    const dmRes = readSafeWorkspaceJson(resolvedRoot, '.dealmaker.json', {
      label: '.dealmaker.json',
    });
    if (dmRes.exists) {
      rawLedgerObj = dmRes.data;
      ledgerPresent = true;
    }
  } catch (err) {
    const reason = classifyReadError(err);
    rejectedSources.push({ source: '.dealmaker.json', reason });
    if (strictSymlinks && (reason === 'symlink-rejected' || reason === 'boundary-escape')) {
      throw err;
    }
  }

  const sanitizedLedger = rawLedgerObj ? sanitizeLedger(rawLedgerObj) : defaultLedger();

  // 3. Resolve active compartment & enclaveId using hooks/memory.js semantics
  const normalizedRequestedCompartment =
    requestedCompartment !== undefined &&
    requestedCompartment !== null &&
    String(requestedCompartment).trim() !== ''
      ? normalizeCompartmentValue(requestedCompartment)
      : null;
  const effectiveCompartmentInput =
    normalizedRequestedCompartment ||
    (crewPolicy && (crewPolicy.compartment || crewPolicy.enclaveCompartment)) ||
    sanitizedLedger.compartment ||
    'commercial';
  const effectiveEnclaveInput =
    requestedEnclaveId !== undefined
      ? requestedEnclaveId
      : normalizedRequestedCompartment === 'commercial'
        ? null
        : (crewPolicy && crewPolicy.enclaveId) || sanitizedLedger.enclaveId || null;

  const memPaths = resolveMemoryPaths({
    env,
    compartment: normalizeCompartmentValue(effectiveCompartmentInput),
    enclaveId: effectiveEnclaveInput ? validateSlug(effectiveEnclaveInput, 'enclaveId') : null,
  });

  const compartment = memPaths.compartment;
  const enclaveId = memPaths.enclaveId;
  const isRegulated = memPaths.isRegulated;

  // Enforce compartment compatibility on .dealmaker.json if caller explicitly requested a compartment
  let ledger = sanitizedLedger;
  if (ledgerPresent) {
    const dmCompCheck = checkStoreCompartment(rawLedgerObj, compartment, enclaveId);
    if (!dmCompCheck.allowed) {
      rejectedSources.push({ source: '.dealmaker.json', reason: dmCompCheck.reason });
      ledger = defaultLedger();
      ledgerPresent = false;
    }
  }

  // 4. Read-only sibling peer store loader
  const peers = {};
  const detectedPeers = [];
  const allPeerSpecs = Object.assign({}, PEER_STORE_SPECS, OPTIONAL_PEER_STORES);

  for (const [peerId, fileName] of Object.entries(allPeerSpecs)) {
    try {
      const res = readSafeWorkspaceJson(resolvedRoot, fileName, { label: fileName });
      if (!res.exists) continue;

      const compCheck = checkStoreCompartment(res.data, compartment, enclaveId);
      if (!compCheck.allowed) {
        rejectedSources.push({ source: fileName, reason: compCheck.reason });
        continue;
      }

      peers[peerId] = res.data;
      detectedPeers.push(peerId);
    } catch (err) {
      const reason = classifyReadError(err);
      rejectedSources.push({ source: fileName, reason });
      if (strictSymlinks && (reason === 'symlink-rejected' || reason === 'boundary-escape')) {
        throw err;
      }
    }
  }

  // 5. Evaluate INV-DC-10 Hard Copy Lock from .redline.json
  const redlineRaw = peers.redline || null;
  const attestationStatus = evaluateAuditorAttestations(redlineRaw, { now, counter });

  // 6. Initialize SLA bounds (strictly null / unverified until backed by verified source)
  const conflicts = Array.isArray(attestationStatus.conflicts)
    ? [...attestationStatus.conflicts]
    : [];
  const slaBounds = {
    verified: false,
    uptimeTargetPct: null,
    rtoHours: null,
    rpoHours: null,
    supportResponseHours: null,
    breachNotificationHours: null,
    dataResidency: [],
    sources: [],
    compartment,
    items: [],
    conflicts: [],
  };
  const slaValuesByMetric = new Map();

  const recordSlaMetric = (metric, value, unit, source, rawEvidence) => {
    if (value === null || value === undefined) return;
    slaBounds.verified = true;
    if (!slaBounds.sources.includes(source)) slaBounds.sources.push(source);

    if (!slaValuesByMetric.has(metric)) {
      slaValuesByMetric.set(metric, new Map());
    }
    const sourceMap = slaValuesByMetric.get(metric);
    sourceMap.set(source, value);

    const allEntries = Array.from(sourceMap.entries()).map(([src, val]) => ({
      source: src,
      value: val,
    }));
    const distinctValues = Array.from(new Set(allEntries.map((e) => e.value)));

    if (slaBounds[metric] === null) {
      slaBounds[metric] = value;
    } else if (distinctValues.length > 1) {
      // Fail-closed conservative bound: lowest uptime target, longest duration/notification window
      slaBounds[metric] =
        metric === 'uptimeTargetPct'
          ? Math.min(...distinctValues)
          : Math.max(...distinctValues);
    }

    if (distinctValues.length > 1) {
      const existingIdx = slaBounds.conflicts.findIndex((c) => c.metric === metric);
      const conflictObj = {
        kind: 'sla-conflict',
        metric,
        unit,
        values: allEntries,
        sources: allEntries.map((e) => e.source),
        conservativeValue: slaBounds[metric],
        resolution: 'conservative-and-needs-verification',
        detail: `Conflicting peer evidence for ${metric}: ${allEntries.map((e) => `${e.source}=${e.value}${unit === '%' ? '%' : ` ${unit}`}`).join(' vs ')}; reconcile peers before external commitment.`,
      };
      if (existingIdx >= 0) {
        slaBounds.conflicts[existingIdx] = conflictObj;
      } else {
        slaBounds.conflicts.push(conflictObj);
      }
    }

    const cleanEvidence = sanitizeText(rawEvidence || `${metric}: ${value} ${unit}`, {
      counter,
      maxLength: 200,
    });
    slaBounds.items.push({
      metric,
      value,
      unit,
      rawEvidence: cleanEvidence,
      source,
      verified: true,
      compartment,
    });
    pushFact({
      id: `FACT-${facts.length + 1}`,
      category: 'sla',
      key: metric,
      summary: cleanEvidence,
      value,
      source,
      verified: true,
      certified: false,
      compartment,
    });
  };

  const addResidency = (regions, source) => {
    const cleaned = sanitizeStringList(regions, counter, 16, 64);
    for (const r of cleaned) {
      if (!slaBounds.dataResidency.includes(r)) {
        slaBounds.dataResidency.push(r);
      }
    }
    if (cleaned.length > 0 && !slaBounds.sources.includes(source)) {
      slaBounds.sources.push(source);
    }
  };

  // 7. Extract structured facts from sibling peer stores
  const forbiddenClaims = [];
  const forbiddenSeen = new Set();
  const pushForbidden = (claim, source, kind) => {
    const clean = sanitizeText(claim, { counter, maxLength: 240 });
    if (!clean) return;
    const key = `${kind}:${clean.toLowerCase()}`;
    if (forbiddenSeen.has(key)) return;
    forbiddenSeen.add(key);
    forbiddenClaims.push({
      claim: clean,
      kind,
      source,
      verified: true,
      compartment,
    });
  };

  // 7a. RedLine (.redline.json)
  const redlineSummary = {
    present: Boolean(redlineRaw),
    compliancePosture: attestationStatus.compliancePosture,
    approvedClaims: [],
    blockedClaims: [],
    requiredClauses: [],
    dpaAvailable: null,
    msaAvailable: null,
    subprocessors: [],
  };

  if (redlineRaw) {
    redlineSummary.approvedClaims = sanitizeStringList(redlineRaw.approvedClaims, counter, 48);
    redlineSummary.blockedClaims = sanitizeStringList(redlineRaw.blockedClaims, counter, 48);
    redlineSummary.requiredClauses = sanitizeStringList(redlineRaw.requiredClauses, counter, 32);
    if (typeof redlineRaw.dpaAvailable === 'boolean') redlineSummary.dpaAvailable = redlineRaw.dpaAvailable;
    if (typeof redlineRaw.msaAvailable === 'boolean') redlineSummary.msaAvailable = redlineRaw.msaAvailable;
    if (Array.isArray(redlineRaw.subprocessors)) {
      redlineSummary.subprocessors = sanitizeStringList(redlineRaw.subprocessors, counter, 32, 96);
    }

    for (const blocked of redlineSummary.blockedClaims) {
      pushForbidden(blocked, '.redline.json', 'redline-blocked');
    }

    if (redlineSummary.dpaAvailable === true) {
      pushControl({
        id: 'RL-DPA',
        domain: 'privacy',
        key: 'dpa-available',
        summary: 'Data Processing Addendum (DPA) available per RedLine policy',
        status: 'verified',
        verified: true,
        source: '.redline.json',
        compartment,
      });
    }

    if (redlineSummary.approvedClaims.length > 0) {
      pushControl({
        id: 'RL-CLAIMS',
        domain: 'compliance',
        key: 'approved-claims',
        summary: `RedLine approved claims: ${redlineSummary.approvedClaims.slice(0, 6).join('; ')}`,
        status: attestationStatus.status,
        verified: true,
        certified: attestationStatus.certified,
        source: '.redline.json',
        compartment,
      });
    }

    pushControl({
      id: 'RL-ATTESTATION',
      domain: 'compliance',
      key: 'attestation-posture',
      summary: attestationStatus.certified
        ? `Verified active auditor attestations: ${attestationStatus.activeAttestations.map((a) => `${a.framework} (${a.auditor})`).join('; ')}`
        : `${HARD_COPY_LOCK_RECOMMENDATION} (no verified active auditor attestation in .redline.json)`,
      status: attestationStatus.status,
      verified: true,
      certified: attestationStatus.certified,
      source: '.redline.json',
      compartment,
    });

    const rlSla = isPlainObject(redlineRaw.slaBounds)
      ? redlineRaw.slaBounds
      : isPlainObject(redlineRaw.sla)
        ? redlineRaw.sla
        : {};
    recordSlaMetric(
      'uptimeTargetPct',
      parseFiniteNumber(rlSla.uptimeTargetPct ?? redlineRaw.uptimeTargetPct),
      '%',
      '.redline.json',
      `RedLine uptime target ${rlSla.uptimeTargetPct ?? redlineRaw.uptimeTargetPct}%`
    );
    recordSlaMetric(
      'breachNotificationHours',
      parseFiniteNumber(rlSla.breachNotificationHours ?? redlineRaw.breachNotificationHours),
      'hours',
      '.redline.json',
      `RedLine breach notification window ${rlSla.breachNotificationHours ?? redlineRaw.breachNotificationHours}h`
    );
    recordSlaMetric(
      'supportResponseHours',
      parseFiniteNumber(rlSla.supportResponseHours ?? redlineRaw.supportResponseHours),
      'hours',
      '.redline.json',
      `RedLine support response SLA ${rlSla.supportResponseHours ?? redlineRaw.supportResponseHours}h`
    );
    if (Array.isArray(redlineRaw.dataResidency)) {
      addResidency(redlineRaw.dataResidency, '.redline.json');
    } else if (typeof redlineRaw.dataResidency === 'string' && redlineRaw.dataResidency.trim()) {
      addResidency([redlineRaw.dataResidency], '.redline.json');
    }

    if (Array.isArray(redlineRaw.controls)) {
      const filtered = filterControlsByCompartment(redlineRaw.controls, compartment, enclaveId);
      for (const c of filtered) {
        pushControl({
          id: c.id || `RL-CTRL-${controls.length + 1}`,
          domain: c.domain || 'compliance',
          key: c.key || c.id || 'policy-control',
          summary: c.summary || c.description || c.title || '',
          status: c.status || 'verified',
          verified: c.verified !== false,
          certified: false,
          source: '.redline.json',
          compartment,
        });
      }
      for (const c of redlineRaw.controls.filter((x) => typeof x === 'string')) {
        pushControl({
          id: `RL-CTRL-${controls.length + 1}`,
          domain: 'compliance',
          key: 'policy-control',
          summary: c,
          status: 'verified',
          verified: true,
          certified: false,
          source: '.redline.json',
          compartment,
        });
      }
    }
  } else {
    // Always record default INV-DC-10 posture even when .redline.json is absent.
    pushControl({
      id: 'INV-DC-10-LOCK',
      domain: 'compliance',
      key: 'attestation-posture',
      summary: `${HARD_COPY_LOCK_RECOMMENDATION} (default INV-DC-10 Hard Copy Lock; no .redline.json attestation)`,
      status: 'readiness-only',
      verified: true,
      certified: false,
      source: 'default-lock',
      compartment,
    });
  }

  // 7b. InfraSmith (.infrasmith.json)
  const infrasmithRaw = peers.infrasmith || null;
  const infrasmithSummary = {
    present: Boolean(infrasmithRaw),
    regions: [],
    iacTools: [],
    backupPolicy: null,
    observability: [],
    rollbackVerified: null,
  };

  if (infrasmithRaw) {
    const isSla = isPlainObject(infrasmithRaw.slaBounds)
      ? infrasmithRaw.slaBounds
      : isPlainObject(infrasmithRaw.sla)
        ? infrasmithRaw.sla
        : {};
    recordSlaMetric(
      'uptimeTargetPct',
      parseFiniteNumber(isSla.uptimeTargetPct ?? infrasmithRaw.uptimeTargetPct),
      '%',
      '.infrasmith.json',
      `InfraSmith uptime target ${isSla.uptimeTargetPct ?? infrasmithRaw.uptimeTargetPct}%`
    );
    recordSlaMetric(
      'rtoHours',
      parseFiniteNumber(isSla.rtoHours ?? infrasmithRaw.rtoHours),
      'hours',
      '.infrasmith.json',
      `InfraSmith RTO ${isSla.rtoHours ?? infrasmithRaw.rtoHours}h`
    );
    recordSlaMetric(
      'rpoHours',
      parseFiniteNumber(isSla.rpoHours ?? infrasmithRaw.rpoHours),
      'hours',
      '.infrasmith.json',
      `InfraSmith RPO ${isSla.rpoHours ?? infrasmithRaw.rpoHours}h`
    );
    recordSlaMetric(
      'supportResponseHours',
      parseFiniteNumber(isSla.supportResponseHours ?? infrasmithRaw.supportResponseHours),
      'hours',
      '.infrasmith.json',
      `InfraSmith support response ${isSla.supportResponseHours ?? infrasmithRaw.supportResponseHours}h`
    );

    const regions = Array.isArray(infrasmithRaw.regions)
      ? infrasmithRaw.regions
      : Array.isArray(infrasmithRaw.dataResidency)
        ? infrasmithRaw.dataResidency
        : [];
    infrasmithSummary.regions = sanitizeStringList(regions, counter, 16, 64);
    if (infrasmithSummary.regions.length > 0) {
      addResidency(infrasmithSummary.regions, '.infrasmith.json');
      pushControl({
        id: 'IS-RESIDENCY',
        domain: 'infrastructure',
        key: 'data-residency',
        summary: `Deployment regions configured in InfraSmith: ${infrasmithSummary.regions.join(', ')}`,
        status: 'verified',
        verified: true,
        source: '.infrasmith.json',
        compartment,
      });
    }

    const iacRaw = Array.isArray(infrasmithRaw.iacTools)
      ? infrasmithRaw.iacTools
      : Array.isArray(infrasmithRaw.iac)
        ? infrasmithRaw.iac
        : typeof infrasmithRaw.iac === 'string'
          ? [infrasmithRaw.iac]
          : [];
    infrasmithSummary.iacTools = sanitizeStringList(iacRaw, counter, 16, 64);
    if (infrasmithSummary.iacTools.length > 0) {
      pushControl({
        id: 'IS-IAC',
        domain: 'infrastructure',
        key: 'iac-reproducible',
        summary: `Infrastructure managed as reproducible code via ${infrasmithSummary.iacTools.join(', ')}`,
        status: 'verified',
        verified: true,
        source: '.infrasmith.json',
        compartment,
      });
    }

    if (infrasmithRaw.backupPolicy) {
      const bpText =
        typeof infrasmithRaw.backupPolicy === 'string'
          ? infrasmithRaw.backupPolicy
          : isPlainObject(infrasmithRaw.backupPolicy)
            ? Object.entries(infrasmithRaw.backupPolicy)
                .map(([k, v]) => `${k}=${v}`)
                .join(', ')
            : '';
      infrasmithSummary.backupPolicy = sanitizeText(bpText, { counter, maxLength: 200 });
      if (infrasmithSummary.backupPolicy) {
        pushControl({
          id: 'IS-BACKUP',
          domain: 'backup-dr',
          key: 'backup-policy',
          summary: `Backup & DR policy: ${infrasmithSummary.backupPolicy}`,
          status: 'verified',
          verified: true,
          source: '.infrasmith.json',
          compartment,
        });
      }
    }

    const obsRaw = Array.isArray(infrasmithRaw.observability)
      ? infrasmithRaw.observability
      : Array.isArray(infrasmithRaw.monitoring)
        ? infrasmithRaw.monitoring
        : typeof infrasmithRaw.observability === 'string'
          ? [infrasmithRaw.observability]
          : [];
    infrasmithSummary.observability = sanitizeStringList(obsRaw, counter, 16, 96);
    if (infrasmithSummary.observability.length > 0) {
      pushControl({
        id: 'IS-OBS',
        domain: 'logging-monitoring',
        key: 'observability',
        summary: `Observability & telemetry controls: ${infrasmithSummary.observability.join(', ')}`,
        status: 'verified',
        verified: true,
        source: '.infrasmith.json',
        compartment,
      });
    }

    if (isPlainObject(infrasmithRaw.encryption)) {
      const encParts = Object.entries(infrasmithRaw.encryption)
        .filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== '')
        .map(([k, v]) => `${k}: ${v}`);
      if (encParts.length > 0) {
        pushControl({
          id: 'IS-ENC',
          domain: 'encryption',
          key: 'infra-encryption',
          summary: `Infrastructure encryption posture: ${encParts.join('; ')}`,
          status: 'verified',
          verified: true,
          source: '.infrasmith.json',
          compartment,
        });
      }
    }

    if (typeof infrasmithRaw.rollbackVerified === 'boolean') {
      infrasmithSummary.rollbackVerified = infrasmithRaw.rollbackVerified;
      if (infrasmithRaw.rollbackVerified) {
        pushControl({
          id: 'IS-ROLLBACK',
          domain: 'change-management',
          key: 'rollback-verified',
          summary: 'Automated deployment rollback path verified by InfraSmith',
          status: 'verified',
          verified: true,
          source: '.infrasmith.json',
          compartment,
        });
      }
    }

    if (Array.isArray(infrasmithRaw.controls)) {
      const objControls = filterControlsByCompartment(infrasmithRaw.controls, compartment, enclaveId);
      for (const c of objControls) {
        pushControl({
          id: c.id || `IS-CTRL-${controls.length + 1}`,
          domain: c.domain || 'infrastructure',
          key: c.key || c.id || 'infra-control',
          summary: c.summary || c.description || c.title || '',
          status: c.status || 'verified',
          verified: c.verified !== false,
          source: '.infrasmith.json',
          compartment,
        });
      }
      for (const c of infrasmithRaw.controls.filter((x) => typeof x === 'string')) {
        pushControl({
          id: `IS-CTRL-${controls.length + 1}`,
          domain: 'infrastructure',
          key: 'infra-control',
          summary: c,
          status: 'verified',
          verified: true,
          source: '.infrasmith.json',
          compartment,
        });
      }
    }
  }

  // 7c. TinFoil (.tinfoil.json)
  const tinfoilRaw = peers.tinfoil || null;
  const tinfoilSummary = {
    present: Boolean(tinfoilRaw),
    encryption: null,
    accessControl: null,
    secretScanning: null,
    auditLogging: null,
    vulnerabilityPolicy: null,
    dataHandling: null,
  };

  if (tinfoilRaw) {
    const summarizeField = (val) => {
      if (typeof val === 'string') return sanitizeText(val, { counter, maxLength: 240 });
      if (typeof val === 'boolean') return val ? 'enabled' : 'disabled';
      if (Array.isArray(val)) return sanitizeStringList(val, counter, 12, 96).join(', ');
      if (isPlainObject(val)) {
        return sanitizeText(
          Object.entries(val)
            .filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== '')
            .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join('/') : v}`)
            .join('; '),
          { counter, maxLength: 260 }
        );
      }
      return '';
    };

    const tfDomains = [
      ['encryption', 'encryption', 'encryption-controls', 'TF-ENC', 'Encryption controls'],
      ['accessControl', 'access-control', 'identity-access', 'TF-IAM', 'Access control'],
      ['secretScanning', 'secret-management', 'secret-scanning', 'TF-SEC', 'Secret scanning'],
      ['auditLogging', 'logging-monitoring', 'audit-logging', 'TF-LOG', 'Security audit logging'],
      ['vulnerabilityPolicy', 'vulnerability-management', 'vuln-policy', 'TF-VULN', 'Vulnerability management'],
      ['dataHandling', 'privacy', 'data-handling', 'TF-DATA', 'Data handling posture'],
      ['threatModel', 'security-architecture', 'threat-model', 'TF-THREAT', 'Threat model'],
      ['supplyChain', 'supply-chain', 'supply-chain-security', 'TF-SC', 'Supply-chain security'],
      ['zeroTrust', 'network-security', 'zero-trust', 'TF-ZT', 'Zero-trust posture'],
    ];

    for (const [field, domain, key, id, label] of tfDomains) {
      if (tinfoilRaw[field] === undefined || tinfoilRaw[field] === null) continue;
      const text = summarizeField(tinfoilRaw[field]);
      if (!text) continue;
      if (Object.prototype.hasOwnProperty.call(tinfoilSummary, field)) {
        tinfoilSummary[field] = text;
      }
      pushControl({
        id,
        domain,
        key,
        summary: `${label}: ${text}`,
        status: 'verified',
        verified: true,
        source: '.tinfoil.json',
        compartment,
      });
    }

    if (isPlainObject(tinfoilRaw.vulnerabilityPolicy)) {
      recordSlaMetric(
        'breachNotificationHours',
        parseFiniteNumber(tinfoilRaw.vulnerabilityPolicy.breachNotificationHours),
        'hours',
        '.tinfoil.json',
        `TinFoil breach notification window ${tinfoilRaw.vulnerabilityPolicy.breachNotificationHours}h`
      );
    }

    if (Array.isArray(tinfoilRaw.controls)) {
      const objControls = filterControlsByCompartment(tinfoilRaw.controls, compartment, enclaveId);
      for (const c of objControls) {
        pushControl({
          id: c.id || `TF-CTRL-${controls.length + 1}`,
          domain: c.domain || 'security',
          key: c.key || c.id || 'security-control',
          summary: c.summary || c.description || c.title || '',
          status: c.status || 'verified',
          verified: c.verified !== false,
          source: '.tinfoil.json',
          compartment,
        });
      }
      for (const c of tinfoilRaw.controls.filter((x) => typeof x === 'string')) {
        pushControl({
          id: `TF-CTRL-${controls.length + 1}`,
          domain: 'security',
          key: 'security-control',
          summary: c,
          status: 'verified',
          verified: true,
          source: '.tinfoil.json',
          compartment,
        });
      }
    }
  }

  // 7d. StoryTeller (.storyteller.json)
  const storytellerRaw = peers.storyteller || null;
  const storytellerSummary = {
    present: Boolean(storytellerRaw),
    positioning: [],
    proofPoints: [],
    forbiddenClaims: [],
  };

  if (storytellerRaw) {
    const posRaw = Array.isArray(storytellerRaw.positioning)
      ? storytellerRaw.positioning
      : typeof storytellerRaw.positioning === 'string'
        ? [storytellerRaw.positioning]
        : isPlainObject(storytellerRaw.positioning)
          ? Object.values(storytellerRaw.positioning).filter((v) => typeof v === 'string')
          : [];
    storytellerSummary.positioning = sanitizeStringList(posRaw, counter, 24);
    storytellerSummary.proofPoints = sanitizeStringList(storytellerRaw.proofPoints, counter, 32);
    storytellerSummary.forbiddenClaims = sanitizeStringList(
      storytellerRaw.forbiddenClaims,
      counter,
      48
    );
    for (const claim of storytellerSummary.forbiddenClaims) {
      pushForbidden(claim, '.storyteller.json', 'storyteller-forbidden');
    }
  }

  // 7e. MeasureUp (.measureup.json)
  const measureupRaw = peers.measureup || null;
  const marginFloors = {
    verified: Boolean(measureupRaw),
    source: measureupRaw ? '.measureup.json' : 'default-policy',
    compartment,
    maxDiscountPct:
      measureupRaw && parseFiniteNumber(measureupRaw.maxDiscountPct) !== null
        ? parseFiniteNumber(measureupRaw.maxDiscountPct)
        : 20,
    minGrossMarginPct:
      measureupRaw && parseFiniteNumber(measureupRaw.minGrossMarginPct) !== null
        ? parseFiniteNumber(measureupRaw.minGrossMarginPct)
        : 70,
    baseGrossMarginPct:
      measureupRaw && parseFiniteNumber(measureupRaw.baseGrossMarginPct) !== null
        ? parseFiniteNumber(measureupRaw.baseGrossMarginPct)
        : 85,
    minPilotAcvUsd:
      measureupRaw && parseFiniteNumber(measureupRaw.minPilotAcvUsd) !== null
        ? parseFiniteNumber(measureupRaw.minPilotAcvUsd)
        : 0,
  };

  pushFact({
    id: `FACT-${facts.length + 1}`,
    category: 'margin-floor',
    key: 'measureup-floors',
    summary: `Discount ceiling <= ${marginFloors.maxDiscountPct}%, gross margin floor >= ${marginFloors.minGrossMarginPct}% (base ${marginFloors.baseGrossMarginPct}%)${marginFloors.minPilotAcvUsd > 0 ? `, min pilot ACV $${marginFloors.minPilotAcvUsd}` : ''}`,
    value: marginFloors.minGrossMarginPct,
    source: marginFloors.source,
    verified: marginFloors.verified,
    certified: false,
    compartment,
  });

  // 8. Shipped capabilities & roadmapDoNotPromise (provenance-tagged)
  const shippedCapabilities = [];
  const shippedSeen = new Set();
  const pushShipped = (cap, source, verified = true) => {
    const clean = sanitizeText(cap, { counter, maxLength: 240 });
    if (!clean) return;
    const k = clean.toLowerCase();
    if (shippedSeen.has(k)) return;
    shippedSeen.add(k);
    shippedCapabilities.push({ capability: clean, source, verified, compartment });
    pushFact({
      id: `FACT-${facts.length + 1}`,
      category: 'shipped-capability',
      key: `shipped-${shippedCapabilities.length}`,
      summary: clean,
      value: true,
      source,
      verified,
      certified: false,
      compartment,
    });
  };

  for (const cap of ledger.shippedCapabilities) {
    pushShipped(cap, '.dealmaker.json', true);
  }
  if (storytellerRaw && Array.isArray(storytellerRaw.shippedCapabilities)) {
    for (const cap of storytellerRaw.shippedCapabilities) {
      pushShipped(cap, '.storyteller.json', true);
    }
  }

  const roadmapDoNotPromise = [];
  const roadmapSeen = new Set();
  const pushRoadmap = (item, source) => {
    const clean = sanitizeText(item, { counter, maxLength: 240 });
    if (!clean) return;
    const k = clean.toLowerCase();
    if (roadmapSeen.has(k)) return;
    roadmapSeen.add(k);
    roadmapDoNotPromise.push({ item: clean, source, verified: true, compartment });
    pushFact({
      id: `FACT-${facts.length + 1}`,
      category: 'roadmap-do-not-promise',
      key: `roadmap-${roadmapDoNotPromise.length}`,
      summary: clean,
      value: 'do-not-promise',
      source,
      verified: true,
      certified: false,
      compartment,
    });
  };

  for (const item of ledger.roadmapDoNotPromise) {
    pushRoadmap(item, '.dealmaker.json');
  }
  if (peers.rainmaker && Array.isArray(peers.rainmaker.roadmapDoNotPromise)) {
    for (const item of peers.rainmaker.roadmapDoNotPromise) {
      pushRoadmap(item, '.rainmaker.json');
    }
  }

  // 8b. Reconcile contradictory peer evidence (fail-closed: roadmapDoNotPromise & blocked claims win)
  const roadmapItemStrings = roadmapDoNotPromise.map((r) => r.item);
  if (roadmapItemStrings.length > 0 && shippedCapabilities.length > 0) {
    for (let i = shippedCapabilities.length - 1; i >= 0; i -= 1) {
      const cap = shippedCapabilities[i];
      const rmCheck = detectRoadmapOverpromise(cap.capability, {
        roadmapDoNotPromise: roadmapItemStrings,
      });
      const exactMatch = roadmapDoNotPromise.filter(
        (r) => r.item.toLowerCase() === cap.capability.toLowerCase()
      );
      if (exactMatch.length > 0 || rmCheck.matchedRoadmapItems.length > 0) {
        const matchedItems = new Set([
          ...exactMatch.map((r) => r.item),
          ...rmCheck.matchedRoadmapItems,
        ]);
        const roadmapSources = Array.from(
          new Set(
            roadmapDoNotPromise
              .filter((r) => matchedItems.has(r.item))
              .map((r) => r.source)
          )
        );
        shippedCapabilities.splice(i, 1);
        conflicts.push({
          kind: 'shipped-vs-roadmap',
          item: cap.capability,
          sources: Array.from(new Set([cap.source, ...roadmapSources])),
          shippedSource: cap.source,
          roadmapSources,
          resolution: 'roadmap-do-not-promise-wins',
          detail: `Contradictory peer scope: "${cap.capability}" listed as shipped in ${cap.source} but marked roadmapDoNotPromise in ${roadmapSources.join(', ')}; excluded from shippedCapabilities.`,
        });
      }
    }
  }

  // Reconcile StoryTeller proofPoints / RedLine approvedClaims vs RedLine blockedClaims / StoryTeller forbiddenClaims
  if (redlineSummary.blockedClaims.length > 0 && storytellerSummary.proofPoints.length > 0) {
    const blockedLower = redlineSummary.blockedClaims.map((b) => ({ raw: b, lower: b.toLowerCase() }));
    storytellerSummary.proofPoints = storytellerSummary.proofPoints.filter((pp) => {
      const ppLower = pp.toLowerCase();
      const hit = blockedLower.find((b) => ppLower.includes(b.lower) || b.lower.includes(ppLower));
      if (hit) {
        conflicts.push({
          kind: 'approved-vs-blocked-claim',
          claim: pp,
          blockedClaim: hit.raw,
          sources: ['.storyteller.json', '.redline.json'],
          resolution: 'blocked-claim-wins',
          detail: `Contradictory peer claims: StoryTeller proofPoint "${pp}" conflicts with RedLine blockedClaim "${hit.raw}"; RedLine block takes precedence.`,
        });
        return false;
      }
      return true;
    });
  }

  if (storytellerSummary.forbiddenClaims.length > 0 && redlineSummary.approvedClaims.length > 0) {
    const forbiddenLower = storytellerSummary.forbiddenClaims.map((f) => ({ raw: f, lower: f.toLowerCase() }));
    redlineSummary.approvedClaims = redlineSummary.approvedClaims.filter((ac) => {
      const acLower = ac.toLowerCase();
      const hit = forbiddenLower.find((f) => acLower.includes(f.lower) || f.lower.includes(acLower));
      if (hit) {
        conflicts.push({
          kind: 'approved-vs-blocked-claim',
          claim: ac,
          blockedClaim: hit.raw,
          sources: ['.redline.json', '.storyteller.json'],
          resolution: 'blocked-claim-wins',
          detail: `Contradictory peer claims: RedLine approvedClaim "${ac}" conflicts with StoryTeller forbiddenClaim "${hit.raw}"; forbidden claim takes precedence.`,
        });
        return false;
      }
      return true;
    });
  }

  // Detect unverified certification claims asserted by sibling peer stores (.storyteller.json / .tinfoil.json)
  // while .redline.json holds no verified active attestation (INV-DC-10 Hard Copy Lock holds).
  const peerCertScanPools = [
    { source: '.storyteller.json', texts: [...storytellerSummary.proofPoints, ...storytellerSummary.positioning] },
    {
      source: '.tinfoil.json',
      texts: controls.filter((c) => c.source === '.tinfoil.json').map((c) => c.summary),
    },
  ];
  for (const pool of peerCertScanPools) {
    for (const txt of pool.texts) {
      const lockCheck = applyHardCopyLock(txt, attestationStatus);
      if (lockCheck.locked) {
        conflicts.push({
          kind: 'peer-certification-conflict',
          sources: [pool.source, attestationStatus.source],
          resolution: 'inv-dc-10-hard-copy-lock',
          detail: `${pool.source} asserts unverified compliance certification without active .redline.json attestation; INV-DC-10 Hard Copy Lock enforced.`,
        });
      }
    }
  }

  // 9. Read-only .ai-audit/ VIBES provenance via readVibesSummary
  const vibes = readVibesSafe(resolvedRoot, rejectedSources, strictSymlinks);
  if (vibes.present) {
    pushControl({
      id: 'VIBES-AUDIT',
      domain: 'logging-monitoring',
      key: 'vibes-provenance',
      summary: `Read-only local .ai-audit/ VIBES provenance present (${vibes.attestationsCount} attestations, ${vibes.annotationsCount} annotations${vibes.latestPrismRisk != null ? `, latestPrismRisk=${sanitizeText(String(vibes.latestPrismRisk), { counter, maxLength: 32 })}` : ''}); local readiness evidence only, not external certification.`,
      status: 'verified',
      verified: true,
      certified: false,
      source: '.ai-audit/',
      compartment,
    });
  }

  // 10. Inspect vetted single repository evidence files
  for (const spec of VETTED_SINGLE_FILES) {
    let fileRes;
    try {
      fileRes = readSafeWorkspaceFile(resolvedRoot, spec.relPath, {
        maxBytes: maxFileBytes,
        label: spec.relPath,
      });
    } catch (err) {
      const reason = classifyReadError(err);
      rejectedSources.push({ source: spec.relPath, reason });
      if (strictSymlinks && (reason === 'symlink-rejected' || reason === 'boundary-escape')) {
        throw err;
      }
      continue;
    }

    if (!fileRes.exists) continue;
    if (isDeadlineExceeded()) {
      rejectedSources.push({ source: spec.relPath, reason: 'timeout-exceeded' });
      break;
    }
    if (totalBytesScanned + fileRes.bytes > resolvedMaxTotalBytes) {
      rejectedSources.push({ source: spec.relPath, reason: 'total-bytes-exceeded' });
      continue;
    }
    const skipReason = isBinaryOrMinifiedText(fileRes.content, {
      checkMinified: spec.category !== 'package-manifest',
    });
    if (skipReason) {
      rejectedSources.push({ source: spec.relPath, reason: skipReason });
      continue;
    }
    totalBytesScanned += fileRes.bytes;
    repoFiles.push({
      path: fileRes.relPath,
      category: spec.category,
      verified: true,
      bytes: fileRes.bytes,
      sha256: fileRes.sha256,
    });

    const text = fileRes.content;
    if (spec.category === 'security-policy') {
      const ackHours = extractNumericDurationHours(
        text,
        '(?:acknowledg\\w*|respond|response|triage|initial\\s+reply)'
      );
      const breachHours = extractNumericDurationHours(text, '(?:breach|incident)\\s+notif\\w*');
      const hasSupportedVersions = /supported\s+versions/i.test(text);
      const hasDisclosure = /(?:report(?:ing)?\s+a\s+vulnerability|responsible\s+disclosure|coordinated\s+disclosure|security\s+advisori)/i.test(
        text
      );
      pushControl({
        id: 'REPO-SECURITY-MD',
        domain: 'vulnerability-management',
        key: 'vulnerability-disclosure',
        summary: `Security disclosure policy documented in ${fileRes.relPath}${hasDisclosure ? ' (vulnerability reporting process defined)' : ''}${hasSupportedVersions ? ' (supported versions table present)' : ''}${ackHours ? ` (response target ${ackHours}h)` : ''}`,
        status: 'verified',
        verified: true,
        source: fileRes.relPath,
        compartment,
      });
      if (breachHours) {
        recordSlaMetric(
          'breachNotificationHours',
          breachHours,
          'hours',
          fileRes.relPath,
          `Breach notification window ${breachHours}h documented in ${fileRes.relPath}`
        );
      }
    } else if (spec.category === 'privacy-policy') {
      const hasRetention = /retention/i.test(text);
      const hasDsar = /(?:gdpr|ccpa|data\s+subject|deletion\s+request|right\s+to\s+erasure)/i.test(text);
      const hasZeroTelemetry = /(?:zero\s+telemetry|no\s+telemetry|local-first|does\s+not\s+collect|never\s+sell)/i.test(
        text
      );
      pushControl({
        id: 'REPO-PRIVACY-MD',
        domain: 'privacy',
        key: 'privacy-policy',
        summary: `Privacy policy documented in ${fileRes.relPath}${hasZeroTelemetry ? ' (local-first/minimal-collection posture noted)' : ''}${hasRetention ? ' (retention terms documented)' : ''}${hasDsar ? ' (data subject rights documented)' : ''}`,
        status: 'verified',
        verified: true,
        source: fileRes.relPath,
        compartment,
      });
    } else if (spec.category === 'sla-policy') {
      const uptime = extractUptimePct(text);
      const rto = extractNumericDurationHours(text, '(?:rto|recovery\\s+time\\s+objective)');
      const rpo = extractNumericDurationHours(text, '(?:rpo|recovery\\s+point\\s+objective)');
      const resp = extractNumericDurationHours(
        text,
        '(?:response\\s+time|support\\s+response|p1|sev[- ]?1)'
      );
      if (uptime !== null) {
        recordSlaMetric(
          'uptimeTargetPct',
          uptime,
          '%',
          fileRes.relPath,
          `Uptime SLA ${uptime}% documented in ${fileRes.relPath}`
        );
      }
      if (rto !== null) {
        recordSlaMetric('rtoHours', rto, 'hours', fileRes.relPath, `RTO ${rto}h documented in ${fileRes.relPath}`);
      }
      if (rpo !== null) {
        recordSlaMetric('rpoHours', rpo, 'hours', fileRes.relPath, `RPO ${rpo}h documented in ${fileRes.relPath}`);
      }
      if (resp !== null) {
        recordSlaMetric(
          'supportResponseHours',
          resp,
          'hours',
          fileRes.relPath,
          `Support response SLA ${resp}h documented in ${fileRes.relPath}`
        );
      }
      pushControl({
        id: 'REPO-SLA-MD',
        domain: 'availability',
        key: 'sla-document',
        summary: `SLA document present at ${fileRes.relPath}${uptime !== null ? ` (${uptime}% uptime target)` : ''}`,
        status: 'verified',
        verified: true,
        source: fileRes.relPath,
        compartment,
      });
    } else if (spec.category === 'license') {
      const spdx = detectSpdxLicense(text);
      pushControl({
        id: 'REPO-LICENSE',
        domain: 'legal',
        key: 'software-license',
        summary: `Repository license file ${fileRes.relPath}${spdx ? ` (${spdx})` : ' present'}`,
        status: 'verified',
        verified: true,
        source: fileRes.relPath,
        compartment,
      });
    } else if (spec.category === 'package-manifest') {
      try {
        const pkg = JSON.parse(text);
        if (isPlainObject(pkg)) {
          const depCount = isPlainObject(pkg.dependencies) ? Object.keys(pkg.dependencies).length : 0;
          const devDepCount = isPlainObject(pkg.devDependencies)
            ? Object.keys(pkg.devDependencies).length
            : 0;
          const pkgLicense = pkg.license ? sanitizeText(String(pkg.license), { counter, maxLength: 48 }) : null;
          const nodeEngine =
            isPlainObject(pkg.engines) && pkg.engines.node
              ? sanitizeText(String(pkg.engines.node), { counter, maxLength: 48 })
              : null;
          const hasTestScript = Boolean(isPlainObject(pkg.scripts) && pkg.scripts.test);

          pushControl({
            id: 'REPO-PKG-SUPPLY-CHAIN',
            domain: 'supply-chain',
            key: 'runtime-dependencies',
            summary: `package.json declares ${depCount} runtime dependencies (${devDepCount} devDependencies)${nodeEngine ? `, Node ${nodeEngine}` : ''}${pkgLicense ? `, license ${pkgLicense}` : ''}${hasTestScript ? ', automated test script configured' : ''}`,
            status: 'verified',
            verified: true,
            source: fileRes.relPath,
            compartment,
          });
        }
      } catch {
        rejectedSources.push({ source: fileRes.relPath, reason: 'invalid-json' });
      }
    } else if (spec.category === 'container-config') {
      const hasNonRootUser = /^\s*USER\s+(?!root\b|0\b)\S+/im.test(text);
      const hasHealthcheck = /^\s*HEALTHCHECK\s+/im.test(text);
      const hasDigestPin = /^\s*FROM\s+\S+@sha256:[0-9a-f]{16,}/im.test(text);
      const fromCount = (text.match(/^\s*FROM\s+/gim) || []).length;
      const flags = [];
      if (hasNonRootUser) flags.push('non-root USER');
      if (hasDigestPin) flags.push('digest-pinned base image');
      if (fromCount >= 2) flags.push('multi-stage build');
      if (hasHealthcheck) flags.push('HEALTHCHECK');
      pushControl({
        id: 'REPO-DOCKERFILE',
        domain: 'container-security',
        key: 'dockerfile-hardening',
        summary: `Dockerfile inspected${flags.length > 0 ? `: ${flags.join(', ')}` : ' (no explicit non-root USER or digest pin detected)'}`,
        status: hasNonRootUser ? 'verified' : 'partial',
        verified: true,
        source: fileRes.relPath,
        compartment,
      });
    }
  }

  // 11. Inspect .github/workflows/*.yml|*.yaml
  const workflowFiles = isDeadlineExceeded()
    ? []
    : listWorkflowFilesSafe(resolvedRoot, rejectedSources, strictSymlinks);
  for (const wfRel of workflowFiles) {
    if (isDeadlineExceeded()) {
      rejectedSources.push({ source: wfRel, reason: 'timeout-exceeded' });
      break;
    }
    let wfRes;
    try {
      wfRes = readSafeWorkspaceFile(resolvedRoot, wfRel, {
        maxBytes: maxFileBytes,
        label: wfRel,
      });
    } catch (err) {
      const reason = classifyReadError(err);
      rejectedSources.push({ source: wfRel, reason });
      if (strictSymlinks && (reason === 'symlink-rejected' || reason === 'boundary-escape')) {
        throw err;
      }
      continue;
    }
    if (!wfRes.exists) continue;
    if (totalBytesScanned + wfRes.bytes > resolvedMaxTotalBytes) {
      rejectedSources.push({ source: wfRel, reason: 'total-bytes-exceeded' });
      continue;
    }
    const wfSkip = isBinaryOrMinifiedText(wfRes.content);
    if (wfSkip) {
      rejectedSources.push({ source: wfRel, reason: wfSkip });
      continue;
    }
    totalBytesScanned += wfRes.bytes;
    repoFiles.push({
      path: wfRes.relPath,
      category: 'ci-workflow',
      verified: true,
      bytes: wfRes.bytes,
      sha256: wfRes.sha256,
    });

    const wfText = wfRes.content;
    const signals = [];
    if (/^\s*permissions\s*:\s*(?:read-all|\n\s+contents\s*:\s*read)/im.test(wfText) || /^\s*contents\s*:\s*read\b/im.test(wfText)) {
      signals.push('least-privilege read-only permissions');
    }
    if (/\b(?:npm\s+test|node\s+--test|pytest|cargo\s+test|go\s+test)\b/i.test(wfText)) {
      signals.push('automated test suite');
    }
    if (/\b(?:codeql|trivy|semgrep|snyk|gitleaks|npm\s+audit|sarif|sbom|attest-build-provenance)\b/i.test(wfText)) {
      signals.push('security/supply-chain scanning');
    }
    if (/@[0-9a-f]{40}\b/i.test(wfText)) {
      signals.push('SHA-pinned actions');
    }

    pushControl({
      id: `REPO-CI-${path.basename(wfRel, path.extname(wfRel)).toUpperCase()}`,
      domain: 'ci-cd',
      key: 'ci-workflow',
      summary: `CI workflow ${wfRes.relPath}${signals.length > 0 ? `: ${signals.join(', ')}` : ' configured'}`,
      status: 'verified',
      verified: true,
      source: wfRes.relPath,
      compartment,
    });
  }

  // 12. Inspect vetted IaC manifests (bounded & shallow)
  const iacFiles = isDeadlineExceeded()
    ? []
    : listVettedIacFilesSafe(resolvedRoot, rejectedSources, strictSymlinks, { deadlineMs });
  for (const iacRel of iacFiles) {
    if (isDeadlineExceeded()) {
      rejectedSources.push({ source: iacRel, reason: 'timeout-exceeded' });
      break;
    }
    let iacRes;
    try {
      iacRes = readSafeWorkspaceFile(resolvedRoot, iacRel, {
        maxBytes: maxFileBytes,
        label: iacRel,
      });
    } catch (err) {
      const reason = classifyReadError(err);
      rejectedSources.push({ source: iacRel, reason });
      if (strictSymlinks && (reason === 'symlink-rejected' || reason === 'boundary-escape')) {
        throw err;
      }
      continue;
    }
    if (!iacRes.exists) continue;
    if (totalBytesScanned + iacRes.bytes > resolvedMaxTotalBytes) {
      rejectedSources.push({ source: iacRel, reason: 'total-bytes-exceeded' });
      continue;
    }
    const iacSkip = isBinaryOrMinifiedText(iacRes.content);
    if (iacSkip) {
      rejectedSources.push({ source: iacRel, reason: iacSkip });
      continue;
    }
    totalBytesScanned += iacRes.bytes;
    repoFiles.push({
      path: iacRes.relPath,
      category: 'iac-manifest',
      verified: true,
      bytes: iacRes.bytes,
      sha256: iacRes.sha256,
    });

    const iacText = iacRes.content;
    const signals = [];
    if (/(?:encrypted\s*[:=]\s*true|server_side_encryption|kms_key|sse_algorithm|aes256)/i.test(iacText)) {
      signals.push('encryption-at-rest');
    }
    if (/(?:tls_?1_[23]|min_tls|https_only|ssl_policy|enforce_https)/i.test(iacText)) {
      signals.push('TLS/encryption-in-transit');
    }
    if (/(?:backup_retention|point_in_time_recovery|versioning\s*\{[^}{]{0,256}enabled\s*=\s*true)/i.test(iacText)) {
      signals.push('backup/versioning');
    }
    if (/(?:audit_log|cloudtrail|logging\s*\{|log_retention)/i.test(iacText)) {
      signals.push('audit-logging');
    }
    if (/(?:readOnlyRootFilesystem\s*:\s*true|runAsNonRoot\s*:\s*true|allowPrivilegeEscalation\s*:\s*false)/i.test(iacText)) {
      signals.push('hardened pod security context');
    }

    pushControl({
      id: `REPO-IAC-${controls.length + 1}`,
      domain: 'infrastructure',
      key: 'iac-manifest',
      summary: `IaC manifest ${iacRes.relPath}${signals.length > 0 ? `: ${signals.join(', ')}` : ' present'}`,
      status: 'verified',
      verified: true,
      source: iacRes.relPath,
      compartment,
    });
  }

  const peerSummaries = {
    redline: redlineSummary,
    infrasmith: infrasmithSummary,
    tinfoil: tinfoilSummary,
    storyteller: storytellerSummary,
    measureup: {
      present: Boolean(measureupRaw),
      maxDiscountPct: marginFloors.maxDiscountPct,
      minGrossMarginPct: marginFloors.minGrossMarginPct,
      baseGrossMarginPct: marginFloors.baseGrossMarginPct,
      minPilotAcvUsd: marginFloors.minPilotAcvUsd,
    },
  };

  for (const slaConflict of slaBounds.conflicts) {
    conflicts.push(slaConflict);
  }

  const sourcesLoaded =
    (ledgerPresent ? 1 : 0) + detectedPeers.length + (vibes.present ? 1 : 0) + repoFiles.length;

  return {
    schemaVersion: 1,
    readOnly: true,
    source: 'workspace-evidence',
    verified: sourcesLoaded > 0,
    compartment,
    enclaveId,
    isRegulated,
    compartmentIsolation: {
      compartment,
      enclaveId,
      isRegulated,
      crossCustomerCommercialAnecdotesAllowed: !isRegulated,
    },
    attestationStatus,
    controls,
    slaBounds,
    shippedCapabilities,
    roadmapDoNotPromise,
    marginFloors,
    forbiddenClaims,
    conflicts,
    facts,
    ledger,
    ledgerPresent,
    peers: peerSummaries,
    detectedPeers,
    vibes,
    repoFiles,
    rejectedSources,
    sanitization: {
      redactions: counter.count,
      secretsStripped: counter.count > 0,
      clean: true,
    },
    summary: {
      sourcesLoaded,
      peerStoresLoaded: detectedPeers.length,
      repoFilesLoaded: repoFiles.length,
      controlsCount: controls.length,
      factsCount: facts.length,
      conflictsCount: conflicts.length,
      rejectedCount: rejectedSources.length,
      vibesPresent: vibes.present,
      certified: attestationStatus.certified,
      compliancePosture: attestationStatus.compliancePosture,
      totalBytesScanned,
      timedOut,
    },
  };
}

function parseCliArgs(argv) {
  const args = Array.isArray(argv) ? argv : [];
  const opts = {
    command: 'collect',
    json: false,
    toon: false,
    format: undefined,
    cwd: process.cwd(),
    enclave: false,
    compartment: undefined,
    enclaveId: undefined,
    strictSymlinks: false,
    timeoutMs: undefined,
    help: false,
  };
  const valueFlags = new Set(['--cwd', '--format', '--compartment', '--enclave-id', '--timeout-ms']);

  const assign = (flag, val) => {
    if (flag === '--cwd') opts.cwd = val;
    else if (flag === '--format') opts.format = val;
    else if (flag === '--compartment') opts.compartment = val;
    else if (flag === '--enclave-id') opts.enclaveId = val;
    else if (flag === '--timeout-ms') {
      const n = Number(val);
      if (!Number.isFinite(n) || n < 0) throw new Error(`Invalid --timeout-ms value: ${val}`);
      opts.timeoutMs = Math.floor(n);
    }
  };

  let seenCommand = false;
  for (let i = 0; i < args.length; i += 1) {
    const token = String(args[i]);
    if (token === '--help' || token === '-h') { opts.help = true; continue; }
    if (token === '--json') { opts.json = true; continue; }
    if (token === '--toon') { opts.toon = true; continue; }
    if (token === '--strict-symlinks') { opts.strictSymlinks = true; continue; }
    if (token === '--enclave') { opts.enclave = true; continue; }
    if (token.startsWith('--enclave=')) {
      const val = token.slice('--enclave='.length).trim();
      opts.enclave = val || true;
      continue;
    }
    const eqIdx = token.indexOf('=');
    if (token.startsWith('--') && eqIdx > 2) {
      const flag = token.slice(0, eqIdx);
      if (!valueFlags.has(flag)) throw new Error(`Unknown CLI flag: ${flag}`);
      assign(flag, token.slice(eqIdx + 1));
      continue;
    }
    if (valueFlags.has(token)) {
      if (i + 1 >= args.length) throw new Error(`Missing value for CLI flag: ${token}`);
      assign(token, String(args[i + 1]));
      i += 1;
      continue;
    }
    if (token.startsWith('-')) throw new Error(`Unknown CLI flag: ${token}`);
    const cmd = token.trim().toLowerCase();
    if (!seenCommand && (cmd === 'collect' || cmd === 'evidence')) {
      opts.command = cmd;
      seenCommand = true;
    } else {
      throw new Error(`Unknown command or argument: ${token}`);
    }
  }
  return opts;
}

function formatEvidenceHelpText() {
  return [
    'DealMaker Read-Only Evidence Loader (engine/evidence-loader.js)',
    '',
    'Usage:',
    '  node engine/evidence-loader.js [collect] [options]',
    '',
    'Options:',
    '  --json                 Emit compact JSON to stdout (default, <= 8192 bytes)',
    '  --format <json|toon>   Stdout format: json or toon (encode-only tabular TOON, <= 8192 bytes)',
    '  --toon                 Shorthand for --format toon',
    '  --cwd <dir>            Workspace root directory (default: process.cwd())',
    '  --enclave              Enable regulated enclave posture',
    '  --compartment <name>   Compartment: commercial | cmmc | finsec | hipaa',
    '  --enclave-id <slug>    Regulated enclave identifier slug',
    '  --strict-symlinks      Fail closed on any symlink encountered during scan',
    '  --timeout-ms <ms>      Wall-clock scan deadline in milliseconds (default: 15000)',
    '  --help, -h             Show this help text',
  ].join('\n');
}

function main(argv = process.argv.slice(2)) {
  const cliMaxBytes = MAX_TOON_OUTPUT_BYTES - 1;
  let parsed;
  let outputFormat;
  try {
    parsed = parseCliArgs(argv);
    outputFormat = resolveCliOutputFormat({
      format: parsed.format,
      toon: parsed.toon,
      json: parsed.json,
    });
  } catch (err) {
    const safeMsg = sanitizeText((err && err.message) || 'Invalid CLI arguments', { maxLength: 320 });
    process.stderr.write(`${capJsonPayload({ ok: false, command: 'collect', error: safeMsg }, cliMaxBytes)}\n`);
    return 2;
  }

  if (parsed.help) {
    const helpPayload = {
      ok: true,
      command: 'help',
      capabilities: ['collect'],
      maxOutputBytes: MAX_TOON_OUTPUT_BYTES,
    };
    if (outputFormat === 'toon') {
      process.stdout.write(`${capToonPayload(helpPayload, cliMaxBytes)}\n`);
    } else if (parsed.json || (parsed.format && String(parsed.format).trim().toLowerCase() === 'json')) {
      process.stdout.write(`${capJsonPayload(helpPayload, cliMaxBytes)}\n`);
    } else {
      process.stdout.write(`${formatEvidenceHelpText()}\n`);
    }
    return 0;
  }

  try {
    let compartment = parsed.compartment;
    if (
      compartment === undefined &&
      typeof parsed.enclave === 'string' &&
      ALLOWED_COMPARTMENTS.includes(parsed.enclave.toLowerCase())
    ) {
      compartment = parsed.enclave.toLowerCase();
    }
    const evidence = collectEvidence({
      cwd: parsed.cwd,
      env: process.env,
      compartment,
      enclaveId: parsed.enclaveId,
      strictSymlinks: parsed.strictSymlinks,
      timeoutMs: parsed.timeoutMs,
    });
    const rendered = outputFormat === 'toon'
      ? capToonPayload(evidence, cliMaxBytes)
      : capJsonPayload(evidence, cliMaxBytes);
    process.stdout.write(`${rendered}\n`);
    return 0;
  } catch (err) {
    const exitCode = err instanceof ToonFormatError ? 2 : 1;
    const safeMsg = sanitizeText((err && err.message) || 'Evidence collection failed', { maxLength: 320 });
    process.stderr.write(`${capJsonPayload({ ok: false, command: 'collect', error: safeMsg }, cliMaxBytes)}\n`);
    return exitCode;
  }
}

if (require.main === module) {
  process.exit(main(process.argv.slice(2)));
}

module.exports = {
  MAX_EVIDENCE_FILE_BYTES,
  MAX_TOTAL_EVIDENCE_BYTES,
  DEFAULT_TIMEOUT_MS,
  MAX_WORKFLOW_FILES,
  MAX_IAC_FILES,
  MAX_IAC_DEPTH,
  MAX_FACTS,
  MAX_EVIDENCE_LINE_LENGTH,
  SKIP_EVIDENCE_FILENAMES,
  isBinaryOrMinifiedText,
  HARD_COPY_LOCK_RECOMMENDATION,
  CERTIFICATION_CLAIM_RE,
  PEER_STORE_SPECS,
  OPTIONAL_PEER_STORES,
  VETTED_SINGLE_FILES,
  VETTED_IAC_DIRS,
  normalizeCompartmentValue,
  normalizeFrameworkName,
  sanitizeText,
  sanitizeStringList,
  readSafeWorkspaceFile,
  readSafeWorkspaceJson,
  evaluateAuditorAttestations,
  isFrameworkCertified,
  applyHardCopyLock,
  collectEvidence,
  loadWorkspaceEvidence: collectEvidence,
  parseCliArgs,
  main,
};
