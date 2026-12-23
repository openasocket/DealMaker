'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const installer = require('../scripts/install-all');
const hookLib = require('../hooks/lib');
const ensemble = require('../hooks/ensemble');

function makeSandbox(prefix = 'dealmaker-claude-compat-') {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  const homeDir = path.join(base, 'home');
  const crewDir = path.join(base, 'crew-config');
  const emptyBin = path.join(base, 'empty-bin');
  const cwd = path.join(base, 'project');
  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(crewDir, { recursive: true });
  fs.mkdirSync(emptyBin, { recursive: true });
  fs.mkdirSync(cwd, { recursive: true });
  return {
    base,
    homeDir,
    crewDir,
    emptyBin,
    cwd,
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

describe('Claude Code 2.1.356+ CLAUDE_CONFIG_DIR & Multi-Profile Compatibility', () => {
  it('1. discovers and syncs ~/.claude plus all valid non-symlink ~/.claude-* sibling profiles when CLAUDE_CONFIG_DIR is unset', () => {
    const sb = makeSandbox('dm-multi-profile-');
    try {
      const defaultRoot = path.join(sb.homeDir, '.claude');
      const fycRoot = path.join(sb.homeDir, '.claude-fyc');
      const iquintRoot = path.join(sb.homeDir, '.claude-iquint');
      const projectsOnlyRoot = path.join(sb.homeDir, '.claude-work');
      const unrelatedDir = path.join(sb.homeDir, '.claude-empty');
      const plainFile = path.join(sb.homeDir, '.claude-note');
      const outsideTarget = path.join(sb.base, 'outside-profile');

      fs.mkdirSync(defaultRoot, { recursive: true });
      fs.writeFileSync(path.join(defaultRoot, 'settings.json'), '{}\n', 'utf8');

      fs.mkdirSync(fycRoot, { recursive: true });
      fs.writeFileSync(path.join(fycRoot, 'settings.json'), '{"theme":"dark"}\n', 'utf8');

      fs.mkdirSync(path.join(iquintRoot, 'plugins'), { recursive: true });
      fs.mkdirSync(path.join(projectsOnlyRoot, 'projects'), { recursive: true });
      fs.mkdirSync(unrelatedDir, { recursive: true });
      fs.writeFileSync(plainFile, 'not a dir\n', 'utf8');

      // Symlink sibling profile must be ignored during discovery and never touched
      fs.mkdirSync(outsideTarget, { recursive: true });
      fs.writeFileSync(path.join(outsideTarget, 'settings.json'), '{"sentinel":true}\n', 'utf8');
      fs.symlinkSync(outsideTarget, path.join(sb.homeDir, '.claude-symlinked'));

      const roots = installer.discoverClaudeConfigRoots(sb.homeDir, sb.env, null);
      assert.deepEqual(roots, [defaultRoot, fycRoot, iquintRoot, projectsOnlyRoot]);

      // Dry-run does not mutate disk
      const dryReport = installer.syncAllHarnesses({
        homeDir: sb.homeDir,
        env: sb.env,
        harnesses: ['claude'],
        dryRun: true,
      });
      const dryClaude = dryReport.harnesses.find((h) => h.id === 'claude');
      assert.equal(dryClaude.status, 'would-sync');
      assert.deepEqual(dryClaude.profiles, ['.claude', '.claude-fyc', '.claude-iquint', '.claude-work']);
      assert.equal(fs.existsSync(path.join(fycRoot, 'plugins', 'installed_plugins.json')), false);

      // Live sync updates all 4 valid profiles and preserves unrelated/outside dirs
      const report = installer.syncAllHarnesses({
        homeDir: sb.homeDir,
        env: sb.env,
        harnesses: ['claude'],
        dryRun: false,
      });
      assert.equal(report.summary.failedCount, 0);
      const claude = report.harnesses.find((h) => h.id === 'claude');
      assert.equal(claude.status, 'synced');
      assert.deepEqual(claude.profiles, ['.claude', '.claude-fyc', '.claude-iquint', '.claude-work']);

      for (const root of [defaultRoot, fycRoot, iquintRoot, projectsOnlyRoot]) {
        const settings = JSON.parse(fs.readFileSync(path.join(root, 'settings.json'), 'utf8'));
        assert.equal(settings.enabledPlugins['dealmaker@dealmaker'], true);
        const installed = JSON.parse(
          fs.readFileSync(path.join(root, 'plugins', 'installed_plugins.json'), 'utf8')
        );
        const entry = installed.plugins['dealmaker@dealmaker'][0];
        assert.equal(entry.version, report.version);
        assert.equal(
          entry.installPath,
          path.join(root, 'plugins', 'cache', 'dealmaker', 'dealmaker', report.version)
        );
        assert.ok(fs.existsSync(path.join(entry.installPath, 'skills', 'dealmaker', 'SKILL.md')));
        assert.ok(fs.existsSync(path.join(root, 'plugins', 'marketplaces', 'dealmaker', 'AGENTS.md')));
      }

      // Existing settings in .claude-fyc preserved
      const fycSettings = JSON.parse(fs.readFileSync(path.join(fycRoot, 'settings.json'), 'utf8'));
      assert.equal(fycSettings.theme, 'dark');

      // Empty non-profile dir and symlinked sibling target remained completely untouched
      assert.deepEqual(fs.readdirSync(unrelatedDir), []);
      assert.equal(
        fs.readFileSync(path.join(outsideTarget, 'settings.json'), 'utf8'),
        '{"sentinel":true}\n'
      );
      assert.equal(fs.existsSync(path.join(outsideTarget, 'plugins')), false);
    } finally {
      sb.cleanup();
    }
  });

  it('2. targets ONLY CLAUDE_CONFIG_DIR when explicitly set without touching ~/.claude or sibling profiles', () => {
    const sb = makeSandbox('dm-explicit-claude-dir-');
    try {
      const defaultRoot = path.join(sb.homeDir, '.claude');
      const fycRoot = path.join(sb.homeDir, '.claude-fyc');
      const iquintRoot = path.join(sb.homeDir, '.claude-iquint');

      for (const root of [defaultRoot, fycRoot, iquintRoot]) {
        fs.mkdirSync(root, { recursive: true });
        fs.writeFileSync(path.join(root, 'settings.json'), '{"untouched":true}\n', 'utf8');
      }

      const env = { ...sb.env, CLAUDE_CONFIG_DIR: fycRoot };
      assert.deepEqual(installer.discoverClaudeConfigRoots(sb.homeDir, env, null), [fycRoot]);

      const report = installer.syncAllHarnesses({
        homeDir: sb.homeDir,
        env,
        harnesses: ['claude'],
        dryRun: false,
      });
      assert.equal(report.summary.failedCount, 0);
      const claude = report.harnesses.find((h) => h.id === 'claude');
      assert.equal(claude.status, 'synced');
      assert.deepEqual(claude.profiles, ['.claude-fyc']);

      // Only .claude-fyc was synced
      const fycSettings = JSON.parse(fs.readFileSync(path.join(fycRoot, 'settings.json'), 'utf8'));
      assert.equal(fycSettings.enabledPlugins['dealmaker@dealmaker'], true);
      assert.ok(fs.existsSync(path.join(fycRoot, 'plugins', 'installed_plugins.json')));

      // ~/.claude and ~/.claude-iquint were NOT touched
      assert.equal(fs.readFileSync(path.join(defaultRoot, 'settings.json'), 'utf8'), '{"untouched":true}\n');
      assert.equal(fs.existsSync(path.join(defaultRoot, 'plugins')), false);
      assert.equal(fs.readFileSync(path.join(iquintRoot, 'settings.json'), 'utf8'), '{"untouched":true}\n');
      assert.equal(fs.existsSync(path.join(iquintRoot, 'plugins')), false);
    } finally {
      sb.cleanup();
    }
  });

  it('3. fails closed on symlinked CLAUDE_CONFIG_DIR and secondary-profile intermediate symlinks', () => {
    const sb = makeSandbox('dm-claude-symlink-');
    try {
      const outside = path.join(sb.base, 'outside-secret');
      fs.mkdirSync(outside, { recursive: true });
      fs.writeFileSync(path.join(outside, 'sentinel.txt'), 'safe\n', 'utf8');

      // Case A: explicit CLAUDE_CONFIG_DIR is itself a symlink
      const symConfigDir = path.join(sb.homeDir, '.claude-sym-explicit');
      fs.symlinkSync(outside, symConfigDir);
      const reportA = installer.syncAllHarnesses({
        homeDir: sb.homeDir,
        env: { ...sb.env, CLAUDE_CONFIG_DIR: symConfigDir },
        harnesses: ['claude'],
        dryRun: false,
      });
      const claudeA = reportA.harnesses.find((h) => h.id === 'claude');
      assert.equal(claudeA.status, 'error');
      assert.match(claudeA.error, /symlink/i);
      assert.equal(fs.existsSync(path.join(outside, 'plugins')), false);
      assert.equal(fs.readFileSync(path.join(outside, 'sentinel.txt'), 'utf8'), 'safe\n');

      // Case B: secondary profile has a symlinked plugins/ directory
      const secRoot = path.join(sb.homeDir, '.claude-fyc');
      fs.mkdirSync(secRoot, { recursive: true });
      fs.writeFileSync(path.join(secRoot, 'settings.json'), '{}\n', 'utf8');
      fs.symlinkSync(outside, path.join(secRoot, 'plugins'));

      const reportB = installer.syncAllHarnesses({
        homeDir: sb.homeDir,
        env: { ...sb.env, CLAUDE_CONFIG_DIR: secRoot },
        harnesses: ['claude'],
        dryRun: false,
      });
      const claudeB = reportB.harnesses.find((h) => h.id === 'claude');
      assert.equal(claudeB.status, 'error');
      assert.match(claudeB.error, /symlink/i);
      assert.equal(fs.existsSync(path.join(outside, 'marketplaces')), false);
      assert.equal(fs.readFileSync(path.join(outside, 'sentinel.txt'), 'utf8'), 'safe\n');
    } finally {
      sb.cleanup();
    }
  });

  it('4. guarantees zero duplicate token bloat across profiles, preserves CLAUDE.md, and honors --no-hooks / CREW_MANAGED_INSTALL=1', () => {
    const sb = makeSandbox('dm-zero-bloat-');
    try {
      const defaultRoot = path.join(sb.homeDir, '.claude');
      const fycRoot = path.join(sb.homeDir, '.claude-fyc');
      const cursorRoot = path.join(sb.homeDir, '.cursor');
      fs.mkdirSync(defaultRoot, { recursive: true });
      fs.mkdirSync(fycRoot, { recursive: true });
      fs.mkdirSync(cursorRoot, { recursive: true });

      const defaultClaudeMd = '## Global Rules\nKeep output concise.\n';
      const secondaryClaudeMd = '@~/.claude/CLAUDE.md\n\nProfile-specific note.\n';
      fs.writeFileSync(path.join(defaultRoot, 'CLAUDE.md'), defaultClaudeMd, 'utf8');
      fs.writeFileSync(path.join(fycRoot, 'CLAUDE.md'), secondaryClaudeMd, 'utf8');
      fs.writeFileSync(path.join(defaultRoot, 'settings.json'), '{}\n', 'utf8');
      fs.writeFileSync(path.join(fycRoot, 'settings.json'), '{}\n', 'utf8');

      // Seed stale standalone skills in both profiles + sibling skill to verify pruning without clobbering siblings
      for (const root of [defaultRoot, fycRoot]) {
        fs.mkdirSync(path.join(root, 'skills', 'dealmaker'), { recursive: true });
        fs.writeFileSync(path.join(root, 'skills', 'dealmaker', 'SKILL.md'), 'stale\n', 'utf8');
        fs.mkdirSync(path.join(root, 'skills', 'neckbeard'), { recursive: true });
        fs.writeFileSync(path.join(root, 'skills', 'neckbeard', 'SKILL.md'), 'keep\n', 'utf8');
      }

      // Managed install via CREW_MANAGED_INSTALL=1 (also verify --no-hooks CLI flag parsing)
      assert.equal(installer.parseCliArgs(['--no-hooks']).noHooks, true);
      assert.equal(installer.parseCliArgs([]).noHooks, false);

      const report = installer.syncAllHarnesses({
        homeDir: sb.homeDir,
        env: { ...sb.env, CREW_MANAGED_INSTALL: '1' },
        harnesses: ['claude', 'cursor'],
        dryRun: false,
      });
      assert.equal(report.noHooks, true);
      assert.equal(report.summary.failedCount, 0);

      // CLAUDE.md files are completely untouched (zero duplicate bytes injected)
      assert.equal(fs.readFileSync(path.join(defaultRoot, 'CLAUDE.md'), 'utf8'), defaultClaudeMd);
      assert.equal(fs.readFileSync(path.join(fycRoot, 'CLAUDE.md'), 'utf8'), secondaryClaudeMd);

      for (const root of [defaultRoot, fycRoot]) {
        // Standalone dealmaker skill pruned, sibling preserved
        assert.equal(fs.existsSync(path.join(root, 'skills', 'dealmaker')), false);
        assert.equal(fs.readFileSync(path.join(root, 'skills', 'neckbeard', 'SKILL.md'), 'utf8'), 'keep\n');

        // Plugin cached & indexed, but enabledPlugins kept false under CREW_MANAGED_INSTALL=1 / --no-hooks
        const settings = JSON.parse(fs.readFileSync(path.join(root, 'settings.json'), 'utf8'));
        assert.equal(settings.enabledPlugins['dealmaker@dealmaker'], false);

        // Every synced skill preserves disable-model-invocation: true
        const cachedSkillsRoot = path.join(
          root,
          'plugins',
          'cache',
          'dealmaker',
          'dealmaker',
          report.version,
          'skills'
        );
        for (const ent of fs.readdirSync(cachedSkillsRoot, { withFileTypes: true })) {
          if (!ent.isDirectory()) continue;
          const skillMd = fs.readFileSync(path.join(cachedSkillsRoot, ent.name, 'SKILL.md'), 'utf8');
          assert.match(skillMd, /disable-model-invocation:\s*true/);
        }
      }

      // Cursor --no-hooks syncs plugin bundle without creating ~/.cursor/hooks.json
      assert.ok(fs.existsSync(path.join(cursorRoot, 'plugins', 'dealmaker', 'AGENTS.md')));
      assert.equal(fs.existsSync(path.join(cursorRoot, 'hooks.json')), false);
    } finally {
      sb.cleanup();
    }
  });

  it('5. resolves CLAUDE_CONFIG_DIR first with safe read-only fallback to ~/.claude in hooks/lib.js and hooks/ensemble.js', () => {
    const sb = makeSandbox('dm-hook-claude-fallback-');
    try {
      const defaultRoot = path.join(sb.homeDir, '.claude');
      const secRoot = path.join(sb.homeDir, '.claude-iquint');
      fs.mkdirSync(defaultRoot, { recursive: true });
      fs.mkdirSync(secRoot, { recursive: true });

      // hooks/lib.js claudeDir & claudeDirs ordering
      const envSec = { ...sb.env, CLAUDE_CONFIG_DIR: secRoot, CREW_HARNESS: 'claude' };
      assert.equal(hookLib.claudeDir(envSec), secRoot);
      assert.deepEqual(hookLib.claudeDirs(envSec), [secRoot, defaultRoot]);
      assert.deepEqual(hookLib.claudeDirs(sb.env), [defaultRoot]);

      // Seed default ~/.claude with rainmaker (enabled) + neckbeard (cached) + storyteller (disabled in secRoot)
      fs.writeFileSync(
        path.join(defaultRoot, 'settings.json'),
        JSON.stringify({
          enabledPlugins: {
            'rainmaker@rainmaker': true,
            'storyteller@storyteller': true,
          },
        }),
        'utf8'
      );
      fs.mkdirSync(path.join(defaultRoot, 'plugins', 'cache', 'neckbeard'), { recursive: true });

      // Seed secondary profile with edgelord enabled and storyteller explicitly disabled
      fs.writeFileSync(
        path.join(secRoot, 'settings.json'),
        JSON.stringify({
          enabledPlugins: {
            'edgelord@edgelord': true,
            'storyteller@storyteller': false,
          },
        }),
        'utf8'
      );

      // Symlinked fallback peer in ~/.claude must be ignored fail-closed
      const outside = path.join(sb.base, 'outside-peer');
      fs.mkdirSync(outside, { recursive: true });
      fs.mkdirSync(path.join(defaultRoot, 'plugins', 'marketplaces'), { recursive: true });
      fs.symlinkSync(outside, path.join(defaultRoot, 'plugins', 'marketplaces', 'hipster'));

      const ens = ensemble.detectCrewEnsemble('dealmaker', sb.cwd, envSec);
      assert.ok(ens.installedPeers.includes('edgelord'), 'active CLAUDE_CONFIG_DIR peer must be detected');
      assert.ok(ens.installedPeers.includes('rainmaker'), 'fallback ~/.claude enabled peer must be detected');
      assert.ok(ens.installedPeers.includes('neckbeard'), 'fallback ~/.claude cached peer must be detected');
      assert.equal(
        ens.installedPeers.includes('storyteller'),
        false,
        'explicit false in active CLAUDE_CONFIG_DIR must override ~/.claude fallback'
      );
      assert.equal(
        ens.installedPeers.includes('hipster'),
        false,
        'symlinked plugin dir in ~/.claude fallback must be ignored fail-closed'
      );
    } finally {
      sb.cleanup();
    }
  });
});
