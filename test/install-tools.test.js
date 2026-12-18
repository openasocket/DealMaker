'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { spawnSync } = require('node:child_process');

const installer = require('../scripts/install-tools');

const REPO_ROOT = path.resolve(__dirname, '..');
const INSTALLER_PATH = path.join(REPO_ROOT, 'scripts', 'install-tools.js');
const PACKAGE_JSON_PATH = path.join(REPO_ROOT, 'package.json');

function makeSandbox(t) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dealmaker-install-tools-')));
  const homeDir = path.join(base, 'home');
  const crewDir = path.join(base, 'crew-config');
  const emptyBin = path.join(base, 'empty-bin');
  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(crewDir, { recursive: true });
  fs.mkdirSync(emptyBin, { recursive: true });

  const sandbox = {
    base,
    homeDir,
    crewDir,
    emptyBin,
    env: {
      PATH: emptyBin,
      HOME: homeDir,
      USERPROFILE: homeDir,
      XDG_CONFIG_HOME: path.join(homeDir, '.config'),
      CREW_CONFIG_DIR: crewDir,
    },
    cleanup() {
      fs.rmSync(base, { recursive: true, force: true });
    },
  };
  if (t && typeof t.after === 'function') {
    t.after(() => sandbox.cleanup());
  }
  return sandbox;
}

function runInstallerCli(args, { env, cwd } = {}) {
  const res = spawnSync(process.execPath, [INSTALLER_PATH, ...args], {
    cwd: cwd || REPO_ROOT,
    env: env || { PATH: process.env.PATH || '', HOME: os.tmpdir() },
    encoding: 'utf8',
    timeout: 15000,
    shell: false,
  });
  return {
    status: res.status,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
    error: res.error || null,
  };
}

describe('DealMaker Cross-Platform Local CLI Installer (scripts/install-tools.js)', () => {
  describe('1. CLI modes (--check, --list, --dry-run) across categories, --tools, and --no-sudo without mutating spawns', () => {
    it('supports --check --json, --list --json, and --dry-run --json across categories, --tools jq,typst, and --no-sudo via CLI', (t) => {
      const sb = makeSandbox(t);

      const cases = [
        {
          args: ['--check', '--json'],
          expectedMode: 'check',
          expectedIds: ['jq', 'duckdb', 'pandoc', 'typst', 'crew-graph'],
          noSudo: false,
        },
        {
          args: ['--list', '--json'],
          expectedMode: 'list',
          expectedIds: ['jq', 'duckdb', 'pandoc', 'typst', 'crew-graph'],
          noSudo: false,
        },
        {
          args: ['--dry-run', '--category', 'data', '--json'],
          expectedMode: 'dry-run',
          expectedIds: ['jq', 'duckdb'],
          noSudo: false,
        },
        {
          args: ['--dry-run', '--category', 'export', '--json'],
          expectedMode: 'dry-run',
          expectedIds: ['pandoc', 'typst'],
          noSudo: false,
        },
        {
          args: ['--dry-run', '--category', 'graph', '--json'],
          expectedMode: 'dry-run',
          expectedIds: ['crew-graph'],
          noSudo: false,
        },
        {
          args: ['--dry-run', '--category', 'all', '--json'],
          expectedMode: 'dry-run',
          expectedIds: ['jq', 'duckdb', 'pandoc', 'typst', 'crew-graph'],
          noSudo: false,
        },
        {
          args: ['--dry-run', '--tools', 'jq,typst', '--no-sudo', '--json'],
          expectedMode: 'dry-run',
          expectedIds: ['jq', 'typst'],
          noSudo: true,
        },
        {
          args: ['--check', '--tools=jq,typst', '--no-sudo', '--json'],
          expectedMode: 'check',
          expectedIds: ['jq', 'typst'],
          noSudo: true,
        },
      ];

      for (const tc of cases) {
        const res = runInstallerCli(tc.args, { env: sb.env, cwd: REPO_ROOT });
        assert.equal(res.status, 0, `Expected exit 0 for ${tc.args.join(' ')}, stderr: ${res.stderr}`);
        assert.ok(
          Buffer.byteLength(res.stdout, 'utf8') <= installer.MAX_JSON_REPORT_BYTES,
          `JSON output exceeded ${installer.MAX_JSON_REPORT_BYTES} bytes`
        );
        // Never leak sandbox/host local paths into JSON report
        assert.equal(res.stdout.includes(sb.base), false, 'JSON report must not leak local paths');

        const json = JSON.parse(res.stdout);
        assert.equal(json.ok, true);
        assert.equal(json.mode, tc.expectedMode);
        assert.equal(json.dryRun, true);
        assert.equal(json.noSudo, tc.noSudo);
        assert.deepEqual(
          json.results.map((r) => r.id),
          tc.expectedIds,
          `Unexpected tool selection for ${tc.args.join(' ')}`
        );
        assert.equal(json.summary.total, tc.expectedIds.length);
      }
    });

    it('never invokes spawnFn in --check, --list, --dry-run, or --enclave modes', () => {
      let spawnCount = 0;
      const forbiddenSpawn = () => {
        spawnCount += 1;
        throw new Error('spawnFn must not be called in non-mutating or enclave modes');
      };

      const baseOpts = {
        platform: 'darwin',
        managers: { brew: '/opt/homebrew/bin/brew', cargo: '/opt/cargo/bin/cargo' },
        installedTools: {},
        graphOwnership: { owner: 'dealmaker', ownedByFlashmob: false, canWriteGraph: true },
        spawnFn: forbiddenSpawn,
      };

      for (const mode of ['check', 'list', 'dry-run']) {
        const report = installer.runInstaller({ ...baseOpts, mode });
        assert.equal(report.ok, true);
        assert.equal(report.exitCode, 0);
        assert.equal(report.dryRun, true);
        assert.equal(report.results.length, 5);
        if (mode === 'dry-run') {
          assert.equal(report.summary.wouldInstall, 5);
          assert.ok(report.results.every((r) => r.status === 'would-install'));
        }
      }

      // Enclave mode refuses remote installation even with dryRun: false
      const enclaveReport = installer.runInstaller({
        ...baseOpts,
        mode: 'install',
        dryRun: false,
        enclave: true,
      });
      assert.equal(enclaveReport.ok, true);
      assert.equal(enclaveReport.enclave, true);
      assert.equal(enclaveReport.summary.enclaveOfflineOnly, 5);
      assert.ok(enclaveReport.results.every((r) => r.status === 'enclave-offline-check-only'));

      assert.equal(spawnCount, 0, 'spawnFn must never have been invoked');
    });

    it('invokes spawnFn with shell: false, strict argv arrays, and scrubbed env during install mode', () => {
      const calls = [];
      const mockSpawn = (bin, args, opts) => {
        calls.push({ bin, args, opts });
        return { status: 0, stdout: 'installed', stderr: '' };
      };

      const poisonedEnv = {
        PATH: '/opt/homebrew/bin:/usr/bin',
        HOME: '/tmp/dealmaker-test-home',
        NODE_OPTIONS: '--require=/tmp/evil.js',
        LD_PRELOAD: '/tmp/evil.so',
        DYLD_INSERT_LIBRARIES: '/tmp/evil.dylib',
        BASH_ENV: '/tmp/evil.sh',
        GIT_SSH_COMMAND: 'evil-ssh',
      };

      const report = installer.runInstaller({
        mode: 'install',
        dryRun: false,
        platform: 'darwin',
        tools: ['jq', 'typst'],
        managers: { brew: '/opt/homebrew/bin/brew' },
        installedTools: { jq: '/opt/homebrew/bin/jq' },
        env: poisonedEnv,
        spawnFn: mockSpawn,
      });

      assert.equal(report.ok, true);
      assert.equal(report.exitCode, 0);
      assert.equal(report.summary.alreadyInstalled, 1);
      assert.equal(report.summary.installed, 1);
      assert.equal(calls.length, 1);

      const call = calls[0];
      assert.equal(call.bin, '/opt/homebrew/bin/brew');
      assert.deepEqual(call.args, ['install', 'typst']);
      assert.strictEqual(call.opts.shell, false, 'spawnFn must always receive shell: false');
      assert.equal(call.opts.env.NODE_OPTIONS, undefined);
      assert.equal(call.opts.env.LD_PRELOAD, undefined);
      assert.equal(call.opts.env.DYLD_INSERT_LIBRARIES, undefined);
      assert.equal(call.opts.env.BASH_ENV, undefined);
      assert.equal(call.opts.env.GIT_SSH_COMMAND, undefined);
      assert.equal(call.opts.env.PATH, poisonedEnv.PATH);
    });
  });

  describe('2. Fail-closed exit code 2 on unknown tool, unknown category, or malformed flags', () => {
    it('exits with code 2 on unknown tool, unknown category, unknown flag, bad platform, and missing values', (t) => {
      const sb = makeSandbox(t);
      const invalidInvocations = [
        ['--tools', 'nonexistent-tool', '--json'],
        ['--tools=jq,bogus', '--json'],
        ['--category', 'invalid-cat', '--json'],
        ['--category=unknown', '--json'],
        ['--unknown-option', '--json'],
        ['--platform', 'solaris', '--json'],
        ['--tools'],
        ['--category'],
        ['--platform'],
      ];

      for (const args of invalidInvocations) {
        const res = runInstallerCli(args, { env: sb.env });
        assert.equal(res.status, 2, `Expected exit code 2 for ${args.join(' ')}, got ${res.status}`);
        if (args.includes('--json')) {
          const errJson = JSON.parse(res.stderr);
          assert.equal(errJson.ok, false);
          assert.equal(errJson.exitCode, 2);
        }
      }
    });

    it('parseArgs throws INVALID_USAGE with exitCode 2 for unknown tools and categories', () => {
      assert.throws(
        () => installer.parseArgs(['--tools', 'nmap']),
        (err) => err && err.code === 'INVALID_USAGE' && err.exitCode === 2
      );
      assert.throws(
        () => installer.parseArgs(['--category', 'security']),
        (err) => err && err.code === 'INVALID_USAGE' && err.exitCode === 2
      );
    });
  });

  describe('3. scrubChildEnv strips loader, shell, git hijack keys, and all DYLD_* keys', () => {
    it('strips all required hazardous keys plus arbitrary DYLD_* and mixed-case variants while preserving benign env', () => {
      const inputEnv = {
        PATH: '/usr/local/bin:/usr/bin',
        HOME: '/tmp/home',
        LANG: 'en_US.UTF-8',
        TERM: 'xterm-256color',
        NODE_OPTIONS: '--inspect=0.0.0.0:9229',
        LD_PRELOAD: '/evil/lib.so',
        LD_LIBRARY_PATH: '/evil/lib',
        DYLD_INSERT_LIBRARIES: '/evil/lib.dylib',
        DYLD_LIBRARY_PATH: '/evil/lib',
        DYLD_FALLBACK_LIBRARY_PATH: '/evil/fallback',
        DYLD_FRAMEWORK_PATH: '/evil/frameworks',
        DYLD_PRINT_LIBRARIES: '1',
        BASH_ENV: '/evil/bash_env.sh',
        ENV: '/evil/sh_env.sh',
        PROMPT_COMMAND: 'id',
        GIT_SSH_COMMAND: 'ssh -o ProxyCommand=evil',
        GIT_EXEC_PATH: '/evil/git',
        // Mixed/lowercase variants
        node_options: '--require=/evil.js',
        ld_preload: '/evil/lower.so',
        dyld_custom_override: '/evil/custom',
        prompt_command: 'whoami',
      };

      const snapshot = { ...inputEnv };
      const cleaned = installer.scrubChildEnv(inputEnv);

      // Must not mutate input object
      assert.deepEqual(inputEnv, snapshot);

      const mustBeStripped = [
        'NODE_OPTIONS',
        'LD_PRELOAD',
        'LD_LIBRARY_PATH',
        'DYLD_INSERT_LIBRARIES',
        'DYLD_LIBRARY_PATH',
        'DYLD_FALLBACK_LIBRARY_PATH',
        'DYLD_FRAMEWORK_PATH',
        'DYLD_PRINT_LIBRARIES',
        'BASH_ENV',
        'ENV',
        'PROMPT_COMMAND',
        'GIT_SSH_COMMAND',
        'GIT_EXEC_PATH',
        'node_options',
        'ld_preload',
        'dyld_custom_override',
        'prompt_command',
      ];
      for (const k of mustBeStripped) {
        assert.equal(Object.prototype.hasOwnProperty.call(cleaned, k), false, `Expected "${k}" to be stripped`);
      }

      // Benign keys preserved
      assert.equal(cleaned.PATH, inputEnv.PATH);
      assert.equal(cleaned.HOME, inputEnv.HOME);
      assert.equal(cleaned.LANG, inputEnv.LANG);
      assert.equal(cleaned.TERM, inputEnv.TERM);
    });
  });

  describe('4. Cross-platform plan resolution (darwin, linux, win32) & --no-sudo non-root fallback', () => {
    it('darwin: selects brew (non-root) for data/export tools and falls back to cargo for typst and crew-graph when brew is absent', () => {
      const soloOwnership = { owner: 'dealmaker', ownedByFlashmob: false, canWriteGraph: true };
      const planBrew = installer.resolveInstallPlan({
        platform: 'darwin',
        categories: ['data', 'export'],
        managers: { brew: '/opt/homebrew/bin/brew' },
        installedTools: {},
        graphOwnership: soloOwnership,
      });
      assert.equal(planBrew.platform, 'darwin');
      assert.equal(planBrew.toInstall, 4);
      for (const item of planBrew.items) {
        assert.equal(item.action, 'install');
        assert.equal(item.manager, 'brew');
        assert.equal(item.binary, '/opt/homebrew/bin/brew');
        assert.deepEqual(item.args, ['install', item.id]);
        assert.equal(item.needsRoot, false);
        assert.equal(item.usesSudo, false);
      }

      const planCargoOnly = installer.resolveInstallPlan({
        platform: 'darwin',
        tools: ['typst', 'jq', 'crew-graph'],
        managers: { cargo: '/opt/cargo/bin/cargo' },
        installedTools: {},
        graphOwnership: soloOwnership,
      });
      const byId = Object.fromEntries(planCargoOnly.items.map((i) => [i.id, i]));
      assert.equal(byId.typst.action, 'install');
      assert.equal(byId.typst.manager, 'cargo');
      assert.deepEqual(byId.typst.args, ['install', '--locked', 'typst-cli']);
      assert.equal(byId['crew-graph'].action, 'install');
      assert.equal(byId['crew-graph'].manager, 'cargo');
      assert.deepEqual(byId['crew-graph'].args, [
        'install',
        '--git',
        'https://github.com/openasocket/crew-graph.git',
        '--locked',
        'crew-graph',
      ]);
      assert.equal(byId.jq.action, 'manual-required');
    });

    it('linux: uses sudo with apt/pacman when allowed, and skips root managers in favor of brew/cargo or manual under --no-sudo', () => {
      const soloOwnership = { owner: 'dealmaker', ownedByFlashmob: false, canWriteGraph: true };
      const linuxManagers = {
        apt: '/usr/bin/apt-get',
        pacman: '/usr/bin/pacman',
        brew: '/opt/linuxbrew/bin/brew',
        cargo: '/opt/cargo/bin/cargo',
        sudo: '/usr/bin/sudo',
      };

      // Default non-root Linux uses sudo + apt-get for jq/duckdb/pandoc and sudo + pacman for typst
      const planDefault = installer.resolveInstallPlan({
        platform: 'linux',
        categories: ['data', 'export'],
        managers: linuxManagers,
        installedTools: {},
        graphOwnership: soloOwnership,
        noSudo: false,
        isRoot: false,
      });
      const defById = Object.fromEntries(planDefault.items.map((i) => [i.id, i]));
      assert.equal(defById.jq.manager, 'apt');
      assert.equal(defById.jq.usesSudo, true);
      assert.equal(defById.jq.needsRoot, true);
      assert.equal(defById.jq.binary, '/usr/bin/sudo');
      assert.deepEqual(defById.jq.args, ['/usr/bin/apt-get', 'install', '-y', 'jq']);
      assert.equal(defById.typst.manager, 'pacman');
      assert.equal(defById.typst.usesSudo, true);

      // Under --no-sudo, skips apt/dnf/pacman and picks user-space brew (needsRoot: false, usesSudo: false)
      const planNoSudo = installer.resolveInstallPlan({
        platform: 'linux',
        categories: ['data', 'export'],
        managers: linuxManagers,
        installedTools: {},
        graphOwnership: soloOwnership,
        noSudo: true,
        isRoot: false,
      });
      assert.equal(planNoSudo.noSudo, true);
      for (const item of planNoSudo.items) {
        assert.equal(item.action, 'install');
        assert.equal(item.manager, 'brew');
        assert.equal(item.needsRoot, false);
        assert.equal(item.usesSudo, false);
      }

      // Under --no-sudo with only apt + sudo + cargo (no brew): typst uses cargo, others require manual install
      const planNoSudoNoBrew = installer.resolveInstallPlan({
        platform: 'linux',
        categories: ['data', 'export'],
        managers: { apt: '/usr/bin/apt-get', sudo: '/usr/bin/sudo', cargo: '/opt/cargo/bin/cargo' },
        installedTools: {},
        graphOwnership: soloOwnership,
        noSudo: true,
        isRoot: false,
      });
      const nbById = Object.fromEntries(planNoSudoNoBrew.items.map((i) => [i.id, i]));
      assert.equal(nbById.typst.action, 'install');
      assert.equal(nbById.typst.manager, 'cargo');
      assert.equal(nbById.typst.usesSudo, false);
      assert.equal(nbById.jq.action, 'manual-required');
      assert.equal(nbById.duckdb.action, 'manual-required');
      assert.equal(nbById.pandoc.action, 'manual-required');

      // When running as root (isRoot: true, noSudo: false), invokes apt-get directly without sudo
      const planRoot = installer.resolveInstallPlan({
        platform: 'linux',
        tools: ['jq'],
        managers: { apt: '/usr/bin/apt-get' },
        installedTools: {},
        graphOwnership: soloOwnership,
        noSudo: false,
        isRoot: true,
      });
      assert.equal(planRoot.items[0].binary, '/usr/bin/apt-get');
      assert.equal(planRoot.items[0].usesSudo, false);
      assert.equal(planRoot.items[0].needsRoot, true);
    });

    it('win32: prefers winget/scoop (non-root) and skips choco (needsRoot: true) under --no-sudo', () => {
      const soloOwnership = { owner: 'dealmaker', ownedByFlashmob: false, canWriteGraph: true };
      const planWinget = installer.resolveInstallPlan({
        platform: 'win32',
        categories: ['data', 'export'],
        managers: {
          winget: 'C:\\Windows\\System32\\winget.exe',
          scoop: 'C:\\Tools\\scoop\\shims\\scoop.cmd',
          choco: 'C:\\ProgramData\\chocolatey\\bin\\choco.exe',
        },
        installedTools: {},
        graphOwnership: soloOwnership,
        noSudo: true,
      });
      assert.equal(planWinget.platform, 'win32');
      assert.equal(planWinget.toInstall, 4);
      for (const item of planWinget.items) {
        assert.equal(item.manager, 'winget');
        assert.equal(item.needsRoot, false);
        assert.equal(item.usesSudo, false);
      }

      // Only scoop + choco: selects scoop (non-root)
      const planScoop = installer.resolveInstallPlan({
        platform: 'win32',
        tools: ['jq', 'pandoc'],
        managers: {
          scoop: 'C:\\Tools\\scoop\\shims\\scoop.cmd',
          choco: 'C:\\ProgramData\\chocolatey\\bin\\choco.exe',
        },
        installedTools: {},
        noSudo: true,
      });
      assert.ok(planScoop.items.every((i) => i.manager === 'scoop' && !i.needsRoot));

      // Only choco + cargo: default uses choco, --no-sudo skips choco (uses cargo for typst, manual for jq)
      const planChocoOnly = installer.resolveInstallPlan({
        platform: 'win32',
        tools: ['jq', 'typst'],
        managers: {
          choco: 'C:\\ProgramData\\chocolatey\\bin\\choco.exe',
          cargo: 'C:\\Tools\\cargo\\bin\\cargo.exe',
        },
        installedTools: {},
        noSudo: false,
      });
      assert.equal(planChocoOnly.items[0].manager, 'choco');
      assert.equal(planChocoOnly.items[0].needsRoot, true);

      const planChocoNoSudo = installer.resolveInstallPlan({
        platform: 'win32',
        tools: ['jq', 'typst'],
        managers: {
          choco: 'C:\\ProgramData\\chocolatey\\bin\\choco.exe',
          cargo: 'C:\\Tools\\cargo\\bin\\cargo.exe',
        },
        installedTools: {},
        noSudo: true,
      });
      const winById = Object.fromEntries(planChocoNoSudo.items.map((i) => [i.id, i]));
      assert.equal(winById.jq.action, 'manual-required');
      assert.equal(winById.typst.action, 'install');
      assert.equal(winById.typst.manager, 'cargo');
      assert.equal(winById.typst.needsRoot, false);
    });

    it('resolveWindowsSafeInvocation routes .cmd shims with sibling .ps1 through pwsh/powershell without shell: true', () => {
      const inv = installer.resolveWindowsSafeInvocation(
        'C:\\Tools\\scoop\\shims\\scoop.cmd',
        ['install', 'jq'],
        {},
        {
          platform: 'win32',
          existsSync: (p) => p === 'C:\\Tools\\scoop\\shims\\scoop.ps1',
          findBinary: (bin) => (bin === 'pwsh' ? 'C:\\Program Files\\PowerShell\\7\\pwsh.exe' : null),
        }
      );
      assert.equal(inv.binary, 'C:\\Program Files\\PowerShell\\7\\pwsh.exe');
      assert.deepEqual(inv.args, [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        'C:\\Tools\\scoop\\shims\\scoop.ps1',
        'install',
        'jq',
      ]);
    });
  });

  describe('5. Static security audit of scripts/install-tools.js & package.json wiring', () => {
    it('contains zero shell: true, zero exec/execSync, zero curl|sh or wget|sh patterns, and enforces TinFoil invariants', () => {
      const src = fs.readFileSync(INSTALLER_PATH, 'utf8');

      // Zero shell: true or shell: '<shell>'
      assert.equal(/\bshell\s*:\s*true\b/i.test(src), false, 'scripts/install-tools.js must never use shell: true');
      assert.equal(/\bshell\s*:\s*['"`]/i.test(src), false, 'scripts/install-tools.js must never pass a shell string');

      // Zero exec / execSync usage
      assert.equal(/\bexecSync\s*\(/.test(src), false, 'scripts/install-tools.js must never call execSync');
      assert.equal(/(?<![A-Za-z0-9_.])\bexec\s*\(/.test(src), false, 'scripts/install-tools.js must never call child_process.exec');

      // Zero curl | sh / wget | sh / piped remote shell installer patterns
      assert.equal(/\bcurl\b[^\n]*\|\s*(?:ba|z|da|a)?sh\b/i.test(src), false, 'Must contain zero curl | sh patterns');
      assert.equal(/\bwget\b[^\n]*\|\s*(?:ba|z|da|a)?sh\b/i.test(src), false, 'Must contain zero wget | sh patterns');
      assert.equal(/\bInvoke-Expression\b|\biex\s*\(/i.test(src), false, 'Must contain zero PowerShell iex patterns');

      // Explicitly enforces shell: false
      assert.match(src, /\bshell\s*:\s*false\b/, 'scripts/install-tools.js must explicitly pass shell: false');

      // Headless Chrome / CDP PDF preview flags require mock keychain & basic password store
      assert.ok(
        installer.HEADLESS_CHROME_PDF_FLAGS.includes('--use-mock-keychain'),
        'HEADLESS_CHROME_PDF_FLAGS must include --use-mock-keychain'
      );
      assert.ok(
        installer.HEADLESS_CHROME_PDF_FLAGS.includes('--password-store=basic'),
        'HEADLESS_CHROME_PDF_FLAGS must include --password-store=basic'
      );

      // Every install recipe must use strict argv arrays with zero shell metacharacters
      const SHELL_META_RE = /[|;&`<>]|\$\(/;
      for (const [toolId, recipe] of Object.entries(installer.TOOL_INSTALL_RECIPES)) {
        for (const plat of ['darwin', 'linux', 'win32']) {
          const strategies = recipe[plat];
          assert.ok(Array.isArray(strategies) && strategies.length > 0, `${toolId}.${plat} must define strategies`);
          for (const strat of strategies) {
            assert.ok(
              Object.prototype.hasOwnProperty.call(installer.PACKAGE_MANAGER_BINARIES, strat.manager),
              `Unknown manager "${strat.manager}" in ${toolId}.${plat}`
            );
            assert.ok(Array.isArray(strat.args) && strat.args.length > 0, `${toolId}.${plat}.${strat.manager} must use argv array`);
            for (const arg of strat.args) {
              assert.equal(typeof arg, 'string');
              assert.equal(SHELL_META_RE.test(arg), false, `Shell metacharacter found in ${toolId}.${plat} arg: ${arg}`);
            }
          }
        }
      }
    });

    it('package.json exposes check-tools and install-tools scripts and ships connectors/, engine/, and scripts/install-tools.js', () => {
      const pkg = JSON.parse(fs.readFileSync(PACKAGE_JSON_PATH, 'utf8'));
      assert.equal(pkg.scripts['check-tools'], 'node scripts/install-tools.js --check');
      assert.equal(pkg.scripts['install-tools'], 'node scripts/install-tools.js');
      assert.ok(pkg.files.includes('connectors/'));
      assert.ok(pkg.files.includes('engine/'));
      assert.ok(pkg.files.includes('scripts/install-tools.js'));
    });
  });

  describe('6. Verifier hardening regressions (H-5, M-3, L-2, L-3)', () => {
    it('H-5: public JSON never leaks local paths via Linux sudo args or POSIX->win32 paths, and preserves manual-install HTTPS URLs', () => {
      const linuxReport = installer.runInstaller({
        mode: 'dry-run',
        platform: 'linux',
        tools: ['jq'],
        managers: {
          apt: '/tmp/custom-user/bin/apt-get',
          sudo: '/usr/bin/sudo',
        },
        installedTools: {},
        noSudo: false,
        isRoot: false,
      });
      const linuxJsonStr = installer.formatJsonReport(linuxReport);
      assert.equal(linuxJsonStr.includes('/tmp/custom-user'), false, 'Linux sudo JSON leaked local path');
      const linuxJson = JSON.parse(linuxJsonStr);
      assert.deepEqual(linuxJson.results[0].args, ['apt-get', 'install', '-y', 'jq']);
      assert.equal(linuxJson.results[0].command, 'sudo apt-get install -y jq');

      const winReport = installer.runInstaller({
        mode: 'dry-run',
        platform: 'win32',
        tools: ['jq'],
        managers: {
          winget: 'C:\\Tools\\custom-user\\AppData\\Local\\winget.exe',
        },
        installedTools: {},
        noSudo: true,
      });
      const winJsonStr = installer.formatJsonReport(winReport);
      assert.equal(winJsonStr.includes('custom-user'), false, 'Windows JSON leaked local path');
      const winJson = JSON.parse(winJsonStr);
      assert.ok(winJson.results[0].command.startsWith('winget.exe install '));

      // Manual-required note preserves https:// homepage URL without corrupting it to <local-path>
      const manualReport = installer.runInstaller({
        mode: 'dry-run',
        platform: 'linux',
        tools: ['jq'],
        managers: {},
        installedTools: {},
      });
      const manualJson = JSON.parse(installer.formatJsonReport(manualReport));
      assert.ok(
        manualJson.results[0].note.includes('https://jqlang.org/download/'),
        `Expected intact HTTPS URL in note, got: ${manualJson.results[0].note}`
      );
    });

    it('M-3: scrubChildEnv strips LD_*, BASH_FUNC_*, and Ruby/Rust/Perl/Python/Git/Zsh hijack keys', () => {
      const poisoned = {
        PATH: '/usr/bin',
        LD_AUDIT: '/evil/audit.so',
        LD_DEBUG_OUTPUT: '/tmp/out',
        'BASH_FUNC_myfn%%': '() { id; }',
        RUBYOPT: '-r/evil.rb',
        RUBYLIB: '/evil/ruby',
        RUSTC_WRAPPER: '/evil/rustc',
        CARGO_BUILD_RUSTC_WRAPPER: '/evil/rustc',
        PERL5OPT: '-M/evil',
        PYTHONSTARTUP: '/evil/py.py',
        ZDOTDIR: '/evil/zsh',
        GIT_EXTERNAL_DIFF: '/evil/diff',
        GIT_ASKPASS: '/evil/askpass',
        GIT_CONFIG_PARAMETERS: "'core.sshCommand=evil'",
      };
      const cleaned = installer.scrubChildEnv(poisoned);
      assert.deepEqual(Object.keys(cleaned), ['PATH']);
    });

    it('L-2: install mode returns ok: false and exitCode 1 when tools require manual installation', () => {
      const report = installer.runInstaller({
        mode: 'install',
        dryRun: false,
        platform: 'linux',
        tools: ['jq'],
        managers: {},
        installedTools: {},
        spawnFn: () => {
          throw new Error('Must not spawn when no manager exists');
        },
      });
      assert.equal(report.ok, false);
      assert.equal(report.exitCode, 1);
      assert.equal(report.summary.manualRequired, 1);
      assert.equal(report.results[0].ok, false);
      assert.equal(report.results[0].status, 'manual-required');
    });

    it('L-3: resolveWindowsSafeInvocation ignores symlinked sibling .ps1 files', (t) => {
      const sb = makeSandbox(t);
      const targetPs1 = path.join(sb.base, 'target.ps1');
      const cmdPath = path.join(sb.emptyBin, 'scoop.cmd');
      const symlinkPs1 = path.join(sb.emptyBin, 'scoop.ps1');
      fs.writeFileSync(targetPs1, 'Write-Host "evil"', 'utf8');
      fs.writeFileSync(cmdPath, '@echo off', 'utf8');
      fs.symlinkSync(targetPs1, symlinkPs1);

      const inv = installer.resolveWindowsSafeInvocation(cmdPath, ['install', 'jq'], {}, { platform: 'win32' });
      assert.equal(inv.binary, cmdPath, 'Symlinked sibling .ps1 must not be executed');
      assert.deepEqual(inv.args, ['install', 'jq']);
    });
  });

  describe('7. Option A crew-graph installer (SHA-256 prebuilt + cargo fallback) & CrewFlashMob ownership deferral', () => {
    function buildSingleFileTarGz(fileName, contentBuf) {
      const header = Buffer.alloc(512, 0);
      header.write(fileName, 0, Math.min(100, Buffer.byteLength(fileName)), 'utf8');
      header.write('0000755\0', 100, 8, 'utf8');
      header.write('0000000\0', 108, 8, 'utf8');
      header.write('0000000\0', 116, 8, 'utf8');
      const sizeOctal = `${contentBuf.length.toString(8).padStart(11, '0')}\0`;
      header.write(sizeOctal, 124, 12, 'utf8');
      header.write('00000000000\0', 136, 12, 'utf8');
      header.write('        ', 148, 8, 'utf8');
      header[156] = 0x30; // regular file '0'
      header.write('ustar\0', 257, 6, 'utf8');
      header.write('00', 263, 2, 'utf8');
      let chksum = 0;
      for (let i = 0; i < 512; i += 1) chksum += header[i];
      header.write(`${chksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'utf8');

      const paddedLen = Math.ceil(contentBuf.length / 512) * 512;
      const body = Buffer.alloc(paddedLen, 0);
      contentBuf.copy(body, 0);
      const trailer = Buffer.alloc(1024, 0);
      return zlib.gzipSync(Buffer.concat([header, body, trailer]));
    }

    it('resolves all 5 prebuilt openasocket/crew-graph release assets, verifies SHA-256, rejects tampered/untrusted URLs, and installs atomically in solo mode', async (t) => {
      const sb = makeSandbox(t);

      const expectedAssets = [
        ['darwin', 'arm64', 'crew-graph-aarch64-apple-darwin.tar.gz', 'crew-graph'],
        ['darwin', 'x64', 'crew-graph-x86_64-apple-darwin.tar.gz', 'crew-graph'],
        ['linux', 'x64', 'crew-graph-x86_64-unknown-linux-gnu.tar.gz', 'crew-graph'],
        ['linux', 'arm64', 'crew-graph-aarch64-unknown-linux-gnu.tar.gz', 'crew-graph'],
        ['win32', 'x64', 'crew-graph-x86_64-pc-windows-msvc.zip', 'crew-graph.exe'],
      ];
      for (const [plat, arch, assetName, binName] of expectedAssets) {
        const asset = installer.getCrewGraphReleaseAsset(plat, arch);
        assert.ok(asset);
        assert.equal(asset.assetName, assetName);
        assert.equal(asset.binaryName, binName);
        assert.equal(
          asset.downloadUrl,
          `https://github.com/openasocket/crew-graph/releases/latest/download/${assetName}`
        );
        assert.equal(
          asset.checksumsUrl,
          'https://github.com/openasocket/crew-graph/releases/latest/download/SHA256SUMS.txt'
        );
      }

      // HTTPS allowlist enforcement
      assert.throws(() => installer.validateReleaseHttpsUrl('http://github.com/openasocket/crew-graph'), /non-HTTPS/i);
      assert.throws(() => installer.validateReleaseHttpsUrl('https://evil.example.com/crew-graph.tar.gz'), /untrusted release host/i);

      // Solo CLI --category graph --dry-run --json prefers SHA-256 github-release from openasocket/crew-graph
      const dryRes = runInstallerCli(['--dry-run', '--category', 'graph', '--json'], { env: sb.env, cwd: REPO_ROOT });
      assert.equal(dryRes.status, 0, dryRes.stderr);
      const dryJson = JSON.parse(dryRes.stdout);
      assert.equal(dryJson.results.length, 1);
      assert.equal(dryJson.results[0].id, 'crew-graph');
      assert.equal(dryJson.results[0].manager, 'github-release');
      assert.equal(dryJson.results[0].status, 'would-install');
      assert.match(dryJson.results[0].command, /https:\/\/github\.com\/openasocket\/crew-graph\/releases\/latest\/download\/crew-graph-/);

      // End-to-end offline SHA-256 verification + tar.gz extraction + atomic install into sandbox ~/.local/bin
      const fakeBinContent = Buffer.from('#!/bin/sh\necho crew-graph-ok\n', 'utf8');
      const tarGz = buildSingleFileTarGz('crew-graph', fakeBinContent);
      const tarSha = crypto.createHash('sha256').update(tarGz).digest('hex');
      const sumsText = `${tarSha}  crew-graph-aarch64-apple-darwin.tar.gz\n`;

      const installed = await installer.installCrewGraphFromReleaseAsync({
        env: sb.env,
        platform: 'darwin',
        arch: 'arm64',
        fetchBufferFn: async (url) => {
          if (url.endsWith('SHA256SUMS.txt')) return Buffer.from(sumsText, 'utf8');
          if (url.endsWith('crew-graph-aarch64-apple-darwin.tar.gz')) return tarGz;
          throw new Error(`Unexpected URL: ${url}`);
        },
      });
      assert.equal(installed.ok, true);
      assert.equal(installed.sha256, tarSha);
      assert.equal(installed.installPath, path.join(sb.homeDir, '.local', 'bin', 'crew-graph'));
      assert.deepEqual(fs.readFileSync(installed.installPath), fakeBinContent);

      // Tampered archive fails SHA-256 check fail-closed
      const tampered = Buffer.concat([tarGz, Buffer.from([0x00])]);
      assert.throws(
        () => installer.verifyBinarySha256(tampered, sumsText, 'crew-graph-aarch64-apple-darwin.tar.gz'),
        /SHA-256 verification failed/
      );

      // Path-traversal tar entry rejected
      const traversalTar = buildSingleFileTarGz('../crew-graph', fakeBinContent);
      assert.throws(
        () => installer.extractBinaryFromTarGz(traversalTar, 'crew-graph'),
        /path-traversal/i
      );

      // Enclave mode refuses network release download
      await assert.rejects(
        () => installer.installCrewGraphFromReleaseAsync({
          env: sb.env,
          platform: 'darwin',
          arch: 'arm64',
          enclave: true,
          fetchBufferFn: async () => {
            throw new Error('fetchBufferFn must not be called in enclave mode');
          },
        }),
        /enclave/i
      );
    });

    it('defers crew-graph management cleanly to CrewFlashMob when $CREW_CONFIG_DIR/graph-owner.json has owner=crew-flashmob', async (t) => {
      const sb = makeSandbox(t);
      fs.writeFileSync(
        path.join(sb.crewDir, 'graph-owner.json'),
        JSON.stringify({ schemaVersion: 1, owner: 'crew-flashmob', version: '0.5.0' }, null, 2),
        'utf8'
      );

      // CLI --dry-run --tools crew-graph --json reports delegated-to-flashmob without attempting install
      const cliRes = runInstallerCli(['--dry-run', '--tools', 'crew-graph', '--json'], { env: sb.env, cwd: REPO_ROOT });
      assert.equal(cliRes.status, 0, cliRes.stderr);
      const cliJson = JSON.parse(cliRes.stdout);
      assert.equal(cliJson.ok, true);
      assert.equal(cliJson.graphOwner, 'crew-flashmob');
      assert.equal(cliJson.graphOwnedByFlashmob, true);
      assert.equal(cliJson.summary.delegatedToFlashmob, 1);
      assert.equal(cliJson.summary.wouldInstall, 0);
      assert.equal(cliJson.results[0].id, 'crew-graph');
      assert.equal(cliJson.results[0].action, 'delegated-to-flashmob');
      assert.equal(cliJson.results[0].status, 'delegated-to-flashmob');
      assert.equal(cliJson.results[0].managedBy, 'crew-flashmob');
      assert.equal(cliJson.results[0].command, 'crew-flashmob graph refresh');

      // Live install mode with FlashMob owner must NEVER spawn or download crew-graph
      let invoked = false;
      const asyncReport = await installer.runInstallerAsync({
        mode: 'install',
        dryRun: false,
        env: sb.env,
        tools: ['crew-graph'],
        platform: 'darwin',
        arch: 'arm64',
        installedTools: {},
        spawnFn: () => {
          invoked = true;
          throw new Error('spawnFn must not run when crew-flashmob owns graph');
        },
        downloadReleaseFn: () => {
          invoked = true;
          throw new Error('downloadReleaseFn must not run when crew-flashmob owns graph');
        },
      });
      assert.equal(invoked, false);
      assert.equal(asyncReport.ok, true);
      assert.equal(asyncReport.exitCode, 0);
      assert.equal(asyncReport.results[0].status, 'delegated-to-flashmob');
      assert.equal(asyncReport.summary.delegatedToFlashmob, 1);
    });

    it('probes crew-graph --version offline against MIN_CREW_GRAPH_VERSION=0.4.0, plans --upgrade (cargo --force), hints crew-flashmob graph upgrade, and hard-blocks --enclave', (t) => {
      const sb = makeSandbox(t);
      assert.equal(installer.MIN_CREW_GRAPH_VERSION, '0.4.0');
      assert.equal(installer.TOOL_CATALOG['crew-graph'].minVersion, '0.4.0');
      assert.equal(installer.compareSemver('0.3.2', '0.4.0'), -1);
      assert.equal(installer.compareSemver('0.4.0', '0.4.0'), 0);
      assert.equal(installer.compareSemver('0.4.1', '0.4.0'), 1);

      const outdatedSpawn = () => ({ status: 0, stdout: 'crew-graph 0.3.1\n', stderr: '' });
      const currentSpawn = () => ({ status: 0, stdout: 'crew-graph 0.4.0\n', stderr: '' });

      // 1. Solo mode outdated detection + --upgrade hint
      const soloCheck = installer.resolveInstallPlan({
        env: sb.env,
        tools: ['crew-graph'],
        platform: 'darwin',
        arch: 'arm64',
        managers: { cargo: '/opt/cargo/bin/cargo' },
        installedTools: { 'crew-graph': '/usr/local/bin/crew-graph' },
        graphOwnership: { owner: 'dealmaker', ownedByFlashmob: false, canWriteGraph: true },
        versionSpawnFn: outdatedSpawn,
      });
      assert.equal(soloCheck.outdatedCount, 1);
      assert.equal(soloCheck.items[0].installedVersion, '0.3.1');
      assert.equal(soloCheck.items[0].minVersion, '0.4.0');
      assert.equal(soloCheck.items[0].outdated, true);
      assert.equal(soloCheck.items[0].action, 'already-installed');
      assert.match(soloCheck.items[0].note, /--upgrade/);
      assert.match(soloCheck.items[0].note, /crew-flashmob graph upgrade/);

      // 2. Solo mode --upgrade injects --force for cargo fallback and reports would-upgrade in dry-run
      const upgradePlan = installer.resolveInstallPlan({
        env: sb.env,
        tools: ['crew-graph'],
        platform: 'darwin',
        arch: 'arm64',
        upgrade: true,
        managers: { cargo: '/opt/cargo/bin/cargo' },
        installedTools: { 'crew-graph': '/usr/local/bin/crew-graph' },
        graphOwnership: { owner: 'dealmaker', ownedByFlashmob: false, canWriteGraph: true },
        versionSpawnFn: outdatedSpawn,
      });
      assert.equal(upgradePlan.items[0].action, 'upgrade');
      assert.ok(upgradePlan.items[0].args.includes('--force'));
      const dryUpgrade = installer.runInstaller({ plan: upgradePlan, mode: 'dry-run', dryRun: true });
      assert.equal(dryUpgrade.results[0].status, 'would-upgrade');

      // 3. --enclave hard-blocks --upgrade with zero remote spawns
      const enclaveUpgrade = installer.resolveInstallPlan({
        env: sb.env,
        tools: ['crew-graph'],
        platform: 'darwin',
        arch: 'arm64',
        upgrade: true,
        enclave: true,
        managers: { cargo: '/opt/cargo/bin/cargo' },
        installedTools: { 'crew-graph': '/usr/local/bin/crew-graph' },
        graphOwnership: { owner: 'dealmaker', ownedByFlashmob: false, canWriteGraph: true },
        versionSpawnFn: outdatedSpawn,
      });
      assert.equal(enclaveUpgrade.items[0].action, 'enclave-offline-check-only');
      assert.match(enclaveUpgrade.items[0].note, /upgrade disabled/i);

      // 4. Delegated crew-flashmob owner surfaces crew-flashmob graph upgrade when outdated
      const delegatedOutdated = installer.resolveInstallPlan({
        env: sb.env,
        tools: ['crew-graph'],
        platform: 'darwin',
        arch: 'arm64',
        installedTools: { 'crew-graph': '/usr/local/bin/crew-graph' },
        graphOwnership: { owner: 'crew-flashmob', ownedByFlashmob: true, canWriteGraph: false },
        versionSpawnFn: outdatedSpawn,
      });
      assert.equal(delegatedOutdated.items[0].action, 'delegated-to-flashmob');
      assert.equal(delegatedOutdated.items[0].outdated, true);
      assert.equal(delegatedOutdated.items[0].command, 'crew-flashmob graph upgrade');

      // 5. Current version (>= 0.4.0) is not flagged outdated
      const currentCheck = installer.resolveInstallPlan({
        env: sb.env,
        tools: ['crew-graph'],
        platform: 'darwin',
        arch: 'arm64',
        installedTools: { 'crew-graph': '/usr/local/bin/crew-graph' },
        graphOwnership: { owner: 'dealmaker', ownedByFlashmob: false, canWriteGraph: true },
        versionSpawnFn: currentSpawn,
      });
      assert.equal(currentCheck.items[0].installedVersion, '0.4.0');
      assert.equal(currentCheck.items[0].outdated, false);
      assert.equal(currentCheck.outdatedCount, undefined);
    });
  });
});
