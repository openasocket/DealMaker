'use strict';
// DealMaker (Quota Quincy) Single-Owner Deal Ledger (.dealmaker.json), Cross-Persona Handoff Validators,
// Read-Only VIBES Interop, Lock-Free .rainmaker-inbox.jsonl Appender, and Canonical Wire Envelopes.
// Zero external dependencies (Node.js built-ins + ./lib, ./ensemble, ./memory).

const fs = require('fs');
const path = require('path');
const { createHash } = require('crypto');
const {
  DEFAULT_MAX_CONFIG_BYTES,
  isPlainObject,
  assertNotSymlinkIfExists,
  readBoundedFileIfExistsNoFollow,
  writeFileAtomic,
  appendLineNoFollow,
} = require('../lib/fs-safe');
const { crewConfigDir } = require('./lib');
const { CREW_STORE_FILES } = require('./ensemble');
const {
  DIGEST_CHAR_BUDGET,
  INJECTION_CHAR_BUDGET,
  MAX_JSONL_LINE_BYTES,
  ALLOWED_COMPARTMENTS,
  UNTRUSTED_PAYLOAD_RE,
  scrubSensitiveText,
  selectRelevantMemories,
} = require('./memory');

const DEAL_STAGES = [
  'lead',
  'qualification',
  'discovery',
  'proposal',
  'negotiation',
  'closed_won',
  'closed_lost',
];

const GATED_STAGES = ['qualification', 'discovery', 'proposal', 'negotiation', 'closed_won'];
const PUSHBACK_SEVERITIES = ['critical', 'strategic', 'hard-block'];
const INBOX_KINDS = ['prospect-gap', 'deal-blocker', 'packaging-signal'];
const SYNC_KINDS = ['handoff', 'signal', 'alignment'];

const HARD_COPY_LOCK_RECOMMENDATION = 'Control Readiness & Pre-Assessment Evidence';

// Named sensitive text rules used by SENSITIVE_TEXT and checkDealmakerJson/checkCrewStoreJson.
const SENSITIVE_PATTERNS = [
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
  { name: 'email', re: /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.[A-Za-z]{2,24}\b/ },
  { name: 'phone', re: /(?:\+\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\b\d{3})[\s.-]\d{3}[\s.-]\d{4}\b|\+\d{1,3}[\s.-]\d{2,4}[\s.-]\d{3,4}[\s.-]\d{3,4}\b/ },
  { name: 'ipv4', re: /\b(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\b/ },
  {
    name: 'internal-hostname',
    re: /(?<![a-z0-9.-])[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?){0,15}\.(?:internal|corp|local|lan|amazonaws\.com|svc\.cluster\.local)\b/i,
  },
  {
    name: 'local-path',
    re: /(?:^|[\s"'(=:,\[])(?:(?<!\/)\/{1,3}(?:Users|home|private|var\/folders|root|Volumes|etc|tmp)\/[A-Za-z0-9._/@-]+|~\/[A-Za-z0-9._/@-]+)|\b[A-Za-z]:(?:\\|\/)(?:Users|Windows|Program Files|Temp|Documents)[^\s"'<>)]*/i,
  },
];

// Single non-global combined RegExp blocking URLs, IPv4, emails, phone numbers, internal hostnames,
// local absolute paths, and API/CRM tokens.
const SENSITIVE_TEXT = new RegExp(
  SENSITIVE_PATTERNS.map((p) => `(?:${p.re.source})`).join('|'),
  'i'
);

// RT-GATE-01 Multi-View De-obfuscation Constants (aligned with Crew/crates/crew-core/src/guard.rs)
const MAX_DECODE_DEPTH = 3;
const MAX_BASE64_CANDIDATES = 128;
const MAX_BASE64_DECODED_BYTES = 4096;
const UTF8_FATAL_DECODER = new TextDecoder('utf-8', { fatal: true });
const UTF8_LOSSY_DECODER = new TextDecoder('utf-8', { fatal: false });

const INVISIBLE_CHARS_RE =
  /[\u0000\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFE00-\uFE0F\uFEFF\uFFA0\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/gu;

const CONFUSABLE_SEP_RE = /[\u2215\u2044\u29F8\uFF0F\u29F5\u29F9\uFE68\uFF3C\u2024\u3002\uFF0E\uFF61\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/g;
const CONFUSABLE_SEP_MAP = {
  '\u2215': '/', '\u2044': '/', '\u29F8': '/', '\uFF0F': '/',
  '\u29F5': '\\', '\u29F9': '\\', '\uFE68': '\\', '\uFF3C': '\\',
  '\u2024': '.', '\u3002': '.', '\uFF0E': '.', '\uFF61': '.',
  '\u2010': '-', '\u2011': '-', '\u2012': '-', '\u2013': '-', '\u2014': '-', '\u2015': '-',
  '\u2212': '-', '\uFE58': '-', '\uFE63': '-', '\uFF0D': '-',
};

const BASE64_SPAN_RE = /[A-Za-z0-9+/_-]{10,}={0,2}/g;

const PROMISE_PHRASE_PATTERNS = [
  /\balready live\b/i,
  /\bready today\b/i,
  /\bavailable now\b/i,
  /\bguaranteed by\b/i,
  /\bships? today\b/i,
  /\blive in production today\b/i,
];

const DISCLAIMER_PATTERNS = [
  /\bnot yet\b/i,
  /\bnot available\b/i,
  /\bnot shipped\b/i,
  /\bunshipped\b/i,
  /\bon (?:the|our) roadmap\b/i,
  /\bdo not promise\b/i,
  /\bcannot promise\b/i,
  /\bcan't promise\b/i,
  /\blogged to rainmaker\b/i,
  /\bfuture roadmap\b/i,
];

const CERTIFICATION_CLAIM_RE =
  /\b((?:SOC\s*2(?:\s*Type\s*(?:I|II|1|2))?|CMMC(?:\s*Level\s*[1-3])?|HIPAA|ISO\s*27001|PCI[\s-]*DSS|FedRAMP)\s+(?:certified|certification|compliant certification|authorized|accredited))\b/gi;

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'your', 'our', 'into', 'over',
  'have', 'will', 'been', 'they', 'their', 'about', 'more', 'than', 'very', 'just',
]);

function writeAtomic(filePath, content, mode = 0o600) {
  const dir = path.dirname(filePath);
  assertNotSymlinkIfExists(dir, 'ledger parent directory');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const normalized = String(content).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  writeFileAtomic(filePath, normalized, {
    mode,
    ensureDir: false,
    label: 'deal ledger',
  });
}

function stripInvisibleChars(input) {
  return String(input == null ? '' : input).replace(INVISIBLE_CHARS_RE, '');
}

function normalizeUnicode(input) {
  return stripInvisibleChars(input)
    .normalize('NFKC')
    .replace(CONFUSABLE_SEP_RE, (ch) => CONFUSABLE_SEP_MAP[ch] || ch);
}

function decodeEscapesOnce(input, decodeControlAndSlashes = true) {
  const s = String(input == null ? '' : input);
  if (!s.includes('\\')) return s;
  let out = '';
  let i = 0;
  const len = s.length;

  while (i < len) {
    if (s[i] === '\\' && i + 1 < len) {
      const next = s[i + 1];
      if ((next === 'u' || next === 'U') && i + 6 <= len) {
        const hex = s.slice(i + 2, i + 6);
        if (/^[0-9a-fA-F]{4}$/.test(hex)) {
          const codeUnit = parseInt(hex, 16);
          if (
            codeUnit >= 0xd800 &&
            codeUnit <= 0xdbff &&
            i + 12 <= len &&
            s[i + 6] === '\\' &&
            (s[i + 7] === 'u' || s[i + 7] === 'U')
          ) {
            const lowHex = s.slice(i + 8, i + 12);
            if (/^[0-9a-fA-F]{4}$/.test(lowHex)) {
              const lowUnit = parseInt(lowHex, 16);
              if (lowUnit >= 0xdc00 && lowUnit <= 0xdfff) {
                const cp = 0x10000 + (((codeUnit - 0xd800) << 10) | (lowUnit - 0xdc00));
                out += String.fromCodePoint(cp);
                i += 12;
                continue;
              }
            }
          }
          out += String.fromCharCode(codeUnit);
          i += 6;
          continue;
        }
      }

      if ((next === 'x' || next === 'X') && i + 4 <= len) {
        const hex = s.slice(i + 2, i + 4);
        if (/^[0-9a-fA-F]{2}$/.test(hex)) {
          out += String.fromCharCode(parseInt(hex, 16));
          i += 4;
          continue;
        }
      }

      if (next === '/') {
        out += '/';
        i += 2;
        continue;
      }

      if (decodeControlAndSlashes) {
        if (next === '\\') {
          out += '\\';
          i += 2;
          continue;
        }
        if (next === '"') {
          out += '"';
          i += 2;
          continue;
        }
        if (next === 'n') {
          out += '\n';
          i += 2;
          continue;
        }
        if (next === 'r') {
          out += '\r';
          i += 2;
          continue;
        }
        if (next === 't') {
          out += '\t';
          i += 2;
          continue;
        }
      }
    }
    out += s[i];
    i += 1;
  }
  return out;
}

function decodeJsonEscapes(input) {
  let current = String(input == null ? '' : input);
  for (let pass = 0; pass < MAX_DECODE_DEPTH; pass++) {
    const next = decodeEscapesOnce(current, true);
    if (next === current) break;
    current = next;
  }
  return current;
}

function decodeUrlPercentOnce(input) {
  const s = String(input == null ? '' : input);
  if (!s.includes('%')) return { text: s, changed: false };
  const rawBytes = Buffer.from(s, 'utf8');
  const out = [];
  let changed = false;
  let i = 0;
  while (i < rawBytes.length) {
    if (rawBytes[i] === 0x25 && i + 2 < rawBytes.length) {
      const hex = rawBytes.subarray(i + 1, i + 3).toString('ascii');
      if (/^[0-9a-fA-F]{2}$/.test(hex)) {
        out.push(parseInt(hex, 16));
        changed = true;
        i += 3;
        continue;
      }
    }
    out.push(rawBytes[i]);
    i += 1;
  }
  if (!changed) return { text: s, changed: false };
  return { text: UTF8_LOSSY_DECODER.decode(Uint8Array.from(out)), changed: true };
}

function decodeUrlPercent(input) {
  let current = String(input == null ? '' : input);
  for (let pass = 0; pass < MAX_DECODE_DEPTH; pass++) {
    const { text: next, changed } = decodeUrlPercentOnce(current);
    if (!changed || next === current) break;
    current = next;
  }
  return current;
}

function decodeBase64Bytes(token) {
  const trimmed = String(token == null ? '' : token).trim();
  if (trimmed.length < 12) return null;

  const hasStd = trimmed.includes('+') || trimmed.includes('/');
  const hasUrl = trimmed.includes('-') || trimmed.includes('_');
  if (hasStd && hasUrl) return null;

  const unpadded = trimmed.replace(/(?<!=)=+$/, '');
  const padCount = trimmed.length - unpadded.length;
  if (padCount > 2 || unpadded.includes('=')) return null;
  if (padCount > 0 && trimmed.length % 4 !== 0) return null;
  if (unpadded.length % 4 === 1) return null;

  const validRe = hasUrl ? /^[A-Za-z0-9_-]+$/ : /^[A-Za-z0-9+/]+$/;
  if (!validRe.test(unpadded)) return null;

  const estimated = Math.floor((unpadded.length * 3) / 4);
  if (estimated === 0 || estimated > MAX_BASE64_DECODED_BYTES) return null;

  let std = hasUrl ? unpadded.replace(/-/g, '+').replace(/_/g, '/') : unpadded;
  const mod = std.length % 4;
  if (mod === 2) std += '==';
  else if (mod === 3) std += '=';

  const buf = Buffer.from(std, 'base64');
  if (buf.length === 0 || buf.length > MAX_BASE64_DECODED_BYTES) return null;
  return buf;
}

function decodeBase64Text(token) {
  const raw = decodeBase64Bytes(token);
  if (!raw) return null;
  let text;
  try {
    text = UTF8_FATAL_DECODER.decode(raw);
  } catch {
    return null;
  }
  let total = 0;
  let printable = 0;
  let cleaned = '';
  for (const ch of text) {
    total += 1;
    const cp = ch.codePointAt(0);
    const isCtrl = (cp >= 0x00 && cp <= 0x1f) || (cp >= 0x7f && cp <= 0x9f);
    if (ch === '\t' || ch === '\n' || ch === '\r' || !isCtrl) {
      printable += 1;
      cleaned += ch;
    } else if (cp === 0) {
      cleaned += ch;
    } else {
      cleaned += ' ';
    }
  }
  if (total < 7 || printable * 100 < total * 85) return null;
  return cleaned;
}

function collectBase64Subtokens(span) {
  const out = [span];
  const seen = new Set(out);
  if (!/[_\-/+]/.test(span)) return out;
  for (const delim of ['_', '-', '/']) {
    if (out.length >= MAX_BASE64_CANDIDATES) break;
    const pos = span.indexOf(delim);
    if (pos >= 0) {
      const suffix = span.slice(pos + 1);
      if (suffix.length >= 12 && !seen.has(suffix)) {
        seen.add(suffix);
        out.push(suffix);
        if (out.length >= MAX_BASE64_CANDIDATES) break;
      }
    }
    for (const part of span.split(delim)) {
      if (part.length >= 12 && !seen.has(part)) {
        seen.add(part);
        out.push(part);
        if (out.length >= MAX_BASE64_CANDIDATES) break;
      }
    }
  }
  return out;
}

function isPureBase64Line(line) {
  const trimmed = String(line || '').trim();
  if (trimmed.length < 8) return false;
  const unpadded = trimmed.replace(/(?<!=)=+$/, '');
  const pad = trimmed.length - unpadded.length;
  if (pad > 2 || !unpadded) return false;
  return /^[A-Za-z0-9+/_-]+$/.test(unpadded);
}

function extractMultilineBase64Blocks(input) {
  const s = String(input == null ? '' : input);
  if (!s.includes('\n')) return [];
  const blocks = [];
  let current = '';
  let runLines = 0;
  const maxChars = MAX_BASE64_DECODED_BYTES * 2;
  for (const line of s.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (isPureBase64Line(trimmed) && current.length + trimmed.length <= maxChars) {
      current += trimmed;
      runLines += 1;
    } else {
      if (runLines >= 2 && current.length >= 12) blocks.push(current);
      current = '';
      runLines = 0;
    }
  }
  if (runLines >= 2 && current.length >= 12) blocks.push(current);
  return blocks;
}

function pushDecodedBase64View(cand, decodedViews, seenDecoded) {
  const decoded = decodeBase64Text(cand);
  if (!decoded) return;
  const normalized = normalizeUnicode(decodeUrlPercent(decodeJsonEscapes(decoded)));
  if (!normalized || seenDecoded.has(normalized)) return;
  seenDecoded.add(normalized);
  decodedViews.push(normalized);

  // Support one nested Base64 layer (e.g. double-encoded secret tokens).
  if (decodedViews.length < MAX_BASE64_CANDIDATES) {
    BASE64_SPAN_RE.lastIndex = 0;
    let m;
    while ((m = BASE64_SPAN_RE.exec(normalized)) !== null) {
      for (const nestedCand of collectBase64Subtokens(m[0])) {
        const nested = decodeBase64Text(nestedCand);
        if (nested) {
          const nestedNorm = normalizeUnicode(decodeUrlPercent(decodeJsonEscapes(nested)));
          if (nestedNorm && !seenDecoded.has(nestedNorm)) {
            seenDecoded.add(nestedNorm);
            decodedViews.push(nestedNorm);
            break;
          }
        }
      }
      if (decodedViews.length >= MAX_BASE64_CANDIDATES) break;
    }
    BASE64_SPAN_RE.lastIndex = 0;
  }
}

function extractBase64DecodedViews(input) {
  const s = String(input == null ? '' : input);
  const decodedViews = [];
  const seenTokens = new Set();
  const seenDecoded = new Set();

  BASE64_SPAN_RE.lastIndex = 0;
  let m;
  while ((m = BASE64_SPAN_RE.exec(s)) !== null) {
    if (seenTokens.size >= MAX_BASE64_CANDIDATES) break;
    for (const cand of collectBase64Subtokens(m[0])) {
      if (seenTokens.size >= MAX_BASE64_CANDIDATES) break;
      if (seenTokens.has(cand)) continue;
      seenTokens.add(cand);
      pushDecodedBase64View(cand, decodedViews, seenDecoded);
    }
  }
  BASE64_SPAN_RE.lastIndex = 0;

  for (const block of extractMultilineBase64Blocks(s)) {
    if (seenTokens.size >= MAX_BASE64_CANDIDATES) break;
    if (!seenTokens.has(block)) {
      seenTokens.add(block);
      pushDecodedBase64View(block, decodedViews, seenDecoded);
    }
  }

  return decodedViews;
}

function buildInspectionViews(text) {
  const raw = String(text == null ? '' : text);
  if (!raw) return [];
  const views = [];
  const seen = new Set();

  const pushView = (kind, value) => {
    if (!value || seen.has(value)) return;
    seen.add(value);
    views.push({ kind, text: value });
  };

  pushView('raw', raw);

  const stripped = stripInvisibleChars(raw);
  const normalized = normalizeUnicode(stripped);
  pushView('normalized', normalized);

  const jsonDecoded = normalizeUnicode(decodeJsonEscapes(stripped));
  pushView('json_unescaped', jsonDecoded);

  // Also preserve path-safe unicode escape decoding (without interpreting \n / \t inside Windows paths)
  const pathDecoded = normalizeUnicode(decodeEscapesOnce(stripped, false));
  pushView('json_unescaped', pathDecoded);

  const urlSource = jsonDecoded.includes('%')
    ? jsonDecoded
    : normalized.includes('%')
      ? normalized
      : '';
  const urlDecoded = urlSource ? normalizeUnicode(decodeUrlPercent(urlSource)) : '';
  if (urlDecoded) {
    pushView('url_decoded', urlDecoded);
  }

  const b64Input = urlDecoded || jsonDecoded || normalized || raw;
  for (const decoded of extractBase64DecodedViews(b64Input)) {
    pushView('base64_decoded', decoded);
  }

  return views;
}

function findSensitiveViolation(text) {
  const views = buildInspectionViews(text);
  for (const view of views) {
    for (const rule of SENSITIVE_PATTERNS) {
      if (rule.re.test(view.text)) {
        return view.kind === 'raw' ? rule.name : `${rule.name} [${view.kind}]`;
      }
    }
  }
  return null;
}

function normalizeFactor(val) {
  if (typeof val === 'boolean') return val ? 1 : 0;
  const num = Number(val);
  if (!Number.isFinite(num) || num <= 0) return 0;
  if (num > 1) return Math.min(1, num / 100);
  return Math.min(1, num);
}

function computeIcpScore(input = {}) {
  const {
    segmentMatch = 0,
    authorityMatch = 0,
    painTriggerVerified = 0,
    budgetTimelineFit = 0,
    disqualifierHit = false,
  } = input || {};

  if (disqualifierHit === true) {
    return {
      score: 0,
      verdict: 'DISQUALIFIED',
      disqualified: true,
      breakdown: { segment: 0, authority: 0, painTrigger: 0, budgetTimeline: 0 },
    };
  }

  const seg = normalizeFactor(segmentMatch);
  const auth = normalizeFactor(authorityMatch);
  const pain = normalizeFactor(painTriggerVerified);
  const budget = normalizeFactor(budgetTimelineFit);

  const segmentPts = Math.round(seg * 25);
  const authorityPts = Math.round(auth * 25);
  const painPts = Math.round(pain * 30);
  const budgetPts = Math.round(budget * 20);
  const score = Math.min(100, Math.max(0, segmentPts + authorityPts + painPts + budgetPts));
  const verdict = score >= 70 ? 'QUALIFIED' : score >= 50 ? 'BORDERLINE' : 'DISQUALIFIED';

  return {
    score,
    verdict,
    disqualified: false,
    breakdown: {
      segment: segmentPts,
      authority: authorityPts,
      painTrigger: painPts,
      budgetTimeline: budgetPts,
    },
  };
}

function detectSpamPatterns(text, options = {}) {
  const raw = String(text == null ? '' : text);
  const flags = [];
  const words = raw.trim() ? raw.trim().split(/\s+/) : [];
  const wordCount = words.length;
  const maxColdWords = Number(options.maxColdWords) > 0 ? Number(options.maxColdWords) : 250;
  const checkLength = options.isColdFirstTouch !== false;

  const hasMergeToken =
    /\{\{\s*(?:first_name|last_name|company|company_name|title|role)\s*\}\}/i.test(raw) ||
    /\[(?:FIRST[_\s]NAME|COMPANY[_\s]NAME)\]/i.test(raw);
  const hasGenericOpener =
    /\b(?:hope this (?:email |note )?finds you well|i hope you(?:'re| are) doing well|reaching out because i saw your profile|wanted to quickly introduce myself|touching base again)\b/i.test(
      raw
    );

  if (hasMergeToken) {
    flags.push(
      hasGenericOpener
        ? 'mass-blast-merge-token-with-generic-opener'
        : 'mass-blast-merge-token'
    );
  } else if (hasGenericOpener) {
    flags.push('generic-cold-opener');
  }

  if (/\b(?:just\s+)?bumping\s+this(?:\s+to\s+the\s+top(?:\s+of\s+your\s+inbox)?)?\b/i.test(raw)) {
    flags.push('inbox-bump-slop');
  }
  if (/\b(?:quick\s+\d+\s*(?:-|\s)?min(?:ute)?\s+(?:chat|call)\s+to\s+pick\s+your\s+brain|pick\s+your\s+brain)\b/i.test(raw)) {
    flags.push('pick-your-brain-filler');
  }
  if (
    /\b(?:final\s+attempt|last\s+attempt|closing\s+your\s+file|circling\s+back\s+for\s+the\s+\d+(?:st|nd|rd|th)\s+time|act\s+now\s+before|limited\s+spots\s+left\s+today)\b/i.test(
      raw
    )
  ) {
    flags.push('manufactured-urgency');
  }
  if (checkLength && wordCount > maxColdWords) {
    flags.push(`excessive-cold-length:${wordCount}-words`);
  }

  return {
    isSpam: flags.length > 0,
    flags,
    wordCount,
    severity: flags.length > 0 ? 'critical' : 'clean',
  };
}

function significantTokens(text) {
  return String(text || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((tok) => tok.length >= 4 && !STOP_WORDS.has(tok));
}

function detectRoadmapOverpromise(text, ledger = {}) {
  const raw = String(text == null ? '' : text);
  const lower = raw.toLowerCase();
  const roadmapItems = Array.isArray(ledger && ledger.roadmapDoNotPromise)
    ? ledger.roadmapDoNotPromise
    : [];

  const matchedRoadmapItems = [];
  const promisePhrases = [];
  const violations = [];

  for (const re of PROMISE_PHRASE_PATTERNS) {
    const m = raw.match(re);
    if (m) promisePhrases.push(m[0]);
  }

  const hasDisclaimer = DISCLAIMER_PATTERNS.some((re) => re.test(raw));

  for (const item of roadmapItems) {
    const itemStr = String(item || '').trim();
    if (!itemStr) continue;
    const itemLower = itemStr.toLowerCase();
    let matched = lower.includes(itemLower);
    if (!matched) {
      const toks = significantTokens(itemStr);
      if (toks.length >= 2) {
        const hits = toks.filter((t) => lower.includes(t));
        const ratio = hits.length / toks.length;
        if (hits.length >= 2 && ratio >= 0.5) {
          matched = true;
        }
      }
    }
    if (matched) {
      matchedRoadmapItems.push(itemStr);
      if (promisePhrases.length > 0 || !hasDisclaimer) {
        violations.push(
          `Unshipped roadmap item promised or referenced without disclaimer: "${itemStr}"${promisePhrases.length > 0 ? ` (${promisePhrases.join(', ')})` : ''}`
        );
      }
    }
  }

  if (
    matchedRoadmapItems.length === 0 &&
    promisePhrases.length > 0 &&
    /\b(?:roadmap|unshipped|upcoming|future\s+feature|next\s+quarter)\b/i.test(raw)
  ) {
    violations.push(
      `Promise phrase (${promisePhrases.join(', ')}) paired with unshipped/roadmap commitment`
    );
  }

  return {
    overpromised: violations.length > 0,
    violations,
    matchedRoadmapItems,
    promisePhrases,
  };
}

function validateStageTransition(deal = {}, nextStage) {
  const toStage = String(nextStage || '').trim().toLowerCase();
  const fromStage = String((deal && deal.stage) || 'lead').trim().toLowerCase();
  const reasons = [];

  if (!DEAL_STAGES.includes(toStage)) {
    reasons.push(`Invalid deal stage "${nextStage}". Allowed: ${DEAL_STAGES.join(', ')}`);
    return { allowed: false, fromStage, toStage, reasons };
  }

  if (toStage === 'closed_lost' || toStage === 'lead') {
    return { allowed: true, fromStage, toStage, reasons: [] };
  }

  if (GATED_STAGES.includes(toStage)) {
    const score = Number(deal && deal.icpScore);
    if (!Number.isFinite(score) || score < 50) {
      reasons.push(`Pipeline-Truth blocked: icpScore (${Number.isFinite(score) ? score : 'missing'}) is below 50`);
    }
    const exitCriteria = String((deal && deal.verifiedExitCriteria) || '').trim();
    if (!exitCriteria) {
      reasons.push(`Pipeline-Truth blocked: verifiedExitCriteria is required before advancing to "${toStage}"`);
    }
  }

  if (['proposal', 'negotiation', 'closed_won'].includes(toStage)) {
    const redlineStatus = String((deal && deal.redlinePreflightStatus) || '').trim().toLowerCase();
    if (redlineStatus === 'blocked') {
      reasons.push(`Pipeline-Truth blocked: RedLine pre-flight status is "blocked" for "${toStage}"`);
    }
  }

  return {
    allowed: reasons.length === 0,
    fromStage,
    toStage,
    reasons,
  };
}

function readCrewPeerStores(root = process.cwd()) {
  const resolvedRoot = path.resolve(root || process.cwd());
  const peers = {};
  for (const [personaId, fileName] of Object.entries(CREW_STORE_FILES)) {
    const fullPath = path.join(resolvedRoot, fileName);
    try {
      const raw = readBoundedFileIfExistsNoFollow(fullPath, DEFAULT_MAX_CONFIG_BYTES, fileName);
      if (raw === null) continue;
      const parsed = JSON.parse(raw);
      if (isPlainObject(parsed)) {
        peers[personaId] = parsed;
      }
    } catch {
      // Ignore unreadable, symlinked, oversized, or malformed peer store
    }
  }
  return peers;
}

function validateStorytellerAlignment(draftText, peerStores = {}) {
  const text = String(draftText == null ? '' : draftText);
  const lower = text.toLowerCase();
  const st =
    (peerStores && peerStores.storyteller && typeof peerStores.storyteller === 'object'
      ? peerStores.storyteller
      : peerStores && (peerStores.positioning || peerStores.proofPoints || peerStores.forbiddenClaims)
        ? peerStores
        : {}) || {};

  const proofPoints = Array.isArray(st.proofPoints) ? st.proofPoints : [];
  const forbiddenClaims = Array.isArray(st.forbiddenClaims) ? st.forbiddenClaims : [];
  const positioningItems = Array.isArray(st.positioning)
    ? st.positioning
    : typeof st.positioning === 'string' && st.positioning.trim()
      ? [st.positioning]
      : st.positioning && typeof st.positioning === 'object'
        ? Object.values(st.positioning).filter((v) => typeof v === 'string')
        : [];

  const matchedProofs = [];
  const violations = [];

  for (const claim of forbiddenClaims) {
    const claimStr = String(claim || '').trim();
    if (!claimStr) continue;
    const claimLower = claimStr.toLowerCase();
    const toks = significantTokens(claimStr);
    const hit =
      lower.includes(claimLower) ||
      (toks.length >= 2 && toks.every((t) => lower.includes(t)));
    if (hit) {
      violations.push(`StoryTeller forbidden claim violated: "${claimStr}"`);
    }
  }

  for (const proof of proofPoints) {
    const proofStr = String(proof || '').trim();
    if (!proofStr) continue;
    const proofLower = proofStr.toLowerCase();
    const toks = significantTokens(proofStr);
    const hits = toks.filter((t) => lower.includes(t));
    if (lower.includes(proofLower) || (toks.length > 0 && hits.length >= Math.min(2, toks.length))) {
      matchedProofs.push(proofStr);
    }
  }

  let positioningMatched = positioningItems.length === 0;
  for (const pos of positioningItems) {
    const posStr = String(pos || '').trim();
    if (!posStr) continue;
    const toks = significantTokens(posStr);
    const hits = toks.filter((t) => lower.includes(t));
    if (lower.includes(posStr.toLowerCase()) || (toks.length > 0 && hits.length >= Math.min(2, toks.length))) {
      positioningMatched = true;
      break;
    }
  }

  if (
    violations.length === 0 &&
    (proofPoints.length > 0 || positioningItems.length > 0) &&
    matchedProofs.length === 0 &&
    !positioningMatched
  ) {
    violations.push('StoryTeller positioning drift: draft matches zero approved proof points or positioning anchors');
  }

  return {
    aligned: violations.length === 0,
    matchedProofs,
    violations,
    positioningMatched,
  };
}

function validateRedlinePreflight(proposalOrDeal, peerStores = {}) {
  const rl =
    (peerStores && peerStores.redline && typeof peerStores.redline === 'object'
      ? peerStores.redline
      : peerStores &&
          (peerStores.approvedClaims ||
            peerStores.blockedClaims ||
            peerStores.requiredClauses ||
            peerStores.compliancePosture)
        ? peerStores
        : {}) || {};

  const isObj = proposalOrDeal && typeof proposalOrDeal === 'object';
  const text = isObj
    ? [
        proposalOrDeal.proposalText,
        proposalOrDeal.text,
        proposalOrDeal.summary,
        proposalOrDeal.nextAction,
        proposalOrDeal.painTrigger,
        ...(Array.isArray(proposalOrDeal.complianceClaims) ? proposalOrDeal.complianceClaims : []),
        ...(Array.isArray(proposalOrDeal.riskFlags) ? proposalOrDeal.riskFlags : []),
      ]
        .filter(Boolean)
        .join('\n')
    : String(proposalOrDeal == null ? '' : proposalOrDeal);

  const lower = text.toLowerCase();
  const approvedClaims = Array.isArray(rl.approvedClaims) ? rl.approvedClaims : [];
  const verifiedCerts = Array.isArray(rl.verifiedCertifications) ? rl.verifiedCertifications : [];
  const blockedClaims = Array.isArray(rl.blockedClaims) ? rl.blockedClaims : [];
  const requiredClauses = Array.isArray(rl.requiredClauses) ? rl.requiredClauses : [];
  const verifiedPool = [...approvedClaims, ...verifiedCerts].map((c) => String(c || '').toLowerCase());

  const violations = [];
  const missingClauses = [];
  let hardBlocked = false;

  // INV-DC-10 Hard Copy Lock: block unverified certification claims unless explicitly verified in .redline.json
  CERTIFICATION_CLAIM_RE.lastIndex = 0;
  let certMatch;
  while ((certMatch = CERTIFICATION_CLAIM_RE.exec(text)) !== null) {
    const rawClaim = certMatch[1];
    const claimLower = rawClaim.toLowerCase();
    const prefixStart = Math.max(0, certMatch.index - 24);
    const contextBefore = text.slice(prefixStart, certMatch.index).toLowerCase();
    const isNegated = /\b(?:not|no|never|without|avoid|cannot claim|don't claim)(?<!\s)\s+$/.test(contextBefore);
    if (isNegated) continue;

    const isVerified = verifiedPool.some(
      (verified) => verified && (verified.includes(claimLower) || claimLower.includes(verified))
    );
    if (!isVerified) {
      hardBlocked = true;
      violations.push(
        `INV-DC-10 Hard Copy Lock blocked unverified certification claim "${rawClaim}". Use "${HARD_COPY_LOCK_RECOMMENDATION}" unless verified in .redline.json.`
      );
    }
  }

  for (const blocked of blockedClaims) {
    const blockedStr = String(blocked || '').trim();
    if (!blockedStr) continue;
    if (lower.includes(blockedStr.toLowerCase())) {
      hardBlocked = true;
      violations.push(`RedLine blocked claim detected: "${blockedStr}"`);
    }
  }

  const checkClauses =
    (!isObj && text.trim().length > 0) ||
    Boolean(isObj && (proposalOrDeal.proposalText || proposalOrDeal.text));
  if (checkClauses) {
    for (const clause of requiredClauses) {
      const clauseStr = String(clause || '').trim();
      if (!clauseStr) continue;
      const toks = significantTokens(clauseStr);
      const present =
        lower.includes(clauseStr.toLowerCase()) ||
        (toks.length > 0 && toks.filter((t) => lower.includes(t)).length >= Math.min(2, toks.length));
      if (!present) {
        missingClauses.push(clauseStr);
      }
    }
  }

  const status = isObj ? String(proposalOrDeal.redlinePreflightStatus || '').trim().toLowerCase() : '';
  const pendingReview = status === 'pending-review' || status === 'pending' || status === 'blocked';
  if (status === 'blocked') {
    hardBlocked = true;
    violations.push('RedLine pre-flight status is explicitly "blocked"');
  }

  return {
    passed: violations.length === 0 && !pendingReview && missingClauses.length === 0,
    hardBlocked,
    pendingReview,
    violations,
    missingClauses,
    compliancePosture: rl.compliancePosture || HARD_COPY_LOCK_RECOMMENDATION,
    recommendedCopy: HARD_COPY_LOCK_RECOMMENDATION,
  };
}

function validateMeasureUpMarginFloor(deal = {}, peerStores = {}) {
  const mu =
    (peerStores && peerStores.measureup && typeof peerStores.measureup === 'object'
      ? peerStores.measureup
      : peerStores &&
          (peerStores.maxDiscountPct !== undefined || peerStores.minGrossMarginPct !== undefined)
        ? peerStores
        : {}) || {};

  const maxDiscountPct =
    mu.maxDiscountPct !== undefined && Number.isFinite(Number(mu.maxDiscountPct))
      ? Number(mu.maxDiscountPct)
      : 20;
  const minGrossMarginPct =
    mu.minGrossMarginPct !== undefined && Number.isFinite(Number(mu.minGrossMarginPct))
      ? Number(mu.minGrossMarginPct)
      : 70;
  const baseGrossMarginPct =
    mu.baseGrossMarginPct !== undefined && Number.isFinite(Number(mu.baseGrossMarginPct))
      ? Number(mu.baseGrossMarginPct)
      : 85;
  const minPilotAcvUsd =
    mu.minPilotAcvUsd !== undefined && Number.isFinite(Number(mu.minPilotAcvUsd))
      ? Number(mu.minPilotAcvUsd)
      : 0;

  const discountPct = Number.isFinite(Number(deal && deal.discountPct)) ? Number(deal.discountPct) : 0;
  const estimatedAcvUsd = Number.isFinite(Number(deal && deal.estimatedAcvUsd))
    ? Number(deal.estimatedAcvUsd)
    : null;

  let effectiveGrossMarginPct;
  if (deal && deal.grossMarginPct !== undefined && Number.isFinite(Number(deal.grossMarginPct))) {
    effectiveGrossMarginPct = Number(deal.grossMarginPct);
  } else if (discountPct >= 100) {
    effectiveGrossMarginPct = 0;
  } else {
    const cogsPct = 100 - baseGrossMarginPct;
    effectiveGrossMarginPct = Math.round((100 - cogsPct / (1 - discountPct / 100)) * 100) / 100;
  }

  const violations = [];
  if (discountPct > maxDiscountPct) {
    violations.push(
      `MeasureUp margin floor breached: discountPct (${discountPct}%) exceeds maxDiscountPct (${maxDiscountPct}%)`
    );
  }
  if (effectiveGrossMarginPct < minGrossMarginPct) {
    violations.push(
      `MeasureUp margin floor breached: effective gross margin (${effectiveGrossMarginPct}%) is below minGrossMarginPct (${minGrossMarginPct}%)`
    );
  }
  if (minPilotAcvUsd > 0 && estimatedAcvUsd !== null && estimatedAcvUsd < minPilotAcvUsd) {
    violations.push(
      `MeasureUp pilot floor breached: estimatedAcvUsd ($${estimatedAcvUsd}) is below minPilotAcvUsd ($${minPilotAcvUsd})`
    );
  }

  return {
    passed: violations.length === 0,
    violations,
    discountPct,
    maxDiscountPct,
    effectiveGrossMarginPct,
    minGrossMarginPct,
  };
}

function buildUserChampHandoff(deal = {}, ledger = {}) {
  const roadmapList = Array.isArray(ledger && ledger.roadmapDoNotPromise)
    ? ledger.roadmapDoNotPromise.map((r) => String(r || '').trim()).filter(Boolean)
    : [];
  const shippedPool = Array.isArray(ledger && ledger.shippedCapabilities)
    ? ledger.shippedCapabilities.map((s) => scrubSensitiveText(s)).filter(Boolean)
    : [];

  const candidateItems = Array.isArray(deal && deal.deliverables) && deal.deliverables.length > 0
    ? deal.deliverables
    : shippedPool;

  const shippedScope = [];
  const excludedRoadmapItems = [];

  for (const item of candidateItems) {
    const clean = scrubSensitiveText(item);
    if (!clean) continue;
    const check = detectRoadmapOverpromise(clean, { roadmapDoNotPromise: roadmapList });
    if (check.matchedRoadmapItems.length > 0) {
      excludedRoadmapItems.push(clean);
    } else {
      shippedScope.push(clean);
    }
  }

  const dealId = scrubSensitiveText((deal && deal.id) || 'DEAL-00');
  const accountSlug = scrubSensitiveText((deal && deal.accountSlug) || 'acct-unknown');
  const segment = scrubSensitiveText((deal && deal.segment) || 'B2B');
  const verifiedExitCriteria = scrubSensitiveText((deal && deal.verifiedExitCriteria) || '');
  const estimatedAcvUsd = Number.isFinite(Number(deal && deal.estimatedAcvUsd))
    ? Number(deal.estimatedAcvUsd)
    : 0;
  const discountPct = Number.isFinite(Number(deal && deal.discountPct))
    ? Number(deal.discountPct)
    : 0;

  const syncEnvelope = formatCrewSyncEnvelope({
    id: `SYNC-${dealId}`,
    to: ['userchamp', 'measureup'],
    kind: 'handoff',
    vv: '1.0',
    topic: `Closed-Won Shipped-Truth Onboarding (${accountSlug})`,
    impact: `Verified shipped-only scope (${shippedScope.length} capabilities, 0 roadmap promises), $${estimatedAcvUsd} ACV at ${discountPct}% discount.`,
    action: `UserChamp initialize onboarding from verified exit criteria (${verifiedExitCriteria || 'confirm pilot kickoff'}); MeasureUp track conversion cohort.`,
  });

  return {
    from: 'dealmaker',
    to: 'userchamp',
    persona: 'Quota Quincy',
    dealId,
    accountSlug,
    segment,
    stage: scrubSensitiveText((deal && deal.stage) || 'closed_won'),
    verifiedExitCriteria,
    shippedScope,
    excludedRoadmapItems,
    estimatedAcvUsd,
    discountPct,
    redlinePreflightStatus: scrubSensitiveText((deal && deal.redlinePreflightStatus) || 'verified'),
    syncEnvelope,
  };
}

function readVibesSummary(root = process.cwd()) {
  const resolvedRoot = path.resolve(root || process.cwd());
  const auditDir = path.join(resolvedRoot, '.ai-audit');
  const manifestPath = path.join(auditDir, 'manifest.json');
  const annotationsPath = path.join(auditDir, 'annotations.jsonl');
  const attestationsDir = path.join(auditDir, 'attestations');

  const manifestPresent = fs.existsSync(manifestPath);
  const annotationsPresent = fs.existsSync(annotationsPath);
  const present = fs.existsSync(auditDir) && (manifestPresent || annotationsPresent);

  if (!present) {
    return {
      present: false,
      manifestPresent: false,
      attestationsCount: 0,
      annotationsCount: 0,
      latestPrismRisk: null,
      readOnly: true,
    };
  }

  let attestationsCount = 0;
  let latestPrismRisk = null;

  if (manifestPresent) {
    try {
      const rawManifest = readBoundedFileIfExistsNoFollow(
        manifestPath,
        DEFAULT_MAX_CONFIG_BYTES,
        'VIBES manifest'
      );
      if (rawManifest !== null) {
        const manifest = JSON.parse(rawManifest);
        if (isPlainObject(manifest)) {
          if (Array.isArray(manifest.attestations)) {
            attestationsCount = manifest.attestations.length;
          } else if (Number.isFinite(Number(manifest.attestationsCount))) {
            attestationsCount = Number(manifest.attestationsCount);
          }
          if (manifest.latestPrismRisk !== undefined) {
            latestPrismRisk = manifest.latestPrismRisk;
          }
        }
      }
    } catch {
      // Malformed or unsafe manifest; remain read-only and graceful
    }
  }

  if (attestationsCount === 0 && fs.existsSync(attestationsDir)) {
    try {
      attestationsCount = fs
        .readdirSync(attestationsDir)
        .filter((f) => !f.startsWith('.')).length;
    } catch {
      // Ignore
    }
  }

  let annotationsCount = 0;
  if (annotationsPresent) {
    try {
      const rawAnnotations = readBoundedFileIfExistsNoFollow(
        annotationsPath,
        2 * 1024 * 1024,
        'VIBES annotations'
      );
      const lines = rawAnnotations
        ? rawAnnotations.split(/\r?\n/).filter((l) => l.trim())
        : [];
      for (const line of lines) {
        try {
          const entry = JSON.parse(line);
          annotationsCount += 1;
          const risk =
            entry.prismRisk !== undefined
              ? entry.prismRisk
              : entry.prism_risk !== undefined
                ? entry.prism_risk
                : entry.risk !== undefined
                  ? entry.risk
                  : entry.riskLevel !== undefined
                    ? entry.riskLevel
                    : null;
          if (risk !== null && risk !== undefined) {
            latestPrismRisk = risk;
          }
        } catch {
          // Skip malformed annotation line
        }
      }
    } catch {
      // Ignore
    }
  }

  return {
    present: true,
    manifestPresent,
    attestationsCount,
    annotationsCount,
    latestPrismRisk,
    readOnly: true,
  };
}

function defaultLedger() {
  return {
    shared: true,
    persona: 'quincy',
    themePosture: 'dual-adaptive',
    compartment: 'commercial',
    enclaveId: null,
    teamSlug: 'default',
    externalSendPolicy: 'confirm-always',
    icpDefinition: {
      targetSegments: [],
      buyerRoles: [],
      requiredPainTriggers: [],
      disqualifiers: [],
    },
    shippedCapabilities: [],
    roadmapDoNotPromise: [],
    deals: [],
    objectionPlaybook: [],
  };
}

function sanitizeStringArray(arr, maxItems = 64) {
  if (!Array.isArray(arr)) return [];
  const seen = new Set();
  const out = [];
  for (const item of arr) {
    const clean = scrubSensitiveText(item);
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
    if (out.length >= maxItems) break;
  }
  return out;
}

function sanitizeDeal(rawDeal, idx = 0) {
  const d = rawDeal && typeof rawDeal === 'object' ? rawDeal : {};
  const stage = String(d.stage || 'lead').trim().toLowerCase();
  const safeStage = DEAL_STAGES.includes(stage) ? stage : 'lead';
  const extStatusRaw = String(d.externalMessageStatus || 'draft-only').trim().toLowerCase();
  const allowedExt = ['draft-only', 'pending-confirm', 'confirmed', 'sent'];
  const externalMessageStatus = allowedExt.includes(extStatusRaw) ? extStatusRaw : 'draft-only';

  return {
    id: scrubSensitiveText(d.id || `DEAL-${String(idx + 1).padStart(2, '0')}`).slice(0, 48),
    accountSlug: scrubSensitiveText(d.accountSlug || `acct-${idx + 1}`).slice(0, 64),
    segment: scrubSensitiveText(d.segment || ''),
    stage: safeStage,
    icpScore: Math.min(100, Math.max(0, Math.round(Number(d.icpScore) || 0))),
    painTrigger: scrubSensitiveText(d.painTrigger || ''),
    verifiedExitCriteria: scrubSensitiveText(d.verifiedExitCriteria || ''),
    nextAction: scrubSensitiveText(d.nextAction || ''),
    externalMessageStatus,
    storytellerAligned: Boolean(d.storytellerAligned),
    redlinePreflightStatus: scrubSensitiveText(d.redlinePreflightStatus || 'pending-review'),
    estimatedAcvUsd: Math.max(0, Math.round(Number(d.estimatedAcvUsd) || 0)),
    discountPct: Math.min(100, Math.max(0, Number(d.discountPct) || 0)),
    winProbabilityPct: Math.min(100, Math.max(0, Math.round(Number(d.winProbabilityPct) || 0))),
    riskFlags: sanitizeStringArray(d.riskFlags, 16),
  };
}

function sanitizeObjection(rawObj, idx = 0) {
  const o = rawObj && typeof rawObj === 'object' ? rawObj : {};
  return {
    id: scrubSensitiveText(o.id || `OBJ-${String(idx + 1).padStart(2, '0')}`).slice(0, 48),
    objection: scrubSensitiveText(o.objection || ''),
    truthfulCounter: scrubSensitiveText(o.truthfulCounter || ''),
    proofSource: scrubSensitiveText(o.proofSource || ''),
  };
}

function sanitizeLedger(cfg = {}) {
  const base = defaultLedger();
  const src = cfg && typeof cfg === 'object' ? cfg : {};
  const persona = String(src.persona || base.persona).trim().toLowerCase() === 'quinn' ? 'quinn' : 'quincy';
  const rawComp = String(src.compartment || 'commercial').trim().toLowerCase();
  const compartment = ALLOWED_COMPARTMENTS.includes(rawComp) ? rawComp : 'commercial';
  const icp = src.icpDefinition && typeof src.icpDefinition === 'object' ? src.icpDefinition : {};

  return {
    shared: src.shared !== undefined ? Boolean(src.shared) : true,
    persona,
    themePosture: 'dual-adaptive',
    compartment,
    enclaveId: src.enclaveId ? scrubSensitiveText(src.enclaveId).slice(0, 64) : null,
    teamSlug: scrubSensitiveText(src.teamSlug || 'default').slice(0, 64) || 'default',
    externalSendPolicy: 'confirm-always',
    icpDefinition: {
      targetSegments: sanitizeStringArray(icp.targetSegments, 32),
      buyerRoles: sanitizeStringArray(icp.buyerRoles, 32),
      requiredPainTriggers: sanitizeStringArray(icp.requiredPainTriggers, 32),
      disqualifiers: sanitizeStringArray(icp.disqualifiers, 32),
    },
    shippedCapabilities: sanitizeStringArray(src.shippedCapabilities, 64),
    roadmapDoNotPromise: sanitizeStringArray(src.roadmapDoNotPromise, 64),
    deals: Array.isArray(src.deals) ? src.deals.map((d, i) => sanitizeDeal(d, i)) : [],
    objectionPlaybook: Array.isArray(src.objectionPlaybook)
      ? src.objectionPlaybook.map((o, i) => sanitizeObjection(o, i))
      : [],
  };
}

function checkDealmakerJson(rawText, options = {}) {
  const text = String(rawText == null ? '' : rawText);
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return `.dealmaker.json is not valid JSON: ${err.message}`;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return '.dealmaker.json must be a JSON object';
  }
  const violation = findSensitiveViolation(text);
  if (violation) {
    return `.dealmaker.json censorship violation (${violation}): secrets, prospect PII, emails, phones, URLs, IPs, internal hostnames, and local paths are strictly forbidden`;
  }
  if (UNTRUSTED_PAYLOAD_RE.test(text)) {
    return '.dealmaker.json blocked: raw untrusted boundary wrappers cannot be persisted into the deal ledger';
  }
  if (
    parsed.externalSendPolicy &&
    String(parsed.externalSendPolicy).toLowerCase() !== 'confirm-always'
  ) {
    return '.dealmaker.json blocked: externalSendPolicy must remain "confirm-always"';
  }
  const compartment = String(parsed.compartment || 'commercial').toLowerCase();
  if (!ALLOWED_COMPARTMENTS.includes(compartment)) {
    return `.dealmaker.json blocked: invalid compartment "${parsed.compartment}"`;
  }
  if (compartment === 'commercial' && parsed.enclaveId) {
    return '.dealmaker.json blocked: Hard Compliance Compartment Wall forbids enclaveId on a commercial ledger';
  }
  if (options.requireConfirmedExternal !== false && Array.isArray(parsed.deals)) {
    const env = options.env || process.env;
    const confirmed = String(env.DEALMAKER_EXTERNAL_CONFIRMED || '') === '1';
    if (!confirmed) {
      const sentDeal = parsed.deals.find(
        (d) => d && String(d.externalMessageStatus || '').toLowerCase() === 'sent'
      );
      if (sentDeal) {
        return `.dealmaker.json blocked: deal "${sentDeal.id || 'unknown'}" cannot set externalMessageStatus="sent" without DEALMAKER_EXTERNAL_CONFIRMED=1`;
      }
    }
  }
  return null;
}

function checkCrewStoreJson(rawText, fileName = '.dealmaker.json', options = {}) {
  const base = path.basename(String(fileName || ''));
  if (base === '.dealmaker.json') {
    return checkDealmakerJson(rawText, options);
  }
  const text = String(rawText == null ? '' : rawText);
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return `${base} must be a JSON object`;
    }
  } catch (err) {
    return `${base} is not valid JSON: ${err.message}`;
  }
  const violation = findSensitiveViolation(text);
  if (violation) {
    return `${base} censorship violation (${violation}): secrets, PII, URLs, IPs, internal hostnames, and local paths are strictly forbidden in Crew stores`;
  }
  return null;
}

function localLedgerFile(root = process.cwd(), env = process.env) {
  const resolved = path.resolve(root || process.cwd());
  const rawName = path
    .basename(resolved)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+/, '')
    .replace(/(?<!-)-+$/, '') || 'repo';
  const hash = createHash('sha256').update(resolved).digest('hex').slice(0, 12);
  return path.join(crewConfigDir(env), 'projects', 'dealmaker', `${rawName}-${hash}.json`);
}

function sharedLedgerFile(root = process.cwd()) {
  return path.join(path.resolve(root || process.cwd()), '.dealmaker.json');
}

function updateGitInfoExclude(root, shouldExclude) {
  const resolved = path.resolve(root || process.cwd());
  const gitDir = path.join(resolved, '.git');
  let actualGitDir = gitDir;
  try {
    const stat = fs.lstatSync(gitDir);
    if (stat.isSymbolicLink()) return;
    if (stat.isFile()) {
      const rawGitFile = readBoundedFileIfExistsNoFollow(gitDir, 8192, '.git file');
      const ptr = rawGitFile ? rawGitFile.match(/^gitdir:\s*(.+)$/m) : null;
      if (ptr) actualGitDir = path.resolve(resolved, ptr[1].trim());
    } else if (!stat.isDirectory()) {
      return;
    }
    const actualStat = assertNotSymlinkIfExists(actualGitDir, '.git dir');
    if (!actualStat || !actualStat.isDirectory()) return;
  } catch {
    return;
  }

  const infoDir = path.join(actualGitDir, 'info');
  const excludePath = path.join(infoDir, 'exclude');
  try {
    assertNotSymlinkIfExists(infoDir, '.git/info');
    assertNotSymlinkIfExists(excludePath, '.git/info/exclude');
  } catch {
    return;
  }

  let lines = [];
  try {
    const rawExclude = readBoundedFileIfExistsNoFollow(
      excludePath,
      DEFAULT_MAX_CONFIG_BYTES,
      '.git/info/exclude'
    );
    if (rawExclude !== null) {
      lines = rawExclude.replace(/\r\n/g, '\n').split('\n');
    }
  } catch {
    lines = [];
  }

  const entry = '.dealmaker.json';
  const filtered = lines.filter((l) => l.trim() !== entry);
  if (shouldExclude) {
    while (filtered.length > 0 && filtered[filtered.length - 1] === '') {
      filtered.pop();
    }
    filtered.push(entry);
  }
  const content = filtered.length > 0 ? `${filtered.join('\n').replace(/(?<!\n)\n+$/, '')}\n` : '';
  writeFileAtomic(excludePath, content, {
    mode: 0o644,
    ensureDir: true,
    label: '.git/info/exclude',
  });
}

function readLedger(root = process.cwd(), env = process.env) {
  const sharedPath = sharedLedgerFile(root);
  const localPath = localLedgerFile(root, env);

  try {
    const rawShared = readBoundedFileIfExistsNoFollow(
      sharedPath,
      DEFAULT_MAX_CONFIG_BYTES,
      '.dealmaker.json'
    );
    if (rawShared !== null) {
      const parsed = JSON.parse(rawShared);
      if (isPlainObject(parsed)) {
        return sanitizeLedger(Object.assign({}, parsed, { shared: parsed.shared !== false }));
      }
    }
  } catch {
    // Fall through to local/default
  }

  try {
    const rawLocal = readBoundedFileIfExistsNoFollow(
      localPath,
      DEFAULT_MAX_CONFIG_BYTES,
      'local deal ledger'
    );
    if (rawLocal !== null) {
      const parsed = JSON.parse(rawLocal);
      if (isPlainObject(parsed)) {
        return sanitizeLedger(Object.assign({}, parsed, { shared: false }));
      }
    }
  } catch {
    // Fall through to default
  }

  return defaultLedger();
}

function writeLedger(root = process.cwd(), patch = {}, env = process.env) {
  const existing = readLedger(root, env);
  const merged = Object.assign({}, existing, patch || {});
  if (patch && patch.icpDefinition && typeof patch.icpDefinition === 'object') {
    merged.icpDefinition = Object.assign({}, existing.icpDefinition, patch.icpDefinition);
  }
  const next = sanitizeLedger(merged);
  const serialized = `${JSON.stringify(next, null, 2)}\n`;
  const checkErr = checkDealmakerJson(serialized, { env, requireConfirmedExternal: false });
  if (checkErr) {
    throw new Error(checkErr);
  }

  const sharedPath = sharedLedgerFile(root);
  const localPath = localLedgerFile(root, env);

  if (next.shared === false) {
    writeAtomic(localPath, serialized, 0o600);
    if (fs.existsSync(sharedPath)) {
      try {
        fs.unlinkSync(sharedPath);
      } catch {
        // Ignore
      }
    }
    updateGitInfoExclude(root, true);
    return { filePath: localPath, shared: false, ledger: next };
  }

  writeAtomic(sharedPath, serialized, 0o644);
  if (fs.existsSync(localPath)) {
    try {
      fs.unlinkSync(localPath);
    } catch {
      // Ignore
    }
  }
  updateGitInfoExclude(root, false);
  return { filePath: sharedPath, shared: true, ledger: next };
}

function appendRainmakerInbox(root = process.cwd(), proposal = {}) {
  const resolvedRoot = path.resolve(root || process.cwd());
  const inboxPath = path.join(resolvedRoot, '.rainmaker-inbox.jsonl');
  const raw = typeof proposal === 'string' ? { summary: proposal } : Object.assign({}, proposal || {});

  const rawKind = String(raw.kind || 'prospect-gap').trim().toLowerCase();
  const kind = INBOX_KINDS.includes(rawKind) ? rawKind : 'prospect-gap';
  const summary = scrubSensitiveText(raw.summary || raw.title || raw.gap || '');
  if (!summary) {
    throw new Error('RainMaker inbox proposal requires a non-empty summary');
  }

  const record = {
    id: scrubSensitiveText(raw.id || `RM-DM-${Date.now().toString(36)}`).slice(0, 48),
    from: 'dealmaker',
    persona: 'Quota Quincy',
    kind,
    summary,
    accountSlug: raw.accountSlug ? scrubSensitiveText(raw.accountSlug).slice(0, 64) : undefined,
    segment: raw.segment ? scrubSensitiveText(raw.segment).slice(0, 96) : undefined,
    dealId: raw.dealId ? scrubSensitiveText(raw.dealId).slice(0, 48) : undefined,
    icpScore:
      raw.icpScore !== undefined && Number.isFinite(Number(raw.icpScore))
        ? Math.min(100, Math.max(0, Math.round(Number(raw.icpScore))))
        : undefined,
    evidence: raw.evidence ? scrubSensitiveText(raw.evidence).slice(0, 512) : undefined,
    createdAtIso: raw.createdAtIso ? String(raw.createdAtIso).trim() : new Date().toISOString(),
  };

  // Strip undefined keys for compact JSON
  for (const k of Object.keys(record)) {
    if (record[k] === undefined) delete record[k];
  }

  let line = JSON.stringify(record);
  if (Buffer.byteLength(`${line}\n`, 'utf8') >= MAX_JSONL_LINE_BYTES) {
    if (record.evidence) {
      record.evidence = record.evidence.slice(0, 200);
      line = JSON.stringify(record);
    }
    if (Buffer.byteLength(`${line}\n`, 'utf8') >= MAX_JSONL_LINE_BYTES && record.summary.length > 64) {
      const origSummary = record.summary;
      let lo = 64;
      let hi = origSummary.length;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        let cut = mid;
        if (cut > 0 && cut < origSummary.length) {
          const code = origSummary.charCodeAt(cut - 1);
          if (code >= 0xd800 && code <= 0xdbff) cut -= 1;
        }
        record.summary = `${origSummary.slice(0, cut)}...`;
        const candidateLine = JSON.stringify(record);
        if (Buffer.byteLength(`${candidateLine}\n`, 'utf8') < MAX_JSONL_LINE_BYTES) {
          lo = mid;
        } else {
          hi = mid - 1;
        }
      }
      let finalCut = lo;
      if (finalCut > 0 && finalCut < origSummary.length) {
        const code = origSummary.charCodeAt(finalCut - 1);
        if (code >= 0xd800 && code <= 0xdbff) finalCut -= 1;
      }
      record.summary = `${origSummary.slice(0, finalCut)}...`;
      line = JSON.stringify(record);
    }
  }

  if (line.includes('\r') || line.includes('\n')) {
    throw new Error('.rainmaker-inbox.jsonl record must be single-line LF-only');
  }
  const byteLen = Buffer.byteLength(`${line}\n`, 'utf8');
  if (byteLen >= MAX_JSONL_LINE_BYTES) {
    throw new Error(`.rainmaker-inbox.jsonl record (${byteLen} bytes) violates strict < 4096 byte cap`);
  }
  const sens = findSensitiveViolation(line);
  if (sens) {
    throw new Error(`.rainmaker-inbox.jsonl censorship violation (${sens})`);
  }

  appendLineNoFollow(inboxPath, `${line}\n`, {
    mode: 0o644,
    ensureDir: true,
    label: '.rainmaker-inbox.jsonl',
  });
  return record;
}

function formatLedgerContext(root = process.cwd(), env = process.env, options = {}) {
  const ledger = readLedger(root, env);
  const peers = readCrewPeerStores(root);
  const vibes = readVibesSummary(root);
  const budget = Math.min(Number(options.maxChars) || DIGEST_CHAR_BUDGET, DIGEST_CHAR_BUDGET);

  const scopeLabel = `${ledger.compartment}${ledger.enclaveId ? `:${ledger.enclaveId}` : ''}`;
  const activeDeals = ledger.deals.filter(
    (d) => d.stage !== 'closed_won' && d.stage !== 'closed_lost'
  );
  const missingExitCount = activeDeals.filter(
    (d) => GATED_STAGES.includes(d.stage) && !d.verifiedExitCriteria
  ).length;
  const peerNames = Object.keys(peers).filter((p) => p !== 'dealmaker');

  if (
    options.compactEmpty === true &&
    ledger.deals.length === 0 &&
    ledger.icpDefinition.targetSegments.length === 0 &&
    ledger.shippedCapabilities.length === 0 &&
    ledger.roadmapDoNotPromise.length === 0 &&
    ledger.objectionPlaybook.length === 0 &&
    peerNames.length === 0 &&
    !vibes.present
  ) {
    const compactLine = `DealMaker Digest [${ledger.persona} | ${scopeLabel} | ExtSend:${ledger.externalSendPolicy} | 0 deals]`;
    return compactLine.slice(0, budget);
  }

  const lines = [
    `DealMaker Digest [${ledger.persona} | ${scopeLabel} | ExtSend:${ledger.externalSendPolicy}]`,
    `ICP: ${ledger.icpDefinition.targetSegments.length} segments, ${ledger.icpDefinition.buyerRoles.length} buyer roles, ${ledger.icpDefinition.disqualifiers.length} disqualifiers`,
    `Truth: ${ledger.shippedCapabilities.length} shipped capabilities, ${ledger.roadmapDoNotPromise.length} do-not-promise items, ${ledger.objectionPlaybook.length} objection counters`,
    `Pipeline: ${ledger.deals.length} total (${activeDeals.length} active${missingExitCount > 0 ? `, ${missingExitCount} missing exit criteria` : ''})`,
  ];

  if (ledger.roadmapDoNotPromise.length > 0) {
    lines.push(`Do-Not-Promise: ${ledger.roadmapDoNotPromise.slice(0, 4).join(' | ')}`);
  }

  if (activeDeals.length > 0) {
    lines.push('Top Active Deals:');
    for (const d of activeDeals.slice(0, 3)) {
      const exitFlag = d.verifiedExitCriteria ? 'exit:verified' : 'exit:MISSING';
      lines.push(
        `- ${d.id} (${d.accountSlug}) stage=${d.stage} icp=${d.icpScore} send=${d.externalMessageStatus} ${exitFlag}`
      );
    }
  }

  const alignFlags = [
    peers.storyteller ? 'StoryTeller:present' : 'StoryTeller:none',
    peers.redline ? 'RedLine:present' : 'RedLine:none',
    peers.measureup ? 'MeasureUp:present' : 'MeasureUp:none',
    vibes.present ? `VIBES:ro(${vibes.attestationsCount} att)` : 'VIBES:none',
  ];
  lines.push(`Alignment: ${alignFlags.join(' · ')}`);

  if (options.isEnsembleLeader === true) {
    const installed = Array.isArray(options.installedPeers) && options.installedPeers.length > 0
      ? options.installedPeers
      : Object.keys(peers);
    if (installed.length > 0) {
      lines.push(`Crew Peers [active]: ${installed.join(', ')}`);
    }
  } else if (options.isEnsembleLeader === undefined && peerNames.length > 0) {
    lines.push(`Peer Stores: ${peerNames.join(', ')}`);
  }

  let digest = '';
  for (const line of lines) {
    const candidate = digest ? `${digest}\n${line}` : line;
    if (candidate.length > budget) break;
    digest = candidate;
  }
  digest = digest.slice(0, budget);

  if (options.includeMemory === true) {
    const mem = selectRelevantMemories({
      queryContext: options.queryContext || '',
      activeCompartment: ledger.compartment,
      enclaveId: ledger.enclaveId,
      teamSlug: ledger.teamSlug,
      env,
      maxChars: Math.min(Number(options.memoryMaxChars) || INJECTION_CHAR_BUDGET, INJECTION_CHAR_BUDGET),
    });
    if (mem && mem.text) {
      return `${digest}\n\n${mem.text}`;
    }
  }

  return digest;
}

function formatDealEnvelope(deal = {}) {
  const id = scrubSensitiveText(deal.id || 'DEAL-01');
  const stage = DEAL_STAGES.includes(String(deal.stage || '').toLowerCase())
    ? String(deal.stage).toLowerCase()
    : 'discovery';
  const score = Math.min(100, Math.max(0, Math.round(Number(deal.icpScore) || 0)));
  const extSend = scrubSensitiveText(deal.externalMessageStatus || deal.externalSend || 'draft-only');
  const verdict = score >= 70 ? 'QUALIFIED' : score >= 50 ? 'BORDERLINE' : 'DISQUALIFIED';
  const accountSlug = scrubSensitiveText(deal.accountSlug || 'acct-unspecified');
  const segment = scrubSensitiveText(deal.segment || 'B2B');
  const triggerAngle = scrubSensitiveText(
    deal.triggerAngle || deal.painTrigger || 'Verify concrete buying trigger before outreach'
  );
  const shippedCheck = scrubSensitiveText(
    deal.shippedTruthCheck ||
      `Shipped capabilities verified; StoryTeller=${deal.storytellerAligned ? 'aligned' : 'check-needed'}; RedLine=${deal.redlinePreflightStatus || 'pending-review'}`
  );
  const nextStep = scrubSensitiveText(deal.nextAction || 'Confirm buyer exit criteria');
  const exitCriteria = scrubSensitiveText(
    deal.verifiedExitCriteria || 'MISSING — confirm buyer-verified exit criteria before advancing'
  );
  const prob = Math.min(100, Math.max(0, Math.round(Number(deal.winProbabilityPct) || 0)));
  const postureNote = scrubSensitiveText(
    deal.outreachPosture || 'Personalized shipped-truth draft prepared'
  );
  const pipelineNote = scrubSensitiveText(
    deal.pipelineTruthNote ||
      (deal.verifiedExitCriteria
        ? `Verified exit criteria recorded (${exitCriteria}).`
        : 'Blocked from stage advancement until buyer-verified exit criteria are logged.')
  );

  return [
    `[DEALMAKER-DEAL id=${id} stage=${stage} icp_score=${score} external_send=${extSend}]`,
    `Account/Segment: ${accountSlug} (${segment})`,
    `Trigger & Value Angle: ${triggerAngle}`,
    `Shipped-Truth Check: ${shippedCheck}`,
    `Next Step & Exit Criteria: ${nextStep} -> Exit: ${exitCriteria}`,
    '',
    `ICP verdict: ${verdict} (${score}/100 — ${segment}).`,
    `Outreach / Deal posture: ${postureNote}; ExternalMessage status = ${extSend}.`,
    `Pipeline truth: ${stage} stage (${prob}% probability); ${pipelineNote}`,
  ].join('\n');
}

function formatPushbackEnvelope({
  id = 'PB-DM-01',
  severity,
  askChallenged,
  reason,
  recommendation,
  impactDelta,
  overrideNote,
} = {}) {
  const sev = String(severity || '').trim().toLowerCase();
  if (!PUSHBACK_SEVERITIES.includes(sev)) {
    throw new Error(
      `Invalid pushback severity "${severity}". Must be one of: ${PUSHBACK_SEVERITIES.join(', ')}`
    );
  }
  const cleanId = scrubSensitiveText(id || 'PB-DM-01').replace(/\s+/g, '-');
  const cleanAsk = scrubSensitiveText(askChallenged || 'Unspecified executive ask');
  const cleanReason = scrubSensitiveText(reason || 'Violates DealMaker 3 Gates');
  const cleanRec = scrubSensitiveText(recommendation || 'Adopt shipped-truth ICP-qualified approach');
  const cleanDelta = scrubSensitiveText(impactDelta || 'Protects sender reputation and pipeline truth');
  const cleanOverride = scrubSensitiveText(
    overrideNote ||
      (sev === 'hard-block'
        ? 'Not permitted on hard-block compliance or ExternalMessage confirmation gates.'
        : 'Confirm explicit scope narrow-down (ExternalMessage confirmation and compliance hard blocks remain enforced).')
  );

  return [
    `[CREW-PUSHBACK id=${cleanId} from=dealmaker severity=${sev}]`,
    `Executive Ask Challenged: ${cleanAsk}`,
    `Why the Crew Is Pushing Back: ${cleanReason}`,
    `Crew's Recommended Call: ${cleanRec}`,
    `Impact Delta: ${cleanDelta}`,
    'Options:',
    `1. (Recommended) Approve Crew's Call — ${cleanRec}`,
    `2. Executive Override — ${cleanOverride}`,
  ].join('\n');
}

function formatCrewSyncEnvelope({
  id = 'SYNC-DM-01',
  to = 'userchamp',
  kind = 'handoff',
  vv = '1.0',
  topic = '',
  impact = '',
  action = '',
} = {}) {
  const cleanKind = String(kind || 'handoff').trim().toLowerCase();
  const safeKind = SYNC_KINDS.includes(cleanKind) ? cleanKind : 'handoff';
  const cleanId = scrubSensitiveText(id || 'SYNC-DM-01').replace(/\s+/g, '-');
  const toList = Array.isArray(to) ? to.join(',') : String(to || 'userchamp');
  const cleanTo = scrubSensitiveText(toList).replace(/\s+/g, '');
  const cleanVv = scrubSensitiveText(String(vv !== undefined ? vv : '1.0')).replace(/\s+/g, '');

  return [
    `[CREW-SYNC id=${cleanId} from=dealmaker to=${cleanTo} kind=${safeKind} vv=${cleanVv}]`,
    `Topic: ${scrubSensitiveText(topic || 'DealMaker cross-crew update')}`,
    `Impact: ${scrubSensitiveText(impact || 'Shipped-truth commercial alignment recorded')}`,
    `Action: ${scrubSensitiveText(action || 'Review and confirm next cross-team handoff step')}`,
  ].join('\n');
}

module.exports = {
  DEAL_STAGES,
  GATED_STAGES,
  PUSHBACK_SEVERITIES,
  INBOX_KINDS,
  SYNC_KINDS,
  HARD_COPY_LOCK_RECOMMENDATION,
  SENSITIVE_PATTERNS,
  SENSITIVE_TEXT,
  stripInvisibleChars,
  normalizeUnicode,
  decodeJsonEscapes,
  decodeUrlPercent,
  extractBase64DecodedViews,
  buildInspectionViews,
  findSensitiveViolation,
  computeIcpScore,
  detectSpamPatterns,
  detectRoadmapOverpromise,
  validateStageTransition,
  readCrewPeerStores,
  validateStorytellerAlignment,
  validateRedlinePreflight,
  validateMeasureUpMarginFloor,
  buildUserChampHandoff,
  readVibesSummary,
  defaultLedger,
  sanitizeLedger,
  checkDealmakerJson,
  checkCrewStoreJson,
  localLedgerFile,
  sharedLedgerFile,
  readLedger,
  writeLedger,
  appendRainmakerInbox,
  formatLedgerContext,
  formatDealEnvelope,
  formatPushbackEnvelope,
  formatCrewSyncEnvelope,
};
