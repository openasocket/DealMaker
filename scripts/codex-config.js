'use strict';

// Canonical Crew installer module; standalone personas vendor this file unchanged.
// Let Codex parse/edit TOML: regex replacements can corrupt quoted keys and strings.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const {
  DEFAULT_MAX_CONFIG_BYTES,
  isPlainObject,
  assertNotSymlinkIfExists,
  assertNoSymlinksUnderRoot,
  readBoundedRegularFileNoFollow,
  readBoundedFileIfExistsNoFollow,
} = require('../lib/fs-safe');

const MAX_BYTES = DEFAULT_MAX_CONFIG_BYTES;
const TIMEOUT_MS = 10000;
const CONTROL_CHAR_RE = /[\r\n\0]/;
const UNSAFE_SCRIPT_EXT_RE = /\.(?:ps1|vbs|vbe|js|jse|wsf|wsh|msc)[ .]*$/i;

const DANGEROUS_ENV_EXACT = new Set([
  'NODE_OPTIONS',
  'NODE_PATH',
  'NODE_REPL_EXTERNAL_MODULE',
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'LD_AUDIT',
  'LD_DEBUG',
  'DYLD_INSERT_LIBRARIES',
  'DYLD_LIBRARY_PATH',
  'DYLD_FRAMEWORK_PATH',
  'DYLD_FALLBACK_LIBRARY_PATH',
  'DYLD_FORCE_FLAT_NAMESPACE',
  'GIT_SSH_COMMAND',
  'GIT_SSH',
  'GIT_EXEC_PATH',
  'GIT_TEMPLATE_DIR',
  'GIT_EXTERNAL_DIFF',
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_COMMON_DIR',
  'GIT_CONFIG',
  'GIT_CONFIG_PARAMETERS',
  'GIT_CONFIG_COUNT',
  'GIT_CONFIG_GLOBAL',
  'GIT_CONFIG_SYSTEM',
  'GIT_EDITOR',
  'GIT_SEQUENCE_EDITOR',
  'GIT_PAGER',
  'BASH_ENV',
  'ENV',
  'CDPATH',
  'PROMPT_COMMAND',
  'ZDOTDIR',
  'IFS',
  'SHELLOPTS',
  'PS4',
  'PYTHONSTARTUP',
  'PYTHONPATH',
  'PERL5OPT',
  'PERL5LIB',
  'RUBYOPT',
  'RUBYLIB',
]);

const DANGEROUS_ENV_PREFIXES = [
  'LD_',
  'DYLD_',
  'BASH_FUNC_',
  'GIT_CONFIG_KEY_',
  'GIT_CONFIG_VALUE_',
];

function scrubChildEnv(env = process.env) {
  const source = env && typeof env === 'object' ? env : {};
  const clean = {};
  for (const [key, val] of Object.entries(source)) {
    if (val === undefined || val === null) continue;
    const upper = String(key).toUpperCase();
    if (DANGEROUS_ENV_EXACT.has(upper)) continue;
    if (DANGEROUS_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix))) continue;
    clean[key] = String(val);
  }
  return clean;
}

function hasTrailingSpaceOrDot(rawPath) {
  const s = String(rawPath || '');
  if (!s) return true;
  const segments = s.split(/[\\/]/);
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') continue;
    if (/[ .]$/.test(seg)) return true;
  }
  return /[ .]$/.test(s);
}

function validateCodexBinary(binary) {
  if (typeof binary !== 'string' || !binary.trim()) {
    throw new Error('Codex binary path must be a non-empty string.');
  }
  if (CONTROL_CHAR_RE.test(binary)) {
    throw new Error('Codex binary path contains disallowed control characters.');
  }
  if (hasTrailingSpaceOrDot(binary)) {
    throw new Error('Codex binary path contains disallowed trailing spaces or dots.');
  }
  if (UNSAFE_SCRIPT_EXT_RE.test(binary)) {
    throw new Error('Codex binary path uses a disallowed script extension.');
  }
  return binary;
}

function assertRegularConfig(file, codexHome) {
  assertNotSymlinkIfExists(codexHome, 'Codex home');
  const stat = assertNoSymlinksUnderRoot(file, codexHome, 'Codex config.toml');
  if (!stat) {
    const err = new Error(`Codex config not found: ${file}`);
    err.code = 'ENOENT';
    throw err;
  }
  if (!stat.isFile() || stat.size > MAX_BYTES) {
    throw new Error('Codex config must be a regular file smaller than 1 MiB.');
  }
}

function migrationEdits(config) {
  if (!isPlainObject(config)) return [];
  const featuresObj = isPlainObject(config.features) ? config.features : null;
  const legacy = featuresObj ? featuresObj.multi_agent : undefined;
  if (typeof legacy !== 'boolean') return [];
  const features = { ...featuresObj };
  delete features.multi_agent;
  const edits = [];
  const agentsObj = isPlainObject(config.agents) ? config.agents : null;
  // Explicit modern preferences always win, including an intentional V2 opt-in.
  if (agentsObj?.enabled === undefined) {
    if (agentsObj) edits.push({ keyPath: 'agents', value: null, mergeStrategy: 'replace' });
    edits.push({ keyPath: 'agents', value: { ...agentsObj, enabled: legacy }, mergeStrategy: 'replace' });
    if (!legacy && featuresObj.multi_agent_v2 === undefined) {
      features.multi_agent_v2 = false;
    }
  }
  // Codex 0.172's nested edits can corrupt a commented inline table. Remove and
  // recreate only the affected table in one batch; retain every other setting.
  // Comments within those migrated tables may be normalized by Codex.
  return [
    { keyPath: 'features', value: null, mergeStrategy: 'replace' },
    ...(Object.keys(features).length ? [{ keyPath: 'features', value: features, mergeStrategy: 'replace' }] : []),
    ...edits,
  ];
}

function migrateCodexConfig({ home, env = process.env, binary, dryRun = false } = {}) {
  if (dryRun) return { changed: false };
  const codexHome = path.resolve(env.CODEX_HOME || path.join(home || env.HOME || os.homedir(), '.codex'));
  const file = path.join(codexHome, 'config.toml');
  assertNotSymlinkIfExists(codexHome, 'Codex home');
  assertNoSymlinksUnderRoot(file, codexHome, 'Codex config.toml');
  const rawConfig = readBoundedFileIfExistsNoFollow(file, MAX_BYTES, 'Codex config.toml');
  if (rawConfig === null) return { changed: false };
  // This is only a cheap skip, never a TOML parser. Escaped quoted keys go to Codex too.
  if (!/multi_agent(?![\w])|\\[uU]/.test(rawConfig)) return { changed: false };
  if (!binary) throw new Error('Install Codex to migrate its legacy subagent config, then retry.');
  validateCodexBinary(binary);
  const result = spawnSync(process.execPath, [__filename, '--migrate'], {
    input: JSON.stringify({ binary, codexHome }),
    env: scrubChildEnv(env),
    encoding: 'utf8',
    timeout: TIMEOUT_MS + 5000,
    maxBuffer: MAX_BYTES,
    windowsHide: true,
    shell: false,
  });
  if (result.error || result.status !== 0) {
    throw new Error('Codex config migration failed; check the config and update Codex, then retry.');
  }
  let parsed;
  try {
    parsed = JSON.parse(String(result.stdout || ''));
  } catch {
    throw new Error('Codex config migration returned malformed JSON output.');
  }
  if (!isPlainObject(parsed) || typeof parsed.changed !== 'boolean') {
    throw new Error('Codex config migration returned an invalid result payload.');
  }
  return parsed;
}

async function migrateWithAppServer({ binary, codexHome }) {
  validateCodexBinary(binary);
  const resolvedHome = path.resolve(codexHome);
  const file = path.join(resolvedHome, 'config.toml');
  assertRegularConfig(file, resolvedHome);
  const original = readBoundedRegularFileNoFollow(file, MAX_BYTES, 'Codex config.toml');
  // npm's Windows shim cannot be executed with shell:false. Use the known Codex
  // Node entry point, never interpret a batch file or interpolate a shell command.
  const shim = /\.(cmd|bat)$/i.test(binary);
  const binDir = path.dirname(binary);
  const entry = path.join(binDir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
  if (shim) {
    assertNoSymlinksUnderRoot(entry, binDir, 'Codex npm entry point');
    let entryStat;
    try {
      entryStat = fs.lstatSync(entry);
    } catch {
      throw new Error('Codex npm entry point unavailable.');
    }
    if (entryStat.isSymbolicLink() || !entryStat.isFile()) {
      throw new Error('Codex npm entry point must be a regular non-symlink file.');
    }
  }
  const child = spawn(shim ? process.execPath : binary, shim ? [entry, 'app-server'] : ['app-server'], {
    cwd: resolvedHome,
    env: { ...scrubChildEnv(process.env), CODEX_HOME: resolvedHome },
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true,
    shell: false,
  });
  let sequence = 0;
  let buffer = '';
  let receivedBytes = 0;
  const pending = new Map();
  let killTimer;
  const stop = () => {
    // EOF also reaches the native child of npm's Codex launcher. Killing only
    // that launcher can leave an orphaned app-server behind.
    child.stdin.end();
    killTimer ||= setTimeout(() => child.kill('SIGKILL'), 1000);
  };
  child.once('close', () => clearTimeout(killTimer));
  const fail = (error) => {
    for (const { reject } of pending.values()) reject(error);
    pending.clear();
  };
  const timer = setTimeout(() => { fail(new Error('Codex config migration timed out.')); stop(); }, TIMEOUT_MS);
  process.once('SIGTERM', stop);
  child.on('error', fail);
  child.on('exit', () => fail(new Error('Codex app-server exited before completing migration.')));
  child.stdin.on('error', fail);
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    receivedBytes += Buffer.byteLength(chunk);
    if (receivedBytes > 8 * MAX_BYTES) { fail(new Error('Codex config response exceeds limit.')); stop(); return; }
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
      if (!line.trim()) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch (error) {
        fail(new Error(`Codex app-server emitted malformed JSON: ${error.message}`));
        stop();
        return;
      }
      if (!isPlainObject(message)) {
        fail(new Error('Codex app-server emitted non-object JSON-RPC payload.'));
        stop();
        return;
      }
      const request = pending.get(message.id);
      if (!request) continue;
      pending.delete(message.id);
      if (message.error) request.reject(new Error('Codex rejected configuration migration.'));
      else request.resolve(message.result);
    }
  });
  const request = (method, params) => new Promise((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { resolve, reject });
    child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
  });
  try {
    await request('initialize', { clientInfo: { name: 'crew_config_migration', version: '1.0.0' } });
    child.stdin.write(JSON.stringify({ method: 'initialized' }) + '\n');
    const readResult = await request('config/read', { includeLayers: true });
    const layers = isPlainObject(readResult) && Array.isArray(readResult.layers) ? readResult.layers : null;
    const user = layers
      ? layers.find(
          (layer) =>
            isPlainObject(layer) &&
            isPlainObject(layer.name) &&
            layer.name.type === 'user' &&
            layer.name.file === file
        )
      : null;
    if (!user || typeof user.version !== 'string' || !isPlainObject(user.config)) {
      throw new Error('Codex user config layer unavailable.');
    }
    const edits = migrationEdits(user.config);
    if (!edits.length) return { changed: false };
    assertRegularConfig(file, resolvedHome);
    const current = readBoundedRegularFileNoFollow(file, MAX_BYTES, 'Codex config.toml');
    if (original !== current) throw new Error('Codex config changed; retry migration.');
    await request('config/batchWrite', { filePath: file, expectedVersion: user.version, edits });
    return { changed: true };
  } finally {
    clearTimeout(timer);
    process.removeListener('SIGTERM', stop);
    stop();
  }
}

if (require.main === module) {
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    input += chunk;
    if (Buffer.byteLength(input, 'utf8') > MAX_BYTES) process.exit(1);
  });
  process.stdin.on('end', async () => {
    try {
      const payload = JSON.parse(input);
      if (!isPlainObject(payload) || typeof payload.binary !== 'string' || typeof payload.codexHome !== 'string') {
        throw new Error('Invalid Codex migration payload.');
      }
      process.stdout.write(JSON.stringify(await migrateWithAppServer(payload)));
    } catch {
      process.exitCode = 1;
    }
  });
}

module.exports = {
  migrateCodexConfig,
  migrationEdits,
  validateCodexBinary,
  scrubChildEnv,
};
