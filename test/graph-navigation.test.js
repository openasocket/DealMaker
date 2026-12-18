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
const tooling = require('../hooks/tooling');
const sessionStart = require('../hooks/session-start');
const subagentStart = require('../hooks/subagent-start');

function readRepoFile(relPath) {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

function extractGraphNavSection(markdown) {
  const heading = '## Codebase Graph Navigation (Standalone Lazy-Load)';
  const start = markdown.indexOf(heading);
  assert.notEqual(start, -1, `Missing "${heading}" section`);
  const rest = markdown.slice(start);
  const nextSection = rest.search(/\r?\n(?:## |Related:)/);
  const block = nextSection === -1 ? rest : rest.slice(0, nextSection);
  return block.trimEnd();
}

function listCommittedTextFiles() {
  const res = spawnSync('git', ['ls-files'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    shell: false,
  });
  const textExtRe = /\.(?:md|mdc|js|mjs|cjs|json|yaml|yml|txt|svg)$/i;
  const files = new Set();
  if (res.status === 0 && res.stdout.trim()) {
    for (const rel of res.stdout.trim().split(/\r?\n/).filter(Boolean)) {
      if (textExtRe.test(rel) || rel === '.gitignore' || rel === 'LICENSE') {
        files.add(rel);
      }
    }
  }
  // Always include key modified/new files even before staging/commit.
  for (const rel of [
    'AGENTS.md',
    'skills/dealmaker/SKILL.md',
    '.gitignore',
    'hooks/tooling.js',
    'hooks/lib.js',
    'hooks/session-start.js',
    'hooks/subagent-start.js',
    'scripts/install-all.js',
    'scripts/codex-config.js',
    'test/graph-navigation.test.js',
  ]) {
    files.add(rel);
  }
  return [...files].sort();
}

function makeFakeExecutable(dir, name) {
  fs.mkdirSync(dir, { recursive: true });
  const ext = process.platform === 'win32' ? '.cmd' : '';
  const binPath = path.join(dir, `${name}${ext}`);
  const body =
    process.platform === 'win32'
      ? '@echo off\r\necho ok\r\n'
      : '#!/bin/sh\necho ok\n';
  fs.writeFileSync(binPath, body, { encoding: 'utf8', mode: 0o755 });
  if (process.platform !== 'win32') {
    fs.chmodSync(binPath, 0o755);
  }
  return binPath;
}

function createHermeticSandbox(prefix = 'dealmaker-tooling-') {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  const homeDir = path.join(base, 'home');
  const crewDir = path.join(base, 'crew-config');
  const stateDir = path.join(base, 'state');
  const cwd = path.join(base, 'workspace');
  const emptyBin = path.join(base, 'empty-bin');
  const promptsDir = path.join(base, 'prompts');

  for (const dir of [homeDir, crewDir, stateDir, cwd, emptyBin, promptsDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const sloptimizePrompt = path.join(promptsDir, 'sloptimize.md');
  const graphNavPrompt = path.join(promptsDir, 'graph-navigation.md');
  fs.writeFileSync(
    sloptimizePrompt,
    '# SlopTimize (`st`) — On-Demand Token-Savings Tool Guide\nValidate Environment & Opt-Out First.\n',
    'utf8'
  );
  fs.writeFileSync(
    graphNavPrompt,
    '# Crew Graph Navigation (On-Demand Tool Guide)\nValidate Environment First.\n',
    'utf8'
  );

  const env = {
    HOME: homeDir,
    USERPROFILE: homeDir,
    XDG_CONFIG_HOME: path.join(homeDir, '.config'),
    CREW_CONFIG_DIR: crewDir,
    DEALMAKER_STATE_DIR: stateDir,
    DEALMAKER_LEVEL: 'full',
    PATH: emptyBin,
  };

  return {
    base,
    homeDir,
    crewDir,
    stateDir,
    cwd,
    emptyBin,
    promptsDir,
    sloptimizePrompt,
    graphNavPrompt,
    env,
    cleanup() {
      fs.rmSync(base, { recursive: true, force: true });
    },
  };
}

describe('DealMaker Standalone Graph Navigation & SlopTimize Tooling Contract (test/graph-navigation.test.js)', () => {
  it('includes a compact (<= 5-line) validate-environment-first lazy-load pointer for graph-navigation, SlopTimize, and Micro-Spark in AGENTS.md and skills/dealmaker/SKILL.md', () => {
    for (const rel of ['AGENTS.md', 'skills/dealmaker/SKILL.md']) {
      const content = readRepoFile(rel);
      const section = extractGraphNavSection(content);
      const lines = section.split(/\r?\n/);

      assert.ok(
        lines.length <= 5,
        `${rel} graph navigation, SlopTimize & Micro-Spark pointer must be <= 5 lines (got ${lines.length})`
      );

      // Graph navigation contract (non-self-defeating bootstrap + GRAPH-ABSENT signaling)
      const graphLine = lines.find((line) => line.startsWith('- **Graph nav:**'));
      assert.ok(graphLine, `${rel} must include a - **Graph nav:** lazy-load bullet`);
      assert.match(graphLine, /Skip non-code/i, `${rel} must explicitly skip non-code GTM/sales work`);
      assert.match(graphLine, /1-file|single-file/i, `${rel} must explicitly skip trivial single-file edits`);
      assert.match(graphLine, /literal-grep/i, `${rel} must explicitly skip literal-grep tasks`);
      assert.ok(graphLine.includes('CREW_GRAPH_NAVIGATION_MODE=disabled'), `${rel} must honor CREW_GRAPH_NAVIGATION_MODE=disabled`);
      assert.ok(graphLine.includes('command -v crew-graph'), `${rel} must validate crew-graph via command -v crew-graph`);
      assert.equal(
        graphLine.includes('test -f .crew/graph.json'),
        false,
        `${rel} must NOT AND test -f .crew/graph.json before bootstrapping (avoids self-defeating chicken-and-egg skip)`
      );
      assert.match(graphLine, /bootstrap missing `\.crew\/graph\.json`/i, `${rel} must bootstrap missing .crew/graph.json on code repos`);
      assert.ok(graphLine.includes('graph-owner.json'), `${rel} must check $CREW_CONFIG_DIR/graph-owner.json`);
      assert.ok(graphLine.includes('owner=crew-flashmob'), `${rel} must defer to crew-flashmob when owned`);
      assert.ok(graphLine.includes('crew-flashmob graph build'), `${rel} must bootstrap via crew-flashmob graph build when delegated`);
      assert.ok(
        graphLine.includes('crew-graph build --json --owner dealmaker --respect-owner'),
        `${rel} must pass --owner dealmaker --respect-owner in solo mode`
      );
      assert.ok(
        graphLine.includes('GRAPH-ABSENT: reason=<...>'),
        `${rel} must emit 1-line GRAPH-ABSENT: reason=<...> when graph is skipped/missing/failed on code repos`
      );
      assert.equal(section.includes('rustygraphify'), false, `${rel} must not reference private rustygraphify`);
      assert.ok(graphLine.includes('graph-navigation.md'), `${rel} must reference graph-navigation.md`);
      assert.ok(graphLine.includes('$CREW_GRAPH_NAVIGATION_PROMPT'), `${rel} must reference $CREW_GRAPH_NAVIGATION_PROMPT`);
      assert.ok(
        graphLine.includes('executiveModel.graphNavigationPromptPath'),
        `${rel} must reference executiveModel.graphNavigationPromptPath`
      );
      assert.ok(
        graphLine.includes('$CREW_CONFIG_DIR/registry.json'),
        `${rel} must reference $CREW_CONFIG_DIR/registry.json`
      );

      // SlopTimize contract
      assert.ok(section.includes('ST_DISABLED!=1'), `${rel} must check ST_DISABLED!=1`);
      assert.ok(section.includes('CREW_SLOPTIMIZE_MODE!=disabled'), `${rel} must check CREW_SLOPTIMIZE_MODE!=disabled`);
      assert.ok(section.includes('command -v st'), `${rel} must validate st binary via command -v st`);
      assert.ok(section.includes('sloptimize.md'), `${rel} must reference sloptimize.md`);
      assert.ok(section.includes('$CREW_SLOPTIMIZE_PROMPT'), `${rel} must reference $CREW_SLOPTIMIZE_PROMPT`);
      assert.ok(
        section.includes('executiveModel.sloptimizePromptPath'),
        `${rel} must reference executiveModel.sloptimizePromptPath`
      );
      assert.match(section, /zero `st` prefixing/i, `${rel} must require zero st prefixing on opt-out/absence`);

      // Validation MUST precede bootstrap and lazy-load instruction for both guides
      assert.ok(
        graphLine.indexOf('command -v crew-graph') < graphLine.indexOf('bootstrap missing `.crew/graph.json`'),
        `${rel} must check command -v crew-graph BEFORE bootstrapping .crew/graph.json`
      );
      assert.ok(
        graphLine.indexOf('bootstrap missing `.crew/graph.json`') < graphLine.indexOf('graph-navigation.md'),
        `${rel} must bootstrap missing .crew/graph.json BEFORE lazy-loading graph-navigation.md`
      );
      assert.ok(
        section.indexOf('ST_DISABLED!=1') < section.indexOf('sloptimize.md'),
        `${rel} must check ST_DISABLED!=1 BEFORE lazy-loading sloptimize.md`
      );
    }

    assert.equal(
      extractGraphNavSection(readRepoFile('AGENTS.md')),
      extractGraphNavSection(readRepoFile('skills/dealmaker/SKILL.md')),
      'AGENTS.md and skills/dealmaker/SKILL.md tooling pointer must match byte-for-byte'
    );
  });

  it('includes a zero-bloat (<= 480 B) standalone Micro-Spark hook covering gate, WHEN, and HOW in AGENTS.md and skills/dealmaker/SKILL.md', () => {
    for (const rel of ['AGENTS.md', 'skills/dealmaker/SKILL.md']) {
      const section = extractGraphNavSection(readRepoFile(rel));
      const microSparkLine = section.split(/\r?\n/).find((line) => line.startsWith('- **Micro-Spark:**'));
      assert.ok(microSparkLine, `${rel} must include a - **Micro-Spark:** lazy-load bullet`);

      const byteLen = Buffer.byteLength(microSparkLine, 'utf8');
      assert.ok(
        byteLen <= 480,
        `${rel} Micro-Spark bullet must stay <= 480 UTF-8 bytes (got ${byteLen}B)`
      );

      // Gate & zero-bloat skip
      assert.ok(microSparkLine.includes('CREW_MICROSPARK!=off'), `${rel} must check CREW_MICROSPARK!=off`);
      assert.ok(
        microSparkLine.includes('CREW_MICROSPARK_STANDALONE!=0'),
        `${rel} must check CREW_MICROSPARK_STANDALONE!=0`
      );
      assert.ok(
        microSparkLine.includes('$CREW_CONFIG_DIR/microspark.json'),
        `${rel} must reference $CREW_CONFIG_DIR/microspark.json`
      );
      assert.ok(
        microSparkLine.includes('crew-flashmob microspark persona-contract --persona dealmaker --json'),
        `${rel} must reference persona-contract CLI check`
      );
      assert.match(microSparkLine, /0-token skip/i, `${rel} must specify 0-token skip when disabled/absent/trivial`);

      // WHEN to use (DealMaker triggers + Wave 1 eligible / Wave 2 ineligible)
      assert.match(microSparkLine, /\bWhen:/, `${rel} must state WHEN to use Micro-Spark`);
      assert.match(microSparkLine, /B2B packaging/i, `${rel} must include B2B packaging trigger`);
      assert.match(microSparkLine, /buyer objections/i, `${rel} must include buyer objections trigger`);
      assert.match(microSparkLine, /positioning/i, `${rel} must include positioning trigger`);
      assert.match(microSparkLine, /\(Wave 1\)/, `${rel} must state Wave 1 eligibility`);
      assert.doesNotMatch(
        microSparkLine,
        /\bWave\s*2\b/i,
        `${rel} must not claim Wave 2 eligibility (DealMaker allowedInWave2Sharpen is false)`
      );

      // HOW to use (zero-tool check, SPARK_HYPOTHESIS wire format, toggle)
      assert.match(microSparkLine, /\bHow:/, `${rel} must state HOW to use Micro-Spark`);
      assert.match(microSparkLine, /zero-tool check/i, `${rel} must specify zero-tool first-principles check`);
      assert.ok(
        microSparkLine.includes('SPARK_HYPOTHESIS | id=SPK-## | breaks=A#|none | target= | hypothesis= | check='),
        `${rel} must include canonical SPARK_HYPOTHESIS wire format`
      );
      assert.ok(
        microSparkLine.includes('microspark toggle --persona dealmaker'),
        `${rel} must include toggle command`
      );
      assert.ok(
        microSparkLine.indexOf('CREW_MICROSPARK!=off') < microSparkLine.indexOf('SPARK_HYPOTHESIS'),
        `${rel} must evaluate Micro-Spark gate BEFORE emitting SPARK_HYPOTHESIS`
      );
    }
  });

  it('(a) parses standalone --sloptimize / --no-sloptimize / --graph-nav / --no-graph-nav CLI flags and rejects invalid values fail-closed', () => {
    const enabledFlags = installer.parseCliArgs(['--dry-run', '--sloptimize', '--graph-nav=enabled']);
    assert.equal(enabledFlags.dryRun, true);
    assert.equal(enabledFlags.sloptimizeMode, 'enabled');
    assert.equal(enabledFlags.graphNavigationMode, 'enabled');

    const disabledFlags = installer.parseCliArgs(['--no-sloptimize', '--no-graph-nav']);
    assert.equal(disabledFlags.sloptimizeMode, 'disabled');
    assert.equal(disabledFlags.graphNavigationMode, 'disabled');

    const explicitAuto = installer.parseCliArgs(['--sloptimize=auto', '--graph-nav=auto']);
    assert.equal(explicitAuto.sloptimizeMode, 'auto');
    assert.equal(explicitAuto.graphNavigationMode, 'auto');

    const spaceSeparated = installer.parseCliArgs(['--sloptimize', 'disabled', '--graph-nav', 'enabled']);
    assert.equal(spaceSeparated.sloptimizeMode, 'disabled');
    assert.equal(spaceSeparated.graphNavigationMode, 'enabled');

    const defaults = installer.parseCliArgs(['--dry-run', '--json']);
    assert.equal(defaults.sloptimizeMode, undefined);
    assert.equal(defaults.graphNavigationMode, undefined);

    // Invalid value rejection (programmatic)
    assert.throws(() => installer.parseCliArgs(['--sloptimize=invalid']), /Invalid --sloptimize/);
    assert.throws(() => installer.parseCliArgs(['--sloptimize=']), /Invalid --sloptimize/);
    assert.throws(() => installer.parseCliArgs(['--sloptimize', 'bogus']), /Invalid --sloptimize/);
    assert.throws(() => installer.parseCliArgs(['--graph-nav=bogus']), /Invalid --graph-nav/);
    assert.throws(() => installer.parseCliArgs(['--graph-nav=']), /Invalid --graph-nav/);
    assert.throws(() => installer.parseCliArgs(['--graph-nav', 'nope']), /Invalid --graph-nav/);

    // Live CLI verification (valid dry-run + invalid rejection + --help)
    const sb = createHermeticSandbox('dealmaker-cli-flags-');
    try {
      const freshCrew = path.join(sb.base, 'fresh-dry-crew');
      const okRes = spawnSync(
        process.execPath,
        [INSTALL_SCRIPT, '--dry-run', '--json', '--sloptimize=enabled', '--no-graph-nav'],
        {
          cwd: REPO_ROOT,
          env: { ...sb.env, CREW_CONFIG_DIR: freshCrew },
          encoding: 'utf8',
          shell: false,
        }
      );
      assert.equal(okRes.status, 0, `Expected exit 0, got ${okRes.status}: ${okRes.stderr}`);
      assert.equal(okRes.stderr, '');
      const report = JSON.parse(okRes.stdout);
      assert.equal(report.tooling.status, 'would-persist');
      assert.equal(report.tooling.sloptimize, 'enabled');
      assert.equal(report.tooling.graphNavigation, 'disabled');
      assert.equal(fs.existsSync(freshCrew), false, '--dry-run must not create CREW_CONFIG_DIR');

      const badStRes = spawnSync(process.execPath, [INSTALL_SCRIPT, '--dry-run', '--sloptimize=invalid'], {
        cwd: REPO_ROOT,
        env: sb.env,
        encoding: 'utf8',
        shell: false,
      });
      assert.notEqual(badStRes.status, 0, 'Invalid --sloptimize value must fail closed with non-zero exit');
      assert.match(badStRes.stderr, /Invalid --sloptimize/);

      const badGraphRes = spawnSync(process.execPath, [INSTALL_SCRIPT, '--dry-run', '--graph-nav=bogus'], {
        cwd: REPO_ROOT,
        env: sb.env,
        encoding: 'utf8',
        shell: false,
      });
      assert.notEqual(badGraphRes.status, 0, 'Invalid --graph-nav value must fail closed with non-zero exit');
      assert.match(badGraphRes.stderr, /Invalid --graph-nav/);

      const helpRes = spawnSync(process.execPath, [INSTALL_SCRIPT, '--help'], {
        cwd: REPO_ROOT,
        env: sb.env,
        encoding: 'utf8',
        shell: false,
      });
      assert.equal(helpRes.status, 0);
      assert.match(helpRes.stdout, /--sloptimize/);
      assert.match(helpRes.stdout, /--no-sloptimize/);
      assert.match(helpRes.stdout, /--graph-nav/);
      assert.match(helpRes.stdout, /--no-graph-nav/);
    } finally {
      sb.cleanup();
    }
  });

  it('(b) inherits CREW_SLOPTIMIZE_MODE / CREW_GRAPH_NAVIGATION_MODE + prompt paths from Crew, persists standalone config, and honors CLI override & registry fallback', () => {
    const sb = createHermeticSandbox('dealmaker-crew-inherit-');
    try {
      // Seed pre-existing DealMaker config to verify non-destructive merge
      const agentCfgDir = path.join(sb.crewDir, 'agents', 'dealmaker');
      const agentCfgFile = path.join(agentCfgDir, 'config.json');
      fs.mkdirSync(agentCfgDir, { recursive: true });
      fs.writeFileSync(
        agentCfgFile,
        JSON.stringify({ defaultLevel: 'paranoid', defaultPersona: 'quincy' }, null, 2)
      );

      // 1. Live installer run receiving Crew-propagated env vars (no CLI tooling flags)
      const crewEnv = {
        ...sb.env,
        CREW_SLOPTIMIZE_MODE: 'enabled',
        CREW_GRAPH_NAVIGATION_MODE: 'disabled',
        CREW_SLOPTIMIZE_PROMPT: sb.sloptimizePrompt,
        CREW_GRAPH_NAVIGATION_PROMPT: sb.graphNavPrompt,
      };
      const res = spawnSync(process.execPath, [INSTALL_SCRIPT, '--no-pull', '--json'], {
        cwd: REPO_ROOT,
        env: crewEnv,
        encoding: 'utf8',
        shell: false,
      });
      assert.equal(res.status, 0, `Expected exit 0, got ${res.status}: ${res.stderr}`);
      const report = JSON.parse(res.stdout);
      assert.equal(report.tooling.status, 'persisted');
      assert.equal(report.tooling.sloptimize, 'enabled');
      assert.equal(report.tooling.graphNavigation, 'disabled');
      assert.equal(report.tooling.sloptimizePromptPath, fs.realpathSync(sb.sloptimizePrompt));
      assert.equal(report.tooling.graphNavigationPromptPath, fs.realpathSync(sb.graphNavPrompt));
      assert.equal(report.tooling.sources.sloptimize, 'env');
      assert.equal(report.tooling.sources.graphNavigation, 'env');

      // Verify persisted JSON preserved existing fields cleanly
      const persisted = JSON.parse(fs.readFileSync(agentCfgFile, 'utf8'));
      assert.equal(persisted.defaultLevel, 'paranoid');
      assert.equal(persisted.defaultPersona, 'quincy');
      assert.equal(persisted.tooling.sloptimize, 'enabled');
      assert.equal(persisted.tooling.graphNavigation, 'disabled');

      // 2. Subsequent standalone session without Crew env vars inherits persisted config
      const standalonePolicy = tooling.resolveToolingPolicy({ env: sb.env, homeDir: sb.homeDir });
      assert.equal(standalonePolicy.sloptimize, 'enabled');
      assert.equal(standalonePolicy.graphNavigation, 'disabled');
      assert.equal(standalonePolicy.sources.sloptimize, 'agent_config');
      assert.equal(standalonePolicy.sources.graphNavigation, 'agent_config');
      assert.equal(standalonePolicy.sloptimizePromptPath, fs.realpathSync(sb.sloptimizePrompt));

      // 3. Explicit CLI flag overrides Crew env vars
      const overrideRes = spawnSync(
        process.execPath,
        [INSTALL_SCRIPT, '--no-pull', '--json', '--no-sloptimize', '--graph-nav=auto'],
        {
          cwd: REPO_ROOT,
          env: crewEnv,
          encoding: 'utf8',
          shell: false,
        }
      );
      assert.equal(overrideRes.status, 0, overrideRes.stderr);
      const overrideReport = JSON.parse(overrideRes.stdout);
      assert.equal(overrideReport.tooling.sloptimize, 'disabled');
      assert.equal(overrideReport.tooling.graphNavigation, 'auto');
      assert.equal(overrideReport.tooling.sources.sloptimize, 'cli');
      assert.equal(overrideReport.tooling.sources.graphNavigation, 'cli');

      // 4. Fallback inheritance from $CREW_CONFIG_DIR/registry.json when agent config & env are absent
      const regCrewDir = path.join(sb.base, 'registry-only-crew');
      fs.mkdirSync(regCrewDir, { recursive: true });
      fs.writeFileSync(
        path.join(regCrewDir, 'registry.json'),
        JSON.stringify({
          schemaVersion: '1.1.0',
          executiveModel: {
            sloptimizePromptPath: sb.sloptimizePrompt,
            graphNavigationPromptPath: sb.graphNavPrompt,
            toolingIntegration: {
              sloptimize: 'disabled',
              graphNavigation: 'enabled',
            },
          },
        })
      );
      const regPolicy = tooling.resolveToolingPolicy({
        env: { ...sb.env, CREW_CONFIG_DIR: regCrewDir },
        homeDir: sb.homeDir,
      });
      assert.equal(regPolicy.sloptimize, 'disabled');
      assert.equal(regPolicy.graphNavigation, 'enabled');
      assert.equal(regPolicy.sources.sloptimize, 'crew_registry');
      assert.equal(regPolicy.sources.graphNavigation, 'crew_registry');
      assert.equal(regPolicy.sloptimizePromptPath, fs.realpathSync(sb.sloptimizePrompt));
      assert.equal(regPolicy.graphNavigationPromptPath, fs.realpathSync(sb.graphNavPrompt));

      // 5. Invalid Crew env var fails closed
      const badEnvRes = spawnSync(process.execPath, [INSTALL_SCRIPT, '--dry-run'], {
        cwd: REPO_ROOT,
        env: { ...sb.env, CREW_SLOPTIMIZE_MODE: 'invalid-env-mode' },
        encoding: 'utf8',
        shell: false,
      });
      assert.notEqual(badEnvRes.status, 0);
      assert.match(badEnvRes.stderr, /Invalid CREW_SLOPTIMIZE_MODE/);
    } finally {
      sb.cleanup();
    }
  });

  it('(c) validates host binaries and repo graph before lazy-loading sloptimize.md and graph-navigation.md (and rejects symlink prompt paths)', () => {
    const sb = createHermeticSandbox('dealmaker-lazy-load-');
    try {
      const baseEnv = {
        ...sb.env,
        CREW_SLOPTIMIZE_PROMPT: sb.sloptimizePrompt,
        CREW_GRAPH_NAVIGATION_PROMPT: sb.graphNavPrompt,
      };

      // Case 1: Binaries absent on PATH — neither guide loads even when mode='enabled', zero `st` prefixing
      const missingRuntime = tooling.evaluateToolingRuntime({
        cwd: sb.cwd,
        env: { ...baseEnv, CREW_SLOPTIMIZE_MODE: 'enabled', CREW_GRAPH_NAVIGATION_MODE: 'enabled' },
        homeDir: sb.homeDir,
      });
      assert.equal(missingRuntime.sloptimize.active, false);
      assert.equal(missingRuntime.sloptimize.stPrefix, false);
      assert.equal(missingRuntime.sloptimize.reason, 'st_binary_missing');
      assert.equal(missingRuntime.sloptimize.promptPath, null);
      assert.equal(tooling.loadToolingPrompt('sloptimize', missingRuntime), null);
      assert.equal(tooling.formatShellCommand('npm test', missingRuntime), 'npm test');

      assert.equal(missingRuntime.graphNavigation.active, false);
      assert.equal(missingRuntime.graphNavigation.reason, 'binaries_missing');
      assert.equal(missingRuntime.graphNavigation.promptPath, null);
      assert.equal(tooling.loadToolingPrompt('graph-navigation', missingRuntime), null);

      // Case 2: `st` present on PATH, repo graph NOT configured — SlopTimize active & lazy-loads, graph-nav skips cleanly
      const activeBin = path.join(sb.base, 'active-bin');
      makeFakeExecutable(activeBin, 'st');
      const stOnlyEnv = { ...baseEnv, PATH: activeBin };
      const stOnlyRuntime = tooling.evaluateToolingRuntime({
        cwd: sb.cwd,
        env: stOnlyEnv,
        homeDir: sb.homeDir,
      });
      assert.equal(stOnlyRuntime.sloptimize.active, true);
      assert.equal(stOnlyRuntime.sloptimize.stPrefix, true);
      assert.equal(stOnlyRuntime.sloptimize.reason, 'verified');
      assert.equal(tooling.formatShellCommand('npm test', stOnlyRuntime), 'st npm test');
      assert.equal(tooling.formatShellCommand('st git status', stOnlyRuntime), 'st git status');

      const loadedSlop = tooling.loadToolingPrompt('sloptimize', stOnlyRuntime);
      assert.ok(loadedSlop);
      assert.equal(loadedSlop.kind, 'sloptimize');
      assert.match(loadedSlop.content, /Validate Environment & Opt-Out First/);

      assert.equal(stOnlyRuntime.graphNavigation.active, false);
      assert.equal(stOnlyRuntime.graphNavigation.reason, 'repo_graph_unconfigured');
      assert.equal(tooling.loadToolingPrompt('graph-navigation', stOnlyRuntime), null);

      // Case 3: Repo graph configured (`.crew/graph.json`) — graph-navigation now active & lazy-loads
      fs.mkdirSync(path.join(sb.cwd, '.crew'), { recursive: true });
      fs.writeFileSync(
        path.join(sb.cwd, '.crew', 'graph.json'),
        JSON.stringify({ schema: 'crew.code-graph.v1', owner: 'dealmaker', nodes: [], edges: [] }) + '\n',
        'utf8'
      );
      makeFakeExecutable(activeBin, 'crew-graph');

      const fullRuntime = tooling.evaluateToolingRuntime({
        cwd: sb.cwd,
        env: stOnlyEnv,
        homeDir: sb.homeDir,
      });
      assert.equal(fullRuntime.sloptimize.active, true);
      assert.equal(fullRuntime.graphNavigation.active, true);
      assert.equal(fullRuntime.graphNavigation.reason, 'verified');
      assert.equal(fullRuntime.repo.localGraphPath, '.crew/graph.json');
      assert.equal(fullRuntime.repo.localGraphSource, 'crew-graph');
      assert.equal(fullRuntime.graphNavigation.ownedByFlashmob, false);
      assert.equal(fullRuntime.graphNavigation.canWriteGraph, true);

      const loadedGraph = tooling.loadToolingPrompt('graph-navigation', fullRuntime);
      assert.ok(loadedGraph);
      assert.equal(loadedGraph.kind, 'graph-navigation');
      assert.match(loadedGraph.content, /Validate Environment First/);

      // Case 4: Symlink prompt path rejected (O_NOFOLLOW anti-symlink hygiene)
      const symPrompt = path.join(sb.promptsDir, 'symlink-slop.md');
      fs.symlinkSync(sb.sloptimizePrompt, symPrompt);
      assert.equal(tooling.resolveVerifiedPromptPath(symPrompt), null);
      const symRuntime = tooling.evaluateToolingRuntime({
        cwd: sb.cwd,
        env: { ...stOnlyEnv, CREW_SLOPTIMIZE_PROMPT: symPrompt },
        homeDir: sb.homeDir,
      });
      assert.equal(symRuntime.sloptimize.promptPath, null);
      assert.equal(tooling.loadToolingPrompt('sloptimize', symRuntime), null);
    } finally {
      sb.cleanup();
    }
  });

  it('(d) cleanly opts out on disabled mode or ST_DISABLED=1 with zero st prefixing and zero lazy-loaded prompts', () => {
    const sb = createHermeticSandbox('dealmaker-optout-');
    try {
      const activeBin = path.join(sb.base, 'active-bin');
      makeFakeExecutable(activeBin, 'st');
      makeFakeExecutable(activeBin, 'crew-graph');
      fs.mkdirSync(path.join(sb.cwd, '.crew'), { recursive: true });
      fs.writeFileSync(
        path.join(sb.cwd, '.crew', 'graph.json'),
        JSON.stringify({ schema: 'crew.code-graph.v1', nodes: [], edges: [] }) + '\n',
        'utf8'
      );

      // 1. Explicit disabled policy for both tools (even with binaries + graph present)
      const disabledEnv = {
        ...sb.env,
        PATH: activeBin,
        CREW_SLOPTIMIZE_MODE: 'disabled',
        CREW_GRAPH_NAVIGATION_MODE: 'disabled',
        CREW_SLOPTIMIZE_PROMPT: sb.sloptimizePrompt,
        CREW_GRAPH_NAVIGATION_PROMPT: sb.graphNavPrompt,
      };
      const disabledRuntime = tooling.evaluateToolingRuntime({
        cwd: sb.cwd,
        env: disabledEnv,
        homeDir: sb.homeDir,
      });
      assert.equal(disabledRuntime.sloptimize.active, false);
      assert.equal(disabledRuntime.sloptimize.stPrefix, false);
      assert.equal(disabledRuntime.sloptimize.reason, 'policy_disabled');
      assert.equal(disabledRuntime.sloptimize.promptPath, null);
      assert.equal(tooling.loadToolingPrompt('sloptimize', disabledRuntime), null);
      assert.equal(tooling.formatShellCommand('git status', disabledRuntime), 'git status');

      assert.equal(disabledRuntime.graphNavigation.active, false);
      assert.equal(disabledRuntime.graphNavigation.reason, 'policy_disabled');
      assert.equal(disabledRuntime.graphNavigation.promptPath, null);
      assert.equal(tooling.loadToolingPrompt('graph-navigation', disabledRuntime), null);

      const sessDisabled = sessionStart.buildSessionContext({ session_id: 'optout-1', cwd: sb.cwd }, disabledEnv);
      assert.match(sessDisabled, /st=disabled \(ordinary shell cmds; zero st prefix\)/);
      assert.match(sessDisabled, /graph-nav=disabled/);

      const subDisabled = subagentStart.buildSubagentContext({ session_id: 'optout-1', cwd: sb.cwd }, disabledEnv);
      assert.match(subDisabled, /st=disabled \(ordinary shell cmds; zero st prefix\)/);

      // 2. ST_DISABLED=1 hard opt-out overrides even CREW_SLOPTIMIZE_MODE=enabled
      const stDisabledEnv = {
        ...sb.env,
        PATH: activeBin,
        CREW_SLOPTIMIZE_MODE: 'enabled',
        ST_DISABLED: '1',
        CREW_SLOPTIMIZE_PROMPT: sb.sloptimizePrompt,
        CREW_GRAPH_NAVIGATION_PROMPT: sb.graphNavPrompt,
      };
      const stDisabledRuntime = tooling.evaluateToolingRuntime({
        cwd: sb.cwd,
        env: stDisabledEnv,
        homeDir: sb.homeDir,
      });
      assert.equal(stDisabledRuntime.stDisabledEnv, true);
      assert.equal(stDisabledRuntime.sloptimize.active, false);
      assert.equal(stDisabledRuntime.sloptimize.stPrefix, false);
      assert.equal(stDisabledRuntime.sloptimize.reason, 'st_disabled_env');
      assert.equal(stDisabledRuntime.sloptimize.promptPath, null);
      assert.equal(tooling.loadToolingPrompt('sloptimize', stDisabledRuntime), null);
      assert.equal(tooling.formatShellCommand('npm test', stDisabledRuntime), 'npm test');
      // Graph nav stays unaffected when only ST_DISABLED=1 is set and crew-graph + graph exist
      assert.equal(stDisabledRuntime.graphNavigation.active, true);

      const sessStDisabled = sessionStart.buildSessionContext({ session_id: 'optout-2', cwd: sb.cwd }, stDisabledEnv);
      assert.match(sessStDisabled, /st=disabled \(ordinary shell cmds; zero st prefix\)/);
    } finally {
      sb.cleanup();
    }
  });

  it('(e) prevents eager full-guide prompt bloat and enforces zero hardcoded local user paths across repository text files', () => {
    const promptFiles = [
      'AGENTS.md',
      'skills/dealmaker/SKILL.md',
      'agents/dealmaker.md',
      'agents/dealmaker-reviewer.md',
      'rules/dealmaker.mdc',
      '.github/copilot-instructions.md',
    ];
    const eagerBloatMarkers = [
      '## 2. Tool Routing',
      '## 3. Scope, Verification & Refresh',
      '## 2. Everyday Usage',
      '## 3. Recovery & Inspection',
      'st graph query',
      'st graph path',
      'st search --no-graph',
      'st rustygraphify query',
      'st rustygraphify explain',
      'st rustygraphify path',
      'st rustygraphify scan',
      'st tee --key',
      'st gain --history',
      '--budget 600',
    ];

    for (const rel of promptFiles) {
      const content = readRepoFile(rel);
      for (const marker of eagerBloatMarkers) {
        assert.equal(
          content.includes(marker),
          false,
          `Eager full-guide bloat marker "${marker}" must not appear in ${rel}`
        );
      }
    }

    const localPathRe = /(?:\/Users\/[A-Za-z0-9_-]+|\/home\/[A-Za-z0-9_-]+|[A-Za-z]:\\Users\\[A-Za-z0-9_-]+)/;
    const privateGraphRepoRe = /openasocket\/rustygraphify/i;
    const files = listCommittedTextFiles();
    assert.ok(files.length > 0, 'Expected repository text files');

    for (const rel of files) {
      const full = path.join(REPO_ROOT, rel);
      if (!fs.existsSync(full)) continue;
      const content = fs.readFileSync(full, 'utf8');
      const match = content.match(localPathRe);
      assert.equal(
        match,
        null,
        `Hardcoded local path "${match && match[0]}" detected in ${rel}`
      );
      if (rel !== 'test/graph-navigation.test.js') {
        assert.equal(
          privateGraphRepoRe.test(content),
          false,
          `Private rustygraphify repo reference detected in ${rel}`
        );
      }
    }
  });

  it('(f) enforces Option A solo crew-graph discovery precedence (.crew -> .propellerhead-graph -> rustygraphify-out), schema parsing, and symlink refusal', () => {
    const sb = createHermeticSandbox('dealmaker-crew-graph-precedence-');
    try {
      // 1. Legacy rustygraphify-out/graph.json (read-only fallback with source/target edges)
      fs.mkdirSync(path.join(sb.cwd, 'rustygraphify-out'), { recursive: true });
      fs.writeFileSync(
        path.join(sb.cwd, 'rustygraphify-out', 'graph.json'),
        JSON.stringify({
          nodes: [{ id: 'src/a.js', path: 'src/a.js' }, { id: 'src/b.js', path: 'src/b.js' }],
          edges: [{ source: 'src/a.js', target: 'src/b.js', type: 'imports' }],
        }),
        'utf8'
      );
      const legacyGraph = tooling.readLocalCodeGraph(sb.cwd);
      assert.ok(legacyGraph);
      assert.equal(legacyGraph.rel, 'rustygraphify-out/graph.json');
      assert.equal(legacyGraph.source, 'rustygraphify');
      assert.equal(legacyGraph.nodeCount, 2);
      assert.equal(legacyGraph.edgeCount, 1);
      assert.equal(legacyGraph.edges[0].from, 'src/a.js');
      assert.equal(legacyGraph.edges[0].to, 'src/b.js');

      // 2. .propellerhead-graph/graph.json (propellerhead.code-graph.v1 with nodes[].file & edges[].from/to) wins over rustygraphify-out
      fs.mkdirSync(path.join(sb.cwd, '.propellerhead-graph'), { recursive: true });
      fs.writeFileSync(
        path.join(sb.cwd, '.propellerhead-graph', 'graph.json'),
        JSON.stringify({
          schema: 'propellerhead.code-graph.v1',
          nodes: [
            { id: 'src/auth/session.go', file: 'src/auth/session.go', language: 'go' },
            { id: 'src/billing/invoice.go', file: 'src/billing/invoice.go', language: 'go' },
          ],
          edges: [
            { from: 'src/billing/invoice.go', to: 'src/auth/session.go', relation: 'imports', weight: 2 },
          ],
        }),
        'utf8'
      );
      const pgGraph = tooling.readLocalCodeGraph(sb.cwd);
      assert.ok(pgGraph);
      assert.equal(pgGraph.rel, '.propellerhead-graph/graph.json');
      assert.equal(pgGraph.schema, 'propellerhead.code-graph.v1');
      assert.equal(pgGraph.source, 'propeller-graph');
      assert.equal(pgGraph.nodes[0].file, 'src/auth/session.go');
      assert.equal(pgGraph.edges[0].from, 'src/billing/invoice.go');
      assert.equal(pgGraph.edges[0].to, 'src/auth/session.go');
      assert.equal(pgGraph.edges[0].weight, 2);

      // 3. Canonical .crew/graph.json (crew.code-graph.v1) wins over both legacy stores
      fs.mkdirSync(path.join(sb.cwd, '.crew'), { recursive: true });
      fs.writeFileSync(
        path.join(sb.cwd, '.crew', 'graph.json'),
        JSON.stringify({
          schema: 'crew.code-graph.v1',
          owner: 'dealmaker',
          nodes: [
            { id: 'engine/deal-engine.js', file: 'engine/deal-engine.js', language: 'javascript' },
            { id: 'hooks/tooling.js', file: 'hooks/tooling.js', language: 'javascript' },
          ],
          edges: [
            { from: 'engine/deal-engine.js', to: 'hooks/tooling.js', relation: 'imports', weight: 1 },
          ],
          summary: { nodeCount: 2, edgeCount: 1 },
        }),
        'utf8'
      );
      const crewGraph = tooling.readLocalCodeGraph(sb.cwd);
      assert.ok(crewGraph);
      assert.equal(crewGraph.rel, '.crew/graph.json');
      assert.equal(crewGraph.schema, 'crew.code-graph.v1');
      assert.equal(crewGraph.source, 'crew-graph');
      assert.equal(crewGraph.owner, 'dealmaker');
      assert.equal(crewGraph.summary.nodeCount, 2);

      // Solo persona build command passes --owner dealmaker --respect-owner
      const soloInv = tooling.buildCrewGraphInvocation('build', {
        cwd: sb.cwd,
        env: sb.env,
        homeDir: sb.homeDir,
      });
      assert.equal(soloInv.delegated, false);
      assert.equal(soloInv.canWriteGraph, true);
      assert.equal(soloInv.binary, 'crew-graph');
      assert.deepEqual(soloInv.args, ['build', '--json', '--owner', 'dealmaker', '--respect-owner']);
      assert.equal(soloInv.command, 'crew-graph build --json --owner dealmaker --respect-owner');

      // User-space ~/.local/bin/crew-graph detection works when PATH is empty
      const localBin = path.join(sb.homeDir, '.local', 'bin');
      makeFakeExecutable(localBin, 'crew-graph');
      const localBinRuntime = tooling.evaluateToolingRuntime({
        cwd: sb.cwd,
        env: sb.env,
        homeDir: sb.homeDir,
      });
      assert.ok(localBinRuntime.binaries.crewGraph, 'Expected ~/.local/bin/crew-graph to be detected');
      assert.equal(localBinRuntime.graphNavigation.active, true);

      // Symlinked .crew/graph.json fails closed and falls back cleanly without following the symlink
      const outsideTarget = path.join(sb.base, 'outside-graph.json');
      fs.writeFileSync(outsideTarget, '{"schema":"crew.code-graph.v1","nodes":[]}', 'utf8');
      fs.unlinkSync(path.join(sb.cwd, '.crew', 'graph.json'));
      fs.symlinkSync(outsideTarget, path.join(sb.cwd, '.crew', 'graph.json'));
      const afterSymlink = tooling.detectLocalGraph(sb.cwd);
      assert.ok(afterSymlink);
      assert.equal(afterSymlink.rel, '.propellerhead-graph/graph.json', 'Symlinked .crew/graph.json must be skipped fail-closed');
    } finally {
      sb.cleanup();
    }
  });

  it('(g) yields graph ownership cleanly to CrewFlashMob when $CREW_CONFIG_DIR/graph-owner.json or .crew/graph.json has owner=crew-flashmob (and rejects symlink tampering)', () => {
    const sb = createHermeticSandbox('dealmaker-flashmob-handoff-');
    try {
      const activeBin = path.join(sb.base, 'active-bin');
      makeFakeExecutable(activeBin, 'crew-graph');
      fs.mkdirSync(path.join(sb.cwd, '.crew'), { recursive: true });
      fs.writeFileSync(
        path.join(sb.cwd, '.crew', 'graph.json'),
        JSON.stringify({
          schema: 'crew.code-graph.v1',
          owner: 'dealmaker',
          nodes: [{ id: 'hooks/tooling.js', file: 'hooks/tooling.js', language: 'javascript' }],
          edges: [],
        }),
        'utf8'
      );

      // 1. CrewFlashMob claims global ownership via $CREW_CONFIG_DIR/graph-owner.json
      const ownerPath = path.join(sb.crewDir, 'graph-owner.json');
      fs.writeFileSync(
        ownerPath,
        JSON.stringify({ schemaVersion: 1, owner: 'crew-flashmob', version: '0.5.0' }, null, 2),
        'utf8'
      );

      const ownership = tooling.readGraphOwnership({ cwd: sb.cwd, env: sb.env, homeDir: sb.homeDir });
      assert.equal(ownership.owner, 'crew-flashmob');
      assert.equal(ownership.ownedByFlashmob, true);
      assert.equal(ownership.canWriteGraph, false);
      assert.equal(ownership.ownerSource, 'global_config');
      assert.equal(ownership.recommendedRefreshCommand, 'crew-flashmob graph refresh');

      // Write subcommands delegate to crew-flashmob instead of overwriting .crew/graph.json
      const buildInv = tooling.buildCrewGraphInvocation('build', {
        cwd: sb.cwd,
        env: sb.env,
        homeDir: sb.homeDir,
      });
      assert.equal(buildInv.delegated, true);
      assert.equal(buildInv.canWriteGraph, false);
      assert.equal(buildInv.binary, 'crew-flashmob');
      assert.equal(buildInv.command, 'crew-flashmob graph refresh');
      assert.equal(buildInv.fallbackCommand, 'crew-flashmob graph build');

      // Runtime still reads .crew/graph.json read-only and surfaces FlashMob delegation directive
      const fmRuntime = tooling.evaluateToolingRuntime({
        cwd: sb.cwd,
        env: { ...sb.env, PATH: activeBin },
        homeDir: sb.homeDir,
      });
      assert.equal(fmRuntime.graphNavigation.active, true);
      assert.equal(fmRuntime.graphNavigation.ownedByFlashmob, true);
      assert.equal(fmRuntime.graphNavigation.canWriteGraph, false);
      assert.match(
        tooling.formatToolingDirective(fmRuntime),
        /read-only; owner=crew-flashmob; refresh via crew-flashmob graph refresh/
      );
      const readOnlyGraph = tooling.readLocalCodeGraph(sb.cwd);
      assert.ok(readOnlyGraph && readOnlyGraph.ok === true);

      // 2. Repo-level owner="crew-flashmob" in .crew/graph.json also triggers deferral without global file
      fs.unlinkSync(ownerPath);
      fs.writeFileSync(
        path.join(sb.cwd, '.crew', 'graph.json'),
        JSON.stringify({ schema: 'crew.code-graph.v1', owner: 'crew-flashmob', nodes: [], edges: [] }),
        'utf8'
      );
      const repoOwnership = tooling.readGraphOwnership({ cwd: sb.cwd, env: sb.env, homeDir: sb.homeDir });
      assert.equal(repoOwnership.ownedByFlashmob, true);
      assert.equal(repoOwnership.canWriteGraph, false);
      assert.equal(repoOwnership.ownerSource, 'repo_graph');

      // 3. Symlinked graph-owner.json fails closed
      const outsideOwner = path.join(sb.base, 'outside-owner.json');
      fs.writeFileSync(outsideOwner, JSON.stringify({ schemaVersion: 1, owner: 'crew-flashmob' }), 'utf8');
      fs.symlinkSync(outsideOwner, ownerPath);
      assert.throws(
        () => tooling.readGlobalGraphOwner({ env: sb.env, homeDir: sb.homeDir }),
        /symlink/i
      );
      const symOwnership = tooling.readGraphOwnership({ cwd: sb.cwd, env: sb.env, homeDir: sb.homeDir });
      assert.equal(symOwnership.symlinkRejected, true);
      assert.equal(symOwnership.canWriteGraph, false);
    } finally {
      sb.cleanup();
    }
  });

  it('protects /.crew/graph.json, /.propellerhead-graph/, /rustygraphify-out/, and .sloptimize/ in .gitignore', () => {
    const gitignore = readRepoFile('.gitignore');
    const lines = gitignore.split(/\r?\n/).map((line) => line.trim());

    assert.ok(lines.includes('/.crew/graph.json'), '.gitignore must contain /.crew/graph.json');
    assert.ok(lines.includes('/.propellerhead-graph/'), '.gitignore must contain /.propellerhead-graph/');
    assert.ok(lines.includes('/rustygraphify-out/'), '.gitignore must contain /rustygraphify-out/');
    assert.ok(lines.includes('.sloptimize/'), '.gitignore must contain .sloptimize/');

    for (const relTarget of ['.crew/graph.json', '.propellerhead-graph/graph.json', 'rustygraphify-out/graph.json']) {
      const checkIgnore = spawnSync(
        'git',
        ['check-ignore', '--no-index', relTarget],
        {
          cwd: REPO_ROOT,
          encoding: 'utf8',
          shell: false,
        }
      );
      assert.equal(
        checkIgnore.status,
        0,
        `Expected git check-ignore to match ${relTarget} (stderr: ${checkIgnore.stderr})`
      );
      assert.equal(checkIgnore.stdout.trim(), relTarget);
    }
  });
});
