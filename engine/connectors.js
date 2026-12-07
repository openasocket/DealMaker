'use strict';

// DealMaker Zero-Secret Read-Only CRM & Firmographic Connectors (engine/connectors.js).
// Zero external dependencies (Node.js >= 18).
//
// Reuses:
//   - lib/fs-safe.js   (bounded O_NOFOLLOW JSON reads + symlink containment)
//   - hooks/guard.js   (findSecret multi-view secret detection)
//   - hooks/ledger.js  (stripInvisibleChars, buildInspectionViews, normalizeUnicode)
//   - hooks/memory.js  (ALLOWED_COMPARTMENTS, REGULATED_COMPARTMENTS)
//
// Hard invariants:
//   - INV-16: Connector templates & configs reference environment variable NAMES ONLY
//     (never literal API keys, tokens, passwords, or auth headers).
//   - Strict read-only default: rejects mutating HTTP methods (POST/PUT/PATCH/DELETE/MERGE)
//     and mutating operations/scopes (create_*, update_*, delete_*, send_*, *:write, etc.).
//   - Hard Compliance Compartment Wall: blocks external connectors whenever enclave mode
//     or a regulated compartment (cmmc, finsec, hipaa) is active.
//   - Untrusted external data fencing: every external payload is capped at <= 8192 UTF-8 bytes,
//     stripped of ANSI/bidi/invisible/control characters, redacted of secret literals,
//     neutralized against nested </untrusted_external_human_data> closing tags and
//     [CREW-*] / [DEALMAKER-*] wire tags, and wrapped in:
//       <untrusted_external_human_data source="dealmaker:<sourceId>">...</untrusted_external_human_data>
//   - ExternalMessage lock preserved ("draft-only").

const path = require('node:path');
const {
  isPlainObject,
  assertNoSymlinksUnderRoot,
  readJsonObjectNoFollow,
} = require('../lib/fs-safe');
const { findSecret } = require('../hooks/guard');
const {
  stripInvisibleChars,
  normalizeUnicode,
  buildInspectionViews,
} = require('../hooks/ledger');
const {
  ALLOWED_COMPARTMENTS,
  REGULATED_COMPARTMENTS,
} = require('../hooks/memory');

const REPO_ROOT = path.resolve(__dirname, '..');
const DEFAULT_TEMPLATES_PATH = path.join(REPO_ROOT, 'connectors', 'templates.json');
const MAX_RESPONSE_BYTES = 8192;
const MAX_TEMPLATES_FILE_BYTES = 256 * 1024;
const REQUIRED_FENCE_TAG = 'untrusted_external_human_data';
const EXTERNAL_MESSAGE_LOCK = 'draft-only';

const ALLOWED_TRANSPORTS = Object.freeze(['mcp', 'https-readonly']);
const ALLOWED_CATEGORIES = Object.freeze(['crm', 'firmographic']);

const CONNECTOR_ID_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const ENV_VAR_NAME_RE = /^[A-Z][A-Z0-9_]{1,63}$/;
const SAFE_HOST_RE = /^(?:\*\.)?[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

const SAFE_HTTP_METHODS = Object.freeze(['GET', 'HEAD', 'OPTIONS']);
const SAFE_HTTP_METHOD_SET = new Set(SAFE_HTTP_METHODS);

const MUTATING_HTTP_METHODS = Object.freeze([
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'MERGE',
  'CONNECT',
  'TRACE',
  'PROPPATCH',
  'MKCOL',
  'MOVE',
  'LOCK',
  'UNLOCK',
]);

const MUTATING_HTTP_METHOD_SET = new Set(MUTATING_HTTP_METHODS);

const METHOD_ONLY_FIELDS = new Set([
  'method',
  'methods',
  'httpmethod',
  'httpmethods',
  'allowedmethods',
]);

const FORBIDDEN_MUTATING_BOOL_KEYS = new Set([
  'writeenabled',
  'allowwrite',
  'allowmutations',
  'readwrite',
  'mutating',
]);

const ENV_VAR_LIST_FIELDS = new Set(['requiredenvvars', 'optionalenvvars']);

const MUTATING_ACTION_TOKENS = new Set([
  'post',
  'put',
  'patch',
  'delete',
  'del',
  'create',
  'update',
  'upsert',
  'remove',
  'destroy',
  'send',
  'write',
  'mutate',
  'mutation',
  'set',
  'drop',
  'insert',
  'alter',
  'truncate',
  'exec',
  'execute',
  'publish',
  'trigger',
  'invite',
  'modify',
  'archive',
  'merge',
  'dispatch',
  'reply',
  'broadcast',
  'enroll',
  'unenroll',
  'assign',
  'transfer',
  'approve',
  'close',
  'reopen',
  'cancel',
  'void',
  'refund',
  'charge',
  'submit',
  'revoke',
  'rotate',
  'grant',
  'admin',
  'readwrite',
  'fullaccess',
  'dml',
  'proppatch',
  'mkcol',
  'move',
  'lock',
  'unlock',
]);

// Fields representing active/permitted operations or scopes (excludes blockedWriteOperations denylist).
const ACTIVE_OPERATION_FIELDS = new Set([
  'method',
  'methods',
  'httpmethod',
  'httpmethods',
  'allowedmethods',
  'operation',
  'operations',
  'allowedoperations',
  'allowedreadoperations',
  'scope',
  'scopes',
  'allowedscopes',
  'tool',
  'tools',
  'allowedtools',
  'permission',
  'permissions',
  'action',
  'actions',
  'capabilities',
]);

const QUERY_FIELDS = new Set(['sql', 'soql', 'query', 'graphql']);

// Keys whose non-empty string values represent forbidden embedded credentials under INV-16.
// Checked against camelCase-split lowercase key names to catch compound keys like hubspotToken or db_password.
const SENSITIVE_CREDENTIAL_KEY_RE =
  /(?:^|[_-])(?:password|passwd|secret(?:[_-]?key)?|token|api[_-]?key|private[_-]?key|credentials?|authorization|cookie|bearer)$/;

const SENSITIVE_HEADER_KEY_RE =
  /(?:^|[-_])(?:authorization|cookie|token|bearer|secret|password|passwd|api[-_]?key|key)$/;

function normalizeKeyForSensitivityCheck(key) {
  return String(key == null ? '' : key)
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase();
}

function isSensitiveCredentialKey(key) {
  const norm = normalizeKeyForSensitivityCheck(key);
  if (ENV_VAR_LIST_FIELDS.has(norm.replace(/[_-]/g, ''))) return false;
  return SENSITIVE_CREDENTIAL_KEY_RE.test(norm);
}

function isSensitiveHeaderKey(key) {
  const norm = normalizeKeyForSensitivityCheck(key);
  return SENSITIVE_HEADER_KEY_RE.test(norm);
}

const EMBEDDED_AUTH_PATTERNS = [
  { name: 'bearer-or-basic-auth', re: /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/i },
  { name: 'jwt-token', re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/ },
  { name: 'url-credentials', re: /(?<![a-z0-9+.-])[a-z][a-z0-9+.-]{0,31}:\/\/[^/\s:@]{1,128}:[^/\s@]{1,256}@/i },
  {
    name: 'url-query-secret',
    re: /[?&](?:api[_-]?key|hapikey|access[_-]?token|auth[_-]?token|refresh[_-]?token|token|secret|key|password|passwd)=([^&\s#"']{6,})/i,
    valueGroup: 1,
  },
  {
    name: 'json-or-kv-secret',
    re: /(?:["'`])?\b(?:password|passwd|secret|api[_-]?key|secret[_-]?key|client[_-]?secret|access[_-]?token|auth[_-]?token|refresh[_-]?token|bearer[_-]?token|private[_-]?key|db[_-]?password)\b(?:["'`])?\s*[:=]\s*(["'`])([^"'`\s]{8,})\1/i,
    valueGroup: 2,
  },
  {
    name: 'inline-env-secret-assignment',
    re: /\b[A-Z][A-Z0-9_]*(?:TOKEN|SECRET|KEY|PASSWORD|PASSWD|CREDENTIAL|AUTH)\s*=\s*([^\s"'`]{4,})/,
    valueGroup: 1,
  },
];

// Global patterns for redacting secrets inside untrusted external payloads.
const PAYLOAD_SECRET_REDACT_PATTERNS = [
  { kind: 'token', re: /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY-----[\s\S]{0,16384}?-----END [A-Z0-9 ]{0,40}PRIVATE KEY-----/g },
  { kind: 'token', re: /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY-----/g },
  { kind: 'token', re: /(?:^|[^A-Za-z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}(?=$|[^A-Za-z0-9])/g },
  { kind: 'token', re: /(?:^|[^A-Za-z0-9])(?:(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})(?=$|[^A-Za-z0-9])/g },
  { kind: 'token', re: /(?:^|[^A-Za-z0-9])xox[baprs]-[A-Za-z0-9-]{10,}(?=$|[^A-Za-z0-9])/g },
  { kind: 'token', re: /(?:^|[^A-Za-z0-9])(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}(?=$|[^A-Za-z0-9])/g },
  { kind: 'token', re: /(?:^|[^A-Za-z0-9])AIza[0-9A-Za-z_-]{35}(?=$|[^A-Za-z0-9])/g },
  { kind: 'token', re: /(?:^|[^A-Za-z0-9])sk-ant-(?:api\d{2}-)?[A-Za-z0-9_-]{16,}(?=$|[^A-Za-z0-9])/g },
  { kind: 'token', re: /(?:^|[^A-Za-z0-9])sk-(?:(?:proj|svcacct|admin)-)?[A-Za-z0-9_-]{20,}(?=$|[^A-Za-z0-9])/g },
  { kind: 'token', re: /(?:^|[^A-Za-z0-9])npm_[A-Za-z0-9]{20,}(?=$|[^A-Za-z0-9])/g },
  { kind: 'token', re: /(?:^|[^A-Za-z0-9])pat-(?:na1|eu1)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?=$|[^A-Za-z0-9])/gi },
  { kind: 'token', re: /(?:^|[^A-Za-z0-9])00D[A-Za-z0-9]{12,15}![A-Za-z0-9._]{20,}(?=$|[^A-Za-z0-9])/g },
  { kind: 'token', re: /(?:^|[^A-Za-z0-9])SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}(?=$|[^A-Za-z0-9])/g },
  { kind: 'token', re: /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi },
  { kind: 'token', re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g },
  { kind: 'token', re: /(?<![a-z0-9+.-])[a-z][a-z0-9+.-]{0,31}:\/\/[^/\s:@]{1,128}:[^/\s@]{1,256}@/gi },
  {
    kind: 'url-query',
    re: /([?&](?:api[_-]?key|hapikey|access[_-]?token|auth[_-]?token|refresh[_-]?token|token|secret|key|password|passwd)=)([^&\s#"']{6,})/gi,
  },
  {
    kind: 'kv',
    re: /((?:["'`])?\b(?:password|passwd|secret|api[_-]?key|secret[_-]?key|client[_-]?secret|access[_-]?token|auth[_-]?token|refresh[_-]?token|bearer[_-]?token|private[_-]?key|db[_-]?password)\b(?:["'`])?)(\s*[:=]\s*)(["'`])([^"'`\s]{8,})\3/gi,
  },
];

const PLACEHOLDER_VALUE_RE =
  /(example|changeme|change_me|dummy|placeholder|your[_-]|xxxx|\*\*\*\*|0{6,}|<[^<>]+>|\$\{|process\.env|os\.environ|getenv|redacted)/i;

// ANSI escape sequences: CSI, OSC, DCS/SOS/PM/APC, 2-byte ESC, 8-bit C1 CSI.
const ANSI_ESCAPE_RE =
  /(?:\x1b\][^\x07\x1b]{0,512}(?:\x07|\x1b\\)|\x1b[PX^_][\s\S]{0,512}?(?:\x1b\\|\x07|$)|\x1b\[[0-?]{0,64}[ -/]{0,16}[@-~]|\x1b[@-Z\\-_]|\u009b[0-?]{0,64}[ -/]{0,16}[@-~])/g;

// Remaining C0/C1 control characters excluding \n (0x0A) and \t (0x09).
const CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;

// Explicit Unicode bidi & invisible characters (defense-in-depth alongside stripInvisibleChars).
const BIDI_AND_INVISIBLE_RE =
  /[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFE00-\uFE0F\uFEFF\uFFA0\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/gu;

// Nested untrusted boundary tags (both ASCII and fullwidth brackets, including unclosed tail tags).
const UNTRUSTED_BOUNDARY_TAG_RE =
  /[<\uFF1C]\s*(?:\/\s*)?untrusted_(?:external_human|event|cross_effort)_data(?:\b[^>\uFF1E]{0,512}[>\uFF1E]?|$)/gi;

// Smuggled Crew / DealMaker wire tags (e.g. [CREW-SYNC ...], [CREW-PUSHBACK ...], [DEALMAKER-DEAL ...]).
const WIRE_TAG_RE =
  /[\[\uFF3B]\s*(?:CREW|DEALMAKER)-[A-Z0-9_-]{1,64}(?:[^\]\uFF3D\n]{0,512}[\]\uFF3D]?)?/gi;

const MUTATING_SQL_RE =
  /\b(?:INSERT|UPDATE|DELETE|UPSERT|MERGE|DROP|ALTER|CREATE|TRUNCATE|COPY|ATTACH|DETACH|CALL|GRANT|REVOKE|EXEC|EXECUTE|INSTALL|LOAD|PRAGMA|SET)\b|\bREPLACE\s+INTO\b/i;

const MUTATING_GRAPHQL_RE =
  /(?:^|[\s;{}])mutation(?:\s+[A-Za-z_][A-Za-z0-9_]{0,127})?(?:\s*\([^()]{0,512}\))?(?:\s*@[A-Za-z_][A-Za-z0-9_]{0,63}(?:\([^()]{0,256}\))?){0,16}\s*\{/i;

function stripQueryComments(raw) {
  const input = String(raw == null ? '' : raw);
  let out = '';
  let pos = 0;
  while (pos < input.length) {
    const start = input.indexOf('/*', pos);
    if (start === -1) {
      out += input.slice(pos);
      break;
    }
    out += input.slice(pos, start);
    const end = input.indexOf('*/', start + 2);
    if (end === -1) {
      out += input.slice(start);
      break;
    }
    out += ' ';
    pos = end + 2;
  }
  return out
    .replace(/--[^\n]*/g, ' ')
    .replace(/#[^\n]*/g, ' ');
}

function detectMutatingQuery(rawQuery) {
  const s = String(rawQuery == null ? '' : rawQuery);
  if (!s.trim()) return false;
  for (const view of buildInspectionViews(s)) {
    const cleaned = stripQueryComments(view.text);
    if (MUTATING_SQL_RE.test(cleaned) || MUTATING_GRAPHQL_RE.test(cleaned)) {
      return true;
    }
  }
  return false;
}

const LOCAL_PATH_SCRUB_RE =
  /(?:^|[\s"'(=:,\[])(?:(?<!\/)\/{1,3}(?:Users|home|private|var\/folders|root|Volumes|etc|tmp)\/[A-Za-z0-9._/@-]+|~\/[A-Za-z0-9._/@-]+)|\b[A-Za-z]:(?:\\|\/)(?:Users|Windows|Program Files|Temp|Documents)[^\s"'<>)]*/gi;

function sanitizeErrorMessage(msg, maxLen = 280) {
  let out = stripInvisibleChars(String(msg == null ? '' : msg));
  out = out.replace(ANSI_ESCAPE_RE, '');
  out = out.replace(CONTROL_CHARS_RE, ' ');
  out = out.replace(LOCAL_PATH_SCRUB_RE, (m) => (/^[\s"'(=:,\[]/.test(m) ? `${m[0]}[PATH]` : '[PATH]'));
  out = out.replace(/\s+/g, ' ').trim();
  if (out.length > maxLen) {
    out = `${out.slice(0, maxLen - 3)}...`;
  }
  return out || 'Connector validation error';
}

function resolveEnclaveState(opts = {}, config = null, env = null) {
  const envObj = env && typeof env === 'object' ? env : (opts && opts.env && typeof opts.env === 'object' ? opts.env : null);
  const rawEnclave = opts && opts.enclave !== undefined ? opts.enclave : undefined;
  const rawCompartment =
    opts && opts.compartment !== undefined
      ? opts.compartment
      : envObj && typeof envObj.CREW_COMPARTMENT === 'string' && envObj.CREW_COMPARTMENT.trim()
        ? envObj.CREW_COMPARTMENT
        : undefined;
  let compartment = 'commercial';
  let invalidCompartment = null;

  if (typeof rawCompartment === 'string' && rawCompartment.trim()) {
    const norm = rawCompartment.trim().toLowerCase();
    if (ALLOWED_COMPARTMENTS.includes(norm)) {
      compartment = norm;
    } else {
      invalidCompartment = rawCompartment.trim();
    }
  } else if (typeof rawEnclave === 'string' && rawEnclave.trim()) {
    const norm = rawEnclave.trim().toLowerCase();
    if (ALLOWED_COMPARTMENTS.includes(norm)) {
      compartment = norm;
    }
  }

  const enclaveFromOpt =
    rawEnclave === true ||
    (typeof rawEnclave === 'string' &&
      rawEnclave.trim() !== '' &&
      rawEnclave.trim().toLowerCase() !== 'commercial' &&
      rawEnclave.trim().toLowerCase() !== 'false' &&
      rawEnclave.trim() !== '0');

  const enclaveFromEnv = Boolean(
    rawEnclave !== false &&
      envObj &&
      String(envObj.CREW_ENCLAVE || '').trim() === '1'
  );

  const enclaveFromConfig = Boolean(config && isPlainObject(config) && config.enclave === true);
  const enclaveMode = Boolean(
    enclaveFromOpt ||
      enclaveFromEnv ||
      enclaveFromConfig ||
      REGULATED_COMPARTMENTS.includes(compartment) ||
      invalidCompartment !== null
  );

  return {
    enclaveMode,
    compartment,
    invalidCompartment,
  };
}

/**
 * Splits an operation, scope, or method identifier into lowercase tokens across
 * snake_case, kebab-case, dot.notation, colon:notation, slash/paths, and camelCase.
 * @param {string} raw
 * @returns {string[]}
 */
function tokenizeOperationIdentifier(raw) {
  const str = normalizeUnicode(String(raw == null ? '' : raw)).trim();
  if (!str) return [];
  const camelSplit = str.replace(/([a-z0-9])([A-Z])/g, '$1_$2');
  return camelSplit
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/**
 * Returns true if the given method, operation, or scope string represents a mutating
 * or outbound-write capability (checked across multi-view de-obfuscated representations).
 * @param {string} rawOp
 * @returns {string | null} matched mutating token/method or null if read-only
 */
function detectMutatingOperation(rawOp) {
  const s = String(rawOp == null ? '' : rawOp).trim();
  if (!s) return null;

  const views = buildInspectionViews(s);
  for (const view of views) {
    const upper = view.text.trim().toUpperCase();
    if (MUTATING_HTTP_METHOD_SET.has(upper)) {
      return upper;
    }

    // Check phrases like "read_write", "full_access", "read-write"
    const collapsed = view.text.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (collapsed === 'readwrite' || collapsed === 'fullaccess') {
      return collapsed;
    }

    const tokens = tokenizeOperationIdentifier(view.text);
    for (let i = 0; i < tokens.length; i += 1) {
      const tok = tokens[i];
      if (MUTATING_ACTION_TOKENS.has(tok)) {
        return tok;
      }
    }
  }
  return null;
}

/**
 * Checks a single string value for embedded secrets or credential literals (INV-16)
 * without ever echoing the secret text.
 * @param {string} val
 * @returns {string | null} violation reason code/label or null
 */
function detectSecretInString(val) {
  const str = String(val == null ? '' : val);
  if (!str) return null;

  const guardHit = findSecret(str);
  if (guardHit) {
    // Strip any detail, return rule label only.
    const m = guardHit.match(/\(([^()]+)\)/);
    return m ? m[1] : 'hardcoded-secret';
  }

  const views = buildInspectionViews(str);
  for (const view of views) {
    for (const rule of EMBEDDED_AUTH_PATTERNS) {
      const m = rule.re.exec(view.text);
      if (m) {
        if (rule.valueGroup && PLACEHOLDER_VALUE_RE.test(m[rule.valueGroup] || '')) {
          continue;
        }
        const suffix = view.kind === 'raw' ? '' : ` [${view.kind}]`;
        return `${rule.name}${suffix}`;
      }
    }
  }
  return null;
}

/**
 * Validates a connector configuration or template against INV-16, strict read-only policy,
 * and enclave isolation rules. Never echoes credential literals in violations.
 *
 * @param {Record<string, unknown>} config
 * @param {{
 *   enclave?: boolean | string,
 *   compartment?: string,
 *   isTemplate?: boolean,
 * }} [opts]
 * @returns {{
 *   ok: boolean,
 *   valid: boolean,
 *   connectorId: string | null,
 *   enclaveMode: boolean,
 *   enclaveBlocked: boolean,
 *   readOnly: boolean,
 *   violations: Array<{ code: string, field: string, message: string }>,
 *   error: string | null,
 *   externalMessageStatus: string,
 * }}
 */
function validateConnectorConfig(config, opts = {}) {
  const violations = [];
  const addViolation = (code, field, message) => {
    violations.push({ code, field, message });
  };

  const enclaveState = resolveEnclaveState(opts, config);
  const isTemplate = Boolean(opts && opts.isTemplate);

  if (enclaveState.invalidCompartment !== null) {
    addViolation(
      'INVALID_COMPARTMENT',
      'compartment',
      `Invalid compartment; allowed values: ${ALLOWED_COMPARTMENTS.join(', ')}`
    );
  }

  if (!isPlainObject(config)) {
    addViolation('INVALID_CONFIG', '$', 'Connector config must be a plain JSON object');
    return {
      ok: false,
      valid: false,
      connectorId: null,
      enclaveMode: enclaveState.enclaveMode,
      enclaveBlocked: enclaveState.enclaveMode,
      readOnly: false,
      violations,
      error: violations[0].message,
      externalMessageStatus: EXTERNAL_MESSAGE_LOCK,
    };
  }

  const rawId = typeof config.id === 'string' ? config.id.trim() : '';
  const safeId = CONNECTOR_ID_RE.test(rawId) ? rawId : null;

  if (isTemplate || config.id !== undefined) {
    if (!safeId) {
      addViolation(
        'INVALID_CONNECTOR_ID',
        'id',
        'Connector id must be a lowercase slug matching ^[a-z0-9][a-z0-9-]{0,62}$'
      );
    }
  }

  // 1. Enclave external connector blocking (Hard Compliance Compartment Wall)
  if (config.enclaveAllowed === true) {
    addViolation(
      'ENCLAVE_POLICY_VIOLATION',
      'enclaveAllowed',
      'External connectors must enforce enclaveAllowed: false'
    );
  } else if (isTemplate && config.enclaveAllowed !== false) {
    addViolation(
      'ENCLAVE_POLICY_VIOLATION',
      'enclaveAllowed',
      'Connector template must explicitly declare enclaveAllowed: false'
    );
  }

  if (enclaveState.enclaveMode) {
    addViolation(
      'ENCLAVE_EXTERNAL_BLOCKED',
      'enclave',
      `External connector "${safeId || 'unknown'}" is blocked while regulated enclave mode (${enclaveState.compartment}) is active`
    );
  }

  // 2. Transport, read-only default, response cap, and fence tag checks
  if (isTemplate || config.transport !== undefined) {
    if (typeof config.transport !== 'string' || !ALLOWED_TRANSPORTS.includes(config.transport)) {
      addViolation(
        'INVALID_TRANSPORT',
        'transport',
        `Connector transport must be one of: ${ALLOWED_TRANSPORTS.join(', ')}`
      );
    }
  }

  if (config.category !== undefined) {
    if (typeof config.category !== 'string' || !ALLOWED_CATEGORIES.includes(config.category)) {
      addViolation(
        'INVALID_CATEGORY',
        'category',
        `Connector category must be one of: ${ALLOWED_CATEGORIES.join(', ')}`
      );
    }
  }

  if (config.readOnly !== true) {
    addViolation(
      'MUTATING_CONFIG_REJECTED',
      'readOnly',
      'Connector must explicitly enforce readOnly: true'
    );
  }

  if (isTemplate && config.mcpContract === undefined) {
    addViolation(
      'INVALID_MCP_CONTRACT',
      'mcpContract',
      'Connector template must declare mcpContract with env-ref-only auth and locks enabled'
    );
  } else if (config.mcpContract !== undefined) {
    if (!isPlainObject(config.mcpContract)) {
      addViolation(
        'INVALID_MCP_CONTRACT',
        'mcpContract',
        'mcpContract must be a plain JSON object'
      );
    } else {
      if (config.mcpContract.writeToolsDisabled !== true) {
        addViolation(
          'MUTATING_CONFIG_REJECTED',
          'mcpContract.writeToolsDisabled',
          'mcpContract.writeToolsDisabled must be boolean true'
        );
      }
      if (config.mcpContract.externalMessageConfirmRequired !== true) {
        addViolation(
          'EXTERNAL_MESSAGE_LOCK_VIOLATION',
          'mcpContract.externalMessageConfirmRequired',
          'mcpContract.externalMessageConfirmRequired must be boolean true to preserve ExternalMessage lock'
        );
      }
      if (config.mcpContract.authMode !== 'env-ref-only') {
        addViolation(
          'INV16_AUTH_MODE_VIOLATION',
          'mcpContract.authMode',
          'mcpContract.authMode must be "env-ref-only" (INV-16)'
        );
      }
    }
  }

  if (isTemplate || config.maxResponseBytes !== undefined) {
    if (
      typeof config.maxResponseBytes !== 'number' ||
      !Number.isInteger(config.maxResponseBytes) ||
      config.maxResponseBytes < 1 ||
      config.maxResponseBytes > MAX_RESPONSE_BYTES
    ) {
      addViolation(
        'INVALID_MAX_RESPONSE_BYTES',
        'maxResponseBytes',
        `maxResponseBytes must be an integer between 1 and ${MAX_RESPONSE_BYTES}`
      );
    }
  }

  if (isTemplate || config.fenceTag !== undefined) {
    if (config.fenceTag !== REQUIRED_FENCE_TAG) {
      addViolation(
        'INVALID_FENCE_TAG',
        'fenceTag',
        `fenceTag must be "${REQUIRED_FENCE_TAG}"`
      );
    }
  }

  // 3. Env var name-only validation (INV-16)
  const validateEnvVarList = (fieldName, required) => {
    const val = config[fieldName];
    if (val === undefined) {
      if (required) {
        addViolation('MISSING_ENV_VAR_LIST', fieldName, `${fieldName} must be an array of env var names`);
      }
      return;
    }
    if (!Array.isArray(val)) {
      addViolation('INVALID_ENV_VAR_LIST', fieldName, `${fieldName} must be an array of env var names`);
      return;
    }
    const seen = new Set();
    for (let i = 0; i < val.length; i += 1) {
      const entry = val[i];
      const itemField = `${fieldName}[${i}]`;
      if (typeof entry !== 'string') {
        addViolation('INV16_INVALID_ENV_VAR_NAME', itemField, `${itemField} must be an uppercase env var name string`);
        continue;
      }
      const secretHit = detectSecretInString(entry);
      if (secretHit) {
        addViolation(
          'INV16_EMBEDDED_SECRET',
          itemField,
          `INV-16 violation: embedded credential/secret literal detected (${secretHit}); reference env var names only`
        );
        continue;
      }
      if (!ENV_VAR_NAME_RE.test(entry)) {
        addViolation(
          'INV16_INVALID_ENV_VAR_NAME',
          itemField,
          `INV-16 violation: "${itemField}" must be an env var name matching ${ENV_VAR_NAME_RE} (no literal values or "=" assignments)`
        );
        continue;
      }
      if (seen.has(entry)) {
        addViolation('DUPLICATE_ENV_VAR', itemField, `Duplicate env var name "${entry}" in ${fieldName}`);
      }
      seen.add(entry);
    }
  };

  validateEnvVarList('requiredEnvVars', isTemplate);
  validateEnvVarList('optionalEnvVars', isTemplate);

  if (config.allowedHosts !== undefined) {
    if (!Array.isArray(config.allowedHosts)) {
      addViolation('INVALID_ALLOWED_HOSTS', 'allowedHosts', 'allowedHosts must be an array of hostnames');
    } else {
      for (let i = 0; i < config.allowedHosts.length; i += 1) {
        const host = config.allowedHosts[i];
        if (typeof host !== 'string' || !SAFE_HOST_RE.test(host) || host.includes('://') || host.includes('@')) {
          addViolation(
            'INVALID_ALLOWED_HOST',
            `allowedHosts[${i}]`,
            `allowedHosts[${i}] must be a clean hostname without scheme, path, or credentials`
          );
        }
      }
    }
  }

  // 4. Template-required operation lists & allowed/blocked overlap check
  if (isTemplate) {
    if (!Array.isArray(config.allowedReadOperations) || config.allowedReadOperations.length === 0) {
      addViolation(
        'MISSING_ALLOWED_READ_OPS',
        'allowedReadOperations',
        'Connector template must declare a non-empty allowedReadOperations array'
      );
    }
    if (!Array.isArray(config.blockedWriteOperations) || config.blockedWriteOperations.length === 0) {
      addViolation(
        'MISSING_BLOCKED_WRITE_OPS',
        'blockedWriteOperations',
        'Connector template must declare a non-empty blockedWriteOperations array'
      );
    }
  }

  if (Array.isArray(config.allowedReadOperations) && Array.isArray(config.blockedWriteOperations)) {
    const blockedLower = new Set(
      config.blockedWriteOperations
        .filter((x) => typeof x === 'string')
        .map((x) => normalizeUnicode(x).trim().toLowerCase())
    );
    for (let i = 0; i < config.allowedReadOperations.length; i += 1) {
      const op = config.allowedReadOperations[i];
      if (typeof op === 'string' && blockedLower.has(normalizeUnicode(op).trim().toLowerCase())) {
        addViolation(
          'CONFLICTING_OPERATION_POLICY',
          `allowedReadOperations[${i}]`,
          `Operation "${op}" appears in both allowedReadOperations and blockedWriteOperations`
        );
      }
    }
  }

  // 5. Recursive walk: INV-16 embedded secret detection & mutating op/method/scope detection
  const MAX_CONFIG_NODES = 10000;
  const visited = new WeakSet();
  const opVisited = new WeakSet();
  const seenSecretFields = new Set();
  let visitedNodes = 0;
  let nodeLimitExceeded = false;

  const noteNodeVisit = (fieldPath) => {
    visitedNodes += 1;
    if (visitedNodes > MAX_CONFIG_NODES) {
      if (!nodeLimitExceeded) {
        nodeLimitExceeded = true;
        addViolation(
          'CONFIG_MAX_NODES_EXCEEDED',
          fieldPath || '$',
          `Connector config node count exceeds maximum allowed (${MAX_CONFIG_NODES}) at "${fieldPath || '$'}"`
        );
      }
      return false;
    }
    return true;
  };

  const recordSecretViolation = (field, detail) => {
    if (seenSecretFields.has(field)) return;
    seenSecretFields.add(field);
    addViolation(
      'INV16_EMBEDDED_SECRET',
      field,
      `INV-16 violation: embedded credential or secret literal rejected at "${field}" (${detail}); use env var names only`
    );
  };

  const inspectActiveOperations = (val, fieldPath, isMethodField = false, opDepth = 0) => {
    if (nodeLimitExceeded || !noteNodeVisit(fieldPath)) return;
    if (opDepth > 16) {
      addViolation(
        'CONFIG_MAX_DEPTH_EXCEEDED',
        fieldPath,
        `Operation definition nesting depth exceeds maximum allowed depth (16) at "${fieldPath}"`
      );
      return;
    }
    if (typeof val === 'string') {
      if (isMethodField) {
        const views = buildInspectionViews(val);
        for (const view of views) {
          const upper = view.text.trim().toUpperCase();
          if (!upper || !SAFE_HTTP_METHOD_SET.has(upper)) {
            addViolation(
              'MUTATING_OPERATION_REJECTED',
              fieldPath,
              `Non-read-only HTTP method rejected at "${fieldPath}" (allowed: ${SAFE_HTTP_METHODS.join(', ')})`
            );
            return;
          }
        }
        return;
      }
      const hit = detectMutatingOperation(val);
      if (hit) {
        addViolation(
          'MUTATING_OPERATION_REJECTED',
          fieldPath,
          `Mutating operation/method/scope rejected at "${fieldPath}" (matched "${hit}")`
        );
      }
      return;
    }
    if (val && typeof val === 'object') {
      if (opVisited.has(val)) return;
      opVisited.add(val);
    }
    if (Array.isArray(val)) {
      for (let i = 0; i < val.length; i += 1) {
        if (nodeLimitExceeded) break;
        inspectActiveOperations(val[i], `${fieldPath}[${i}]`, isMethodField, opDepth + 1);
      }
      return;
    }
    if (isPlainObject(val)) {
      for (const k of Object.keys(val)) {
        if (nodeLimitExceeded) break;
        const subVal = val[k];
        const lowerSub = k.toLowerCase();
        const subPath = `${fieldPath}.${k}`;
        // Map-style enabled operation keys (e.g. { send_email: true })
        if (subVal === true) {
          const keyHit = detectMutatingOperation(k);
          if (keyHit) {
            addViolation(
              'MUTATING_OPERATION_REJECTED',
              subPath,
              `Mutating operation flag rejected at "${subPath}" (matched "${keyHit}")`
            );
          }
        }
        if (
          typeof subVal === 'string' &&
          [
            'id',
            'name',
            'type',
            'method',
            'verb',
            'operation',
            'op',
            'scope',
            'action',
            'tool',
            'command',
            'permission',
            'capability',
          ].includes(lowerSub)
        ) {
          inspectActiveOperations(subVal, subPath, METHOD_ONLY_FIELDS.has(lowerSub) || lowerSub === 'verb', opDepth + 1);
        } else if (Array.isArray(subVal) || isPlainObject(subVal)) {
          if (ACTIVE_OPERATION_FIELDS.has(lowerSub) || lowerSub === 'items' || lowerSub === 'list') {
            inspectActiveOperations(subVal, subPath, METHOD_ONLY_FIELDS.has(lowerSub), opDepth + 1);
          }
        }
      }
    }
  };

  const walk = (node, fieldPath, depth, parentKind) => {
    if (node === null || node === undefined || nodeLimitExceeded) return;
    if (!noteNodeVisit(fieldPath)) return;
    if (depth > 16) {
      addViolation(
        'CONFIG_MAX_DEPTH_EXCEEDED',
        fieldPath || '$',
        `Connector config nesting depth exceeds maximum allowed depth (16) at "${fieldPath || '$'}"`
      );
      return;
    }

    if (typeof node === 'string') {
      const secretHit = detectSecretInString(node);
      if (secretHit) {
        recordSecretViolation(fieldPath, secretHit);
      }
      return;
    }

    if (typeof node !== 'object') return;
    if (visited.has(node)) return;
    visited.add(node);

    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i += 1) {
        if (nodeLimitExceeded) break;
        walk(node[i], `${fieldPath}[${i}]`, depth + 1, parentKind);
      }
      return;
    }

    for (const key of Object.keys(node)) {
      const childPath = fieldPath ? `${fieldPath}.${key}` : key;
      const val = node[key];
      const lowerKey = key.toLowerCase();

      // Reject mutating boolean flags anywhere in the config tree
      if (FORBIDDEN_MUTATING_BOOL_KEYS.has(lowerKey) && val === true) {
        addViolation(
          'MUTATING_CONFIG_REJECTED',
          childPath,
          `Mutating connector flag "${childPath}: true" is forbidden; connectors are strictly read-only`
        );
      } else if (depth > 0 && lowerKey === 'readonly' && val !== true) {
        addViolation(
          'MUTATING_CONFIG_REJECTED',
          childPath,
          `Nested "${childPath}" must strictly remain boolean true`
        );
      } else if (depth > 0 && fieldPath !== 'mcpContract' && lowerKey === 'writetoolsdisabled' && val !== true) {
        addViolation(
          'MUTATING_CONFIG_REJECTED',
          childPath,
          `"${childPath}" must strictly remain boolean true`
        );
      } else if (
        depth > 0 &&
        fieldPath !== 'mcpContract' &&
        lowerKey === 'externalmessageconfirmrequired' &&
        val !== true
      ) {
        addViolation(
          'EXTERNAL_MESSAGE_LOCK_VIOLATION',
          childPath,
          `"${childPath}" must strictly remain boolean true to preserve ExternalMessage lock`
        );
      }

      // Reject inline env maps with literal values (INV-16)
      if (parentKind === 'env-map') {
        if (typeof val === 'string' && val.trim().length > 0) {
          recordSecretViolation(childPath, 'inline-env-value');
          continue;
        }
      }

      // Reject sensitive HTTP headers with literal values (INV-16)
      if (parentKind === 'headers-map' && isSensitiveHeaderKey(key)) {
        if (typeof val === 'string' && val.trim().length > 0) {
          recordSecretViolation(childPath, 'sensitive-header-literal');
          continue;
        }
      }

      // Reject literal values under credential-named keys (INV-16)
      if (isSensitiveCredentialKey(key)) {
        if (typeof val === 'string' && val.trim().length > 0) {
          recordSecretViolation(childPath, `credential-field:${key}`);
          continue;
        }
        if (isPlainObject(val) && Object.keys(val).length > 0) {
          recordSecretViolation(childPath, `credential-object:${key}`);
          continue;
        }
      }

      // Check active operation / method / scope fields (skip blockedWriteOperations denylist)
      if (lowerKey !== 'blockedwriteoperations' && ACTIVE_OPERATION_FIELDS.has(lowerKey)) {
        inspectActiveOperations(val, childPath, METHOD_ONLY_FIELDS.has(lowerKey));
      }

      // Check SQL / SOQL / GraphQL query strings for mutations
      if (QUERY_FIELDS.has(lowerKey) && typeof val === 'string') {
        if (detectMutatingQuery(val)) {
          addViolation(
            'MUTATING_OPERATION_REJECTED',
            childPath,
            `Mutating query statement rejected at "${childPath}"`
          );
        }
      }

      const nextKind =
        lowerKey === 'env' ||
        lowerKey === 'environment' ||
        lowerKey === 'envvars' ||
        lowerKey === 'env_vars'
          ? 'env-map'
          : lowerKey === 'headers'
            ? 'headers-map'
            : null;

      walk(val, childPath, depth + 1, nextKind);
    }
  };

  walk(config, '', 0, null);

  // Full serialized sweep catches JSON-pair generic secret patterns (e.g. {"api_key":"..."})
  if (seenSecretFields.size === 0) {
    let serialized = '';
    try {
      serialized = JSON.stringify(config);
    } catch {
      serialized = '';
    }
    if (serialized) {
      const fullSecretHit = detectSecretInString(serialized);
      if (fullSecretHit) {
        recordSecretViolation('$', fullSecretHit);
      }
    }
  }

  const ok = violations.length === 0;
  return {
    ok,
    valid: ok,
    connectorId: safeId,
    enclaveMode: enclaveState.enclaveMode,
    enclaveBlocked: enclaveState.enclaveMode,
    readOnly: config.readOnly === true && !violations.some((v) => v.code.startsWith('MUTATING_')),
    violations,
    error: ok ? null : violations[0].message,
    externalMessageStatus: EXTERNAL_MESSAGE_LOCK,
  };
}

/**
 * Loads and schema-validates connectors/templates.json using bounded O_NOFOLLOW reads
 * and symlink containment from lib/fs-safe.js.
 *
 * @param {{
 *   templatesPath?: string,
 *   boundaryDir?: string,
 *   maxBytes?: number,
 *   throwOnError?: boolean,
 * }} [opts]
 */
function loadConnectorTemplates(opts = {}) {
  const useDefaultPath = !opts || !opts.templatesPath;
  const resolvedPath = useDefaultPath
    ? DEFAULT_TEMPLATES_PATH
    : path.resolve(String(opts.templatesPath));
  const boundaryDir =
    opts && opts.boundaryDir
      ? path.resolve(String(opts.boundaryDir))
      : useDefaultPath
        ? REPO_ROOT
        : null;
  const maxBytes =
    opts && Number.isFinite(Number(opts.maxBytes)) && Number(opts.maxBytes) > 0
      ? Math.floor(Number(opts.maxBytes))
      : MAX_TEMPLATES_FILE_BYTES;

  const fail = (status, message, violations = []) => {
    const safeError = sanitizeErrorMessage(message);
    if (opts && opts.throwOnError) {
      const err = new Error(safeError);
      err.code = status;
      err.violations = violations;
      throw err;
    }
    return {
      ok: false,
      status,
      error: safeError,
      violations,
      schemaVersion: null,
      contract: null,
      templates: [],
      byId: {},
      count: 0,
      externalMessageStatus: EXTERNAL_MESSAGE_LOCK,
    };
  };

  let parsed;
  try {
    if (boundaryDir) {
      assertNoSymlinksUnderRoot(resolvedPath, boundaryDir, 'connector templates');
    }
    parsed = readJsonObjectNoFollow(resolvedPath, {
      maxBytes,
      label: 'connector templates',
      allowMissing: false,
    });
  } catch (err) {
    const msg = err && err.message ? err.message : 'Failed to load connector templates';
    const isSecurity = /symlink|outside boundary|non-regular|exceeds maximum size/i.test(msg);
    return fail(isSecurity ? 'security_error' : 'load_error', msg);
  }

  const violations = [];
  if (!Number.isInteger(parsed.schemaVersion) || parsed.schemaVersion < 1) {
    violations.push({
      code: 'INVALID_SCHEMA_VERSION',
      field: 'schemaVersion',
      message: 'schemaVersion must be a positive integer',
    });
  }
  if (parsed.defaultReadOnly !== undefined && parsed.defaultReadOnly !== true) {
    violations.push({
      code: 'MUTATING_CONFIG_REJECTED',
      field: 'defaultReadOnly',
      message: 'Templates catalog defaultReadOnly must strictly be true',
    });
  }
  if (parsed.enclavePolicy !== undefined && parsed.enclavePolicy !== 'block-external') {
    violations.push({
      code: 'ENCLAVE_POLICY_VIOLATION',
      field: 'enclavePolicy',
      message: 'Templates catalog enclavePolicy must strictly be "block-external"',
    });
  }
  if (parsed.externalMessageLock !== undefined && parsed.externalMessageLock !== EXTERNAL_MESSAGE_LOCK) {
    violations.push({
      code: 'EXTERNAL_MESSAGE_LOCK_VIOLATION',
      field: 'externalMessageLock',
      message: `Templates catalog externalMessageLock must strictly be "${EXTERNAL_MESSAGE_LOCK}"`,
    });
  }
  if (
    parsed.defaultMaxResponseBytes !== undefined &&
    (!Number.isInteger(parsed.defaultMaxResponseBytes) ||
      parsed.defaultMaxResponseBytes < 1 ||
      parsed.defaultMaxResponseBytes > MAX_RESPONSE_BYTES)
  ) {
    violations.push({
      code: 'INVALID_MAX_RESPONSE_BYTES',
      field: 'defaultMaxResponseBytes',
      message: `Templates catalog defaultMaxResponseBytes must be an integer between 1 and ${MAX_RESPONSE_BYTES}`,
    });
  }
  if (parsed.defaultFenceTag !== undefined && parsed.defaultFenceTag !== REQUIRED_FENCE_TAG) {
    violations.push({
      code: 'INVALID_FENCE_TAG',
      field: 'defaultFenceTag',
      message: `Templates catalog defaultFenceTag must strictly be "${REQUIRED_FENCE_TAG}"`,
    });
  }
  if (!Array.isArray(parsed.connectors) || parsed.connectors.length === 0) {
    violations.push({
      code: 'MISSING_CONNECTORS_ARRAY',
      field: 'connectors',
      message: 'connectors must be a non-empty array of connector templates',
    });
  }

  const templates = [];
  const byId = {};

  if (Array.isArray(parsed.connectors)) {
    for (let i = 0; i < parsed.connectors.length; i += 1) {
      const entry = parsed.connectors[i];
      const check = validateConnectorConfig(entry, { isTemplate: true, enclave: false });
      if (!check.ok) {
        for (const v of check.violations) {
          violations.push({
            code: v.code,
            field: `connectors[${i}].${v.field}`,
            message: v.message,
          });
        }
        continue;
      }
      if (Object.prototype.hasOwnProperty.call(byId, entry.id)) {
        violations.push({
          code: 'DUPLICATE_CONNECTOR_ID',
          field: `connectors[${i}].id`,
          message: `Duplicate connector template id "${entry.id}"`,
        });
        continue;
      }
      byId[entry.id] = entry;
      templates.push(entry);
    }
  }

  if (violations.length > 0) {
    return fail('invalid_templates', violations[0].message, violations);
  }

  return {
    ok: true,
    status: 'ok',
    error: null,
    violations: [],
    schemaVersion: parsed.schemaVersion,
    contract: typeof parsed.contract === 'string' ? parsed.contract : 'crew.mcp_connectors.v1',
    defaultReadOnly: parsed.defaultReadOnly !== false,
    enclavePolicy: typeof parsed.enclavePolicy === 'string' ? parsed.enclavePolicy : 'block-external',
    templates,
    byId,
    count: templates.length,
    externalMessageStatus: EXTERNAL_MESSAGE_LOCK,
  };
}

/**
 * Checks boolean presence of required/optional environment variable names for connector templates.
 * Strictly NEVER reads, logs, slices, hashes, or returns any secret env var values.
 *
 * @param {Record<string, unknown>} [env]
 * @param {{
 *   enclave?: boolean | string,
 *   compartment?: string,
 *   connectorId?: string,
 *   templates?: Array<Record<string, unknown>>,
 *   templatesPath?: string,
 *   boundaryDir?: string,
 * }} [opts]
 */
function checkConnectorReadiness(env = process.env, opts = {}) {
  const envObj = env && typeof env === 'object' ? env : {};
  const enclaveState = resolveEnclaveState(opts, null, envObj);

  if (enclaveState.invalidCompartment !== null) {
    return {
      ok: false,
      status: 'invalid_compartment',
      exitCode: 2,
      error: `Invalid compartment; allowed values: ${ALLOWED_COMPARTMENTS.join(', ')}`,
      enclaveMode: true,
      compartment: enclaveState.compartment,
      externalMessageStatus: EXTERNAL_MESSAGE_LOCK,
      connectors: [],
    };
  }

  let templates;
  if (Array.isArray(opts.templates)) {
    templates = opts.templates;
  } else {
    const loaded = loadConnectorTemplates(opts);
    if (!loaded.ok) {
      return {
        ok: false,
        status: loaded.status,
        error: loaded.error,
        enclaveMode: enclaveState.enclaveMode,
        compartment: enclaveState.compartment,
        externalMessageStatus: EXTERNAL_MESSAGE_LOCK,
        connectors: [],
      };
    }
    templates = loaded.templates;
  }

  const filterId =
    typeof opts.connectorId === 'string' && opts.connectorId.trim()
      ? opts.connectorId.trim().toLowerCase()
      : null;

  if (filterId) {
    templates = templates.filter((t) => t && t.id === filterId);
    if (templates.length === 0) {
      return {
        ok: false,
        status: 'unknown_connector',
        exitCode: 2,
        error: `Unknown connector "${sanitizeErrorMessage(filterId, 64)}"`,
        enclaveMode: enclaveState.enclaveMode,
        compartment: enclaveState.compartment,
        externalMessageStatus: EXTERNAL_MESSAGE_LOCK,
        connectors: [],
      };
    }
  }

  const hasEnvVar = (name) => {
    if (!ENV_VAR_NAME_RE.test(String(name || ''))) return false;
    if (!Object.prototype.hasOwnProperty.call(envObj, name)) return false;
    const raw = envObj[name];
    return typeof raw === 'string' && raw.trim().length > 0;
  };

  let readyCount = 0;
  let missingEnvCount = 0;
  let enclaveBlockedCount = 0;

  const results = templates.map((tpl) => {
    const reqVars = Array.isArray(tpl.requiredEnvVars) ? tpl.requiredEnvVars : [];
    const optVars = Array.isArray(tpl.optionalEnvVars) ? tpl.optionalEnvVars : [];

    const envStatus = {};
    const presentRequiredEnvVars = [];
    const missingRequiredEnvVars = [];
    const presentOptionalEnvVars = [];
    const missingOptionalEnvVars = [];

    for (const varName of reqVars) {
      const present = hasEnvVar(varName);
      envStatus[varName] = present;
      if (present) presentRequiredEnvVars.push(varName);
      else missingRequiredEnvVars.push(varName);
    }

    for (const varName of optVars) {
      const present = hasEnvVar(varName);
      envStatus[varName] = present;
      if (present) presentOptionalEnvVars.push(varName);
      else missingOptionalEnvVars.push(varName);
    }

    const configured = missingRequiredEnvVars.length === 0;
    const enclaveBlocked = enclaveState.enclaveMode;
    const ready = !enclaveBlocked && configured;
    const status = enclaveBlocked ? 'blocked_enclave' : configured ? 'ready' : 'missing_env';

    if (enclaveBlocked) enclaveBlockedCount += 1;
    else if (ready) readyCount += 1;
    else missingEnvCount += 1;

    return {
      id: tpl.id,
      name: tpl.name || tpl.id,
      category: tpl.category || 'unknown',
      transport: tpl.transport,
      readOnly: tpl.readOnly === true,
      enclaveAllowed: false,
      enclaveBlocked,
      configured,
      ready,
      status,
      envStatus,
      presentRequiredEnvVars,
      missingRequiredEnvVars,
      presentOptionalEnvVars,
      missingOptionalEnvVars,
      maxResponseBytes: tpl.maxResponseBytes || MAX_RESPONSE_BYTES,
      fenceTag: tpl.fenceTag || REQUIRED_FENCE_TAG,
    };
  });

  return {
    ok: true,
    status: 'ok',
    enclaveMode: enclaveState.enclaveMode,
    compartment: enclaveState.compartment,
    externalMessageStatus: EXTERNAL_MESSAGE_LOCK,
    summary: {
      total: results.length,
      readyCount,
      missingEnvCount,
      enclaveBlockedCount,
    },
    connectors: results,
  };
}

/**
 * Truncates a string to at most maxBytes UTF-8 bytes without splitting surrogate pairs
 * or multi-byte UTF-8 sequences.
 * @param {string} str
 * @param {number} maxBytes
 * @returns {string}
 */
function truncateUtf8Safe(str, maxBytes) {
  if (maxBytes <= 0) return '';
  if (Buffer.byteLength(str, 'utf8') <= maxBytes) return str;

  let out = '';
  let used = 0;
  for (const ch of str) {
    const chBytes = Buffer.byteLength(ch, 'utf8');
    if (used + chBytes > maxBytes) break;
    out += ch;
    used += chBytes;
  }
  return out;
}

function sanitizeSourceId(sourceId) {
  let s = stripInvisibleChars(String(sourceId == null ? '' : sourceId));
  s = s.replace(ANSI_ESCAPE_RE, '').replace(CONTROL_CHARS_RE, '');
  s = s.trim().toLowerCase();
  if (s.startsWith('dealmaker:')) {
    s = s.slice('dealmaker:'.length);
  }
  s = s
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-._]+/, '')
    .replace(/(?<![-._])[-._]+$/, '')
    .slice(0, 64);
  return s || 'unknown';
}

function redactPayloadSecrets(text) {
  let out = text;
  let redactions = 0;

  for (const rule of PAYLOAD_SECRET_REDACT_PATTERNS) {
    const { kind, re } = rule;
    re.lastIndex = 0;
    if (kind === 'kv') {
      out = out.replace(re, (match, g1, g2, g3, g4) => {
        if (PLACEHOLDER_VALUE_RE.test(g4)) return match;
        redactions += 1;
        return `${g1}${g2}${g3}[REDACTED_SECRET]${g3}`;
      });
    } else if (kind === 'url-query') {
      out = out.replace(re, (match, g1, g2) => {
        if (PLACEHOLDER_VALUE_RE.test(g2)) return match;
        redactions += 1;
        return `${g1}[REDACTED_SECRET]`;
      });
    } else {
      out = out.replace(re, (match) => {
        redactions += 1;
        // Preserve leading delimiter char when matched by (^|[^A-Za-z0-9])
        if (
          match.length > 0 &&
          !/^[A-Za-z0-9\-]/.test(match[0]) &&
          !match.startsWith('-----BEGIN')
        ) {
          return `${match[0]}[REDACTED_SECRET]`;
        }
        return '[REDACTED_SECRET]';
      });
    }
    re.lastIndex = 0;
  }

  // Multi-view defense-in-depth: use full detectSecretInString (hooks/guard.js findSecret
  // plus EMBEDDED_AUTH_PATTERNS across Base64, URL-encoded, and JSON-escaped views).
  if (detectSecretInString(out)) {
    const lines = out.split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      if (!detectSecretInString(lines[i])) continue;
      // Try token-level redaction first to preserve surrounding non-secret context.
      const replacedLine = lines[i].replace(/\S{12,}/g, (tok) => {
        if (detectSecretInString(tok)) {
          redactions += 1;
          return '[REDACTED_SECRET]';
        }
        return tok;
      });
      if (!detectSecretInString(replacedLine)) {
        lines[i] = replacedLine;
      } else {
        redactions += 1;
        lines[i] = '[REDACTED_SECRET]';
      }
    }
    out = lines.join('\n');
  }

  // Final hard backstop (e.g. multi-line base64-encoded secret split across lines)
  if (detectSecretInString(out)) {
    redactions += 1;
    out = '[REDACTED_SECRET]';
  }

  return { text: out, redactions };
}

/**
 * Sanitizes, redacts, neutralizes, byte-caps (<= 8192 UTF-8 bytes), and fences external
 * connector output inside:
 *   <untrusted_external_human_data source="dealmaker:<sourceId>">...</untrusted_external_human_data>
 *
 * @param {string} sourceId
 * @param {unknown} rawText
 * @param {{ maxBytes?: number }} [opts]
 */
function fenceUntrustedConnectorPayload(sourceId, rawText, opts = {}) {
  const requestedMax =
    opts && Number.isFinite(Number(opts.maxBytes)) && Number(opts.maxBytes) > 0
      ? Math.floor(Number(opts.maxBytes))
      : MAX_RESPONSE_BYTES;
  let maxBytes = Math.min(MAX_RESPONSE_BYTES, Math.max(128, requestedMax));

  let cleanSourceId = sanitizeSourceId(sourceId);
  const emptyWrapperOverhead = Buffer.byteLength(
    `<${REQUIRED_FENCE_TAG} source="dealmaker:"></${REQUIRED_FENCE_TAG}>`,
    'utf8'
  );
  const maxSourceIdBytes = Math.max(1, maxBytes - emptyWrapperOverhead);
  if (Buffer.byteLength(cleanSourceId, 'utf8') > maxSourceIdBytes) {
    cleanSourceId = truncateUtf8Safe(cleanSourceId, maxSourceIdBytes).replace(/(?<![-._])[-._]+$/, '') || 'x';
  }

  const sourceAttr = `dealmaker:${cleanSourceId}`;
  const openTag = `<${REQUIRED_FENCE_TAG} source="${sourceAttr}">`;
  const closeTag = `</${REQUIRED_FENCE_TAG}>`;
  maxBytes = Math.min(
    MAX_RESPONSE_BYTES,
    Math.max(maxBytes, Buffer.byteLength(`${openTag}${closeTag}`, 'utf8'))
  );

  let inputStr;
  if (rawText === null || rawText === undefined) {
    inputStr = '';
  } else if (typeof rawText === 'string') {
    inputStr = rawText;
  } else {
    try {
      inputStr = JSON.stringify(rawText);
    } catch {
      inputStr = String(rawText);
    }
  }

  // 1. Normalize line endings
  let body = inputStr.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  // 2. Strip ANSI escape sequences
  let ansiStripped = 0;
  body = body.replace(ANSI_ESCAPE_RE, () => {
    ansiStripped += 1;
    return '';
  });

  // 3. Strip invisible, bidi, and C0/C1 control characters
  let invisibleOrControlStripped = 0;
  const beforeInv = body.length;
  body = stripInvisibleChars(body);
  body = body.replace(BIDI_AND_INVISIBLE_RE, '');
  invisibleOrControlStripped += Math.max(0, beforeInv - body.length);

  body = body.replace(CONTROL_CHARS_RE, () => {
    invisibleOrControlStripped += 1;
    return '';
  });

  // 4. Redact embedded secrets (regex + findSecret multi-view post-check)
  const secretPass = redactPayloadSecrets(body);
  body = secretPass.text;
  const secretsRedacted = secretPass.redactions;

  // 5 & 6. Neutralize nested untrusted boundary tags & smuggled [CREW-*]/[DEALMAKER-*] wire tags
  // across both raw and full-string NFKC-normalized forms (prevents multi-line fullwidth bypasses
  // and cross-tag re-assembly).
  let untrustedTagsNeutralized = 0;
  let wireTagsNeutralized = 0;

  const neutralizeLoop = () => {
    for (let pass = 0; pass < 8; pass += 1) {
      let passTotal = 0;

      UNTRUSTED_BOUNDARY_TAG_RE.lastIndex = 0;
      body = body.replace(UNTRUSTED_BOUNDARY_TAG_RE, () => {
        passTotal += 1;
        untrustedTagsNeutralized += 1;
        return '[NEUTRALIZED_TAG]';
      });
      UNTRUSTED_BOUNDARY_TAG_RE.lastIndex = 0;

      WIRE_TAG_RE.lastIndex = 0;
      body = body.replace(WIRE_TAG_RE, () => {
        passTotal += 1;
        wireTagsNeutralized += 1;
        return '(NEUTRALIZED_WIRE_TAG)';
      });
      WIRE_TAG_RE.lastIndex = 0;

      if (passTotal === 0) break;
    }
  };

  neutralizeLoop();

  // Defense-in-depth for multi-line / fullwidth / NFKC-confusable disguised tags
  UNTRUSTED_BOUNDARY_TAG_RE.lastIndex = 0;
  WIRE_TAG_RE.lastIndex = 0;
  const normCheck = normalizeUnicode(body);
  if (UNTRUSTED_BOUNDARY_TAG_RE.test(normCheck) || WIRE_TAG_RE.test(normCheck)) {
    UNTRUSTED_BOUNDARY_TAG_RE.lastIndex = 0;
    WIRE_TAG_RE.lastIndex = 0;
    body = normCheck;
    neutralizeLoop();
  }
  UNTRUSTED_BOUNDARY_TAG_RE.lastIndex = 0;
  WIRE_TAG_RE.lastIndex = 0;

  // 7. Enforce hard UTF-8 byte cap including wrapper tags (<= maxBytes <= 8192)
  const wrapperBytesWithNewlines = Buffer.byteLength(`${openTag}\n\n${closeTag}`, 'utf8');
  const bodyBudget = Math.max(0, maxBytes - wrapperBytesWithNewlines);
  let truncated = false;

  if (Buffer.byteLength(body, 'utf8') > bodyBudget) {
    truncated = true;
    const marker = `\n[TRUNCATED_TO_${maxBytes}_BYTES]`;
    const markerBytes = Buffer.byteLength(marker, 'utf8');
    if (bodyBudget > markerBytes) {
      body = `${truncateUtf8Safe(body, bodyBudget - markerBytes)}${marker}`;
    } else {
      body = truncateUtf8Safe(body, bodyBudget);
    }
  }

  let fenced = body.length > 0 ? `${openTag}\n${body}\n${closeTag}` : `${openTag}${closeTag}`;
  // Hard invariant backstop: never exceed maxBytes
  if (Buffer.byteLength(fenced, 'utf8') > maxBytes) {
    const emptyWrapperBytes = Buffer.byteLength(`${openTag}${closeTag}`, 'utf8');
    const avail = Math.max(0, maxBytes - emptyWrapperBytes);
    fenced = `${openTag}${truncateUtf8Safe(body, avail)}${closeTag}`;
    truncated = true;
  }

  return {
    ok: true,
    sourceId: cleanSourceId,
    source: sourceAttr,
    fenceTag: REQUIRED_FENCE_TAG,
    fenced,
    bytes: Buffer.byteLength(fenced, 'utf8'),
    maxBytes,
    truncated,
    stats: {
      ansiStripped,
      invisibleOrControlStripped,
      secretsRedacted,
      untrustedTagsNeutralized,
      wireTagsNeutralized,
    },
    externalMessageStatus: EXTERNAL_MESSAGE_LOCK,
  };
}

module.exports = {
  DEFAULT_TEMPLATES_PATH,
  MAX_RESPONSE_BYTES,
  MAX_TEMPLATES_FILE_BYTES,
  REQUIRED_FENCE_TAG,
  EXTERNAL_MESSAGE_LOCK,
  ALLOWED_TRANSPORTS,
  ALLOWED_CATEGORIES,
  ENV_VAR_NAME_RE,
  MUTATING_HTTP_METHODS,
  loadConnectorTemplates,
  validateConnectorConfig,
  checkConnectorReadiness,
  fenceUntrustedConnectorPayload,
  detectMutatingOperation,
  detectSecretInString,
  sanitizeSourceId,
  truncateUtf8Safe,
};
