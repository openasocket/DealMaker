'use strict';
const _act = require('./activation');
// DealMaker (Quota Quincy) PreToolUse Gatekeeper Guard (hooks/guard.js).
// Enforces VIBES .ai-audit/ immutability (including symlink realpath & ln -s source args),
// .crew.json executive policy write-protection (including symlink realpath & ln -s source args),
// Codex apply_patch & Grok tool coverage, single-owner .dealmaker.json / sibling Crew store /
// .rainmaker-inbox.jsonl censorship & sizing, Anti-Memory-Poisoning & Hard Compliance Compartment Wall,
// ExternalMessage confirmation lock, hardcoded + generic secret scanning & unsafe shell/code guards
// at default `full` level (EL-01, EL-04), and paranoid Pipeline-Truth blocking.
// Zero external dependencies.

const fs = require('fs');
const path = require('path');
const {
  normalizeLevel,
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

const FILE_TOOLS = new Set([
  'write',
  'edit',
  'multiedit',
  'multi_edit',
  'notebookedit',
  'notebook_edit',
  'write_file',
  'edit_file',
  'create_file',
  'search_replace',
  'apply_patch',
  'patch_file',
]);

const FULL_WRITE_TOOLS = new Set(['write', 'write_file', 'create_file']);

const SHELL_TOOLS = new Set([
  'bash',
  'shell',
  'run_command',
  'run_terminal_command',
  'terminal',
  'exec_command',
  'shell_command',
]);

// Linear-time candidate matcher for any persona dot-store filename in Shell commands;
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

const BASH_MUTATION_SIMPLE_RE =
  /(?:>>?|1>|2>|&>|\b(?:rm|mv|cp|chmod|chown|truncate|dd|ln|unlink|shred|tee|install|touch|mkdir|rmdir|sqlite3)\b)/i;

const INLINE_FS_SIMPLE_RE =
  /\b(?:writeFile|writeFileSync|appendFile|appendFileSync|unlink|unlinkSync|rmSync|rmdirSync|renameSync|truncateSync|copyFileSync|symlinkSync|symlink|createWriteStream|os\.remove|os\.unlink|os\.symlink|shutil\.rmtree)\b/i;

const OUTBOUND_DIRECT_TOOL_RE =
  /^(?:ExternalMessage|send_?email|send_?message|send_?dm|post_?slack|send_?outreach|create_?calendar_?invite)$/i;

const OUTBOUND_MCP_KEYWORD_RE =
  /(?:mail|email|send|slack|linkedin|hubspot|salesforce|crm|outreach|calendar|twilio|postmark|sendgrid|mailgun|gmail|outlook)/i;

function isOutboundToolName(toolName) {
  const raw = String(toolName || '');
  if (OUTBOUND_DIRECT_TOOL_RE.test(raw)) return true;
  if (raw.toLowerCase().startsWith('mcp__') && OUTBOUND_MCP_KEYWORD_RE.test(raw)) return true;
  return false;
}

function isIdentChar(ch) {
  if (!ch) return false;
  const c = ch.charCodeAt(0);
  return (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;
}

// Strictly O(N) equivalents of /\bopen\s*\([^)]*['"][wax+]/i and /\bPath\([^)]+\)\.write_/i
function hasOpenWriteCall(text) {
  const lower = String(text || '').toLowerCase();
  let pos = 0;
  while (pos < lower.length) {
    const idx = lower.indexOf('open', pos);
    if (idx === -1) return false;
    if (idx > 0 && isIdentChar(lower[idx - 1])) {
      pos = idx + 4;
      continue;
    }
    let j = idx + 4;
    while (j < lower.length && (lower[j] === ' ' || lower[j] === '\t' || lower[j] === '\r' || lower[j] === '\n')) {
      j += 1;
    }
    if (lower[j] !== '(') {
      pos = idx + 4;
      continue;
    }
    const closeIdx = lower.indexOf(')', j + 1);
    const limit = closeIdx === -1 ? lower.length : closeIdx;
    for (let k = j + 1; k + 1 < limit; k += 1) {
      const q = lower[k];
      if (q === '\'' || q === '"') {
        const mode = lower[k + 1];
        if (mode === 'w' || mode === 'a' || mode === 'x' || mode === '+') {
          return true;
        }
      }
    }
    if (closeIdx === -1) return false;
    pos = closeIdx + 1;
  }
  return false;
}

function hasPathWriteCall(text) {
  const lower = String(text || '').toLowerCase();
  let pos = 0;
  while (pos < lower.length) {
    const idx = lower.indexOf('path(', pos);
    if (idx === -1) return false;
    if (idx > 0 && isIdentChar(lower[idx - 1])) {
      pos = idx + 5;
      continue;
    }
    const closeIdx = lower.indexOf(')', idx + 5);
    if (closeIdx === -1) return false;
    if (closeIdx > idx + 5 && lower.startsWith('.write_', closeIdx + 1)) {
      return true;
    }
    pos = closeIdx + 1;
  }
  return false;
}

function hasInlineFsMutation(seg) {
  return INLINE_FS_SIMPLE_RE.test(seg) || hasPathWriteCall(seg) || hasOpenWriteCall(seg);
}

function hasBashMutation(command) {
  const raw = String(command || '');
  if (!raw) return false;
  if (BASH_MUTATION_SIMPLE_RE.test(raw)) return true;
  for (const seg of splitShellSegments(raw)) {
    if (/\bsed\s/i.test(seg) && /(?:^|[\s"'(=])(?:-i\b|--in-place\b)/i.test(seg)) return true;
    if (/\bperl\s/i.test(seg) && /(?:^|[\s"'(=])-[a-z]*i\b/i.test(seg)) return true;
    if (/\b(?:node|python3?|ruby)\b/i.test(seg) && hasInlineFsMutation(seg)) return true;
  }
  return false;
}

const OUTBOUND_BASH_HOST_RE =
  /(?:api\.sendgrid\.com|sendgrid\.com\/v\d+\/mail|api\.(?:eu\.)?mailgun\.net|mailgun\.org|api\.postmarkapp\.com|api\.resend\.com|email\.[a-z0-9-]+\.amazonaws\.com|api\.hubapi\.com|hubspot\.com\/(?:crm|marketing|email)|salesforce\.com\/services|force\.com\/services|api\.outreach\.io|api\.salesloft\.com|api\.apollo\.io|api\.linkedin\.com|linkedin\.com\/voyager|hooks\.slack\.com|slack\.com\/api\/chat\.postMessage|graph\.microsoft\.com\/v1\.0\/(?:me|users)\/[^/\s]{0,128}sendMail|gmail\.googleapis\.com\/gmail\/v1\/users\/[^/\s]{0,128}messages\/send|\bsmtps?:\/\/|--mail-(?:from|rcpt)\b)/i;

const OUTBOUND_BASH_CLI_RE = /\b(?:sendmail|msmtp|mailx|mutt|ssmtp|swaks|nodemailer)\b/i;

const SECRET_RULES = [
  { name: 'private-key', re: /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY-----/ },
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

// EL-04: GENERIC_SECRET active at default `full` level (not hidden behind paranoid)
const GENERIC_SECRET =
  /\b(?:password|passwd|secret|api[_-]?key|secret[_-]?key|client[_-]?secret|access[_-]?token|auth[_-]?token|db[_-]?password)\b\s*[:=]\s*["'`]([^"'`\s]{8,})["'`]/i;

const PLACEHOLDER_CREDENTIAL_RE =
  /(example|changeme|change_me|dummy|placeholder|your[_-]|xxxx|\*\*\*\*|0{6,}|<[^<>]+>|\$\{|process\.env|os\.environ|getenv|test|fake|redacted)/i;

// EL-04: UNSAFE_SHELL & UNSAFE_CODE active at default `full` level (not hidden behind paranoid)
const TLS_ENV_DISABLE_RE =
  /\bNODE_TLS_REJECT_UNAUTHORIZED\s*=\s*['"]?0['"]?|\bGIT_SSL_NO_VERIFY\s*=\s*['"]?(?:1|true)['"]?/i;

const GIT_NO_VERIFY_RE = /(?:^|[\s"'(=])--no-verify(?=$|[\s"'=;|&)])/i;

function findUnsafeShellOp(command) {
  const raw = String(command || '');
  if (!raw) return null;

  // 1. pipe-to-shell: curl/wget piped into sh/bash/zsh/dash/ksh/ash within the same pipeline
  for (const line of raw.split(/\r?\n/)) {
    if (!line.includes('|')) continue;
    for (const chain of line.split(/;|&&|\|\|/)) {
      if (!chain.includes('|')) continue;
      const stages = chain.split('|');
      let sawFetch = false;
      for (const stage of stages) {
        if (sawFetch && /^\s*(?:sudo\s+)?(?:ba|z|da|k|a)?sh\b/i.test(stage)) {
          return 'pipe-to-shell';
        }
        if (/\b(?:curl|wget)\b/i.test(stage)) {
          sawFetch = true;
        }
      }
    }
  }

  // 2. tls-disabled-shell
  if (TLS_ENV_DISABLE_RE.test(raw)) {
    return 'tls-disabled-shell';
  }
  for (const line of raw.split(/\r?\n/)) {
    const gitCfgIdx = line.search(/\bgit\s+config\b/i);
    if (gitCfgIdx !== -1 && /\bhttp\.sslVerify\s+false\b/i.test(line.slice(gitCfgIdx))) {
      return 'tls-disabled-shell';
    }
  }

  // 3. segment-scoped checks: curl -k/--insecure & world-writable chmod
  for (const seg of splitShellSegments(raw)) {
    if (/\bcurl\b/i.test(seg) && /(?:^|\s)(?:-k|--insecure)\b/i.test(seg)) {
      return 'tls-disabled-shell';
    }
    if (/\bchmod\s/i.test(seg) && /(?:^|\s)(?:0?777|a\+rwx|o\+w)(?=$|\s|[,;])/i.test(seg)) {
      return 'world-writable-chmod';
    }
  }

  // 4. git-no-verify
  if (GIT_NO_VERIFY_RE.test(raw)) {
    return 'git-no-verify';
  }

  return null;
}

const UNSAFE_CODE = [
  {
    name: 'tls-disabled-code',
    re: /\bverify\s*=\s*False\b|\brejectUnauthorized\s*:\s*false\b|\bInsecureSkipVerify\s*:\s*true\b|\bNODE_TLS_REJECT_UNAUTHORIZED\s*=\s*['"]?0['"]?|CURLOPT_SSL_VERIFYPEER\s*,\s*(?:false|0)/,
  },
];

function normalizeTool(toolName) {
  return String(toolName || '').trim().toLowerCase();
}

function isFileTool(toolName) {
  return FILE_TOOLS.has(normalizeTool(toolName));
}

function isFullWriteTool(toolName) {
  return FULL_WRITE_TOOLS.has(normalizeTool(toolName));
}

function isShellTool(toolName) {
  return SHELL_TOOLS.has(normalizeTool(toolName));
}

function stripInvisible(str) {
  return String(str || '').replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, '');
}

function decodePathEscapes(str) {
  let s = String(str || '');
  if (s.includes('\\u') || s.includes('\\x') || s.includes('\\/')) {
    s = s
      .replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
      .replace(/\\x([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
      .replace(/\\\//g, '/');
  }
  if (s.includes('%')) {
    try {
      s = decodeURIComponent(s);
    } catch {
      s = s.replace(/%([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
    }
  }
  return s;
}

function normalizePosixPath(rawPath, cwdPosix = '') {
  let s = stripInvisible(String(rawPath || '')).trim();
  if (!s) return '';
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1);
  }
  s = decodePathEscapes(s).replace(/\\/g, '/');
  if (!s) return '';
  if (cwdPosix && !s.startsWith('/') && !/^[A-Za-z]:\//.test(s)) {
    return path.posix.normalize(path.posix.join(cwdPosix, s));
  }
  return path.posix.normalize(s);
}

/**
 * Resolves symlinks on existing files or nearest existing ancestor directories (`fs.realpathSync`)
 * so writing through a symlink pointing into `.ai-audit/**`, `.crew.json`, or sibling stores
 * cannot evade guards (`EL-01`).
 */
function resolveRealPathBestEffort(rawPath, cwd = process.cwd()) {
  const norm = normalizePosixPath(rawPath);
  if (!norm) return '';
  const abs = path.isAbsolute(norm) ? norm : path.resolve(cwd || process.cwd(), norm);
  try {
    return fs.realpathSync(abs).replace(/\\/g, '/');
  } catch {
    // Leaf may not exist yet; walk up to nearest existing parent and resolve its realpath.
    const suffix = [];
    let cur = abs;
    for (let depth = 0; depth < 32; depth += 1) {
      const parent = path.dirname(cur);
      if (parent === cur) break;
      suffix.unshift(path.basename(cur));
      cur = parent;
      try {
        const realParent = fs.realpathSync(cur);
        return path.join(realParent, ...suffix).replace(/\\/g, '/');
      } catch {
        continue;
      }
    }
    return abs.replace(/\\/g, '/');
  }
}

function sanitizeFilenameForCheck(base) {
  let s = String(base || '').trim();
  const lastSlash = s.lastIndexOf('/');
  const colonIdx = s.indexOf(':', lastSlash + 1);
  if (colonIdx !== -1) {
    s = s.slice(0, colonIdx);
  }
  return s.replace(/(?<![. ])[. ]+$/, '');
}

function extractApplyPatchTargets(patchText) {
  const paths = [];
  const text = String(patchText || '');
  const re = /^\*\*\*\s+(?:Update File|Add File|Delete File|Move to):\s*(.+)$/gm;
  let m;
  while ((m = re.exec(text)) !== null) {
    const p = m[1].trim();
    if (p) paths.push(p);
  }
  return paths;
}

function extractFilePaths(toolName, toolInput = {}) {
  const t = normalizeTool(toolName);
  const i = toolInput && typeof toolInput === 'object' ? toolInput : {};
  if (t === 'apply_patch' || t === 'patch_file') {
    const rawPatch = String(i.patch ?? i.input ?? i.content ?? i.diff ?? '');
    const targets = extractApplyPatchTargets(rawPatch);
    const direct = String(i.file_path || i.filePath || i.path || i.Path || '');
    if (direct) targets.push(direct);
    return [...new Set(targets)];
  }
  const single = String(
    i.file_path ||
      i.path ||
      i.Path ||
      i.filePath ||
      i.notebook_path ||
      i.notebookPath ||
      i.target_file ||
      ''
  );
  return single ? [single] : [];
}

function getTargetPath(toolInput = {}, toolName = '') {
  const paths = toolName ? extractFilePaths(toolName, toolInput) : extractFilePaths('Write', toolInput);
  return normalizePosixPath(paths[0] || '');
}

function payload(toolName, toolInput = {}) {
  if (!toolInput || typeof toolInput !== 'object') {
    return String(toolInput || '');
  }
  const t = normalizeTool(toolName);
  switch (t) {
    case 'write':
    case 'write_file':
    case 'create_file':
      return String(toolInput.content !== undefined ? toolInput.content : toolInput.Content !== undefined ? toolInput.Content : '');
    case 'edit':
    case 'edit_file':
    case 'search_replace':
      return String(
        toolInput.new_string !== undefined
          ? toolInput.new_string
          : toolInput.newString !== undefined
            ? toolInput.newString
            : toolInput.replacement !== undefined
              ? toolInput.replacement
              : toolInput.Replacement !== undefined
                ? toolInput.Replacement
                : toolInput.new_str !== undefined
                  ? toolInput.new_str
                  : toolInput.content !== undefined
                    ? toolInput.content
                    : ''
      );
    case 'multiedit':
    case 'multi_edit':
      if (Array.isArray(toolInput.edits)) {
        return toolInput.edits
          .map((e) =>
            e
              ? String(
                  e.new_string !== undefined
                    ? e.new_string
                    : e.newString !== undefined
                      ? e.newString
                      : e.replacement !== undefined
                        ? e.replacement
                        : ''
                )
              : ''
          )
          .join('\n');
      }
      return '';
    case 'notebookedit':
    case 'notebook_edit':
      return String(
        toolInput.new_source !== undefined
          ? toolInput.new_source
          : toolInput.newSource !== undefined
            ? toolInput.newSource
            : toolInput.content !== undefined
              ? toolInput.content
              : ''
      );
    case 'apply_patch':
    case 'patch_file': {
      const raw = String(toolInput.patch ?? toolInput.input ?? toolInput.content ?? toolInput.diff ?? '');
      // Inspect added lines only so existing context lines don't false-positive on old text
      return raw
        .split('\n')
        .filter((l) => l.startsWith('+') && !l.startsWith('+++'))
        .map((l) => l.slice(1))
        .join('\n');
    }
    case 'bash':
    case 'shell':
    case 'run_command':
    case 'run_terminal_command':
    case 'terminal':
    case 'exec_command':
    case 'shell_command':
      return String(
        toolInput.command !== undefined
          ? toolInput.command
          : toolInput.cmd !== undefined
            ? toolInput.cmd
            : toolInput.CommandLine !== undefined
              ? toolInput.CommandLine
              : ''
      );
    default:
      try {
        return JSON.stringify(toolInput);
      } catch {
        return String(toolInput);
      }
  }
}

function splitShellSegments(command) {
  const s = String(command || '');
  const segments = [];
  let cur = '';
  let quote = null;
  let esc = false;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    const next = s[i + 1];
    if (esc) { cur += ch; esc = false; continue; }
    if (ch === '\\' && quote !== "'") { cur += ch; esc = true; continue; }
    if (quote) { cur += ch; if (ch === quote) quote = null; continue; }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === ';' || ch === '\n') { if (cur.trim()) segments.push(cur.trim()); cur = ''; continue; }
    if ((ch === '&' && next === '&') || (ch === '|' && next === '|')) {
      if (cur.trim()) segments.push(cur.trim());
      cur = '';
      i += 1;
      continue;
    }
    if (ch === '|' && next !== '>') { if (cur.trim()) segments.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) segments.push(cur.trim());
  return segments;
}

function tokenizeShell(segment) {
  const tokens = [];
  let cur = '';
  let quote = null;
  let esc = false;
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i];
    if (esc) { cur += ch; esc = false; continue; }
    if (ch === '\\' && quote !== "'") { esc = true; continue; }
    if (quote) { if (ch === quote) quote = null; else cur += ch; continue; }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (/\s/.test(ch)) { if (cur) { tokens.push(cur); cur = ''; } continue; }
    cur += ch;
  }
  if (cur) tokens.push(cur);
  return tokens;
}

function extractShellMutatedPaths(command) {
  const targets = [];
  const raw = String(command || '');
  if (!raw.trim()) return targets;

  const redirRe = /(?:^|[^<])(?:(?<![0-9])\d{1,4}|&)?(?:>>?|>\||<>)\s*("[^"]+"|'[^']+'|[^\s;&|]+)/g;
  let m;
  while ((m = redirRe.exec(raw)) !== null) {
    const t = m[1];
    if (t && !t.startsWith('&')) {
      targets.push({ op: 'redirect', raw: t, norm: normalizePosixPath(t) });
    }
  }

  let simCwd = '';
  for (const seg of splitShellSegments(raw)) {
    const tokens = tokenizeShell(seg);
    if (!tokens.length) continue;
    let idx = 0;
    while (idx < tokens.length) {
      const tk = tokens[idx];
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tk)) { idx += 1; continue; }
      if (tk === 'sudo' || tk === 'env' || tk === 'command' || tk === 'nohup') {
        idx += 1;
        while (idx < tokens.length && tokens[idx].startsWith('-')) idx += 1;
        continue;
      }
      break;
    }
    if (idx >= tokens.length) continue;
    const cmd = path.posix.basename(tokens[idx]).toLowerCase();
    const args = tokens.slice(idx + 1);

    if (cmd === 'cd' && args[0]) {
      simCwd = normalizePosixPath(args[0], simCwd);
      continue;
    }
    const pushTarget = (op, p) => {
      if (!p || p === '-' || p === '--') return;
      targets.push({ op, raw: p, norm: normalizePosixPath(p, simCwd) });
    };

    if (['rm', 'unlink', 'shred', 'rmdir', 'touch', 'chmod', 'chown', 'chattr', 'sponge', 'tee', 'sqlite3'].includes(cmd)) {
      for (const a of args) if (!a.startsWith('-')) pushTarget(cmd, a);
    } else if (cmd === 'truncate') {
      for (let i = 0; i < args.length; i += 1) {
        if (['-s', '--size', '-r', '--reference'].includes(args[i])) { i += 1; continue; }
        if (!args[i].startsWith('-')) pushTarget('truncate', args[i]);
      }
    } else if (cmd === 'mv') {
      for (let i = 0; i < args.length; i += 1) {
        if (args[i] === '-t' || args[i] === '--target-directory') { if (args[i + 1]) pushTarget('mv', args[i + 1]); i += 1; continue; }
        if (args[i].startsWith('--target-directory=')) { pushTarget('mv', args[i].slice('--target-directory='.length)); continue; }
        if (!args[i].startsWith('-')) pushTarget('mv', args[i]);
      }
    } else if (cmd === 'cp' || cmd === 'install' || cmd === 'ln') {
      const pos = [];
      let targetDir = null;
      for (let i = 0; i < args.length; i += 1) {
        if (args[i] === '-t' || args[i] === '--target-directory') { targetDir = args[i + 1] || null; i += 1; continue; }
        if (args[i].startsWith('--target-directory=')) { targetDir = args[i].slice('--target-directory='.length); continue; }
        if (!args[i].startsWith('-')) pos.push(args[i]);
      }
      if (targetDir) {
        pushTarget(cmd, targetDir);
        for (const src of pos) {
          if (cmd === 'ln') pushTarget('ln-source', src);
          pushTarget(cmd, path.posix.join(normalizePosixPath(targetDir, simCwd), path.posix.basename(normalizePosixPath(src))));
        }
      } else if (pos.length >= 2) {
        const dest = pos[pos.length - 1];
        pushTarget(cmd, dest);
        for (let i = 0; i < pos.length - 1; i += 1) {
          // EL-01: inspect `ln` / `ln -s` source args so symlinks pointing into `.ai-audit/` or `.crew.json` are blocked!
          if (cmd === 'ln') pushTarget('ln-source', pos[i]);
          pushTarget(cmd, path.posix.join(normalizePosixPath(dest, simCwd), path.posix.basename(normalizePosixPath(pos[i]))));
        }
      } else if (pos.length === 1) {
        pushTarget(cmd, pos[0]);
      }
    } else if (cmd === 'dd') {
      for (const a of args) if (a.startsWith('of=')) pushTarget('dd', a.slice(3));
    } else if (cmd === 'sed' || cmd === 'gsed') {
      if (args.some((a) => a === '-i' || a.startsWith('-i') || a === '--in-place' || a.startsWith('--in-place='))) {
        for (const a of args) {
          if (!a.startsWith('-') && a !== '' && (a.includes('/') || a.includes('.ai-audit') || a.endsWith('.json') || a.endsWith('.jsonl') || a.endsWith('.yaml'))) {
            pushTarget('sed -i', a);
          }
        }
      }
    } else if (cmd === 'perl' && args.some((a) => /^-[a-zA-Z]*i/.test(a))) {
      for (const a of args) if (!a.startsWith('-')) pushTarget('perl -i', a);
    } else if (cmd === 'git') {
      const sub = (args[0] || '').toLowerCase();
      if (['rm', 'mv', 'clean', 'checkout', 'restore'].includes(sub)) {
        for (const a of args.slice(1)) if (!a.startsWith('-')) pushTarget(`git ${sub}`, a);
      }
    } else if (['node', 'python', 'python3', 'ruby'].includes(cmd)) {
      if (hasInlineFsMutation(seg)) {
        const quoted = seg.match(/["']([^"'\n]+)["']/g) || [];
        for (const q of quoted) {
          const inner = q.slice(1, -1);
          if (inner.includes('.ai-audit') || inner.includes('.crew.json') || inner.includes('memory/') || inner.includes('enclaves/') || inner.endsWith('.json') || inner.endsWith('.jsonl')) {
            pushTarget(`${cmd}-fs`, inner);
          }
        }
      }
    }
  }
  return targets;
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

function checkVibesPathWithSymlinks(rawPath, cwd) {
  const norm = normalizePosixPath(rawPath);
  const real = resolveRealPathBestEffort(rawPath, cwd);
  for (const candidate of [norm, real]) {
    if (!candidate) continue;
    const sub = extractAiAuditSubpath(candidate);
    if (sub !== null && isImmutableVibesSubpath(sub)) {
      return { sub, matched: candidate };
    }
  }
  return null;
}

function findVibesTamper(toolName, toolInput = {}, cwd = process.cwd()) {
  if (isFileTool(toolName)) {
    for (const rawPath of extractFilePaths(toolName, toolInput)) {
      const hit = checkVibesPathWithSymlinks(rawPath, cwd);
      if (hit) {
        return `VIBES .ai-audit/ immutability blocked: "${rawPath}" resolves to read-only provenance "${hit.matched}" (only iocs.d/, extensions/, and config.json are operator-editable).`;
      }
    }
    return null;
  }

  if (isShellTool(toolName)) {
    const cmd = payload(toolName, toolInput);
    for (const target of extractShellMutatedPaths(cmd)) {
      const hit = checkVibesPathWithSymlinks(target.raw || target.norm, cwd);
      if (hit) {
        return `VIBES .ai-audit/ immutability blocked: mutating/linking shell command (${target.op}) targets immutable path ".ai-audit/${hit.sub}".`;
      }
    }

    if (!/\.ai-audit/i.test(cmd)) return null;
    if (!hasBashMutation(cmd)) return null;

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
          return `VIBES .ai-audit/ immutability blocked: destructive/mutating shell command targets immutable path ".ai-audit/${sub}".`;
        }
      }
    }
    if (!sawAuditToken && hasBashMutation(cmd)) {
      return 'VIBES .ai-audit/ immutability blocked: mutating shell command references .ai-audit/.';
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

function isCrewPolicyTargetWithSymlinks(rawPath, cwd) {
  if (isCrewPolicyPath(rawPath)) return true;
  const real = resolveRealPathBestEffort(rawPath, cwd);
  return isCrewPolicyPath(real);
}

function findCrewPolicyTamper(toolName, toolInput = {}, cwd = process.cwd()) {
  if (isFileTool(toolName)) {
    for (const rawPath of extractFilePaths(toolName, toolInput)) {
      if (isCrewPolicyTargetWithSymlinks(rawPath, cwd)) {
        return `Executive policy write-protection blocked: "${rawPath}" (.crew.json) is strictly read-only so no persona can weaken alwaysConfirmActions, escalationThreshold, or compliance enclave locks.`;
      }
    }
    return null;
  }

  if (isShellTool(toolName)) {
    const cmd = payload(toolName, toolInput);
    for (const target of extractShellMutatedPaths(cmd)) {
      if (isCrewPolicyTargetWithSymlinks(target.raw || target.norm, cwd)) {
        return `Executive policy write-protection blocked: mutating/linking shell command (${target.op}) targets read-only .crew.json.`;
      }
    }

    if (!/\.crew\.json/i.test(cmd)) return null;
    if (!hasBashMutation(cmd)) return null;
    const tokens = extractBashTokens(cmd);
    for (const tok of tokens) {
      if (!/\.crew\.json/i.test(tok)) continue;
      const cleaned = tok.replace(/^[0-9&]*>>?/, '').replace(/^[^=]*=/, '');
      if (isCrewPolicyPath(cleaned)) {
        return 'Executive policy write-protection blocked: mutating shell command targets read-only .crew.json.';
      }
    }
    if (hasBashMutation(cmd)) {
      return 'Executive policy write-protection blocked: mutating shell command references read-only .crew.json.';
    }
  }

  return null;
}

function findUnconfirmedExternalSend(toolName, toolInput = {}, env = process.env, cwd = process.cwd()) {
  if (String((env || {}).DEALMAKER_EXTERNAL_CONFIRMED || '') === '1') {
    return null;
  }

  if (isOutboundToolName(toolName)) {
    return `ExternalMessage confirmation required: "${toolName}" is blocked until human confirms (set DEALMAKER_EXTERNAL_CONFIRMED=1 after explicit approval).`;
  }

  if (isShellTool(toolName)) {
    const cmd = payload(toolName, toolInput);
    if (OUTBOUND_BASH_HOST_RE.test(cmd)) {
      return 'ExternalMessage confirmation required: shell command targets an external email/CRM/messaging endpoint (blocked unless DEALMAKER_EXTERNAL_CONFIRMED=1).';
    }
    if (OUTBOUND_BASH_CLI_RE.test(cmd)) {
      return 'ExternalMessage confirmation required: shell command invokes an outbound mail CLI (blocked unless DEALMAKER_EXTERNAL_CONFIRMED=1).';
    }
    return null;
  }

  if (isFileTool(toolName)) {
    const text = payload(toolName, toolInput);
    for (const rawPath of extractFilePaths(toolName, toolInput)) {
      const candidates = [normalizePosixPath(rawPath), resolveRealPathBestEffort(rawPath, cwd)];
      const targetsDealmaker = candidates.some(
        (c) => c && sanitizeFilenameForCheck(path.posix.basename(c)).toLowerCase() === '.dealmaker.json'
      );
      if (targetsDealmaker && /"externalMessageStatus"\s*:\s*"sent"/i.test(text)) {
        return 'ExternalMessage confirmation required: setting "externalMessageStatus": "sent" in .dealmaker.json is blocked without DEALMAKER_EXTERNAL_CONFIRMED=1.';
      }
    }
  }

  return null;
}

function findSecret(text) {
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

    // EL-04: GENERIC_SECRET active at default `full` level (and paranoid)
    const m = view.text.match(GENERIC_SECRET);
    if (m && m[1] && !PLACEHOLDER_CREDENTIAL_RE.test(m[1])) {
      const suffix = view.kind === 'raw' ? '' : ` [${view.kind}]`;
      return `Hardcoded secret detected (generic credential literal${suffix}): load secrets from environment or vault instead.`;
    }
  }

  return null;
}

function findUnsafeOps(toolName, toolInput = {}) {
  const text = payload(toolName, toolInput);
  if (!text) return null;

  if (isShellTool(toolName)) {
    const unsafeName = findUnsafeShellOp(text);
    if (unsafeName) {
      return `Unsafe shell operation blocked (${unsafeName}): risky shell pattern is disallowed.`;
    }
  }

  if (isFileTool(toolName)) {
    for (const rule of UNSAFE_CODE) {
      if (rule.re.test(text)) {
        return `Unsafe code pattern blocked (${rule.name}): TLS verification must not be disabled.`;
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

function checkMemoryBoundaryForPath(norm, text, env) {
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

function findMemoryBoundaryViolation(toolName, toolInput = {}, env = process.env, cwd = process.cwd()) {
  if (!isFileTool(toolName)) return null;
  const text = payload(toolName, toolInput);
  for (const rawPath of extractFilePaths(toolName, toolInput)) {
    const candidates = [...new Set([normalizePosixPath(rawPath), resolveRealPathBestEffort(rawPath, cwd)].filter(Boolean))];
    for (const cand of candidates) {
      const err = checkMemoryBoundaryForPath(cand, text, env);
      if (err) return err;
    }
  }
  return null;
}

function findSingleOwnerOrStoreViolation(toolName, toolInput = {}, env = process.env, cwd = process.cwd()) {
  const isWorker = String((env || {}).DEALMAKER_ROLE || '').trim().toLowerCase() === 'worker';
  const siblingStores = getSiblingStoreFiles('dealmaker', env);

  if (isFileTool(toolName)) {
    const text = payload(toolName, toolInput);
    for (const rawPath of extractFilePaths(toolName, toolInput)) {
      const candidates = [...new Set([normalizePosixPath(rawPath), resolveRealPathBestEffort(rawPath, cwd)].filter(Boolean))];
      for (const norm of candidates) {
        const base = sanitizeFilenameForCheck(path.posix.basename(norm));
        const lowerBase = base.toLowerCase();

        if (lowerBase === '.dealmaker.json') {
          if (isWorker) {
            return 'Single-Owner store violation: worker subagents (DEALMAKER_ROLE=worker) are blocked from mutating .dealmaker.json.';
          }
          if (isFullWriteTool(toolName)) {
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
          continue;
        }

        // Unconditionally hard-block direct writes to ALL static + dynamically registered sibling .<peer>.json stores
        if (siblingStores.has(lowerBase)) {
          return `Single-Owner store violation: DealMaker cannot directly mutate sibling Crew store "${base}". Route cross-persona proposals via .rainmaker-inbox.jsonl instead.`;
        }

        if (lowerBase === '.rainmaker-inbox.jsonl') {
          const jsonlErr = checkJsonlLinesStrict(text, '.rainmaker-inbox.jsonl');
          if (jsonlErr) return jsonlErr;
        }
      }
    }
    return null;
  }

  if (isShellTool(toolName)) {
    const cmd = payload(toolName, toolInput);
    for (const target of extractShellMutatedPaths(cmd)) {
      const candidates = [
        normalizePosixPath(target.raw || target.norm),
        resolveRealPathBestEffort(target.raw || target.norm, cwd),
      ];
      for (const cand of candidates) {
        if (!cand) continue;
        const base = sanitizeFilenameForCheck(path.posix.basename(cand));
        const lowerBase = base.toLowerCase();
        if (isWorker && lowerBase === '.dealmaker.json') {
          return 'Single-Owner store violation: worker subagents (DEALMAKER_ROLE=worker) cannot mutate .dealmaker.json via shell.';
        }
        if (siblingStores.has(lowerBase)) {
          return `Single-Owner store violation: shell command (${target.op}) cannot directly mutate sibling Crew store "${base}". Route cross-persona proposals via .rainmaker-inbox.jsonl instead.`;
        }
      }
    }

    if (hasBashMutation(cmd)) {
      if (isWorker && /(?:^|[\s/'"=>(])\.dealmaker\.json\b/i.test(cmd)) {
        return 'Single-Owner store violation: worker subagents (DEALMAKER_ROLE=worker) cannot mutate .dealmaker.json via shell.';
      }

      const tokens = extractBashTokens(cmd);
      for (const tok of tokens) {
        const cleaned = tok.replace(/^[0-9&]*>>?/, '').replace(/^[^=]*=/, '');
        const tokNorm = normalizePosixPath(cleaned);
        const tokBase = sanitizeFilenameForCheck(path.posix.basename(tokNorm));
        if (siblingStores.has(tokBase.toLowerCase())) {
          return `Single-Owner store violation: shell command cannot directly mutate sibling Crew store "${tokBase}". Route cross-persona proposals via .rainmaker-inbox.jsonl instead.`;
        }
      }

      DOT_STORE_CANDIDATE_RE.lastIndex = 0;
      let match;
      while ((match = DOT_STORE_CANDIDATE_RE.exec(cmd)) !== null) {
        const candidate = match[1];
        if (siblingStores.has(candidate.toLowerCase())) {
          DOT_STORE_CANDIDATE_RE.lastIndex = 0;
          return `Single-Owner store violation: shell command cannot directly mutate sibling Crew store "${candidate}". Route cross-persona proposals via .rainmaker-inbox.jsonl instead.`;
        }
      }
      DOT_STORE_CANDIDATE_RE.lastIndex = 0;
    }
  }

  return null;
}

function findParanoidViolation(toolName, toolInput = {}, level = 'full', env = process.env, cwd = process.cwd()) {
  const isParanoid =
    normalizeLevel(level) === 'paranoid' || String((env || {}).DEALMAKER_GATEKEEPER || '') === '1';
  if (!isParanoid) return null;

  const text = payload(toolName, toolInput);

  // 1. Paranoid Pipeline-Truth Gate on .dealmaker.json stage advancement
  if (isFileTool(toolName)) {
    for (const rawPath of extractFilePaths(toolName, toolInput)) {
      const candidates = [normalizePosixPath(rawPath), resolveRealPathBestEffort(rawPath, cwd)];
      const isDealmaker = candidates.some((c) => c && path.posix.basename(c) === '.dealmaker.json');
      if (!isDealmaker) continue;

      if (isFullWriteTool(toolName)) {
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

  // 2. Paranoid unsafe shell/code patterns (also enforced at default `full` via findUnsafeOps)
  const unsafeErr = findUnsafeOps(toolName, toolInput);
  if (unsafeErr) return unsafeErr;

  return null;
}

function evaluate(toolName, toolInput = {}, level = 'full', env = process.env, options = {}) {
  const effectiveEnv = env || {};
  if (String(effectiveEnv.DEALMAKER_GUARD || '') === '0') {
    return null;
  }
  const normalizedLevel = normalizeLevel(level);
  if (!normalizedLevel || normalizedLevel === 'off' || normalizedLevel === 'lite') {
    return null;
  }
  const cwd = (options && options.cwd) || process.cwd();

  const vibesErr = findVibesTamper(toolName, toolInput, cwd);
  if (vibesErr) return { kind: 'vibes-tamper', reason: vibesErr };

  const crewErr = findCrewPolicyTamper(toolName, toolInput, cwd);
  if (crewErr) return { kind: 'crew-policy-tamper', reason: crewErr };

  const extErr = findUnconfirmedExternalSend(toolName, toolInput, effectiveEnv, cwd);
  if (extErr) return { kind: 'external-message-unconfirmed', reason: extErr };

  const memErr = findMemoryBoundaryViolation(toolName, toolInput, effectiveEnv, cwd);
  if (memErr) return { kind: 'memory-boundary', reason: memErr };

  const storeErr = findSingleOwnerOrStoreViolation(toolName, toolInput, effectiveEnv, cwd);
  if (storeErr) return { kind: 'single-owner-store', reason: storeErr };

  const text = payload(toolName, toolInput);
  const secretErr = findSecret(text);
  if (secretErr) return { kind: 'hardcoded-secret', reason: secretErr };

  const unsafeErr = findUnsafeOps(toolName, toolInput);
  if (unsafeErr) return { kind: 'unsafe-ops', reason: unsafeErr };

  const paranoidErr = findParanoidViolation(toolName, toolInput, normalizedLevel, effectiveEnv, cwd);
  if (paranoidErr) return { kind: 'paranoid-gate', reason: paranoidErr };

  return null;
}

function check(toolName, toolInput = {}, level = 'full', env = process.env, options = {}) {
  const effectiveEnv = env || {};
  const result = evaluate(toolName, toolInput, level, effectiveEnv, options);
  if (!result) return null;

  if (effectiveEnv.DEALMAKER_STATE_DIR && effectiveEnv.DEALMAKER_RECORD_STATS !== '0') {
    recordGuardBlock(
      effectiveEnv.DEALMAKER_SESSION_ID || 'default',
      result.kind,
      (options && options.cwd) || effectiveEnv.PWD || process.cwd(),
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
  const toolName = input.tool_name || input.toolName || input.tool || '';
  const toolInput = input.tool_input || input.toolInput || input.input || input.arguments || {};
  const cwd = input.cwd || process.cwd();

  const result = evaluate(toolName, toolInput, level, process.env, { cwd });
  if (result) {
    recordGuardBlock(sessionId, result.kind, cwd, process.env);
    emitDeny(result.reason);
  }
}

if (require.main === module) {
  main().catch(() => {
    // Never crash PreToolUse hook unexpectedly
  });
}

module.exports = {
  FILE_TOOLS,
  SHELL_TOOLS,
  check,
  evaluate,
  findSecret,
  findUnsafeOps,
  findVibesTamper,
  findCrewPolicyTamper,
  findUnconfirmedExternalSend,
  findMemoryBoundaryViolation,
  findSingleOwnerOrStoreViolation,
  findParanoidViolation,
  extractApplyPatchTargets,
  extractFilePaths,
  extractShellMutatedPaths,
  resolveRealPathBestEffort,
  buildInspectionViews,
  payload,
  normalizePosixPath,
  getTargetPath,
};
