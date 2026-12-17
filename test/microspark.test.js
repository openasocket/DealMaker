'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const MAX_MICROSPARK_BULLET_BYTES = 480;
const MAX_SKILL_DESCRIPTION_BYTES = 140;
const MAX_PRIMARY_SKILL_BYTES = 6 * 1024; // 6 KiB compact primary skill cap (hard repo cap is 24 KiB)
const MAX_PROMPT_SURFACE_BYTES = 24 * 1024;

function readRepoFile(relPath) {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

function extractGraphNavSection(content) {
  const m = content.match(
    /## Codebase Graph Navigation \(Standalone Lazy-Load\)[\s\S]*?(?=\n## |\n$|$)/
  );
  assert.ok(m, 'Missing "## Codebase Graph Navigation (Standalone Lazy-Load)" section');
  return m[0].trim();
}

function extractMicroSparkBullet(relPath) {
  const section = extractGraphNavSection(readRepoFile(relPath));
  const lines = section.split(/\r?\n/);
  const matches = lines.filter((line) => line.startsWith('- **Micro-Spark:**'));
  assert.equal(matches.length, 1, `${relPath} must declare exactly one "- **Micro-Spark:**" bullet`);
  return matches[0];
}

function parseFrontmatter(rawText, label) {
  const match = rawText.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  assert.ok(match, `${label} must begin with YAML frontmatter`);
  return match[1];
}

function extractSingleLineDescription(frontmatter, label) {
  const lines = frontmatter.split(/\r?\n/);
  const matches = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (/^description\s*:/.test(lines[i])) {
      matches.push(i);
    }
  }
  assert.equal(matches.length, 1, `${label} must declare exactly one description field`);
  const rawValue = lines[matches[0]].replace(/^description\s*:\s*/, '').trim();
  assert.ok(rawValue.length > 0 && !/^[>|][+-]?$/.test(rawValue), `${label} description must be single-line`);
  if (
    (rawValue.startsWith('"') && rawValue.endsWith('"')) ||
    (rawValue.startsWith("'") && rawValue.endsWith("'"))
  ) {
    return rawValue.slice(1, -1);
  }
  return rawValue;
}

describe('DealMaker Standalone Micro-Spark Regression Suite (test/microspark.test.js)', () => {
  const SURFACES = ['AGENTS.md', 'skills/dealmaker/SKILL.md'];

  it('(a) asserts gate & zero-bloat skip conditions (CREW_MICROSPARK, CREW_MICROSPARK_STANDALONE, microspark.json, 0-token skip) and <= 480 B budget', () => {
    for (const rel of SURFACES) {
      const bullet = extractMicroSparkBullet(rel);
      const byteLen = Buffer.byteLength(bullet, 'utf8');
      assert.ok(
        byteLen <= MAX_MICROSPARK_BULLET_BYTES,
        `${rel} Micro-Spark bullet must stay <= ${MAX_MICROSPARK_BULLET_BYTES} UTF-8 bytes (got ${byteLen}B)`
      );

      // Required env/config gates
      assert.ok(bullet.includes('CREW_MICROSPARK!=off'), `${rel} must gate on CREW_MICROSPARK!=off`);
      assert.ok(
        bullet.includes('CREW_MICROSPARK_STANDALONE!=0'),
        `${rel} must gate on CREW_MICROSPARK_STANDALONE!=0`
      );
      assert.ok(
        bullet.includes('$CREW_CONFIG_DIR/microspark.json'),
        `${rel} must reference $CREW_CONFIG_DIR/microspark.json`
      );
      assert.ok(
        bullet.includes('crew-flashmob microspark persona-contract --persona dealmaker --json'),
        `${rel} must reference crew-flashmob microspark persona-contract CLI`
      );

      // Zero-bloat skip conditions
      assert.match(
        bullet,
        /off\/absent\/trivial:\s*0-token skip/i,
        `${rel} must specify 0-token skip when off, absent, or trivial`
      );

      // Gate check MUST precede WHEN and HOW instructions
      const gateIdx = bullet.indexOf('CREW_MICROSPARK!=off');
      const whenIdx = bullet.indexOf('When:');
      const howIdx = bullet.indexOf('How:');
      assert.ok(gateIdx >= 0 && whenIdx > gateIdx && howIdx > whenIdx, `${rel} must order Gate -> When -> How`);
    }

    // Byte-for-byte parity between AGENTS.md and skills/dealmaker/SKILL.md
    assert.equal(
      extractMicroSparkBullet('AGENTS.md'),
      extractMicroSparkBullet('skills/dealmaker/SKILL.md'),
      'AGENTS.md and skills/dealmaker/SKILL.md Micro-Spark bullet must match byte-for-byte'
    );
  });

  it('(b) asserts DealMaker standalone triggers (WHEN to use: B2B packaging, buyer objections, positioning)', () => {
    for (const rel of SURFACES) {
      const bullet = extractMicroSparkBullet(rel);
      const whenMatch = bullet.match(/\bWhen:\s*([^.]+\.)/);
      assert.ok(whenMatch, `${rel} must contain an explicit "When: ... ." trigger clause`);
      const whenClause = whenMatch[1];

      assert.match(whenClause, /B2B packaging/i, `${rel} When clause must include "B2B packaging" trigger`);
      assert.match(whenClause, /buyer objections/i, `${rel} When clause must include "buyer objections" trigger`);
      assert.match(whenClause, /positioning/i, `${rel} When clause must include "positioning" trigger`);
      assert.match(bullet, /on real gap/i, `${rel} must restrict emission to real gaps`);
    }
  });

  it('(c) asserts SPARK_HYPOTHESIS | wire format, zero-tool 5m buyer check, 1-3 bound, and toggle command (HOW to use)', () => {
    const CANONICAL_FORMAT =
      'SPARK_HYPOTHESIS | id=SPK-## | breaks=A#|none | target= | hypothesis= | check=';

    for (const rel of SURFACES) {
      const bullet = extractMicroSparkBullet(rel);
      const howIdx = bullet.indexOf('How:');
      assert.ok(howIdx >= 0, `${rel} must contain an explicit "How:" clause`);
      const howClause = bullet.slice(howIdx);

      assert.match(howClause, /1 zero-tool check/i, `${rel} must specify 1 zero-tool first-principles check`);
      assert.match(
        howClause,
        /stops buyer yes in 5m & fix\?/i,
        `${rel} must include DealMaker 5-minute buyer-yes first-principles lens`
      );
      assert.match(howClause, /\b1-3\b/, `${rel} must cap output at 1-3 hypotheses`);
      assert.ok(
        howClause.includes(CANONICAL_FORMAT),
        `${rel} must include canonical wire format: ${CANONICAL_FORMAT}`
      );
      assert.ok(
        howClause.includes('microspark toggle --persona dealmaker'),
        `${rel} must include toggle command "microspark toggle --persona dealmaker"`
      );
    }
  });

  it('(d) asserts Wave 1 & 2 eligibility (DealMaker is Wave 1 Divergence eligible and NOT Wave 2 Sharpen eligible)', () => {
    for (const rel of SURFACES) {
      const bullet = extractMicroSparkBullet(rel);
      const whenMatch = bullet.match(/\bWhen:\s*([^.]+\.)/);
      assert.ok(whenMatch, `${rel} must contain a When clause for wave eligibility`);
      const whenClause = whenMatch[1];

      // DealMaker contract: allowedInWave1Divergence=true, allowedInWave2Sharpen=false
      assert.match(
        whenClause,
        /\(Wave 1\)/,
        `${rel} must declare DealMaker Wave 1 eligibility as "(Wave 1)"`
      );
      assert.doesNotMatch(
        bullet,
        /\bWave\s*2\b/i,
        `${rel} must NOT claim Wave 2 eligibility (DealMaker allowedInWave2Sharpen is false)`
      );
      assert.doesNotMatch(
        bullet,
        /Wave\s*1\s*[&+,/-]\s*2/i,
        `${rel} must NOT claim combined Wave 1 & 2 eligibility`
      );
    }
  });

  it('(e) asserts SKILL.md byte budget, disable-model-invocation: true, description <= 140 B, and zero sub-skill bloat', () => {
    const skillRel = 'skills/dealmaker/SKILL.md';
    const rawSkill = readRepoFile(skillRel);
    const skillBytes = Buffer.byteLength(rawSkill, 'utf8');

    assert.ok(
      skillBytes <= MAX_PROMPT_SURFACE_BYTES,
      `${skillRel} exceeds hard ${MAX_PROMPT_SURFACE_BYTES}B (24 KiB) cap (got ${skillBytes}B)`
    );
    assert.ok(
      skillBytes <= MAX_PRIMARY_SKILL_BYTES,
      `${skillRel} exceeds compact ${MAX_PRIMARY_SKILL_BYTES}B (6 KiB) primary-skill budget (got ${skillBytes}B)`
    );

    const agentsBytes = Buffer.byteLength(readRepoFile('AGENTS.md'), 'utf8');
    assert.ok(
      agentsBytes <= MAX_PRIMARY_SKILL_BYTES,
      `AGENTS.md exceeds compact ${MAX_PRIMARY_SKILL_BYTES}B (6 KiB) budget (got ${agentsBytes}B)`
    );

    const fm = parseFrontmatter(rawSkill, skillRel);
    assert.match(
      fm,
      /^disable-model-invocation:\s*true\s*$/m,
      `${skillRel} must declare disable-model-invocation: true`
    );

    const desc = extractSingleLineDescription(fm, skillRel);
    const descBytes = Buffer.byteLength(desc, 'utf8');
    assert.ok(
      descBytes > 0 && descBytes <= MAX_SKILL_DESCRIPTION_BYTES,
      `${skillRel} description must be 1..${MAX_SKILL_DESCRIPTION_BYTES} UTF-8 bytes (got ${descBytes}B)`
    );

    // Ensure sibling openai.yaml keeps implicit invocation disabled
    const openaiYaml = readRepoFile('skills/dealmaker/agents/openai.yaml');
    assert.match(
      openaiYaml,
      /^\s+allow_implicit_invocation:\s*false\s*$/m,
      'skills/dealmaker/agents/openai.yaml must keep allow_implicit_invocation: false'
    );

    // Ensure sub-skills do NOT duplicate the standalone Micro-Spark hook (zero-bloat guarantee)
    const subSkillDirs = fs
      .readdirSync(path.join(REPO_ROOT, 'skills'), { withFileTypes: true })
      .filter((ent) => ent.isDirectory() && ent.name !== 'dealmaker')
      .map((ent) => ent.name)
      .sort();
    assert.ok(subSkillDirs.length >= 6, `Expected >= 6 DealMaker sub-skills, found ${subSkillDirs.length}`);
    for (const dir of subSkillDirs) {
      const subRel = `skills/${dir}/SKILL.md`;
      const subRaw = readRepoFile(subRel);
      assert.equal(
        subRaw.includes('- **Micro-Spark:**'),
        false,
        `${subRel} must not duplicate the standalone Micro-Spark bullet`
      );
      const subFm = parseFrontmatter(subRaw, subRel);
      assert.match(subFm, /^disable-model-invocation:\s*true\s*$/m, `${subRel} must keep disable-model-invocation: true`);
      const subDescBytes = Buffer.byteLength(extractSingleLineDescription(subFm, subRel), 'utf8');
      assert.ok(
        subDescBytes <= MAX_SKILL_DESCRIPTION_BYTES,
        `${subRel} description must stay <= ${MAX_SKILL_DESCRIPTION_BYTES}B (got ${subDescBytes}B)`
      );
    }
  });
});
