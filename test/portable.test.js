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
  'INSTALL.md',
  'SPEC.md',
  'CREW_PROTOCOL.md',
  'LICENSE',
  'package.json',
  'crew-persona.json',
  'favicon.ico',
  // CI workflow
  '.github/workflows/ci.yml',
  // Shared libraries
  'lib/auto-update.js',
  'lib/fs-safe.js',
  // 9-harness manifests & adapters
  'plugin.json',
  'gemini-extension.json',
  '.claude-plugin/plugin.json',
  '.claude-plugin/marketplace.json',
  '.codex-plugin/plugin.json',
  '.cursor-plugin/plugin.json',
  '.cursor-plugin/marketplace.json',
  'rules/dealmaker.mdc',
  '.github/plugin/plugin.json',
  '.github/copilot-instructions.md',
  '.grok-plugin/marketplace.json',
  'pi-extension/package.json',
  'pi-extension/index.js',
  '.opencode/plugins/dealmaker.mjs',
  // Hooks
  'hooks/claude-hooks.json',
  'hooks/cursor-hooks.json',
  'hooks/cursor-adapter.js',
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
  // Deterministic local engine & read-only connector templates
  'engine/evidence-loader.js',
  'engine/deal-engine.js',
  'engine/gate-auditors.js',
  'engine/datasets.js',
  'engine/connectors.js',
  'engine/toon-format.js',
  'connectors/templates.json',
  // Scripts
  'scripts/antigravity-mode.js',
  'scripts/codex-config.js',
  'scripts/cursor-sync.js',
  'scripts/install-all.js',
  'scripts/install-tools.js',
  'scripts/build-assets.js',
];

const REQUIRED_SVGS = [
  'assets/logo.svg',
  'assets/logo-dark.svg',
  'assets/hero.svg',
  'assets/hero-dark.svg',
  'assets/quincy.svg',
  'assets/quincy-dark.svg',
  'assets/quinn.svg',
  'assets/quinn-dark.svg',
  'assets/badge.svg',
  'assets/badge-dark.svg',
  'assets/badge-quincy.svg',
  'assets/badge-quincy-dark.svg',
  'assets/badge-quinn.svg',
  'assets/badge-quinn-dark.svg',
  'assets/seal.svg',
  'assets/seal-light.svg',
  'assets/seal-dark.svg',
  'assets/seal-quincy.svg',
  'assets/seal-quincy-light.svg',
  'assets/seal-quincy-dark.svg',
  'assets/seal-quinn.svg',
  'assets/seal-quinn-light.svg',
  'assets/seal-quinn-dark.svg',
];

const REQUIRED_PNGS = [
  'assets/logo.png',
  'assets/logo-dark.png',
  'assets/hero.png',
  'assets/hero-dark.png',
  'assets/quincy.png',
  'assets/quincy-dark.png',
  'assets/quinn.png',
  'assets/quinn-dark.png',
  'assets/badge.png',
  'assets/badge-dark.png',
  'assets/badge-quincy.png',
  'assets/badge-quincy-dark.png',
  'assets/badge-quinn.png',
  'assets/badge-quinn-dark.png',
  'assets/seal.png',
  'assets/seal-light.png',
  'assets/seal-dark.png',
  'assets/seal-quincy.png',
  'assets/seal-quincy-light.png',
  'assets/seal-quincy-dark.png',
  'assets/seal-quinn.png',
  'assets/seal-quinn-light.png',
  'assets/seal-quinn-dark.png',
  'assets/icons/favicon-16x16.png',
  'assets/icons/favicon-32x32.png',
  'assets/icons/favicon-48x48.png',
  'assets/icons/apple-touch-icon.png',
  'assets/icons/icon-192.png',
  'assets/icons/icon-512.png',
  'assets/icons/icon-1024.png',
  'assets/icons/quincy-icon-512.png',
  'assets/icons/quinn-icon-512.png',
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

  it('vendors valid Dual Adaptive PNG, SVG, and ICO visual brand assets with Quincy default and Quinn alter-ego', () => {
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
    assert.deepEqual(
      fs.readFileSync(path.join(REPO_ROOT, 'assets/logo.png')),
      fs.readFileSync(path.join(REPO_ROOT, 'assets/quincy.png')),
      'Default assets/logo.png must match assets/quincy.png byte-for-byte'
    );
    assert.deepEqual(
      fs.readFileSync(path.join(REPO_ROOT, 'assets/logo-dark.png')),
      fs.readFileSync(path.join(REPO_ROOT, 'assets/quincy-dark.png')),
      'Default assets/logo-dark.png must match assets/quincy-dark.png byte-for-byte'
    );
    assert.deepEqual(
      fs.readFileSync(path.join(REPO_ROOT, 'assets/badge.png')),
      fs.readFileSync(path.join(REPO_ROOT, 'assets/badge-quincy.png')),
      'Default assets/badge.png must match assets/badge-quincy.png byte-for-byte'
    );
    assert.deepEqual(
      fs.readFileSync(path.join(REPO_ROOT, 'assets/badge-dark.png')),
      fs.readFileSync(path.join(REPO_ROOT, 'assets/badge-quincy-dark.png')),
      'Default assets/badge-dark.png must match assets/badge-quincy-dark.png byte-for-byte'
    );
    assert.deepEqual(
      fs.readFileSync(path.join(REPO_ROOT, 'assets/seal.png')),
      fs.readFileSync(path.join(REPO_ROOT, 'assets/seal-light.png')),
      'Light-identity default assets/seal.png must match assets/seal-light.png byte-for-byte'
    );
    assert.deepEqual(
      fs.readFileSync(path.join(REPO_ROOT, 'assets/seal.png')),
      fs.readFileSync(path.join(REPO_ROOT, 'assets/seal-quincy.png')),
      'Default assets/seal.png must match assets/seal-quincy.png byte-for-byte'
    );
    assert.deepEqual(
      fs.readFileSync(path.join(REPO_ROOT, 'assets/seal-quincy.png')),
      fs.readFileSync(path.join(REPO_ROOT, 'assets/seal-quincy-light.png')),
      'assets/seal-quincy.png must match assets/seal-quincy-light.png byte-for-byte'
    );
    assert.deepEqual(
      fs.readFileSync(path.join(REPO_ROOT, 'assets/seal-dark.png')),
      fs.readFileSync(path.join(REPO_ROOT, 'assets/seal-quincy-dark.png')),
      'Default assets/seal-dark.png must match assets/seal-quincy-dark.png byte-for-byte'
    );
    assert.deepEqual(
      fs.readFileSync(path.join(REPO_ROOT, 'assets/seal-quinn.png')),
      fs.readFileSync(path.join(REPO_ROOT, 'assets/seal-quinn-light.png')),
      'assets/seal-quinn.png must match assets/seal-quinn-light.png byte-for-byte'
    );
    assert.equal(readRepoFile('assets/seal.svg'), readRepoFile('assets/seal-light.svg'));
    assert.equal(readRepoFile('assets/seal.svg'), readRepoFile('assets/seal-quincy.svg'));
    assert.equal(readRepoFile('assets/seal-quincy.svg'), readRepoFile('assets/seal-quincy-light.svg'));
    assert.equal(readRepoFile('assets/seal-dark.svg'), readRepoFile('assets/seal-quincy-dark.svg'));
    assert.equal(readRepoFile('assets/seal-quinn.svg'), readRepoFile('assets/seal-quinn-light.svg'));

    // Canonical 512x512 serrated tax-stamp medallion invariants + exact PNG/SVG parity
    const { decodePng } = require(path.join(REPO_ROOT, 'scripts', 'build-assets.js'));
    const sealBases = [
      ['assets/seal', 'light'],
      ['assets/seal-light', 'light'],
      ['assets/seal-dark', 'dark'],
      ['assets/seal-quincy', 'light'],
      ['assets/seal-quincy-light', 'light'],
      ['assets/seal-quincy-dark', 'dark'],
      ['assets/seal-quinn', 'light'],
      ['assets/seal-quinn-light', 'light'],
      ['assets/seal-quinn-dark', 'dark'],
    ];
    for (const [base, expectedTheme] of sealBases) {
      const pngBuf = fs.readFileSync(path.join(REPO_ROOT, `${base}.png`));
      const decoded = decodePng(pngBuf);
      assert.equal(decoded.width, 512, `${base}.png width must be 512`);
      assert.equal(decoded.height, 512, `${base}.png height must be 512`);

      // Transparent outer corners outside the serrated tax-stamp teeth
      for (const [cx, cy] of [
        [0, 0],
        [511, 0],
        [0, 511],
        [511, 511],
      ]) {
        const idx = (cy * 512 + cx) * 4;
        assert.equal(decoded.data[idx + 3], 0, `${base}.png corner (${cx},${cy}) must be transparent`);
      }

      // Medallion centerpiece backdrop polarity (warm parchment light vs rich dark surface)
      const surfIdx = (256 * 512 + 130) * 4;
      const surfLum = (decoded.data[surfIdx] + decoded.data[surfIdx + 1] + decoded.data[surfIdx + 2]) / 3;
      if (expectedTheme === 'light') {
        assert.ok(surfLum > 220, `${base}.png light medallion surface expected bright parchment, got lum=${surfLum}`);
      } else {
        assert.ok(surfLum < 45, `${base}.png dark medallion surface expected rich dark surface, got lum=${surfLum}`);
      }

      // Exact PNG/SVG parity
      const svgText = readRepoFile(`${base}.svg`);
      assert.ok(svgText.includes('viewBox="0 0 512 512"'), `${base}.svg must have viewBox="0 0 512 512"`);
      assert.ok(svgText.includes('width="512"'), `${base}.svg must have width="512"`);
      assert.ok(svgText.includes('height="512"'), `${base}.svg must have height="512"`);
      const expectedUri = `data:image/png;base64,${pngBuf.toString('base64')}`;
      assert.ok(svgText.includes(expectedUri), `${base}.svg must wrap exact lossless ${base}.png data URI`);
    }

    assert.ok(readRepoFile('assets/logo.svg').includes('QUOTA QUINCY'));
    assert.ok(readRepoFile('assets/hero.svg').includes('Quota Quincy'));
    assert.ok(readRepoFile('assets/badge.svg').includes('QUOTA QUINCY'));
    assert.ok(readRepoFile('assets/seal.svg').includes('QUOTA QUINCY'));
    assert.ok(readRepoFile('assets/badge-quinn.svg').includes('QUOTA QUINN'));
    assert.ok(readRepoFile('assets/seal-quinn.svg').includes('QUOTA QUINN'));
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

  it('enforces shared description pitch and version parity across all manifests (including Cursor) and README.md', () => {
    const pkg = readRepoJson('package.json');
    assert.equal(pkg.description, SHARED_PITCH);

    const rootPlugin = readRepoJson('plugin.json');
    assert.equal(rootPlugin.description, SHARED_PITCH);
    assert.equal(rootPlugin.version, pkg.version);

    const geminiExt = readRepoJson('gemini-extension.json');
    assert.equal(geminiExt.description, SHARED_PITCH);
    assert.equal(geminiExt.version, pkg.version);

    const claudePlugin = readRepoJson('.claude-plugin/plugin.json');
    assert.equal(claudePlugin.description, SHARED_PITCH);
    assert.equal(claudePlugin.version, pkg.version);

    const claudeMkt = readRepoJson('.claude-plugin/marketplace.json');
    assert.equal(claudeMkt.description, SHARED_PITCH);
    assert.equal(claudeMkt.plugins[0].description, SHARED_PITCH);

    const codexPlugin = readRepoJson('.codex-plugin/plugin.json');
    assert.equal(codexPlugin.description, SHARED_PITCH);
    assert.equal(codexPlugin.version, pkg.version);

    const copilotPlugin = readRepoJson('.github/plugin/plugin.json');
    assert.equal(copilotPlugin.description, SHARED_PITCH);
    assert.equal(copilotPlugin.version, pkg.version);

    assert.equal(readRepoJson('.grok-plugin/marketplace.json').plugins[0].description, SHARED_PITCH);
    assert.equal(readRepoJson('pi-extension/package.json').description, SHARED_PITCH);

    const cursorPlugin = readRepoJson('.cursor-plugin/plugin.json');
    assert.equal(cursorPlugin.description, SHARED_PITCH);
    assert.equal(cursorPlugin.version, pkg.version);

    const cursorMkt = readRepoJson('.cursor-plugin/marketplace.json');
    assert.equal(cursorMkt.metadata.description, SHARED_PITCH);
    assert.equal(cursorMkt.metadata.version, pkg.version);
    assert.equal(cursorMkt.plugins[0].description, SHARED_PITCH);

    const crewPersona = readRepoJson('crew-persona.json');
    assert.equal(crewPersona.version, pkg.version);

    const installSrc = readRepoFile('scripts/install-all.js');
    assert.ok(
      installSrc.includes(`return '${pkg.version}';`),
      `scripts/install-all.js fallback version must match package.json (${pkg.version})`
    );

    const spec = readRepoFile('SPEC.md');
    assert.ok(
      spec.includes(`"version": "${pkg.version}"`),
      `SPEC.md must reference package.json version (${pkg.version})`
    );

    const readme = readRepoFile('README.md');
    assert.ok(readme.includes(SHARED_PITCH), 'README.md must include the exact shared description pitch');
    assert.ok(
      readme.includes(`version-v${pkg.version}%20`),
      `README.md version badge must match package.json (${pkg.version})`
    );
  });

  it('enforces XML well-formedness, cross-platform monospace fallbacks, and XML escaping across all assets/*.svg', () => {
    const { escapeXml, assertValidSvgXml, MONO_FONT } = require(
      path.join(REPO_ROOT, 'scripts', 'build-assets.js')
    );

    assert.equal(
      escapeXml(`<tag attr="a&b" note='x>y'>`),
      '&lt;tag attr=&quot;a&amp;b&quot; note=&apos;x&gt;y&apos;&gt;'
    );
    assert.ok(MONO_FONT.includes('Consolas'));
    assert.ok(MONO_FONT.includes('Liberation Mono'));
    assert.ok(MONO_FONT.includes('DejaVu Sans Mono'));

    // Unit-test hostile XML rejections
    assert.throws(
      () => assertValidSvgXml('<svg><text>Sales & Revenue</text></svg>', 'bad-amp-text'),
      /unescaped '&'/
    );
    assert.throws(
      () => assertValidSvgXml('<svg aria-label="Sales & Revenue"></svg>', 'bad-amp-attr'),
      /unescaped '&'/
    );
    assert.throws(
      () => assertValidSvgXml('<svg><text>&nbsp;</text></svg>', 'bad-entity'),
      /unescaped '&'/
    );
    assert.throws(
      () => assertValidSvgXml('<svg><text>a < b</text></svg>', 'bad-lt-text'),
      /invalid tag name/
    );
    assert.throws(
      () => assertValidSvgXml('<svg aria-label="a < b"></svg>', 'bad-lt-attr'),
      /unescaped '<'/
    );
    assert.throws(
      () => assertValidSvgXml('<svg><!-- bad -- comment --></svg>', 'bad-comment'),
      /illegal '--' inside XML comment/
    );
    assert.throws(
      () => assertValidSvgXml('<svg><!-- trailing hyphen ---></svg>', 'bad-comment-end'),
      /illegal '--' inside XML comment/
    );
    assert.throws(
      () => assertValidSvgXml('<svg><g><rect/></svg>', 'unbalanced'),
      /mismatched closing tag/
    );
    assert.equal(
      assertValidSvgXml('<svg><!-- clean comment --><text>A &amp; B &lt; C &#x2726;</text></svg>', 'good'),
      true
    );

    // Dynamically enumerate every assets/*.svg file on disk
    const svgFiles = fs
      .readdirSync(path.join(REPO_ROOT, 'assets'))
      .filter((name) => name.endsWith('.svg'))
      .sort()
      .map((name) => `assets/${name}`);

    assert.ok(
      svgFiles.length >= REQUIRED_SVGS.length,
      `Expected at least ${REQUIRED_SVGS.length} SVGs in assets/, found ${svgFiles.length}`
    );
    for (const reqSvg of REQUIRED_SVGS) {
      assert.ok(svgFiles.includes(reqSvg), `Missing required SVG in assets/: ${reqSvg}`);
    }

    for (const rel of svgFiles) {
      const content = readRepoFile(rel);
      assert.equal(assertValidSvgXml(content, rel), true, `XML validation failed for ${rel}`);
      if (content.includes('<text')) {
        assert.ok(content.includes('Consolas'), `${rel} missing Windows Consolas monospace fallback`);
        assert.ok(content.includes('Liberation Mono'), `${rel} missing Linux Liberation Mono fallback`);
        assert.ok(content.includes('DejaVu Sans Mono'), `${rel} missing Linux DejaVu Sans Mono fallback`);
      } else {
        assert.ok(
          content.includes('<image href="data:image/png;base64,'),
          `${rel} without <text> must embed a lossless PNG <image>`
        );
      }
    }
  });

  it('ships a tight package.json files allowlist, complete 9-harness INSTALL.md, .gitignore flashmob entry, and read-only CI workflow', () => {
    const pkg = readRepoJson('package.json');
    assert.ok(Array.isArray(pkg.files) && pkg.files.length > 0, 'package.json must define a files allowlist');
    assert.ok(pkg.files.includes('lib/'), 'package.json files must include lib/');
    assert.ok(pkg.files.includes('INSTALL.md'), 'package.json files must include INSTALL.md');
    assert.ok(pkg.files.includes('assets/*.svg'), 'package.json files must include assets/*.svg');
    assert.ok(pkg.files.includes('.cursor-plugin/'), 'package.json files must include .cursor-plugin/');
    assert.ok(pkg.files.includes('scripts/install-all.js'), 'package.json files must include scripts/install-all.js');
    assert.ok(pkg.files.includes('scripts/install-tools.js'), 'package.json files must include scripts/install-tools.js');
    assert.ok(pkg.files.includes('engine/'), 'package.json files must include engine/');
    assert.ok(pkg.files.includes('connectors/'), 'package.json files must include connectors/');
    for (const forbidden of [
      'test/',
      '.maestro/',
      '.crew/flashmob/',
      '.github/workflows/',
      'assets/',
      'assets/icons/',
      'scripts/build-assets.js',
      'SPEC.md',
      'CLAUDE.md',
      '.neckbeard.json',
    ]) {
      assert.equal(
        pkg.files.includes(forbidden),
        false,
        `package.json files must not include ${forbidden}`
      );
    }
    assert.equal(
      pkg.files.some((entry) => /\.png$/i.test(entry)),
      false,
      'package.json files must not include raw PNG files'
    );

    const installDoc = readRepoFile('INSTALL.md');
    const localPathRe = /(?:\/Users\/[A-Za-z0-9_-]+|\/home\/[A-Za-z0-9_-]+|[A-Za-z]:\\Users\\[A-Za-z0-9_-]+)/;
    const legacyBrand = `${'Crew'} ${'Cue'}`.toLowerCase();
    assert.equal(installDoc.match(localPathRe), null, 'INSTALL.md must not contain local user paths');
    assert.equal(installDoc.toLowerCase().includes(legacyBrand), false, 'INSTALL.md must not contain legacy branding');
    for (const harnessId of [
      'claude',
      'codex',
      'grok',
      'antigravity',
      'gemini',
      'copilot',
      'pi',
      'opencode',
      'cursor',
    ]) {
      assert.ok(
        installDoc.includes(`\`${harnessId}\``),
        `INSTALL.md must document harness ID "${harnessId}"`
      );
    }
    assert.ok(installDoc.includes('Crew Presence Registry'), 'INSTALL.md must document Crew Presence Registry');
    assert.ok(
      installDoc.includes('registry/personas/dealmaker.json'),
      'INSTALL.md must document persona registry path'
    );
    assert.ok(installDoc.includes('--mirror-skills'), 'INSTALL.md must document --mirror-skills');
    assert.ok(installDoc.includes('--antigravity-mode'), 'INSTALL.md must document --antigravity-mode');
    assert.ok(installDoc.includes('--pull'), 'INSTALL.md must document --pull');

    const ciYml = readRepoFile('.github/workflows/ci.yml');
    assert.match(ciYml, /permissions:\s*\r?\n\s+contents:\s*read/);
    assert.equal(/:\s*write\b/.test(ciYml), false, 'ci.yml must stay strictly read-only');
    assert.ok(ciYml.includes('npm test'), 'ci.yml must run npm test');
    assert.ok(
      ciYml.includes('node scripts/install-all.js --dry-run --json'),
      'ci.yml must run installer dry-run smoke check'
    );
    assert.match(ciYml, /node-version:\s*['"]?24['"]?/);
    assert.match(ciYml, /node-version:\s*\[\s*'20',\s*'22',\s*'24'\s*\]/);

    const gitignore = readRepoFile('.gitignore');
    assert.ok(gitignore.includes('.crew/flashmob/'), '.gitignore must ignore .crew/flashmob/');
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

  it('runs scripts/install-all.js --dry-run --json cleanly with exit 0 and all 9 harnesses', () => {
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

    const textRes = spawnSync(
      process.execPath,
      [path.join(REPO_ROOT, 'scripts', 'install-all.js'), '--dry-run'],
      {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        shell: false,
      }
    );
    assert.equal(textRes.status, 0, `Expected exit 0, got ${textRes.status}: ${textRes.stderr}`);
    assert.equal(textRes.stdout.includes('undefined (cursor)'), false, 'Must never print "undefined (cursor)"');
    assert.ok(textRes.stdout.includes('Cursor (cursor):'), 'Must print proper Cursor display label');

    const helpRes = spawnSync(
      process.execPath,
      [path.join(REPO_ROOT, 'scripts', 'install-all.js'), '--help'],
      {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        shell: false,
      }
    );
    assert.equal(helpRes.status, 0);
    assert.ok(helpRes.stdout.includes('--harness <id[,id...]>'), '--help must document --harness <id[,id...]>');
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
    assert.deepEqual(manifest.installerTargets, {
      schemaVersion: 1,
      flag: '--harness',
      format: 'csv',
      harnesses: ['claude', 'codex', 'copilot', 'grok', 'antigravity', 'gemini', 'pi', 'opencode', 'cursor'],
    });
    assert.deepEqual(manifest.tooling, {
      engine: 'engine/deal-engine.js',
      toolInstaller: 'scripts/install-tools.js',
      datasets: ['compliance-rubrics', 'csa-caiq-sig-lite', 'naics-sic-firmographics'],
      foundryBuiltins: ['copy_readability_slop_lint'],
    });
  });
});
