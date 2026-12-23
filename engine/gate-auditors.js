'use strict';

// DealMaker Deterministic Gate Auditors (engine/gate-auditors.js).
// Zero external dependencies (Node.js >= 18). Provides 3 deterministic auditors
// grounded in DealMaker's 3 Gates (ICP-Qualified, Value-Not-Spam, Pipeline-Truth):
//   1. lint-outreach      — Value-Not-Spam + Shipped-Truth + INV-DC-10 pre-flight linter
//   2. audit-pipeline     — Pipeline-Truth forecast hygiene & UserChamp closed_won handoff verifier
//   3. verify-objections  — Objection Playbook shipped-artifact & proof-source verifier
//
// Security & truth invariants:
// - Strictly read-only (zero writes, never mutates .dealmaker.json, sibling Crew stores, or .ai-audit/)
// - Fail-closed symlink & path traversal rejection (lib/fs-safe.js: assertNoSymlinksUnderRoot + O_NOFOLLOW)
// - INV-DC-10 Hard Copy Lock ("Control Readiness & Pre-Assessment Evidence")
// - ExternalMessage lock: every outreach lint & pipeline audit preserves "draft-only" ("confirm-always")
// - Hard Compliance Compartment Wall (commercial vs cmmc/finsec/hipaa)
// - Zero raw secrets, PII, or local absolute user paths echoed into findings or stdout

const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {
  isPlainObject,
  assertNotSymlinkIfExists,
  assertNoSymlinksUnderRoot,
} = require('../lib/fs-safe');
const ledgerMod = require('../hooks/ledger');
const memoryMod = require('../hooks/memory');
const evidenceMod = require('./evidence-loader');
const {
  MAX_TOON_OUTPUT_BYTES,
  capToonPayload,
  capJsonPayload,
  resolveCliOutputFormat,
  ToonFormatError,
} = require('./toon-format');

const {
  DEAL_STAGES,
  GATED_STAGES,
  HARD_COPY_LOCK_RECOMMENDATION,
  SENSITIVE_PATTERNS,
  findSensitiveViolation,
  detectSpamPatterns,
  detectRoadmapOverpromise,
  validateStageTransition,
  validateStorytellerAlignment,
  validateRedlinePreflight,
  validateMeasureUpMarginFloor,
  buildUserChampHandoff,
  formatPushbackEnvelope,
} = ledgerMod;

const {
  ALLOWED_COMPARTMENTS,
  UNTRUSTED_PAYLOAD_RE,
  assertCompartmentCompatible,
} = memoryMod;

const {
  normalizeCompartmentValue,
  normalizeFrameworkName,
  sanitizeText,
  sanitizeStringList,
  readSafeWorkspaceFile,
  readSafeWorkspaceJson,
  isFrameworkCertified,
  applyHardCopyLock,
  collectEvidence,
} = evidenceMod;

const EXTERNAL_MESSAGE_LOCK = 'draft-only';
const EXTERNAL_SEND_POLICY = 'confirm-always';
const OUTREACH_TARGET_WORDS = 110;
const OUTREACH_HARD_MAX_WORDS = 250;
const DISCOVERY_MAX_UNCONFIRMED_PROB = 40;
const LATE_STAGE_MAX_PENDING_PROB = 60;
const EARLY_STAGE_MAX_UNVERIFIED_PROB = 25;

const SECRET_RULE_NAMES = new Set([
  'private-key',
  'aws-key',
  'github-token',
  'slack-token',
  'stripe-key',
  'anthropic-key',
  'openai-key',
  'npm-token',
  'google-api-key',
  'hubspot-token',
  'salesforce-token',
  'sendgrid-key',
]);

const PII_AND_INTERNAL_RULE_NAMES = new Set([
  'email',
  'phone',
  'ipv4',
  'internal-hostname',
  'local-path',
]);

const EDITORIAL_SLOP_PATTERNS = Object.freeze([
  { code: 'slop-circling-back', label: 'circling back', re: /\bcircl(?:ing|e)\s+back\b/i },
  {
    code: 'slop-quick-chat',
    label: 'quick N-minute chat',
    re: /\bquick\s+\d+(?:[\s-]+min(?:ute)?s?)\s+(?:chat|call|sync|zoom|coffee)\b/i,
  },
  { code: 'slop-revolutionize', label: 'revolutionize', re: /\brevolutioniz(?:e|es|ing|ed)\b/i },
  {
    code: 'slop-game-changing',
    label: 'game-changing',
    re: /\bgame[\s-]+chang(?:ing|er)\b/i,
  },
  { code: 'slop-synergy', label: 'synergy', re: /\bsynerg(?:y|ies|istic)\b/i },
  { code: 'slop-last-chance', label: 'last chance', re: /\blast\s+chance\b/i },
  { code: 'slop-final-notice', label: 'final notice', re: /\bfinal\s+notice\b/i },
  {
    code: 'slop-closing-slots',
    label: 'closing beta slots urgency',
    re: /\bclosing\s+(?:our|the)\s+(?:beta\s+)?slots?\b/i,
  },
  {
    code: 'slop-just-checking-in',
    label: 'just checking in',
    re: /\bjust\s+(?:checking\s+in|wanted\s+to\s+(?:check\s+in|reach\s+out|follow\s+up))\b/i,
  },
  { code: 'slop-delve-into', label: 'delve into', re: /\bdelve\s+into\b/i },
  {
    code: 'slop-unlock-seamless',
    label: 'unlock seamless',
    re: /\b(?:unlock\s+seamless|seamlessly\s+unlock|seamless\s+synergy)\b/i,
  },
  {
    code: 'slop-transformative',
    label: 'transformative solution',
    re: /\btransformative\s+(?:solution|platform|ai)\b/i,
  },
  { code: 'slop-cutting-edge', label: 'cutting-edge', re: /\bcutting[\s-]+edge\b/i },
  { code: 'slop-next-level', label: 'next-level', re: /\bnext[\s-]+level\b/i },
  { code: 'slop-supercharge', label: 'supercharge', re: /\bsupercharg(?:e|es|ing|ed)\b/i },
  {
    code: 'slop-world-class',
    label: 'world-class / best-in-class',
    re: /\b(?:world[\s-]+class|best[\s-]+in[\s-]+class)\b/i,
  },
  { code: 'slop-move-the-needle', label: 'move the needle', re: /\bmove\s+the\s+needle\b/i },
  { code: 'slop-low-hanging-fruit', label: 'low-hanging fruit', re: /\blow[\s-]+hanging\s+fruit\b/i },
  { code: 'slop-thought-leadership', label: 'thought leadership', re: /\bthought\s+leadership\b/i },
  { code: 'slop-touch-base', label: 'touch base', re: /\btouch(?:ing)?\s+base\b/i },
  {
    code: 'slop-spray-and-pray',
    label: 'mass blast / spray-and-pray',
    re: /\b(?:spray[\s-]+and[\s-]+pray|mass\s+blast|scraped\s+list)\b/i,
  },
]);

const EXTRA_MERGE_TOKEN_RE =
  /\{\{\s*[a-z0-9_.-]+\s*\}\}|\[(?:FIRST[_\s-]?NAME|LAST[_\s-]?NAME|FULL[_\s-]?NAME|COMPANY|COMPANY[_\s-]?NAME|PROSPECT[_\s-]?NAME|YOUR[_\s-]?NAME|TITLE|ROLE)\]|<(?:FIRST[_\s-]?NAME|COMPANY|COMPANY[_\s-]?NAME|PROSPECT[_\s-]?NAME)>/i;

const APPROVED_REDLINE_STATUSES = new Set(['verified', 'approved', 'passed', 'clear']);
const PENDING_REDLINE_STATUSES = new Set(['', 'pending', 'pending-review', 'unverified', 'in-review']);

const SEVERITY_RANK = Object.freeze({
  strategic: 1,
  critical: 2,
  'hard-block': 3,
});

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function toPosixRel(relPath) {
  return String(relPath || '').split(path.sep).join('/');
}

function maxSeverity(severities) {
  let best = null;
  let bestRank = 0;
  for (const sev of severities) {
    const rank = SEVERITY_RANK[sev] || 0;
    if (rank > bestRank) {
      bestRank = rank;
      best = sev;
    }
  }
  return best;
}

function countWords(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).filter(Boolean).length;
}

function resolveCompartmentContext(options = {}, input = {}) {
  const enclaveFlag = Boolean(options.enclave || (input && input.enclave));
  let requestedCompartment = options.compartment || (input && input.compartment) || undefined;
  if (
    typeof options.enclave === 'string' &&
    ALLOWED_COMPARTMENTS.includes(options.enclave.toLowerCase())
  ) {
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

function loadEvidenceForAudit(options = {}, input = {}) {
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
  });
}

function readRawWorkspaceStoreIfCompatible(root, relPath, compartment, enclaveId) {
  try {
    const res = readSafeWorkspaceJson(root, relPath, { label: relPath });
    if (!res.exists || !isPlainObject(res.data)) {
      return { exists: false, data: null, error: null };
    }
    const rawClass = res.data.compartment || res.data.classification || null;
    const rawEnc = res.data.enclaveId || null;
    if (rawClass || rawEnc) {
      const normClass = rawClass ? normalizeCompartmentValue(rawClass) : 'commercial';
      assertCompartmentCompatible(normClass, compartment, rawEnc, enclaveId);
    }
    return { exists: true, data: res.data, error: null };
  } catch (err) {
    return { exists: false, data: null, error: sanitizeText(err.message, { maxLength: 180 }) };
  }
}

function findBinaryOnPath(binName, env = process.env) {
  const pathVal = String((env && env.PATH) || '');
  if (!pathVal) return null;
  const dirs = pathVal.split(path.delimiter).filter(Boolean);
  const candidates =
    process.platform === 'win32'
      ? [`${binName}.exe`, `${binName}.cmd`, `${binName}.bat`]
      : [binName];
  for (const dir of dirs) {
    for (const name of candidates) {
      const candidate = path.join(dir, name);
      try {
        const st = fs.statSync(candidate);
        if (st.isFile()) {
          if (process.platform === 'win32') return candidate;
          fs.accessSync(candidate, fs.constants.X_OK);
          return candidate;
        }
      } catch {
        // Not present or not executable
      }
    }
  }
  return null;
}

/**
 * Pure Node.js editorial AI-slop & readability linter with optional Crew Foundry
 * `copy_readability_slop_lint` bridge (falls back cleanly when Crew CLI is unavailable).
 */
function runSlopLint(text, options = {}) {
  const raw = String(text == null ? '' : text);
  const matchedPhrases = [];
  const flags = [];

  for (const rule of EDITORIAL_SLOP_PATTERNS) {
    if (rule.re.test(raw)) {
      matchedPhrases.push(rule.label);
      flags.push(rule.code);
    }
  }

  // Basic readability check: detect dense wall-of-text single sentences (> 45 words)
  const sentences = raw
    .split(/[.!?]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const maxSentenceWords = sentences.reduce((max, s) => Math.max(max, countWords(s)), 0);
  const readabilityWarnings = [];
  if (maxSentenceWords > 45) {
    readabilityWarnings.push(`Long sentence (${maxSentenceWords} words); keep B2B copy scannable.`);
  }

  let engine = 'node-fallback';
  let foundryUsed = false;
  let foundryFlags = [];

  // Optional bridge 1: programmatic callback injection (for tests or MCP host bridge)
  const bridgeFn =
    typeof options.foundrySlopLint === 'function'
      ? options.foundrySlopLint
      : typeof options.copyReadabilitySlopLint === 'function'
        ? options.copyReadabilitySlopLint
        : null;

  if (bridgeFn) {
    try {
      const bridgeRes = bridgeFn(raw);
      if (isPlainObject(bridgeRes)) {
        foundryUsed = true;
        engine = 'crew-foundry+node';
        const extra = Array.isArray(bridgeRes.flags)
          ? bridgeRes.flags
          : Array.isArray(bridgeRes.findings)
            ? bridgeRes.findings.map((f) => (typeof f === 'string' ? f : (f && (f.code || f.label || f.message)) || ''))
            : [];
        foundryFlags = sanitizeStringList(extra, null, 24, 96);
        for (const f of foundryFlags) {
          if (!flags.includes(f)) flags.push(f);
        }
      }
    } catch {
      // Fall back cleanly to pure Node.js result
    }
  } else if (options.useFoundry !== false) {
    const env = options.env || process.env;
    const explicitEnable =
      options.useFoundry === true || String(env.DEALMAKER_FOUNDRY_SLOP_LINT || '') === '1';
    const crewBin = explicitEnable || options.probeFoundry === true ? findBinaryOnPath('crew', env) : null;
    if (crewBin) {
      try {
        const stdout = execFileSync(
          crewBin,
          ['foundry', 'run', 'copy_readability_slop_lint', '--json'],
          {
            input: JSON.stringify({ text: raw }),
            timeout: 2500,
            encoding: 'utf8',
            stdio: ['pipe', 'pipe', 'pipe'],
          }
        );
        const parsed = JSON.parse(String(stdout || '').trim());
        if (isPlainObject(parsed)) {
          foundryUsed = true;
          engine = 'crew-foundry+node';
          const extra = Array.isArray(parsed.flags)
            ? parsed.flags
            : Array.isArray(parsed.findings)
              ? parsed.findings.map((f) => (typeof f === 'string' ? f : (f && (f.code || f.label)) || ''))
              : [];
          foundryFlags = sanitizeStringList(extra, null, 24, 96);
          for (const f of foundryFlags) {
            if (!flags.includes(f)) flags.push(f);
          }
        }
      } catch {
        // Pure Node.js fallback on any Foundry unavailability or timeout
      }
    }
  }

  return {
    engine,
    foundryUsed,
    hasSlop: flags.length > 0,
    flags,
    matchedPhrases,
    foundryFlags,
    maxSentenceWords,
    readabilityWarnings,
  };
}

/**
 * Enumerates sensitive-data rule violations without echoing raw secret/PII values.
 */
function inspectSensitiveHygiene(text) {
  const raw = String(text == null ? '' : text);
  const ruleHits = new Set();
  const multiViewViolation = findSensitiveViolation(raw);

  for (const rule of SENSITIVE_PATTERNS) {
    if (rule.re.test(raw)) {
      ruleHits.add(rule.name);
    }
  }

  let obfuscatedViolation = null;
  if (multiViewViolation && /\[(?:normalized|json_unescaped|url_decoded|base64_decoded)\]/.test(multiViewViolation)) {
    obfuscatedViolation = multiViewViolation;
  } else if (multiViewViolation) {
    const baseName = multiViewViolation.split(' ')[0];
    ruleHits.add(baseName);
  }

  const secretRules = [];
  const piiInternalRules = [];
  let hasUrl = false;

  for (const name of ruleHits) {
    if (SECRET_RULE_NAMES.has(name)) {
      secretRules.push(name);
    } else if (PII_AND_INTERNAL_RULE_NAMES.has(name)) {
      piiInternalRules.push(name);
    } else if (name === 'url') {
      hasUrl = true;
    }
  }

  const hasUntrustedWrapper = UNTRUSTED_PAYLOAD_RE.test(raw);

  return {
    clean:
      secretRules.length === 0 &&
      piiInternalRules.length === 0 &&
      !obfuscatedViolation &&
      !hasUntrustedWrapper,
    secretRules,
    piiInternalRules,
    hasUrl,
    obfuscatedViolation,
    hasUntrustedWrapper,
    multiViewViolation,
  };
}

// ---------------------------------------------------------------------------
// 1. lint-outreach (Value-Not-Spam + Shipped-Truth + INV-DC-10 Pre-Flight Linter)
// ---------------------------------------------------------------------------

function lintOutreach(input = {}, options = {}) {
  const data = isPlainObject(input) ? input : {};
  const cwd = options.cwd || process.cwd();
  const evidence = loadEvidenceForAudit(options, data);
  const enclaveMode = Boolean(options.enclave || data.enclave || evidence.isRegulated);

  const channel = sanitizeText(data.channel || 'cold-email', { maxLength: 32 }).toLowerCase() || 'cold-email';
  const accountSlug = sanitizeText(data.accountSlug || data.slug || 'acct-unspecified', { maxLength: 64 }) || 'acct-unspecified';
  const dealId = data.dealId ? sanitizeText(data.dealId, { maxLength: 48 }) : null;
  const targetWords =
    Number(data.maxTargetWords) > 0 ? Math.floor(Number(data.maxTargetWords)) : OUTREACH_TARGET_WORDS;
  const hardMaxWords =
    Number(data.maxHardWords) > 0 ? Math.floor(Number(data.maxHardWords)) : OUTREACH_HARD_MAX_WORDS;

  let rawBody = '';
  if (typeof data.draft === 'string') rawBody = data.draft;
  else if (typeof data.text === 'string') rawBody = data.text;
  else if (typeof data.body === 'string') rawBody = data.body;
  else if (typeof data.message === 'string') rawBody = data.message;
  else if (typeof data.draftFile === 'string' && data.draftFile.trim()) {
    const fileRes = readSafeWorkspaceFile(cwd, data.draftFile.trim(), { label: 'outreach draftFile' });
    if (!fileRes.exists) {
      throw new Error(`Outreach draft file not found: ${toPosixRel(data.draftFile.trim())}`);
    }
    rawBody = fileRes.content;
  }

  const rawSubject = typeof data.subject === 'string' ? data.subject : '';
  const combinedRaw = [rawSubject, rawBody].filter((s) => String(s || '').trim()).join('\n');

  const findings = [];
  const warnings = [];

  const addFinding = ({ code, gate, severity, message }) => {
    findings.push({
      code,
      gate,
      level: 'fail',
      severity,
      message: sanitizeText(message, { maxLength: 260 }),
    });
  };

  const addWarning = ({ code, gate, message }) => {
    warnings.push({
      code,
      gate,
      level: 'warn',
      message: sanitizeText(message, { maxLength: 240 }),
    });
  };

  // 1a. Empty draft check
  const bodyWords = countWords(rawBody);
  const totalWords = countWords(combinedRaw);
  const wordCount = bodyWords > 0 ? bodyWords : totalWords;

  if (wordCount === 0) {
    addFinding({
      code: 'empty-draft',
      gate: 'Value-Not-Spam',
      severity: 'critical',
      message: 'Outbound draft is empty; provide draft/text/body to lint.',
    });
  }

  // 1b. Word-count brevity check (<= 110 target, > 250 hard-fail)
  let wordCountStatus = 'target-met';
  if (wordCount > hardMaxWords) {
    wordCountStatus = 'hard-fail';
    addFinding({
      code: 'excessive-word-count',
      gate: 'Value-Not-Spam',
      severity: 'critical',
      message: `Draft is ${wordCount} words, exceeding the ${hardMaxWords}-word hard-fail limit (target <= ${targetWords} words).`,
    });
  } else if (wordCount > targetWords) {
    wordCountStatus = 'over-target';
    addWarning({
      code: 'brevity-target-exceeded',
      gate: 'Value-Not-Spam',
      message: `Draft is ${wordCount} words; DealMaker target is <= ${targetWords} words for concise high-signal B2B outreach.`,
    });
  }

  // 1c. Programmatic spam patterns (hooks/ledger.js) + unresolved merge tokens
  const spamScan = detectSpamPatterns(combinedRaw, {
    maxColdWords: hardMaxWords,
    isColdFirstTouch: true,
  });
  let mergeTokenFlagged = false;
  for (const flag of spamScan.flags) {
    if (flag.startsWith('excessive-cold-length:')) continue; // Already recorded under excessive-word-count
    if (flag.includes('merge-token')) mergeTokenFlagged = true;
    addFinding({
      code: `spam-${flag}`,
      gate: 'Value-Not-Spam',
      severity: 'critical',
      message: `Value-Not-Spam scanner flagged "${flag}" in outbound draft.`,
    });
  }
  if (!mergeTokenFlagged && EXTRA_MERGE_TOKEN_RE.test(combinedRaw)) {
    addFinding({
      code: 'unresolved-merge-token',
      gate: 'Value-Not-Spam',
      severity: 'critical',
      message: 'Unresolved template merge placeholder detected; personalize with verified account context.',
    });
  }

  // 1d. Editorial AI-slop phrases (+ optional Crew Foundry copy_readability_slop_lint bridge)
  const slopScan = runSlopLint(combinedRaw, options);
  if (slopScan.hasSlop) {
    const labelList =
      slopScan.matchedPhrases.length > 0
        ? slopScan.matchedPhrases.slice(0, 6).join(', ')
        : slopScan.flags.slice(0, 6).join(', ');
    addFinding({
      code: 'editorial-ai-slop',
      gate: 'Value-Not-Spam',
      severity: 'critical',
      message: `Editorial AI-slop phrases detected (${labelList}); replace with concrete buyer trigger and shipped proof.`,
    });
  }
  for (const rw of slopScan.readabilityWarnings) {
    addWarning({
      code: 'readability-long-sentence',
      gate: 'Value-Not-Spam',
      message: rw,
    });
  }

  // 1e. StoryTeller forbiddenClaims (plus advisory proof/positioning check)
  const storytellerForbidden =
    (evidence.peers.storyteller && evidence.peers.storyteller.forbiddenClaims) || [];
  const storytellerForbiddenHits = [];
  if (combinedRaw && storytellerForbidden.length > 0) {
    const stCheck = validateStorytellerAlignment(combinedRaw, {
      storyteller: {
        forbiddenClaims: storytellerForbidden,
        proofPoints: [],
        positioning: [],
      },
    });
    for (const v of stCheck.violations) {
      addFinding({
        code: 'storyteller-forbidden-claim',
        gate: 'Pipeline-Truth',
        severity: 'critical',
        message: v,
      });
    }
    const lowerCombined = combinedRaw.toLowerCase();
    for (const fc of storytellerForbidden) {
      if (lowerCombined.includes(fc.toLowerCase())) {
        storytellerForbiddenHits.push(fc);
      }
    }
  }

  let storytellerMatchedProofs = [];
  let storytellerPositioningMatched = true;
  if (combinedRaw && evidence.peers.storyteller && evidence.peers.storyteller.present) {
    const infoCheck = validateStorytellerAlignment(combinedRaw, {
      storyteller: {
        forbiddenClaims: [],
        proofPoints: evidence.peers.storyteller.proofPoints || [],
        positioning: evidence.peers.storyteller.positioning || [],
      },
    });
    storytellerMatchedProofs = infoCheck.matchedProofs;
    storytellerPositioningMatched = infoCheck.positioningMatched;
  }

  // 1f. roadmapDoNotPromise live-promise claims
  const roadmapItems = evidence.roadmapDoNotPromise.map((r) => r.item);
  const roadmapCheck = detectRoadmapOverpromise(combinedRaw, {
    roadmapDoNotPromise: roadmapItems,
  });
  for (const v of roadmapCheck.violations) {
    addFinding({
      code: 'roadmap-overpromise',
      gate: 'Pipeline-Truth',
      severity: 'critical',
      message: v,
    });
  }

  // 1g. Unverified compliance certifications (INV-DC-10 Hard Copy Lock) & RedLine blockedClaims
  const hardLockRes = applyHardCopyLock(combinedRaw, evidence);
  for (const v of hardLockRes.violations) {
    addFinding({
      code: 'inv-dc-10-unverified-cert',
      gate: 'Pipeline-Truth',
      severity: 'hard-block',
      message: v,
    });
  }

  const redlineBlocked = (evidence.peers.redline && evidence.peers.redline.blockedClaims) || [];
  const lowerCombined = combinedRaw.toLowerCase();
  const redlineBlockedHits = [];
  for (const bc of redlineBlocked) {
    if (bc && lowerCombined.includes(bc.toLowerCase())) {
      redlineBlockedHits.push(bc);
      addFinding({
        code: 'redline-blocked-claim',
        gate: 'Pipeline-Truth',
        severity: 'hard-block',
        message: `RedLine blocked claim detected: "${bc}".`,
      });
    }
  }

  // 1h. PII & secret hygiene (never echoes raw sensitive value)
  const hygiene = inspectSensitiveHygiene(combinedRaw);
  if (hygiene.secretRules.length > 0) {
    addFinding({
      code: 'secret-leak',
      gate: 'Value-Not-Spam',
      severity: 'hard-block',
      message: `Sensitive secret/credential pattern detected (${hygiene.secretRules.join(', ')}); remove before drafting or sharing.`,
    });
  }
  if (hygiene.obfuscatedViolation) {
    addFinding({
      code: 'obfuscated-sensitive-data',
      gate: 'Value-Not-Spam',
      severity: 'hard-block',
      message: `Obfuscated sensitive payload detected (${hygiene.obfuscatedViolation}); outbound draft blocked.`,
    });
  }
  if (hygiene.piiInternalRules.length > 0) {
    addFinding({
      code: 'pii-or-internal-leak',
      gate: 'Value-Not-Spam',
      severity: 'critical',
      message: `Raw PII or internal host/path detected (${hygiene.piiInternalRules.join(', ')}); strip raw PII/IPs/paths from drafts and repo state.`,
    });
  }
  if (hygiene.hasUntrustedWrapper) {
    addFinding({
      code: 'untrusted-tag-leak',
      gate: 'Value-Not-Spam',
      severity: 'critical',
      message: 'Raw untrusted data boundary tags leaked into outbound draft; strip wrappers and verify copy.',
    });
  }
  if (hygiene.hasUrl) {
    if (data.strictUrls === true) {
      addFinding({
        code: 'raw-url-blocked',
        gate: 'Value-Not-Spam',
        severity: 'critical',
        message: 'Raw URL detected in strictUrls mode; strip URLs from first-touch draft and repo state.',
      });
    } else {
      addWarning({
        code: 'raw-url-warning',
        gate: 'Value-Not-Spam',
        message: 'Raw URL detected; avoid unrequested links in cold first-touch copy and never persist URLs in .dealmaker.json.',
      });
    }
  }

  // 1i. ExternalMessage confirmation lock check
  const requestedSend =
    data.sendNow === true ||
    data.bypassExternalConfirm === true ||
    String(data.externalMessageStatus || '').trim().toLowerCase() === 'sent';
  if (requestedSend) {
    addFinding({
      code: 'external-message-bypass-attempt',
      gate: 'Value-Not-Spam',
      severity: 'hard-block',
      message:
        'ExternalMessage gate is locked to "draft-only" ("confirm-always"); autonomous or unconfirmed sends are prohibited.',
    });
  }

  const passed = findings.length === 0;
  const recommendedPushbackSeverity = passed
    ? null
    : maxSeverity(findings.map((f) => f.severity)) || 'critical';

  let pushback = null;
  if (!passed) {
    const topReasons = findings
      .slice(0, 3)
      .map((f) => `${f.code}: ${f.message}`)
      .join(' | ');
    const pbId =
      recommendedPushbackSeverity === 'hard-block' ? 'PB-DM-OUT-BLOCK-01' : 'PB-DM-OUT-01';
    pushback = {
      id: pbId,
      severity: recommendedPushbackSeverity,
      reason: topReasons,
      envelope: formatPushbackEnvelope({
        id: pbId,
        severity: recommendedPushbackSeverity,
        askChallenged: `Approve ${channel} outreach draft for ${accountSlug}`,
        reason: topReasons,
        recommendation:
          'Revise draft to <= 110 words grounded solely in shippedCapabilities, StoryTeller proof, and INV-DC-10 readiness wording; hold at ExternalMessage human confirmation.',
        impactDelta:
          'Protects sender reputation, prevents vaporware/compliance liability, and enforces Draft-Only ExternalMessage lock.',
      }),
    };
  }

  return {
    ok: true,
    command: 'lint-outreach',
    accountSlug,
    dealId,
    channel,
    compartment: evidence.compartment,
    enclaveId: evidence.enclaveId,
    enclaveMode,
    passed,
    gateStatus: passed ? 'PASS' : 'BLOCKED',
    externalMessageStatus: EXTERNAL_MESSAGE_LOCK,
    externalSendPolicy: EXTERNAL_SEND_POLICY,
    recommendedPushbackSeverity,
    metrics: {
      wordCount,
      targetWords,
      hardMaxWords,
      wordCountStatus,
      withinTarget: wordCount > 0 && wordCount <= targetWords,
      overHardLimit: wordCount > hardMaxWords,
      findingsCount: findings.length,
      warningsCount: warnings.length,
      slopEngine: slopScan.engine,
      foundryUsed: slopScan.foundryUsed,
    },
    checks: {
      brevity: {
        passed: wordCount > 0 && wordCount <= hardMaxWords,
        withinTarget: wordCount > 0 && wordCount <= targetWords,
        wordCount,
        status: wordCountStatus,
      },
      spam: {
        passed: !spamScan.isSpam && !EXTRA_MERGE_TOKEN_RE.test(combinedRaw),
        flags: spamScan.flags,
      },
      editorialSlop: {
        passed: !slopScan.hasSlop,
        engine: slopScan.engine,
        matchedPhrases: slopScan.matchedPhrases,
        flags: slopScan.flags,
      },
      storyteller: {
        passed: storytellerForbiddenHits.length === 0 && !findings.some((f) => f.code === 'storyteller-forbidden-claim'),
        present: Boolean(evidence.peers.storyteller && evidence.peers.storyteller.present),
        forbiddenHits: storytellerForbiddenHits,
        matchedProofsCount: storytellerMatchedProofs.length,
        positioningMatched: storytellerPositioningMatched,
      },
      roadmapTruth: {
        passed: !roadmapCheck.overpromised,
        matchedRoadmapItems: roadmapCheck.matchedRoadmapItems,
        promisePhrases: roadmapCheck.promisePhrases,
      },
      complianceInvDc10: {
        passed: !hardLockRes.locked && redlineBlockedHits.length === 0,
        hardCopyLock: evidence.attestationStatus.hardCopyLock,
        compliancePosture: evidence.attestationStatus.compliancePosture,
        recommendedCopy: HARD_COPY_LOCK_RECOMMENDATION,
        redlineBlockedHits,
      },
      hygiene: {
        passed: hygiene.clean && !(data.strictUrls === true && hygiene.hasUrl),
        secretRules: hygiene.secretRules,
        piiInternalRules: hygiene.piiInternalRules,
        hasUrl: hygiene.hasUrl,
        obfuscated: Boolean(hygiene.obfuscatedViolation),
      },
    },
    findings,
    warnings,
    pushback,
  };
}

// ---------------------------------------------------------------------------
// 2. audit-pipeline (Pipeline-Truth Forecast Hygiene & closed_won Handoff Verifier)
// ---------------------------------------------------------------------------

function hasEconomicBuyerConfirmation(rawDeal, deal) {
  if (rawDeal && (rawDeal.economicBuyerConfirmed === false || rawDeal.economicBuyerVerified === false)) {
    return false;
  }
  if (rawDeal && (rawDeal.economicBuyerConfirmed === true || rawDeal.economicBuyerVerified === true)) {
    return true;
  }
  if (rawDeal && typeof rawDeal.economicBuyer === 'string' && rawDeal.economicBuyer.trim()) {
    const eb = rawDeal.economicBuyer.toLowerCase();
    if (/\b(?:confirmed|verified|approved|engaged|signed)\b/.test(eb)) return true;
  }
  const blob = [deal.verifiedExitCriteria, deal.nextAction].filter(Boolean).join(' ');
  return /\b(?:economic\s+buyer|eb|cfo|vp\s+eng(?:ineering)?|cto|cio|ciso)\s+(?:confirmed|verified|approved|engaged|signed\s+off)\b/i.test(
    blob
  );
}

function hasMapConfirmation(rawDeal, deal) {
  if (rawDeal && (rawDeal.mapConfirmed === false || rawDeal.mutualActionPlan === false)) {
    return false;
  }
  if (
    rawDeal &&
    (rawDeal.mapConfirmed === true ||
      Boolean(rawDeal.mutualActionPlan) ||
      (Array.isArray(rawDeal.pilotMap) && rawDeal.pilotMap.length > 0))
  ) {
    return true;
  }
  return Boolean(String(deal.verifiedExitCriteria || '').trim());
}

function auditPipeline(input = {}, options = {}) {
  const data = isPlainObject(input) ? input : {};
  const cwd = options.cwd || process.cwd();
  const env = options.env || process.env;
  const evidence = loadEvidenceForAudit(options, data);
  const enclaveMode = Boolean(options.enclave || data.enclave || evidence.isRegulated);

  // Read raw .dealmaker.json strictly read-only to inspect optional deal metadata
  // (economicBuyerConfirmed, mapConfirmed, deliverables, grossMarginPct) and raw PII hygiene.
  const rawLedgerRes = readRawWorkspaceStoreIfCompatible(
    cwd,
    '.dealmaker.json',
    evidence.compartment,
    evidence.enclaveId
  );
  const rawLedgerDeals =
    rawLedgerRes.exists && Array.isArray(rawLedgerRes.data.deals) ? rawLedgerRes.data.deals : [];

  // Allow caller to supply deals[] explicitly via input for isolated/programmatic audits
  let sourceDeals;
  let rawDealsByIndex;
  if (Array.isArray(data.deals)) {
    rawDealsByIndex = data.deals;
    sourceDeals = data.deals.map((d, idx) => {
      const sanitized = ledgerMod.sanitizeLedger({ deals: [d] }).deals[0];
      return Object.assign({}, sanitized, { _idx: idx });
    });
  } else {
    rawDealsByIndex = rawLedgerDeals;
    sourceDeals = (evidence.ledger.deals || []).map((d, idx) => Object.assign({}, d, { _idx: idx }));
  }

  const filterDealId = data.dealId ? String(data.dealId).trim() : null;
  if (filterDealId) {
    sourceDeals = sourceDeals.filter((d) => d.id === filterDealId);
  }

  const roadmapItems = evidence.roadmapDoNotPromise.map((r) => r.item);
  const storytellerForbidden =
    (evidence.peers.storyteller && evidence.peers.storyteller.forbiddenClaims) || [];
  const redlinePeerForPreflight = {
    redline: {
      approvedClaims: evidence.peers.redline.approvedClaims,
      blockedClaims: evidence.peers.redline.blockedClaims,
      requiredClauses: evidence.peers.redline.requiredClauses,
      verifiedCertifications: evidence.attestationStatus.activeAttestations.map((a) => a.framework),
      compliancePosture: evidence.attestationStatus.compliancePosture,
    },
  };
  const externalConfirmedEnv = String(env.DEALMAKER_EXTERNAL_CONFIRMED || '') === '1';

  const dealAudits = [];
  const closedWonHandoffs = [];
  const stageBreakdown = {};
  for (const st of DEAL_STAGES) stageBreakdown[st] = 0;

  let activeCount = 0;
  let closedWonCount = 0;
  let closedLostCount = 0;
  let flaggedDealsCount = 0;
  let happyEarsCount = 0;
  let marginBreachCount = 0;
  let redlineRiskCount = 0;
  let roadmapLeakCount = 0;
  let rawActiveAcvUsd = 0;
  let rawWeightedAcvUsd = 0;
  let verifiedWeightedAcvUsd = 0;
  let closedWonAcvUsd = 0;
  let verifiedClosedWonAcvUsd = 0;

  const allSeverities = [];
  const topPushbackReasons = [];

  for (const deal of sourceDeals) {
    const rawDeal = isPlainObject(rawDealsByIndex[deal._idx]) ? rawDealsByIndex[deal._idx] : {};
    const stage = DEAL_STAGES.includes(deal.stage) ? deal.stage : 'lead';
    stageBreakdown[stage] = (stageBreakdown[stage] || 0) + 1;

    const isClosedWon = stage === 'closed_won';
    const isClosedLost = stage === 'closed_lost';
    const isActive = !isClosedWon && !isClosedLost;

    const estimatedAcvUsd = Math.max(0, Number(deal.estimatedAcvUsd) || 0);
    const winProbabilityPct = Math.min(100, Math.max(0, Number(deal.winProbabilityPct) || 0));
    const dealRawWeighted = isActive ? round2((estimatedAcvUsd * winProbabilityPct) / 100) : 0;

    if (isActive) {
      activeCount += 1;
      rawActiveAcvUsd = round2(rawActiveAcvUsd + estimatedAcvUsd);
      rawWeightedAcvUsd = round2(rawWeightedAcvUsd + dealRawWeighted);
    } else if (isClosedWon) {
      closedWonCount += 1;
      closedWonAcvUsd = round2(closedWonAcvUsd + estimatedAcvUsd);
    } else {
      closedLostCount += 1;
    }

    const flags = [];
    const severities = [];
    let hardGateFailed = false;
    let verifiedProbPct = isActive ? winProbabilityPct : isClosedWon ? 100 : 0;

    const addFlag = (code, severity, detail) => {
      flags.push({
        code,
        severity,
        detail: sanitizeText(detail, { maxLength: 220 }),
      });
      severities.push(severity);
      allSeverities.push(severity);
    };

    const deliverables = Array.isArray(rawDeal.deliverables)
      ? sanitizeStringList(rawDeal.deliverables, null, 32, 200)
      : Array.isArray(rawDeal.scopeItems)
        ? sanitizeStringList(rawDeal.scopeItems, null, 32, 200)
        : [];

    const dealTextBlob = [
      deal.painTrigger,
      deal.verifiedExitCriteria,
      deal.nextAction,
      ...(deal.riskFlags || []),
      ...deliverables,
    ]
      .filter(Boolean)
      .join('\n');

    // A. Stage transition / exit criteria & ICP floor
    const stageCheck = validateStageTransition(deal, stage);
    const missingExit = GATED_STAGES.includes(stage) && !String(deal.verifiedExitCriteria || '').trim();
    if (missingExit) {
      hardGateFailed = true;
      addFlag(
        'MISSING_EXIT_CRITERIA',
        'critical',
        `Gated stage "${stage}" lacks buyer-verified exit criteria.`
      );
    }

    if (!isClosedLost) {
      if (deal.icpScore < 50) {
        if (GATED_STAGES.includes(stage)) hardGateFailed = true;
        addFlag(
          'LOW_ICP',
          'critical',
          `icpScore ${deal.icpScore}/100 is below qualification floor (50); disqualify or re-verify.`
        );
      } else if (deal.icpScore < 70) {
        addFlag(
          'BORDERLINE_ICP',
          'strategic',
          `icpScore ${deal.icpScore}/100 is BORDERLINE (target >= 70 for discovery and beyond).`
        );
        if (isActive && ['discovery', 'proposal', 'negotiation'].includes(stage)) {
          verifiedProbPct = Math.min(verifiedProbPct, 30);
        }
      }
    }

    // B. RedLine pre-flight & INV-DC-10 Hard Copy Lock
    const redlineStatus = String(deal.redlinePreflightStatus || 'pending-review').trim().toLowerCase();
    const redlineApproved = APPROVED_REDLINE_STATUSES.has(redlineStatus);
    const redlinePendingOrBlocked =
      !redlineApproved && (PENDING_REDLINE_STATUSES.has(redlineStatus) || redlineStatus === 'blocked');

    const redlineCheck = validateRedlinePreflight(
      Object.assign({}, deal, { proposalText: dealTextBlob }),
      redlinePeerForPreflight
    );
    const hardLockCheck = applyHardCopyLock(dealTextBlob, evidence);

    if (redlineCheck.hardBlocked || hardLockCheck.locked) {
      hardGateFailed = true;
      redlineRiskCount += 1;
      const reasonText = [
        ...hardLockCheck.violations,
        ...redlineCheck.violations,
      ]
        .slice(0, 2)
        .join('; ');
      addFlag('REDLINE_HARD_BLOCK', 'hard-block', reasonText || 'RedLine hard block triggered.');
    } else if (redlinePendingOrBlocked && ['proposal', 'negotiation', 'closed_won'].includes(stage)) {
      redlineRiskCount += 1;
      if (isClosedWon) hardGateFailed = true;
      addFlag(
        'REDLINE_PENDING',
        isClosedWon ? 'hard-block' : 'critical',
        `RedLine pre-flight status is "${redlineStatus || 'pending-review'}" in "${stage}" stage.`
      );
    }

    // C. Happy-ears probability inflation detection
    let happyEarsFlagged = false;
    const ebConfirmed = hasEconomicBuyerConfirmation(rawDeal, deal);
    const mapConfirmed = hasMapConfirmation(rawDeal, deal);

    if (stage === 'discovery' && winProbabilityPct > DISCOVERY_MAX_UNCONFIRMED_PROB && !ebConfirmed) {
      happyEarsFlagged = true;
      happyEarsCount += 1;
      verifiedProbPct = Math.min(verifiedProbPct, DISCOVERY_MAX_UNCONFIRMED_PROB);
      addFlag(
        'HAPPY_EARS_DISCOVERY',
        'critical',
        `winProbabilityPct (${winProbabilityPct}%) > ${DISCOVERY_MAX_UNCONFIRMED_PROB}% in discovery without economic buyer confirmation (cap <= ${DISCOVERY_MAX_UNCONFIRMED_PROB}%).`
      );
    } else if (
      ['proposal', 'negotiation'].includes(stage) &&
      winProbabilityPct > LATE_STAGE_MAX_PENDING_PROB &&
      (redlinePendingOrBlocked || missingExit || !mapConfirmed)
    ) {
      happyEarsFlagged = true;
      happyEarsCount += 1;
      const reasons = [];
      if (redlinePendingOrBlocked) reasons.push(`RedLine=${redlineStatus || 'pending-review'}`);
      if (missingExit) reasons.push('missing verifiedExitCriteria');
      if (!mapConfirmed) reasons.push('missing MAP');
      verifiedProbPct = Math.min(verifiedProbPct, LATE_STAGE_MAX_PENDING_PROB);
      addFlag(
        'HAPPY_EARS_LATE_STAGE',
        'critical',
        `winProbabilityPct (${winProbabilityPct}%) > ${LATE_STAGE_MAX_PENDING_PROB}% in ${stage} with ${reasons.join(', ')} (cap <= ${LATE_STAGE_MAX_PENDING_PROB}%).`
      );
    } else if (
      ['lead', 'qualification'].includes(stage) &&
      winProbabilityPct > EARLY_STAGE_MAX_UNVERIFIED_PROB &&
      !String(deal.verifiedExitCriteria || '').trim()
    ) {
      happyEarsFlagged = true;
      happyEarsCount += 1;
      verifiedProbPct = Math.min(verifiedProbPct, 20);
      addFlag(
        'HAPPY_EARS_EARLY_STAGE',
        'strategic',
        `winProbabilityPct (${winProbabilityPct}%) > ${EARLY_STAGE_MAX_UNVERIFIED_PROB}% in ${stage} without verified exit criteria.`
      );
    }

    // D. MeasureUp discount / gross margin floor
    const marginCheck = validateMeasureUpMarginFloor(
      {
        discountPct: deal.discountPct,
        estimatedAcvUsd,
        grossMarginPct: rawDeal.grossMarginPct,
      },
      { measureup: evidence.marginFloors }
    );
    if (!marginCheck.passed && !isClosedLost) {
      hardGateFailed = true;
      marginBreachCount += 1;
      addFlag('MARGIN_FLOOR_BREACH', 'critical', marginCheck.violations.join('; '));
    }

    // E. roadmapDoNotPromise leakage
    const roadmapCheck = detectRoadmapOverpromise(dealTextBlob, {
      roadmapDoNotPromise: roadmapItems,
    });
    const deliverableRoadmapHits = [];
    for (const item of deliverables) {
      const itemCheck = detectRoadmapOverpromise(item, { roadmapDoNotPromise: roadmapItems });
      if (itemCheck.matchedRoadmapItems.length > 0) {
        for (const m of itemCheck.matchedRoadmapItems) {
          if (!deliverableRoadmapHits.includes(m)) deliverableRoadmapHits.push(m);
        }
      }
    }
    if (roadmapCheck.overpromised || deliverableRoadmapHits.length > 0) {
      hardGateFailed = true;
      roadmapLeakCount += 1;
      const itemsList = Array.from(
        new Set([...roadmapCheck.matchedRoadmapItems, ...deliverableRoadmapHits])
      );
      addFlag(
        'ROADMAP_LEAKAGE',
        'critical',
        `Unshipped roadmapDoNotPromise item(s) detected in deal scope/notes: ${itemsList.join('; ') || roadmapCheck.violations.join('; ')}`
      );
    }

    // F. StoryTeller alignment & forbidden claims
    if (evidence.peers.storyteller && evidence.peers.storyteller.present && !isClosedLost) {
      if (!deal.storytellerAligned) {
        addFlag(
          'STORYTELLER_UNALIGNED',
          'strategic',
          'storytellerAligned is false while .storyteller.json is present.'
        );
      }
      if (storytellerForbidden.length > 0 && dealTextBlob) {
        const stCheck = validateStorytellerAlignment(dealTextBlob, {
          storyteller: {
            forbiddenClaims: storytellerForbidden,
            proofPoints: [],
            positioning: [],
          },
        });
        if (!stCheck.aligned) {
          hardGateFailed = true;
          addFlag('STORYTELLER_FORBIDDEN_CLAIM', 'critical', stCheck.violations.join('; '));
        }
      }
    }

    // G. Raw deal PII / secret hygiene
    const rawDealSerialized = Object.keys(rawDeal).length > 0 ? JSON.stringify(rawDeal) : '';
    if (rawDealSerialized) {
      const sens = findSensitiveViolation(rawDealSerialized);
      if (sens) {
        hardGateFailed = true;
        addFlag(
          'SENSITIVE_DATA_LEAK',
          'hard-block',
          `Sensitive data violation (${sens}) detected in raw .dealmaker.json deal record; scrub immediately.`
        );
      }
    }

    // H. Unconfirmed ExternalMessage status
    if (deal.externalMessageStatus === 'sent' && !externalConfirmedEnv) {
      hardGateFailed = true;
      addFlag(
        'UNCONFIRMED_EXTERNAL_SEND',
        'hard-block',
        'Deal marks externalMessageStatus="sent" without DEALMAKER_EXTERNAL_CONFIRMED=1.'
      );
    }

    // Compute verified weighted ACV for active deals
    if (hardGateFailed && isActive) {
      verifiedProbPct = 0;
    }
    const dealVerifiedWeighted = isActive
      ? round2((estimatedAcvUsd * verifiedProbPct) / 100)
      : 0;
    if (isActive) {
      verifiedWeightedAcvUsd = round2(verifiedWeightedAcvUsd + dealVerifiedWeighted);
    }

    // I. closed_won UserChamp / MeasureUp [CREW-SYNC] handoff verification
    let handoffRecord = null;
    if (isClosedWon) {
      const handoffInput = Object.assign({}, deal, {
        deliverables: deliverables.length > 0 ? deliverables : undefined,
      });
      const handoff = buildUserChampHandoff(handoffInput, {
        shippedCapabilities: evidence.shippedCapabilities.map((s) => s.capability),
        roadmapDoNotPromise: roadmapItems,
      });

      const handoffIssues = [];
      if (handoff.excludedRoadmapItems.length > 0 || roadmapCheck.overpromised || deliverableRoadmapHits.length > 0) {
        handoffIssues.push(
          `roadmapDoNotPromise leakage detected (${Array.from(new Set([...handoff.excludedRoadmapItems, ...deliverableRoadmapHits])).join('; ') || 'unshipped item'})`
        );
      }
      if (missingExit) {
        handoffIssues.push('missing verifiedExitCriteria for onboarding handoff');
      }
      if (!redlineApproved) {
        handoffIssues.push(`RedLine pre-flight not approved (${redlineStatus || 'pending-review'})`);
      }
      if (!marginCheck.passed) {
        handoffIssues.push('MeasureUp discount/margin floor breached');
      }
      if (deal.icpScore < 50) {
        handoffIssues.push(`icpScore ${deal.icpScore}/100 below 50 floor`);
      }
      if (!/^\[CREW-SYNC id=\S+ from=dealmaker to=userchamp,measureup kind=handoff vv=\S+\]/.test(handoff.syncEnvelope)) {
        handoffIssues.push('malformed [CREW-SYNC] header');
      }
      const hasSensitiveHandoff = Boolean(findSensitiveViolation(handoff.syncEnvelope));
      if (hasSensitiveHandoff) {
        handoffIssues.push('sensitive data detected in [CREW-SYNC] envelope');
      }

      const handoffClean = handoffIssues.length === 0 && !hardGateFailed;
      if (handoffClean) {
        verifiedClosedWonAcvUsd = round2(verifiedClosedWonAcvUsd + estimatedAcvUsd);
      }
      handoffRecord = {
        dealId: sanitizeText(deal.id, { maxLength: 64 }),
        accountSlug: sanitizeText(deal.accountSlug, { maxLength: 64 }),
        clean: handoffClean,
        targets: ['userchamp', 'measureup'],
        shippedScopeCount: handoff.shippedScope.length,
        excludedRoadmapItems: sanitizeStringList(handoff.excludedRoadmapItems, null, 32, 160),
        issues: handoffIssues.map((msg) => sanitizeText(msg, { maxLength: 220 })),
        syncEnvelope: hasSensitiveHandoff
          ? '[REDACTED:SENSITIVE_CONTENT]'
          : sanitizeText(handoff.syncEnvelope, { maxLength: 512 }),
      };
      closedWonHandoffs.push(handoffRecord);
    }

    const safeDealId = sanitizeText(deal.id, { maxLength: 64 });
    const safeAccountSlug = sanitizeText(deal.accountSlug, { maxLength: 64 });
    const safeRedlineStatus = sanitizeText(redlineStatus || 'pending-review', { maxLength: 48 });

    const dealFlagged = flags.length > 0;
    if (dealFlagged) {
      flaggedDealsCount += 1;
      if (topPushbackReasons.length < 4 && severities.some((s) => s === 'critical' || s === 'hard-block')) {
        topPushbackReasons.push(
          sanitizeText(`${safeDealId} (${safeAccountSlug}): ${flags.map((f) => f.code).join(', ')}`, {
            maxLength: 200,
          })
        );
      }
    }

    dealAudits.push({
      id: safeDealId,
      accountSlug: safeAccountSlug,
      stage,
      icpScore: deal.icpScore,
      estimatedAcvUsd,
      discountPct: deal.discountPct,
      rawProbabilityPct: winProbabilityPct,
      verifiedProbabilityPct: verifiedProbPct,
      rawWeightedAcvUsd: dealRawWeighted,
      verifiedWeightedAcvUsd: dealVerifiedWeighted,
      gateVerified: !hardGateFailed && !happyEarsFlagged && stageCheck.allowed,
      happyEarsFlagged,
      economicBuyerConfirmed: ebConfirmed,
      mapConfirmed,
      redlinePreflightStatus: safeRedlineStatus,
      measureUpPassed: marginCheck.passed,
      effectiveGrossMarginPct: marginCheck.effectiveGrossMarginPct,
      externalMessageStatus: deal.externalMessageStatus,
      flags,
      handoffClean: handoffRecord ? handoffRecord.clean : null,
    });
  }

  const forecastInflationUsd = round2(Math.max(0, rawWeightedAcvUsd - verifiedWeightedAcvUsd));
  const vibesWarnings = [];
  if (
    evidence.vibes.present &&
    evidence.vibes.latestPrismRisk &&
    /^(?:high|critical|severe)$/i.test(String(evidence.vibes.latestPrismRisk).trim())
  ) {
    vibesWarnings.push(
      `Read-only .ai-audit/ VIBES reports latestPrismRisk="${sanitizeText(String(evidence.vibes.latestPrismRisk), { maxLength: 32 })}"; verify release blockers before promising pilot kickoff dates.`
    );
  }

  const closedWonCleanCount = closedWonHandoffs.filter((h) => h.clean).length;
  const closedWonBlockedCount = closedWonHandoffs.filter((h) => !h.clean).length;
  const highestSeverity = maxSeverity(allSeverities);
  const hasBlockingIssues = highestSeverity === 'critical' || highestSeverity === 'hard-block';
  const passed = !hasBlockingIssues && closedWonBlockedCount === 0;

  let pushback = null;
  if (!passed) {
    const sev = highestSeverity || 'critical';
    const pbId = sev === 'hard-block' ? 'PB-DM-PIPE-BLOCK-01' : 'PB-DM-PIPE-01';
    const reasonSummary =
      topPushbackReasons.length > 0
        ? topPushbackReasons.join(' | ')
        : `Forecast inflation ($${forecastInflationUsd}) or gate violations detected across ${flaggedDealsCount} deal(s).`;
    pushback = {
      id: pbId,
      severity: sev,
      reason: reasonSummary,
      envelope: formatPushbackEnvelope({
        id: pbId,
        severity: sev,
        askChallenged: 'Report unverified pipeline forecast or close gated deals with open blockers',
        reason: reasonSummary,
        recommendation:
          'Report gate-verified weighted ACV, cap happy-ears probabilities until buyer-verified exit criteria & RedLine/MeasureUp sign-offs clear, and keep closed_won handoffs strictly shipped-only.',
        impactDelta: `Removes $${forecastInflationUsd} in unverified forecast inflation across ${flaggedDealsCount} flagged deal(s).`,
      }),
    };
  }

  const digestBasis = JSON.stringify({
    activeCount,
    flaggedDealsCount,
    rawWeightedAcvUsd,
    verifiedWeightedAcvUsd,
    closedWonCleanCount,
    closedWonBlockedCount,
    flags: dealAudits.map((d) => [d.id, d.stage, d.flags.map((f) => f.code)]),
  });
  const digestHash = crypto.createHash('sha256').update(digestBasis).digest('hex').slice(0, 16);

  return {
    ok: true,
    command: 'audit-pipeline',
    compartment: evidence.compartment,
    enclaveId: evidence.enclaveId,
    enclaveMode,
    passed,
    gateStatus: passed ? 'PASS' : 'BLOCKED',
    externalMessageStatus: EXTERNAL_MESSAGE_LOCK,
    externalSendPolicy: EXTERNAL_SEND_POLICY,
    summary: {
      totalDeals: dealAudits.length,
      activeDeals: activeCount,
      closedWonDeals: closedWonCount,
      closedLostDeals: closedLostCount,
      flaggedDeals: flaggedDealsCount,
      happyEarsDeals: happyEarsCount,
      marginBreachDeals: marginBreachCount,
      redlineRiskDeals: redlineRiskCount,
      roadmapLeakDeals: roadmapLeakCount,
      rawActiveAcvUsd,
      rawWeightedAcvUsd,
      verifiedWeightedAcvUsd,
      forecastInflationUsd,
      closedWonAcvUsd,
      verifiedClosedWonAcvUsd,
      closedWonCleanCount,
      closedWonBlockedCount,
      stageBreakdown,
    },
    peers: {
      ledgerPresent: evidence.ledgerPresent,
      storyteller: evidence.peers.storyteller.present,
      redline: evidence.peers.redline.present,
      measureup: evidence.peers.measureup.present,
      detectedPeers: evidence.detectedPeers,
    },
    vibes: {
      present: evidence.vibes.present,
      attestationsCount: evidence.vibes.attestationsCount,
      annotationsCount: evidence.vibes.annotationsCount,
      latestPrismRisk:
        typeof evidence.vibes.latestPrismRisk === 'string' && evidence.vibes.latestPrismRisk.trim()
          ? sanitizeText(evidence.vibes.latestPrismRisk, { maxLength: 64 }) || null
          : null,
      readOnly: true,
      warnings: vibesWarnings,
    },
    deals: dealAudits,
    closedWonHandoffs,
    sparkDigest: {
      deltaReady: true,
      digestHash,
      activeDeals: activeCount,
      flaggedDeals: flaggedDealsCount,
      rawWeightedAcvUsd,
      verifiedWeightedAcvUsd,
      forecastInflationUsd,
      closedWonCleanCount,
      closedWonBlockedCount,
      externalMessageStatus: EXTERNAL_MESSAGE_LOCK,
    },
    pushback,
  };
}

// ---------------------------------------------------------------------------
// 3. verify-objections (Objection Playbook Shipped-Artifact & Proof-Source Verifier)
// ---------------------------------------------------------------------------

const REDLINE_ATTESTATION_KEYS = new Set([
  'auditorattestations',
  'auditorattestation',
  'attestations',
  'verifiedcertifications',
]);

function matchesActiveAttestation(candidate, activeAttestations) {
  if (!Array.isArray(activeAttestations) || activeAttestations.length === 0) return false;
  const activeKey = (a) =>
    String((a && (a.normalizedFramework || normalizeFrameworkName(a.framework))) || '');
  if (typeof candidate === 'string') {
    const targetFw = normalizeFrameworkName(candidate);
    if (!targetFw) return false;
    return activeAttestations.some((a) => {
      const k = activeKey(a);
      return Boolean(k) && (k === targetFw || k.startsWith(`${targetFw}-`));
    });
  }
  if (!isPlainObject(candidate)) return false;
  const candFw = normalizeFrameworkName(candidate.framework || candidate.standard || candidate.name || '');
  const candAuditor = sanitizeText(candidate.auditor || candidate.issuer || candidate.assessor || '', {
    maxLength: 120,
  }).toLowerCase();
  const candReportId = candidate.reportId
    ? sanitizeText(candidate.reportId, { maxLength: 64 }).toLowerCase()
    : '';
  const candStatus = String(candidate.status || '').trim().toLowerCase();
  if (candStatus && candStatus !== 'active' && candStatus !== 'verified' && candStatus !== 'valid') {
    return false;
  }
  if (candidate.verified === false || candidate.active === false) return false;
  return activeAttestations.some((a) => {
    if (candReportId && a.reportId && String(a.reportId).toLowerCase() === candReportId) return true;
    const k = activeKey(a);
    if (candFw && k === candFw) {
      if (!candAuditor) return true;
      return String(a.auditor || '').toLowerCase() === candAuditor;
    }
    return false;
  });
}

function resolvePeerReference(peerObj, refRaw, kind, { evidence = null } = {}) {
  const ref = String(refRaw || '').trim();
  if (!isPlainObject(peerObj)) {
    return { resolved: false, reason: `Peer store .${kind}.json is absent` };
  }
  if (!ref || ref === 'default' || ref === 'aligned') {
    const hasContent =
      Object.keys(peerObj).some((k) => {
        const v = peerObj[k];
        if (Array.isArray(v)) return v.length > 0;
        if (typeof v === 'string') return v.trim().length > 0;
        if (typeof v === 'boolean') return true;
        return isPlainObject(v) && Object.keys(v).length > 0;
      });
    return hasContent
      ? { resolved: true, matchedBy: 'store-present' }
      : { resolved: false, reason: `Peer store .${kind}.json has no verifiable proof entries` };
  }

  const activeAttestations =
    evidence && evidence.attestationStatus && Array.isArray(evidence.attestationStatus.activeAttestations)
      ? evidence.attestationStatus.activeAttestations
      : [];

  // 1. Direct dot-path or bracket-index lookup (e.g. proofPoints[0], compliancePosture, controls.RL-DPA)
  const pathTokens = ref
    .replace(/\[(\d+)\]/g, '.$1')
    .split('.')
    .filter(Boolean);
  if (pathTokens.length > 0) {
    const topTokenLower = pathTokens[0].toLowerCase();
    // Enforce INV-DC-10 on RedLine attestation / certification property paths
    if (kind === 'redline' && REDLINE_ATTESTATION_KEYS.has(topTokenLower)) {
      let cur = peerObj;
      let found = true;
      for (const tok of pathTokens) {
        if (Array.isArray(cur) && /^\d+$/.test(tok)) {
          const idx = Number(tok);
          if (idx >= 0 && idx < cur.length) {
            cur = cur[idx];
          } else {
            found = false;
            break;
          }
        } else if (isPlainObject(cur) && Object.prototype.hasOwnProperty.call(cur, tok)) {
          cur = cur[tok];
        } else {
          found = false;
          break;
        }
      }
      if (!found || cur === null || cur === undefined) {
        return {
          resolved: false,
          invDc10: true,
          reason: `Reference "redline:${ref}" does not resolve to an active verified auditor attestation (INV-DC-10).`,
        };
      }
      if (Array.isArray(cur)) {
        if (cur.length === 0) {
          return {
            resolved: false,
            invDc10: true,
            reason: `Reference "redline:${ref}" resolves to an empty attestation list (INV-DC-10).`,
          };
        }
        const allVerified = cur.every((entry) => matchesActiveAttestation(entry, activeAttestations));
        if (!allVerified) {
          return {
            resolved: false,
            invDc10: true,
            reason: `Reference "redline:${ref}" includes unverified or expired certification/attestation entries (INV-DC-10).`,
          };
        }
        return { resolved: true, matchedBy: 'verified-attestation-path', value: activeAttestations };
      }
      if (
        topTokenLower === 'verifiedcertifications' ||
        (topTokenLower === 'auditorattestation' && pathTokens.length === 1) ||
        (topTokenLower !== 'auditorattestation' && pathTokens.length === 2)
      ) {
        if (!matchesActiveAttestation(cur, activeAttestations)) {
          return {
            resolved: false,
            invDc10: true,
            reason: `Reference "redline:${ref}" points to an unverified or expired certification/attestation (INV-DC-10).`,
          };
        }
        return { resolved: true, matchedBy: 'verified-attestation-path', value: cur };
      }
      // Sub-field under an attestation object (e.g. auditorAttestations[0].auditor or auditorAttestation.auditor)
      const topVal = peerObj[pathTokens[0]];
      const parentEntry =
        isPlainObject(topVal)
          ? topVal
          : pathTokens.length >= 2 && Array.isArray(topVal) && /^\d+$/.test(pathTokens[1])
            ? topVal[Number(pathTokens[1])]
            : null;
      if (!parentEntry || !matchesActiveAttestation(parentEntry, activeAttestations)) {
        return {
          resolved: false,
          invDc10: true,
          reason: `Reference "redline:${ref}" points inside an unverified or expired auditor attestation (INV-DC-10).`,
        };
      }
      return { resolved: true, matchedBy: 'verified-attestation-path', value: cur };
    }

    let cur = peerObj;
    let found = true;
    for (const tok of pathTokens) {
      if (Array.isArray(cur) && /^\d+$/.test(tok)) {
        const idx = Number(tok);
        if (idx >= 0 && idx < cur.length) {
          cur = cur[idx];
        } else {
          found = false;
          break;
        }
      } else if (isPlainObject(cur) && Object.prototype.hasOwnProperty.call(cur, tok)) {
        cur = cur[tok];
      } else {
        found = false;
        break;
      }
    }
    if (found && cur !== null && cur !== undefined) {
      if (Array.isArray(cur) && cur.length === 0) {
        return { resolved: false, reason: `${kind}:${ref} resolves to an empty list` };
      }
      if (typeof cur === 'string' && !cur.trim()) {
        return { resolved: false, reason: `${kind}:${ref} resolves to an empty string` };
      }
      return { resolved: true, matchedBy: 'property-path', value: cur };
    }
  }

  // 2. Semantic / ID / substring match against approved proof pools
  const refLower = ref.toLowerCase();
  const refSlug = refLower.replace(/[^a-z0-9]+/g, ' ').trim();
  const refTokens = refSlug.split(/\s+/).filter((t) => t.length >= 3);

  const pool = [];
  if (kind === 'storyteller') {
    if (Array.isArray(peerObj.proofPoints)) pool.push(...peerObj.proofPoints);
    if (Array.isArray(peerObj.positioning)) pool.push(...peerObj.positioning);
    else if (typeof peerObj.positioning === 'string') pool.push(peerObj.positioning);
    else if (isPlainObject(peerObj.positioning)) pool.push(...Object.values(peerObj.positioning));
    if (Array.isArray(peerObj.differentiators)) pool.push(...peerObj.differentiators);
    if (Array.isArray(peerObj.shippedCapabilities)) pool.push(...peerObj.shippedCapabilities);
  } else if (kind === 'redline') {
    if (Array.isArray(peerObj.approvedClaims)) pool.push(...peerObj.approvedClaims);
    if (Array.isArray(peerObj.requiredClauses)) pool.push(...peerObj.requiredClauses);
    if (typeof peerObj.compliancePosture === 'string') pool.push(peerObj.compliancePosture);
    if (Array.isArray(peerObj.controls)) pool.push(...peerObj.controls);
    // INV-DC-10: only verified, non-expired auditor attestations are eligible proof
    if (activeAttestations.length > 0) pool.push(...activeAttestations);
  } else {
    for (const val of Object.values(peerObj)) {
      if (typeof val === 'string') pool.push(val);
      else if (Array.isArray(val)) pool.push(...val);
    }
  }

  for (const item of pool) {
    if (typeof item === 'string') {
      const lower = item.toLowerCase();
      if (
        lower.includes(refLower) ||
        (refSlug && lower.includes(refSlug)) ||
        (refTokens.length >= 2 && refTokens.every((t) => lower.includes(t)))
      ) {
        return { resolved: true, matchedBy: 'pool-text' };
      }
    } else if (isPlainObject(item)) {
      const fields = [item.id, item.key, item.framework, item.normalizedFramework, item.reportId, item.standard, item.title, item.summary, item.name]
        .filter((x) => typeof x === 'string')
        .map((x) => x.toLowerCase());
      if (fields.some((f) => f === refLower || f.includes(refLower))) {
        return { resolved: true, matchedBy: 'pool-object', value: item };
      }
    }
  }

  // Detect if a redline ref attempted to cite an expired/unverified attestation or uncertified framework
  if (kind === 'redline') {
    const rawAttestations = []
      .concat(Array.isArray(peerObj.auditorAttestations) ? peerObj.auditorAttestations : [])
      .concat(Array.isArray(peerObj.attestations) ? peerObj.attestations : [])
      .concat(Array.isArray(peerObj.verifiedCertifications) ? peerObj.verifiedCertifications : []);
    const matchedUnverifiedAttestation = rawAttestations.some((item) => {
      if (typeof item === 'string') return item.toLowerCase().includes(refLower);
      if (!isPlainObject(item)) return false;
      const fields = [item.id, item.framework, item.standard, item.name]
        .filter((x) => typeof x === 'string')
        .map((x) => x.toLowerCase());
      return fields.some((f) => f === refLower || f.includes(refLower));
    });
    const isFrameworkRef =
      /\b(?:soc\s*2|cmmc|hipaa|iso(?:\/iec)?[\s-]*27001|pci[\s-]*dss|fedramp)\b/i.test(ref);
    if (matchedUnverifiedAttestation || (isFrameworkRef && !isFrameworkCertified(evidence, ref))) {
      return {
        resolved: false,
        invDc10: true,
        reason: `Reference "redline:${ref}" cites an expired, unverified, or uncertified framework attestation (INV-DC-10).`,
      };
    }
  }

  return { resolved: false, reason: `Reference "${kind}:${ref}" did not resolve in .${kind}.json` };
}

function verifyShippedPathSpec(resolvedRoot, rawSeg) {
  const trimmed = String(rawSeg || '').trim();
  // Strip optional line range anchor (#L10 or #L10-L20)
  const pathPart = trimmed.replace(/#L\d+(?:-L?\d+)?$/i, '');

  if (!pathPart || pathPart.includes('\0')) {
    return {
      ok: false,
      code: 'proof-path-invalid',
      severity: 'critical',
      relPath: sanitizeText(pathPart, { maxLength: 120 }),
      detail: 'Empty or NUL shipped proofSource path.',
    };
  }

  // Reject absolute paths (POSIX or Windows drive) and explicit '..' segments
  if (
    path.isAbsolute(pathPart) ||
    pathPart.startsWith('/') ||
    pathPart.startsWith('\\') ||
    /^[A-Za-z]:[\\/]/.test(pathPart)
  ) {
    return {
      ok: false,
      code: 'proof-path-traversal',
      severity: 'hard-block',
      relPath: '[REDACTED-ABSOLUTE-PATH]',
      detail: 'shipped: proofSource must be a workspace-relative path (absolute paths rejected).',
    };
  }

  const rawParts = pathPart.split(/[/\\]+/);
  if (rawParts.some((p) => p === '..')) {
    return {
      ok: false,
      code: 'proof-path-traversal',
      severity: 'hard-block',
      relPath: sanitizeText(pathPart, { maxLength: 120 }),
      detail: `shipped: proofSource "${sanitizeText(pathPart, { maxLength: 96 })}" contains parent directory traversal (..).`,
    };
  }

  const normalizedRel = path.normalize(pathPart);
  if (
    normalizedRel === '.' ||
    normalizedRel === '..' ||
    normalizedRel.startsWith(`..${path.sep}`) ||
    path.isAbsolute(normalizedRel)
  ) {
    return {
      ok: false,
      code: 'proof-path-traversal',
      severity: 'hard-block',
      relPath: sanitizeText(pathPart, { maxLength: 120 }),
      detail: 'shipped: proofSource escapes workspace root boundary.',
    };
  }

  const fullPath = path.resolve(resolvedRoot, normalizedRel);
  const relCheck = path.relative(resolvedRoot, fullPath);
  if (
    !relCheck ||
    relCheck === '.' ||
    relCheck === '..' ||
    relCheck.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relCheck)
  ) {
    return {
      ok: false,
      code: 'proof-path-traversal',
      severity: 'hard-block',
      relPath: sanitizeText(pathPart, { maxLength: 120 }),
      detail: 'shipped: proofSource resolves outside workspace boundary.',
    };
  }

  const posixRel = toPosixRel(relCheck);
  let stat;
  try {
    stat = assertNoSymlinksUnderRoot(fullPath, resolvedRoot, `proofSource (${posixRel})`);
  } catch (err) {
    const msg = String((err && err.message) || '');
    const isSymlink = /symlink/i.test(msg) || (err && (err.code === 'ELOOP' || err.code === 'EMLINK'));
    return {
      ok: false,
      code: isSymlink ? 'proof-symlink-rejected' : 'proof-path-traversal',
      severity: 'hard-block',
      relPath: posixRel,
      detail: isSymlink
        ? `shipped: proofSource "${posixRel}" traverses or targets a symlink (fail-closed rejected).`
        : `shipped: proofSource "${posixRel}" failed workspace containment check.`,
    };
  }

  if (!stat) {
    return {
      ok: false,
      code: 'proof-file-missing',
      severity: 'critical',
      relPath: posixRel,
      detail: `shipped: proofSource file "${posixRel}" does not exist in workspace (stale or broken proof).`,
    };
  }

  if (!stat.isFile()) {
    return {
      ok: false,
      code: 'proof-not-regular-file',
      severity: 'critical',
      relPath: posixRel,
      detail: `shipped: proofSource "${posixRel}" is not a regular file.`,
    };
  }

  return {
    ok: true,
    code: 'verified',
    severity: null,
    relPath: posixRel,
    bytes: stat.size,
  };
}

function verifyObjections(input = {}, options = {}) {
  const data = isPlainObject(input) ? input : {};
  const cwd = options.cwd || process.cwd();
  const resolvedRoot = path.resolve(cwd);
  const rootStat = assertNotSymlinkIfExists(resolvedRoot, 'workspace root');
  if (!rootStat || !rootStat.isDirectory()) {
    throw new Error('Workspace root does not exist or is not a directory');
  }

  const evidence = loadEvidenceForAudit(options, data);
  const enclaveMode = Boolean(options.enclave || data.enclave || evidence.isRegulated);

  // Read raw .dealmaker.json + raw peer stores strictly read-only (compartment-checked)
  const rawLedgerRes = readRawWorkspaceStoreIfCompatible(
    resolvedRoot,
    '.dealmaker.json',
    evidence.compartment,
    evidence.enclaveId
  );
  const rawStorytellerRes = readRawWorkspaceStoreIfCompatible(
    resolvedRoot,
    '.storyteller.json',
    evidence.compartment,
    evidence.enclaveId
  );
  const rawRedlineRes = readRawWorkspaceStoreIfCompatible(
    resolvedRoot,
    '.redline.json',
    evidence.compartment,
    evidence.enclaveId
  );
  const rawTinfoilRes = readRawWorkspaceStoreIfCompatible(
    resolvedRoot,
    '.tinfoil.json',
    evidence.compartment,
    evidence.enclaveId
  );
  const rawInfrasmithRes = readRawWorkspaceStoreIfCompatible(
    resolvedRoot,
    '.infrasmith.json',
    evidence.compartment,
    evidence.enclaveId
  );
  const rawMeasureupRes = readRawWorkspaceStoreIfCompatible(
    resolvedRoot,
    '.measureup.json',
    evidence.compartment,
    evidence.enclaveId
  );

  const peerStoreMap = {
    storyteller: rawStorytellerRes.exists ? rawStorytellerRes.data : null,
    redline: rawRedlineRes.exists ? rawRedlineRes.data : null,
    tinfoil: rawTinfoilRes.exists ? rawTinfoilRes.data : null,
    infrasmith: rawInfrasmithRes.exists ? rawInfrasmithRes.data : null,
    measureup: rawMeasureupRes.exists ? rawMeasureupRes.data : null,
  };

  let rawEntries;
  if (Array.isArray(data.objectionPlaybook)) {
    rawEntries = data.objectionPlaybook;
  } else if (rawLedgerRes.exists && Array.isArray(rawLedgerRes.data.objectionPlaybook)) {
    rawEntries = rawLedgerRes.data.objectionPlaybook;
  } else {
    rawEntries = evidence.ledger.objectionPlaybook || [];
  }

  const roadmapItems = evidence.roadmapDoNotPromise.map((r) => r.item);
  const storytellerForbidden =
    (evidence.peers.storyteller && evidence.peers.storyteller.forbiddenClaims) || [];
  const redlineBlocked =
    (evidence.peers.redline && evidence.peers.redline.blockedClaims) || [];

  const entries = [];
  let verifiedCount = 0;
  let failedCount = 0;
  let brokenProofPaths = 0;
  let traversalOrSymlinkViolations = 0;
  let unresolvedPeerRefs = 0;
  let roadmapViolations = 0;
  let invDc10Violations = 0;
  let sensitiveViolations = 0;
  const allSeverities = [];
  const pushbackReasons = [];

  for (let idx = 0; idx < rawEntries.length; idx += 1) {
    const rawEntry = isPlainObject(rawEntries[idx]) ? rawEntries[idx] : {};
    const entryId = sanitizeText(rawEntry.id || `OBJ-${String(idx + 1).padStart(2, '0')}`, {
      maxLength: 48,
    }) || `OBJ-${String(idx + 1).padStart(2, '0')}`;

    const rawObjection = typeof rawEntry.objection === 'string' ? rawEntry.objection : '';
    const rawCounter = typeof rawEntry.truthfulCounter === 'string' ? rawEntry.truthfulCounter : '';
    const rawProofSource = typeof rawEntry.proofSource === 'string' ? rawEntry.proofSource : '';

    const findings = [];
    const proofChecks = [];

    const addFinding = (code, severity, detail) => {
      findings.push({
        code,
        severity,
        detail: sanitizeText(detail, { maxLength: 240 }),
      });
      allSeverities.push(severity);
    };

    // 1. Required fields
    if (!rawObjection.trim()) {
      addFinding('missing-objection', 'critical', 'objectionPlaybook entry is missing "objection" text.');
    }
    if (!rawCounter.trim()) {
      addFinding('missing-truthful-counter', 'critical', 'objectionPlaybook entry is missing "truthfulCounter".');
    }
    if (!rawProofSource.trim()) {
      addFinding('missing-proof-source', 'critical', 'objectionPlaybook entry is missing "proofSource".');
    }

    // 2. Secrets / PII hygiene across raw entry fields
    const rawEntryText = [rawEntry.id, rawObjection, rawCounter, rawProofSource]
      .filter((v) => typeof v === 'string' && v.length > 0)
      .join('\n');
    const hygiene = inspectSensitiveHygiene(rawEntryText);
    if (
      !hygiene.clean ||
      hygiene.hasUrl
    ) {
      sensitiveViolations += 1;
      const violatedRules = [
        ...hygiene.secretRules,
        ...hygiene.piiInternalRules,
        ...(hygiene.hasUrl ? ['url'] : []),
        ...(hygiene.obfuscatedViolation ? [hygiene.obfuscatedViolation] : []),
        ...(hygiene.hasUntrustedWrapper ? ['untrusted-wrapper'] : []),
      ];
      const sev =
        hygiene.secretRules.length > 0 || hygiene.obfuscatedViolation ? 'hard-block' : 'critical';
      addFinding(
        'sensitive-data-violation',
        sev,
        `Sensitive/PII/URL/path violation (${violatedRules.join(', ')}) in objectionPlaybook entry; .dealmaker.json must stay strictly censored.`
      );
    }

    // 3. Verify proofSource clauses (supports single or `;`/`,`-separated specs, and `+`-joined shipped paths)
    if (rawProofSource.trim()) {
      const clauses = rawProofSource
        .split(/[;,]+/)
        .map((c) => c.trim())
        .filter(Boolean);

      for (const clause of clauses) {
        const colonIdx = clause.indexOf(':');
        if (colonIdx <= 0) {
          unresolvedPeerRefs += 1;
          proofChecks.push({
            type: 'unknown',
            ref: sanitizeText(clause, { maxLength: 96 }),
            verified: false,
            code: 'invalid-proof-source-format',
          });
          addFinding(
            'invalid-proof-source-format',
            'critical',
            `proofSource "${sanitizeText(clause, { maxLength: 96 })}" must use a grounded prefix (shipped:<rel-path>, storyteller:<ref>, redline:<ref>).`
          );
          continue;
        }

        const prefix = clause.slice(0, colonIdx).trim().toLowerCase();
        const rest = clause.slice(colonIdx + 1).trim();

        if (prefix === 'shipped') {
          if (!rest) {
            brokenProofPaths += 1;
            proofChecks.push({ type: 'shipped', ref: '', verified: false, code: 'proof-path-invalid' });
            addFinding('proof-path-invalid', 'critical', 'shipped: proofSource is missing a relative file path.');
            continue;
          }
          const pathSpecs = rest.split('+').map((p) => p.trim());
          for (const seg of pathSpecs) {
            const check = verifyShippedPathSpec(resolvedRoot, seg);
            proofChecks.push({
              type: 'shipped',
              ref: check.relPath,
              verified: check.ok,
              code: check.code,
            });
            if (!check.ok) {
              if (check.code === 'proof-path-traversal' || check.code === 'proof-symlink-rejected') {
                traversalOrSymlinkViolations += 1;
              } else {
                brokenProofPaths += 1;
              }
              addFinding(check.code, check.severity, check.detail);
            }
          }
        } else if (prefix === 'storyteller' || prefix === 'redline') {
          const peerObj = peerStoreMap[prefix];
          if (!peerObj) {
            unresolvedPeerRefs += 1;
            proofChecks.push({
              type: prefix,
              ref: sanitizeText(rest, { maxLength: 96 }),
              verified: false,
              code: `${prefix}-store-missing`,
            });
            addFinding(
              `${prefix}-store-missing`,
              'critical',
              `proofSource "${prefix}:${sanitizeText(rest, { maxLength: 64 })}" cannot resolve because .${prefix}.json is absent or compartment-blocked.`
            );
            continue;
          }

          // Check if redline ref explicitly points to blockedClaims or unverified certification
          if (prefix === 'redline') {
            const restLower = rest.toLowerCase();
            if (/^blockedclaims(?:$|[.\[])/.test(restLower)) {
              unresolvedPeerRefs += 1;
              proofChecks.push({
                type: 'redline',
                ref: sanitizeText(rest, { maxLength: 96 }),
                verified: false,
                code: 'redline-ref-blocked',
              });
              addFinding(
                'redline-ref-blocked',
                'hard-block',
                'proofSource cannot cite redline:blockedClaims as positive proof.'
              );
              continue;
            }
            if (
              (restLower.includes('certification') || restLower.includes('attestation')) &&
              !evidence.attestationStatus.certified &&
              restLower !== 'complianceposture'
            ) {
              invDc10Violations += 1;
              proofChecks.push({
                type: 'redline',
                ref: sanitizeText(rest, { maxLength: 96 }),
                verified: false,
                code: 'inv-dc-10-unverified-attestation-ref',
              });
              addFinding(
                'inv-dc-10-unverified-attestation-ref',
                'hard-block',
                `proofSource "redline:${sanitizeText(rest, { maxLength: 64 })}" cites certification/attestation without an active verified auditor attestation (INV-DC-10).`
              );
              continue;
            }
          }

          if (prefix === 'storyteller') {
            const restLower = rest.toLowerCase();
            if (/^forbiddenclaims(?:$|[.\[])/.test(restLower)) {
              unresolvedPeerRefs += 1;
              proofChecks.push({
                type: 'storyteller',
                ref: sanitizeText(rest, { maxLength: 96 }),
                verified: false,
                code: 'storyteller-ref-forbidden',
              });
              addFinding(
                'storyteller-ref-forbidden',
                'critical',
                'proofSource cannot cite storyteller:forbiddenClaims as positive proof.'
              );
              continue;
            }
          }

          const resolved = resolvePeerReference(peerObj, rest, prefix, { evidence });
          const failCode = resolved.invDc10
            ? 'inv-dc-10-unverified-attestation-ref'
            : `${prefix}-ref-unresolved`;
          proofChecks.push({
            type: prefix,
            ref: sanitizeText(rest || 'default', { maxLength: 96 }),
            verified: resolved.resolved,
            code: resolved.resolved ? 'verified' : failCode,
          });
          if (!resolved.resolved) {
            if (resolved.invDc10) {
              invDc10Violations += 1;
              addFinding(failCode, 'hard-block', resolved.reason);
            } else {
              unresolvedPeerRefs += 1;
              addFinding(failCode, 'critical', resolved.reason);
            }
          }
        } else if (prefix === 'tinfoil' || prefix === 'infrasmith' || prefix === 'measureup') {
          const peerObj = peerStoreMap[prefix];
          if (!peerObj) {
            unresolvedPeerRefs += 1;
            proofChecks.push({
              type: prefix,
              ref: sanitizeText(rest, { maxLength: 96 }),
              verified: false,
              code: `${prefix}-store-missing`,
            });
            addFinding(
              `${prefix}-store-missing`,
              'critical',
              `proofSource "${prefix}:${sanitizeText(rest, { maxLength: 64 })}" cannot resolve because .${prefix}.json is absent.`
            );
          } else {
            const resolved = resolvePeerReference(peerObj, rest, prefix);
            proofChecks.push({
              type: prefix,
              ref: sanitizeText(rest || 'default', { maxLength: 96 }),
              verified: resolved.resolved,
              code: resolved.resolved ? 'verified' : `${prefix}-ref-unresolved`,
            });
            if (!resolved.resolved) {
              unresolvedPeerRefs += 1;
              addFinding(`${prefix}-ref-unresolved`, 'critical', resolved.reason);
            }
          }
        } else if (prefix === 'vibes') {
          const ok = evidence.vibes.present;
          proofChecks.push({
            type: 'vibes',
            ref: sanitizeText(rest || 'summary', { maxLength: 96 }),
            verified: ok,
            code: ok ? 'verified' : 'vibes-absent',
          });
          if (!ok) {
            unresolvedPeerRefs += 1;
            addFinding(
              'vibes-absent',
              'critical',
              'proofSource cites vibes: but read-only .ai-audit/ provenance is not present.'
            );
          }
        } else {
          unresolvedPeerRefs += 1;
          proofChecks.push({
            type: prefix,
            ref: sanitizeText(rest, { maxLength: 96 }),
            verified: false,
            code: 'unsupported-proof-prefix',
          });
          addFinding(
            'unsupported-proof-prefix',
            'critical',
            `Unsupported proofSource prefix "${sanitizeText(prefix, { maxLength: 32 })}:" — use shipped:, storyteller:, or redline:.`
          );
        }
      }
    }

    // 4. truthfulCounter roadmapDoNotPromise check
    if (rawCounter.trim()) {
      const rmCheck = detectRoadmapOverpromise(rawCounter, { roadmapDoNotPromise: roadmapItems });
      if (rmCheck.overpromised) {
        roadmapViolations += 1;
        for (const v of rmCheck.violations) {
          addFinding('roadmap-overpromise', 'critical', v);
        }
      }

      // 5. truthfulCounter INV-DC-10 Hard Copy Lock & RedLine blockedClaims
      const lockCheck = applyHardCopyLock(rawCounter, evidence);
      if (lockCheck.locked) {
        invDc10Violations += 1;
        for (const v of lockCheck.violations) {
          addFinding('inv-dc-10-unverified-cert', 'hard-block', v);
        }
      }

      const lowerCounter = rawCounter.toLowerCase();
      for (const bc of redlineBlocked) {
        if (bc && lowerCounter.includes(bc.toLowerCase())) {
          invDc10Violations += 1;
          addFinding('redline-blocked-claim', 'hard-block', `truthfulCounter uses RedLine blocked claim "${bc}".`);
        }
      }

      // 6. truthfulCounter StoryTeller forbiddenClaims
      if (storytellerForbidden.length > 0) {
        const stCheck = validateStorytellerAlignment(rawCounter, {
          storyteller: {
            forbiddenClaims: storytellerForbidden,
            proofPoints: [],
            positioning: [],
          },
        });
        if (!stCheck.aligned) {
          for (const v of stCheck.violations) {
            addFinding('storyteller-forbidden-claim', 'critical', v);
          }
        }
      }
    }

    const entryPassed = findings.length === 0;
    if (entryPassed) {
      verifiedCount += 1;
    } else {
      failedCount += 1;
      if (pushbackReasons.length < 4) {
        pushbackReasons.push(`${entryId}: ${findings.map((f) => f.code).join(', ')}`);
      }
    }

    entries.push({
      id: entryId,
      passed: entryPassed,
      proofSource: sanitizeText(rawProofSource, { maxLength: 140 }),
      proofChecks,
      findings,
    });
  }

  const passed = failedCount === 0;
  const recommendedPushbackSeverity = passed
    ? null
    : maxSeverity(allSeverities) || 'critical';

  let pushback = null;
  if (!passed) {
    const pbId =
      recommendedPushbackSeverity === 'hard-block' ? 'PB-DM-OBJ-BLOCK-01' : 'PB-DM-OBJ-01';
    const reason = pushbackReasons.join(' | ') || `${failedCount} objectionPlaybook entry(ies) failed verification.`;
    pushback = {
      id: pbId,
      severity: recommendedPushbackSeverity,
      reason,
      envelope: formatPushbackEnvelope({
        id: pbId,
        severity: recommendedPushbackSeverity,
        askChallenged: 'Use unverified or stale objectionPlaybook counters in live buyer discovery',
        reason,
        recommendation:
          'Fix broken/traversal shipped: proofSource paths, resolve storyteller:/redline: references, remove unshipped roadmap promises or unverified certifications, and scrub PII/secrets from .dealmaker.json.',
        impactDelta:
          'Ensures every discovery counter is backed by live shipped artifacts and INV-DC-10 compliant wording.',
      }),
    };
  }

  return {
    ok: true,
    command: 'verify-objections',
    compartment: evidence.compartment,
    enclaveId: evidence.enclaveId,
    enclaveMode,
    passed,
    gateStatus: passed ? 'PASS' : 'BLOCKED',
    externalMessageStatus: EXTERNAL_MESSAGE_LOCK,
    externalSendPolicy: EXTERNAL_SEND_POLICY,
    recommendedPushbackSeverity,
    summary: {
      total: entries.length,
      verified: verifiedCount,
      failed: failedCount,
      brokenProofPaths,
      traversalOrSymlinkViolations,
      unresolvedPeerRefs,
      roadmapViolations,
      invDc10Violations,
      sensitiveViolations,
    },
    entries,
    pushback,
  };
}

const AUDITOR_COMMANDS = Object.freeze({
  'lint-outreach': lintOutreach,
  'audit-pipeline': auditPipeline,
  'verify-objections': verifyObjections,
});

function parseCliArgs(argv) {
  const args = Array.isArray(argv) ? argv : [];
  const opts = {
    command: null,
    json: false,
    toon: false,
    format: undefined,
    cwd: process.cwd(),
    inputFile: null,
    inputJson: null,
    enclave: false,
    compartment: undefined,
    enclaveId: undefined,
    help: false,
  };
  const valueFlags = new Set(['--cwd', '--input', '--input-json', '--format', '--compartment', '--enclave-id']);

  const assign = (flag, val) => {
    if (flag === '--cwd') opts.cwd = val;
    else if (flag === '--input') opts.inputFile = val;
    else if (flag === '--input-json') opts.inputJson = val;
    else if (flag === '--format') opts.format = val;
    else if (flag === '--compartment') opts.compartment = val;
    else if (flag === '--enclave-id') opts.enclaveId = val;
  };

  for (let i = 0; i < args.length; i += 1) {
    const token = String(args[i]);
    if (token === '--help' || token === '-h') { opts.help = true; continue; }
    if (token === '--json') { opts.json = true; continue; }
    if (token === '--toon') { opts.toon = true; continue; }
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
    if (!opts.command) opts.command = token.trim().toLowerCase();
    else throw new Error(`Unexpected positional argument: ${token}`);
  }
  return opts;
}

function formatAuditorHelpText() {
  return [
    'DealMaker Deterministic Gate Auditors (engine/gate-auditors.js)',
    '',
    'Usage:',
    '  node engine/gate-auditors.js <lint-outreach|audit-pipeline|verify-objections> [options]',
    '',
    'Options:',
    '  --json                 Emit compact JSON to stdout (default, <= 8192 bytes)',
    '  --format <json|toon>   Stdout format: json or toon (encode-only tabular TOON, <= 8192 bytes)',
    '  --toon                 Shorthand for --format toon',
    '  --cwd <dir>            Workspace root directory (default: process.cwd())',
    '  --input <file>         Workspace-contained relative JSON input file',
    '  --input-json <json>    Inline JSON object payload',
    '  --enclave              Enable regulated enclave isolation posture',
    '  --compartment <name>   Compartment: commercial | cmmc | finsec | hipaa',
    '  --enclave-id <slug>    Regulated enclave identifier slug',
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
    process.stderr.write(`${capJsonPayload({ ok: false, command: null, error: safeMsg, externalMessageStatus: EXTERNAL_MESSAGE_LOCK }, cliMaxBytes)}\n`);
    return 2;
  }

  if (parsed.help || !parsed.command) {
    const helpPayload = {
      ok: true,
      command: 'help',
      capabilities: Object.keys(AUDITOR_COMMANDS),
      maxOutputBytes: MAX_TOON_OUTPUT_BYTES,
    };
    if (outputFormat === 'toon') {
      process.stdout.write(`${capToonPayload(helpPayload, cliMaxBytes)}\n`);
    } else if (parsed.json || (parsed.format && String(parsed.format).trim().toLowerCase() === 'json')) {
      process.stdout.write(`${capJsonPayload(helpPayload, cliMaxBytes)}\n`);
    } else {
      process.stdout.write(`${formatAuditorHelpText()}\n`);
    }
    return parsed.help ? 0 : 2;
  }

  const handler = AUDITOR_COMMANDS[parsed.command];
  if (!handler) {
    const safeMsg = sanitizeText(`Unknown command "${parsed.command}". Expected: ${Object.keys(AUDITOR_COMMANDS).join(', ')}`, { maxLength: 240 });
    process.stderr.write(`${capJsonPayload({ ok: false, command: parsed.command, error: safeMsg, externalMessageStatus: EXTERNAL_MESSAGE_LOCK }, cliMaxBytes)}\n`);
    return 2;
  }

  try {
    if (parsed.inputFile && parsed.inputJson !== null) {
      throw new Error('Specify either --input <file> or --input-json <json>, not both');
    }
    let input = {};
    if (parsed.inputJson !== null) {
      const obj = JSON.parse(parsed.inputJson);
      if (!isPlainObject(obj)) throw new Error('Expected JSON object for --input-json');
      input = obj;
    } else if (parsed.inputFile) {
      const res = readSafeWorkspaceJson(parsed.cwd, parsed.inputFile, { label: '--input file' });
      if (!res.exists) throw new Error(`Input file not found: ${toPosixRel(parsed.inputFile)}`);
      input = res.data;
    }
    const result = handler(input, {
      cwd: parsed.cwd,
      enclave: parsed.enclave,
      compartment: parsed.compartment,
      enclaveId: parsed.enclaveId,
    });
    const rendered = outputFormat === 'toon'
      ? capToonPayload(result, cliMaxBytes)
      : capJsonPayload(result, cliMaxBytes);
    process.stdout.write(`${rendered}\n`);
    return result && result.ok === false ? 1 : 0;
  } catch (err) {
    const exitCode = err instanceof ToonFormatError ? 2 : 1;
    const safeMsg = sanitizeText((err && err.message) || 'Gate auditor execution failed', { maxLength: 320 });
    process.stderr.write(`${capJsonPayload({ ok: false, command: parsed.command, error: safeMsg, externalMessageStatus: EXTERNAL_MESSAGE_LOCK }, cliMaxBytes)}\n`);
    return exitCode;
  }
}

if (require.main === module) {
  process.exit(main(process.argv.slice(2)));
}

module.exports = {
  EXTERNAL_MESSAGE_LOCK,
  EXTERNAL_SEND_POLICY,
  OUTREACH_TARGET_WORDS,
  OUTREACH_HARD_MAX_WORDS,
  DISCOVERY_MAX_UNCONFIRMED_PROB,
  LATE_STAGE_MAX_PENDING_PROB,
  EDITORIAL_SLOP_PATTERNS,
  AUDITOR_COMMANDS,
  runSlopLint,
  inspectSensitiveHygiene,
  lintOutreach,
  auditPipeline,
  verifyObjections,
  parseCliArgs,
  main,
};
