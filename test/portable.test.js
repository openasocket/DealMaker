'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..');

const SHARED_PITCH =
  'B2B ICP targeting, warm and hyper-personalized outreach, discovery prep, objection playbooks, and proposal decks — grounded in shipped reality and explicit outbound confirmation.';

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ICO_MAGIC = Buffer.from([0x00, 0x00, 0x01, 0x00]);

const REQUIRED_FILES = [
  // Top-level docs & metadata
  'AGENTS.md',
  'README.md',
  'SPEC.md',
  'CREW_PROTOCOL.md',
  'LICENSE',
  'package.json',
  'crew-persona.json',
  'favicon.ico',
  // 8-harness manifests & adapters
  'plugin.json',
  'gemini-extension.json',
  '.claude-plugin/plugin.json',
  '.claude-plugin/marketplace.json',
  '.codex-plugin/plugin.json',
  '.github/plugin/plugin.json',
  '.github/copilot-instructions.md',
  '.grok-plugin/marketplace.json',
  'pi-extension/package.json',
  'pi-extension/index.js',
  '.opencode/plugins/dealmaker.mjs',
  // Hooks
  'hooks/claude-hooks.json',
  'hooks/ensemble.js',
  'hooks/lib.js',
  'hooks/memory.js',
  'hooks/ledger.js',
  'hooks/guard.js',
  'hooks/prompt.js',
  'hooks/session-start.js',
  'hooks/subagent-start.js',
  // All 7 skills
  'skills/dealmaker/SKILL.md',
  'skills/dealmaker-icp/SKILL.md',
  'skills/dealmaker-outreach/SKILL.md',
  'skills/dealmaker-discovery/SKILL.md',
  'skills/dealmaker-proposal/SKILL.md',
  'skills/dealmaker-pipeline/SKILL.md',
  'skills/dealmaker-memory/SKILL.md',
  // 2 native subagents
  'agents/dealmaker.md',
  'agents/dealmaker-reviewer.md',
  // Crew Universe & Crew Spark manifests
  '.crew/universe-links.json',
  '.crew/sparks.example.yaml',
  // Scripts
  'scripts/install-all.js',
  'scripts/build-assets.js',
];

const REQUIRED_SVGS = [
  'assets/logo.svg',
  'assets/logo-dark.svg',
  'assets/hero.svg',
  'assets/hero-dark.svg',
  'assets/quinn.svg',
  'assets/quinn-dark.svg',
  'assets/quincy.svg',
  'assets/quincy-dark.svg',
  'assets/badge.svg',
  'assets/badge-dark.svg',
  'assets/badge-quincy.svg',
  'assets/badge-quincy-dark.svg',
  'assets/seal.svg',
  'assets/seal-dark.svg',
  'assets/seal-quincy.svg',
  'assets/seal-quincy-dark.svg',
];

const REQUIRED_PNGS = [
  'assets/logo.png',
  'assets/logo-dark.png',
  'assets/hero.png',
  'assets/hero-dark.png',
  'assets/quinn.png',
  'assets/quinn-dark.png',
  'assets/quincy.png',
  'assets/quincy-dark.png',
  'assets/badge.png',
  'assets/badge-dark.png',
  'assets/badge-quincy.png',
  'assets/badge-quincy-dark.png',
  'assets/seal.png',
  'assets/seal-dark.png',
  'assets/seal-quincy.png',
  'assets/seal-quincy-dark.png',
  'assets/icons/favicon-16x16.png',
  'assets/icons/favicon-32x32.png',
  'assets/icons/favicon-48x48.png',
  'assets/icons/apple-touch-icon.png',
  'assets/icons/icon-192.png',
  'assets/icons/icon-512.png',
  'assets/icons/icon-1024.png',
  'assets/icons/quinn-icon-512.png',
  'assets/icons/quincy-icon-512.png',
];

const REQUIRED_ICOS = [
  'favicon.ico',
  'assets/favicon.ico',
  'assets/icons/quincy-favicon.ico',
];

function readRepoFile(relPath) {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

function readRepoJson(relPath) {
  return JSON.parse(readRepoFile(relPath));
}

function listTrackedFiles() {
  const res = spawnSync('git', ['ls-files'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    shell: false,
  });
  if (res.status === 0 && res.stdout.trim()) {
    return res.stdout.trim().split(/\r?\n/).filter(Boolean);
  }
  // Fallback recursive walk when git metadata is unavailable
  const out = [];
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === '.git' || ent.name === 'node_modules') continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else out.push(path.relative(REPO_ROOT, full).replace(/\\/g, '/'));
    }
  };
  walk(REPO_ROOT);
  return out;
}

describe('DealMaker Portable Repository, Manifest Parity, Assets & Hygiene (test/portable.test.js)', () => {
  it('contains the complete repository layout matching SPEC.md and zero external dependencies', () => {
    for (const rel of REQUIRED_FILES) {
      assert.ok(fs.existsSync(path.join(REPO_ROOT, rel)), `Missing required repository file: ${rel}`);
    }
    const pkg = readRepoJson('package.json');
    assert.equal(pkg.name, 'dealmaker');
    assert.equal(pkg.dependencies, undefined);
    assert.equal(pkg.devDependencies, undefined);

    const links = readRepoJson('.crew/universe-links.json');
    assert.equal(links.schemaVersion, 1);
    assert.equal(links.projectSlug, 'dealmaker');

    const sparks = readRepoFile('.crew/sparks.example.yaml');
    assert.match(sparks, /alwaysConfirmActions/);
    assert.match(sparks, /ExternalMessage/);
  });

  it('vendors valid Dual Adaptive PNG, SVG, and ICO visual brand assets for quinn and quincy', () => {
    for (const rel of REQUIRED_SVGS) {
      const full = path.join(REPO_ROOT, rel);
      assert.ok(fs.existsSync(full), `Missing SVG asset: ${rel}`);
      const content = fs.readFileSync(full, 'utf8');
      assert.ok(content.includes('<svg') && content.includes('</svg>'), `Invalid SVG markup: ${rel}`);
    }

    for (const rel of REQUIRED_PNGS) {
      const full = path.join(REPO_ROOT, rel);
      assert.ok(fs.existsSync(full), `Missing PNG asset: ${rel}`);
      const buf = fs.readFileSync(full);
      assert.ok(buf.length >= 24, `PNG too small: ${rel}`);
      assert.deepEqual(buf.subarray(0, 8), PNG_MAGIC, `Invalid PNG magic bytes in ${rel}`);
    }

    for (const rel of REQUIRED_ICOS) {
      const full = path.join(REPO_ROOT, rel);
      assert.ok(fs.existsSync(full), `Missing ICO asset: ${rel}`);
      const buf = fs.readFileSync(full);
      assert.ok(buf.length >= 22, `ICO too small: ${rel}`);
      assert.deepEqual(buf.subarray(0, 4), ICO_MAGIC, `Invalid ICO header bytes in ${rel}`);
    }

    assert.deepEqual(
      fs.readFileSync(path.join(REPO_ROOT, 'favicon.ico')),
      fs.readFileSync(path.join(REPO_ROOT, 'assets/favicon.ico')),
      'Root favicon.ico must match assets/favicon.ico byte-for-byte'
    );
  });

  it('obeys the split-hook harness contract strictly', () => {
    assert.equal(
      fs.existsSync(path.join(REPO_ROOT, 'hooks', 'hooks.json')),
      false,
      'hooks/hooks.json MUST NOT exist'
    );
    assert.equal(
      fs.existsSync(path.join(REPO_ROOT, 'hooks', 'claude-hooks.json')),
      true,
      'hooks/claude-hooks.json MUST exist'
    );

    const claudeHooks = readRepoJson('hooks/claude-hooks.json');
    assert.ok(claudeHooks.hooks.SessionStart);
    assert.ok(claudeHooks.hooks.SubagentStart);
    assert.ok(claudeHooks.hooks.UserPromptSubmit);
    assert.ok(claudeHooks.hooks.PreToolUse);

    const claudePlugin = readRepoJson('.claude-plugin/plugin.json');
    const codexPlugin = readRepoJson('.codex-plugin/plugin.json');
    const rootPlugin = readRepoJson('plugin.json');
    const grokMarketplace = readRepoJson('.grok-plugin/marketplace.json');
    const copilotPlugin = readRepoJson('.github/plugin/plugin.json');
    const geminiExt = readRepoJson('gemini-extension.json');
    const pkg = readRepoJson('package.json');

    assert.equal(fs.existsSync(path.join(REPO_ROOT, 'skills', 'plugin.json')), false, 'stray skills/plugin.json MUST NOT exist');
    assert.deepEqual(claudePlugin.hooks, ['./hooks/claude-hooks.json']);
    assert.equal(Object.prototype.hasOwnProperty.call(codexPlugin, 'hooks'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(rootPlugin, 'hooks'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(copilotPlugin, 'hooks'), false);
    assert.equal(rootPlugin.version, pkg.version);
    assert.equal(rootPlugin.skills, './skills');
    assert.equal(rootPlugin.agents, './agents');
    assert.equal(grokMarketplace.plugins[0].source, './');
    assert.equal(geminiExt.contextFileName, 'AGENTS.md');
  });

  it('maintains byte-for-byte AGENTS.md === skills/dealmaker/SKILL.md body (<= 110 lines) with verbatim rules and zero forbidden terms', () => {
    const agentsText = readRepoFile('AGENTS.md');
    const skillRaw = readRepoFile('skills/dealmaker/SKILL.md');
    const fmMatch = skillRaw.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n+/);
    assert.ok(fmMatch, 'skills/dealmaker/SKILL.md must begin with YAML frontmatter');

    const skillBody = skillRaw.slice(fmMatch[0].length);
    assert.equal(skillBody, agentsText, 'skills/dealmaker/SKILL.md body must equal AGENTS.md byte-for-byte');

    const lineCount = agentsText.split('\n').length;
    assert.ok(lineCount <= 110, `AGENTS.md line count (${lineCount}) must be <= 110`);

    const requiredTerms = [
      'ICP-Qualified',
      'Value-Not-Spam',
      'Pipeline-Truth',
      'ExternalMessage',
      '[CREW-PUSHBACK',
      '[CREW-SYNC]',
      '[DEALMAKER-DEAL]',
      'Grounded Candor (Anti-Sycophancy)',
      'Crew Spark',
      '$CREW_CONFIG_DIR',
    ];
    for (const term of requiredTerms) {
      assert.ok(agentsText.includes(term), `AGENTS.md missing required verbatim term: ${term}`);
    }

    const forbiddenTerms = ['CLAUDE_' + 'PLUGIN_ROOT', 'hook' + 'SpecificOutput'];
    const skillFiles = [
      'AGENTS.md',
      'skills/dealmaker/SKILL.md',
      'skills/dealmaker-icp/SKILL.md',
      'skills/dealmaker-outreach/SKILL.md',
      'skills/dealmaker-discovery/SKILL.md',
      'skills/dealmaker-proposal/SKILL.md',
      'skills/dealmaker-pipeline/SKILL.md',
      'skills/dealmaker-memory/SKILL.md',
    ];
    for (const rel of skillFiles) {
      const text = readRepoFile(rel);
      if (rel.startsWith('skills/')) {
        assert.match(text, /^---\r?\n[\s\S]*?\r?\n---\r?\n/, `Missing YAML frontmatter in ${rel}`);
      }
      for (const term of forbiddenTerms) {
        assert.equal(text.includes(term), false, `Forbidden term "${term}" found in ${rel}`);
      }
    }
  });

  it('enforces shared description pitch parity across all 10 manifests and README.md', () => {
    assert.equal(readRepoJson('package.json').description, SHARED_PITCH);
    assert.equal(readRepoJson('plugin.json').description, SHARED_PITCH);
    assert.equal(readRepoJson('gemini-extension.json').description, SHARED_PITCH);
    assert.equal(readRepoJson('.claude-plugin/plugin.json').description, SHARED_PITCH);
    const claudeMkt = readRepoJson('.claude-plugin/marketplace.json');
    assert.equal(claudeMkt.description, SHARED_PITCH);
    assert.equal(claudeMkt.plugins[0].description, SHARED_PITCH);
    assert.equal(readRepoJson('.codex-plugin/plugin.json').description, SHARED_PITCH);
    assert.equal(readRepoJson('.github/plugin/plugin.json').description, SHARED_PITCH);
    assert.equal(readRepoJson('.grok-plugin/marketplace.json').plugins[0].description, SHARED_PITCH);
    assert.equal(readRepoJson('pi-extension/package.json').description, SHARED_PITCH);

    const readme = readRepoFile('README.md');
    assert.ok(readme.includes(SHARED_PITCH), 'README.md must include the exact shared description pitch');
  });

  it('contains zero legacy cue branding across tracked sources/docs and zero local filesystem paths across tracked text files', () => {
    const legacyBrand = `${'Crew'} ${'Cue'}`.toLowerCase();
    const localPathRe = /(?:\/Users\/[A-Za-z0-9_-]+|\/home\/[A-Za-z0-9_-]+|[A-Za-z]:\\Users\\[A-Za-z0-9_-]+)/;
    const textExtRe = /\.(?:md|js|mjs|cjs|json|yaml|yml|txt|svg)$/i;

    const tracked = listTrackedFiles();
    assert.ok(tracked.length > 0, 'Expected tracked repository files');

    for (const rel of tracked) {
      if (!textExtRe.test(rel) && rel !== 'LICENSE') continue;
      const full = path.join(REPO_ROOT, rel);
      if (!fs.existsSync(full)) continue;
      const content = fs.readFileSync(full, 'utf8');

      // Check zero legacy branding across all tracked sources, manifests, hooks, skills, agents, and docs
      if (!rel.startsWith('.maestro/playbooks/')) {
        assert.equal(
          content.toLowerCase().includes(legacyBrand),
          false,
          `Legacy branding detected in tracked file: ${rel}`
        );
      }

      // Check zero concrete local user/workspace filesystem paths across all tracked text files
      const pathMatch = content.match(localPathRe);
      assert.equal(
        pathMatch,
        null,
        `Local filesystem path "${pathMatch && pathMatch[0]}" detected in tracked file: ${rel}`
      );
    }
  });

  it('runs scripts/install-all.js --dry-run --json cleanly with exit 0 and all 8 harnesses', () => {
    const res = spawnSync(
      process.execPath,
      [path.join(REPO_ROOT, 'scripts', 'install-all.js'), '--dry-run', '--json'],
      {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        shell: false,
      }
    );
    assert.equal(res.status, 0, `Expected exit 0, got ${res.status}: ${res.stderr}`);
    assert.equal(res.stderr, '', `Expected zero stderr warnings, got: ${res.stderr}`);
    const parsed = JSON.parse(res.stdout);
    assert.equal(parsed.dryRun, true);
    assert.equal(parsed.shell, false);
    assert.equal(parsed.summary.totalHarnesses, 9);
    assert.deepEqual(
      parsed.harnesses.map((h) => h.id),
      ['claude', 'codex', 'grok', 'antigravity', 'gemini', 'copilot', 'pi', 'opencode', 'cursor']
    );
    assert.ok(parsed.registry, 'Expected dry-run JSON report to include Crew Presence Registry metadata');
    assert.equal(parsed.registry.status, 'would-register');
    assert.equal(parsed.registry.id, 'dealmaker');
    assert.equal(parsed.registry.storeFile, '.dealmaker.json');
    assert.ok(
      parsed.registry.descriptorPath.replace(/\\/g, '/').endsWith('/registry/personas/dealmaker.json')
    );
  });

  it('ships repo-root crew-persona.json matching §4.5 locked schema, package version, and actual skills/ directories', () => {
    const pkg = readRepoJson('package.json');
    const manifest = readRepoJson('crew-persona.json');
    const skillDirs = fs
      .readdirSync(path.join(REPO_ROOT, 'skills'), { withFileTypes: true })
      .filter((ent) => ent.isDirectory())
      .map((ent) => ent.name)
      .sort();

    assert.equal(manifest.schemaVersion, 1);
    assert.equal(manifest.id, 'dealmaker');
    assert.equal(manifest.handle, 'DealMaker');
    assert.equal(manifest.version, pkg.version);
    assert.equal(manifest.kind, 'universal');
    assert.equal(manifest.squad, 'growth');
    assert.equal(manifest.pipelinePriority, 130);
    assert.equal(manifest.storeFile, '.dealmaker.json');
    assert.equal(manifest.wireEnvelope, '[DEALMAKER-PROPOSAL]');
    assert.deepEqual(manifest.alterEgos, [
      { id: 'quincy', name: 'Quota Quincy' },
      { id: 'quinn', name: 'Quota Quinn' },
    ]);
    assert.equal(manifest.themePosture, 'dual-adaptive');
    assert.deepEqual(manifest.gates, ['ICP-Qualified', 'Value-Not-Spam', 'Pipeline-Truth']);
    assert.equal(
      manifest.pushbackDomain,
      'Unqualified spray-and-pray outreach, hallucinated pipeline projections, unverified SLA/roadmap commitments'
    );
    assert.deepEqual([...manifest.skills].sort(), skillDirs);
    assert.equal(manifest.memoryNamespace, 'memory/agents/dealmaker');
    assert.equal(manifest.enclaveAware, true);
    assert.equal(manifest.installerScript, 'scripts/install-all.js');
  });
});
