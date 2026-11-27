'use strict';
const _act = require('./activation');
// DealMaker (Quota Quinn) PreToolUse Gatekeeper Guard (hooks/guard.js).
// Enforces VIBES .ai-audit/ immutability, .crew.json executive policy write-protection,
// single-owner .dealmaker.json / sibling Crew store / .rainmaker-inbox.jsonl censorship & sizing,
// Anti-Memory-Poisoning & Hard Compliance Compartment Wall, ExternalMessage confirmation lock,
// hardcoded secret scanning, and paranoid Pipeline-Truth / unsafe-ops blocking.
// Zero external dependencies.

const path = require('path');
const {
  normalizeLevel,
  readLevel,
  readInput,
  emitDeny,
  recordGuardBlock,
  crewConfigDir,
  stateDir,
  defaultLevel,
} = require('./lib');
const {
  MAX_JSONL_LINE_BYTES,
  SAFE_SLUG_RE,
  UNTRUSTED_PAYLOAD_RE,
  checkMemoryWriteAuthority,
} = require('./memory');
const {
  findSensitiveViolation,
  checkDealmakerJson,
  buildInspectionViews,
} = require('./ledger');
const { getSiblingStoreFiles } = require('./ensemble');

const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

// Linear-time candidate matcher for any persona dot-store filename in Bash commands;
// matched filenames are checked dynamically against getSiblingStoreFiles('dealmaker', env).
const DOT_STORE_CANDIDATE_RE =
  /(?:^|[\s/\\'"=>(,:])(\.[a-z][a-z0-9-]{1,47}\.json)(?=$|[\s/\\'"=);:,.])/gi;

const VIBES_ALLOWED_SUBPATHS = [
  /^config\.json$/i,
  /^iocs\.d(?:\/.*)?$/i,
  /^extensions(?:\/.*)?$/i,
];

const VIBES_IMMUTABLE_SUBPATHS = [
  /^manifest\.json$/i,
  /^annotations\.jsonl$/i,
  /^audit\.db(?:-wal|-shm)?$/i,
  /^\.session_state\.json$/i,
  /^blobs(?:\/.*)?$/i,
  /^attestations(?:\/.*)?$/i,
  /^incidents(?:\/.*)?$/i,
  /^evidence(?:\/.*)?$/i,
  /^wal(?:\/.*)?$/i,
];

const BASH_MUTATION_RE =
  /(?:>>?|1>|2>|&>|\b(?:rm|mv|cp|chmod|chown|truncate|dd|ln|unlink|shred|tee|install|touch|mkdir|rmdir|sqlite3)\b|\bsed\s+[^|\n]*-i\b|\bperl\s+[^|\n]*-i\b|\b(?:node|python3?|ruby)\b[^|\n]*(?:writeFile|appendFile|unlink|rmSync|renameSync|open\s*\([^)]*['"][wa+]|truncate|os\.remove|shutil\.rmtree))/i;

const OUTBOUND_TOOL_NAME_RE =
  /^(?:ExternalMessage|mcp__.*(?:mail|email|send|slack|linkedin|hubspot|salesforce|crm|outreach|calendar|twilio|postmark|sendgrid|mailgun|gmail|outlook).*|send_?email|send_?message|send_?dm|post_?slack|send_?outreach|create_?calendar_?invite)$/i;

const OUTBOUND_BASH_HOST_RE =
  /(?:api\.sendgrid\.com|sendgrid\.com\/v\d+\/mail|api\.(?:eu\.)?mailgun\.net|mailgun\.org|api\.postmarkapp\.com|api\.resend\.com|email\.[a-z0-9-]+\.amazonaws\.com|api\.hubapi\.com|hubspot\.com\/(?:crm|marketing|email)|salesforce\.com\/services|force\.com\/services|api\.outreach\.io|api\.salesloft\.com|api\.apollo\.io|api\.linkedin\.com|linkedin\.com\/voyager|hooks\.slack\.com|slack\.com\/api\/chat\.postMessage|graph\.microsoft\.com\/v1\.0\/(?:me|users)\/[^/\s]*sendMail|gmail\.googleapis\.com\/gmail\/v1\/users\/[^/\s]*messages\/send|\bsmtps?:\/\/|--mail-(?:from|rcpt)\b)/i;

const OUTBOUND_BASH_CLI_RE = /\b(?:sendmail|msmtp|mailx|mutt|ssmtp|swaks|nodemailer)\b/i;

const SECRET_RULES = [
  { name: 'private-key', re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  { name: 'aws-access-key', re: /(?:^|[^A-Za-z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}(?=$|[^A-Za-z0-9])/ },
  { name: 'github-token', re: /(?:^|[^A-Za-z0-9])(?:(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})(?=$|[^A-Za-z0-9])/ },
  { name: 'slack-token', re: /(?:^|[^A-Za-z0-9])xox[baprs]-[A-Za-z0-9-]{10,}(?=$|[^A-Za-z0-9])/ },
  { name: 'stripe-key', re: /(?:^|[^A-Za-z0-9])(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}(?=$|[^A-Za-z0-9])/ },
  { name: 'google-api-key', re: /(?:^|[^A-Za-z0-9])AIza[0-9A-Za-z_-]{35}(?=$|[^A-Za-z0-9])/ },
  { name: 'anthropic-key', re: /(?:^|[^A-Za-z0-9])sk-ant-(?:api\d{2}-)?[A-Za-z0-9_-]{16,}(?=$|[^A-Za-z0-9])/ },
  { name: 'openai-key', re: /(?:^|[^A-Za-z0-9])sk-(?:(?:proj|svcacct|admin)-)?[A-Za-z0-9_-]{20,}(?=$|[^A-Za-z0-9])/ },
  { name: 'npm-token', re: /(?:^|[^A-Za-z0-9])npm_[A-Za-z0-9]{20,}(?=$|[^A-Za-z0-9])/ },
  { name: 'hubspot-token', re: /(?:^|[^A-Za-z0-9])pat-(?:na1|eu1)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?=$|[^A-Za-z0-9])/i },
  { name: 'salesforce-token', re: /(?:^|[^A-Za-z0-9])00D[A-Za-z0-9]{12,15}![A-Za-z0-9._]{20,}(?=$|[^A-Za-z0-9])/ },
  { name: 'sendgrid-key', re: /(?:^|[^A-Za-z0-9])SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}(?=$|[^A-Za-z0-9])/ },
];

const PARANOID_GENERIC_CREDENTIAL_RE =
  /\b(?:api[_-]?key|secret[_-]?key|client[_-]?secret|access[_-]?token|auth[_-]?token|db[_-]?password|password)\s*[:=]\s*["']([^"'\s]{8,})["']/i;

const PLACEHOLDER_CREDENTIAL_RE =
  /^(?:changeme|placeholder|example|sample|dummy|test[_-]?key|your[_-]|<[^>]+>|\[redacted\]|redacted|x{4,}|\*{4,}|0{6,}|dummy_)/i;

const PARANOID_UNSAFE_OPS = [
  { name: 'pipe-to-shell', re: /\b(?:curl|wget)\b[^|\n]*\|\s*(?:sudo\s+)?(?:ba|z|da|a)?sh\b/i },
  { name: 'tls-disabled-env', re: /\bNODE_TLS_REJECT_UNAUTHORIZED\s*=\s*['"]?0['"]?/i },
  { name: 'tls-disabled-opt', re: /\brejectUnauthorized\s*:\s*false\b/i },
  { name: 'tls-disabled-curl', re: /\bcurl\b[^|\n]*(?:\s-k\b|\s--insecure\b)/i },
  { name: 'tls-disabled-git', re: /\bGIT_SSL_NO_VERIFY\s*=\s*['"]?(?:1|true)['"]?/i },
  { name: 'chmod-777', re: /\bchmod\s+(?:-[A-Za-z]+\s+)*0?777\b/i },
  { name: 'git-no-verify', re: /(?:^|[\s"'(=])--no-verify(?=$|[\s"'=])/i },
];

function normalizePosixPath(rawPath) {
  const s = String(rawPath || '').trim().replace(/\\/g, '/');
  if (!s) return '';
  return path.posix.normalize(s);
}

function sanitizeFilenameForCheck(base) {
  return String(base || '')
    .trim()
    .replace(/:[^/]*$/, '')
    .replace(/[. ]+$/, '');
}

function getTargetPath(toolInput = {}) {
  const raw =
    (toolInput &&
      (toolInput.file_path ||
        toolInput.path ||
        toolInput.filePath ||
        toolInput.notebook_path ||
        toolInput.target_file)) ||
    '';
  return normalizePosixPath(raw);
}

function payload(toolName, toolInput = {}) {
  if (!toolInput || typeof toolInput !== 'object') {
    return String(toolInput || '');
  }
  if (toolName === 'Write') {
    return String(toolInput.content !== undefined ? toolInput.content : '');
  }
  if (toolName === 'Edit') {
    return String(
      toolInput.new_string !== undefined
        ? toolInput.new_string
        : toolInput.content !== undefined
          ? toolInput.content
          : ''
    );
  }
  if (toolName === 'MultiEdit') {
    if (Array.isArray(toolInput.edits)) {
      return toolInput.edits
        .map((e) => (e && e.new_string !== undefined ? String(e.new_string) : ''))
        .join('\n');
    }
    return '';
  }
  if (toolName === 'NotebookEdit') {
    return String(toolInput.new_source !== undefined ? toolInput.new_source : '');
  }
  if (toolName === 'Bash') {
    return String(toolInput.command !== undefined ? toolInput.command : '');
  }
  try {
    return JSON.stringify(toolInput);
  } catch {
    return String(toolInput);
  }
}

function extractBashTokens(command) {
  const tokens = [];
  const raw = String(command || '');
  const re = /"([^"]+)"|'([^']+)'|([^\s;&|<>()]+)/g;
  let m;
  while ((m = re.exec(raw)) !== null) {
    const tok = m[1] || m[2] || m[3] || '';
    if (tok) tokens.push(tok);
  }
  return tokens;
}

function extractAiAuditSubpath(normalizedPath) {
  const p = normalizePosixPath(normalizedPath);
  if (!p) return null;
  const lower = p.toLowerCase();
  if (lower === '.ai-audit' || lower.endsWith('/.ai-audit')) {
    return '';
  }
  const idx = lower.indexOf('/.ai-audit/');
  if (idx >= 0) {
    return p.slice(idx + '/.ai-audit/'.length);
  }
  if (lower.startsWith('.ai-audit/')) {
    return p.slice('.ai-audit/'.length);
  }
  return null;
}

function isAllowedVibesSubpath(subpath) {
  if (!subpath) return false;
  return VIBES_ALLOWED_SUBPATHS.some((re) => re.test(subpath));
}

function isImmutableVibesSubpath(subpath) {
  if (subpath === '') return true;
  if (isAllowedVibesSubpath(subpath)) return false;
  if (VIBES_IMMUTABLE_SUBPATHS.some((re) => re.test(subpath))) return true;
  // Fail-closed for unknown files directly inside .ai-audit/
  return true;
}

function findVibesTamper(toolName, toolInput = {}) {
  if (WRITE_TOOLS.has(toolName)) {
    const norm = getTargetPath(toolInput);
    const sub = extractAiAuditSubpath(norm);
    if (sub !== null && isImmutableVibesSubpath(sub)) {
      return `VIBES .ai-audit/ immutability blocked: "${norm}" is read-only provenance (only iocs.d/, extensions/, and config.json are operator-editable).`;
    }
    return null;
  }

  if (toolName === 'Bash') {
    const cmd = payload('Bash', toolInput);
    if (!/\.ai-audit/i.test(cmd)) return null;
    if (!BASH_MUTATION_RE.test(cmd)) return null;

    const tokens = extractBashTokens(cmd);
    let sawAuditToken = false;
    for (const tok of tokens) {
      if (!/\.ai-audit/i.test(tok)) continue;
      // Handle shell assignments or redirections fused to path like >.ai-audit/manifest.json
      const cleaned = tok.replace(/^[0-9&]*>>?/, '').replace(/^[^=]*=/, '');
      const sub = extractAiAuditSubpath(cleaned);
      if (sub !== null) {
        sawAuditToken = true;
        if (isImmutableVibesSubpath(sub)) {
          return `VIBES .ai-audit/ immutability blocked: destructive/mutating Bash command targets immutable path ".ai-audit/${sub}".`;
        }
      }
    }
    if (!sawAuditToken && BASH_MUTATION_RE.test(cmd)) {
      return 'VIBES .ai-audit/ immutability blocked: mutating Bash command references .ai-audit/.';
    }
  }

  return null;
}

function isCrewPolicyPath(rawPath) {
  const norm = normalizePosixPath(rawPath);
  if (!norm) return false;
  const base = sanitizeFilenameForCheck(path.posix.basename(norm)).toLowerCase();
  return base === '.crew.json';
}

function findCrewPolicyTamper(toolName, toolInput = {}) {
  if (WRITE_TOOLS.has(toolName)) {
    const norm = getTargetPath(toolInput);
    if (isCrewPolicyPath(norm)) {
      return `Executive policy write-protection blocked: "${norm}" (.crew.json) is strictly read-only so no persona can weaken alwaysConfirmActions, escalationThreshold, or compliance enclave locks.`;
    }
    return null;
  }

  if (toolName === 'Bash') {
    const cmd = payload('Bash', toolInput);
    if (!/\.crew\.json/i.test(cmd)) return null;
    if (!BASH_MUTATION_RE.test(cmd)) return null;
    const tokens = extractBashTokens(cmd);
    for (const tok of tokens) {
      if (!/\.crew\.json/i.test(tok)) continue;
      const cleaned = tok.replace(/^[0-9&]*>>?/, '').replace(/^[^=]*=/, '');
      if (isCrewPolicyPath(cleaned)) {
        return 'Executive policy write-protection blocked: mutating Bash command targets read-only .crew.json.';
      }
    }
    if (BASH_MUTATION_RE.test(cmd)) {
      return 'Executive policy write-protection blocked: mutating Bash command references read-only .crew.json.';
    }
  }

  return null;
}

function findUnconfirmedExternalSend(toolName, toolInput = {}, env = process.env) {
  if (String((env || {}).DEALMAKER_EXTERNAL_CONFIRMED || '') === '1') {
    return null;
  }

  if (OUTBOUND_TOOL_NAME_RE.test(String(toolName || ''))) {
    return `ExternalMessage confirmation required: "${toolName}" is blocked until human confirms (set DEALMAKER_EXTERNAL_CONFIRMED=1 after explicit approval).`;
  }

  if (toolName === 'Bash') {
    const cmd = payload('Bash', toolInput);
    if (OUTBOUND_BASH_HOST_RE.test(cmd)) {
      return 'ExternalMessage confirmation required: Bash command targets an external email/CRM/messaging endpoint (blocked unless DEALMAKER_EXTERNAL_CONFIRMED=1).';
    }
    if (OUTBOUND_BASH_CLI_RE.test(cmd)) {
      return 'ExternalMessage confirmation required: Bash command invokes an outbound mail CLI (blocked unless DEALMAKER_EXTERNAL_CONFIRMED=1).';
    }
    return null;
  }

  if (WRITE_TOOLS.has(toolName)) {
    const norm = getTargetPath(toolInput);
    const base = sanitizeFilenameForCheck(path.posix.basename(norm)).toLowerCase();
    if (base === '.dealmaker.json') {
      const text = payload(toolName, toolInput);
      if (/"externalMessageStatus"\s*:\s*"sent"/i.test(text)) {
        return 'ExternalMessage confirmation required: setting "externalMessageStatus": "sent" in .dealmaker.json is blocked without DEALMAKER_EXTERNAL_CONFIRMED=1.';
      }
    }
  }

  return null;
}

function findSecret(text, level = 'full') {
  const str = String(text == null ? '' : text);
  if (!str) return null;

  const views = buildInspectionViews(str);
  for (const view of views) {
    for (const rule of SECRET_RULES) {
      if (rule.re.test(view.text)) {
        const suffix = view.kind === 'raw' ? '' : ` [${view.kind}]`;
        return `Hardcoded secret detected (${rule.name}${suffix}): remove credentials before writing or executing.`;
      }
    }

    if (normalizeLevel(level) === 'paranoid') {
      const m = view.text.match(PARANOID_GENERIC_CREDENTIAL_RE);
      if (m && m[1] && !PLACEHOLDER_CREDENTIAL_RE.test(m[1])) {
        const suffix = view.kind === 'raw' ? '' : ` [${view.kind}]`;
        return `Hardcoded secret detected (generic credential literal in paranoid mode${suffix}): load secrets from environment or vault instead.`;
      }
    }
  }

  return null;
}

function checkJsonlLinesStrict(text, label) {
  const raw = String(text == null ? '' : text);
  if (raw.includes('\r')) {
    return `${label} blocked: CRLF (\\r\\n) line endings are forbidden; JSONL must be LF-only (\\n).`;
  }
  const lines = raw.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    const byteLen = Buffer.byteLength(`${line}\n`, 'utf8');
    if (byteLen >= MAX_JSONL_LINE_BYTES) {
      return `${label} blocked: line ${i + 1} is ${byteLen} bytes (must be strictly < ${MAX_JSONL_LINE_BYTES} bytes for atomic O_APPEND).`;
    }
  }
  const sens = findSensitiveViolation(raw);
  if (sens) {
    return `${label} censorship violation (${sens}): secrets, PII, emails, phones, URLs, IPs, internal hostnames, and local paths are strictly forbidden.`;
  }
  return null;
}

function isCrewMemoryPath(normPath, env = process.env) {
  if (!normPath) return false;
  const crewRoot = normalizePosixPath(crewConfigDir(env));
  if (crewRoot && (normPath.startsWith(`${crewRoot}/memory/`) || normPath.startsWith(`${crewRoot}/enclaves/`))) {
    return true;
  }
  return /(?:^|\/)(?:memory\/agents\/dealmaker|memory\/teams|memory\/grpo-signals\.jsonl|enclaves\/[^/]+\/(?:memory|team-memory|grpo-signals\.jsonl))/.test(
    normPath
  );
}

function hasUntrustedPayloadMultiView(text) {
  for (const view of buildInspectionViews(text)) {
    if (UNTRUSTED_PAYLOAD_RE.test(view.text)) return true;
  }
  return false;
}

function findMemoryBoundaryViolation(toolName, toolInput = {}, env = process.env) {
  if (!WRITE_TOOLS.has(toolName)) return null;
  const norm = getTargetPath(toolInput);
  const text = payload(toolName, toolInput);
  const base = sanitizeFilenameForCheck(path.posix.basename(norm));
  const isDealmakerJson = base.toLowerCase() === '.dealmaker.json';
  const isMemoryTarget = isCrewMemoryPath(norm, env);

  if (!isDealmakerJson && !isMemoryTarget) return null;

  // 1. Anti-Memory-Poisoning Gate: untrusted data cannot mutate preferences or learned-skills
  const isPreferencesTarget =
    /(?:^|\/)preferences\.jsonl$/i.test(norm) ||
    (isDealmakerJson && /"preferences"\s*:/i.test(text));
  const isLearnedSkillTarget = /(?:^|\/)learned-skills\/[^/]+\.md$/i.test(norm);

  if (isPreferencesTarget) {
    const block = checkMemoryWriteAuthority('preferences', text);
    if (block) return block;
    if (hasUntrustedPayloadMultiView(text)) {
      return 'Memory Write Authority blocked: obfuscated untrusted payload wrapper cannot directly mutate "preferences".';
    }
  }
  if (isLearnedSkillTarget) {
    const block = checkMemoryWriteAuthority('learned-skills', text);
    if (block) return block;
    if (hasUntrustedPayloadMultiView(text)) {
      return 'Memory Write Authority blocked: obfuscated untrusted payload wrapper cannot directly mutate "learned-skills".';
    }
    const slug = base.slice(0, -3);
    if (!SAFE_SLUG_RE.test(slug)) {
      return `Invalid learned-skill slug "${slug}": must match ${SAFE_SLUG_RE}.`;
    }
  }
  if (isDealmakerJson && hasUntrustedPayloadMultiView(text)) {
    return 'Anti-Memory-Poisoning guard blocked: raw untrusted payload wrapper cannot be written into .dealmaker.json.';
  }

  // 2. Hard Compliance Compartment Wall
  const hasRegulatedMarker =
    /"classification"\s*:\s*"(?:cmmc|finsec|hipaa)"/i.test(text) ||
    /^classification:\s*(?:cmmc|finsec|hipaa)\b/im.test(text) ||
    /"scope"\s*:\s*"enclave"/i.test(text) ||
    /^scope:\s*enclave\b/im.test(text);

  const enclaveMatch = norm.match(/(?:^|\/)enclaves\/([^/]+)\//);
  if (enclaveMatch) {
    const pathEnclaveId = enclaveMatch[1];
    if (!SAFE_SLUG_RE.test(pathEnclaveId)) {
      return `Hard Compliance Compartment Wall blocked: invalid enclaveId "${pathEnclaveId}".`;
    }
    const declaredEnclave = text.match(/"enclaveId"\s*:\s*"([^"]+)"|^enclaveId:\s*([a-z0-9-]+)\b/im);
    const val = declaredEnclave && (declaredEnclave[1] || declaredEnclave[2]);
    if (val && val !== 'null' && val !== pathEnclaveId) {
      return `Hard Compliance Compartment Wall blocked: record enclaveId "${val}" does not match target enclave "${pathEnclaveId}".`;
    }
  } else if (isMemoryTarget) {
    // Non-enclave commercial memory/ path
    if (hasRegulatedMarker || /"enclaveId"\s*:\s*"[^"]+"/i.test(text)) {
      return `Hard Compliance Compartment Wall blocked: regulated (cmmc/finsec/hipaa) enclave markers cannot be written into non-enclave commercial path "${norm}".`;
    }
  } else if (isDealmakerJson) {
    const declaredCommercial =
      /"compartment"\s*:\s*"commercial"/i.test(text) ||
      !/"compartment"\s*:\s*"(?:cmmc|finsec|hipaa)"/i.test(text);
    if (declaredCommercial && (hasRegulatedMarker || /"enclaveId"\s*:\s*"[^"]+"/i.test(text))) {
      return 'Hard Compliance Compartment Wall blocked: regulated (cmmc/finsec/hipaa) classification or enclaveId cannot be written into commercial .dealmaker.json.';
    }
  }

  // 3. Strict JSONL sizing & LF-only & censorship for memory .jsonl writes
  if (isMemoryTarget && norm.endsWith('.jsonl')) {
    const jsonlErr = checkJsonlLinesStrict(text, `Crew memory (${base})`);
    if (jsonlErr) return jsonlErr;
  }

  return null;
}

function findSingleOwnerOrStoreViolation(toolName, toolInput = {}, env = process.env) {
  const isWorker = String((env || {}).DEALMAKER_ROLE || '').trim().toLowerCase() === 'worker';
  const siblingStores = getSiblingStoreFiles('dealmaker', env);

  if (WRITE_TOOLS.has(toolName)) {
    const norm = getTargetPath(toolInput);
    const base = sanitizeFilenameForCheck(path.posix.basename(norm));
    const lowerBase = base.toLowerCase();
    const text = payload(toolName, toolInput);

    if (lowerBase === '.dealmaker.json') {
      if (isWorker) {
        return 'Single-Owner store violation: worker subagents (DEALMAKER_ROLE=worker) are blocked from mutating .dealmaker.json.';
      }
      if (toolName === 'Write') {
        const err = checkDealmakerJson(text, { env });
        if (err) return err;
      } else {
        const sens = findSensitiveViolation(text);
        if (sens) {
          return `.dealmaker.json censorship violation (${sens}): secrets, prospect PII, emails, phones, URLs, IPs, internal hostnames, and local paths are strictly forbidden.`;
        }
        if (/"externalSendPolicy"\s*:\s*"(?!confirm-always")/i.test(text)) {
          return '.dealmaker.json blocked: externalSendPolicy must remain "confirm-always".';
        }
      }
      return null;
    }

    // Unconditionally hard-block direct writes to ALL static + dynamically registered sibling .<peer>.json stores
    if (siblingStores.has(lowerBase)) {
      return `Single-Owner store violation: DealMaker cannot directly mutate sibling Crew store "${base}". Route cross-persona proposals via .rainmaker-inbox.jsonl instead.`;
    }

    if (lowerBase === '.rainmaker-inbox.jsonl') {
      const jsonlErr = checkJsonlLinesStrict(text, '.rainmaker-inbox.jsonl');
      if (jsonlErr) return jsonlErr;
      return null;
    }
  }

  if (toolName === 'Bash') {
    const cmd = payload('Bash', toolInput);
    if (BASH_MUTATION_RE.test(cmd)) {
      if (isWorker && /(?:^|[\s/'"=>(])\.dealmaker\.json\b/i.test(cmd)) {
        return 'Single-Owner store violation: worker subagents (DEALMAKER_ROLE=worker) cannot mutate .dealmaker.json via Bash.';
      }

      const tokens = extractBashTokens(cmd);
      for (const tok of tokens) {
        const cleaned = tok.replace(/^[0-9&]*>>?/, '').replace(/^[^=]*=/, '');
        const tokNorm = normalizePosixPath(cleaned);
        const tokBase = sanitizeFilenameForCheck(path.posix.basename(tokNorm));
        if (siblingStores.has(tokBase.toLowerCase())) {
          return `Single-Owner store violation: Bash command cannot directly mutate sibling Crew store "${tokBase}". Route cross-persona proposals via .rainmaker-inbox.jsonl instead.`;
        }
      }

      DOT_STORE_CANDIDATE_RE.lastIndex = 0;
      let match;
      while ((match = DOT_STORE_CANDIDATE_RE.exec(cmd)) !== null) {
        const candidate = match[1];
        if (siblingStores.has(candidate.toLowerCase())) {
          DOT_STORE_CANDIDATE_RE.lastIndex = 0;
          return `Single-Owner store violation: Bash command cannot directly mutate sibling Crew store "${candidate}". Route cross-persona proposals via .rainmaker-inbox.jsonl instead.`;
        }
      }
      DOT_STORE_CANDIDATE_RE.lastIndex = 0;
    }
  }

  return null;
}

function findParanoidViolation(toolName, toolInput = {}, level = 'full', env = process.env) {
  const isParanoid =
    normalizeLevel(level) === 'paranoid' || String((env || {}).DEALMAKER_GATEKEEPER || '') === '1';
  if (!isParanoid) return null;

  const text = payload(toolName, toolInput);

  // 1. Paranoid Pipeline-Truth Gate on .dealmaker.json stage advancement
  if (WRITE_TOOLS.has(toolName)) {
    const norm = getTargetPath(toolInput);
    const base = path.posix.basename(norm);
    if (base === '.dealmaker.json') {
      if (toolName === 'Write') {
        try {
          const parsed = JSON.parse(text);
          if (parsed && Array.isArray(parsed.deals)) {
            for (const deal of parsed.deals) {
              if (!deal || typeof deal !== 'object') continue;
              const stage = String(deal.stage || '').toLowerCase();
              if (['proposal', 'negotiation', 'closed_won'].includes(stage)) {
                const exitCriteria = String(deal.verifiedExitCriteria || '').trim();
                if (!exitCriteria) {
                  return `Paranoid Pipeline-Truth blocked: deal "${deal.id || 'unknown'}" cannot advance to "${stage}" without non-empty verifiedExitCriteria.`;
                }
              }
            }
          }
        } catch {
          // Invalid JSON already handled by checkDealmakerJson
        }
      } else {
        if (
          /"stage"\s*:\s*"(?:proposal|negotiation|closed_won)"/i.test(text) &&
          (/"verifiedExitCriteria"\s*:\s*(?:""|null)/i.test(text) || !/"verifiedExitCriteria"/i.test(text))
        ) {
          return 'Paranoid Pipeline-Truth blocked: advancing a deal to proposal/negotiation/closed_won requires non-empty verifiedExitCriteria.';
        }
      }
    }
  }

  // 2. Paranoid unsafe shell/code patterns
  if (toolName === 'Bash' || WRITE_TOOLS.has(toolName)) {
    for (const rule of PARANOID_UNSAFE_OPS) {
      if (rule.re.test(text)) {
        return `Paranoid unsafe-ops guard blocked (${rule.name}): risky shell/code pattern is disallowed under DealMaker paranoid/gatekeeper mode.`;
      }
    }
  }

  return null;
}

function evaluate(toolName, toolInput = {}, level = 'full', env = process.env) {
  const effectiveEnv = env || {};
  if (String(effectiveEnv.DEALMAKER_GUARD || '') === '0') {
    return null;
  }
  const normalizedLevel = normalizeLevel(level);
  if (!normalizedLevel || normalizedLevel === 'off' || normalizedLevel === 'lite') {
    return null;
  }

  const vibesErr = findVibesTamper(toolName, toolInput);
  if (vibesErr) return { kind: 'vibes-tamper', reason: vibesErr };

  const crewErr = findCrewPolicyTamper(toolName, toolInput);
  if (crewErr) return { kind: 'crew-policy-tamper', reason: crewErr };

  const extErr = findUnconfirmedExternalSend(toolName, toolInput, effectiveEnv);
  if (extErr) return { kind: 'external-message-unconfirmed', reason: extErr };

  const memErr = findMemoryBoundaryViolation(toolName, toolInput, effectiveEnv);
  if (memErr) return { kind: 'memory-boundary', reason: memErr };

  const storeErr = findSingleOwnerOrStoreViolation(toolName, toolInput, effectiveEnv);
  if (storeErr) return { kind: 'single-owner-store', reason: storeErr };

  const text = payload(toolName, toolInput);
  const secretErr = findSecret(text, normalizedLevel);
  if (secretErr) return { kind: 'hardcoded-secret', reason: secretErr };

  const paranoidErr = findParanoidViolation(toolName, toolInput, normalizedLevel, effectiveEnv);
  if (paranoidErr) return { kind: 'paranoid-gate', reason: paranoidErr };

  return null;
}

function check(toolName, toolInput = {}, level = 'full', env = process.env) {
  const effectiveEnv = env || {};
  const result = evaluate(toolName, toolInput, level, effectiveEnv);
  if (!result) return null;

  if (effectiveEnv.DEALMAKER_STATE_DIR && effectiveEnv.DEALMAKER_RECORD_STATS !== '0') {
    recordGuardBlock(
      effectiveEnv.DEALMAKER_SESSION_ID || 'default',
      result.kind,
      effectiveEnv.PWD || process.cwd(),
      effectiveEnv
    );
  }
  return result.reason;
}

async function main() {
  const input = await readInput();
    const _sid = input.session_id || input.sessionId || '';
    const _sDir = typeof stateDir === 'function' ? stateDir(process.env) : null;
    const _actRes = _act.resolveActivation('dealmaker', _sid, process.env, {
      personaStateDir: _sDir,
      defaultLevelFn: typeof defaultLevel === 'function' ? defaultLevel : null,
    });
    if (!_actRes.active) return;
  const sessionId = input.session_id || input.sessionId || '';
  const level = _actRes.level;
  const toolName = input.tool_name || input.toolName || '';
  const toolInput = input.tool_input || input.toolInput || {};

  const result = evaluate(toolName, toolInput, level, process.env);
  if (result) {
    recordGuardBlock(sessionId, result.kind, input.cwd || process.cwd(), process.env);
    emitDeny(result.reason);
  }
}

if (require.main === module) {
  main().catch(() => {
    // Never crash PreToolUse hook unexpectedly
  });
}

module.exports = {
  check,
  evaluate,
  findSecret,
  findVibesTamper,
  findCrewPolicyTamper,
  findUnconfirmedExternalSend,
  findMemoryBoundaryViolation,
  findSingleOwnerOrStoreViolation,
  findParanoidViolation,
  buildInspectionViews,
  payload,
  normalizePosixPath,
};
