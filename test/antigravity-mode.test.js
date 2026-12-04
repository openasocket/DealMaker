'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..');
const INSTALL_SCRIPT = path.join(REPO_ROOT, 'scripts', 'install-all.js');

const agyMode = require('../scripts/antigravity-mode');
const installer = require('../scripts/install-all');

function createSandbox(prefix = 'dealmaker-agy-mode-') {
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

describe('DealMaker Antigravity 1x Skills/Agents Mode (scripts/antigravity-mode.js & install-all.js)', () => {
  it('exports all 4 antigravity-mode helpers from both antigravity-mode.js and install-all.js', () => {
    for (const fnName of [
      'normalizeAntigravityMode',
      'resolveAntigravityMode',
      'applyAntigravityPluginMode',
      'syncAntigravityGlobalRule',
    ]) {
      assert.equal(typeof agyMode[fnName], 'function', `Missing ${fnName} in antigravity-mode.js`);
      assert.equal(typeof installer[fnName], 'function', `Missing ${fnName} in install-all.js`);
      assert.equal(installer[fnName], agyMode[fnName], `Expected re-export of ${fnName}`);
    }
  });

  it('normalizes aliases and parses CLI flags (--antigravity-mode, --antigravity-skills, --antigravity-agents) fail-closed', () => {
    assert.equal(agyMode.normalizeAntigravityMode(undefined), 'skills');
    assert.equal(agyMode.normalizeAntigravityMode(''), 'skills');
    for (const alias of ['skills', 'skill', '1x', 'off', 'disabled', 'false', '0', 'SKILLS', ' 1X ']) {
      assert.equal(agyMode.normalizeAntigravityMode(alias), 'skills', `Expected ${alias} -> skills`);
    }
    for (const alias of ['agents', 'agent', 'custom', '4x', 'on', 'enabled', 'true', '1', 'AGENTS', ' Custom ']) {
      assert.equal(agyMode.normalizeAntigravityMode(alias), 'agents', `Expected ${alias} -> agents`);
    }

    assert.throws(
      () => agyMode.normalizeAntigravityMode('', '--antigravity-mode', { requireValue: true }),
      /Invalid --antigravity-mode: expected skills or agents/
    );
    assert.throws(
      () => agyMode.normalizeAntigravityMode('bogus', '--antigravity-mode', { requireValue: true }),
      /Invalid --antigravity-mode: expected skills or agents/
    );

    assert.equal(installer.parseCliArgs([]).antigravityMode, undefined);
    assert.equal(installer.parseCliArgs(['--antigravity-mode=skills']).antigravityMode, 'skills');
    assert.equal(installer.parseCliArgs(['--antigravity-mode=agents']).antigravityMode, 'agents');
    assert.equal(installer.parseCliArgs(['--antigravity-mode=4x']).antigravityMode, 'agents');
    assert.equal(installer.parseCliArgs(['--antigravity-mode', '1x']).antigravityMode, 'skills');
    assert.equal(installer.parseCliArgs(['--antigravity-skills']).antigravityMode, 'skills');
    assert.equal(installer.parseCliArgs(['--antigravity-agents']).antigravityMode, 'agents');

    assert.throws(
      () => installer.parseCliArgs(['--antigravity-mode=']),
      /Invalid --antigravity-mode: expected skills or agents/
    );
    assert.throws(
      () => installer.parseCliArgs(['--antigravity-mode']),
      /Invalid --antigravity-mode: expected skills or agents/
    );
    assert.throws(
      () => installer.parseCliArgs(['--antigravity-mode=invalid']),
      /Invalid --antigravity-mode: expected skills or agents/
    );

    const helpRes = spawnSync(process.execPath, [INSTALL_SCRIPT, '--help'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      shell: false,
    });
    assert.equal(helpRes.status, 0);
    assert.match(helpRes.stdout, /--antigravity-mode=<skills\|agents>/);
    assert.match(helpRes.stdout, /--antigravity-skills/);
    assert.match(helpRes.stdout, /--antigravity-agents/);
  });

  it('defaults to skills and honors CREW_ANTIGRAVITY_MODE with CLI override precedence', () => {
    assert.equal(agyMode.resolveAntigravityMode({}, {}), 'skills');
    assert.equal(agyMode.resolveAntigravityMode({}, { CREW_ANTIGRAVITY_MODE: 'agents' }), 'agents');
    assert.equal(agyMode.resolveAntigravityMode({}, { CREW_ANTIGRAVITY_MODE: '4x' }), 'agents');
    assert.equal(
      agyMode.resolveAntigravityMode(
        { antigravityMode: 'skills' },
        { CREW_ANTIGRAVITY_MODE: 'agents' }
      ),
      'skills'
    );
    assert.equal(
      agyMode.resolveAntigravityMode(
        { antigravityMode: 'agents' },
        { CREW_ANTIGRAVITY_MODE: 'skills' }
      ),
      'agents'
    );
    assert.throws(
      () => agyMode.resolveAntigravityMode({}, { CREW_ANTIGRAVITY_MODE: 'invalid' }),
      /Invalid CREW_ANTIGRAVITY_MODE: expected skills or agents/
    );
  });

  it('runs standalone syncAllHarnesses round-trip (dry-run -> skills -> agents) without affecting repo agents/ or other harnesses', () => {
    const sb = createSandbox();
    try {
      const agyPluginsRoot = path.join(sb.homeDir, '.gemini', 'config', 'plugins');
      const agyPluginDir = path.join(agyPluginsRoot, 'dealmaker');
      const geminiMdPath = path.join(sb.homeDir, '.gemini', 'GEMINI.md');
      const claudeRoot = path.join(sb.homeDir, '.claude');

      fs.mkdirSync(agyPluginsRoot, { recursive: true });
      fs.mkdirSync(claudeRoot, { recursive: true });
      fs.writeFileSync(geminiMdPath, '# Custom User Rule\n\nAlways verify before commit.\n', 'utf8');

      // 1. Dry-run: must remain completely side-effect-free and report mode=skills
      const dryReport = installer.syncAllHarnesses({
        homeDir: sb.homeDir,
        env: sb.env,
        dryRun: true,
        noPull: true,
      });
      assert.equal(dryReport.antigravityMode, 'skills');
      const dryAgy = dryReport.harnesses.find((h) => h.id === 'antigravity');
      assert.equal(dryAgy.status, 'would-sync');
      assert.ok(dryAgy.actions.some((a) => a.includes('mode=skills')));
      assert.equal(fs.existsSync(agyPluginDir), false);
      assert.equal(
        fs.readFileSync(geminiMdPath, 'utf8'),
        '# Custom User Rule\n\nAlways verify before commit.\n'
      );
      assert.match(installer.formatSyncReport(dryReport), /Antigravity Mode: skills/);

      // 2. Live sync in default 'skills' mode
      const skillsReport = installer.syncAllHarnesses({
        homeDir: sb.homeDir,
        env: sb.env,
        dryRun: false,
        noPull: true,
      });
      assert.equal(skillsReport.antigravityMode, 'skills');
      assert.equal(fs.existsSync(path.join(agyPluginDir, 'agents')), false);
      assert.ok(fs.existsSync(path.join(agyPluginDir, 'agents.disabled', 'dealmaker.md')));
      assert.ok(fs.existsSync(path.join(agyPluginDir, 'agents.disabled', 'dealmaker-reviewer.md')));
      assert.ok(fs.existsSync(path.join(agyPluginDir, 'skills', 'dealmaker', 'SKILL.md')));

      // Non-Antigravity harness (Claude) keeps agents/ intact; source repo agents/ remain intact
      assert.ok(fs.existsSync(path.join(claudeRoot, 'plugins', 'marketplaces', 'dealmaker', 'agents', 'dealmaker.md')));
      assert.ok(fs.existsSync(path.join(REPO_ROOT, 'agents', 'dealmaker.md')));
      assert.ok(fs.existsSync(path.join(REPO_ROOT, 'agents', 'dealmaker-reviewer.md')));

      const geminiAfterSkills = fs.readFileSync(geminiMdPath, 'utf8');
      assert.ok(geminiAfterSkills.includes('# Custom User Rule\n\nAlways verify before commit.'));
      assert.ok(geminiAfterSkills.includes(agyMode.RULE_START_MARKER));
      assert.ok(geminiAfterSkills.includes(agyMode.RULE_END_MARKER));
      assert.ok(geminiAfterSkills.includes('define_subagent'));
      assert.ok(geminiAfterSkills.includes('--antigravity-mode=agents'));

      // 3. Reversible switch back to 'agents' mode
      const agentsReport = installer.syncAllHarnesses({
        homeDir: sb.homeDir,
        env: sb.env,
        dryRun: false,
        noPull: true,
        antigravityMode: 'agents',
      });
      assert.equal(agentsReport.antigravityMode, 'agents');
      assert.ok(fs.existsSync(path.join(agyPluginDir, 'agents', 'dealmaker.md')));
      assert.ok(fs.existsSync(path.join(agyPluginDir, 'agents', 'dealmaker-reviewer.md')));
      assert.equal(fs.existsSync(path.join(agyPluginDir, 'agents.disabled')), false);

      const geminiAfterAgents = fs.readFileSync(geminiMdPath, 'utf8');
      assert.equal(geminiAfterAgents, '# Custom User Rule\n\nAlways verify before commit.\n');
      assert.equal(geminiAfterAgents.includes(agyMode.RULE_START_MARKER), false);
      assert.equal(geminiAfterAgents.includes(agyMode.RULE_END_MARKER), false);
    } finally {
      sb.cleanup();
    }
  });

  it('does not touch GEMINI.md when Antigravity is not detected', () => {
    const sb = createSandbox('dealmaker-no-agy-');
    try {
      fs.mkdirSync(path.join(sb.homeDir, '.claude'), { recursive: true });
      const report = installer.syncAllHarnesses({
        homeDir: sb.homeDir,
        env: sb.env,
        dryRun: false,
        noPull: true,
      });
      const agy = report.harnesses.find((h) => h.id === 'antigravity');
      assert.equal(agy.detected, false);
      assert.equal(agy.status, 'skipped');
      assert.equal(fs.existsSync(path.join(sb.homeDir, '.gemini', 'GEMINI.md')), false);
    } finally {
      sb.cleanup();
    }
  });

  it('rejects symlinks fail-closed on pluginDir, agents, agents.disabled, .gemini, and GEMINI.md', () => {
    const sb = createSandbox('dealmaker-agy-symlink-');
    try {
      const outsideDir = path.join(sb.base, 'outside-dir');
      const outsideFile = path.join(sb.base, 'outside-file.md');
      fs.mkdirSync(outsideDir, { recursive: true });
      fs.writeFileSync(outsideFile, 'secret\n', 'utf8');

      // 1. Symlink pluginDir
      const symPluginDir = path.join(sb.base, 'sym-plugin');
      fs.symlinkSync(outsideDir, symPluginDir);
      assert.throws(
        () => agyMode.applyAntigravityPluginMode(symPluginDir, 'skills'),
        /Refusing symlink for pluginDir/
      );

      // 2. Symlink agents inside real pluginDir
      const realPlugin1 = path.join(sb.base, 'plugin-sym-agents');
      fs.mkdirSync(realPlugin1, { recursive: true });
      fs.symlinkSync(outsideDir, path.join(realPlugin1, 'agents'));
      assert.throws(
        () => agyMode.applyAntigravityPluginMode(realPlugin1, 'skills'),
        /Refusing symlink for agents/
      );

      // 3. Symlink agents.disabled inside real pluginDir
      const realPlugin2 = path.join(sb.base, 'plugin-sym-disabled');
      fs.mkdirSync(realPlugin2, { recursive: true });
      fs.symlinkSync(outsideDir, path.join(realPlugin2, 'agents.disabled'));
      assert.throws(
        () => agyMode.applyAntigravityPluginMode(realPlugin2, 'agents'),
        /Refusing symlink for agents\.disabled/
      );

      // 4. Symlink GEMINI.md
      const homeSymMd = path.join(sb.base, 'home-sym-md');
      fs.mkdirSync(path.join(homeSymMd, '.gemini'), { recursive: true });
      fs.symlinkSync(outsideFile, path.join(homeSymMd, '.gemini', 'GEMINI.md'));
      assert.throws(
        () => agyMode.syncAntigravityGlobalRule(homeSymMd, 'skills'),
        /Refusing symlink for GEMINI\.md/
      );

      // 5. Symlink .gemini dir
      const homeSymGemini = path.join(sb.base, 'home-sym-gemini');
      fs.mkdirSync(homeSymGemini, { recursive: true });
      fs.symlinkSync(outsideDir, path.join(homeSymGemini, '.gemini'));
      assert.throws(
        () => agyMode.syncAntigravityGlobalRule(homeSymGemini, 'skills'),
        /Refusing symlink for \.gemini/
      );
    } finally {
      sb.cleanup();
    }
  });

  it('removes dangling "agents" from plugin.json and .cursor-plugin/plugin.json in skills mode and restores it in agents mode without touching other manifests', () => {
    const sb = createSandbox('dealmaker-agy-manifest-sync-');
    try {
      const pluginDir = path.join(sb.base, 'plugin');
      fs.mkdirSync(path.join(pluginDir, 'agents'), { recursive: true });
      fs.mkdirSync(path.join(pluginDir, '.cursor-plugin'), { recursive: true });
      fs.mkdirSync(path.join(pluginDir, '.claude-plugin'), { recursive: true });
      fs.mkdirSync(path.join(pluginDir, '.codex-plugin'), { recursive: true });
      fs.mkdirSync(path.join(pluginDir, '.github', 'plugin'), { recursive: true });

      fs.writeFileSync(path.join(pluginDir, 'agents', 'dealmaker.md'), '# agent\n', 'utf8');
      fs.writeFileSync(
        path.join(pluginDir, 'plugin.json'),
        JSON.stringify({ name: 'dealmaker', skills: './skills', agents: './agents' }, null, 2) + '\n',
        'utf8'
      );
      fs.writeFileSync(
        path.join(pluginDir, '.cursor-plugin', 'plugin.json'),
        JSON.stringify({ name: 'dealmaker', skills: './skills', agents: './agents' }, null, 2) + '\n',
        'utf8'
      );
      const claudeManifestPath = path.join(pluginDir, '.claude-plugin', 'plugin.json');
      const codexManifestPath = path.join(pluginDir, '.codex-plugin', 'plugin.json');
      const githubManifestPath = path.join(pluginDir, '.github', 'plugin', 'plugin.json');
      const untouchedManifest = JSON.stringify({ name: 'dealmaker', skills: './skills' }, null, 2) + '\n';
      fs.writeFileSync(claudeManifestPath, untouchedManifest, 'utf8');
      fs.writeFileSync(codexManifestPath, untouchedManifest, 'utf8');
      fs.writeFileSync(githubManifestPath, untouchedManifest, 'utf8');

      // 1. Switch to skills mode -> strips "agents" from plugin.json and .cursor-plugin/plugin.json
      const toSkills = agyMode.applyAntigravityPluginMode(pluginDir, 'skills');
      assert.equal(toSkills.status, 'disabled-agents');
      assert.equal(toSkills.changed, true);

      const rootManifestSkills = JSON.parse(fs.readFileSync(path.join(pluginDir, 'plugin.json'), 'utf8'));
      const cursorManifestSkills = JSON.parse(
        fs.readFileSync(path.join(pluginDir, '.cursor-plugin', 'plugin.json'), 'utf8')
      );
      assert.equal(Object.prototype.hasOwnProperty.call(rootManifestSkills, 'agents'), false);
      assert.equal(Object.prototype.hasOwnProperty.call(cursorManifestSkills, 'agents'), false);
      assert.equal(rootManifestSkills.skills, './skills');
      assert.equal(cursorManifestSkills.skills, './skills');

      // Other harness manifests remain completely untouched
      assert.equal(fs.readFileSync(claudeManifestPath, 'utf8'), untouchedManifest);
      assert.equal(fs.readFileSync(codexManifestPath, 'utf8'), untouchedManifest);
      assert.equal(fs.readFileSync(githubManifestPath, 'utf8'), untouchedManifest);

      // 2. Switch back to agents mode -> restores "agents": "./agents" in both
      const toAgents = agyMode.applyAntigravityPluginMode(pluginDir, 'agents');
      assert.equal(toAgents.status, 'enabled-agents');
      assert.equal(toAgents.changed, true);

      const rootManifestAgents = JSON.parse(fs.readFileSync(path.join(pluginDir, 'plugin.json'), 'utf8'));
      const cursorManifestAgents = JSON.parse(
        fs.readFileSync(path.join(pluginDir, '.cursor-plugin', 'plugin.json'), 'utf8')
      );
      assert.equal(rootManifestAgents.agents, './agents');
      assert.equal(cursorManifestAgents.agents, './agents');

      // Still never injects "agents" into claude/codex/github manifests
      assert.equal(fs.readFileSync(claudeManifestPath, 'utf8'), untouchedManifest);
      assert.equal(fs.readFileSync(codexManifestPath, 'utf8'), untouchedManifest);
      assert.equal(fs.readFileSync(githubManifestPath, 'utf8'), untouchedManifest);
    } finally {
      sb.cleanup();
    }
  });

  it('repairs stale dangling "agents" on already-skills re-run and restores missing "agents" on already-agents re-run', () => {
    const sb = createSandbox('dealmaker-agy-repair-');
    try {
      const pluginDir = path.join(sb.base, 'plugin-repair');
      fs.mkdirSync(path.join(pluginDir, 'agents.disabled'), { recursive: true });
      fs.mkdirSync(path.join(pluginDir, '.cursor-plugin'), { recursive: true });
      fs.writeFileSync(path.join(pluginDir, 'agents.disabled', 'dealmaker.md'), '# agent\n', 'utf8');
      fs.writeFileSync(
        path.join(pluginDir, 'plugin.json'),
        JSON.stringify({ name: 'dealmaker', agents: './agents' }, null, 2) + '\n',
        'utf8'
      );
      fs.writeFileSync(
        path.join(pluginDir, '.cursor-plugin', 'plugin.json'),
        JSON.stringify({ name: 'dealmaker', agents: './agents' }, null, 2) + '\n',
        'utf8'
      );

      // Re-running skills mode when already disabled repairs dangling manifests
      const repairedSkills = agyMode.applyAntigravityPluginMode(pluginDir, 'skills');
      assert.equal(repairedSkills.status, 'already-skills');
      assert.equal(repairedSkills.changed, true);
      assert.equal(
        Object.prototype.hasOwnProperty.call(
          JSON.parse(fs.readFileSync(path.join(pluginDir, 'plugin.json'), 'utf8')),
          'agents'
        ),
        false
      );
      assert.equal(
        Object.prototype.hasOwnProperty.call(
          JSON.parse(fs.readFileSync(path.join(pluginDir, '.cursor-plugin', 'plugin.json'), 'utf8')),
          'agents'
        ),
        false
      );

      // Second idempotent skills call reports changed: false
      const noopSkills = agyMode.applyAntigravityPluginMode(pluginDir, 'skills');
      assert.equal(noopSkills.status, 'already-skills');
      assert.equal(noopSkills.changed, false);

      // Switch to agents, remove "agents" manually, and verify already-agents repairs it
      agyMode.applyAntigravityPluginMode(pluginDir, 'agents');
      fs.writeFileSync(
        path.join(pluginDir, 'plugin.json'),
        JSON.stringify({ name: 'dealmaker' }, null, 2) + '\n',
        'utf8'
      );
      const repairedAgents = agyMode.applyAntigravityPluginMode(pluginDir, 'agents');
      assert.equal(repairedAgents.status, 'already-agents');
      assert.equal(repairedAgents.changed, true);
      assert.equal(
        JSON.parse(fs.readFileSync(path.join(pluginDir, 'plugin.json'), 'utf8')).agents,
        './agents'
      );
    } finally {
      sb.cleanup();
    }
  });

  it('rejects nested symlinks inside agents/ and agents.disabled/ fail-closed before swap', () => {
    const sb = createSandbox('dealmaker-agy-nested-symlink-');
    try {
      const outsideFile = path.join(sb.base, 'outside-secret.md');
      fs.writeFileSync(outsideFile, 'secret\n', 'utf8');

      // 1. Nested symlink inside agents/
      const plugin1 = path.join(sb.base, 'plugin-nested-agents');
      fs.mkdirSync(path.join(plugin1, 'agents', 'sub'), { recursive: true });
      fs.symlinkSync(outsideFile, path.join(plugin1, 'agents', 'sub', 'nested-link.md'));
      assert.throws(
        () => agyMode.applyAntigravityPluginMode(plugin1, 'skills'),
        /Refusing symlink inside agents/
      );
      assert.equal(fs.existsSync(path.join(plugin1, 'agents.disabled')), false);
      assert.ok(fs.existsSync(path.join(plugin1, 'agents', 'sub', 'nested-link.md')));

      // 2. Nested symlink inside agents.disabled/
      const plugin2 = path.join(sb.base, 'plugin-nested-disabled');
      fs.mkdirSync(path.join(plugin2, 'agents.disabled', 'sub'), { recursive: true });
      fs.symlinkSync(outsideFile, path.join(plugin2, 'agents.disabled', 'sub', 'nested-link.md'));
      assert.throws(
        () => agyMode.applyAntigravityPluginMode(plugin2, 'agents'),
        /Refusing symlink inside agents\.disabled/
      );
      assert.equal(fs.existsSync(path.join(plugin2, 'agents')), false);
      assert.ok(fs.existsSync(path.join(plugin2, 'agents.disabled', 'sub', 'nested-link.md')));
    } finally {
      sb.cleanup();
    }
  });

  it('uses O_EXCL/O_NOFOLLOW atomic writes via lib/fs-safe and leaves zero .tmp or swap staging files', () => {
    const sb = createSandbox('dealmaker-agy-atomic-');
    try {
      const modeSource = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'antigravity-mode.js'), 'utf8');
      assert.ok(modeSource.includes("require('../lib/fs-safe')"), 'must import shared lib/fs-safe');
      assert.equal(modeSource.includes('writeFileAtomicSameDir'), false, 'must not retain predictable temp writer');
      assert.equal(modeSource.includes('atomicNonce'), false, 'must not use predictable atomicNonce');

      const homeDir = path.join(sb.base, 'atomic-home');
      const pluginDir = path.join(sb.base, 'atomic-plugin');
      fs.mkdirSync(path.join(pluginDir, 'agents'), { recursive: true });
      fs.writeFileSync(path.join(pluginDir, 'agents', 'dealmaker.md'), '# agent\n', 'utf8');
      fs.writeFileSync(
        path.join(pluginDir, 'plugin.json'),
        JSON.stringify({ name: 'dealmaker', agents: './agents' }, null, 2) + '\n',
        'utf8'
      );

      agyMode.applyAntigravityPluginMode(pluginDir, 'skills');
      agyMode.syncAntigravityGlobalRule(homeDir, 'skills');
      agyMode.syncAntigravityGlobalRule(homeDir, 'agents');

      const pluginEntries = fs.readdirSync(pluginDir);
      assert.equal(
        pluginEntries.some((e) => e.endsWith('.tmp') || e.startsWith('.agents-swap-') || e.startsWith('.dealmaker-')),
        false,
        `Unexpected temp/staging leftovers in pluginDir: ${JSON.stringify(pluginEntries)}`
      );

      const geminiEntries = fs.readdirSync(path.join(homeDir, '.gemini'));
      assert.equal(
        geminiEntries.some((e) => e.endsWith('.tmp')),
        false,
        `Unexpected .tmp leftovers in .gemini: ${JSON.stringify(geminiEntries)}`
      );
    } finally {
      sb.cleanup();
    }
  });
});
