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
    persona: 'quinn',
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
});
