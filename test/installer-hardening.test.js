'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..');
const INSTALL_SCRIPT = path.join(REPO_ROOT, 'scripts', 'install-all.js');

const installer = require('../scripts/install-all');
const cursorSync = require('../scripts/cursor-sync');
const codexConfig = require('../scripts/codex-config');

function makeSandbox(prefix = 'dealmaker-harden-') {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  const homeDir = path.join(base, 'home');
  const crewDir = path.join(base, 'crew-config');
  const emptyBin = path.join(base, 'empty-bin');
  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(crewDir, { recursive: true });
  fs.mkdirSync(emptyBin, { recursive: true });
  return {
    base,
    homeDir,
    crewDir,
    emptyBin,
    env: {
      HOME: homeDir,
      USERPROFILE: homeDir,
      XDG_CONFIG_HOME: path.join(homeDir, '.config'),
      CREW_CONFIG_DIR: crewDir,
      PATH: emptyBin,
    },
    cleanup() {
      fs.rmSync(base, { recursive: true, force: true });
    },
  };
}

describe('DealMaker Installer Hardening Regressions (Classes 1, 2, 4, 5, 6, 7 & --mirror-skills)', () => {
  describe('Class 1: Symlink escape refusal, scoped SYNC_ITEMS, bounded reads & XDG alignment', () => {
    it('includes lib in SYNC_ITEMS and scopes .github and .crew so workflows and flashmob are never synced', () => {
      assert.ok(installer.SYNC_ITEMS.includes('lib'), 'SYNC_ITEMS must include lib');
      assert.ok(installer.SYNC_ITEMS.includes('.github/copilot-instructions.md'));
      assert.ok(installer.SYNC_ITEMS.includes('.github/plugin'));
      assert.equal(installer.SYNC_ITEMS.includes('.github'), false, 'must not sync unscoped .github');
      assert.ok(installer.SYNC_ITEMS.includes('.crew/sparks.example.yaml'));
      assert.ok(installer.SYNC_ITEMS.includes('.crew/universe-links.json'));
      assert.equal(installer.SYNC_ITEMS.includes('.crew'), false, 'must not sync unscoped .crew');
      assert.ok(cursorSync.DEFAULT_CURSOR_SYNC_ITEMS.includes('lib'), 'cursor default items must include lib');

      const sb = makeSandbox('harden-sync-scope-');
      try {
        const dest = path.join(sb.base, 'bundle-dest');
        installer.syncBundleToDir(REPO_ROOT, dest, false);
        assert.ok(fs.existsSync(path.join(dest, 'lib', 'fs-safe.js')));
        assert.ok(fs.existsSync(path.join(dest, '.github', 'copilot-instructions.md')));
        assert.ok(fs.existsSync(path.join(dest, '.github', 'plugin', 'plugin.json')));
        assert.ok(fs.existsSync(path.join(dest, '.crew', 'universe-links.json')));
        assert.equal(fs.existsSync(path.join(dest, '.github', 'workflows')), false);
        assert.equal(fs.existsSync(path.join(dest, '.crew', 'flashmob')), false);
      } finally {
        sb.cleanup();
      }
    });

    it('rejects nested destination symlinks and dangling symlinks in syncBundleToDir and syncCursorHarness without touching outside targets', () => {
      const sb = makeSandbox('harden-symlink-');
      try {
        const outsideDir = path.join(sb.base, 'outside-secret');
        fs.mkdirSync(outsideDir, { recursive: true });
        const sentinelFile = path.join(outsideDir, 'sentinel.txt');
        fs.writeFileSync(sentinelFile, 'untouched\n', 'utf8');

        // 1. Nested symlink inside syncBundleToDir destination
        const bundleDest = path.join(sb.base, 'bundle-dest');
        fs.mkdirSync(path.join(bundleDest, 'skills'), { recursive: true });
        fs.symlinkSync(outsideDir, path.join(bundleDest, 'skills', 'dealmaker'));
        assert.throws(
          () => installer.syncBundleToDir(REPO_ROOT, bundleDest, false),
          /Refusing.*symlink/i
        );
        assert.equal(fs.readFileSync(sentinelFile, 'utf8'), 'untouched\n');

        // 2. Dangling symlink inside syncBundleToDir destination
        const danglingDest = path.join(sb.base, 'dangling-dest');
        fs.mkdirSync(path.join(danglingDest, 'hooks'), { recursive: true });
        fs.symlinkSync(path.join(sb.base, 'nonexistent-target'), path.join(danglingDest, 'hooks', 'evil.js'));
        assert.throws(
          () => installer.syncBundleToDir(REPO_ROOT, danglingDest, false),
          /Refusing.*symlink/i
        );

        // 3. Nested symlink inside Cursor skills destination
        const cursorRoot = path.join(sb.homeDir, '.cursor');
        const cursorSkillDest = path.join(cursorRoot, 'skills', 'dealmaker');
        fs.mkdirSync(path.join(cursorSkillDest, 'nested'), { recursive: true });
        fs.symlinkSync(outsideDir, path.join(cursorSkillDest, 'nested', 'escape'));
        assert.throws(
          () =>
            cursorSync.syncCursorHarness({
              rootDir: REPO_ROOT,
              pluginId: 'dealmaker',
              version: '0.1.2',
              env: sb.env,
              home: sb.homeDir,
              dryRun: false,
            }),
          /Refusing.*symlink/i
        );
        assert.equal(fs.readFileSync(sentinelFile, 'utf8'), 'untouched\n');
      } finally {
        sb.cleanup();
      }
    });

    it('rejects intermediate-directory symlink escape (~/.claude/plugins -> outside) before creating, writing, or deleting anything outside', () => {
      const sb = makeSandbox('harden-intermediate-symlink-');
      try {
        const outsideDir = path.join(sb.base, 'outside-target');
        const outsideOldVersion = path.join(outsideDir, 'cache', 'dealmaker', 'dealmaker', '0.0.1');
        fs.mkdirSync(outsideOldVersion, { recursive: true });
        const sentinelFile = path.join(outsideDir, 'sentinel.txt');
        fs.writeFileSync(sentinelFile, 'untouched\n', 'utf8');
        const oldVersionSentinel = path.join(outsideOldVersion, 'keep.txt');
        fs.writeFileSync(oldVersionSentinel, 'must-not-delete\n', 'utf8');

        const claudeRoot = path.join(sb.homeDir, '.claude');
        fs.mkdirSync(claudeRoot, { recursive: true });
        fs.symlinkSync(outsideDir, path.join(claudeRoot, 'plugins'));

        const entriesBefore = fs.readdirSync(outsideDir).sort();

        // Direct syncBundleToDir with boundaryDir rejects before mkdir/copy
        assert.throws(
          () =>
            installer.syncBundleToDir(
              REPO_ROOT,
              path.join(claudeRoot, 'plugins', 'marketplaces', 'dealmaker'),
              false,
              claudeRoot
            ),
          /Refusing.*symlink/i
        );

        // Full syncClaudeHarness via syncAllHarnesses fails closed without touching outsideDir
        const report = installer.syncAllHarnesses({
          homeDir: sb.homeDir,
          env: sb.env,
          harnesses: ['claude'],
          dryRun: false,
        });
        const claude = report.harnesses.find((h) => h.id === 'claude');
        assert.equal(claude.status, 'error');
        assert.match(claude.error, /symlink/i);

        // Verify nothing was created, written, or deleted inside outsideDir
        assert.deepEqual(fs.readdirSync(outsideDir).sort(), entriesBefore);
        assert.equal(fs.existsSync(path.join(outsideDir, 'marketplaces')), false);
        assert.equal(fs.existsSync(path.join(outsideDir, 'installed_plugins.json')), false);
        assert.equal(fs.existsSync(path.join(outsideDir, 'known_marketplaces.json')), false);
        assert.equal(fs.readFileSync(sentinelFile, 'utf8'), 'untouched\n');
        assert.equal(fs.readFileSync(oldVersionSentinel, 'utf8'), 'must-not-delete\n');
      } finally {
        sb.cleanup();
      }
    });

    it('refuses oversized (>1 MiB) and symlinked config files in installer and codex-config while allowing macOS /tmp ancestor symlinks', () => {
      const sb = makeSandbox('harden-bounded-');
      try {
        // Oversized Claude settings.json fails closed without overwriting
        const claudeDir = path.join(sb.homeDir, '.claude');
        fs.mkdirSync(claudeDir, { recursive: true });
        const oversized = `{"pad":"${'a'.repeat(1024 * 1024 + 64)}"}`;
        fs.writeFileSync(path.join(claudeDir, 'settings.json'), oversized, 'utf8');

        const report = installer.syncAllHarnesses({
          homeDir: sb.homeDir,
          env: sb.env,
          harnesses: ['claude'],
          dryRun: false,
        });
        const claude = report.harnesses.find((h) => h.id === 'claude');
        assert.equal(claude.status, 'error');
        assert.match(claude.error, /exceeds maximum size/i);
        assert.equal(fs.readFileSync(path.join(claudeDir, 'settings.json'), 'utf8').length, oversized.length);

        // codex-config allows OS-level temp symlink ancestors (e.g., os.tmpdir()) when codexHome itself is a real dir
        const rawTmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'dealmaker-codex-tmp-'));
        try {
          const codexHome = path.join(rawTmpBase, '.codex');
          fs.mkdirSync(codexHome, { recursive: true });
          fs.writeFileSync(path.join(codexHome, 'config.toml'), '[model]\ndefault = "gpt-5"\n', 'utf8');
          const res = codexConfig.migrateCodexConfig({
            home: rawTmpBase,
            env: { HOME: rawTmpBase, CODEX_HOME: codexHome },
            dryRun: false,
          });
          assert.deepEqual(res, { changed: false });

          // Symlinked config.toml under codexHome MUST be refused
          const outside = path.join(rawTmpBase, 'outside.toml');
          fs.writeFileSync(outside, 'features.multi_agent = true\n', 'utf8');
          fs.unlinkSync(path.join(codexHome, 'config.toml'));
          fs.symlinkSync(outside, path.join(codexHome, 'config.toml'));
          assert.throws(
            () =>
              codexConfig.migrateCodexConfig({
                home: rawTmpBase,
                env: { HOME: rawTmpBase, CODEX_HOME: codexHome },
                dryRun: false,
              }),
            /symlink/i
          );
        } finally {
          fs.rmSync(rawTmpBase, { recursive: true, force: true });
        }
      } finally {
        sb.cleanup();
      }
    });

    it('aligns resolveCrewConfigDir with hooks/tooling.js so XDG_CONFIG_HOME is honored when CREW_CONFIG_DIR is unset', () => {
      const sb = makeSandbox('harden-xdg-');
      try {
        const xdg = path.join(sb.base, 'custom-xdg');
        assert.equal(
          installer.resolveCrewConfigDir(sb.homeDir, { XDG_CONFIG_HOME: xdg }),
          path.join(xdg, 'crew')
        );
        const explicit = path.join(sb.base, 'explicit-crew');
        assert.equal(
          installer.resolveCrewConfigDir(sb.homeDir, { XDG_CONFIG_HOME: xdg, CREW_CONFIG_DIR: explicit }),
          explicit
        );
      } finally {
        sb.cleanup();
      }
    });
  });

  describe('Class 2: Fail-closed TOML parsing for Grok multiline arrays and [[array_table]] boundaries', () => {
    it('preserves multiline enabled arrays, comments, literal/multiline strings, safe third-party non-kebab IDs, and [[array_table]] boundaries while stripping unsafe traversal/quote entries', () => {
      const toml = [
        '[model]',
        'default = "grok-code" # keep comment',
        '',
        '[plugins]',
        'trust = true',
        'enabled = [ # comment with ] bracket inside',
        '  "alpha", # basic string',
        "  'acme_plugin', # literal non-kebab third-party ID",
        '  "@acme/tool",',
        '  """vendor.plugin""",',
        "  '''lit-plugin''',",
        '  "../evil-traversal",',
        '  "foo/../bar",',
        '  "evil\\"inject",',
        '  "bad\\backslash",',
        '  "has space",',
        ']',
        '',
        '[[mcp_servers]]',
        'name = "demo"',
        'enabled = false',
        '',
      ].join('\n');

      const merged = installer.mergeGrokEnabledPluginsToml(toml, 'dealmaker');
      assert.match(merged, /trust = true/);
      assert.match(
        merged,
        /enabled = \["alpha", "acme_plugin", "@acme\/tool", "vendor\.plugin", "lit-plugin", "dealmaker"\]/
      );
      assert.equal(merged.includes('evil-traversal'), false);
      assert.equal(merged.includes('foo/../bar'), false);
      assert.equal(merged.includes('inject'), false);
      assert.equal(merged.includes('backslash'), false);
      assert.equal(merged.includes('has space'), false);
      assert.match(merged, /\[\[mcp_servers\]\]\nname = "demo"\nenabled = false/);
    });

    it('handles [[array_table]] section boundaries in mergeCodexConfigToml without clobbering sibling enabled keys', () => {
      const codexToml = [
        '[marketplaces.dealmaker]',
        'source_type = "local"',
        'source = "/old/path"',
        '',
        '[plugins."dealmaker@dealmaker"]',
        'enabled = false',
        '',
        '[[mcp_servers]]',
        'name = "filesystem"',
        'enabled = false',
        '',
      ].join('\n');

      const merged = installer.mergeCodexConfigToml(codexToml, 'dealmaker');
      assert.match(merged, /\[plugins\."dealmaker@dealmaker"\]\nenabled = true/);
      assert.match(merged, /\[\[mcp_servers\]\]\nname = "filesystem"\nenabled = false/);
    });

    it('fails closed on malformed Grok [plugins].enabled without corrupting config.toml on disk', () => {
      const badCases = [
        '[plugins]\nenabled = [\n  "a",\n  "b"\n', // unclosed [
        '[plugins]\nenabled = true\n', // non-array boolean
        '[plugins]\nenabled = "foo"\n', // non-array string
        '[plugins]\nenabled = ["unclosed\n', // unclosed basic string
        "[plugins]\nenabled = ['unclosed\n", // unclosed literal string
        '[plugins]\nenabled = ["a" "b"]\n', // missing comma
        '[plugins]\nenabled = ["a"] trailing_garbage\n', // trailing garbage after ]
        '[plugins]\nenabled = ["a", 42]\n', // non-string element
        '[plugins]\nenabled = [,"a"]\n', // leading comma
      ];
      for (const bad of badCases) {
        assert.throws(
          () => installer.mergeGrokEnabledPluginsToml(bad, 'dealmaker'),
          /Malformed \[plugins\]\.enabled/i,
          `Expected throw for malformed TOML: ${JSON.stringify(bad)}`
        );
      }

      // End-to-end: syncAllHarnesses records Grok error and preserves original config.toml byte-for-byte
      const sb = makeSandbox('harden-toml-fail-');
      try {
        const grokDir = path.join(sb.homeDir, '.grok');
        fs.mkdirSync(grokDir, { recursive: true });
        const brokenToml = '[plugins]\nenabled = [\n  "keepme"\n';
        fs.writeFileSync(path.join(grokDir, 'config.toml'), brokenToml, 'utf8');

        const report = installer.syncAllHarnesses({
          homeDir: sb.homeDir,
          env: sb.env,
          harnesses: ['grok'],
          dryRun: false,
        });
        const grok = report.harnesses.find((h) => h.id === 'grok');
        assert.equal(grok.status, 'error');
        assert.match(grok.error, /Malformed \[plugins\]\.enabled/i);
        assert.equal(fs.readFileSync(path.join(grokDir, 'config.toml'), 'utf8'), brokenToml);
      } finally {
        sb.cleanup();
      }
    });

    it('keeps merged enabled array inside first [plugins] section when a duplicate [plugins] appears after another section', () => {
      const toml = '[plugins]\ntrust = true\n\n[other]\nx = 1\n\n[plugins]\nenabled = ["foo"]\n';
      const merged = installer.mergeGrokEnabledPluginsToml(toml, 'dealmaker');

      const pluginsMatches = merged.match(/^\[plugins\]$/gm) || [];
      assert.equal(pluginsMatches.length, 1, 'duplicate [plugins] header must be collapsed');

      const pluginsIdx = merged.indexOf('[plugins]');
      const otherIdx = merged.indexOf('[other]');
      assert.ok(pluginsIdx >= 0 && otherIdx > pluginsIdx);

      const pluginsBody = merged.slice(pluginsIdx, otherIdx);
      const otherBody = merged.slice(otherIdx);

      assert.match(pluginsBody, /enabled = \["foo", "dealmaker"\]/);
      assert.match(pluginsBody, /trust = true/);
      assert.equal(otherBody.trim(), '[other]\nx = 1');
    });
  });

  describe('Class 4: Cursor command quoting, Windows shim validation & script extension blocking', () => {
    it('rejects shell-injection characters in Cursor adapterPath and invalid pluginId, and sets _crewPersona', () => {
      const validMerged = cursorSync.mergeCursorHooksJson({}, 'dealmaker', '/opt/cursor/plugins/dealmaker');
      for (const spec of cursorSync.CURSOR_EVENTS) {
        assert.equal(validMerged.hooks[spec.event][0]._crewPersona, 'dealmaker');
      }

      assert.throws(() => cursorSync.mergeCursorHooksJson({}, '../evil', '/opt/p'), /Invalid Cursor pluginId/);
      assert.throws(() => cursorSync.mergeCursorHooksJson({}, 'Bad_ID', '/opt/p'), /Invalid Cursor pluginId/);

      const hostileDirs = [
        '/tmp/foo"bar',
        '/tmp/foo%PATH%',
        '/tmp/foo$(id)',
        '/tmp/foo`id`',
        '/tmp/foo!bang',
        '/tmp/foo;rm',
        '/tmp/foo|cat',
        '/tmp/foo&calc',
        '/tmp/foo<in',
        '/tmp/foo>out',
        '/tmp/foo\nbar',
        '/tmp/foo\0bar',
      ];
      for (const dir of hostileDirs) {
        assert.throws(
          () => cursorSync.mergeCursorHooksJson({}, 'dealmaker', dir),
          /Unsafe Cursor adapter path/i,
          `Expected rejection for hostile dir: ${JSON.stringify(dir)}`
        );
      }
      assert.throws(() => cursorSync.validateAdapterPath('C:\\tools\\adapter\\'), /Unsafe Cursor adapter path/i);
    });

    it('rejects .ps1/.vbs/.js script extensions in buildSafeSpawnSpec, validates Windows shim paths, and allows (x86) paths in resolveCmdShim', () => {
      for (const ext of ['.ps1', '.vbs', '.vbe', '.jse', '.wsf', '.wsh', '.msc']) {
        assert.throws(
          () => installer.buildSafeSpawnSpec(`C:\\tools\\run${ext}`, [], { platform: 'win32' }),
          /Safe spawn blocked/i
        );
        assert.throws(
          () => installer.buildSafeSpawnSpec(`/tmp/run${ext}`, []),
          /Safe spawn blocked/i
        );
      }
      assert.throws(
        () => installer.buildSafeSpawnSpec('C:\\tools\\run.js', [], { platform: 'win32' }),
        /Safe spawn blocked/i
      );
      assert.throws(
        () => installer.buildSafeSpawnSpec('/tmp/run.js', [], { platform: 'linux' }),
        /Safe spawn blocked/i
      );
      assert.throws(
        () => installer.buildSafeSpawnSpec('/tmp/run.js', []),
        /Safe spawn blocked/i
      );
      for (const badTrailing of [
        'C:\\tools\\git.exe ',
        'C:\\tools\\git.exe.',
        '/usr/bin/git ',
        '/usr/bin/git.',
      ]) {
        assert.throws(
          () => installer.buildSafeSpawnSpec(badTrailing, []),
          /trailing space or dot/i,
          `Expected trailing space/dot rejection for ${JSON.stringify(badTrailing)}`
        );
        assert.throws(
          () => installer.buildSafeSpawnSpec(badTrailing, [], { platform: 'win32' }),
          /trailing space or dot/i,
          `Expected win32 trailing space/dot rejection for ${JSON.stringify(badTrailing)}`
        );
      }

      // validateWindowsShimPath checks
      assert.equal(
        installer.validateWindowsShimPath('C:\\Program Files (x86)\\nodejs\\tool.cmd'),
        'C:\\Program Files (x86)\\nodejs\\tool.cmd'
      );
      for (const bad of ['C:\\a"b\\x.cmd', 'C:\\%TEMP%\\x.cmd', 'C:\\a\nb\\x.cmd', 'C:\\a\\b\\']) {
        assert.throws(() => installer.validateWindowsShimPath(bad), /Unsafe Windows shim path/i);
      }

      // resolveCmdShim accepts legitimate "(x86)" directory names and blocks symlinked .cmd shims
      const sb = makeSandbox('harden-shim-x86-');
      try {
        const x86Dir = path.join(sb.base, 'Program Files (x86)', 'nodejs');
        const binDir = path.join(x86Dir, 'node_modules', 'demo', 'bin');
        fs.mkdirSync(binDir, { recursive: true });
        const script = path.join(binDir, 'demo.js');
        fs.writeFileSync(script, 'console.log("ok");\n', 'utf8');
        const shim = path.join(x86Dir, 'demo.cmd');
        fs.writeFileSync(shim, '@ECHO off\r\nnode "%~dp0\\node_modules\\demo\\bin\\demo.js" %*\r\n', 'utf8');

        const resolved = installer.resolveCmdShim(shim);
        assert.ok(resolved, 'Expected legitimate (x86) shim path to resolve');
        assert.equal(resolved.scriptPath, fs.realpathSync(script));

        const symShim = path.join(x86Dir, 'symlink.cmd');
        fs.symlinkSync(shim, symShim);
        assert.equal(installer.resolveCmdShim(symShim), null, 'Symlinked .cmd shim must be refused');
      } finally {
        sb.cleanup();
      }

      // codex-config validateCodexBinary & scrubChildEnv
      assert.throws(() => codexConfig.validateCodexBinary('C:\\bin\\codex.ps1'), /disallowed script extension/i);
      assert.throws(() => codexConfig.validateCodexBinary('/usr/bin/codex '), /trailing spaces or dots/i);
      assert.throws(() => codexConfig.validateCodexBinary('/usr/bin/codex\n'), /control characters/i);
      const scrubbed = codexConfig.scrubChildEnv({
        PATH: '/usr/bin',
        NODE_OPTIONS: '--require /tmp/x.js',
        LD_PRELOAD: '/tmp/x.so',
        DYLD_INSERT_LIBRARIES: '/tmp/x.dylib',
      });
      assert.equal(scrubbed.NODE_OPTIONS, undefined);
      assert.equal(scrubbed.LD_PRELOAD, undefined);
      assert.equal(scrubbed.DYLD_INSERT_LIBRARIES, undefined);
    });
  });

  describe('Class 5: Fresh Claude install activation, fail-closed JSON & per-harness error isolation', () => {
    it('creates settings.json, installed_plugins.json, and known_marketplaces.json on fresh Claude install while preserving sibling marketplaces', () => {
      const sb = makeSandbox('harden-claude-fresh-');
      try {
        const claudeDir = path.join(sb.homeDir, '.claude');
        const pluginsDir = path.join(claudeDir, 'plugins');
        fs.mkdirSync(pluginsDir, { recursive: true });
        fs.writeFileSync(
          path.join(pluginsDir, 'known_marketplaces.json'),
          JSON.stringify({
            neckbeard: {
              source: { source: 'directory', path: '/opt/neckbeard' },
              installLocation: '/opt/neckbeard',
              lastUpdated: '2026-01-01T00:00:00.000Z',
            },
          }),
          'utf8'
        );

        const report = installer.syncAllHarnesses({
          homeDir: sb.homeDir,
          env: sb.env,
          harnesses: ['claude'],
          dryRun: false,
        });
        assert.equal(report.summary.failedCount, 0);
        const claude = report.harnesses.find((h) => h.id === 'claude');
        assert.equal(claude.status, 'synced');

        const settings = JSON.parse(fs.readFileSync(path.join(claudeDir, 'settings.json'), 'utf8'));
        assert.equal(settings.enabledPlugins['dealmaker@dealmaker'], true);

        const installed = JSON.parse(fs.readFileSync(path.join(pluginsDir, 'installed_plugins.json'), 'utf8'));
        assert.equal(installed.version, 2);
        assert.ok(Array.isArray(installed.plugins['dealmaker@dealmaker']));
        assert.equal(installed.plugins['dealmaker@dealmaker'][0].version, report.version);
        assert.equal(installed.plugins['dealmaker@dealmaker'][0].scope, 'user');

        const known = JSON.parse(fs.readFileSync(path.join(pluginsDir, 'known_marketplaces.json'), 'utf8'));
        assert.ok(known.neckbeard, 'sibling marketplace must be preserved');
        assert.equal(known.dealmaker.source.source, 'directory');
        assert.equal(known.dealmaker.installLocation, path.join(pluginsDir, 'marketplaces', 'dealmaker'));
      } finally {
        sb.cleanup();
      }
    });

    it('fails closed on corrupt or non-object JSON without wiping user config and isolates per-harness errors', () => {
      const sb = makeSandbox('harden-isolation-');
      try {
        // Corrupt Claude settings.json (array instead of object)
        const claudeDir = path.join(sb.homeDir, '.claude');
        fs.mkdirSync(claudeDir, { recursive: true });
        fs.writeFileSync(path.join(claudeDir, 'settings.json'), '["not-an-object"]\n', 'utf8');

        // Corrupt Cursor hooks.json (syntax error)
        const cursorDir = path.join(sb.homeDir, '.cursor');
        fs.mkdirSync(cursorDir, { recursive: true });
        fs.writeFileSync(path.join(cursorDir, 'hooks.json'), '{corrupt json\n', 'utf8');

        // Corrupt Grok registry.json (string literal)
        const grokInstalled = path.join(sb.homeDir, '.grok', 'installed-plugins');
        fs.mkdirSync(grokInstalled, { recursive: true });
        fs.writeFileSync(path.join(grokInstalled, 'registry.json'), '"oops"\n', 'utf8');

        // Healthy Gemini harness
        fs.mkdirSync(path.join(sb.homeDir, '.gemini', 'extensions'), { recursive: true });

        const report = installer.syncAllHarnesses({
          homeDir: sb.homeDir,
          env: sb.env,
          dryRun: false,
        });

        assert.equal(report.summary.failedCount, 3);
        assert.equal(report.harnesses.find((h) => h.id === 'claude').status, 'error');
        assert.equal(report.harnesses.find((h) => h.id === 'cursor').status, 'error');
        assert.equal(report.harnesses.find((h) => h.id === 'grok').status, 'error');
        assert.equal(report.harnesses.find((h) => h.id === 'gemini').status, 'synced');

        // Corrupt user configs were NOT wiped
        assert.equal(fs.readFileSync(path.join(claudeDir, 'settings.json'), 'utf8'), '["not-an-object"]\n');
        assert.equal(fs.readFileSync(path.join(cursorDir, 'hooks.json'), 'utf8'), '{corrupt json\n');
        assert.equal(fs.readFileSync(path.join(grokInstalled, 'registry.json'), 'utf8'), '"oops"\n');

        // Healthy harness + Crew Presence Registry + Tooling Policy still succeeded
        assert.ok(fs.existsSync(path.join(sb.homeDir, '.gemini', 'extensions', 'dealmaker', 'AGENTS.md')));
        assert.equal(report.registry.status, 'registered');
        assert.equal(report.tooling.status, 'persisted');

        // formatSyncReport renders [ERR] and failedCount
        const text = installer.formatSyncReport(report);
        assert.match(text, /\[ERR\] Claude Code \(claude\): error/);
        assert.match(text, /3 failed/);
        assert.match(text, /9-Harness Installer/);
      } finally {
        sb.cleanup();
      }
    });

    it('syncCursorHarness pre-validates corrupt hooks.json and fails closed without writing ~/.cursor/plugins/dealmaker', () => {
      const sb = makeSandbox('harden-cursor-precheck-');
      try {
        const cursorDir = path.join(sb.homeDir, '.cursor');
        fs.mkdirSync(cursorDir, { recursive: true });
        const corruptContent = '{corrupt hooks json\n';
        fs.writeFileSync(path.join(cursorDir, 'hooks.json'), corruptContent, 'utf8');

        assert.throws(
          () =>
            cursorSync.syncCursorHarness({
              rootDir: REPO_ROOT,
              pluginId: 'dealmaker',
              version: '0.1.2',
              env: sb.env,
              home: sb.homeDir,
              dryRun: false,
            }),
          /Invalid JSON in cursor hooks\.json/i
        );

        assert.equal(fs.existsSync(path.join(cursorDir, 'plugins', 'dealmaker')), false);
        assert.equal(fs.existsSync(path.join(cursorDir, 'skills')), false);
        assert.equal(fs.existsSync(path.join(cursorDir, 'agents')), false);
        assert.equal(fs.existsSync(path.join(cursorDir, 'rules')), false);
        assert.equal(fs.readFileSync(path.join(cursorDir, 'hooks.json'), 'utf8'), corruptContent);
      } finally {
        sb.cleanup();
      }
    });

    it('handles non-object configs safely in codex-config migrationEdits', () => {
      assert.deepEqual(codexConfig.migrationEdits(null), []);
      assert.deepEqual(codexConfig.migrationEdits([]), []);
      assert.deepEqual(codexConfig.migrationEdits({ features: 'bad' }), []);
    });
  });

  describe('Class 6: Zero .tmp leftovers and O_NOFOLLOW atomic writes', () => {
    it('leaves zero .tmp files after sync and refuses symlink target files on write', () => {
      const sb = makeSandbox('harden-atomic-');
      try {
        const claudeDir = path.join(sb.homeDir, '.claude');
        const cursorDir = path.join(sb.homeDir, '.cursor');
        fs.mkdirSync(claudeDir, { recursive: true });
        fs.mkdirSync(cursorDir, { recursive: true });

        const report = installer.syncAllHarnesses({
          homeDir: sb.homeDir,
          env: sb.env,
          harnesses: ['claude', 'cursor'],
          dryRun: false,
        });
        assert.equal(report.summary.failedCount, 0);

        const hasTmp = (dir) =>
          fs.readdirSync(dir, { withFileTypes: true }).some((ent) => ent.name.endsWith('.tmp'));
        assert.equal(hasTmp(claudeDir), false);
        assert.equal(hasTmp(path.join(claudeDir, 'plugins')), false);
        assert.equal(hasTmp(cursorDir), false);

        // Symlink hooks.json is refused and leaves zero .tmp files
        const outside = path.join(sb.base, 'outside-hooks.json');
        fs.writeFileSync(outside, '{"version":1,"hooks":{}}\n', 'utf8');
        fs.unlinkSync(path.join(cursorDir, 'hooks.json'));
        fs.symlinkSync(outside, path.join(cursorDir, 'hooks.json'));
        assert.throws(
          () =>
            cursorSync.syncCursorHarness({
              rootDir: REPO_ROOT,
              pluginId: 'dealmaker',
              version: '0.1.2',
              env: sb.env,
              home: sb.homeDir,
              dryRun: false,
            }),
          /symlink/i
        );
        assert.equal(hasTmp(cursorDir), false);
      } finally {
        sb.cleanup();
      }
    });
  });

  describe('Class 7: autoPull default OFF, branch/remote safety, git env scrubbing, POSIX X_OK & --mirror-skills', () => {
    it('defaults autoPull to OFF, supports --pull / --no-pull / --mirror-skills, and rejects unknown CLI flags', () => {
      assert.equal(installer.parseCliArgs([]).noPull, true);
      assert.equal(installer.parseCliArgs(['--pull']).noPull, false);
      assert.equal(installer.parseCliArgs(['--no-pull']).noPull, true);
      assert.equal(installer.parseCliArgs([]).mirrorSkills, false);
      assert.equal(installer.parseCliArgs(['--mirror-skills']).mirrorSkills, true);
      assert.throws(() => installer.parseCliArgs(['--unknown-flag']), /Unknown option/);

      const scrubbed = installer.scrubChildEnv({
        PATH: '/usr/bin',
        GIT_DIR: '/tmp/evil.git',
        GIT_WORK_TREE: '/tmp/evil',
        GIT_INDEX_FILE: '/tmp/index',
        GIT_COMMON_DIR: '/tmp/common',
        GIT_CONFIG: '/tmp/gitconfig',
        GIT_CONFIG_PARAMETERS: 'core.sshCommand=evil',
        GIT_CONFIG_COUNT: '1',
      });
      for (const k of [
        'GIT_DIR',
        'GIT_WORK_TREE',
        'GIT_INDEX_FILE',
        'GIT_COMMON_DIR',
        'GIT_CONFIG',
        'GIT_CONFIG_PARAMETERS',
        'GIT_CONFIG_COUNT',
      ]) {
        assert.equal(scrubbed[k], undefined, `Expected ${k} to be scrubbed`);
      }

      const helpRes = spawnSync(process.execPath, [INSTALL_SCRIPT, '--help'], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        shell: false,
      });
      assert.equal(helpRes.status, 0);
      assert.match(helpRes.stdout, /9-Harness Installer/);
      assert.match(helpRes.stdout, /--pull/);
      assert.match(helpRes.stdout, /--mirror-skills/);
    });

    it('maybePullRepo skips clean non-main branches and missing origin remote without mutating repo', () => {
      const sb = makeSandbox('harden-git-pull-');
      try {
        const repoDir = path.join(sb.base, 'demo-repo');
        fs.mkdirSync(repoDir, { recursive: true });
        const gitEnv = {
          ...process.env,
          GIT_CONFIG_GLOBAL: os.devNull,
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_AUTHOR_NAME: 'Test',
          GIT_AUTHOR_EMAIL: 'test@example.com',
          GIT_COMMITTER_NAME: 'Test',
          GIT_COMMITTER_EMAIL: 'test@example.com',
        };
        const runGit = (args) => {
          const r = spawnSync(
            'git',
            ['-C', repoDir, '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args],
            { env: gitEnv, encoding: 'utf8', shell: false }
          );
          assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
          return r;
        };

        runGit(['init', '-b', 'feature/test']);
        fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello\n', 'utf8');
        runGit(['add', 'README.md']);
        runGit(['commit', '--no-gpg-sign', '-m', 'init']);

        // 1. Clean non-main branch -> skipped with not-on-main-branch
        const nonMainRes = installer.maybePullRepo({
          repoRoot: repoDir,
          env: process.env,
          dryRun: false,
          noPull: false,
        });
        assert.equal(nonMainRes.attempted, false);
        assert.equal(nonMainRes.status, 'skipped');
        assert.equal(nonMainRes.reason, 'not-on-main-branch');

        // 2. Clean main branch with no origin remote -> skipped with no-origin-remote
        runGit(['checkout', '-b', 'main']);
        const noOriginRes = installer.maybePullRepo({
          repoRoot: repoDir,
          env: process.env,
          dryRun: false,
          noPull: false,
        });
        assert.equal(noOriginRes.attempted, false);
        assert.equal(noOriginRes.status, 'skipped');
        assert.equal(noOriginRes.reason, 'no-origin-remote');
      } finally {
        sb.cleanup();
      }
    });

    it('findCursorBinary enforces POSIX X_OK and orders win32 .exe before .cmd/.bat without .ps1', () => {
      const sb = makeSandbox('harden-cursor-bin-');
      try {
        if (process.platform !== 'win32') {
          const binDir = path.join(sb.base, 'posix-bin');
          fs.mkdirSync(binDir, { recursive: true });
          const nonExec = path.join(binDir, 'cursor');
          fs.writeFileSync(nonExec, '#!/bin/sh\necho hi\n', { mode: 0o644 });
          fs.chmodSync(nonExec, 0o644);
          assert.equal(
            cursorSync.findCursorBinary({ PATH: binDir, HOME: sb.homeDir }, 'linux'),
            null,
            'Non-executable regular file must be rejected on POSIX'
          );

          fs.chmodSync(nonExec, 0o755);
          assert.equal(
            cursorSync.findCursorBinary({ PATH: binDir, HOME: sb.homeDir }, 'linux'),
            nonExec
          );
        }

        // Windows PATH case-insensitive lookup, quote stripping, .exe precedence over .cmd, never .ps1
        const winDir = path.join(sb.base, 'win-bin');
        fs.mkdirSync(winDir, { recursive: true });
        fs.writeFileSync(path.join(winDir, 'cursor.ps1'), 'Write-Host hi\n', 'utf8');
        assert.equal(
          cursorSync.findCursorBinary({ Path: `"${winDir}"`, USERPROFILE: sb.homeDir }, 'win32'),
          null,
          '.ps1 must never be resolved'
        );

        const cmdPath = path.join(winDir, 'cursor.cmd');
        fs.writeFileSync(cmdPath, '@echo hi\r\n', 'utf8');
        assert.equal(
          cursorSync.findCursorBinary({ Path: `"${winDir}"`, USERPROFILE: sb.homeDir }, 'win32'),
          cmdPath
        );

        const exePath = path.join(winDir, 'cursor.exe');
        fs.writeFileSync(exePath, 'MZ', 'utf8');
        assert.equal(
          cursorSync.findCursorBinary({ Path: `"${winDir}"`, USERPROFILE: sb.homeDir }, 'win32'),
          exePath,
          '.exe must take precedence over .cmd'
        );
      } finally {
        sb.cleanup();
      }
    });

    it('prunes stale standalone dealmaker skills by default while preserving siblings, and mirrors with --mirror-skills', () => {
      const sb = makeSandbox('harden-mirror-skills-');
      try {
        const claudeSkills = path.join(sb.homeDir, '.claude', 'skills');
        const codexSkills = path.join(sb.homeDir, '.codex', 'skills');
        const sharedSkills = path.join(sb.homeDir, '.agents', 'skills');

        for (const dir of [claudeSkills, codexSkills, sharedSkills]) {
          fs.mkdirSync(path.join(dir, 'dealmaker'), { recursive: true });
          fs.writeFileSync(path.join(dir, 'dealmaker', 'SKILL.md'), 'stale\n', 'utf8');
          fs.mkdirSync(path.join(dir, 'dealmaker-icp'), { recursive: true });
          fs.writeFileSync(path.join(dir, 'dealmaker-icp', 'SKILL.md'), 'stale\n', 'utf8');
          fs.mkdirSync(path.join(dir, 'neckbeard'), { recursive: true });
          fs.writeFileSync(path.join(dir, 'neckbeard', 'SKILL.md'), 'sibling-keep\n', 'utf8');
        }

        // 1. Default run (mirrorSkills: false) prunes dealmaker & dealmaker-icp, keeps neckbeard
        const pruneReport = installer.syncAllHarnesses({
          homeDir: sb.homeDir,
          env: sb.env,
          harnesses: ['claude', 'codex'],
          dryRun: false,
        });
        assert.equal(pruneReport.mirrorSkills, false);
        assert.equal(pruneReport.summary.failedCount, 0);
        for (const dir of [claudeSkills, codexSkills, sharedSkills]) {
          assert.equal(fs.existsSync(path.join(dir, 'dealmaker')), false);
          assert.equal(fs.existsSync(path.join(dir, 'dealmaker-icp')), false);
          assert.equal(fs.readFileSync(path.join(dir, 'neckbeard', 'SKILL.md'), 'utf8'), 'sibling-keep\n');
        }

        // 2. Opt-in mirrorSkills: true mirrors all dealmaker* skills while keeping sibling neckbeard
        const mirrorReport = installer.syncAllHarnesses({
          homeDir: sb.homeDir,
          env: sb.env,
          harnesses: ['claude', 'codex'],
          mirrorSkills: true,
          dryRun: false,
        });
        assert.equal(mirrorReport.mirrorSkills, true);
        assert.equal(mirrorReport.summary.failedCount, 0);
        for (const dir of [claudeSkills, codexSkills, sharedSkills]) {
          assert.ok(fs.existsSync(path.join(dir, 'dealmaker', 'SKILL.md')));
          assert.ok(fs.existsSync(path.join(dir, 'dealmaker-icp', 'SKILL.md')));
          assert.equal(fs.readFileSync(path.join(dir, 'neckbeard', 'SKILL.md'), 'utf8'), 'sibling-keep\n');
        }
      } finally {
        sb.cleanup();
      }
    });
  });
});
