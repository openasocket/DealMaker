'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const installer = require('../scripts/install-all');
const toolInstaller = require('../scripts/install-tools');

const REPO_ROOT = path.resolve(__dirname, '..');
const HOOKS_DIR = path.join(REPO_ROOT, 'hooks');
const MAX_PROMPT_SURFACE_BYTES = 24 * 1024; // 24576 bytes (24 KiB)
const MAX_SKILL_DESCRIPTION_BYTES = 140;

const LOCAL_HOME_PATH_RE =
  /(?:\/Users\/[A-Za-z0-9._-]+|\/home\/[A-Za-z0-9._-]+|[A-Za-z]:[\\/]Users[\\/][A-Za-z0-9._-]+)/;

function walkFiles(dirPath, filterFn = null) {
  const results = [];
  if (!fs.existsSync(dirPath)) return results;
  const walk = (current) => {
    const entries = fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (ent.name === '.git' || ent.name === 'node_modules') continue;
      const full = path.join(current, ent.name);
      if (ent.isDirectory()) {
        walk(full);
      } else if (!filterFn || filterFn(full)) {
        results.push(full);
      }
    }
  };
  walk(dirPath);
  return results;
}

function relFromRepo(absPath) {
  return path.relative(REPO_ROOT, absPath).replace(/\\/g, '/');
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
  assert.equal(matches.length, 1, `${label} must declare exactly one description field in frontmatter`);

  const idx = matches[0];
  const line = lines[idx];
  const rawVal = line.replace(/^description\s*:\s*/, '').trim();
  assert.ok(rawVal.length > 0, `${label} description must be non-empty on a single line`);
  assert.equal(
    /^[|>][+-]?$/.test(rawVal),
    false,
    `${label} description must be single-line (YAML block scalars "|" / ">" are forbidden)`
  );

  // Ensure the next line is not an indented multi-line continuation
  if (idx + 1 < lines.length) {
    const nextLine = lines[idx + 1];
    assert.equal(
      /^[ \t]+\S/.test(nextLine),
      false,
      `${label} description must not span multiple lines (found indented continuation: "${nextLine.trim()}")`
    );
  }

  let unquoted = rawVal;
  if (
    (unquoted.startsWith('"') && unquoted.endsWith('"') && unquoted.length >= 2) ||
    (unquoted.startsWith("'") && unquoted.endsWith("'") && unquoted.length >= 2)
  ) {
    unquoted = unquoted.slice(1, -1);
  }
  return unquoted;
}

/**
 * Detects embedded raw CSV, TSV, JSONL, or multi-record JSON dataset tables in
 * prompt-loaded files (skills/, agents/, rules/, AGENTS.md) while allowing
 * concise single-object schema examples.
 */
function detectEmbeddedDatasetTable(content) {
  // 1. Fenced CSV / TSV / JSONL / NDJSON blocks
  const dataFenceMatch = content.match(/^```[ \t]*(csv|tsv|jsonl|ndjson)\b/im);
  if (dataFenceMatch) {
    return `embedded \`\`\`${dataFenceMatch[1].toLowerCase()} data fence`;
  }

  // 2. Fenced JSON dataset tables (array of >= 3 objects, object containing >= 5-item record array, or >= 3 JSONL lines)
  const jsonFenceRe = /```json[ \t]*\r?\n([\s\S]*?)```/gi;
  let fenceMatch;
  while ((fenceMatch = jsonFenceRe.exec(content)) !== null) {
    const block = fenceMatch[1].trim();
    if (!block) continue;

    // Check for multi-line JSONL records inside a ```json fence
    const nonEmptyLines = block.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const jsonlObjectLines = nonEmptyLines.filter((l) => l.startsWith('{') && l.endsWith('}'));
    if (jsonlObjectLines.length >= 3) {
      return `embedded JSONL record block (${jsonlObjectLines.length} lines) inside \`\`\`json fence`;
    }

    try {
      const parsed = JSON.parse(block);
      if (Array.isArray(parsed) && parsed.length >= 3 && parsed.every((item) => item && typeof item === 'object')) {
        return `embedded JSON dataset array (${parsed.length} records) inside \`\`\`json fence`;
      }
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [key, val] of Object.entries(parsed)) {
          if (Array.isArray(val) && val.length >= 5 && val.every((item) => item && typeof item === 'object')) {
            return `embedded JSON lookup table "${key}" (${val.length} records) inside \`\`\`json fence`;
          }
        }
      }
    } catch {
      // Non-JSON illustrative snippet; ignore parse error here
    }
  }

  // 3. Unfenced multi-row raw CSV blocks (>= 4 consecutive non-markdown-list/table lines with >= 3 commas and matching column counts)
  const lines = content.split(/\r?\n/);
  let inFence = false;
  let csvStreak = 0;
  let lastCommaCount = -1;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (/^```/.test(line)) {
      inFence = !inFence;
      csvStreak = 0;
      lastCommaCount = -1;
      continue;
    }
    if (inFence) continue;
    if (
      !line ||
      line.startsWith('|') ||
      line.startsWith('#') ||
      line.startsWith('-') ||
      line.startsWith('*') ||
      line.startsWith('>') ||
      /^\d+\.\s/.test(line)
    ) {
      csvStreak = 0;
      lastCommaCount = -1;
      continue;
    }
    const commaCount = (line.match(/,/g) || []).length;
    if (commaCount >= 3 && !/[.!?;:]$/.test(line)) {
      if (lastCommaCount === -1 || commaCount === lastCommaCount) {
        csvStreak += 1;
        lastCommaCount = commaCount;
        if (csvStreak >= 4) {
          return `embedded multi-row raw CSV table (${csvStreak}+ rows, ${commaCount + 1} columns)`;
        }
      } else {
        csvStreak = 1;
        lastCommaCount = commaCount;
      }
    } else {
      csvStreak = 0;
      lastCommaCount = -1;
    }
  }

  return null;
}

function makeStandbyEnv(t) {
  const tmpBase = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dealmaker-guardrail-standby-')));
  const tmpHome = path.join(tmpBase, 'home');
  const tmpCwd = path.join(tmpBase, 'workspace');
  const crewDir = path.join(tmpBase, 'crew-config');
  const stateDir = path.join(tmpBase, 'state');
  fs.mkdirSync(tmpHome, { recursive: true });
  fs.mkdirSync(tmpCwd, { recursive: true });
  fs.mkdirSync(crewDir, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });

  const env = {
    ...process.env,
    HOME: tmpHome,
    USERPROFILE: tmpHome,
    XDG_CONFIG_HOME: path.join(tmpHome, '.config'),
    CREW_CONFIG_DIR: crewDir,
    DEALMAKER_STATE_DIR: stateDir,
  };
  for (const key of [
    'CREW_ACTIVE_PERSONA',
    'CREW_SOLO_PERSONA',
    'CREW_ENABLED',
    'CREW_EAGER_LOAD',
    'CREW_SESSION_STATE_DIR',
    'DEALMAKER_LEVEL',
    'DEALMAKER_AUTO_ACTIVATE',
    'DEALMAKER_GUARD',
    'DEALMAKER_SUBAGENTS',
  ]) {
    delete env[key];
  }

  if (t && typeof t.after === 'function') {
    t.after(() => fs.rmSync(tmpBase, { recursive: true, force: true }));
  }
  return { tmpBase, tmpHome, tmpCwd, crewDir, stateDir, env };
}

function runHookRaw(scriptName, payload, env) {
  return spawnSync(process.execPath, [path.join(HOOKS_DIR, scriptName)], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    env,
    timeout: 8000,
    shell: false,
  });
}

describe('DealMaker Context-Cost, Tooling Manifest, Packaging & Security Guardrails (test/tooling-guardrails.test.js)', () => {
  it('1. enforces single-line description <= 140 UTF-8 bytes, disable-model-invocation: true, and sibling agents/openai.yaml on every skill', () => {
    const skillsDir = path.join(REPO_ROOT, 'skills');
    const skillDirs = fs
      .readdirSync(skillsDir, { withFileTypes: true })
      .filter((ent) => ent.isDirectory())
      .map((ent) => ent.name)
      .sort();

    assert.ok(skillDirs.length >= 7, `Expected at least 7 skill directories, found ${skillDirs.length}`);

    for (const dir of skillDirs) {
      const skillRel = `skills/${dir}/SKILL.md`;
      const skillPath = path.join(REPO_ROOT, skillRel);
      assert.ok(fs.existsSync(skillPath), `Missing skill file: ${skillRel}`);

      const raw = fs.readFileSync(skillPath, 'utf8');
      const fm = parseFrontmatter(raw, skillRel);

      const desc = extractSingleLineDescription(fm, skillRel);
      const descBytes = Buffer.byteLength(desc, 'utf8');
      assert.ok(
        descBytes <= MAX_SKILL_DESCRIPTION_BYTES,
        `${skillRel} description exceeds ${MAX_SKILL_DESCRIPTION_BYTES} UTF-8 bytes (got ${descBytes}B)`
      );

      assert.match(
        fm,
        /^disable-model-invocation:\s*true\s*$/m,
        `${skillRel} must declare disable-model-invocation: true`
      );

      const openaiYamlRel = `skills/${dir}/agents/openai.yaml`;
      const openaiYamlPath = path.join(REPO_ROOT, openaiYamlRel);
      assert.ok(fs.existsSync(openaiYamlPath), `Missing sibling OpenAI policy file: ${openaiYamlRel}`);
      const stat = fs.lstatSync(openaiYamlPath);
      assert.equal(stat.isFile() && !stat.isSymbolicLink(), true, `${openaiYamlRel} must be a regular file`);

      const yamlContent = fs.readFileSync(openaiYamlPath, 'utf8');
      assert.match(yamlContent, /^policy:\s*$/m, `${openaiYamlRel} must declare policy:`);
      assert.match(
        yamlContent,
        /^\s+allow_implicit_invocation:\s*false\s*$/m,
        `${openaiYamlRel} must set allow_implicit_invocation: false`
      );
    }
  });

  it('2. enforces <= 24576-byte cap and zero embedded raw CSV/JSON dataset tables across skills/, agents/, rules/, and AGENTS.md', () => {
    const filesToCheck = [
      path.join(REPO_ROOT, 'AGENTS.md'),
      ...walkFiles(path.join(REPO_ROOT, 'skills')),
      ...walkFiles(path.join(REPO_ROOT, 'agents')),
      ...walkFiles(path.join(REPO_ROOT, 'rules')),
    ];

    assert.ok(filesToCheck.length >= 17, `Expected at least 17 prompt-surface files, found ${filesToCheck.length}`);

    for (const fullPath of filesToCheck) {
      const rel = relFromRepo(fullPath);
      const raw = fs.readFileSync(fullPath, 'utf8');
      const byteLen = Buffer.byteLength(raw, 'utf8');
      assert.ok(
        byteLen <= MAX_PROMPT_SURFACE_BYTES,
        `${rel} exceeds ${MAX_PROMPT_SURFACE_BYTES} bytes (24 KiB) cap (got ${byteLen}B)`
      );

      const violation = detectEmbeddedDatasetTable(raw);
      assert.equal(
        violation,
        null,
        `${rel} must not embed raw CSV/JSON dataset tables (detected: ${violation})`
      );
    }

    // Self-test the detector so it provably rejects inline CSV, JSONL, and JSON array dataset dumps
    assert.ok(
      detectEmbeddedDatasetTable('```csv\nnaics,title,sic,tier\n541511,Software,7371,1\n```'),
      'Detector must flag fenced csv tables'
    );
    assert.ok(
      detectEmbeddedDatasetTable(
        '```json\n[{"code":"541511"},{"code":"541512"},{"code":"518210"}]\n```'
      ),
      'Detector must flag fenced JSON dataset arrays'
    );
    assert.ok(
      detectEmbeddedDatasetTable(
        '```json\n{"id":"1"}\n{"id":"2"}\n{"id":"3"}\n```'
      ),
      'Detector must flag fenced JSONL blocks'
    );
    assert.ok(
      detectEmbeddedDatasetTable(
        '541511,Custom Computer Programming,7371,A\n541512,Systems Design,7373,A\n518210,Data Processing,7374,A\n513210,Software Publishers,7372,A\n'
      ),
      'Detector must flag unfenced multi-row raw CSV tables'
    );
  });

  it('3. validates crew-persona.json tooling relative paths on disk and rejects absolute, traversal, and symlink paths in loadAndValidatePersonaManifest', (t) => {
    const manifest = installer.loadAndValidatePersonaManifest(REPO_ROOT);
    assert.ok(manifest.tooling && typeof manifest.tooling === 'object' && !Array.isArray(manifest.tooling));
    assert.equal(manifest.tooling.engine, 'engine/deal-engine.js');
    assert.equal(manifest.tooling.toolInstaller, 'scripts/install-tools.js');
    assert.deepEqual(manifest.tooling.datasets, [
      'compliance-rubrics',
      'csa-caiq-sig-lite',
      'naics-sic-firmographics',
    ]);
    assert.deepEqual(manifest.tooling.foundryBuiltins, ['copy_readability_slop_lint']);

    for (const [field, relPath] of [
      ['tooling.engine', manifest.tooling.engine],
      ['tooling.toolInstaller', manifest.tooling.toolInstaller],
    ]) {
      assert.equal(path.isAbsolute(relPath), false, `${field} must be relative`);
      assert.equal(relPath.startsWith('/'), false, `${field} must not start with /`);
      assert.equal(relPath.includes('..'), false, `${field} must not contain ..`);
      assert.equal(relPath.includes('\\'), false, `${field} must use POSIX separators`);

      const resolved = path.resolve(REPO_ROOT, relPath);
      const relCheck = path.relative(REPO_ROOT, resolved);
      assert.equal(
        relCheck.startsWith('..') || path.isAbsolute(relCheck),
        false,
        `${field} must stay contained within REPO_ROOT`
      );
      assert.ok(fs.existsSync(resolved), `${field} target does not exist on disk: ${relPath}`);
      const st = fs.lstatSync(resolved);
      assert.equal(st.isFile() && !st.isSymbolicLink(), true, `${field} target must be a regular non-symlink file`);
    }

    // Adversarial manifest mutations tested against loadAndValidatePersonaManifest
    const baseManifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'crew-persona.json'), 'utf8'));
    const tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dealmaker-manifest-guard-')));
    t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

    const runInvalidCase = (name, mutateFn) => {
      const caseDir = path.join(tmpRoot, name);
      fs.mkdirSync(caseDir, { recursive: true });
      const copy = JSON.parse(JSON.stringify(baseManifest));
      mutateFn(copy, caseDir);
      fs.writeFileSync(path.join(caseDir, 'crew-persona.json'), `${JSON.stringify(copy, null, 2)}\n`, 'utf8');
      assert.throws(
        () => installer.loadAndValidatePersonaManifest(caseDir),
        /crew-persona\.json|symlink|relative|traversal|slug|plain object|control|NUL/i,
        `Expected loadAndValidatePersonaManifest to reject case "${name}"`
      );
    };

    runInvalidCase('abs-posix-engine', (m) => {
      m.tooling.engine = '/opt/outside/deal-engine.js';
    });
    runInvalidCase('abs-posix-installer', (m) => {
      m.tooling.toolInstaller = '/usr/local/bin/install-tools.js';
    });
    runInvalidCase('abs-win-engine', (m) => {
      m.tooling.engine = 'C:/tools/deal-engine.js';
    });
    runInvalidCase('backslash-engine', (m) => {
      m.tooling.engine = 'engine\\deal-engine.js';
    });
    runInvalidCase('tilde-engine', (m) => {
      m.tooling.engine = '~/deal-engine.js';
    });
    runInvalidCase('traversal-parent-engine', (m) => {
      m.tooling.engine = '../engine/deal-engine.js';
    });
    runInvalidCase('traversal-nested-engine', (m) => {
      m.tooling.engine = 'engine/../../escape.js';
    });
    runInvalidCase('traversal-parent-installer', (m) => {
      m.tooling.toolInstaller = '../scripts/install-tools.js';
    });
    runInvalidCase('nul-byte-engine', (m) => {
      m.tooling.engine = 'engine/deal-engine.js\0';
    });
    runInvalidCase('non-object-tooling-array', (m) => {
      m.tooling = ['engine/deal-engine.js'];
    });
    runInvalidCase('non-object-tooling-string', (m) => {
      m.tooling = 'engine/deal-engine.js';
    });
    runInvalidCase('bad-dataset-slug', (m) => {
      m.tooling.datasets = ['../escape'];
    });
    runInvalidCase('bad-foundry-slug', (m) => {
      m.tooling.foundryBuiltins = ['INVALID SLUG!'];
    });
    runInvalidCase('symlink-escape-engine', (m, caseDir) => {
      const outsideFile = path.join(tmpRoot, 'outside-engine.js');
      fs.writeFileSync(outsideFile, 'module.exports = {};\n', 'utf8');
      fs.mkdirSync(path.join(caseDir, 'engine'), { recursive: true });
      fs.symlinkSync(outsideFile, path.join(caseDir, 'engine', 'deal-engine.js'));
      m.tooling.engine = 'engine/deal-engine.js';
    });
  });

  it('4. verifies standby hooks emit strictly 0 bytes on ordinary standby prompts and do not eagerly load engine/ or connectors/', (t) => {
    const hookScripts = ['session-start.js', 'prompt.js', 'subagent-start.js', 'guard.js'];

    // Static check: hooks must never eagerly require engine/ or connectors/
    for (const script of hookScripts) {
      const src = fs.readFileSync(path.join(HOOKS_DIR, script), 'utf8');
      assert.equal(
        /require\s*\(\s*['"][^'"]*(?:engine|connectors)\//.test(src),
        false,
        `hooks/${script} must not eagerly require engine/ or connectors/`
      );
    }

    // Live execution check: strictly 0 bytes stdout & stderr on standby
    const sb = makeStandbyEnv(t);
    const sid = 'guardrail-standby-01';

    const startRes = runHookRaw('session-start.js', { session_id: sid, cwd: sb.tmpCwd, source: 'startup' }, sb.env);
    assert.equal(startRes.status, 0, `session-start.js failed: ${startRes.stderr}`);
    assert.equal(Buffer.byteLength(startRes.stdout || '', 'utf8'), 0, 'session-start.js must emit 0 bytes on standby');
    assert.equal(Buffer.byteLength(startRes.stderr || '', 'utf8'), 0, 'session-start.js must emit 0 stderr bytes');

    const standbyPrompts = [
      'refactor the date parser helper and add unit tests',
      'score ICP fit, query naics-sic-firmographics, and export proposal PDF via duckdb',
      'audit enterprise pipeline stages and prepare compliance questionnaire response',
    ];
    for (const promptText of standbyPrompts) {
      const promptRes = runHookRaw('prompt.js', { session_id: sid, cwd: sb.tmpCwd, prompt: promptText }, sb.env);
      assert.equal(promptRes.status, 0, `prompt.js failed: ${promptRes.stderr}`);
      assert.equal(
        Buffer.byteLength(promptRes.stdout || '', 'utf8'),
        0,
        `prompt.js must emit 0 bytes on ordinary standby prompt: "${promptText}"`
      );
      assert.equal(Buffer.byteLength(promptRes.stderr || '', 'utf8'), 0, 'prompt.js must emit 0 stderr bytes');
    }

    for (const subPayload of [
      { session_id: sid, cwd: sb.tmpCwd, agent_type: 'Explore' },
      { session_id: sid, cwd: sb.tmpCwd, agent_type: 'research' },
      { session_id: sid, cwd: sb.tmpCwd },
    ]) {
      const subRes = runHookRaw('subagent-start.js', subPayload, sb.env);
      assert.equal(subRes.status, 0, `subagent-start.js failed: ${subRes.stderr}`);
      assert.equal(Buffer.byteLength(subRes.stdout || '', 'utf8'), 0, 'subagent-start.js must emit 0 bytes on standby');
      assert.equal(Buffer.byteLength(subRes.stderr || '', 'utf8'), 0, 'subagent-start.js must emit 0 stderr bytes');
    }

    const guardRes = runHookRaw(
      'guard.js',
      {
        session_id: sid,
        cwd: sb.tmpCwd,
        tool_name: 'Write',
        tool_input: { file_path: 'src/util.js', content: 'module.exports = () => 42;\n' },
      },
      sb.env
    );
    assert.equal(guardRes.status, 0, `guard.js failed: ${guardRes.stderr}`);
    assert.equal(Buffer.byteLength(guardRes.stdout || '', 'utf8'), 0, 'guard.js must emit 0 bytes on standby');
    assert.equal(Buffer.byteLength(guardRes.stderr || '', 'utf8'), 0, 'guard.js must emit 0 stderr bytes');
  });

  it('5. enforces shell: false, zero curl|sh or wget|sh, and zero hardcoded local home paths across all engine/*.js and scripts/install-tools.js', () => {
    const engineFiles = walkFiles(path.join(REPO_ROOT, 'engine'), (p) => p.endsWith('.js'));
    assert.ok(engineFiles.length >= 5, `Expected at least 5 engine/*.js files, found ${engineFiles.length}`);

    const targetFiles = [...engineFiles, path.join(REPO_ROOT, 'scripts', 'install-tools.js')];

    for (const fullPath of targetFiles) {
      const rel = relFromRepo(fullPath);
      const src = fs.readFileSync(fullPath, 'utf8');

      // Never pass shell: true or shell: '<shell>'
      assert.equal(/\bshell\s*:\s*true\b/i.test(src), false, `${rel} must never set shell: true`);
      assert.equal(/\bshell\s*:\s*['"`]/i.test(src), false, `${rel} must never pass a shell string`);

      // Never call child_process.exec / execSync
      assert.equal(/\bexecSync\s*\(/.test(src), false, `${rel} must never call execSync`);
      assert.equal(/(?<![A-Za-z0-9_.])\bexec\s*\(/.test(src), false, `${rel} must never call child_process.exec`);

      // Any file that imports spawn/spawnSync must explicitly pass shell: false
      if (/\b(?:spawn|spawnSync)\s*\(/.test(src)) {
        assert.match(src, /\bshell\s*:\s*false\b/, `${rel} uses spawn/spawnSync and must explicitly pass shell: false`);
      }

      // Zero curl | sh, wget | sh, or PowerShell remote execution patterns
      assert.equal(/\bcurl\b[^\n]*\|\s*(?:ba|z|da|a)?sh\b/i.test(src), false, `${rel} must not contain curl | sh`);
      assert.equal(/\bwget\b[^\n]*\|\s*(?:ba|z|da|a)?sh\b/i.test(src), false, `${rel} must not contain wget | sh`);
      assert.equal(/\bInvoke-Expression\b|\biex\s*\(/i.test(src), false, `${rel} must not contain Invoke-Expression / iex`);

      // Zero hardcoded local home-directory paths
      const homeMatch = src.match(LOCAL_HOME_PATH_RE);
      assert.equal(
        homeMatch,
        null,
        `${rel} contains hardcoded local home-directory path: "${homeMatch && homeMatch[0]}"`
      );
    }

    // Explicitly verify datasets.js and install-tools.js declare shell: false
    for (const rel of ['engine/datasets.js', 'scripts/install-tools.js']) {
      const src = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
      assert.match(src, /\bshell\s*:\s*false\b/, `${rel} must explicitly enforce shell: false`);
    }
  });

  it('6. enforces --use-mock-keychain and --password-store=basic for any headless Chrome / CDP launch arguments in repo scripts', () => {
    const scriptDirs = ['scripts', 'engine', 'hooks', 'lib', 'pi-extension', '.opencode'];
    const codeExtRe = /\.(?:js|mjs|cjs)$/i;
    const repoScripts = [];
    for (const dir of scriptDirs) {
      repoScripts.push(...walkFiles(path.join(REPO_ROOT, dir), (p) => codeExtRe.test(p)));
    }
    assert.ok(repoScripts.length > 0, 'Expected repo scripts to scan');

    let foundHeadlessConfig = false;
    for (const fullPath of repoScripts) {
      const rel = relFromRepo(fullPath);
      const src = fs.readFileSync(fullPath, 'utf8');
      if (/--headless(?:=\w+)?\b|--remote-debugging-port\b/.test(src)) {
        foundHeadlessConfig = true;
        assert.ok(
          src.includes('--use-mock-keychain'),
          `${rel} defines headless Chrome / CDP flags without mandatory --use-mock-keychain`
        );
        assert.ok(
          src.includes('--password-store=basic'),
          `${rel} defines headless Chrome / CDP flags without mandatory --password-store=basic`
        );
      }
    }
    assert.equal(foundHeadlessConfig, true, 'Expected at least scripts/install-tools.js to declare headless Chrome flags');

    // Verify exported HEADLESS_CHROME_PDF_FLAGS array and CLI --help --json output
    assert.ok(Array.isArray(toolInstaller.HEADLESS_CHROME_PDF_FLAGS));
    assert.ok(toolInstaller.HEADLESS_CHROME_PDF_FLAGS.includes('--use-mock-keychain'));
    assert.ok(toolInstaller.HEADLESS_CHROME_PDF_FLAGS.includes('--password-store=basic'));

    const helpRes = spawnSync(
      process.execPath,
      [path.join(REPO_ROOT, 'scripts', 'install-tools.js'), '--help', '--json'],
      {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        timeout: 8000,
        shell: false,
      }
    );
    assert.equal(helpRes.status, 0, `install-tools.js --help --json failed: ${helpRes.stderr}`);
    const parsed = JSON.parse(helpRes.stdout);
    assert.ok(Array.isArray(parsed.headlessChromePdfFlags));
    assert.ok(parsed.headlessChromePdfFlags.includes('--use-mock-keychain'));
    assert.ok(parsed.headlessChromePdfFlags.includes('--password-store=basic'));
  });

  it('7. verifies package.json files and scripts/install-all.js SYNC_ITEMS both cover engine/, connectors/, and scripts/install-tools.js', (t) => {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
    assert.ok(Array.isArray(pkg.files), 'package.json must declare a files allowlist');
    assert.ok(pkg.files.includes('engine/'), 'package.json files must include engine/');
    assert.ok(pkg.files.includes('connectors/'), 'package.json files must include connectors/');
    assert.ok(pkg.files.includes('scripts/install-tools.js'), 'package.json files must include scripts/install-tools.js');

    assert.ok(Array.isArray(installer.SYNC_ITEMS), 'scripts/install-all.js must export SYNC_ITEMS');
    assert.ok(installer.SYNC_ITEMS.includes('engine'), 'SYNC_ITEMS must include engine');
    assert.ok(installer.SYNC_ITEMS.includes('connectors'), 'SYNC_ITEMS must include connectors');
    assert.ok(
      installer.SYNC_ITEMS.includes('scripts/install-tools.js'),
      'SYNC_ITEMS must include scripts/install-tools.js'
    );

    // Verify syncBundleToDir actually copies engine/, connectors/, and scripts/install-tools.js into a target dir
    const tmpBase = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dealmaker-sync-bundle-')));
    t.after(() => fs.rmSync(tmpBase, { recursive: true, force: true }));
    const destDir = path.join(tmpBase, 'bundle');

    installer.syncBundleToDir(REPO_ROOT, destDir, false, tmpBase);

    for (const expectedRel of [
      'engine/evidence-loader.js',
      'engine/deal-engine.js',
      'engine/gate-auditors.js',
      'engine/datasets.js',
      'engine/connectors.js',
      'engine/toon-format.js',
      'connectors/templates.json',
      'scripts/install-tools.js',
      'crew-persona.json',
    ]) {
      const target = path.join(destDir, expectedRel);
      assert.ok(fs.existsSync(target), `syncBundleToDir failed to copy ${expectedRel}`);
      const st = fs.lstatSync(target);
      assert.equal(st.isFile() && !st.isSymbolicLink(), true, `Synced file ${expectedRel} must be a regular file`);
    }
  });

  it('8. aligns all agent maxTurns/max_turns caps with CrewFlashMob v0.8.8 floors (>= 500 primary/worker/audit, >= 350 read-only verifier/reviewer) and bans soft tool-call caps', () => {
    const CREWFLASHMOB_HARD_MAX = 500;
    const READONLY_VERIFIER_FLOOR = 350;
    const agentFiles = walkFiles(path.join(REPO_ROOT, 'agents'), (full) => full.endsWith('.md'));
    assert.ok(agentFiles.length >= 2, `Expected at least 2 agent files under agents/, found ${agentFiles.length}`);

    for (const full of agentFiles) {
      const rel = relFromRepo(full);
      const raw = fs.readFileSync(full, 'utf8');
      const fm = parseFrontmatter(raw, rel);
      const isReadOnlyReviewer =
        /(?:reviewer|verifier)\.md$/i.test(rel) && /^permissionMode\s*:\s*plan\b/m.test(fm);
      const requiredFloor = isReadOnlyReviewer ? READONLY_VERIFIER_FLOOR : CREWFLASHMOB_HARD_MAX;

      const capMatches = [...fm.matchAll(/^(?:maxTurns|max_turns)\s*:\s*(\S+)/gm)];
      assert.equal(
        capMatches.length,
        1,
        `${rel} frontmatter must declare exactly one maxTurns/max_turns cap`
      );
      const capValue = Number(capMatches[0][1]);
      assert.ok(
        Number.isInteger(capValue) && capValue >= requiredFloor,
        `${rel} turn cap (${capMatches[0][1]}) must be an integer >= ${requiredFloor} (CrewFlashMob v0.8.8 floor)`
      );
    }

    // Ensure no runtime code, docs, or skills declare any low maxTurns/max_turns cap below the floor
    const scannedFiles = [
      ...agentFiles,
      ...walkFiles(path.join(REPO_ROOT, 'skills'), (full) => full.endsWith('.md')),
      ...walkFiles(path.join(REPO_ROOT, 'rules')),
      ...walkFiles(path.join(REPO_ROOT, 'hooks'), (full) => full.endsWith('.js')),
      ...walkFiles(path.join(REPO_ROOT, 'engine'), (full) => full.endsWith('.js')),
      ...walkFiles(path.join(REPO_ROOT, 'scripts'), (full) => full.endsWith('.js')),
      path.join(REPO_ROOT, 'AGENTS.md'),
      path.join(REPO_ROOT, 'README.md'),
      path.join(REPO_ROOT, 'SPEC.md'),
    ].filter((full) => fs.existsSync(full));

    const inlineCapRe = /\b(?:maxTurns|max_turns)\s*[:=]\s*(\d+)\b/g;
    for (const full of scannedFiles) {
      const rel = relFromRepo(full);
      const content = fs.readFileSync(full, 'utf8');
      let m;
      while ((m = inlineCapRe.exec(content)) !== null) {
        const val = Number(m[1]);
        const isReadOnly = /(?:reviewer|verifier)\.md$/i.test(rel);
        const floor = isReadOnly ? READONLY_VERIFIER_FLOOR : CREWFLASHMOB_HARD_MAX;
        assert.ok(
          val >= floor,
          `${rel} declares turn cap ${val} below CrewFlashMob v0.8.8 floor (${floor})`
        );
      }
    }

    // Ensure no soft tool-call caps exist in skills, agent briefs, rules, or AGENTS.md
    const briefFiles = [
      ...agentFiles,
      ...walkFiles(path.join(REPO_ROOT, 'skills'), (full) => full.endsWith('.md')),
      ...walkFiles(path.join(REPO_ROOT, 'rules')),
      path.join(REPO_ROOT, 'AGENTS.md'),
    ].filter((full) => fs.existsSync(full));

    const softToolCallCapRe =
      /\b(?:(?:at most|max(?:imum)?|up to|no more than|limit(?:ed)? to|cap(?:ped)? at)\s+\d+\s+tool[\s-]?calls?|\d+\s+tool[\s-]?calls?\s+(?:max(?:imum)?|limit|cap))\b/i;
    for (const full of briefFiles) {
      const rel = relFromRepo(full);
      const content = fs.readFileSync(full, 'utf8');
      const match = content.match(softToolCallCapRe);
      assert.equal(
        match,
        null,
        `${rel} must not contain soft tool-call cap "${match && match[0]}"`
      );
    }
  });
});
