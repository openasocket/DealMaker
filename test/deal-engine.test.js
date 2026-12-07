'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const evidenceLoader = require('../engine/evidence-loader');
const dealEngine = require('../engine/deal-engine');
const gateAuditors = require('../engine/gate-auditors');
const { HARD_COPY_LOCK_RECOMMENDATION } = require('../hooks/ledger');

const ENGINE_CLI_PATH = path.resolve(__dirname, '../engine/deal-engine.js');

function makeSandbox(t = null) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dealmaker-engine-')));
  const homeDir = path.join(base, 'home');
  const cwd = path.join(base, 'repo');
  const crewDir = path.join(base, 'crew-config');
  const stateDir = path.join(base, 'state');
  const outsideDir = path.join(base, 'outside');

  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(cwd, { recursive: true });
  fs.mkdirSync(crewDir, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });

  const env = {
    PATH: process.env.PATH || '',
    HOME: homeDir,
    USERPROFILE: homeDir,
    XDG_CONFIG_HOME: path.join(homeDir, '.config'),
    CREW_CONFIG_DIR: crewDir,
    DEALMAKER_STATE_DIR: stateDir,
    CREW_ACTIVE_PERSONA: 'dealmaker',
  };

  const sandbox = {
    base,
    homeDir,
    cwd,
    crewDir,
    stateDir,
    outsideDir,
    env,
    cleanup() {
      fs.rmSync(base, { recursive: true, force: true });
    },
  };
  if (t && typeof t.after === 'function') {
    t.after(() => sandbox.cleanup());
  }
  return sandbox;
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

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function snapshotWorkspaceFiles(root, relPaths) {
  const snap = {};
  for (const rel of relPaths) {
    const full = path.join(root, rel);
    snap[rel] = {
      exists: fs.existsSync(full),
      sha256: fs.existsSync(full) ? sha256File(full) : null,
      raw: fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : null,
    };
  }
  return snap;
}

function assertSnapshotUnchanged(root, snap) {
  for (const [rel, before] of Object.entries(snap)) {
    const full = path.join(root, rel);
    const existsNow = fs.existsSync(full);
    assert.equal(existsNow, before.exists, `Expected ${rel} existence to remain unchanged`);
    if (before.exists) {
      assert.equal(sha256File(full), before.sha256, `Peer/store file ${rel} must NEVER be mutated`);
      assert.equal(fs.readFileSync(full, 'utf8'), before.raw, `Byte contents of ${rel} changed`);
    }
  }
}

function runCli(args, { cwd, env } = {}) {
  const res = spawnSync(process.execPath, [ENGINE_CLI_PATH, ...args], {
    cwd,
    env,
    encoding: 'utf8',
    timeout: 15000,
  });
  return {
    status: res.status,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
    error: res.error || null,
  };
}

function seedRichWorkspace(cwd, { certifiedSoc2 = false, highPrismRisk = false } = {}) {
  writeJson(cwd, '.dealmaker.json', {
    shared: true,
    persona: 'quincy',
    compartment: 'commercial',
    externalSendPolicy: 'confirm-always',
    icpDefinition: {
      targetSegments: ['B2B SaaS 50-500 seats', 'Regulated FinTech Engineering'],
      buyerRoles: ['VP Engineering', 'CISO', 'Head of Platform'],
      requiredPainTriggers: ['Manual security questionnaire backlog', 'Audit readiness drift'],
      disqualifiers: ['Consumer B2C hobby app', 'Free-only student project'],
    },
    shippedCapabilities: [
      'Deterministic local ICP qualification rubric',
      'Evidence-grounded security questionnaire autofiller',
      'Read-only VIBES provenance inspection',
    ],
    roadmapDoNotPromise: [
      'Autonomous Salesforce bi-directional write sync',
      'Zero-touch FedRAMP High multi-region enclave',
    ],
    deals: [],
    objectionPlaybook: [],
  });

  const redlineObj = {
    compliancePosture: HARD_COPY_LOCK_RECOMMENDATION,
    approvedClaims: [
      'Control Readiness & Pre-Assessment Evidence backed by repository controls',
      'DPA and Standard Contractual Clauses available on request',
    ],
    blockedClaims: [
      'Guaranteed zero-breach SLA',
      'Unconditional unlimited liability',
    ],
    requiredClauses: ['Mutual NDA', 'Data Processing Addendum'],
    dpaAvailable: true,
    msaAvailable: true,
    subprocessors: ['CloudStorageCo', 'TelemetryVault'],
    slaBounds: {
      uptimeTargetPct: 99.9,
      breachNotificationHours: 48,
      supportResponseHours: 4,
    },
    dataResidency: ['us-east-1', 'eu-central-1'],
    auditorAttestations: certifiedSoc2
      ? [
          {
            framework: 'SOC 2 Type II',
            auditor: 'Independent CPA Assurance LLP',
            status: 'active',
            verified: true,
            expiresAt: '2099-12-31T00:00:00Z',
            reportId: 'SOC2-2099-001',
          },
        ]
      : [],
  };
  writeJson(cwd, '.redline.json', redlineObj);

  writeJson(cwd, '.infrasmith.json', {
    regions: ['us-east-1', 'eu-central-1'],
    iacTools: ['Terraform', 'Docker'],
    backupPolicy: 'Daily encrypted snapshots with 30-day retention and automated restore drills',
    observability: ['Structured audit logs', 'Prometheus metrics'],
    rollbackVerified: true,
    encryption: {
      atRest: 'AES-256-GCM via KMS',
      inTransit: 'TLS 1.3 enforced',
    },
    slaBounds: {
      uptimeTargetPct: 99.9,
      rtoHours: 4,
      rpoHours: 1,
    },
  });

  writeJson(cwd, '.tinfoil.json', {
    encryption: 'AES-256 at rest and TLS 1.3 in transit with automated key rotation',
    accessControl: 'SSO with phishing-resistant MFA and least-privilege RBAC',
    secretScanning: 'Pre-commit and CI secret scanning blocking credential leaks',
    auditLogging: 'Append-only structured security audit logs retained 365 days',
    vulnerabilityPolicy: {
      summary: 'Coordinated vulnerability disclosure with 24h triage SLA',
      breachNotificationHours: 48,
    },
    dataHandling: 'Tenant isolation with zero training on customer data',
  });

  writeJson(cwd, '.storyteller.json', {
    positioning: ['Evidence-grounded B2B revenue operations without vaporware'],
    proofPoints: [
      'Zero external runtime dependencies in local deal engine',
      'Deterministic guardrails verified in automated test suite',
    ],
    forbiddenClaims: [
      '10x revenue overnight',
      'autonomous AI closes deals with zero humans',
    ],
    shippedCapabilities: [
      'Dual Adaptive Markdown and JSON proposal export',
    ],
  });

  writeJson(cwd, '.measureup.json', {
    maxDiscountPct: 15,
    minGrossMarginPct: 75,
    baseGrossMarginPct: 88,
    minPilotAcvUsd: 12000,
  });

  writeJson(cwd, '.ai-audit/manifest.json', {
    attestations: [{ id: 'att-1' }, { id: 'att-2' }],
    latestPrismRisk: highPrismRisk ? 'high' : 'low',
  });
  writeText(
    cwd,
    '.ai-audit/annotations.jsonl',
    `${JSON.stringify({ id: 'ann-1', prismRisk: highPrismRisk ? 'high' : 'low' })}\n`
  );

  writeText(
    cwd,
    'SECURITY.md',
    [
      '# Security Policy',
      '',
      '## Supported Versions',
      'Current major release receives security patches.',
      '',
      '## Reporting a Vulnerability',
      'Responsible disclosure reports receive initial triage response within 24 hours.',
      'Confirmed security breach notification occurs within 48 hours.',
    ].join('\n')
  );

  writeText(
    cwd,
    'PRIVACY.md',
    [
      '# Privacy Policy',
      'Local-first zero telemetry posture. Data retention terms and GDPR/CCPA deletion request rights are documented.',
    ].join('\n')
  );

  writeText(
    cwd,
    'SLA.md',
    [
      '# Service Level Agreement',
      'Uptime availability target: 99.9%.',
      'Recovery Time Objective (RTO): 4 hours.',
      'Recovery Point Objective (RPO): 1 hour.',
      'P1 support response time: 4 hours.',
    ].join('\n')
  );

  writeText(cwd, 'LICENSE', 'MIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy.\n');

  writeJson(cwd, 'package.json', {
    name: 'sandbox-product',
    version: '1.0.0',
    license: 'MIT',
    engines: { node: '>=18' },
    scripts: { test: 'node --test test/*.test.js' },
  });

  writeText(
    cwd,
    'Dockerfile',
    [
      'FROM node:20-alpine@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef AS builder',
      'FROM node:20-alpine@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      'USER node',
      'HEALTHCHECK CMD node -e "process.exit(0)"',
    ].join('\n')
  );

  writeText(
    cwd,
    '.github/workflows/ci.yml',
    [
      'name: CI',
      'permissions:',
      '  contents: read',
      'jobs:',
      '  test:',
      '    steps:',
      '      - uses: actions/checkout@0123456789abcdef0123456789abcdef01234567',
      '      - run: npm test',
      '      - run: npm audit',
    ].join('\n')
  );

  writeText(
    cwd,
    'infra/main.tf',
    [
      'resource "aws_s3_bucket" "data" {',
      '  server_side_encryption = "AES256"',
      '  versioning { enabled = true }',
      '  logging { target_prefix = "audit/" }',
      '}',
      '# tls_1_3 enforce_https',
    ].join('\n')
  );
}

describe('DealMaker Deterministic Local Deal Engine (Phase 1 Test Suite)', () => {
  let sb;

  beforeEach(() => {
    sb = makeSandbox();
  });

  afterEach(() => {
    sb.cleanup();
  });

  // -------------------------------------------------------------------------
  // 1. ICP Scoring Golden Vectors (score-icp)
  // -------------------------------------------------------------------------
  describe('1. ICP Scoring Golden Vectors (score-icp)', () => {
    it('classifies QUALIFIED (>= 70), BORDERLINE (50-69), and DISQUALIFIED (< 50) accurately on points scale', () => {
      seedRichWorkspace(sb.cwd);

      // Golden vector: QUALIFIED (85/100)
      const qualified = dealEngine.scoreIcp(
        {
          accountSlug: 'acme-fintech',
          segment: 'Regulated FinTech Engineering',
          buyerRole: 'VP Engineering',
          painTrigger: 'Manual security questionnaire backlog',
          segmentMatch: 25,
          authorityMatch: 20,
          painTriggerVerified: 25,
          budgetTimelineFit: 15,
        },
        { cwd: sb.cwd, env: sb.env }
      );
      assert.equal(qualified.ok, true);
      assert.equal(qualified.score, 85);
      assert.equal(qualified.verdict, 'QUALIFIED');
      assert.equal(qualified.disqualified, false);
      assert.equal(qualified.disqualifierHit, false);
      assert.deepEqual(qualified.breakdown, {
        segmentMatch: 25,
        authorityMatch: 20,
        painTriggerVerified: 25,
        budgetTimelineFit: 15,
      });
      assert.equal(qualified.pushback, null);
      assert.equal(qualified.externalMessageStatus, 'draft-only');

      // Boundary QUALIFIED (exact 70/100)
      const boundaryQualified = dealEngine.scoreIcp(
        {
          accountSlug: 'edge-70',
          segmentMatch: 20,
          authorityMatch: 15,
          painTriggerVerified: 25,
          budgetTimelineFit: 10,
        },
        { cwd: sb.cwd, env: sb.env }
      );
      assert.equal(boundaryQualified.score, 70);
      assert.equal(boundaryQualified.verdict, 'QUALIFIED');

      // Golden vector: BORDERLINE (60/100, exact lower boundary 50/100, upper boundary 69/100)
      const borderline60 = dealEngine.scoreIcp(
        {
          accountSlug: 'mid-tier-co',
          segmentMatch: 20,
          authorityMatch: 15,
          painTriggerVerified: 10,
          budgetTimelineFit: 15,
        },
        { cwd: sb.cwd, env: sb.env }
      );
      assert.equal(borderline60.score, 60);
      assert.equal(borderline60.verdict, 'BORDERLINE');
      assert.equal(borderline60.disqualified, false);
      assert.ok(
        borderline60.missingVerificationQuestion && borderline60.missingVerificationQuestion.includes('pain'),
        'BORDERLINE should surface verification question for weakest dimension (painTriggerVerified)'
      );

      const boundary50 = dealEngine.scoreIcp(
        {
          accountSlug: 'edge-50',
          segmentMatch: 15,
          authorityMatch: 10,
          painTriggerVerified: 15,
          budgetTimelineFit: 10,
        },
        { cwd: sb.cwd, env: sb.env }
      );
      assert.equal(boundary50.score, 50);
      assert.equal(boundary50.verdict, 'BORDERLINE');

      const boundary69 = dealEngine.scoreIcp(
        {
          accountSlug: 'edge-69',
          segmentMatch: 20,
          authorityMatch: 19,
          painTriggerVerified: 20,
          budgetTimelineFit: 10,
        },
        { cwd: sb.cwd, env: sb.env }
      );
      assert.equal(boundary69.score, 69);
      assert.equal(boundary69.verdict, 'BORDERLINE');

      // Golden vector: DISQUALIFIED (boundary 49/100 and low 30/100)
      const boundary49 = dealEngine.scoreIcp(
        {
          accountSlug: 'edge-49',
          segmentMatch: 15,
          authorityMatch: 14,
          painTriggerVerified: 10,
          budgetTimelineFit: 10,
        },
        { cwd: sb.cwd, env: sb.env }
      );
      assert.equal(boundary49.score, 49);
      assert.equal(boundary49.verdict, 'DISQUALIFIED');
      assert.equal(boundary49.disqualified, true);
      assert.equal(boundary49.pushback.severity, 'critical');

      const low30 = dealEngine.scoreIcp(
        {
          accountSlug: 'weak-fit',
          segmentMatch: 10,
          authorityMatch: 5,
          painTriggerVerified: 10,
          budgetTimelineFit: 5,
        },
        { cwd: sb.cwd, env: sb.env }
      );
      assert.equal(low30.score, 30);
      assert.equal(low30.verdict, 'DISQUALIFIED');
      assert.equal(low30.disqualified, true);
    });

    it('forces instant score = 0 and DISQUALIFIED on explicit or ledger-matched disqualifierHit', () => {
      seedRichWorkspace(sb.cwd);

      // Explicit disqualifierHit overrides 100/100 raw points
      const explicitDisq = dealEngine.scoreIcp(
        {
          accountSlug: 'perfect-but-disqualified',
          segmentMatch: 25,
          authorityMatch: 25,
          painTriggerVerified: 30,
          budgetTimelineFit: 20,
          disqualifierHit: true,
          disqualifierReason: 'Requires unsupported on-prem air-gapped mainframe fork',
        },
        { cwd: sb.cwd, env: sb.env }
      );
      assert.equal(explicitDisq.score, 0);
      assert.equal(explicitDisq.verdict, 'DISQUALIFIED');
      assert.equal(explicitDisq.disqualified, true);
      assert.equal(explicitDisq.disqualifierHit, true);
      assert.deepEqual(explicitDisq.breakdown, {
        segmentMatch: 0,
        authorityMatch: 0,
        painTriggerVerified: 0,
        budgetTimelineFit: 0,
      });
      assert.equal(explicitDisq.pushback.severity, 'critical');
      assert.equal(explicitDisq.externalMessageStatus, 'draft-only');

      // Qualitative match against .dealmaker.json icpDefinition.disqualifiers
      const ledgerDisq = dealEngine.scoreIcp(
        {
          accountSlug: 'hobby-app',
          segment: 'Consumer B2C hobby app',
          segmentMatch: 25,
          authorityMatch: 25,
          painTriggerVerified: 30,
          budgetTimelineFit: 20,
        },
        { cwd: sb.cwd, env: sb.env }
      );
      assert.equal(ledgerDisq.score, 0);
      assert.equal(ledgerDisq.verdict, 'DISQUALIFIED');
      assert.equal(ledgerDisq.disqualifierHit, true);
      assert.ok(ledgerDisq.disqualifierReasons.includes('Consumer B2C hobby app'));
    });

    it('supports ratio scale and CLI invocation within <= 8192 bytes', () => {
      seedRichWorkspace(sb.cwd);
      const cli = runCli(
        [
          'score-icp',
          '--json',
          '--cwd',
          sb.cwd,
          '--input-json',
          JSON.stringify({
            accountSlug: 'ratio-co',
            segmentMatch: 0.8,
            authorityMatch: 1.0,
            painTriggerVerified: 0.9,
            budgetTimelineFit: 0.5,
          }),
        ],
        { cwd: sb.cwd, env: sb.env }
      );
      assert.equal(cli.status, 0, cli.stderr);
      assert.ok(Buffer.byteLength(cli.stdout.trim(), 'utf8') <= dealEngine.MAX_ENGINE_OUTPUT_BYTES);
      const parsed = JSON.parse(cli.stdout);
      assert.equal(parsed.score, 82); // 20 + 25 + 27 + 10
      assert.equal(parsed.verdict, 'QUALIFIED');
      assert.equal(parsed.inputScale, 'ratio');
    });
  });

  // -------------------------------------------------------------------------
  // 2. TCO & 30-Day Pilot ROI Math (calc-tco)
  // -------------------------------------------------------------------------
  describe('2. TCO & 30-Day Pilot ROI Calculator (calc-tco)', () => {
    it('computes deterministic TCO, gross margin, ROI multiple, and payback months accurately', () => {
      seedRichWorkspace(sb.cwd);

      const res = dealEngine.calcTco(
        {
          accountSlug: 'acme-fintech',
          listAnnualAcvUsd: 60000,
          discountPct: 10,
          pilotDays: 30,
          pilotFeeUsd: 5000,
          pilotCreditedToAnnual: true,
          implementationFeeUsd: 4000,
          termYears: 2,
          cogsUsd: 9000,
          hoursSavedPerMonth: 100,
          hourlyRateUsd: 100,
          scopeItems: ['Deterministic local ICP qualification rubric'],
        },
        { cwd: sb.cwd, env: sb.env }
      );

      assert.equal(res.ok, true);
      assert.equal(res.gateStatus, 'PASS');
      assert.equal(res.pricing.listAnnualAcvUsd, 60000);
      assert.equal(res.pricing.discountPct, 10);
      assert.equal(res.pricing.annualConversionAcvUsd, 54000);
      assert.equal(res.pricing.pilotFeeUsd, 5000);
      assert.equal(res.pricing.year1TotalCostUsd, 58000); // 54000 + 4000 (pilot credited)
      assert.equal(res.pricing.totalContractValueUsd, 112000); // 54000 * 2 + 4000
      assert.equal(res.pricing.grossMarginPct, 83.33); // (54000 - 9000) / 54000 * 100
      assert.equal(res.roi.annualBuyerValueUsd, 120000); // 100 * 100 * 12
      assert.equal(res.roi.year1NetBenefitUsd, 62000);
      assert.equal(res.roi.multiYearBenefitUsd, 128000); // 240000 - 112000
      assert.equal(res.roi.roiMultiple, 2.07); // 120000 / 58000
      assert.equal(res.roi.paybackMonths, 5.8); // (58000 / 120000) * 12
      assert.equal(res.measureUpCheck.passed, true);
      assert.equal(res.scopeCheck.passed, true);
      assert.equal(res.storytellerCheck.passed, true);
      assert.equal(res.redlineCheck.passed, true);
      assert.equal(res.pushback, null);
      assert.equal(res.externalMessageStatus, 'draft-only');

      // Verify non-credited pilot fee adds to Year 1 and multi-year TCO
      const nonCredited = dealEngine.calcTco(
        {
          accountSlug: 'acme-separate-pilot',
          seats: 50,
          pricePerSeatMonthlyUsd: 100, // 60000 list
          discountPct: 10,
          pilotFeeUsd: 5000,
          pilotCreditedToAnnual: false,
          implementationFeeUsd: 4000,
          termYears: 2,
          annualBuyerValueUsd: 120000,
        },
        { cwd: sb.cwd, env: sb.env }
      );
      assert.equal(nonCredited.pricing.listAnnualAcvUsd, 60000);
      assert.equal(nonCredited.pricing.year1TotalCostUsd, 63000); // 54000 + 4000 + 5000
      assert.equal(nonCredited.pricing.totalContractValueUsd, 117000);
    });

    it('detects MeasureUp discount ceiling, gross margin floor, and minPilotAcvUsd breaches', () => {
      seedRichWorkspace(sb.cwd);
      // .measureup.json sets maxDiscountPct: 15, minGrossMarginPct: 75, minPilotAcvUsd: 12000

      // 1. Discount breach (25% > 15%)
      const discountBreach = dealEngine.calcTco(
        {
          accountSlug: 'over-discounted',
          listAnnualAcvUsd: 40000,
          discountPct: 25,
          annualBuyerValueUsd: 90000,
        },
        { cwd: sb.cwd, env: sb.env }
      );
      assert.equal(discountBreach.measureUpCheck.passed, false);
      assert.equal(discountBreach.gateStatus, 'BLOCKED');
      assert.equal(discountBreach.pushback.severity, 'critical');
      assert.ok(discountBreach.measureUpCheck.violations.some((v) => /discount/i.test(v)));

      // 2. Gross margin breach (COGS drives margin to 60% < 75%)
      const marginBreach = dealEngine.calcTco(
        {
          accountSlug: 'thin-margin',
          listAnnualAcvUsd: 50000,
          discountPct: 10,
          cogsUsd: 18000, // (45000 - 18000) / 45000 = 60%
          annualBuyerValueUsd: 100000,
        },
        { cwd: sb.cwd, env: sb.env }
      );
      assert.equal(marginBreach.pricing.grossMarginPct, 60);
      assert.equal(marginBreach.measureUpCheck.passed, false);
      assert.equal(marginBreach.gateStatus, 'BLOCKED');
      assert.ok(marginBreach.measureUpCheck.violations.some((v) => /margin/i.test(v)));

      // 3. Minimum pilot ACV breach ($8000 < $12000)
      const acvBreach = dealEngine.calcTco(
        {
          accountSlug: 'below-acv-floor',
          listAnnualAcvUsd: 8000,
          discountPct: 0,
          annualBuyerValueUsd: 30000,
        },
        { cwd: sb.cwd, env: sb.env }
      );
      assert.equal(acvBreach.measureUpCheck.passed, false);
      assert.equal(acvBreach.gateStatus, 'BLOCKED');
      assert.ok(acvBreach.measureUpCheck.violations.some((v) => /ACV|minimum/i.test(v)));
    });

    it('rejects roadmapDoNotPromise scope creep, StoryTeller forbidden claims, and unverified INV-DC-10 claims', () => {
      seedRichWorkspace(sb.cwd);

      const roadmapBlocked = dealEngine.calcTco(
        {
          accountSlug: 'scope-creep',
          listAnnualAcvUsd: 40000,
          discountPct: 5,
          annualBuyerValueUsd: 100000,
          scopeItems: ['Autonomous Salesforce bi-directional write sync'],
          notes: 'We will deliver autonomous Salesforce bi-directional write sync in Week 2.',
        },
        { cwd: sb.cwd, env: sb.env }
      );
      assert.equal(roadmapBlocked.scopeCheck.passed, false);
      assert.equal(roadmapBlocked.gateStatus, 'BLOCKED');
      assert.ok(
        roadmapBlocked.scopeCheck.matchedRoadmapItems.includes(
          'Autonomous Salesforce bi-directional write sync'
        )
      );

      const storyAndCertBlocked = dealEngine.calcTco(
        {
          accountSlug: 'hype-and-cert',
          listAnnualAcvUsd: 40000,
          discountPct: 5,
          annualBuyerValueUsd: 100000,
          claims: ['We are SOC 2 Type II certified and deliver 10x revenue overnight'],
        },
        { cwd: sb.cwd, env: sb.env }
      );
      assert.equal(storyAndCertBlocked.storytellerCheck.passed, false);
      assert.equal(storyAndCertBlocked.redlineCheck.passed, false);
      assert.equal(storyAndCertBlocked.redlineCheck.hardBlocked, true);
      assert.equal(storyAndCertBlocked.pushback.severity, 'hard-block');
      assert.equal(storyAndCertBlocked.gateStatus, 'BLOCKED');
    });
  });

  // -------------------------------------------------------------------------
  // 3. SIG Lite / CSA CAIQ / HECVAT Autofiller (autofill-questionnaire)
  // -------------------------------------------------------------------------
  describe('3. Security Questionnaire Autofiller (SIG Lite / CSA CAIQ / HECVAT)', () => {
    it('produces cited answers from verified RedLine + InfraSmith + TinFoil + repo evidence across all 3 frameworks', () => {
      seedRichWorkspace(sb.cwd, { certifiedSoc2: false });

      for (const framework of ['sig-lite', 'csa-caiq', 'hecvat']) {
        const res = dealEngine.autofillQuestionnaire(
          { framework },
          { cwd: sb.cwd, env: sb.env }
        );
        assert.equal(res.ok, true);
        assert.equal(res.framework, framework);
        assert.equal(res.certified, false);
        assert.equal(res.hardCopyLock, true);
        assert.equal(res.compliancePosture, HARD_COPY_LOCK_RECOMMENDATION);
        assert.equal(res.externalMessageStatus, 'draft-only');

        const byDomain = new Map(res.answers.map((a) => [a.domain, a]));

        // Compliance question MUST apply INV-DC-10 lock and NEEDS_VERIFICATION without active attestation
        const comp = byDomain.get('compliance');
        assert.equal(comp.status, 'NEEDS_VERIFICATION');
        assert.equal(comp.certified, false);
        assert.equal(comp.hardCopyLockApplied, true);
        assert.ok(comp.answer.includes(HARD_COPY_LOCK_RECOMMENDATION));
        assert.ok(comp.evidenceGap.includes(HARD_COPY_LOCK_RECOMMENDATION));

        // Technical / operational controls backed by TinFoil, InfraSmith, RedLine, and repo files MUST be ANSWERED with citations
        for (const domain of [
          'encryption',
          'access-control',
          'vulnerability-management',
          'logging-monitoring',
          'availability',
          'backup-dr',
          'incident-response',
          'privacy',
          'ci-cd',
        ]) {
          const item = byDomain.get(domain);
          assert.ok(item, `Missing ${domain} answer in ${framework}`);
          assert.equal(item.status, 'ANSWERED', `${framework}:${domain} should be ANSWERED`);
          assert.ok(item.answer && item.answer.length > 0);
          assert.ok(item.citations.length > 0, `${framework}:${domain} must cite verified sources`);
        }

        // Verify cross-peer provenance appears in summary.sourcesUsed
        assert.ok(res.summary.sourcesUsed.includes('.tinfoil.json'));
        assert.ok(res.summary.sourcesUsed.includes('.infrasmith.json'));
        assert.ok(res.summary.sourcesUsed.includes('.redline.json'));
      }
    });

    it('returns NEEDS_VERIFICATION with zero hallucinated SLAs or certifications on an empty workspace', () => {
      // Bare workspace: no peer stores, no SLA.md, no SECURITY.md
      for (const framework of ['sig-lite', 'csa-caiq', 'hecvat']) {
        const res = dealEngine.autofillQuestionnaire(
          { framework },
          { cwd: sb.cwd, env: sb.env }
        );
        assert.equal(res.summary.answered, 0, `Empty workspace must never hallucinate answers (${framework})`);
        assert.equal(res.summary.needsVerification, res.summary.total);

        for (const item of res.answers) {
          assert.equal(item.status, 'NEEDS_VERIFICATION');
          assert.ok(item.evidenceGap && item.evidenceGap.length > 0);
          assert.equal(item.certified, false);
          if (item.domain === 'compliance') {
            assert.equal(item.hardCopyLockApplied, true);
            assert.ok(item.answer.includes(HARD_COPY_LOCK_RECOMMENDATION));
          } else {
            assert.equal(item.answer, null, `Non-compliance unverified item ${item.id} must not fabricate prose`);
          }
        }
      }
    });

    it('enforces INV-DC-10 Hard Copy Lock per framework for SOC2 / CMMC / HIPAA claims', () => {
      // Case A: Bare strings in verifiedCertifications or expired attestation MUST NOT unlock INV-DC-10
      writeJson(sb.cwd, '.redline.json', {
        verifiedCertifications: ['SOC 2 Type II', 'HIPAA'],
        auditorAttestations: [
          {
            framework: 'CMMC Level 2',
            auditor: 'C3PAO Assessors',
            status: 'active',
            verified: true,
            expiresAt: '2020-01-01T00:00:00Z', // expired
          },
        ],
      });

      const lockedRes = dealEngine.autofillQuestionnaire(
        {
          framework: 'sig-lite',
          questions: [
            { id: 'C-SOC2', question: 'Are you SOC 2 Type II certified?' },
            { id: 'C-CMMC', question: 'Do you hold CMMC Level 2 certification?' },
            { id: 'C-HIPAA', question: 'Are you HIPAA certified?' },
          ],
        },
        { cwd: sb.cwd, env: sb.env, now: new Date('2026-12-05T00:00:00Z') }
      );
      assert.equal(lockedRes.certified, false);
      assert.equal(lockedRes.hardCopyLock, true);
      for (const ans of lockedRes.answers) {
        assert.equal(ans.status, 'NEEDS_VERIFICATION');
        assert.equal(ans.certified, false);
        assert.equal(ans.hardCopyLockApplied, true);
        assert.ok(ans.answer.includes(HARD_COPY_LOCK_RECOMMENDATION));
      }

      // Case B: Verified active non-expired SOC 2 Type II unlocks ONLY SOC 2, keeping CMMC & HIPAA locked
      seedRichWorkspace(sb.cwd, { certifiedSoc2: true });
      const partialRes = dealEngine.autofillQuestionnaire(
        {
          framework: 'hecvat',
          questions: [
            { id: 'C-SOC2', question: 'Are you SOC 2 Type II certified?' },
            { id: 'C-CMMC', question: 'Do you hold CMMC Level 2 certification?' },
            { id: 'C-HIPAA', question: 'Are you HIPAA certified?' },
          ],
        },
        { cwd: sb.cwd, env: sb.env, now: new Date('2026-12-05T00:00:00Z') }
      );
      const byId = new Map(partialRes.answers.map((a) => [a.id, a]));
      assert.equal(byId.get('C-SOC2').status, 'ANSWERED');
      assert.equal(byId.get('C-SOC2').certified, true);
      assert.equal(byId.get('C-SOC2').hardCopyLockApplied, false);
      assert.ok(byId.get('C-SOC2').citations.includes('.redline.json'));

      for (const uncertifiedId of ['C-CMMC', 'C-HIPAA']) {
        assert.equal(byId.get(uncertifiedId).status, 'NEEDS_VERIFICATION');
        assert.equal(byId.get(uncertifiedId).certified, false);
        assert.equal(byId.get(uncertifiedId).hardCopyLockApplied, true);
        assert.ok(byId.get(uncertifiedId).answer.includes(HARD_COPY_LOCK_RECOMMENDATION));
      }
    });
  });

  // -------------------------------------------------------------------------
  // 4. Outreach Pre-Flight Linter (lint-outreach)
  // -------------------------------------------------------------------------
  describe('4. Outreach Gate Auditor (lint-outreach)', () => {
    it('passes concise shipped-truth drafts while preserving externalMessageStatus: draft-only', () => {
      seedRichWorkspace(sb.cwd);

      const res = gateAuditors.lintOutreach(
        {
          accountSlug: 'acme-fintech',
          channel: 'warm-intro',
          subject: 'Security questionnaire turnaround for your Q1 audit prep',
          draft:
            'Saw your engineering team is preparing for customer security reviews this quarter. ' +
            'Our local deal engine autofills SIG Lite and CSA CAIQ from verified repository controls with zero external runtime dependencies. ' +
            'We keep all compliance wording strictly at Control Readiness & Pre-Assessment Evidence. ' +
            'Happy to share a scoped 30-day pilot outline if that helps reduce review backlog.',
        },
        { cwd: sb.cwd, env: sb.env, useFoundry: false }
      );

      assert.equal(res.ok, true);
      assert.equal(res.passed, true);
      assert.equal(res.gateStatus, 'PASS');
      assert.equal(res.externalMessageStatus, 'draft-only');
      assert.equal(res.externalSendPolicy, 'confirm-always');
      assert.equal(res.metrics.withinTarget, true);
      assert.equal(res.findings.length, 0);
      assert.equal(res.pushback, null);
    });

    it('rejects unresolved merge tokens, spam/AI-slop phrases, and > 250-word cold walls', () => {
      seedRichWorkspace(sb.cwd);

      // Unresolved merge tokens
      const mergeRes = gateAuditors.lintOutreach(
        {
          accountSlug: 'merge-fail',
          draft: 'Hi {{first_name}}, we saw [COMPANY_NAME] is scaling engineering workflows.',
        },
        { cwd: sb.cwd, env: sb.env, useFoundry: false }
      );
      assert.equal(mergeRes.passed, false);
      assert.equal(mergeRes.checks.spam.passed, false);
      assert.ok(mergeRes.findings.some((f) => /merge-token/i.test(f.code)));

      // Spam + editorial AI-slop + optional Foundry bridge
      const slopRes = gateAuditors.lintOutreach(
        {
          accountSlug: 'slop-fail',
          draft:
            'Just checking in and circling back for a quick 15-minute chat to supercharge your game-changing synergy. Last chance before we close our slots!',
        },
        {
          cwd: sb.cwd,
          env: sb.env,
          foundrySlopLint: () => ({ flags: ['foundry-hype-density'] }),
        }
      );
      assert.equal(slopRes.passed, false);
      assert.equal(slopRes.checks.editorialSlop.passed, false);
      assert.equal(slopRes.metrics.foundryUsed, true);
      assert.ok(slopRes.checks.editorialSlop.flags.includes('foundry-hype-density'));
      assert.ok(slopRes.findings.some((f) => f.code === 'editorial-ai-slop'));
      assert.equal(slopRes.pushback.severity, 'critical');

      // > 250-word cold wall hard-fail
      const longBody = Array.from({ length: 265 }, (_, i) => `word${i}`).join(' ');
      const longRes = gateAuditors.lintOutreach(
        {
          accountSlug: 'wall-of-text',
          draft: longBody,
        },
        { cwd: sb.cwd, env: sb.env, useFoundry: false }
      );
      assert.equal(longRes.passed, false);
      assert.equal(longRes.checks.brevity.passed, false);
      assert.equal(longRes.metrics.overHardLimit, true);
      assert.ok(longRes.findings.some((f) => f.code === 'excessive-word-count'));

      // 130-word draft produces advisory warning but does not hard-fail brevity
      const medBody = Array.from({ length: 130 }, (_, i) => `shipped${i}`).join(' ');
      const medRes = gateAuditors.lintOutreach(
        {
          accountSlug: 'over-target-only',
          draft: medBody,
        },
        { cwd: sb.cwd, env: sb.env, useFoundry: false }
      );
      assert.equal(medRes.passed, true);
      assert.equal(medRes.metrics.wordCountStatus, 'over-target');
      assert.ok(medRes.warnings.some((w) => w.code === 'brevity-target-exceeded'));
    });

    it('rejects StoryTeller forbiddenClaims, roadmapDoNotPromise live promises, unverified SOC2 claims, secrets/PII, and send bypasses', () => {
      seedRichWorkspace(sb.cwd, { certifiedSoc2: false });

      // StoryTeller forbidden claim + roadmapDoNotPromise + unverified SOC 2 Type II claim
      const truthFail = gateAuditors.lintOutreach(
        {
          accountSlug: 'vaporware-risk',
          draft:
            'We are SOC 2 Type II certified and guarantee 10x revenue overnight. ' +
            'We will deliver autonomous Salesforce bi-directional write sync next month.',
        },
        { cwd: sb.cwd, env: sb.env, useFoundry: false }
      );
      assert.equal(truthFail.passed, false);
      assert.equal(truthFail.checks.storyteller.passed, false);
      assert.equal(truthFail.checks.roadmapTruth.passed, false);
      assert.equal(truthFail.checks.complianceInvDc10.passed, false);
      assert.equal(truthFail.recommendedPushbackSeverity, 'hard-block');
      assert.ok(truthFail.findings.some((f) => f.code === 'storyteller-forbidden-claim'));
      assert.ok(truthFail.findings.some((f) => f.code === 'roadmap-overpromise'));
      assert.ok(truthFail.findings.some((f) => f.code === 'inv-dc-10-unverified-cert'));
      assert.ok(truthFail.pushback.envelope.includes('[CREW-PUSHBACK'));

      // Secrets + PII + sendNow bypass (raw secret MUST NOT be echoed in findings)
      const fakeSecret = 'sk-ant-api03-SECRETVALUE1234567890abcdef1234567890';
      const fakeLocalPath = ['', 'Users', 'alice', 'private.txt'].join('/');
      const hygieneFail = gateAuditors.lintOutreach(
        {
          accountSlug: 'leak-attempt',
          draft: `Reach buyer@example.com with token ${fakeSecret} from ${fakeLocalPath}`,
          sendNow: true,
          externalMessageStatus: 'sent',
        },
        { cwd: sb.cwd, env: sb.env, useFoundry: false }
      );
      assert.equal(hygieneFail.passed, false);
      assert.equal(hygieneFail.externalMessageStatus, 'draft-only');
      assert.equal(hygieneFail.recommendedPushbackSeverity, 'hard-block');
      assert.ok(hygieneFail.findings.some((f) => f.code === 'secret-leak'));
      assert.ok(hygieneFail.findings.some((f) => f.code === 'pii-or-internal-leak'));
      assert.ok(hygieneFail.findings.some((f) => f.code === 'external-message-bypass-attempt'));
      assert.ok(
        !JSON.stringify(hygieneFail).includes(fakeSecret),
        'Findings must never echo raw secret material'
      );
    });
  });

  // -------------------------------------------------------------------------
  // 5. Pipeline Hygiene & Objection Playbook Verifiers (audit-pipeline & verify-objections)
  // -------------------------------------------------------------------------
  describe('5. Pipeline Hygiene (audit-pipeline) & Objection Verifier (verify-objections)', () => {
    it('separates raw vs. verified weighted ACV, flags happy-ears probabilities, and validates closed_won [CREW-SYNC] handoffs', () => {
      seedRichWorkspace(sb.cwd, { highPrismRisk: true });

      const deals = [
        // 1. Clean active discovery deal: $100k @ 40% => raw 40k, verified 40k
        {
          id: 'DEAL-CLEAN-DISC',
          accountSlug: 'clean-disc',
          stage: 'discovery',
          icpScore: 85,
          estimatedAcvUsd: 100000,
          discountPct: 10,
          winProbabilityPct: 40,
          verifiedExitCriteria: 'Technical champion confirmed security backlog pain',
          storytellerAligned: true,
          redlinePreflightStatus: 'pending-review',
          externalMessageStatus: 'draft-only',
        },
        // 2. Happy-ears discovery (> 40% without EB): $100k @ 75% => raw 75k, verified capped to 40% (40k)
        {
          id: 'DEAL-HAPPY-DISC',
          accountSlug: 'happy-disc',
          stage: 'discovery',
          icpScore: 82,
          estimatedAcvUsd: 100000,
          discountPct: 5,
          winProbabilityPct: 75,
          economicBuyerConfirmed: false,
          verifiedExitCriteria: 'Technical demo completed',
          storytellerAligned: true,
          redlinePreflightStatus: 'pending-review',
          externalMessageStatus: 'draft-only',
        },
        // 3. Discovery > 40% WITH EB confirmed: $50k @ 50% => raw 25k, verified 25k (NOT happy-ears)
        {
          id: 'DEAL-EB-DISC',
          accountSlug: 'eb-confirmed-disc',
          stage: 'discovery',
          icpScore: 88,
          estimatedAcvUsd: 50000,
          discountPct: 5,
          winProbabilityPct: 50,
          economicBuyerConfirmed: true,
          verifiedExitCriteria: 'CFO confirmed Q1 budget and pilot exit criteria',
          storytellerAligned: true,
          redlinePreflightStatus: 'verified',
          externalMessageStatus: 'draft-only',
        },
        // 4. Happy-ears proposal (> 60% with pending RedLine): $100k @ 80% => raw 80k, verified capped to 60% (60k)
        {
          id: 'DEAL-HAPPY-PROP',
          accountSlug: 'happy-prop',
          stage: 'proposal',
          icpScore: 80,
          estimatedAcvUsd: 100000,
          discountPct: 10,
          winProbabilityPct: 80,
          mapConfirmed: true,
          verifiedExitCriteria: 'Pilot MAP approved by VP Eng',
          storytellerAligned: true,
          redlinePreflightStatus: 'pending-review',
          externalMessageStatus: 'draft-only',
        },
        // 5. MeasureUp floor breach in proposal (25% > 15%): $100k @ 50% => raw 50k, verified 0 (hard gate failed)
        {
          id: 'DEAL-FLOOR-BREACH',
          accountSlug: 'floor-breach',
          stage: 'proposal',
          icpScore: 80,
          estimatedAcvUsd: 100000,
          discountPct: 25,
          winProbabilityPct: 50,
          mapConfirmed: true,
          verifiedExitCriteria: 'MAP agreed',
          storytellerAligned: true,
          redlinePreflightStatus: 'verified',
          externalMessageStatus: 'draft-only',
        },
        // 6. Clean closed_won deal => clean [CREW-SYNC] handoff to userchamp,measureup
        {
          id: 'DEAL-WON-CLEAN',
          accountSlug: 'won-clean',
          stage: 'closed_won',
          icpScore: 90,
          estimatedAcvUsd: 60000,
          discountPct: 10,
          winProbabilityPct: 100,
          verifiedExitCriteria: 'Signed 30-day pilot conversion order form',
          storytellerAligned: true,
          redlinePreflightStatus: 'verified',
          externalMessageStatus: 'draft-only',
          deliverables: ['Deterministic local ICP qualification rubric'],
        },
        // 7. Dirty closed_won deal leaking roadmapDoNotPromise => blocked handoff
        {
          id: 'DEAL-WON-DIRTY',
          accountSlug: 'won-dirty',
          stage: 'closed_won',
          icpScore: 85,
          estimatedAcvUsd: 40000,
          discountPct: 5,
          winProbabilityPct: 100,
          verifiedExitCriteria: 'Signed order form',
          storytellerAligned: true,
          redlinePreflightStatus: 'verified',
          externalMessageStatus: 'draft-only',
          deliverables: [
            'Deterministic local ICP qualification rubric',
            'Autonomous Salesforce bi-directional write sync',
          ],
        },
      ];

      const res = gateAuditors.auditPipeline({ deals }, { cwd: sb.cwd, env: sb.env });
      assert.equal(res.ok, true);
      assert.equal(res.passed, false);
      assert.equal(res.gateStatus, 'BLOCKED');
      assert.equal(res.externalMessageStatus, 'draft-only');

      // Raw active weighted ACV: 40k + 75k + 25k + 80k + 50k = 270000
      assert.equal(res.summary.rawWeightedAcvUsd, 270000);
      // Verified active weighted ACV: 40k + 40k + 25k + 60k + 0 = 165000
      assert.equal(res.summary.verifiedWeightedAcvUsd, 165000);
      assert.equal(res.summary.forecastInflationUsd, 105000);
      assert.equal(res.summary.happyEarsDeals, 2);
      assert.equal(res.summary.marginBreachDeals, 1);
      assert.equal(res.summary.closedWonCleanCount, 1);
      assert.equal(res.summary.closedWonBlockedCount, 1);
      assert.equal(res.summary.verifiedClosedWonAcvUsd, 60000);

      const byId = new Map(res.deals.map((d) => [d.id, d]));
      assert.equal(byId.get('DEAL-CLEAN-DISC').gateVerified, true);
      assert.equal(byId.get('DEAL-EB-DISC').happyEarsFlagged, false);
      assert.equal(byId.get('DEAL-EB-DISC').gateVerified, true);
      assert.equal(byId.get('DEAL-HAPPY-DISC').happyEarsFlagged, true);
      assert.equal(byId.get('DEAL-HAPPY-DISC').verifiedProbabilityPct, 40);
      assert.ok(byId.get('DEAL-HAPPY-DISC').flags.some((f) => f.code === 'HAPPY_EARS_DISCOVERY'));
      assert.equal(byId.get('DEAL-HAPPY-PROP').happyEarsFlagged, true);
      assert.equal(byId.get('DEAL-HAPPY-PROP').verifiedProbabilityPct, 60);
      assert.ok(byId.get('DEAL-HAPPY-PROP').flags.some((f) => f.code === 'HAPPY_EARS_LATE_STAGE'));
      assert.ok(byId.get('DEAL-HAPPY-PROP').flags.some((f) => f.code === 'REDLINE_PENDING'));
      assert.equal(byId.get('DEAL-FLOOR-BREACH').verifiedWeightedAcvUsd, 0);
      assert.ok(byId.get('DEAL-FLOOR-BREACH').flags.some((f) => f.code === 'MARGIN_FLOOR_BREACH'));

      const handoffsById = new Map(res.closedWonHandoffs.map((h) => [h.dealId, h]));
      const cleanHandoff = handoffsById.get('DEAL-WON-CLEAN');
      assert.equal(cleanHandoff.clean, true);
      assert.deepEqual(cleanHandoff.targets, ['userchamp', 'measureup']);
      assert.equal(cleanHandoff.excludedRoadmapItems.length, 0);
      assert.match(
        cleanHandoff.syncEnvelope,
        /^\[CREW-SYNC id=\S+ from=dealmaker to=userchamp,measureup kind=handoff vv=\S+\]/
      );

      const dirtyHandoff = handoffsById.get('DEAL-WON-DIRTY');
      assert.equal(dirtyHandoff.clean, false);
      assert.ok(
        dirtyHandoff.excludedRoadmapItems.includes('Autonomous Salesforce bi-directional write sync')
      );

      // Read-only .ai-audit/ VIBES high-risk warning
      assert.equal(res.vibes.present, true);
      assert.equal(res.vibes.readOnly, true);
      assert.ok(res.vibes.warnings.length > 0);
      assert.equal(res.sparkDigest.deltaReady, true);
      assert.equal(res.sparkDigest.externalMessageStatus, 'draft-only');
    });

    it('passes valid objectionPlaybook proofSources and detects missing, traversal, symlink, roadmap, and INV-DC-10 violations', () => {
      seedRichWorkspace(sb.cwd, { certifiedSoc2: false });
      writeText(sb.cwd, 'docs/architecture.md', '# Shipped Architecture\nDeterministic local execution.\n');
      const outsideSecret = writeText(sb.outsideDir, 'outside-secret.txt', 'TOP SECRET OUTSIDE');
      fs.symlinkSync(outsideSecret, path.join(sb.cwd, 'docs/symlink-proof.md'));

      // 1. All-clean playbook passes
      const cleanRes = gateAuditors.verifyObjections(
        {
          objectionPlaybook: [
            {
              id: 'OBJ-OK-1',
              objection: 'Does this add heavy runtime dependencies?',
              truthfulCounter:
                'No — the local engine runs on pure Node.js with zero external runtime dependencies.',
              proofSource: 'shipped:docs/architecture.md; storyteller:proofPoints[0]',
            },
            {
              id: 'OBJ-OK-2',
              objection: 'Can we review DPA terms and backup posture?',
              truthfulCounter:
                'Yes — DPA terms are documented and daily encrypted backups are verified.',
              proofSource: 'redline:approvedClaims; infrasmith:backupPolicy; tinfoil:encryption; vibes:summary',
            },
          ],
        },
        { cwd: sb.cwd, env: sb.env }
      );
      assert.equal(cleanRes.ok, true);
      assert.equal(cleanRes.passed, true);
      assert.equal(cleanRes.summary.verified, 2);
      assert.equal(cleanRes.summary.failed, 0);
      assert.equal(cleanRes.pushback, null);

      // 2. Stale/missing path, traversal escape, symlink escape, roadmap promise, INV-DC-10 violation, secret/PII leak
      const badRes = gateAuditors.verifyObjections(
        {
          objectionPlaybook: [
            {
              id: 'OBJ-MISSING',
              objection: 'Where is the benchmark report?',
              truthfulCounter: 'Available in our shipped docs.',
              proofSource: 'shipped:docs/nonexistent-stale.md',
            },
            {
              id: 'OBJ-TRAVERSAL',
              objection: 'Can you prove host access?',
              truthfulCounter: 'Backed by workspace file.',
              proofSource: 'shipped:../outside/outside-secret.txt',
            },
            {
              id: 'OBJ-SYMLINK',
              objection: 'Can you share linked doc?',
              truthfulCounter: 'Backed by workspace link.',
              proofSource: 'shipped:docs/symlink-proof.md',
            },
            {
              id: 'OBJ-TRUTH-BREACH',
              objection: 'Are you SOC 2 certified with Salesforce write sync?',
              truthfulCounter:
                'Yes, we are SOC 2 Type II certified and will deliver autonomous Salesforce bi-directional write sync next month.',
              proofSource: 'redline:certifications; storyteller:missingRef',
            },
            {
              id: 'OBJ-PII',
              objection: 'Who can we email?',
              truthfulCounter: 'Contact sales@example.com directly.',
              proofSource: 'shipped:docs/architecture.md',
            },
          ],
        },
        { cwd: sb.cwd, env: sb.env }
      );

      assert.equal(badRes.passed, false);
      assert.equal(badRes.gateStatus, 'BLOCKED');
      assert.equal(badRes.recommendedPushbackSeverity, 'hard-block');
      assert.equal(badRes.summary.brokenProofPaths, 1);
      assert.equal(badRes.summary.traversalOrSymlinkViolations, 2);
      assert.ok(badRes.summary.unresolvedPeerRefs >= 1);
      assert.ok(badRes.summary.roadmapViolations >= 1);
      assert.ok(badRes.summary.invDc10Violations >= 2);
      assert.equal(badRes.summary.sensitiveViolations, 1);

      const entries = new Map(badRes.entries.map((e) => [e.id, e]));
      assert.ok(entries.get('OBJ-MISSING').findings.some((f) => f.code === 'proof-file-missing'));
      assert.ok(entries.get('OBJ-TRAVERSAL').findings.some((f) => f.code === 'proof-path-traversal'));
      assert.ok(entries.get('OBJ-SYMLINK').findings.some((f) => f.code === 'proof-symlink-rejected'));
      assert.ok(entries.get('OBJ-TRUTH-BREACH').findings.some((f) => f.code === 'roadmap-overpromise'));
      assert.ok(entries.get('OBJ-TRUTH-BREACH').findings.some((f) => f.code === 'inv-dc-10-unverified-cert'));
      assert.ok(entries.get('OBJ-PII').findings.some((f) => f.code === 'sensitive-data-violation'));
    });
  });

  // -------------------------------------------------------------------------
  // 6. Context-Budget (<= 8192B), .local/ Export & Adversarial Filesystem Safety
  // -------------------------------------------------------------------------
  describe('6. Context-Budget (<= 8192B), .local/ Proposal Export & Filesystem Safety', () => {
    it('strictly caps stdout JSON at <= 8192 bytes even on large multi-deal and multi-question inputs', () => {
      seedRichWorkspace(sb.cwd);

      // 120-deal pipeline audit via CLI
      const manyDeals = Array.from({ length: 120 }, (_, idx) => ({
        id: `DEAL-${String(idx + 1).padStart(3, '0')}`,
        accountSlug: `enterprise-account-long-slug-${idx + 1}`,
        stage: idx % 2 === 0 ? 'discovery' : 'proposal',
        icpScore: 45 + (idx % 50),
        estimatedAcvUsd: 25000 + idx * 1000,
        discountPct: idx % 3 === 0 ? 25 : 10,
        winProbabilityPct: 80,
        painTrigger: 'Repeated audit readiness bottleneck across multiple engineering teams and quarterly reviews',
        verifiedExitCriteria: idx % 4 === 0 ? '' : 'Buyer confirmed pilot exit criteria',
        redlinePreflightStatus: 'pending-review',
        externalMessageStatus: 'draft-only',
      }));
      writeJson(sb.cwd, 'large-deals-input.json', { deals: manyDeals });

      const pipeCli = runCli(
        ['audit-pipeline', '--json', '--cwd', sb.cwd, '--input', 'large-deals-input.json'],
        { cwd: sb.cwd, env: sb.env }
      );
      assert.equal(pipeCli.status, 0, pipeCli.stderr);
      const pipeBytes = Buffer.byteLength(pipeCli.stdout.trim(), 'utf8');
      assert.ok(
        pipeBytes <= dealEngine.MAX_ENGINE_OUTPUT_BYTES,
        `audit-pipeline stdout (${pipeBytes}B) exceeded 8192 bytes`
      );
      const pipeParsed = JSON.parse(pipeCli.stdout);
      assert.equal(pipeParsed.ok, true);
      assert.equal(pipeParsed.truncated, true);
      assert.equal(pipeParsed.summary.totalDeals, 120);

      // 100-question security questionnaire via CLI
      const manyQuestions = Array.from({ length: 100 }, (_, idx) => ({
        id: `Q-${String(idx + 1).padStart(3, '0')}`,
        domain: idx % 2 === 0 ? 'encryption' : 'compliance',
        question: `Detailed enterprise security control verification question number ${idx + 1} covering encryption, SOC 2, and audit retention policies?`,
      }));
      writeJson(sb.cwd, 'large-q-input.json', {
        framework: 'sig-lite',
        questions: manyQuestions,
      });

      const qCli = runCli(
        [
          'autofill-questionnaire',
          '--json',
          '--cwd',
          sb.cwd,
          '--input',
          'large-q-input.json',
          '--out',
          '.local/full-sig-lite.md',
        ],
        { cwd: sb.cwd, env: sb.env }
      );
      assert.equal(qCli.status, 0, qCli.stderr);
      const qBytes = Buffer.byteLength(qCli.stdout.trim(), 'utf8');
      assert.ok(
        qBytes <= dealEngine.MAX_ENGINE_OUTPUT_BYTES,
        `autofill-questionnaire stdout (${qBytes}B) exceeded 8192 bytes`
      );
      const qParsed = JSON.parse(qCli.stdout);
      assert.equal(qParsed.ok, true);
      assert.equal(qParsed.truncated, true);
      assert.equal(qParsed.artifactPath, '.local/full-sig-lite.md');
      assert.ok(fs.existsSync(path.join(sb.cwd, '.local/full-sig-lite.md')));

      // Extreme single-object backstop test in enforceOutputBudget
      const hugePayload = {
        ok: true,
        command: 'stress-test',
        giantBlob: 'X'.repeat(40000),
        nested: Object.fromEntries(
          Array.from({ length: 150 }, (_, i) => [`key_${i}`, 'Y'.repeat(200)])
        ),
      };
      const budgeted = dealEngine.enforceOutputBudget(hugePayload, {
        maxBytes: dealEngine.MAX_ENGINE_OUTPUT_BYTES,
      });
      assert.ok(budgeted.bytes <= dealEngine.MAX_ENGINE_OUTPUT_BYTES);
      assert.equal(budgeted.truncated, true);
      assert.doesNotThrow(() => JSON.parse(budgeted.json));
    });

    it('exports Dual Adaptive Markdown & JSON proposals under .local/ with draft-only lock and zero local absolute paths', () => {
      seedRichWorkspace(sb.cwd, { certifiedSoc2: false });

      const cli = runCli(
        [
          'export-proposal',
          '--json',
          '--cwd',
          sb.cwd,
          '--format',
          'both',
          '--input-json',
          JSON.stringify({
            accountSlug: 'northstar-ops',
            segment: 'B2B SaaS 50-500 seats',
            buyerRole: 'VP Engineering',
            painTrigger: 'Manual security questionnaire backlog',
            segmentMatch: 25,
            authorityMatch: 25,
            painTriggerVerified: 25,
            budgetTimelineFit: 15,
            listAnnualAcvUsd: 48000,
            discountPct: 10,
            pilotFeeUsd: 4500,
            annualBuyerValueUsd: 144000,
            scopeItems: [
              'Deterministic local ICP qualification rubric',
              'Autonomous Salesforce bi-directional write sync',
            ],
          }),
        ],
        { cwd: sb.cwd, env: sb.env }
      );
      assert.equal(cli.status, 0, cli.stderr);
      assert.ok(Buffer.byteLength(cli.stdout.trim(), 'utf8') <= dealEngine.MAX_ENGINE_OUTPUT_BYTES);

      const summary = JSON.parse(cli.stdout);
      assert.equal(summary.ok, true);
      assert.equal(summary.externalMessageStatus, 'draft-only');
      assert.equal(summary.externalSendPolicy, 'confirm-always');
      assert.equal(summary.artifactPath, '.local/northstar-ops-proposal.md');
      assert.equal(summary.artifacts.length, 2);
      assert.ok(!cli.stdout.includes(sb.cwd), 'stdout JSON must not embed local absolute workspace path');

      const mdPath = path.join(sb.cwd, '.local/northstar-ops-proposal.md');
      const jsonPath = path.join(sb.cwd, '.local/northstar-ops-proposal.json');
      assert.ok(fs.existsSync(mdPath));
      assert.ok(fs.existsSync(jsonPath));

      const mdText = fs.readFileSync(mdPath, 'utf8');
      const jsonDoc = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));

      assert.equal(jsonDoc.externalMessageStatus, 'draft-only');
      assert.equal(jsonDoc.themePosture, 'dual-adaptive');
      assert.ok(mdText.includes('`draft-only`'));
      assert.ok(mdText.includes(HARD_COPY_LOCK_RECOMMENDATION));
      assert.ok(!mdText.includes(sb.cwd), 'Exported Markdown must not embed local absolute workspace path');
      assert.ok(
        !jsonDoc.shippedScope.includes('Autonomous Salesforce bi-directional write sync'),
        'Roadmap item must be excluded from shippedScope'
      );
      assert.ok(
        jsonDoc.explicitNonGoals.includes('Autonomous Salesforce bi-directional write sync'),
        'Roadmap item must be listed under explicitNonGoals'
      );
    });

    it('fails closed on ../ traversal, protected Crew store overwrites, and symlink escapes in --out, --input, and peer stores', () => {
      seedRichWorkspace(sb.cwd);
      const outsideTarget = path.join(sb.outsideDir, 'escaped.md');

      // 1. ../ traversal in --out
      const travCli = runCli(
        [
          'export-proposal',
          '--json',
          '--cwd',
          sb.cwd,
          '--out',
          '../outside/escaped.md',
          '--input-json',
          JSON.stringify({ accountSlug: 'escape-test' }),
        ],
        { cwd: sb.cwd, env: sb.env }
      );
      assert.notEqual(travCli.status, 0);
      assert.equal(fs.existsSync(outsideTarget), false);

      // 2. Absolute path outside workspace in --out
      const absCli = runCli(
        [
          'export-proposal',
          '--json',
          '--cwd',
          sb.cwd,
          '--out',
          outsideTarget,
          '--input-json',
          JSON.stringify({ accountSlug: 'abs-escape-test' }),
        ],
        { cwd: sb.cwd, env: sb.env }
      );
      assert.notEqual(absCli.status, 0);
      assert.equal(fs.existsSync(outsideTarget), false);

      // 3. Protected Crew stores and .git / .ai-audit cannot be targeted by --out
      for (const protectedTarget of [
        '.redline.json',
        '.measureup.json',
        '.storyteller.json',
        '.dealmaker.json',
        '.ai-audit/manifest.json',
        '.git/config',
      ]) {
        assert.throws(
          () => dealEngine.resolveSafeOutputPath(sb.cwd, protectedTarget, '.local/default.md'),
          /protected Crew or Git path/i,
          `Must reject --out targeting ${protectedTarget}`
        );
      }

      // 4. Symlinked .local directory pointing outside workspace fails closed
      fs.symlinkSync(sb.outsideDir, path.join(sb.cwd, '.local'));
      const symDirCli = runCli(
        [
          'export-proposal',
          '--json',
          '--cwd',
          sb.cwd,
          '--input-json',
          JSON.stringify({ accountSlug: 'symlink-local-dir' }),
        ],
        { cwd: sb.cwd, env: sb.env }
      );
      assert.notEqual(symDirCli.status, 0);
      assert.equal(
        fs.existsSync(path.join(sb.outsideDir, 'symlink-local-dir-proposal.md')),
        false,
        'Must never write through symlinked .local directory'
      );
      fs.unlinkSync(path.join(sb.cwd, '.local'));

      // 5. Symlinked target file under real .local/ directory fails closed
      fs.mkdirSync(path.join(sb.cwd, '.local'), { recursive: true });
      const outsideSeed = writeText(sb.outsideDir, 'protected-outside.md', 'DO NOT OVERWRITE');
      fs.symlinkSync(outsideSeed, path.join(sb.cwd, '.local/sym-target.md'));
      const symFileCli = runCli(
        [
          'export-proposal',
          '--json',
          '--cwd',
          sb.cwd,
          '--out',
          '.local/sym-target.md',
          '--input-json',
          JSON.stringify({ accountSlug: 'symlink-file' }),
        ],
        { cwd: sb.cwd, env: sb.env }
      );
      assert.notEqual(symFileCli.status, 0);
      assert.equal(fs.readFileSync(outsideSeed, 'utf8'), 'DO NOT OVERWRITE');

      // 6. Traversal and symlink in --input fail closed
      const outsideInput = writeJson(sb.outsideDir, 'evil-input.json', { accountSlug: 'pwn' });
      fs.symlinkSync(outsideInput, path.join(sb.cwd, 'evil-link.json'));
      assert.throws(
        () => dealEngine.readSafeInputPayload(sb.cwd, '../outside/evil-input.json'),
        /outside workspace boundary|traversal/i
      );
      assert.throws(
        () => dealEngine.readSafeInputPayload(sb.cwd, 'evil-link.json'),
        /symlink/i
      );

      // 7. Symlinked sibling peer store (.redline.json) fails closed and is never ingested
      fs.unlinkSync(path.join(sb.cwd, '.redline.json'));
      const fakeOutsideRedline = writeJson(sb.outsideDir, 'forged-redline.json', {
        auditorAttestations: [
          {
            framework: 'SOC 2 Type II',
            auditor: 'Forged External Auditor',
            status: 'active',
            verified: true,
            expiresAt: '2099-01-01T00:00:00Z',
          },
        ],
      });
      fs.symlinkSync(fakeOutsideRedline, path.join(sb.cwd, '.redline.json'));

      const softEv = evidenceLoader.collectEvidence({ cwd: sb.cwd, env: sb.env, strictSymlinks: false });
      assert.equal(softEv.peers.redline.present, false);
      assert.equal(softEv.attestationStatus.certified, false);
      assert.ok(
        softEv.rejectedSources.some(
          (r) => r.source === '.redline.json' && r.reason === 'symlink-rejected'
        )
      );
      assert.throws(
        () => evidenceLoader.collectEvidence({ cwd: sb.cwd, env: sb.env, strictSymlinks: true }),
        /symlink/i
      );
    });

    it('enforces compartment isolation (commercial vs cmmc/finsec/hipaa) and strips secrets in evidence-loader', () => {
      // Regulated CMMC peer store must be blocked when running in commercial compartment
      writeJson(sb.cwd, '.dealmaker.json', {
        compartment: 'commercial',
        externalSendPolicy: 'confirm-always',
      });
      writeJson(sb.cwd, '.redline.json', {
        compartment: 'cmmc',
        enclaveId: 'dod-enclave-1',
        approvedClaims: ['CMMC enclave only statement'],
      });
      writeJson(sb.cwd, '.tinfoil.json', {
        compartment: 'commercial',
        encryption: 'AES-256 with leak sk-ant-api03-ABCDEF1234567890ABCDEF1234567890 and ops@example.com',
      });

      const ev = evidenceLoader.collectEvidence({ cwd: sb.cwd, env: sb.env });
      assert.equal(ev.compartment, 'commercial');
      assert.equal(ev.peers.redline.present, false);
      assert.ok(
        ev.rejectedSources.some(
          (r) => r.source === '.redline.json' && r.reason === 'compartment-wall-blocked'
        )
      );
      assert.equal(ev.sanitization.secretsStripped, true);
      const serialized = JSON.stringify(ev);
      assert.ok(!serialized.includes('sk-ant-api03-ABCDEF'));
      assert.ok(!serialized.includes('ops@example.com'));
    });

    it('never mutates .dealmaker.json, sibling Crew peer stores, or .ai-audit/ across all 8 engine commands', () => {
      seedRichWorkspace(sb.cwd);
      writeText(sb.cwd, 'docs/proof.md', '# Proof\nShipped feature documentation.\n');

      // Add a deal and objectionPlaybook entry to .dealmaker.json for full read coverage
      const dmPath = path.join(sb.cwd, '.dealmaker.json');
      const dmObj = JSON.parse(fs.readFileSync(dmPath, 'utf8'));
      dmObj.deals = [
        {
          id: 'DEAL-IMMUT-1',
          accountSlug: 'immut-acct',
          stage: 'discovery',
          icpScore: 80,
          estimatedAcvUsd: 50000,
          discountPct: 10,
          winProbabilityPct: 40,
          verifiedExitCriteria: 'Champion confirmed backlog pain',
          storytellerAligned: true,
          redlinePreflightStatus: 'verified',
          externalMessageStatus: 'draft-only',
        },
      ];
      dmObj.objectionPlaybook = [
        {
          id: 'OBJ-IMMUT-1',
          objection: 'Is this shipped?',
          truthfulCounter: 'Yes, documented in our shipped workspace proof.',
          proofSource: 'shipped:docs/proof.md; storyteller:proofPoints[0]',
        },
      ];
      writeJson(sb.cwd, '.dealmaker.json', dmObj);

      const protectedFiles = [
        '.dealmaker.json',
        '.redline.json',
        '.infrasmith.json',
        '.tinfoil.json',
        '.storyteller.json',
        '.measureup.json',
        '.ai-audit/manifest.json',
        '.ai-audit/annotations.jsonl',
      ];
      const before = snapshotWorkspaceFiles(sb.cwd, protectedFiles);

      const commands = [
        ['status', '--json', '--cwd', sb.cwd],
        [
          'score-icp',
          '--json',
          '--cwd',
          sb.cwd,
          '--input-json',
          JSON.stringify({ accountSlug: 'immut-acct', segmentMatch: 25, authorityMatch: 20, painTriggerVerified: 25, budgetTimelineFit: 15 }),
        ],
        [
          'calc-tco',
          '--json',
          '--cwd',
          sb.cwd,
          '--input-json',
          JSON.stringify({ accountSlug: 'immut-acct', listAnnualAcvUsd: 50000, discountPct: 10, annualBuyerValueUsd: 120000 }),
        ],
        ['autofill-questionnaire', '--json', '--cwd', sb.cwd, '--framework', 'sig-lite'],
        [
          'export-proposal',
          '--json',
          '--cwd',
          sb.cwd,
          '--input-json',
          JSON.stringify({ accountSlug: 'immut-acct', listAnnualAcvUsd: 50000, discountPct: 10, annualBuyerValueUsd: 120000 }),
        ],
        [
          'lint-outreach',
          '--json',
          '--cwd',
          sb.cwd,
          '--input-json',
          JSON.stringify({ accountSlug: 'immut-acct', draft: 'Sharing a concise 30-day pilot outline backed by verified repository controls.' }),
        ],
        ['audit-pipeline', '--json', '--cwd', sb.cwd],
        ['verify-objections', '--json', '--cwd', sb.cwd],
      ];

      for (const args of commands) {
        const cli = runCli(args, { cwd: sb.cwd, env: sb.env });
        assert.equal(cli.status, 0, `Command "${args[0]}" failed: ${cli.stderr}`);
        assert.ok(
          Buffer.byteLength(cli.stdout.trim(), 'utf8') <= dealEngine.MAX_ENGINE_OUTPUT_BYTES,
          `Command "${args[0]}" exceeded 8192-byte stdout cap`
        );
      }

      assertSnapshotUnchanged(sb.cwd, before);
    });
  });

  // -------------------------------------------------------------------------
  // 7. Phase 1 Verifier Hardening Regressions
  // -------------------------------------------------------------------------
  describe('7. Verifier Hardening Regressions (Protected Stores, INV-DC-10, UTF-8 Cap & Compartment Wall)', () => {
    it('blocks case-insensitive, all 13 core Crew stores, .crew/.maestro/.sloptimize, and dot-JSON stores in --out', (t) => {
      const sb = makeSandbox(t);
      const blockedTargets = [
        '.REDLINE.json',
        './.Dealmaker.json',
        '.AI-AUDIT/manifest.json',
        '.GIT/config',
        'sub/.git/config',
        '.propellerhead.json',
        '.neckbeard.json',
        '.hipster.json',
        '.cloutchaser.json',
        '.crew/sparks.yaml',
        '.maestro/cue.yaml',
        '.sloptimize/cache.json',
        '.custom-persona.json',
        '.custom-inbox.jsonl',
      ];
      for (const target of blockedTargets) {
        assert.throws(
          () => dealEngine.resolveSafeOutputPath(sb.cwd, target, '.local/default.md'),
          /protected Crew or Git path/i,
          `Expected resolveSafeOutputPath to block protected target "${target}"`
        );
      }
    });

    it('enforces INV-DC-10 across FedRAMP levels, CMMC 2.0, ISO/IEC 27001, HIPAA compliant, verify-objections expired refs, and export-proposal MAP/exitCriteria', (t) => {
      const sb = makeSandbox(t);
      const unverifiedClaims = [
        'We are FedRAMP Moderate authorized',
        'We are FedRAMP High certified',
        'We are CMMC 2.0 Level 2 certified',
        'We are ISO/IEC 27001 certified',
        'We are HIPAA compliant',
      ];
      for (const claim of unverifiedClaims) {
        const res = evidenceLoader.applyHardCopyLock(claim, {
          attestationStatus: { certified: false, certifiedFrameworks: [] },
        });
        assert.equal(res.locked, true, `Expected INV-DC-10 lock to trigger on "${claim}"`);
        assert.ok(res.violations.length >= 1);
        assert.ok(res.safeText.includes(evidenceLoader.HARD_COPY_LOCK_RECOMMENDATION));
      }

      // Expired SOC 2 + bare unverified HIPAA string + active CMMC Level 2
      writeJson(sb.cwd, '.redline.json', {
        approvedClaims: ['Deterministic local audit trail'],
        blockedClaims: ['Guaranteed zero downtime'],
        verifiedCertifications: ['HIPAA'],
        auditorAttestations: [
          {
            id: 'ATT-SOC2-EXP',
            framework: 'SOC 2 Type II',
            auditor: 'Old CPA',
            verified: true,
            status: 'expired',
            validUntil: '2020-01-01',
          },
          {
            id: 'ATT-CMMC-ACT',
            framework: 'CMMC 2.0 Level 2',
            auditor: 'Accredited C3PAO',
            verified: true,
            status: 'active',
            validUntil: '2099-01-01',
          },
        ],
      });

      const objRes = gateAuditors.verifyObjections(
        {
          objectionPlaybook: [
            {
              id: 'OBJ-EXP-SOC2',
              objection: 'Are you SOC 2 certified?',
              truthfulCounter: 'Sharing our workspace security summary.',
              proofSource: 'redline:SOC 2 Type II',
            },
            {
              id: 'OBJ-RAW-IDX',
              objection: 'Send attestation 0?',
              truthfulCounter: 'Sharing our workspace security summary.',
              proofSource: 'redline:auditorAttestations[0]',
            },
            {
              id: 'OBJ-BARE-HIPAA',
              objection: 'Are you HIPAA certified?',
              truthfulCounter: 'Sharing our workspace security summary.',
              proofSource: 'redline:verifiedCertifications',
            },
            {
              id: 'OBJ-BLOCKED-BRACKET',
              objection: 'Zero downtime?',
              truthfulCounter: 'Sharing our workspace security summary.',
              proofSource: 'redline:blockedClaims[0]',
            },
            {
              id: 'OBJ-VALID-CMMC',
              objection: 'CMMC attestation?',
              truthfulCounter: 'Active CMMC 2.0 Level 2 attestation verified in RedLine.',
              proofSource: 'redline:auditorAttestations[1]',
            },
          ],
        },
        { cwd: sb.cwd, env: sb.env }
      );
      assert.equal(objRes.passed, false);
      assert.ok(objRes.summary.invDc10Violations >= 3);
      const byId = Object.fromEntries(objRes.entries.map((e) => [e.id, e]));
      assert.equal(byId['OBJ-EXP-SOC2'].passed, false);
      assert.equal(byId['OBJ-RAW-IDX'].passed, false);
      assert.equal(byId['OBJ-BARE-HIPAA'].passed, false);
      assert.equal(byId['OBJ-BLOCKED-BRACKET'].passed, false);
      assert.equal(byId['OBJ-VALID-CMMC'].passed, true);

      // export-proposal applies INV-DC-10 to painTrigger, pilotMap, and exitCriteria
      const propRes = dealEngine.exportProposal(
        {
          accountSlug: 'hard-copy-prop',
          listAnnualAcvUsd: 40000,
          discountPct: 5,
          annualBuyerValueUsd: 120000,
          painTrigger: 'Buyer requires FedRAMP Moderate authorized deployment',
          pilotMap: [
            {
              week: 'Week 1',
              milestone: 'Prove HIPAA compliant telemetry pipeline',
              exitSignal: 'Confirm ISO/IEC 27001 certified workspace',
            },
          ],
          exitCriteria: ['Deliver SOC 2 Type II certified report by Week 4'],
          format: 'json',
        },
        { cwd: sb.cwd, env: sb.env }
      );
      const exported = JSON.parse(
        fs.readFileSync(path.join(sb.cwd, propRes.artifactPath), 'utf8')
      );
      assert.ok(!exported.painTrigger.includes('FedRAMP Moderate authorized'));
      assert.ok(exported.painTrigger.includes(evidenceLoader.HARD_COPY_LOCK_RECOMMENDATION));
      assert.ok(!exported.pilotMap[0].milestone.includes('HIPAA compliant'));
      assert.ok(!exported.pilotMap[0].exitSignal.includes('ISO/IEC 27001 certified'));
      assert.ok(!exported.exitCriteria[0].includes('SOC 2 Type II certified'));
      assert.equal(exported.preflight.redlinePassed, false);
      assert.equal(exported.preflight.redlineHardBlocked, true);
      assert.equal(exported.preflight.gateStatus, 'NEEDS_REMEDIATION');
    });

    it('guarantees enforceOutputBudget Pass 3 & CLI frame strictly <= maxBytes even with huge artifactPath and multi-byte/escaped strings', (t) => {
      const sb = makeSandbox(t);
      const hugePayload = { ok: true, command: 'audit-pipeline' };
      for (let i = 0; i < 500; i += 1) {
        hugePayload[`k${i}`] = `value-${i}-${'x'.repeat(30)}`;
      }
      const hugeArt = `.local/${'a'.repeat(9000)}.json`;
      const budgeted = dealEngine.enforceOutputBudget(hugePayload, {
        maxBytes: dealEngine.MAX_ENGINE_OUTPUT_BYTES,
        artifactPath: hugeArt,
      });
      assert.ok(
        Buffer.byteLength(budgeted.json, 'utf8') <= dealEngine.MAX_ENGINE_OUTPUT_BYTES,
        `Pass 3 exceeded 8192 bytes: ${budgeted.bytes}`
      );
      assert.equal(budgeted.truncated, true);
      assert.doesNotThrow(() => JSON.parse(budgeted.json));

      const escapedPayload = {
        ok: true,
        command: '\u0001'.repeat(200),
        blob: '🚀'.repeat(400),
      };
      const tight = dealEngine.enforceOutputBudget(escapedPayload, {
        maxBytes: 512,
        artifactPath: `\u0001${'🚀'.repeat(200)}`,
      });
      assert.ok(
        Buffer.byteLength(tight.json, 'utf8') <= 512,
        `Tight UTF-8 budget exceeded 512 bytes: ${tight.bytes}`
      );
      assert.doesNotThrow(() => JSON.parse(tight.json));

      // Verify CLI total stdout including trailing newline stays <= 8192 bytes
      const cli = runCli(['status', '--json', '--cwd', sb.cwd], { cwd: sb.cwd, env: sb.env });
      assert.equal(cli.status, 0);
      assert.ok(Buffer.byteLength(cli.stdout, 'utf8') <= dealEngine.MAX_ENGINE_OUTPUT_BYTES);
    });

    it('prevents explicit --compartment commercial from inheriting regulated enclaveId, blocks cmmc-tagged peer controls, and redacts sensitive handoff envelopes', (t) => {
      const sb = makeSandbox(t);
      writeJson(sb.cwd, '.crew.json', {
        compartment: 'cmmc',
        enclaveId: 'dod-enclave-1',
      });
      writeJson(sb.cwd, '.dealmaker.json', {
        schemaVersion: 1,
        compartment: 'cmmc',
        enclaveId: 'dod-enclave-1',
        deals: [
          {
            id: 'DEAL-DOD-1',
            accountSlug: 'dod-prime',
            stage: 'proposal',
            icpScore: 85,
            estimatedAcvUsd: 100000,
          },
        ],
      });
      writeJson(sb.cwd, '.redline.json', {
        approvedClaims: ['Commercial safe claim'],
        controls: [
          { id: 'CTRL-COMM', domain: 'compliance', summary: 'Commercial control', compartment: 'commercial' },
          { id: 'CTRL-CMMC', domain: 'compliance', summary: 'Classified CMMC enclave control', compartment: 'cmmc' },
        ],
      });

      const commEvidence = evidenceLoader.collectEvidence({
        cwd: sb.cwd,
        env: sb.env,
        compartment: 'commercial',
      });
      assert.equal(commEvidence.compartment, 'commercial');
      assert.equal(commEvidence.enclaveId, null);
      assert.equal(commEvidence.isRegulated, false);
      assert.equal(commEvidence.ledgerPresent, false);
      assert.ok(
        commEvidence.rejectedSources.some((r) => r.source === '.dealmaker.json' && r.reason === 'compartment-wall-blocked')
      );
      assert.ok(commEvidence.controls.some((c) => c.id === 'CTRL-COMM'));
      assert.ok(!commEvidence.controls.some((c) => c.id === 'CTRL-CMMC'));

      // Verify sensitive closed_won syncEnvelope is redacted rather than echoed raw
      const sb2 = makeSandbox(t);
      fs.mkdirSync(path.join(sb2.cwd, '.ai-audit'), { recursive: true });
      writeJson(sb2.cwd, '.ai-audit/manifest.json', {
        latestPrismRisk: 'high https://internal.corp.local/secret',
      });
      const pipe = gateAuditors.auditPipeline(
        {
          deals: [
            {
              id: 'DEAL-LEAK-1',
              accountSlug: 'leak-acct',
              stage: 'closed_won',
              icpScore: 85,
              estimatedAcvUsd: 50000,
              discountPct: 5,
              winProbabilityPct: 100,
              verifiedExitCriteria: 'Signed MSA with token SG.abcdefghijklmnopqrstuv.1234567890abcdef1234567890abcdef',
              redlinePreflightStatus: 'verified',
              externalMessageStatus: 'draft-only',
            },
          ],
        },
        { cwd: sb2.cwd, env: sb2.env }
      );
      assert.equal(pipe.passed, false);
      assert.equal(pipe.closedWonHandoffs.length, 1);
      assert.equal(pipe.closedWonHandoffs[0].clean, false);
      assert.ok(!JSON.stringify(pipe).includes('SG.abcdefghijklmnopqrstuv'));
      assert.ok(!JSON.stringify(pipe).includes('internal.corp.local'));
    });
  });

  // -------------------------------------------------------------------------
  // 8. Tier 1 Regressions: >12mo Payback, 3-Yr/Negative-Margin TCO,
  //    Contradictory Peer Evidence, >128 Pagination & Auditor Edge Cases
  // -------------------------------------------------------------------------
  describe('8. Tier 1 TCO Payback Regressions, Contradictory Peers, >128 Pagination & Auditor Edge Cases', () => {
    it('computes >12 month payback without repeating one-time implementationFeeUsd in Year 2-3 recurring costs', () => {
      seedRichWorkspace(sb.cwd);

      // Scenario A: Year-2 payback (exact 24.00 months)
      // ACV=$40,000/yr, one-time impl=$20,000, credited pilot, Value=$50,000/yr, term=3yr
      // Year 1: cost=$60,000, value=$50,000, cumNet=-$10,000
      // Year 2: cost=$40,000 (NO impl repeat), value=$50,000, cumCost=$100,000, cumVal=$100,000, cumNet=$0 -> 24.0 mo
      // Year 3: cost=$40,000 (NO impl repeat), value=$50,000, cumCost=$140,000, cumVal=$150,000, cumNet=+$10,000
      const yr2Exact = dealEngine.calcTco(
        {
          accountSlug: 'yr2-exact-payback',
          listAnnualAcvUsd: 40000,
          discountPct: 0,
          implementationFeeUsd: 20000,
          pilotFeeUsd: 4000,
          pilotCreditedToAnnual: true,
          termYears: 3,
          annualBuyerValueUsd: 50000,
        },
        { cwd: sb.cwd, env: sb.env }
      );
      assert.equal(yr2Exact.ok, true);
      assert.equal(yr2Exact.pricing.oneTimeFeesUsd, 20000);
      assert.equal(yr2Exact.pricing.recurringAnnualCostUsd, 40000);
      assert.equal(yr2Exact.pricing.year1TotalCostUsd, 60000);
      assert.equal(yr2Exact.pricing.totalContractValueUsd, 140000);
      assert.equal(yr2Exact.roi.year1NetBenefitUsd, -10000);
      assert.equal(yr2Exact.roi.recurringAnnualNetBenefitUsd, 10000);
      assert.equal(yr2Exact.roi.multiYearBenefitUsd, 10000);
      assert.equal(yr2Exact.roi.paybackMonths, 24);
      assert.equal(yr2Exact.roi.neverPaysBack, false);
      assert.deepEqual(
        yr2Exact.roi.annualCashflows.map((y) => ({
          year: y.year,
          annualCostUsd: y.annualCostUsd,
          cumulativeCostUsd: y.cumulativeCostUsd,
          cumulativeBuyerValueUsd: y.cumulativeBuyerValueUsd,
          cumulativeNetCashflowUsd: y.cumulativeNetCashflowUsd,
        })),
        [
          { year: 1, annualCostUsd: 60000, cumulativeCostUsd: 60000, cumulativeBuyerValueUsd: 50000, cumulativeNetCashflowUsd: -10000 },
          { year: 2, annualCostUsd: 40000, cumulativeCostUsd: 100000, cumulativeBuyerValueUsd: 100000, cumulativeNetCashflowUsd: 0 },
          { year: 3, annualCostUsd: 40000, cumulativeCostUsd: 140000, cumulativeBuyerValueUsd: 150000, cumulativeNetCashflowUsd: 10000 },
        ]
      );

      // Scenario B: Mid-Year-2 payback (20.00 months)
      // ACV=$40,000, impl=$20,000, Value=$52,000/yr
      // Year 1 deficit = $8,000; Year 2+ recurring net = $12,000/yr ($1,000/mo) -> 12 + 8 = 20.0 months
      const yr2Mid = dealEngine.calcTco(
        {
          accountSlug: 'yr2-mid-payback',
          listAnnualAcvUsd: 40000,
          discountPct: 0,
          implementationFeeUsd: 20000,
          termYears: 3,
          annualBuyerValueUsd: 52000,
        },
        { cwd: sb.cwd, env: sb.env }
      );
      assert.equal(yr2Mid.roi.paybackMonths, 20);
      assert.equal(yr2Mid.roi.annualCashflows[0].cumulativeNetCashflowUsd, -8000);
      assert.equal(yr2Mid.roi.annualCashflows[1].cumulativeNetCashflowUsd, 4000);
      assert.equal(yr2Mid.roi.annualCashflows[2].cumulativeNetCashflowUsd, 16000);

      // Scenario C: Year-3 payback (30.00 months) with non-credited pilot fee + implementation fee
      // ACV=$40,000, impl=$20,000, non-credited pilot=$5,000 (oneTime=$25,000), Value=$50,000/yr, term=3yr
      // Year 1: cost=$65,000, cumNet=-$15,000
      // Year 2: cost=$40,000 (neither impl nor pilot repeated), cumCost=$105,000, cumVal=$100,000, cumNet=-$5,000
      // Year 3: cost=$40,000, cumCost=$145,000, cumVal=$150,000, cumNet=+$5,000 -> 12 + (15000/10000)*12 = 30.0 months
      const yr3Mid = dealEngine.calcTco(
        {
          accountSlug: 'yr3-mid-payback',
          listAnnualAcvUsd: 40000,
          discountPct: 0,
          implementationFeeUsd: 20000,
          pilotFeeUsd: 5000,
          pilotCreditedToAnnual: false,
          termYears: 3,
          annualBuyerValueUsd: 50000,
        },
        { cwd: sb.cwd, env: sb.env }
      );
      assert.equal(yr3Mid.pricing.oneTimeFeesUsd, 25000);
      assert.equal(yr3Mid.pricing.year1TotalCostUsd, 65000);
      assert.equal(yr3Mid.pricing.totalContractValueUsd, 145000);
      assert.equal(yr3Mid.roi.paybackMonths, 30);
      assert.equal(yr3Mid.roi.annualCashflows[1].annualCostUsd, 40000);
      assert.equal(yr3Mid.roi.annualCashflows[1].cumulativeNetCashflowUsd, -5000);
      assert.equal(yr3Mid.roi.annualCashflows[2].annualCostUsd, 40000);
      assert.equal(yr3Mid.roi.annualCashflows[2].cumulativeNetCashflowUsd, 5000);
      assert.equal(yr3Mid.roi.multiYearBenefitUsd, 5000);
    });

    it('handles 3-year TCO edge cases, negative vendor gross margin, and never-pays-back deals cleanly', () => {
      seedRichWorkspace(sb.cwd);

      // 1. Negative recurring buyer net benefit (V < A): never pays back
      const negBuyerNet = dealEngine.calcTco(
        {
          accountSlug: 'never-pays-back-neg',
          listAnnualAcvUsd: 50000,
          discountPct: 10, // ACV = $45,000
          implementationFeeUsd: 10000,
          termYears: 3,
          annualBuyerValueUsd: 35000, // loses $10,000/yr recurring!
        },
        { cwd: sb.cwd, env: sb.env }
      );
      assert.equal(negBuyerNet.roi.paybackMonths, null);
      assert.equal(negBuyerNet.roi.neverPaysBack, true);
      assert.equal(negBuyerNet.roi.recurringAnnualNetBenefitUsd, -10000);
      assert.equal(negBuyerNet.roi.annualCashflows[0].cumulativeNetCashflowUsd, -20000);
      assert.equal(negBuyerNet.roi.annualCashflows[1].cumulativeNetCashflowUsd, -30000);
      assert.equal(negBuyerNet.roi.annualCashflows[2].cumulativeNetCashflowUsd, -40000);
      assert.equal(negBuyerNet.roi.multiYearBenefitUsd, -40000);
      assert.ok(negBuyerNet.warnings.some((w) => /never reaches payback/i.test(w)));

      // 2. Zero recurring buyer net benefit (V === A) with positive implementation fee: never pays back
      const zeroRecurringNet = dealEngine.calcTco(
        {
          accountSlug: 'never-pays-back-flat',
          listAnnualAcvUsd: 45000,
          discountPct: 0,
          implementationFeeUsd: 15000,
          termYears: 3,
          annualBuyerValueUsd: 45000,
        },
        { cwd: sb.cwd, env: sb.env }
      );
      assert.equal(zeroRecurringNet.roi.paybackMonths, null);
      assert.equal(zeroRecurringNet.roi.neverPaysBack, true);
      assert.equal(zeroRecurringNet.roi.annualCashflows[0].cumulativeNetCashflowUsd, -15000);
      assert.equal(zeroRecurringNet.roi.annualCashflows[1].cumulativeNetCashflowUsd, -15000);
      assert.equal(zeroRecurringNet.roi.annualCashflows[2].cumulativeNetCashflowUsd, -15000);

      // 3. Zero implementation fee with V < A (regression: previously reported bogus >12mo payback!)
      const zeroImplUnderwater = dealEngine.calcTco(
        {
          accountSlug: 'underwater-zero-impl',
          listAnnualAcvUsd: 50000,
          discountPct: 0,
          implementationFeeUsd: 0,
          termYears: 3,
          annualBuyerValueUsd: 40000,
        },
        { cwd: sb.cwd, env: sb.env }
      );
      assert.equal(zeroImplUnderwater.roi.paybackMonths, null);
      assert.equal(zeroImplUnderwater.roi.neverPaysBack, true);
      assert.equal(zeroImplUnderwater.roi.multiYearBenefitUsd, -30000);

      // 4. Negative vendor gross margin (COGS > ACV): blocked by MeasureUp floor
      const negVendorMargin = dealEngine.calcTco(
        {
          accountSlug: 'neg-vendor-margin',
          listAnnualAcvUsd: 50000,
          discountPct: 10, // ACV = $45,000
          cogsUsd: 54000, // GM = (45000 - 54000) / 45000 = -20%
          termYears: 3,
          annualBuyerValueUsd: 120000,
        },
        { cwd: sb.cwd, env: sb.env }
      );
      assert.equal(negVendorMargin.pricing.grossMarginPct, -20);
      assert.equal(negVendorMargin.measureUpCheck.passed, false);
      assert.equal(negVendorMargin.gateStatus, 'BLOCKED');
      assert.ok(negVendorMargin.measureUpCheck.violations.some((v) => /margin/i.test(v)));

      // 5. Extreme discount (90% off with 88% base GM => COGS 12% / 0.1 = 120% => -20% GM)
      const extremeDiscount = dealEngine.calcTco(
        {
          accountSlug: 'extreme-discount-neg-gm',
          listAnnualAcvUsd: 150000,
          discountPct: 90,
          termYears: 3,
          annualBuyerValueUsd: 90000,
        },
        { cwd: sb.cwd, env: sb.env }
      );
      assert.equal(extremeDiscount.pricing.grossMarginPct, -20);
      assert.equal(extremeDiscount.measureUpCheck.passed, false);
      assert.equal(extremeDiscount.gateStatus, 'BLOCKED');

      // 6. Export proposal Markdown clearly labels never-pays-back deals instead of NEEDS_VERIFICATION
      const prop = dealEngine.exportProposal(
        {
          accountSlug: 'never-payback-prop',
          listAnnualAcvUsd: 50000,
          discountPct: 0,
          implementationFeeUsd: 10000,
          termYears: 3,
          annualBuyerValueUsd: 40000,
          format: 'md',
        },
        { cwd: sb.cwd, env: sb.env }
      );
      const md = fs.readFileSync(path.join(sb.cwd, prop.artifactPath), 'utf8');
      assert.ok(md.includes('Never (negative/zero recurring net benefit)'));
    });

    it('detects and fails closed on contradictory peer evidence across SLA, shipped/roadmap, blocked claims, and attestations', () => {
      seedRichWorkspace(sb.cwd, { certifiedSoc2: false });

      // Inject contradictory peer stores:
      // 1. RedLine uptime=99.9% & breach=24h vs InfraSmith uptime=99.5% & rto=12h vs TinFoil breach=72h vs SLA.md rto=4h
      writeJson(sb.cwd, '.redline.json', {
        approvedClaims: [
          'Control Readiness & Pre-Assessment Evidence backed by repo controls',
          '10x revenue overnight', // contradicts StoryTeller forbiddenClaims
        ],
        blockedClaims: ['Guaranteed zero-breach SLA'],
        slaBounds: { uptimeTargetPct: 99.9, breachNotificationHours: 24, supportResponseHours: 4 },
        auditorAttestations: [
          {
            framework: 'SOC 2 Type II',
            auditor: 'Independent CPA Assurance LLP',
            status: 'active',
            verified: true,
            expiresAt: '2099-12-31T00:00:00Z',
          },
          {
            framework: 'SOC 2 Type II',
            auditor: 'Independent CPA Assurance LLP',
            status: 'revoked',
            verified: false,
          },
        ],
      });
      writeJson(sb.cwd, '.infrasmith.json', {
        backupPolicy: 'Daily encrypted snapshots',
        slaBounds: { uptimeTargetPct: 99.5, rtoHours: 12, rpoHours: 1 },
      });
      writeJson(sb.cwd, '.tinfoil.json', {
        encryption: 'AES-256 and TLS 1.3',
        vulnerabilityPolicy: { summary: '24h triage', breachNotificationHours: 72 },
      });
      writeJson(sb.cwd, '.storyteller.json', {
        positioning: ['We are ISO 27001 certified enterprise software'], // contradicts uncertified RedLine
        proofPoints: [
          'Deterministic local guardrails',
          'Guaranteed zero-breach SLA', // contradicts RedLine blockedClaims
        ],
        forbiddenClaims: ['10x revenue overnight'],
        shippedCapabilities: [
          'Contested Real-Time Billing Sync', // contradicts RainMaker roadmapDoNotPromise
        ],
      });
      writeJson(sb.cwd, '.rainmaker.json', {
        roadmapDoNotPromise: ['Contested Real-Time Billing Sync'],
      });

      const ev = evidenceLoader.collectEvidence({ cwd: sb.cwd, env: sb.env });

      // Revocation conflict forces INV-DC-10 Hard Copy Lock fail-closed
      assert.equal(ev.attestationStatus.certified, false);
      assert.equal(ev.attestationStatus.hardCopyLock, true);
      assert.ok(ev.conflicts.some((c) => c.kind === 'attestation-revocation-conflict'));

      // SLA conflicts adopt conservative bounds (min uptime, max hours)
      assert.equal(ev.slaBounds.uptimeTargetPct, 99.5);
      assert.equal(ev.slaBounds.breachNotificationHours, 72);
      assert.equal(ev.slaBounds.rtoHours, 12);
      assert.ok(ev.slaBounds.conflicts.some((c) => c.metric === 'uptimeTargetPct'));
      assert.ok(ev.slaBounds.conflicts.some((c) => c.metric === 'breachNotificationHours'));
      assert.ok(ev.slaBounds.conflicts.some((c) => c.metric === 'rtoHours'));

      // Shipped vs Roadmap: roadmapDoNotPromise wins and item is stripped from shippedCapabilities
      assert.ok(ev.conflicts.some((c) => c.kind === 'shipped-vs-roadmap'));
      assert.ok(!ev.shippedCapabilities.some((s) => s.capability === 'Contested Real-Time Billing Sync'));
      assert.ok(ev.roadmapDoNotPromise.some((r) => r.item === 'Contested Real-Time Billing Sync'));

      // Approved vs Blocked: blocked claims win in both directions
      assert.ok(ev.conflicts.filter((c) => c.kind === 'approved-vs-blocked-claim').length >= 2);
      assert.ok(!ev.peers.storyteller.proofPoints.includes('Guaranteed zero-breach SLA'));
      assert.ok(!ev.peers.redline.approvedClaims.includes('10x revenue overnight'));

      // Cross-peer unverified certification claim conflict recorded
      assert.ok(ev.conflicts.some((c) => c.kind === 'peer-certification-conflict'));
      assert.equal(ev.summary.conflictsCount, ev.conflicts.length);

      // Questionnaire fails closed on conflicted SLA, backup/DR, breach-notification, and revoked SOC 2
      const qRes = dealEngine.autofillQuestionnaire(
        { framework: 'sig-lite' },
        { cwd: sb.cwd, env: sb.env }
      );
      const byDomain = new Map(qRes.answers.map((a) => [a.domain, a]));
      for (const conflictedDomain of ['compliance', 'availability', 'backup-dr', 'incident-response']) {
        const item = byDomain.get(conflictedDomain);
        assert.equal(item.status, 'NEEDS_VERIFICATION', `Conflicted ${conflictedDomain} must fail closed`);
        assert.ok(item.citations.length >= 1, `Conflicted ${conflictedDomain} should cite conflicting peer(s)`);
        if (conflictedDomain !== 'compliance') {
          assert.equal(item.answer, null);
          assert.match(item.evidenceGap, /Conflicting peer evidence/i);
        }
      }
    });

    it('supports >128-question security questionnaires and offset/limit pagination across inline and synced banks', () => {
      seedRichWorkspace(sb.cwd, { certifiedSoc2: false });

      // 1. Inline 160-question array (>128) without pagination returns all 160 answers
      const domains = [
        'encryption',
        'access-control',
        'vulnerability-management',
        'logging-monitoring',
        'availability',
        'backup-dr',
        'incident-response',
        'privacy',
        'ci-cd',
        'compliance',
      ];
      const questions160 = Array.from({ length: 160 }, (_, idx) => ({
        id: `CAIQ-${String(idx + 1).padStart(3, '0')}`,
        framework: 'csa-caiq',
        domain: domains[idx % domains.length],
        question: `Control verification item ${idx + 1} for ${domains[idx % domains.length]}?`,
      }));

      const fullRes = dealEngine.autofillQuestionnaire(
        { framework: 'csa-caiq', questions: questions160 },
        { cwd: sb.cwd, env: sb.env }
      );
      assert.equal(fullRes.ok, true);
      assert.equal(fullRes.summary.total, 160);
      assert.equal(fullRes.summary.totalAvailable, 160);
      assert.equal(fullRes.answers.length, 160);
      assert.equal(fullRes.pagination.totalQuestions, 160);
      assert.equal(fullRes.pagination.returned, 160);
      assert.equal(fullRes.pagination.hasMore, false);
      assert.equal(fullRes.pagination.nextOffset, null);
      assert.equal(fullRes.answers[128].id, 'CAIQ-129');
      assert.equal(fullRes.answers[159].id, 'CAIQ-160');

      // 2. Explicit offset/limit pagination across all 160 questions (64 + 64 + 32)
      const collected = [];
      let offset = 0;
      let pages = 0;
      while (true) {
        const page = dealEngine.autofillQuestionnaire(
          { framework: 'csa-caiq', questions: questions160 },
          { cwd: sb.cwd, env: sb.env, offset, limit: 64 }
        );
        pages += 1;
        collected.push(...page.answers);
        if (!page.pagination.hasMore) {
          assert.equal(page.pagination.nextOffset, null);
          break;
        }
        assert.equal(page.pagination.nextOffset, offset + page.answers.length);
        offset = page.pagination.nextOffset;
      }
      assert.equal(pages, 3);
      assert.equal(collected.length, 160);
      assert.deepEqual(
        collected.map((a) => a.id),
        questions160.map((q) => q.id)
      );

      // 3. Synced SHA-256-verified dataset with 160 questions (>128, spanning 4 internal 50-row pages)
      const datasetsDir = path.join(sb.crewDir, 'datasets');
      const bankDir = path.join(datasetsDir, 'csa-caiq-sig-lite', '2026.12.01');
      fs.mkdirSync(bankDir, { recursive: true });
      const jsonlBody = `${questions160.map((q) => JSON.stringify(q)).join('\n')}\n`;
      const dataPath = path.join(bankDir, 'data.jsonl');
      fs.writeFileSync(dataPath, jsonlBody, 'utf8');
      const dataSha = crypto.createHash('sha256').update(jsonlBody, 'utf8').digest('hex');
      writeJson(bankDir, 'manifest.json', {
        datasetId: 'csa-caiq-sig-lite',
        version: '2026.12.01',
        files: [{ path: 'data.jsonl', sha256: dataSha }],
      });
      writeJson(path.join(datasetsDir, 'csa-caiq-sig-lite'), 'current.json', {
        datasetId: 'csa-caiq-sig-lite',
        version: '2026.12.01',
      });

      const syncedFull = dealEngine.autofillQuestionnaire(
        { framework: 'csa-caiq' },
        { cwd: sb.cwd, env: sb.env, datasetsDir }
      );
      assert.equal(syncedFull.ok, true);
      assert.equal(syncedFull.datasets.questionnaireBank.synced, true);
      assert.equal(syncedFull.summary.total, 160);
      assert.equal(syncedFull.answers[159].id, 'CAIQ-160');

      // CLI --offset 128 --limit 50 stays <= 8192 bytes and returns items 129..160
      const cliPage = runCli(
        [
          'autofill-questionnaire',
          '--json',
          '--cwd',
          sb.cwd,
          '--framework',
          'csa-caiq',
          '--datasets-dir',
          datasetsDir,
          '--offset',
          '128',
          '--limit',
          '50',
        ],
        { cwd: sb.cwd, env: sb.env }
      );
      assert.equal(cliPage.status, 0, cliPage.stderr);
      assert.ok(Buffer.byteLength(cliPage.stdout, 'utf8') <= dealEngine.MAX_ENGINE_OUTPUT_BYTES);
      const parsedCli = JSON.parse(cliPage.stdout);
      assert.equal(parsedCli.pagination.totalQuestions, 160);
      assert.equal(parsedCli.pagination.offset, 128);
      assert.equal(parsedCli.pagination.returned, 32);
      assert.equal(parsedCli.pagination.hasMore, false);
    });

    it('covers auditPipeline edge cases: empty pipeline, dealId filter, closed_lost, early/borderline/low ICP, MAP/EB inference, external send env, and digest deltas', () => {
      seedRichWorkspace(sb.cwd, { certifiedSoc2: false });

      // 1. Empty pipeline passes cleanly
      const emptyRes = gateAuditors.auditPipeline({ deals: [] }, { cwd: sb.cwd, env: sb.env });
      assert.equal(emptyRes.ok, true);
      assert.equal(emptyRes.passed, true);
      assert.equal(emptyRes.summary.totalDeals, 0);
      assert.equal(emptyRes.summary.forecastInflationUsd, 0);
      assert.equal(emptyRes.pushback, null);

      const edgeDeals = [
        // Lead with happy-ears (>25%, no exit criteria) -> strategic only, capped to 20%
        {
          id: 'DEAL-LEAD-HE',
          accountSlug: 'lead-he',
          stage: 'lead',
          icpScore: 75,
          estimatedAcvUsd: 100000,
          discountPct: 0,
          winProbabilityPct: 45,
          storytellerAligned: true,
        },
        // Qualification missing exit criteria -> hardGateFailed, verified=0
        {
          id: 'DEAL-QUAL-NOEXIT',
          accountSlug: 'qual-noexit',
          stage: 'qualification',
          icpScore: 75,
          estimatedAcvUsd: 80000,
          discountPct: 5,
          winProbabilityPct: 35,
          verifiedExitCriteria: '',
          storytellerAligned: true,
        },
        // Discovery borderline ICP (60) -> capped to 30%
        {
          id: 'DEAL-BORDERLINE',
          accountSlug: 'borderline-icp',
          stage: 'discovery',
          icpScore: 60,
          estimatedAcvUsd: 100000,
          discountPct: 5,
          winProbabilityPct: 40,
          verifiedExitCriteria: 'Technical champion confirmed backlog',
          storytellerAligned: true,
        },
        // Discovery > 40% with EB string inference -> NOT happy-ears
        {
          id: 'DEAL-EB-STR',
          accountSlug: 'eb-string',
          stage: 'discovery',
          icpScore: 85,
          estimatedAcvUsd: 60000,
          discountPct: 5,
          winProbabilityPct: 55,
          economicBuyer: 'CFO approved pilot budget',
          verifiedExitCriteria: 'Pilot scope confirmed',
          storytellerAligned: true,
        },
        // Negotiation > 60% with mapConfirmed=false -> HAPPY_EARS_LATE_STAGE, capped to 60%
        {
          id: 'DEAL-NEG-NOMAP',
          accountSlug: 'neg-nomap',
          stage: 'negotiation',
          icpScore: 85,
          estimatedAcvUsd: 100000,
          discountPct: 10,
          winProbabilityPct: 85,
          mapConfirmed: false,
          verifiedExitCriteria: 'Procurement reviewing MSA',
          redlinePreflightStatus: 'verified',
          storytellerAligned: true,
        },
        // Proposal with StoryTeller unaligned + forbidden claim + RedLine blocked -> hardGateFailed
        {
          id: 'DEAL-ST-RL-FAIL',
          accountSlug: 'st-rl-fail',
          stage: 'proposal',
          icpScore: 80,
          estimatedAcvUsd: 90000,
          discountPct: 5,
          winProbabilityPct: 50,
          verifiedExitCriteria: 'Promised 10x revenue overnight',
          redlinePreflightStatus: 'blocked',
          storytellerAligned: false,
        },
        // Sent without DEALMAKER_EXTERNAL_CONFIRMED=1 -> UNCONFIRMED_EXTERNAL_SEND
        {
          id: 'DEAL-UNCONF-SEND',
          accountSlug: 'unconf-send',
          stage: 'discovery',
          icpScore: 85,
          estimatedAcvUsd: 50000,
          discountPct: 5,
          winProbabilityPct: 30,
          verifiedExitCriteria: 'Confirmed pain',
          storytellerAligned: true,
          externalMessageStatus: 'sent',
        },
        // Closed lost with low ICP & high discount -> exempt from active ACV & ICP/margin flags
        {
          id: 'DEAL-LOST',
          accountSlug: 'lost-acct',
          stage: 'closed_lost',
          icpScore: 20,
          estimatedAcvUsd: 200000,
          discountPct: 50,
          winProbabilityPct: 0,
          storytellerAligned: false,
        },
        // Unknown stage -> normalized to lead
        {
          id: 'DEAL-UNKNOWN-STAGE',
          accountSlug: 'unknown-stage',
          stage: 'mystery_stage',
          icpScore: 75,
          estimatedAcvUsd: 20000,
          discountPct: 0,
          winProbabilityPct: 15,
          storytellerAligned: true,
        },
      ];

      const full = gateAuditors.auditPipeline({ deals: edgeDeals }, { cwd: sb.cwd, env: sb.env });
      const byId = new Map(full.deals.map((d) => [d.id, d]));

      assert.equal(byId.get('DEAL-LEAD-HE').verifiedProbabilityPct, 20);
      assert.ok(byId.get('DEAL-LEAD-HE').flags.some((f) => f.code === 'HAPPY_EARS_EARLY_STAGE'));

      assert.equal(byId.get('DEAL-QUAL-NOEXIT').verifiedWeightedAcvUsd, 0);
      assert.ok(byId.get('DEAL-QUAL-NOEXIT').flags.some((f) => f.code === 'MISSING_EXIT_CRITERIA'));

      assert.equal(byId.get('DEAL-BORDERLINE').verifiedProbabilityPct, 30);
      assert.ok(byId.get('DEAL-BORDERLINE').flags.some((f) => f.code === 'BORDERLINE_ICP'));

      assert.equal(byId.get('DEAL-EB-STR').economicBuyerConfirmed, true);
      assert.equal(byId.get('DEAL-EB-STR').happyEarsFlagged, false);
      assert.equal(byId.get('DEAL-EB-STR').verifiedProbabilityPct, 55);

      assert.equal(byId.get('DEAL-NEG-NOMAP').happyEarsFlagged, true);
      assert.equal(byId.get('DEAL-NEG-NOMAP').verifiedProbabilityPct, 60);
      assert.ok(byId.get('DEAL-NEG-NOMAP').flags.some((f) => f.code === 'HAPPY_EARS_LATE_STAGE'));

      assert.ok(byId.get('DEAL-ST-RL-FAIL').flags.some((f) => f.code === 'STORYTELLER_UNALIGNED'));
      assert.ok(byId.get('DEAL-ST-RL-FAIL').flags.some((f) => f.code === 'STORYTELLER_FORBIDDEN_CLAIM'));
      assert.ok(byId.get('DEAL-ST-RL-FAIL').flags.some((f) => f.code === 'REDLINE_HARD_BLOCK'));
      assert.equal(byId.get('DEAL-ST-RL-FAIL').verifiedWeightedAcvUsd, 0);

      assert.ok(byId.get('DEAL-UNCONF-SEND').flags.some((f) => f.code === 'UNCONFIRMED_EXTERNAL_SEND'));
      assert.equal(byId.get('DEAL-UNCONF-SEND').verifiedWeightedAcvUsd, 0);

      assert.equal(byId.get('DEAL-LOST').flags.length, 0);
      assert.equal(byId.get('DEAL-LOST').rawWeightedAcvUsd, 0);
      assert.equal(byId.get('DEAL-LOST').verifiedWeightedAcvUsd, 0);
      assert.equal(full.summary.closedLostDeals, 1);

      assert.equal(byId.get('DEAL-UNKNOWN-STAGE').stage, 'lead');

      // dealId filter + DEALMAKER_EXTERNAL_CONFIRMED=1 clears UNCONFIRMED_EXTERNAL_SEND
      const confirmedSend = gateAuditors.auditPipeline(
        { deals: edgeDeals, dealId: 'DEAL-UNCONF-SEND' },
        { cwd: sb.cwd, env: Object.assign({}, sb.env, { DEALMAKER_EXTERNAL_CONFIRMED: '1' }) }
      );
      assert.equal(confirmedSend.deals.length, 1);
      assert.equal(confirmedSend.passed, true);
      assert.equal(confirmedSend.deals[0].verifiedWeightedAcvUsd, 15000);

      // sparkDigest.digestHash is deterministic and changes when pipeline state changes
      const repeat = gateAuditors.auditPipeline({ deals: edgeDeals }, { cwd: sb.cwd, env: sb.env });
      assert.equal(repeat.sparkDigest.digestHash, full.sparkDigest.digestHash);
      assert.notEqual(confirmedSend.sparkDigest.digestHash, full.sparkDigest.digestHash);
    });

    it('covers verifyObjections edge cases: + joined paths, line anchors, dir/abs/prefix errors, forbidden refs, base64 secrets, and compartment-blocked peers', () => {
      seedRichWorkspace(sb.cwd, { certifiedSoc2: false });
      writeText(sb.cwd, 'docs/spec-a.md', '# Spec A\nLine 2\nLine 3\n');
      writeText(sb.cwd, 'docs/spec-b.md', '# Spec B\n');

      // 1. Valid multi-clause + joined shipped paths with #L1-L3 anchors and measureup property
      const okRes = gateAuditors.verifyObjections(
        {
          objectionPlaybook: [
            {
              id: 'OBJ-MULTI-OK',
              objection: 'How are pricing floors and specs verified?',
              truthfulCounter: 'Both shipped spec files and MeasureUp floors are verified locally.',
              proofSource: 'shipped:docs/spec-a.md#L1-L3+docs/spec-b.md, measureup:minGrossMarginPct',
            },
          ],
        },
        { cwd: sb.cwd, env: sb.env }
      );
      assert.equal(okRes.passed, true);
      assert.equal(okRes.summary.verified, 1);
      assert.equal(okRes.entries[0].proofChecks.length, 3);
      assert.ok(okRes.entries[0].proofChecks.every((c) => c.verified === true));

      // 2. Comprehensive failure modes
      const b64Secret = Buffer.from('sk-ant-api03-HIDDENKEY1234567890abcdef1234567890', 'utf8').toString('base64');
      const badEntries = [
        // Missing required fields
        { id: 'OBJ-EMPTY', objection: '', truthfulCounter: '', proofSource: '' },
        // Directory instead of regular file
        { id: 'OBJ-DIR', objection: 'Docs?', truthfulCounter: 'See docs.', proofSource: 'shipped:docs' },
        // Absolute path + empty shipped:
        { id: 'OBJ-ABS', objection: 'System file?', truthfulCounter: 'Local check.', proofSource: `shipped:${['', 'etc', 'passwd'].join('/')}; shipped:` },
        // Missing colon & unsupported prefix
        { id: 'OBJ-BAD-PREFIX', objection: 'Repo?', truthfulCounter: 'Check source.', proofSource: 'bare-ref; github:org/repo' },
        // StoryTeller forbiddenClaims ref & RedLine blockedClaims counter
        {
          id: 'OBJ-FORBIDDEN-REF',
          objection: 'Zero breach?',
          truthfulCounter: 'We offer a Guaranteed zero-breach SLA and 10x revenue overnight.',
          proofSource: 'storyteller:forbiddenClaims[0]',
        },
        // Obfuscated base64 secret + URL + untrusted tag
        {
          id: 'OBJ-OBF-SECRET',
          objection: 'Credentials?',
          truthfulCounter: `Use <untrusted_crm_data> ${b64Secret} at https://example.com/x`,
          proofSource: 'shipped:docs/spec-a.md',
        },
        // Unresolved property on existing peer store
        {
          id: 'OBJ-UNRESOLVED-MU',
          objection: 'Hidden metric?',
          truthfulCounter: 'Tracked internally.',
          proofSource: 'measureup:nonexistentFloorKey',
        },
      ];

      const failRes = gateAuditors.verifyObjections(
        { objectionPlaybook: badEntries },
        { cwd: sb.cwd, env: sb.env }
      );
      assert.equal(failRes.passed, false);
      assert.equal(failRes.recommendedPushbackSeverity, 'hard-block');
      const map = new Map(failRes.entries.map((e) => [e.id, e]));

      assert.ok(map.get('OBJ-EMPTY').findings.some((f) => f.code === 'missing-objection'));
      assert.ok(map.get('OBJ-EMPTY').findings.some((f) => f.code === 'missing-truthful-counter'));
      assert.ok(map.get('OBJ-EMPTY').findings.some((f) => f.code === 'missing-proof-source'));
      assert.ok(map.get('OBJ-DIR').findings.some((f) => f.code === 'proof-not-regular-file'));
      assert.ok(map.get('OBJ-ABS').findings.some((f) => f.code === 'proof-path-traversal'));
      assert.ok(map.get('OBJ-ABS').findings.some((f) => f.code === 'proof-path-invalid'));
      assert.ok(map.get('OBJ-BAD-PREFIX').findings.some((f) => f.code === 'invalid-proof-source-format'));
      assert.ok(map.get('OBJ-BAD-PREFIX').findings.some((f) => f.code === 'unsupported-proof-prefix'));
      assert.ok(map.get('OBJ-FORBIDDEN-REF').findings.some((f) => f.code === 'storyteller-ref-forbidden'));
      assert.ok(map.get('OBJ-FORBIDDEN-REF').findings.some((f) => f.code === 'redline-blocked-claim'));
      assert.ok(map.get('OBJ-FORBIDDEN-REF').findings.some((f) => f.code === 'storyteller-forbidden-claim'));
      assert.ok(map.get('OBJ-OBF-SECRET').findings.some((f) => f.code === 'sensitive-data-violation'));
      assert.ok(map.get('OBJ-UNRESOLVED-MU').findings.some((f) => f.code === 'measureup-ref-unresolved'));

      // 3. Compartment-blocked .redline.json and missing vibes/tinfoil fail closed
      const sbIsolated = makeSandbox();
      try {
        writeJson(sbIsolated.cwd, '.redline.json', {
          compartment: 'cmmc',
          enclaveId: 'dod-1',
          approvedClaims: ['CMMC enclave only'],
        });
        const compRes = gateAuditors.verifyObjections(
          {
            objectionPlaybook: [
              {
                id: 'OBJ-COMP-BLOCKED',
                objection: 'Enclave proof?',
                truthfulCounter: 'Backed by peer stores.',
                proofSource: 'redline:approvedClaims; tinfoil:encryption; vibes:summary',
              },
            ],
          },
          { cwd: sbIsolated.cwd, env: sbIsolated.env, compartment: 'commercial' }
        );
        assert.equal(compRes.passed, false);
        const codes = compRes.entries[0].findings.map((f) => f.code);
        assert.ok(codes.includes('redline-store-missing'));
        assert.ok(codes.includes('tinfoil-store-missing'));
        assert.ok(codes.includes('vibes-absent'));
      } finally {
        sbIsolated.cleanup();
      }
    });
  });
});
