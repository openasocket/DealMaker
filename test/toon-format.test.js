'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const toonMod = require('../engine/toon-format');
const dealEngine = require('../engine/deal-engine');
const gateAuditors = require('../engine/gate-auditors');
const evidenceLoader = require('../engine/evidence-loader');
const { HARD_COPY_LOCK_RECOMMENDATION } = require('../hooks/ledger');

const {
  MAX_TOON_OUTPUT_BYTES,
  MAX_TOON_DEPTH,
  ToonFormatError,
  isNumericLikeStringLinear,
  isUniformPrimitiveObjectArray,
  encodeToon,
  capToonPayload,
  capJsonPayload,
  estimateToonSavings,
  parseOutputFormatFlag,
  resolveCliOutputFormat,
} = toonMod;

const DEAL_ENGINE_CLI = path.resolve(__dirname, '../engine/deal-engine.js');
const GATE_AUDITORS_CLI = path.resolve(__dirname, '../engine/gate-auditors.js');
const EVIDENCE_LOADER_CLI = path.resolve(__dirname, '../engine/evidence-loader.js');

function makeSandbox(t) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dealmaker-toon-')));
  const homeDir = path.join(base, 'home');
  const cwd = path.join(base, 'repo');
  const crewDir = path.join(base, 'crew-config');
  const stateDir = path.join(base, 'state');
  for (const dir of [homeDir, cwd, crewDir, stateDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const env = {
    PATH: process.env.PATH || '',
    HOME: homeDir,
    USERPROFILE: homeDir,
    XDG_CONFIG_HOME: path.join(homeDir, '.config'),
    CREW_CONFIG_DIR: crewDir,
    DEALMAKER_STATE_DIR: stateDir,
    CREW_ACTIVE_PERSONA: 'dealmaker',
  };
  if (t && typeof t.after === 'function') {
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  }
  return { base, homeDir, cwd, crewDir, stateDir, env };
}

function writeJson(root, relPath, obj) {
  const full = path.join(root, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, `${JSON.stringify(obj, null, 2)}\n`, 'utf8');
  return full;
}

function writeText(root, relPath, content) {
  const full = path.join(root, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf8');
  return full;
}

function runNodeCli(scriptPath, args, { cwd, env } = {}) {
  const res = spawnSync(process.execPath, [scriptPath, ...args], {
    cwd,
    env,
    encoding: 'utf8',
    timeout: 15000,
    shell: false,
  });
  return {
    status: res.status,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
  };
}

function seedDealMakerWorkspace(cwd, { dealCount = 24, controlCount = 24 } = {}) {
  const deals = [];
  for (let i = 1; i <= dealCount; i += 1) {
    const id = `DEAL-${String(i).padStart(3, '0')}`;
    deals.push({
      id,
      accountSlug: `acme-enterprise-${String(i).padStart(3, '0')}`,
      stage: i % 3 === 0 ? 'proposal' : i % 3 === 1 ? 'discovery' : 'qualification',
      acvUsd: 36000 + i * 2500,
      discountPct: 8,
      grossMarginPct: 84,
      icpScore: 82 + (i % 15),
      winProbabilityPct: i % 3 === 0 ? 55 : 25,
      verifiedExitCriteria: 'Technical champion validated shipped pilot metrics in staging',
      redlinePreflightStatus: 'verified',
      externalMessageStatus: 'draft-only',
      nextAction: 'Review 30-day paid pilot MAP with VP Engineering',
    });
  }

  writeJson(cwd, '.dealmaker.json', {
    shared: true,
    persona: 'quincy',
    compartment: 'commercial',
    externalSendPolicy: 'confirm-always',
    icpDefinition: {
      targetSegments: ['B2B SaaS 50-500 seats', 'Regulated FinTech Engineering'],
      buyerRoles: ['VP Engineering', 'CISO', 'Head of Platform'],
      requiredPainTriggers: ['Manual security questionnaire backlog', 'Audit readiness drift'],
      disqualifiers: ['Consumer B2C hobby app'],
    },
    shippedCapabilities: [
      'Deterministic local ICP qualification rubric',
      'Evidence-grounded security questionnaire autofiller',
      'Read-only VIBES provenance inspection',
    ],
    roadmapDoNotPromise: [
      'Autonomous Salesforce bi-directional write sync',
    ],
    deals,
    objectionPlaybook: [
      {
        id: 'OBJ-01',
        objection: 'Do you have verified local guardrails?',
        truthfulCounter: 'All guardrails are deterministic and verified in shipped source files.',
        proofSource: 'shipped:SECURITY.md',
      },
      {
        id: 'OBJ-02',
        objection: 'Can you prove privacy posture?',
        truthfulCounter: 'Privacy posture is documented in PRIVACY.md with local-first defaults.',
        proofSource: 'shipped:PRIVACY.md',
      },
    ],
  });

  const tinfoilControls = [];
  for (let i = 1; i <= controlCount; i += 1) {
    tinfoilControls.push({
      id: `TF-CTRL-${String(i).padStart(3, '0')}`,
      domain: i % 2 === 0 ? 'encryption' : 'access-control',
      key: `control-${String(i).padStart(3, '0')}`,
      summary: `Deterministic security guardrail #${i} verified in local CI pipeline`,
      status: 'verified',
    });
  }

  writeJson(cwd, '.redline.json', {
    compliancePosture: HARD_COPY_LOCK_RECOMMENDATION,
    approvedClaims: ['Control Readiness & Pre-Assessment Evidence backed by repository controls'],
    blockedClaims: ['Guaranteed zero-breach SLA'],
    requiredClauses: ['Mutual NDA', 'Data Processing Addendum'],
    dpaAvailable: true,
    msaAvailable: true,
    slaBounds: { uptimeTargetPct: 99.9, breachNotificationHours: 48, supportResponseHours: 4 },
    dataResidency: ['us-east-1', 'eu-central-1'],
    auditorAttestations: [],
  });
  writeJson(cwd, '.tinfoil.json', {
    encryption: 'AES-256 at rest and TLS 1.3 in transit',
    accessControl: 'SSO with phishing-resistant MFA and least-privilege RBAC',
    auditLogging: 'Append-only structured security audit logs retained 365 days',
    controls: tinfoilControls,
  });
  writeJson(cwd, '.infrasmith.json', {
    regions: ['us-east-1', 'eu-central-1'],
    iacTools: ['Terraform', 'Docker'],
    backupPolicy: 'Daily encrypted snapshots with 30-day retention',
    rollbackVerified: true,
    slaBounds: { uptimeTargetPct: 99.9, rtoHours: 4, rpoHours: 1 },
  });
  writeJson(cwd, '.storyteller.json', {
    positioning: ['Evidence-grounded B2B revenue operations'],
    proofPoints: ['Zero external runtime dependencies in local deal engine'],
    forbiddenClaims: ['10x revenue overnight'],
    shippedCapabilities: ['Dual Adaptive Markdown and JSON proposal export'],
  });
  writeJson(cwd, '.measureup.json', {
    maxDiscountPct: 15,
    minGrossMarginPct: 75,
    baseGrossMarginPct: 88,
    minPilotAcvUsd: 12000,
  });
  writeText(cwd, 'SECURITY.md', '# Security Policy\nResponsible disclosure triage within 24 hours.\n');
  writeText(cwd, 'PRIVACY.md', '# Privacy Policy\nLocal-first zero telemetry retention policy.\n');
  writeText(cwd, 'SLA.md', '# SLA\nUptime 99.9%, RTO 4 hours, RPO 1 hour, support response 4 hours.\n');
  writeText(cwd, 'LICENSE', 'MIT License\nPermission is hereby granted, free of charge.\n');
}

function countToonTabularRows(toonText, arrayKey) {
  const lines = toonText.split('\n');
  const headerRe = new RegExp(`^(\\s*)${arrayKey}\\[(\\d+)\\]\\{[^}]+\\}:$`);
  for (let i = 0; i < lines.length; i += 1) {
    const m = lines[i].match(headerRe);
    if (!m) continue;
    const declared = Number(m[2]);
    const rowIndent = `${m[1]}  `;
    let actual = 0;
    for (let j = i + 1; j < lines.length; j += 1) {
      if (lines[j].startsWith(rowIndent) && !lines[j].startsWith(`${rowIndent}  `)) {
        actual += 1;
      } else {
        break;
      }
    }
    return { found: true, declared, actual };
  }
  return { found: false, declared: 0, actual: 0 };
}

describe('DealMaker Encode-Only TOON Serializer & Axis A Capper (engine/toon-format.js)', () => {
  it('1. normalizes JSON value domain, BigInt bounds, Date.toJSON(), -0, non-finite numbers, and strips forbidden prototype keys', () => {
    const payload = Object.create(null);
    payload.ok = true;
    payload.negZero = -0;
    payload.nanVal = Number.NaN;
    payload.infVal = Number.POSITIVE_INFINITY;
    payload.safeBig = 42n;
    payload.hugeBig = 9007199254740993n;
    payload.when = new Date('2026-12-23T00:00:00.000Z');
    payload.skipUndef = undefined;
    payload.skipFn = () => {};
    payload.skipSym = Symbol('x');
    payload.__proto__ = { polluted: true };
    payload.constructor = 'evil';
    payload.prototype = 'evil';
    payload.arr = [undefined, () => {}, null, true, false, -0];

    const out = encodeToon(payload);
    assert.ok(out.includes('ok: true'));
    assert.ok(out.includes('negZero: 0'));
    assert.ok(out.includes('nanVal: null'));
    assert.ok(out.includes('infVal: null'));
    assert.ok(out.includes('safeBig: 42'));
    assert.ok(out.includes('hugeBig: "9007199254740993"'));
    assert.ok(out.includes('when: "2026-12-23T00:00:00.000Z"'));
    assert.ok(out.includes('arr[6]: null,null,null,true,false,0'));
    assert.equal(out.includes('skipUndef'), false);
    assert.equal(out.includes('skipFn'), false);
    assert.equal(out.includes('skipSym'), false);
    assert.equal(out.includes('__proto__'), false);
    assert.equal(out.includes('constructor'), false);
    assert.equal(out.includes('prototype'), false);
    assert.equal(encodeToon({}), '');
    assert.equal(encodeToon(undefined), 'null');
    assert.equal(encodeToon([]), '[0]:');
  });

  it('2. matches O(N) isNumericLikeStringLinear, scalar/key quoting, control-byte stripping, and two-pass HTML comment neutralization', () => {
    const numericLike = [
      '0', '42', '01', '0x1f', '0x10', '0o755', '0b1010',
      '3.14', '-3.14', '+1', '.5', '1e-6', '100_000', '2026-12-23',
    ];
    for (const s of numericLike) {
      assert.equal(isNumericLikeStringLinear(s), true, `Expected numeric-like: ${s}`);
      assert.equal(encodeToon(s), `"${s}"`, `Expected quoted numeric-like scalar: ${s}`);
    }
    for (const nonNum of ['F-01', 'src/auth.js', 'v1.2.0', 'DEAL-001', 'draft-only']) {
      assert.equal(isNumericLikeStringLinear(nonNum), false, `Expected non-numeric: ${nonNum}`);
      assert.equal(encodeToon(nonNum), nonNum, `Expected unquoted identifier: ${nonNum}`);
    }

    // Reserved literals, whitespace, special chars, and escapes
    assert.equal(encodeToon(''), '""');
    assert.equal(encodeToon('true'), '"true"');
    assert.equal(encodeToon('null'), '"null"');
    assert.equal(encodeToon(' leading'), '" leading"');
    assert.equal(encodeToon('-dash'), '"-dash"');
    assert.equal(encodeToon('#hash'), '"#hash"');
    assert.equal(encodeToon('a,b'), '"a,b"');
    assert.equal(encodeToon('a:b'), '"a:b"');
    assert.equal(encodeToon('line1\nline2\t"q"\\x'), '"line1\\nline2\\t\\"q\\"\\\\x"');

    // Control-byte stripping + lone surrogate replacement + two-pass board marker neutralization on BOTH keys and values
    const openTok = '<!' + '--';
    const closeTok = '--' + '>';
    const adversarial = {
      [`key${openTok}x${closeTok}`]: `a\x00b\x07c${openTok}---> ${openTok}----> ---> ${closeTok}${openTok}\uD800ok`,
    };
    const encoded = encodeToon(adversarial);
    assert.equal(encoded.includes(openTok), false, 'Must neutralize all HTML comment open delimiters');
    assert.equal(encoded.includes(closeTok), false, 'Must neutralize all HTML comment close delimiters');
    assert.equal(encoded.includes('\x00'), false, 'Must strip NUL bytes');
    assert.equal(encoded.includes('\x07'), false, 'Must strip C0 control bytes');
    assert.ok(encoded.includes('\uFFFD'), 'Must replace lone UTF-16 surrogates with U+FFFD');
    assert.ok(encoded.includes('<!- -'), 'Must neutralize open markers to <!- -');
    assert.ok(encoded.includes('- ->'), 'Must neutralize close markers to - ->');
  });

  it('3. collapses uniform primitive-object arrays to tabular form and falls back losslessly for non-uniform/nested arrays', () => {
    const uniform = [
      { id: 'D-01', stage: 'proposal', acv: 48000, verified: true },
      { verified: false, acv: 24000, stage: 'discovery', id: 'D-02' }, // different key insertion order
    ];
    assert.deepEqual(isUniformPrimitiveObjectArray(uniform), {
      uniform: true,
      columns: ['id', 'stage', 'acv', 'verified'],
    });
    const toon = encodeToon({ deals: uniform });
    assert.equal(
      toon,
      [
        'deals[2]{id,stage,acv,verified}:',
        '  D-01,proposal,48000,true',
        '  D-02,discovery,24000,false',
      ].join('\n')
    );

    // Pipe and tab delimiters declare delimiter marker inside length bracket
    const pipeToon = encodeToon({ deals: uniform }, { delimiter: '|' });
    assert.ok(pipeToon.startsWith('deals[2|]{id|stage|acv|verified}:\n  D-01|proposal|48000|true'));

    // Non-uniform & nested arrays fall back losslessly to YAML-style list items
    const mixed = {
      events: [
        { id: 'E-01', tags: ['a', 'b'] },
        { id: 'E-02', detail: { round: 2 } },
        {},
      ],
    };
    const mixedToon = encodeToon(mixed);
    assert.ok(mixedToon.includes('events[3]:'));
    assert.ok(mixedToon.includes('  - id: E-01\n    tags[2]: a,b'));
    assert.ok(mixedToon.includes('  - id: E-02\n    detail:\n      round: 2'));
    assert.ok(mixedToon.includes('\n  -'));
  });

  it('4. enforces active-ancestor cycle rejection, MAX_TOON_DEPTH=16, invalid delimiter rejection, and permits shared DAG refs', () => {
    const shared = { tier: 'enterprise', verified: true };
    const dag = { primary: shared, secondary: shared };
    assert.doesNotThrow(() => encodeToon(dag));

    const cyc = { name: 'loop' };
    cyc.self = cyc;
    assert.throws(
      () => encodeToon(cyc),
      (err) => err instanceof ToonFormatError && err.code === 'CIRCULAR_REFERENCE'
    );

    // Build depth 17 (> MAX_TOON_DEPTH = 16)
    let deep = { leaf: 'x' };
    for (let i = 0; i < MAX_TOON_DEPTH; i += 1) {
      deep = { child: deep };
    }
    assert.throws(
      () => encodeToon(deep),
      (err) => err instanceof ToonFormatError && err.code === 'MAX_DEPTH_EXCEEDED'
    );

    assert.throws(
      () => encodeToon({ a: 1 }, { delimiter: ';' }),
      (err) => err instanceof ToonFormatError && err.code === 'INVALID_DELIMITER'
    );
  });

  it('5. caps payloads structurally via capToonPayload without mutating input, slicing mid-line, or leaving stale [N] counts', () => {
    const rows = Array.from({ length: 120 }, (_, i) => ({
      id: `CTRL-${String(i + 1).padStart(3, '0')}`,
      domain: 'encryption',
      status: 'verified',
      source: '.tinfoil.json',
      summary: `Deterministic control evidence record number ${i + 1} verified in repository`,
    }));
    const payload = { ok: true, command: 'collect', controls: rows };
    const snapshot = JSON.stringify(payload);

    const capped = capToonPayload(payload, MAX_TOON_OUTPUT_BYTES - 1);
    assert.equal(JSON.stringify(payload), snapshot, 'capToonPayload must never mutate caller payload');
    assert.ok(Buffer.byteLength(`${capped}\n`, 'utf8') <= MAX_TOON_OUTPUT_BYTES);
    assert.ok(capped.includes('truncated: true'));
    assert.ok(capped.includes('omittedRows: '));

    const rowCounts = countToonTabularRows(capped, 'controls');
    assert.equal(rowCounts.found, true, 'Expected controls tabular header');
    assert.equal(rowCounts.declared, rowCounts.actual, 'Declared [N] count must exactly match emitted row count');
    assert.ok(rowCounts.actual > 0 && rowCounts.actual < rows.length);

    // Stage B: oversized UTF-8 string with multi-byte emoji clamped cleanly on codepoint boundary
    const bigStr = { ok: true, command: 'note', body: '🛡️'.repeat(400) };
    const cappedStr = capToonPayload(bigStr, 256);
    assert.ok(Buffer.byteLength(cappedStr, 'utf8') <= 256);
    assert.equal(cappedStr.includes('\uFFFD'), false, 'UTF-8 clamping must never split surrogate pairs');

    // Stage C: tight budget falls back cleanly to minimal valid envelope
    const tight = capToonPayload({ ok: true, command: 'status', a: 'x'.repeat(200), b: 'y'.repeat(200) }, 64);
    assert.ok(Buffer.byteLength(tight, 'utf8') <= 64);
    assert.ok(tight.includes('truncated: true'));

    // Fail-closed invalid maxBytes
    assert.throws(
      () => capToonPayload({ ok: true }, 32),
      (err) => err instanceof ToonFormatError && err.code === 'INVALID_MAX_BYTES'
    );
  });

  it('6. validates parseOutputFormatFlag & resolveCliOutputFormat fail-closed', () => {
    assert.equal(parseOutputFormatFlag(undefined), 'json');
    assert.equal(parseOutputFormatFlag('json'), 'json');
    assert.equal(parseOutputFormatFlag('TOON'), 'toon');
    assert.equal(resolveCliOutputFormat({ toon: true }), 'toon');
    assert.equal(resolveCliOutputFormat({ json: true }), 'json');
    assert.equal(resolveCliOutputFormat({ format: 'toon' }), 'toon');
    assert.equal(resolveCliOutputFormat({ format: 'json', json: true }), 'json');

    for (const bad of ['', 'yaml', 'csv', 'xml', 'bogus', 123]) {
      assert.throws(
        () => parseOutputFormatFlag(bad),
        (err) => err instanceof ToonFormatError && err.code === 'INVALID_OUTPUT_FORMAT'
      );
    }
    for (const conflict of [
      { json: true, toon: true },
      { json: true, format: 'toon' },
      { toon: true, format: 'json' },
    ]) {
      assert.throws(
        () => resolveCliOutputFormat(conflict),
        (err) => err instanceof ToonFormatError && err.code === 'CONFLICTING_FORMAT_FLAGS'
      );
    }
  });
});

describe('DealMaker Real Fixture Empirical $0.00 Savings & Anti-Double-Truncation Proof', () => {
  it('7. proves >= 30% UTF-8 byte & token savings on real DealMaker tabular outputs and strictly more rows under 8192 B than compact JSON', (t) => {
    const sb = makeSandbox(t);
    seedDealMakerWorkspace(sb.cwd, { dealCount: 60, controlCount: 60 });

    // Real Fixture A: evidence-loader.js collectEvidence() controls + facts tables
    const evidence = evidenceLoader.collectEvidence({ cwd: sb.cwd, env: sb.env });
    const controlsTable = {
      schemaVersion: evidence.schemaVersion,
      compartment: evidence.compartment,
      controls: evidence.controls,
    };
    const controlsSavings = estimateToonSavings(controlsTable);
    assert.ok(
      controlsSavings.savedPct >= 30,
      `Expected >= 30% savings on real DealMaker controls table, got ${controlsSavings.savedPct}% (${controlsSavings.jsonBytes}B -> ${controlsSavings.toonBytes}B)`
    );
    assert.ok(controlsSavings.estToonTokens < controlsSavings.estJsonTokens);

    // Real Fixture B: gate-auditors.js auditPipeline() uniform deal ledger summary rows
    const pipeAudit = gateAuditors.auditPipeline({}, { cwd: sb.cwd, env: sb.env });
    const dealRowsPayload = {
      ok: pipeAudit.ok,
      command: pipeAudit.command,
      compartment: pipeAudit.compartment,
      deals: pipeAudit.deals.map((d) => ({
        id: d.id,
        accountSlug: d.accountSlug,
        stage: d.stage,
        acvUsd: d.acvUsd,
        winProbabilityPct: d.winProbabilityPct,
        verifiedProbabilityPct: d.verifiedProbabilityPct,
        rawWeightedAcvUsd: d.rawWeightedAcvUsd,
        verifiedWeightedAcvUsd: d.verifiedWeightedAcvUsd,
        flagged: d.flagged,
      })),
    };
    const dealSavings = estimateToonSavings(dealRowsPayload);
    assert.ok(
      dealSavings.savedPct >= 30,
      `Expected >= 30% savings on real DealMaker pipeline deals table, got ${dealSavings.savedPct}% (${dealSavings.jsonBytes}B -> ${dealSavings.toonBytes}B)`
    );

    // Anti-Double-Truncation Row-Density Proof under exact 8,192 B Axis A ceiling:
    // Feed oversized 60-row controls payload directly into capJsonPayload(8191) vs capToonPayload(8191)
    assert.ok(
      controlsSavings.jsonBytes > MAX_TOON_OUTPUT_BYTES,
      `Fixture must exceed 8192 B in compact JSON to prove capping row density (got ${controlsSavings.jsonBytes}B)`
    );
    const jsonCapped = capJsonPayload(controlsTable, MAX_TOON_OUTPUT_BYTES - 1);
    const toonCapped = capToonPayload(controlsTable, MAX_TOON_OUTPUT_BYTES - 1);
    assert.ok(Buffer.byteLength(`${jsonCapped}\n`, 'utf8') <= MAX_TOON_OUTPUT_BYTES);
    assert.ok(Buffer.byteLength(`${toonCapped}\n`, 'utf8') <= MAX_TOON_OUTPUT_BYTES);

    const jsonRowsKept = JSON.parse(jsonCapped).controls.length;
    const toonRowsInfo = countToonTabularRows(toonCapped, 'controls');
    assert.equal(toonRowsInfo.declared, toonRowsInfo.actual);
    assert.ok(
      toonRowsInfo.actual > jsonRowsKept,
      `TOON must fit strictly more rows under 8192 B than compact JSON (TOON=${toonRowsInfo.actual} vs JSON=${jsonRowsKept})`
    );
  });
});

describe('DealMaker Target CLI Surfaces (--format toon, --toon, --json & Fail-Closed Guards)', () => {
  it('8. wires --format toon and --toon on engine/deal-engine.js with <= 8192 B cap, 100% --json/disk compatibility, and fail-closed conflicts', (t) => {
    const sb = makeSandbox(t);
    seedDealMakerWorkspace(sb.cwd, { dealCount: 15, controlCount: 15 });

    // status --format toon & --toon
    const statusToon = runNodeCli(DEAL_ENGINE_CLI, ['status', '--cwd', sb.cwd, '--format', 'toon'], { cwd: sb.cwd, env: sb.env });
    assert.equal(statusToon.status, 0, statusToon.stderr);
    assert.ok(Buffer.byteLength(statusToon.stdout, 'utf8') <= MAX_TOON_OUTPUT_BYTES);
    assert.ok(statusToon.stdout.includes('command: status'));
    assert.ok(statusToon.stdout.includes('items[3]{id,status,synced,fallbackUsed,source,version}:'));

    const statusShorthand = runNodeCli(DEAL_ENGINE_CLI, ['status', '--cwd', sb.cwd, '--toon'], { cwd: sb.cwd, env: sb.env });
    assert.equal(statusShorthand.status, 0, statusShorthand.stderr);
    assert.equal(statusShorthand.stdout, statusToon.stdout);

    // datasets query --format toon caps AFTER TOON encoding (strictly more rows than JSON when large)
    const dsJson = runNodeCli(
      DEAL_ENGINE_CLI,
      ['datasets', 'query', '--dataset', 'compliance-rubrics', '--limit', '50', '--cwd', sb.cwd, '--json'],
      { cwd: sb.cwd, env: sb.env }
    );
    const dsToon = runNodeCli(
      DEAL_ENGINE_CLI,
      ['datasets', 'query', '--dataset', 'compliance-rubrics', '--limit', '50', '--cwd', sb.cwd, '--format', 'toon'],
      { cwd: sb.cwd, env: sb.env }
    );
    assert.equal(dsJson.status, 0, dsJson.stderr);
    assert.equal(dsToon.status, 0, dsToon.stderr);
    assert.ok(Buffer.byteLength(dsToon.stdout, 'utf8') <= MAX_TOON_OUTPUT_BYTES);
    assert.ok(dsToon.stdout.includes('command: datasets'));

    // autofill-questionnaire --format toon with --out writes pure JSON on disk while stdout is TOON
    const qRes = runNodeCli(
      DEAL_ENGINE_CLI,
      ['autofill-questionnaire', '--framework', 'sig-lite', '--cwd', sb.cwd, '--out', '.local/q-out.json', '--format', 'toon'],
      { cwd: sb.cwd, env: sb.env }
    );
    assert.equal(qRes.status, 0, qRes.stderr);
    assert.ok(Buffer.byteLength(qRes.stdout, 'utf8') <= MAX_TOON_OUTPUT_BYTES);
    assert.ok(qRes.stdout.includes('command: autofill-questionnaire'));
    const diskQ = JSON.parse(fs.readFileSync(path.join(sb.cwd, '.local/q-out.json'), 'utf8'));
    assert.equal(diskQ.ok, true);
    assert.equal(diskQ.command, 'autofill-questionnaire');

    // export-proposal --format both --toon writes .md & .json on disk while stdout is TOON
    const expToon = runNodeCli(
      DEAL_ENGINE_CLI,
      ['export-proposal', '--cwd', sb.cwd, '--format', 'both', '--toon', '--input-json', JSON.stringify({ accountSlug: 'toon-pilot' })],
      { cwd: sb.cwd, env: sb.env }
    );
    assert.equal(expToon.status, 0, expToon.stderr);
    assert.ok(Buffer.byteLength(expToon.stdout, 'utf8') <= MAX_TOON_OUTPUT_BYTES);
    assert.ok(expToon.stdout.includes('command: export-proposal'));
    assert.ok(expToon.stdout.includes('artifacts[2]{path,format,bytes,sha256}:'));
    assert.ok(fs.existsSync(path.join(sb.cwd, '.local/toon-pilot-proposal.md')));
    assert.doesNotThrow(() => JSON.parse(fs.readFileSync(path.join(sb.cwd, '.local/toon-pilot-proposal.json'), 'utf8')));

    // Fail-closed unknown --format and contradictory flags
    for (const badArgs of [
      ['status', '--cwd', sb.cwd, '--format', 'yaml'],
      ['status', '--cwd', sb.cwd, '--format', 'bogus'],
      ['status', '--cwd', sb.cwd, '--json', '--format', 'toon'],
      ['status', '--cwd', sb.cwd, '--json', '--toon'],
      ['status', '--cwd', sb.cwd, '--toon', '--format', 'json'],
      ['export-proposal', '--cwd', sb.cwd, '--json', '--toon', '--format', 'both'],
    ]) {
      const bad = runNodeCli(DEAL_ENGINE_CLI, badArgs, { cwd: sb.cwd, env: sb.env });
      assert.notEqual(bad.status, 0, `Expected fail-closed non-zero exit for args: ${badArgs.join(' ')}`);
    }
  });

  it('9. wires --format toon and --toon on engine/gate-auditors.js with <= 8192 B cap and fail-closed validation', (t) => {
    const sb = makeSandbox(t);
    seedDealMakerWorkspace(sb.cwd, { dealCount: 30, controlCount: 10 });

    // lint-outreach --format toon
    const lintToon = runNodeCli(
      GATE_AUDITORS_CLI,
      [
        'lint-outreach',
        '--cwd', sb.cwd,
        '--format', 'toon',
        '--input-json', JSON.stringify({
          accountSlug: 'northstar',
          draft: 'Just circling back for a quick 15-minute chat to revolutionize your workflow with SOC 2 certified magic!',
        }),
      ],
      { cwd: sb.cwd, env: sb.env }
    );
    assert.equal(lintToon.status, 0, lintToon.stderr);
    assert.ok(Buffer.byteLength(lintToon.stdout, 'utf8') <= MAX_TOON_OUTPUT_BYTES);
    assert.ok(lintToon.stdout.includes('command: lint-outreach'));
    assert.ok(lintToon.stdout.includes('findings['), 'Expected tabular findings table in TOON output');

    // audit-pipeline --toon & --json
    const pipeToon = runNodeCli(GATE_AUDITORS_CLI, ['audit-pipeline', '--cwd', sb.cwd, '--toon'], { cwd: sb.cwd, env: sb.env });
    const pipeJson = runNodeCli(GATE_AUDITORS_CLI, ['audit-pipeline', '--cwd', sb.cwd, '--json'], { cwd: sb.cwd, env: sb.env });
    assert.equal(pipeToon.status, 0, pipeToon.stderr);
    assert.equal(pipeJson.status, 0, pipeJson.stderr);
    assert.ok(Buffer.byteLength(pipeToon.stdout, 'utf8') <= MAX_TOON_OUTPUT_BYTES);
    assert.ok(Buffer.byteLength(pipeJson.stdout, 'utf8') <= MAX_TOON_OUTPUT_BYTES);
    assert.ok(pipeToon.stdout.includes('command: audit-pipeline'));
    assert.equal(JSON.parse(pipeJson.stdout).command, 'audit-pipeline');

    // verify-objections --format toon
    const objToon = runNodeCli(GATE_AUDITORS_CLI, ['verify-objections', '--cwd', sb.cwd, '--format', 'toon'], { cwd: sb.cwd, env: sb.env });
    assert.equal(objToon.status, 0, objToon.stderr);
    assert.ok(Buffer.byteLength(objToon.stdout, 'utf8') <= MAX_TOON_OUTPUT_BYTES);
    assert.ok(objToon.stdout.includes('command: verify-objections'));

    // Fail-closed invalid & conflicting flags
    for (const badArgs of [
      ['audit-pipeline', '--cwd', sb.cwd, '--format', 'csv'],
      ['audit-pipeline', '--cwd', sb.cwd, '--json', '--format', 'toon'],
      ['audit-pipeline', '--cwd', sb.cwd, '--json', '--toon'],
      ['audit-pipeline', '--cwd', sb.cwd, '--toon', '--format', 'json'],
    ]) {
      const bad = runNodeCli(GATE_AUDITORS_CLI, badArgs, { cwd: sb.cwd, env: sb.env });
      assert.notEqual(bad.status, 0, `Expected non-zero exit for gate-auditors args: ${badArgs.join(' ')}`);
    }
  });

  it('10. wires --format toon and --toon on engine/evidence-loader.js with <= 8192 B cap, read-only stores, and fail-closed validation', (t) => {
    const sb = makeSandbox(t);
    seedDealMakerWorkspace(sb.cwd, { dealCount: 8, controlCount: 35 });

    const beforeRedline = fs.readFileSync(path.join(sb.cwd, '.redline.json'), 'utf8');
    const beforeDealmaker = fs.readFileSync(path.join(sb.cwd, '.dealmaker.json'), 'utf8');

    const evToon = runNodeCli(EVIDENCE_LOADER_CLI, ['collect', '--cwd', sb.cwd, '--format', 'toon'], { cwd: sb.cwd, env: sb.env });
    const evShort = runNodeCli(EVIDENCE_LOADER_CLI, ['--cwd', sb.cwd, '--toon'], { cwd: sb.cwd, env: sb.env });
    const evJson = runNodeCli(EVIDENCE_LOADER_CLI, ['--cwd', sb.cwd, '--json'], { cwd: sb.cwd, env: sb.env });

    assert.equal(evToon.status, 0, evToon.stderr);
    assert.equal(evShort.status, 0, evShort.stderr);
    assert.equal(evJson.status, 0, evJson.stderr);
    assert.equal(evToon.stdout, evShort.stdout);
    assert.ok(Buffer.byteLength(evToon.stdout, 'utf8') <= MAX_TOON_OUTPUT_BYTES);
    assert.ok(Buffer.byteLength(evJson.stdout, 'utf8') <= MAX_TOON_OUTPUT_BYTES);
    assert.ok(evToon.stdout.includes('controls['), 'Expected controls tabular block in TOON output');
    assert.equal(JSON.parse(evJson.stdout).source, 'workspace-evidence');

    // On-disk stores remain 100% untouched
    assert.equal(fs.readFileSync(path.join(sb.cwd, '.redline.json'), 'utf8'), beforeRedline);
    assert.equal(fs.readFileSync(path.join(sb.cwd, '.dealmaker.json'), 'utf8'), beforeDealmaker);

    // Fail-closed invalid & conflicting flags
    for (const badArgs of [
      ['--cwd', sb.cwd, '--format', 'bogus'],
      ['--cwd', sb.cwd, '--json', '--format', 'toon'],
      ['--cwd', sb.cwd, '--json', '--toon'],
      ['--cwd', sb.cwd, '--toon', '--format', 'json'],
    ]) {
      const bad = runNodeCli(EVIDENCE_LOADER_CLI, badArgs, { cwd: sb.cwd, env: sb.env });
      assert.notEqual(bad.status, 0, `Expected non-zero exit for evidence-loader args: ${badArgs.join(' ')}`);
    }
  });
});
