#!/usr/bin/env node
'use strict';

// DealMaker Cross-Platform Local CLI Tool Installer (macOS / Linux / Windows).
// Explicit, user-invoked installer for optional local data and proposal-export
// utilities (jq, duckdb, pandoc, typst). Never invoked automatically by hooks
// or engine commands.
//
// Security invariants (TinFoil parity):
//   - shell: false everywhere (strict argv arrays, zero piped remote shell installers)
//   - scrubbed child environment stripping loader, shell, and git hijack keys + all DYLD_*
//   - fail-closed exit code 2 on unknown tools, unknown categories, or malformed options
//   - supports --check, --list, --dry-run, --category, --tools, --no-sudo, --json, --help
//   - optional headless Chrome / CDP PDF preview flags require --use-mock-keychain and --password-store=basic

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { findBinaryOnPath } = require('../hooks/tooling');

const MAX_JSON_REPORT_BYTES = 8192;
const DEFAULT_TIMEOUT_MS = 300000;
const VALID_CATEGORIES = Object.freeze(new Set(['data', 'export', 'all']));

// Keys stripped from every child subprocess environment (case-insensitive).
// In addition, scrubChildEnv strips EVERY key starting with DYLD_, LD_, or BASH_FUNC_ (case-insensitive).
const SCRUBBED_ENV_KEYS = Object.freeze(new Set([
  'NODE_OPTIONS',
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'LD_AUDIT',
  'DYLD_INSERT_LIBRARIES',
  'DYLD_LIBRARY_PATH',
  'DYLD_FALLBACK_LIBRARY_PATH',
  'BASH_ENV',
  'ENV',
  'PROMPT_COMMAND',
  'GIT_SSH_COMMAND',
  'GIT_EXEC_PATH',
  'GIT_EXTERNAL_DIFF',
  'GIT_ASKPASS',
  'GIT_CONFIG_PARAMETERS',
  'RUBYOPT',
  'RUBYLIB',
  'RUSTC_WRAPPER',
  'CARGO_BUILD_RUSTC_WRAPPER',
  'PERL5OPT',
  'PYTHONSTARTUP',
  'ZDOTDIR',
]));

// Mandatory flags for any optional headless Chrome / CDP HTML-to-PDF preview invocation
// so Chromium never touches the host OS keychain or credential store.
const HEADLESS_CHROME_PDF_FLAGS = Object.freeze([
  '--headless=new',
  '--disable-gpu',
  '--no-first-run',
  '--no-default-browser-check',
  '--use-mock-keychain',
  '--password-store=basic',
]);

const TOOL_CATALOG = Object.freeze({
  jq: Object.freeze({
    id: 'jq',
    category: 'data',
    binaries: Object.freeze(['jq']),
    description: 'JSON filtering, transformation, and compact payload extraction',
    homepage: 'https://jqlang.org/download/',
  }),
  duckdb: Object.freeze({
    id: 'duckdb',
    category: 'data',
    binaries: Object.freeze(['duckdb']),
    description: 'Local SQL analytics over offline Parquet and JSONL datasets',
    homepage: 'https://duckdb.org/docs/installation/',
  }),
  pandoc: Object.freeze({
    id: 'pandoc',
    category: 'export',
    binaries: Object.freeze(['pandoc']),
    description: 'Local Markdown, HTML, DOCX, and PDF proposal export',
    homepage: 'https://pandoc.org/installing.html',
  }),
  typst: Object.freeze({
    id: 'typst',
    category: 'export',
    binaries: Object.freeze(['typst']),
    description: 'Deterministic local PDF proposal compilation',
    homepage: 'https://github.com/typst/typst',
  }),
});

// Strict argv-array install recipes per OS (shell: false, zero piped remote scripts).
// On Linux, system package managers carry needsRoot: true so --no-sudo cleanly skips
// them and falls back to user-space managers (brew, cargo) or manual guidance.
const TOOL_INSTALL_RECIPES = Object.freeze({
  jq: Object.freeze({
    homepage: TOOL_CATALOG.jq.homepage,
    darwin: Object.freeze([
      Object.freeze({ manager: 'brew', args: Object.freeze(['install', 'jq']), needsRoot: false }),
    ]),
    linux: Object.freeze([
      Object.freeze({ manager: 'apt', args: Object.freeze(['install', '-y', 'jq']), needsRoot: true }),
      Object.freeze({ manager: 'dnf', args: Object.freeze(['install', '-y', 'jq']), needsRoot: true }),
      Object.freeze({ manager: 'pacman', args: Object.freeze(['-S', '--noconfirm', 'jq']), needsRoot: true }),
      Object.freeze({ manager: 'brew', args: Object.freeze(['install', 'jq']), needsRoot: false }),
    ]),
    win32: Object.freeze([
      Object.freeze({
        manager: 'winget',
        args: Object.freeze(['install', '--id', 'jqlang.jq', '-e', '--accept-package-agreements', '--accept-source-agreements']),
        needsRoot: false,
      }),
      Object.freeze({ manager: 'scoop', args: Object.freeze(['install', 'jq']), needsRoot: false }),
      Object.freeze({ manager: 'choco', args: Object.freeze(['install', 'jq', '-y']), needsRoot: true }),
    ]),
  }),
  duckdb: Object.freeze({
    homepage: TOOL_CATALOG.duckdb.homepage,
    darwin: Object.freeze([
      Object.freeze({ manager: 'brew', args: Object.freeze(['install', 'duckdb']), needsRoot: false }),
    ]),
    linux: Object.freeze([
      Object.freeze({ manager: 'apt', args: Object.freeze(['install', '-y', 'duckdb']), needsRoot: true }),
      Object.freeze({ manager: 'dnf', args: Object.freeze(['install', '-y', 'duckdb']), needsRoot: true }),
      Object.freeze({ manager: 'pacman', args: Object.freeze(['-S', '--noconfirm', 'duckdb']), needsRoot: true }),
      Object.freeze({ manager: 'brew', args: Object.freeze(['install', 'duckdb']), needsRoot: false }),
    ]),
    win32: Object.freeze([
      Object.freeze({
        manager: 'winget',
        args: Object.freeze(['install', '--id', 'DuckDB.cli', '-e', '--accept-package-agreements', '--accept-source-agreements']),
        needsRoot: false,
      }),
      Object.freeze({ manager: 'scoop', args: Object.freeze(['install', 'duckdb']), needsRoot: false }),
      Object.freeze({ manager: 'choco', args: Object.freeze(['install', 'duckdb', '-y']), needsRoot: true }),
    ]),
  }),
  pandoc: Object.freeze({
    homepage: TOOL_CATALOG.pandoc.homepage,
    darwin: Object.freeze([
      Object.freeze({ manager: 'brew', args: Object.freeze(['install', 'pandoc']), needsRoot: false }),
    ]),
    linux: Object.freeze([
      Object.freeze({ manager: 'apt', args: Object.freeze(['install', '-y', 'pandoc']), needsRoot: true }),
      Object.freeze({ manager: 'dnf', args: Object.freeze(['install', '-y', 'pandoc']), needsRoot: true }),
      Object.freeze({ manager: 'pacman', args: Object.freeze(['-S', '--noconfirm', 'pandoc']), needsRoot: true }),
      Object.freeze({ manager: 'brew', args: Object.freeze(['install', 'pandoc']), needsRoot: false }),
    ]),
    win32: Object.freeze([
      Object.freeze({
        manager: 'winget',
        args: Object.freeze(['install', '--id', 'JohnMacFarlane.Pandoc', '-e', '--accept-package-agreements', '--accept-source-agreements']),
        needsRoot: false,
      }),
      Object.freeze({ manager: 'scoop', args: Object.freeze(['install', 'pandoc']), needsRoot: false }),
      Object.freeze({ manager: 'choco', args: Object.freeze(['install', 'pandoc', '-y']), needsRoot: true }),
    ]),
  }),
  typst: Object.freeze({
    homepage: TOOL_CATALOG.typst.homepage,
    darwin: Object.freeze([
      Object.freeze({ manager: 'brew', args: Object.freeze(['install', 'typst']), needsRoot: false }),
      Object.freeze({ manager: 'cargo', args: Object.freeze(['install', '--locked', 'typst-cli']), needsRoot: false }),
    ]),
    linux: Object.freeze([
      Object.freeze({ manager: 'pacman', args: Object.freeze(['-S', '--noconfirm', 'typst']), needsRoot: true }),
      Object.freeze({ manager: 'brew', args: Object.freeze(['install', 'typst']), needsRoot: false }),
      Object.freeze({ manager: 'cargo', args: Object.freeze(['install', '--locked', 'typst-cli']), needsRoot: false }),
    ]),
    win32: Object.freeze([
      Object.freeze({
        manager: 'winget',
        args: Object.freeze(['install', '--id', 'Typst.Typst', '-e', '--accept-package-agreements', '--accept-source-agreements']),
        needsRoot: false,
      }),
      Object.freeze({ manager: 'scoop', args: Object.freeze(['install', 'typst']), needsRoot: false }),
      Object.freeze({ manager: 'choco', args: Object.freeze(['install', 'typst', '-y']), needsRoot: true }),
      Object.freeze({ manager: 'cargo', args: Object.freeze(['install', '--locked', 'typst-cli']), needsRoot: false }),
    ]),
  }),
});

const PACKAGE_MANAGER_BINARIES = Object.freeze({
  brew: Object.freeze(['brew']),
  apt: Object.freeze(['apt-get']),
  dnf: Object.freeze(['dnf']),
  pacman: Object.freeze(['pacman']),
  cargo: Object.freeze(['cargo']),
  winget: Object.freeze(['winget']),
  scoop: Object.freeze(['scoop']),
  choco: Object.freeze(['choco']),
  sudo: Object.freeze(['sudo']),
});

function makeUsageError(message) {
  const err = new Error(message);
  err.code = 'INVALID_USAGE';
  err.exitCode = 2;
  return err;
}

function scrubChildEnv(env = process.env) {
  const clean = {};
  if (!env || typeof env !== 'object') {
    return clean;
  }
  for (const [key, value] of Object.entries(env)) {
    const upper = String(key).toUpperCase();
    if (
      SCRUBBED_ENV_KEYS.has(upper) ||
      upper.startsWith('DYLD_') ||
      upper.startsWith('LD_') ||
      upper.startsWith('BASH_FUNC_')
    ) {
      continue;
    }
    clean[key] = value;
  }
  return clean;
}

function platformBasename(binPath, platform) {
  const raw = String(binPath || '');
  if (!raw) return '';
  return platform === 'win32'
    ? path.win32.basename(raw)
    : path.posix.basename(raw);
}

function isEnclaveMode(env = process.env, explicitEnclave) {
  if (explicitEnclave === true) return true;
  if (explicitEnclave === false) return false;
  return Boolean(env && String(env.CREW_ENCLAVE || '').trim() === '1');
}

function normalizePlatform(rawPlatform) {
  const p = String(rawPlatform || process.platform).trim().toLowerCase();
  if (p === 'darwin' || p === 'macos' || p === 'mac' || p === 'osx') return 'darwin';
  if (p === 'linux') return 'linux';
  if (p === 'win32' || p === 'windows' || p === 'win') return 'win32';
  throw makeUsageError(`Unsupported platform "${rawPlatform}". Expected darwin, linux, or win32.`);
}

function getHomeDir(env = process.env) {
  const effectiveEnv = env && typeof env === 'object' ? env : process.env;
  return effectiveEnv.HOME || effectiveEnv.USERPROFILE || os.homedir();
}

function getDefaultSearchDirs(env = process.env, platform = process.platform) {
  const effectiveEnv = env && typeof env === 'object' ? env : process.env;
  const home = getHomeDir(effectiveEnv);
  if (platform === 'win32') {
    return [
      path.join(home, 'scoop', 'shims'),
      path.join(home, '.cargo', 'bin'),
      path.join(home, '.local', 'bin'),
    ];
  }
  const dirs = [];
  if (typeof effectiveEnv.HOMEBREW_PREFIX === 'string' && effectiveEnv.HOMEBREW_PREFIX.trim()) {
    dirs.push(path.join(effectiveEnv.HOMEBREW_PREFIX.trim(), 'bin'));
  }
  dirs.push(
    '/opt/homebrew/bin',
    '/usr/local/bin',
    path.join(path.sep, 'home', 'linuxbrew', '.linuxbrew', 'bin'),
    path.join(home, '.cargo', 'bin'),
    path.join(home, '.local', 'bin')
  );
  return dirs;
}

function findExecutable(binName, env = process.env, options = {}) {
  const effectiveEnv = env && typeof env === 'object' ? env : process.env;
  const platform = options.platform ? normalizePlatform(options.platform) : process.platform;

  if (typeof options.findBinary === 'function') {
    return options.findBinary(binName, effectiveEnv, platform) || null;
  }

  const direct = findBinaryOnPath(binName, effectiveEnv, platform);
  if (direct) return direct;

  if (options.includeDefaultDirs === false) {
    return null;
  }

  const delimiter = platform === 'win32' ? ';' : ':';
  const fallbackDirs = getDefaultSearchDirs(effectiveEnv, platform);
  const fallbackEnv = { ...effectiveEnv, PATH: fallbackDirs.join(delimiter) };
  if (platform === 'win32') {
    for (const k of Object.keys(fallbackEnv)) {
      if (k !== 'PATH' && k.toUpperCase() === 'PATH') {
        delete fallbackEnv[k];
      }
    }
  }
  return findBinaryOnPath(binName, fallbackEnv, platform);
}

function detectPackageManagers(env = process.env, options = {}) {
  const platform = options.platform ? normalizePlatform(options.platform) : process.platform;
  const detected = {};
  for (const [manager, binaries] of Object.entries(PACKAGE_MANAGER_BINARIES)) {
    for (const bin of binaries) {
      const found = findExecutable(bin, env, {
        platform,
        includeDefaultDirs: options.includeDefaultDirs,
        findBinary: options.findBinary,
      });
      if (found) {
        detected[manager] = found;
        break;
      }
    }
  }
  return detected;
}

function detectToolBinary(toolId, env = process.env, options = {}) {
  const spec = TOOL_CATALOG[toolId];
  if (!spec) return null;
  for (const bin of spec.binaries) {
    const found = findExecutable(bin, env, options);
    if (found) return found;
  }
  return null;
}

function parseCsvFlagValue(raw, flagName) {
  if (raw === undefined || raw === null) {
    throw makeUsageError(`Missing value for ${flagName}.`);
  }
  const items = String(raw)
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (items.length === 0) {
    throw makeUsageError(`Empty value for ${flagName}.`);
  }
  return items;
}

function selectTargetTools({ tools = [], categories = [], category } = {}) {
  const allIds = Object.keys(TOOL_CATALOG);
  const normalizedCategories = [];
  if (category !== undefined && category !== null && String(category).trim() !== '') {
    normalizedCategories.push(...parseCsvFlagValue(category, '--category'));
  }
  if (Array.isArray(categories)) {
    for (const entry of categories) {
      normalizedCategories.push(...parseCsvFlagValue(entry, '--category'));
    }
  } else if (typeof categories === 'string' && categories.trim() !== '') {
    normalizedCategories.push(...parseCsvFlagValue(categories, '--category'));
  }

  for (const cat of normalizedCategories) {
    if (!VALID_CATEGORIES.has(cat)) {
      throw makeUsageError(
        `Unknown category "${cat}". Valid categories: data, export, all`
      );
    }
  }

  const normalizedTools = [];
  if (Array.isArray(tools)) {
    for (const entry of tools) {
      normalizedTools.push(...parseCsvFlagValue(entry, '--tools'));
    }
  } else if (typeof tools === 'string' && tools.trim() !== '') {
    normalizedTools.push(...parseCsvFlagValue(tools, '--tools'));
  }

  const unknownTools = normalizedTools.filter((id) => !TOOL_CATALOG[id]);
  if (unknownTools.length > 0) {
    throw makeUsageError(
      `Unknown tool ID(s): ${unknownTools.join(', ')}. Valid tools: ${allIds.join(', ')}`
    );
  }

  const uniqueTools = [...new Set(normalizedTools)];
  const hasSpecificCategories =
    normalizedCategories.length > 0 && !normalizedCategories.includes('all');
  const wantedCats = new Set(normalizedCategories);

  if (uniqueTools.length > 0) {
    if (hasSpecificCategories) {
      return uniqueTools.filter((id) => wantedCats.has(TOOL_CATALOG[id].category));
    }
    return uniqueTools;
  }

  if (!hasSpecificCategories) {
    return allIds;
  }

  return allIds.filter((id) => wantedCats.has(TOOL_CATALOG[id].category));
}

function parseArgs(argv = []) {
  const args = Array.isArray(argv) ? argv : [];
  const opts = {
    check: false,
    list: false,
    dryRun: false,
    noSudo: false,
    json: false,
    failFast: false,
    enclave: false,
    help: false,
    platform: null,
    categories: [],
    tools: [],
    mode: 'install',
  };

  for (let i = 0; i < args.length; i += 1) {
    const token = String(args[i]);
    if (token === '--check') {
      opts.check = true;
      opts.dryRun = true;
    } else if (token === '--list') {
      opts.list = true;
      opts.dryRun = true;
    } else if (token === '--dry-run') {
      opts.dryRun = true;
    } else if (token === '--no-sudo') {
      opts.noSudo = true;
    } else if (token === '--json') {
      opts.json = true;
    } else if (token === '--fail-fast') {
      opts.failFast = true;
    } else if (token === '--enclave') {
      opts.enclave = true;
    } else if (token === '-h' || token === '--help') {
      opts.help = true;
    } else if (token === '--platform') {
      const next = args[i + 1];
      if (next === undefined || String(next).startsWith('-')) {
        throw makeUsageError('Missing value for --platform. Expected darwin, linux, or win32.');
      }
      opts.platform = normalizePlatform(next);
      i += 1;
    } else if (token.startsWith('--platform=')) {
      const val = token.slice('--platform='.length);
      if (!val) {
        throw makeUsageError('Missing value for --platform. Expected darwin, linux, or win32.');
      }
      opts.platform = normalizePlatform(val);
    } else if (token === '--category' || token === '--categories') {
      const next = args[i + 1];
      if (next === undefined || String(next).startsWith('-')) {
        throw makeUsageError(`Missing value for ${token}. Valid categories: data, export, all`);
      }
      opts.categories.push(...parseCsvFlagValue(next, token));
      i += 1;
    } else if (token.startsWith('--category=') || token.startsWith('--categories=')) {
      const val = token.slice(token.indexOf('=') + 1);
      opts.categories.push(...parseCsvFlagValue(val, token.slice(0, token.indexOf('='))));
    } else if (token === '--tools' || token === '--tool') {
      const next = args[i + 1];
      if (next === undefined || String(next).startsWith('-')) {
        throw makeUsageError(`Missing value for ${token}. Valid tools: ${Object.keys(TOOL_CATALOG).join(', ')}`);
      }
      opts.tools.push(...parseCsvFlagValue(next, token));
      i += 1;
    } else if (token.startsWith('--tools=') || token.startsWith('--tool=')) {
      const val = token.slice(token.indexOf('=') + 1);
      opts.tools.push(...parseCsvFlagValue(val, token.slice(0, token.indexOf('='))));
    } else {
      throw makeUsageError(`Unknown option: ${token}`);
    }
  }

  // Validate categories and tool IDs up-front (fail-closed exit code 2).
  if (!opts.help) {
    selectTargetTools({ tools: opts.tools, categories: opts.categories });
  }

  if (opts.list) {
    opts.mode = 'list';
  } else if (opts.check) {
    opts.mode = 'check';
  } else if (opts.dryRun) {
    opts.mode = 'dry-run';
  } else {
    opts.mode = 'install';
  }

  return opts;
}

function resolveInstallCommand(toolId, {
  platform = process.platform,
  managers = {},
  noSudo = false,
  isRoot = (typeof process.getuid === 'function' ? process.getuid() === 0 : false),
} = {}) {
  const plat = normalizePlatform(platform);
  const recipe = TOOL_INSTALL_RECIPES[toolId];
  if (!recipe) {
    throw makeUsageError(`Unknown tool ID: ${toolId}`);
  }
  const strategies = recipe[plat] || [];

  for (const strat of strategies) {
    if (strat.needsRoot && noSudo) {
      continue;
    }
    const mgrBin = managers[strat.manager];
    if (!mgrBin) {
      continue;
    }

    if (strat.needsRoot && plat === 'linux' && !isRoot) {
      if (!managers.sudo) {
        continue;
      }
      return {
        manager: strat.manager,
        binary: managers.sudo,
        args: [mgrBin, ...strat.args],
        display: `sudo ${platformBasename(mgrBin, plat)} ${strat.args.join(' ')}`,
        needsRoot: true,
        usesSudo: true,
        note: strat.note || null,
        homepage: recipe.homepage,
      };
    }

    return {
      manager: strat.manager,
      binary: mgrBin,
      args: [...strat.args],
      display: `${platformBasename(mgrBin, plat)} ${strat.args.join(' ')}`,
      needsRoot: Boolean(strat.needsRoot),
      usesSudo: false,
      note: strat.note || null,
      homepage: recipe.homepage,
    };
  }

  const eligibleStrategies = noSudo
    ? strategies.filter((s) => !s.needsRoot)
    : strategies;
  const suggestedManagers = [
    ...new Set((eligibleStrategies.length > 0 ? eligibleStrategies : strategies).map((s) => s.manager)),
  ];

  const reasonPrefix = noSudo
    ? `No non-root package manager found on PATH for ${toolId} on ${plat} (--no-sudo)`
    : `No supported package manager found on PATH for ${toolId} on ${plat}`;

  return {
    manager: null,
    binary: null,
    args: [],
    display: null,
    needsRoot: false,
    usesSudo: false,
    note: `${reasonPrefix}. Install manually: ${recipe.homepage}`,
    homepage: recipe.homepage,
    suggestedManagers,
  };
}

function resolveInstallPlan(options = {}) {
  const env = options.env && typeof options.env === 'object' ? options.env : process.env;
  const platform = normalizePlatform(options.platform || process.platform);
  const noSudo = Boolean(options.noSudo);
  const enclave = isEnclaveMode(env, options.enclave);
  const isRoot = typeof options.isRoot === 'boolean'
    ? options.isRoot
    : (typeof process.getuid === 'function' ? process.getuid() === 0 : false);

  const selectedIds = selectTargetTools({
    tools: options.tools || [],
    categories: options.categories || [],
    category: options.category,
  });

  const managers = options.managers && typeof options.managers === 'object'
    ? { ...options.managers }
    : detectPackageManagers(env, {
      platform,
      includeDefaultDirs: options.includeDefaultDirs,
      findBinary: options.findBinary,
    });

  const lookupInstalled = (id) => {
    if (options.skipDetectInstalled) return null;
    if (typeof options.installedTools === 'function') {
      return options.installedTools(id) || null;
    }
    if (options.installedTools instanceof Set) {
      return options.installedTools.has(id) ? id : null;
    }
    if (options.installedTools && typeof options.installedTools === 'object') {
      const val = options.installedTools[id];
      if (!val) return null;
      return typeof val === 'string' ? val : id;
    }
    return detectToolBinary(id, env, {
      platform,
      includeDefaultDirs: options.includeDefaultDirs,
      findBinary: options.findBinary,
    });
  };

  const items = selectedIds.map((id) => {
    const spec = TOOL_CATALOG[id];
    const installedPath = lookupInstalled(id);
    const cmd = resolveInstallCommand(id, { platform, managers, noSudo, isRoot });

    if (!installedPath && enclave) {
      return {
        id,
        category: spec.category,
        description: spec.description,
        binaries: [...spec.binaries],
        installed: false,
        installedPath: null,
        action: 'enclave-offline-check-only',
        manager: null,
        binary: null,
        args: [],
        command: null,
        needsRoot: false,
        usesSudo: false,
        note: 'Enclave mode active (--enclave / CREW_ENCLAVE=1): remote tool installation disabled; offline local check only.',
        homepage: spec.homepage,
        suggestedManagers: [],
      };
    }

    return {
      id,
      category: spec.category,
      description: spec.description,
      binaries: [...spec.binaries],
      installed: Boolean(installedPath),
      installedPath: installedPath || null,
      action: installedPath
        ? 'already-installed'
        : (cmd && cmd.binary ? 'install' : 'manual-required'),
      manager: cmd ? cmd.manager : null,
      binary: cmd ? cmd.binary : null,
      args: cmd ? cmd.args : [],
      command: cmd ? cmd.display : null,
      needsRoot: cmd ? Boolean(cmd.needsRoot) : false,
      usesSudo: cmd ? Boolean(cmd.usesSudo) : false,
      note: cmd ? cmd.note : null,
      homepage: spec.homepage,
      suggestedManagers: (cmd && cmd.suggestedManagers) || [],
    };
  });

  return {
    platform,
    noSudo,
    enclave,
    managers: Object.keys(managers).sort(),
    totalSelected: items.length,
    alreadyInstalled: items.filter((item) => item.installed).length,
    toInstall: items.filter((item) => item.action === 'install').length,
    manualRequired: items.filter((item) => item.action === 'manual-required').length,
    ...(enclave
      ? { enclaveOfflineOnly: items.filter((item) => item.action === 'enclave-offline-check-only').length }
      : {}),
    items,
  };
}

function resolveWindowsSafeInvocation(binary, args, env = process.env, options = {}) {
  const platform = options.platform ? normalizePlatform(options.platform) : process.platform;
  if (platform !== 'win32' || typeof binary !== 'string') {
    return { binary, args: Array.isArray(args) ? [...args] : [] };
  }
  const lower = binary.toLowerCase();
  if (!lower.endsWith('.cmd') && !lower.endsWith('.bat')) {
    return { binary, args: Array.isArray(args) ? [...args] : [] };
  }
  const siblingPs1 = `${binary.slice(0, -4)}.ps1`;
  let exists = false;
  if (typeof options.existsSync === 'function') {
    exists = Boolean(options.existsSync(siblingPs1));
  } else {
    try {
      const st = fs.lstatSync(siblingPs1);
      exists = !st.isSymbolicLink() && st.isFile();
    } catch {
      exists = false;
    }
  }
  if (exists) {
    const pwsh =
      findExecutable('pwsh', env, { platform, findBinary: options.findBinary }) ||
      findExecutable('powershell', env, { platform, findBinary: options.findBinary }) ||
      'powershell.exe';
    return {
      binary: pwsh,
      args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', siblingPs1, ...(Array.isArray(args) ? args : [])],
    };
  }
  return { binary, args: Array.isArray(args) ? [...args] : [] };
}

function sanitizeTextForReport(text, maxLength = 240) {
  return String(text || '')
    .replace(
      /(https?:\/\/[^\s"'<>|]+)|((?:^|[\s"'(=:,\[])(?:[A-Za-z]:\\[^\s:'"`<>|]+|\/(?:[^\s:'"`<>|/]+\/)+[^\s:'"`<>|]*))/g,
      (match, url, localPathMatch) => {
        if (url) return url;
        if (localPathMatch && /^[\s"'(=:,\[]/.test(localPathMatch)) {
          return `${localPathMatch[0]}<local-path>`;
        }
        return '<local-path>';
      }
    )
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function runInstaller(options = {}) {
  const parsed = Array.isArray(options.argv) ? parseArgs(options.argv) : null;
  const mode = options.mode
    || (parsed ? parsed.mode : null)
    || (options.list ? 'list' : options.check ? 'check' : options.dryRun ? 'dry-run' : 'install');
  const dryRun = Boolean(
    options.dryRun || options.check || options.list || (parsed && parsed.dryRun) || mode !== 'install'
  );
  const rawEnv = options.env && typeof options.env === 'object' ? options.env : process.env;
  const cleanEnv = scrubChildEnv(rawEnv);
  const spawnFn = typeof options.spawnFn === 'function' ? options.spawnFn : spawnSync;
  const failFast = Boolean(options.failFast || (parsed && parsed.failFast));
  const timeoutMs = Math.max(10000, Number(options.timeoutMs) || DEFAULT_TIMEOUT_MS);
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;

  const plan = options.plan || resolveInstallPlan({
    env: rawEnv,
    platform: options.platform || (parsed && parsed.platform) || process.platform,
    categories: options.categories || (parsed && parsed.categories) || [],
    category: options.category,
    tools: options.tools || (parsed && parsed.tools) || [],
    noSudo: options.noSudo !== undefined ? options.noSudo : Boolean(parsed && parsed.noSudo),
    isRoot: options.isRoot,
    enclave: options.enclave !== undefined ? options.enclave : (parsed && parsed.enclave ? true : undefined),
    managers: options.managers,
    installedTools: options.installedTools,
    skipDetectInstalled: options.skipDetectInstalled,
    includeDefaultDirs: options.includeDefaultDirs,
    findBinary: options.findBinary,
  });

  const enclaveActive = Boolean(plan.enclave) || isEnclaveMode(rawEnv, options.enclave);
  const isCheckOrList = mode === 'check' || mode === 'list';
  const results = [];

  for (const item of plan.items || []) {
    if (isCheckOrList) {
      const status = item.installed
        ? 'installed'
        : (enclaveActive ? 'enclave-offline-check-only' : 'missing');
      const rec = { ...item, status, ok: true };
      results.push(rec);
      if (onProgress) onProgress(rec);
      continue;
    }

    if (item.action === 'already-installed') {
      const rec = { ...item, status: 'skipped-installed', ok: true };
      results.push(rec);
      if (onProgress) onProgress(rec);
      continue;
    }

    if (item.action === 'enclave-offline-check-only' || enclaveActive) {
      const rec = {
        ...item,
        status: 'enclave-offline-check-only',
        ok: true,
        note: item.note || 'Enclave mode active: remote tool installation disabled.',
      };
      results.push(rec);
      if (onProgress) onProgress(rec);
      continue;
    }

    if (item.action === 'manual-required' || !item.binary) {
      const rec = { ...item, status: 'manual-required', ok: false };
      results.push(rec);
      if (onProgress) onProgress(rec);
      continue;
    }

    if (dryRun) {
      const rec = { ...item, status: 'would-install', ok: true };
      results.push(rec);
      if (onProgress) onProgress(rec);
      continue;
    }

    const inv = resolveWindowsSafeInvocation(item.binary, item.args, cleanEnv, {
      platform: plan.platform,
      findBinary: options.findBinary,
    });
    const res = spawnFn(inv.binary, inv.args, {
      env: cleanEnv,
      encoding: 'utf8',
      timeout: timeoutMs,
      shell: false,
      stdio: options.inheritStdio ? 'inherit' : ['ignore', 'pipe', 'pipe'],
    });
    const ok = Boolean(res && !res.error && res.status === 0);
    const rec = {
      ...item,
      status: ok ? 'installed' : 'failed',
      ok,
      exitCode: res && typeof res.status === 'number' ? res.status : -1,
      error: res && res.error
        ? sanitizeTextForReport(res.error.message, 240)
        : (!ok ? sanitizeTextForReport((res && (res.stderr || res.stdout)) || '', 240) : null),
    };
    results.push(rec);
    if (onProgress) onProgress(rec);
    if (!ok && failFast) {
      break;
    }
  }

  const newlyInstalledCount = results.filter((r) => !isCheckOrList && r.status === 'installed').length;
  const missingCount = results.filter((r) => !r.installed && r.status !== 'installed').length;
  const wouldInstallCount = results.filter((r) => r.status === 'would-install').length;
  const failedCount = results.filter((r) => r.status === 'failed').length;
  const manualCount = results.filter((r) => r.status === 'manual-required').length;
  const enclaveOnlyCount = results.filter((r) => r.status === 'enclave-offline-check-only').length;
  const ok = dryRun ? true : (failedCount === 0 && manualCount === 0);

  return {
    ok,
    exitCode: ok ? 0 : 1,
    mode,
    platform: plan.platform,
    dryRun,
    noSudo: Boolean(plan.noSudo),
    enclave: enclaveActive,
    managers: plan.managers,
    summary: {
      total: plan.totalSelected,
      alreadyInstalled: plan.alreadyInstalled,
      installed: newlyInstalledCount,
      missing: missingCount,
      wouldInstall: wouldInstallCount,
      failed: failedCount,
      manualRequired: manualCount,
      ...(enclaveOnlyCount > 0 ? { enclaveOfflineOnly: enclaveOnlyCount } : {}),
    },
    results,
  };
}

function toPublicJsonResult(rec, platform = process.platform) {
  const publicArgs = Array.isArray(rec.args)
    ? rec.args.map((arg, idx) => {
      const s = String(arg);
      if (idx === 0 && rec.usesSudo) {
        return platformBasename(s, platform);
      }
      return sanitizeTextForReport(s, 200);
    })
    : [];

  return {
    id: rec.id,
    category: rec.category,
    description: rec.description,
    binaries: rec.binaries,
    installed: Boolean(rec.installed),
    action: rec.action,
    status: rec.status,
    ok: Boolean(rec.ok),
    manager: rec.manager || null,
    command: rec.command ? sanitizeTextForReport(rec.command, 240) : null,
    args: publicArgs,
    needsRoot: Boolean(rec.needsRoot),
    usesSudo: Boolean(rec.usesSudo),
    homepage: rec.homepage || null,
    ...(rec.note ? { note: sanitizeTextForReport(rec.note, 220) } : {}),
    ...(Array.isArray(rec.suggestedManagers) && rec.suggestedManagers.length > 0
      ? { suggestedManagers: rec.suggestedManagers }
      : {}),
    ...(rec.error ? { error: sanitizeTextForReport(rec.error, 200) } : {}),
    ...(typeof rec.exitCode === 'number' ? { exitCode: rec.exitCode } : {}),
  };
}

function formatJsonReport(report, options = {}) {
  const maxBytes = Math.max(512, Number(options.maxBytes) || MAX_JSON_REPORT_BYTES);
  const byteLen = (str) => Buffer.byteLength(str, 'utf8');
  const plat = report && report.platform ? report.platform : process.platform;

  const payload = {
    ok: Boolean(report.ok),
    mode: report.mode,
    platform: report.platform,
    dryRun: Boolean(report.dryRun),
    noSudo: Boolean(report.noSudo),
    enclave: Boolean(report.enclave),
    managers: Array.isArray(report.managers) ? report.managers : [],
    summary: report.summary,
    results: (report.results || []).map((rec) => toPublicJsonResult(rec, plat)),
  };

  const pretty = `${JSON.stringify(payload, null, 2)}\n`;
  if (byteLen(pretty) <= maxBytes) return pretty;

  const compact = `${JSON.stringify(payload)}\n`;
  if (byteLen(compact) <= maxBytes) return compact;

  const slim = {
    ...payload,
    results: payload.results.map((r) => ({
      id: r.id,
      category: r.category,
      installed: r.installed,
      action: r.action,
      status: r.status,
      ok: r.ok,
      ...(r.manager ? { manager: r.manager } : {}),
      ...(r.command && !r.installed ? { command: r.command } : {}),
      ...(r.error ? { error: r.error.slice(0, 120) } : {}),
    })),
  };
  let out = `${JSON.stringify(slim)}\n`;
  if (byteLen(out) <= maxBytes) return out;

  slim.truncated = true;
  while (slim.results.length > 0 && byteLen(`${JSON.stringify(slim)}\n`) > maxBytes) {
    slim.results.pop();
  }
  return `${JSON.stringify(slim)}\n`;
}

function printUsage(write = (s) => process.stdout.write(`${s}\n`)) {
  write([
    'DealMaker Cross-Platform Local CLI Tool Installer (macOS / Linux / Windows)',
    '',
    'Usage: node scripts/install-tools.js [options]  (or: npm run install-tools -- [options])',
    '',
    'Options:',
    '  --check                         Check installed vs. missing tool status without installing',
    '  --list                          List supported local tools, categories, and availability',
    '  --dry-run                       Preview exact install plan without executing subprocesses',
    '  --category <data|export|all>    Filter by category (comma-separated)',
    '  --tools <id[,id...]>            Select specific tool IDs (jq, duckdb, pandoc, typst)',
    '  --no-sudo                       Skip root-requiring package managers (use user-space managers only)',
    '  --platform <darwin|linux|win32> Override OS target for --dry-run / --check inspection',
    '  --enclave                       Air-gapped enclave mode: refuse remote installs, local check only',
    '  --fail-fast                     Stop on first install failure (default: continue remaining)',
    '  --json                          Output compact machine-readable JSON summary (<= 8 KiB)',
    '  -h, --help                      Show this help text',
    '',
    'Categories & tools:',
    '  data   : jq, duckdb',
    '  export : pandoc, typst',
    '',
    'Optional headless Chrome / CDP HTML-to-PDF preview flags:',
    `  ${HEADLESS_CHROME_PDF_FLAGS.join(' ')}`,
    '',
    'Note: DealMaker NEVER silently installs tools during sessions; this script is strictly user-invoked.',
  ].join('\n'));
}

function main(argv = process.argv.slice(2)) {
  const wantsJson = Array.isArray(argv) && argv.includes('--json');

  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    const exitCode = Number.isInteger(err && err.exitCode) ? err.exitCode : 2;
    const safeMsg = sanitizeTextForReport((err && err.message) || 'Invalid arguments', 300);
    if (wantsJson) {
      process.stderr.write(`${JSON.stringify({ ok: false, error: safeMsg, exitCode })}\n`);
    } else {
      process.stderr.write(`[dealmaker-install-tools] ${safeMsg}\n`);
    }
    return exitCode;
  }

  if (opts.help) {
    if (opts.json) {
      process.stdout.write(`${JSON.stringify({
        ok: true,
        mode: 'help',
        categories: ['data', 'export', 'all'],
        tools: Object.keys(TOOL_CATALOG),
        headlessChromePdfFlags: HEADLESS_CHROME_PDF_FLAGS,
      }, null, 2)}\n`);
    } else {
      printUsage();
    }
    return 0;
  }

  let report;
  try {
    const plan = resolveInstallPlan({
      platform: opts.platform || process.platform,
      categories: opts.categories,
      tools: opts.tools,
      noSudo: opts.noSudo,
      enclave: opts.enclave ? true : undefined,
    });

    if (!opts.json) {
      process.stdout.write(
        `DealMaker Tool Installer (${plan.platform}${plan.noSudo ? ', no-sudo' : ''}${plan.enclave ? ', enclave' : ''}) — detected package managers: ${plan.managers.join(', ') || 'none'}\n`
      );
    }

    report = runInstaller({
      plan,
      mode: opts.mode,
      dryRun: opts.dryRun,
      failFast: opts.failFast,
      enclave: opts.enclave ? true : undefined,
      inheritStdio: !opts.json && !opts.dryRun,
      onProgress: (rec) => {
        if (opts.json) return;
        const idCol = rec.id.padEnd(8);
        const catCol = rec.category.padEnd(6);
        if (rec.status === 'installed' || rec.status === 'skipped-installed') {
          const verb = opts.mode === 'install' && rec.status === 'installed' ? 'added' : 'ok';
          process.stdout.write(`  [${verb.padEnd(7)}] ${idCol} (${catCol}) ${rec.description}\n`);
        } else if (rec.status === 'missing') {
          const hint = rec.command ? `install via: ${rec.command}` : rec.note;
          process.stdout.write(`  [missing] ${idCol} (${catCol}) ${hint}\n`);
        } else if (rec.status === 'would-install') {
          process.stdout.write(`  [plan   ] ${idCol} (${catCol}) -> ${rec.command}\n`);
        } else if (rec.status === 'enclave-offline-check-only') {
          process.stdout.write(`  [enclave] ${idCol} (${catCol}) not installed (remote install disabled)\n`);
        } else if (rec.status === 'manual-required') {
          process.stdout.write(`  [manual ] ${idCol} (${catCol}) ${rec.note}\n`);
        } else {
          process.stdout.write(`  [failed ] ${idCol} (${catCol}) ${rec.command || ''} -> ${rec.error || `exit ${rec.exitCode}`}\n`);
        }
      },
    });
  } catch (err) {
    const exitCode = Number.isInteger(err && err.exitCode) ? err.exitCode : 1;
    const safeMsg = sanitizeTextForReport((err && err.message) || 'Installer failed', 300);
    if (wantsJson) {
      process.stderr.write(`${JSON.stringify({ ok: false, error: safeMsg, exitCode })}\n`);
    } else {
      process.stderr.write(`[dealmaker-install-tools] ${safeMsg}\n`);
    }
    return exitCode;
  }

  if (opts.json) {
    process.stdout.write(formatJsonReport(report, { maxBytes: MAX_JSON_REPORT_BYTES }));
  } else {
    const s = report.summary;
    process.stdout.write('\n');
    process.stdout.write(
      `Summary: total=${s.total} installed=${s.alreadyInstalled + s.installed} missing=${s.missing}`
      + (opts.dryRun ? ` wouldInstall=${s.wouldInstall}` : ` newlyInstalled=${s.installed} failed=${s.failed}`)
      + ` manualRequired=${s.manualRequired}`
      + (s.enclaveOfflineOnly ? ` enclaveOfflineOnly=${s.enclaveOfflineOnly}` : '')
      + '\n'
    );
  }

  return report.exitCode;
}

if (require.main === module) {
  process.exit(main(process.argv.slice(2)));
}

module.exports = {
  TOOL_CATALOG,
  TOOL_INSTALL_RECIPES,
  PACKAGE_MANAGER_BINARIES,
  VALID_CATEGORIES,
  SCRUBBED_ENV_KEYS,
  HEADLESS_CHROME_PDF_FLAGS,
  MAX_JSON_REPORT_BYTES,
  scrubChildEnv,
  isEnclaveMode,
  normalizePlatform,
  findExecutable,
  detectPackageManagers,
  detectToolBinary,
  selectTargetTools,
  parseArgs,
  resolveInstallCommand,
  resolveInstallPlan,
  resolveWindowsSafeInvocation,
  runInstaller,
  formatJsonReport,
  printUsage,
  main,
};
