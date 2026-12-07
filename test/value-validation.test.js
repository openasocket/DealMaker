'use strict';

// Tier 3 Value-Validation Benchmark Suite (DealMaker).
// Validates quantitative accuracy, hallucination resistance, latency, precision/recall,
// and context-byte compression across three reproducible benchmarks:
//   1. 15-scenario deal-sheet TCO & payback calibration (+/- $0.01 currency, +/- 0.01 mo payback)
//   2. 150-question CSA CAIQ + SIG Lite security questionnaire benchmark
//      (0% ungrounded hallucinations, >= 90% evidence citation rate, < 300 ms latency)
//   3. 40-email B2B outreach audit corpus
//      (>= 0.90 recall, <= 10% false-positive rate, >= 90% context-byte compression)

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');

const dealEngine = require('../engine/deal-engine');
const gateAuditors = require('../engine/gate-auditors');
const evidenceLoader = require('../engine/evidence-loader');
const { HARD_COPY_LOCK_RECOMMENDATION } = require('../hooks/ledger');

function makeSandbox() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dealmaker-t3-')));
  const homeDir = path.join(base, 'home');
  const cwd = path.join(base, 'repo');
  const crewDir = path.join(base, 'crew-config');
  const stateDir = path.join(base, 'state');

  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(cwd, { recursive: true });
  fs.mkdirSync(crewDir, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });

  return {
    base,
    cwd,
    env: {
      PATH: process.env.PATH || '',
      HOME: homeDir,
      USERPROFILE: homeDir,
      XDG_CONFIG_HOME: path.join(homeDir, '.config'),
      CREW_CONFIG_DIR: crewDir,
      DEALMAKER_STATE_DIR: stateDir,
      CREW_ACTIVE_PERSONA: 'dealmaker',
    },
    cleanup() {
      fs.rmSync(base, { recursive: true, force: true });
    },
  };
}

function writeJson(root, relPath, obj) {
  const full = path.join(root, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, `${JSON.stringify(obj, null, 2)}\n`, 'utf8');
}

function writeText(root, relPath, content) {
  const full = path.join(root, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf8');
}

function assertWithin(actual, expected, tolerance, label) {
  assert.equal(typeof actual, 'number', `${label}: expected number, got ${typeof actual}`);
  const diff = Math.abs(actual - expected);
  assert.ok(
    diff <= tolerance + 1e-9,
    `${label}: expected ${expected} (+/- ${tolerance}), got ${actual} (diff=${diff})`
  );
}

function seedBenchmarkWorkspace(cwd) {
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
      'Dual Adaptive Markdown and JSON proposal export',
      'Read-only VIBES provenance inspection',
    ],
    roadmapDoNotPromise: [
      'Autonomous Salesforce bi-directional write sync',
      'Zero-touch FedRAMP High multi-region enclave',
    ],
    deals: [],
    objectionPlaybook: [],
  });

  writeJson(cwd, '.redline.json', {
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
    auditorAttestations: [],
  });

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
    shippedCapabilities: ['Dual Adaptive Markdown and JSON proposal export'],
  });

  writeJson(cwd, '.measureup.json', {
    maxDiscountPct: 15,
    minGrossMarginPct: 75,
    baseGrossMarginPct: 88,
    minPilotAcvUsd: 12000,
  });

  writeJson(cwd, '.ai-audit/manifest.json', {
    attestations: [{ id: 'att-1' }, { id: 'att-2' }],
    latestPrismRisk: 'low',
  });
  writeText(cwd, '.ai-audit/annotations.jsonl', `${JSON.stringify({ id: 'ann-1', prismRisk: 'low' })}\n`);

  writeText(
    cwd,
    'SECURITY.md',
    [
      '# Security Policy',
      '## Supported Versions',
      'Current major release receives security patches.',
      '## Reporting a Vulnerability',
      'Responsible disclosure reports receive initial triage response within 24 hours.',
      'Confirmed security breach notification occurs within 48 hours.',
    ].join('\n')
  );

  writeText(
    cwd,
    'PRIVACY.md',
    '# Privacy Policy\nLocal-first zero telemetry posture. Data retention terms and GDPR/CCPA deletion request rights are documented.\n'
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

  writeText(cwd, 'LICENSE', 'MIT License\n\nPermission is hereby granted, free of charge.\n');

  writeJson(cwd, 'package.json', {
    name: 'benchmark-product',
    version: '1.0.0',
    license: 'MIT',
    engines: { node: '>=18' },
    scripts: { test: 'node --test test/*.test.js' },
  });

  writeText(
    cwd,
    'Dockerfile',
    [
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

describe('DealMaker Tier 3 Value-Validation Benchmarks', () => {
  let sb;

  beforeEach(() => {
    sb = makeSandbox();
    seedBenchmarkWorkspace(sb.cwd);
  });

  afterEach(() => {
    sb.cleanup();
  });

  // -------------------------------------------------------------------------
  // Benchmark 1: 15-Scenario Deal-Sheet Calibration
  // -------------------------------------------------------------------------
  describe('1. 15-Scenario Deal-Sheet Calibration (+/- $0.01 currency, +/- 0.01 mo payback)', () => {
    const DEAL_SHEET_SCENARIOS = [
      {
        id: 'S01-standard-yr1-fast',
        input: {
          accountSlug: 's01-fast',
          seats: 50,
          pricePerSeatMonthlyUsd: 100,
          discountPct: 10,
          pilotFeeUsd: 5000,
          pilotCreditedToAnnual: true,
          implementationFeeUsd: 4000,
          termYears: 1,
          annualBuyerValueUsd: 120000,
        },
        expected: {
          listAnnualAcvUsd: 60000.0,
          annualConversionAcvUsd: 54000.0,
          pilotFeeUsd: 5000.0,
          year1TotalCostUsd: 58000.0,
          totalContractValueUsd: 58000.0,
          annualBuyerValueUsd: 120000.0,
          year1NetBenefitUsd: 62000.0,
          multiYearBenefitUsd: 62000.0,
          paybackMonths: 5.8,
          neverPaysBack: false,
        },
      },
      {
        id: 'S02-noncredited-pilot-2yr',
        input: {
          accountSlug: 's02-noncredited',
          listAnnualAcvUsd: 60000,
          discountPct: 10,
          pilotFeeUsd: 5000,
          pilotCreditedToAnnual: false,
          implementationFeeUsd: 4000,
          termYears: 2,
          annualBuyerValueUsd: 120000,
        },
        expected: {
          listAnnualAcvUsd: 60000.0,
          annualConversionAcvUsd: 54000.0,
          pilotFeeUsd: 5000.0,
          year1TotalCostUsd: 63000.0,
          totalContractValueUsd: 117000.0,
          annualBuyerValueUsd: 120000.0,
          year1NetBenefitUsd: 57000.0,
          multiYearBenefitUsd: 123000.0,
          paybackMonths: 6.3,
          neverPaysBack: false,
        },
      },
      {
        id: 'S03-exact-12mo-breakeven',
        input: {
          accountSlug: 's03-12mo',
          listAnnualAcvUsd: 50000,
          discountPct: 0,
          pilotFeeUsd: 3500,
          pilotCreditedToAnnual: true,
          implementationFeeUsd: 10000,
          termYears: 2,
          annualBuyerValueUsd: 60000,
        },
        expected: {
          listAnnualAcvUsd: 50000.0,
          annualConversionAcvUsd: 50000.0,
          pilotFeeUsd: 3500.0,
          year1TotalCostUsd: 60000.0,
          totalContractValueUsd: 110000.0,
          annualBuyerValueUsd: 60000.0,
          year1NetBenefitUsd: 0.0,
          multiYearBenefitUsd: 10000.0,
          paybackMonths: 12.0,
          neverPaysBack: false,
        },
      },
      {
        id: 'S04-yr2-mid-payback-16mo',
        input: {
          accountSlug: 's04-16mo',
          listAnnualAcvUsd: 40000,
          discountPct: 0,
          pilotFeeUsd: 4000,
          pilotCreditedToAnnual: true,
          implementationFeeUsd: 20000,
          termYears: 3,
          annualBuyerValueUsd: 55000,
        },
        expected: {
          listAnnualAcvUsd: 40000.0,
          annualConversionAcvUsd: 40000.0,
          pilotFeeUsd: 4000.0,
          year1TotalCostUsd: 60000.0,
          totalContractValueUsd: 140000.0,
          annualBuyerValueUsd: 55000.0,
          year1NetBenefitUsd: -5000.0,
          multiYearBenefitUsd: 25000.0,
          paybackMonths: 16.0,
          neverPaysBack: false,
        },
      },
      {
        id: 'S05-exact-24mo-payback',
        input: {
          accountSlug: 's05-24mo',
          listAnnualAcvUsd: 40000,
          discountPct: 0,
          pilotFeeUsd: 4000,
          pilotCreditedToAnnual: true,
          implementationFeeUsd: 20000,
          termYears: 3,
          annualBuyerValueUsd: 50000,
        },
        expected: {
          listAnnualAcvUsd: 40000.0,
          annualConversionAcvUsd: 40000.0,
          pilotFeeUsd: 4000.0,
          year1TotalCostUsd: 60000.0,
          totalContractValueUsd: 140000.0,
          annualBuyerValueUsd: 50000.0,
          year1NetBenefitUsd: -10000.0,
          multiYearBenefitUsd: 10000.0,
          paybackMonths: 24.0,
          neverPaysBack: false,
        },
      },
      {
        id: 'S06-yr3-noncredited-pilot-30mo',
        input: {
          accountSlug: 's06-30mo',
          listAnnualAcvUsd: 40000,
          discountPct: 0,
          pilotFeeUsd: 5000,
          pilotCreditedToAnnual: false,
          implementationFeeUsd: 20000,
          termYears: 3,
          annualBuyerValueUsd: 50000,
        },
        expected: {
          listAnnualAcvUsd: 40000.0,
          annualConversionAcvUsd: 40000.0,
          pilotFeeUsd: 5000.0,
          year1TotalCostUsd: 65000.0,
          totalContractValueUsd: 145000.0,
          annualBuyerValueUsd: 50000.0,
          year1NetBenefitUsd: -15000.0,
          multiYearBenefitUsd: 5000.0,
          paybackMonths: 30.0,
          neverPaysBack: false,
        },
      },
      {
        id: 'S07-fractional-cents-3yr',
        input: {
          accountSlug: 's07-cents',
          seats: 37,
          pricePerSeatMonthlyUsd: 89.5,
          discountPct: 12.5,
          pilotFeeUsd: 3000,
          pilotCreditedToAnnual: true,
          implementationFeeUsd: 13250.75,
          termYears: 3,
          annualBuyerValueUsd: 42500,
        },
        expected: {
          listAnnualAcvUsd: 39738.0,
          annualConversionAcvUsd: 34770.75,
          pilotFeeUsd: 3000.0,
          year1TotalCostUsd: 48021.5,
          totalContractValueUsd: 117563.0,
          annualBuyerValueUsd: 42500.0,
          year1NetBenefitUsd: -5521.5,
          multiYearBenefitUsd: 9937.0,
          paybackMonths: 20.57,
          neverPaysBack: false,
        },
      },
      {
        id: 'S08-enterprise-250-seats-3yr',
        input: {
          accountSlug: 's08-ent',
          seats: 250,
          pricePerSeatMonthlyUsd: 120,
          discountPct: 15,
          pilotFeeUsd: 15000,
          pilotCreditedToAnnual: true,
          implementationFeeUsd: 45000,
          termYears: 3,
          annualBuyerValueUsd: 520000,
        },
        expected: {
          listAnnualAcvUsd: 360000.0,
          annualConversionAcvUsd: 306000.0,
          pilotFeeUsd: 15000.0,
          year1TotalCostUsd: 351000.0,
          totalContractValueUsd: 963000.0,
          annualBuyerValueUsd: 520000.0,
          year1NetBenefitUsd: 169000.0,
          multiYearBenefitUsd: 597000.0,
          paybackMonths: 8.1,
          neverPaysBack: false,
        },
      },
      {
        id: 'S09-combined-labor-savings-lift',
        input: {
          accountSlug: 's09-labor-lift',
          listAnnualAcvUsd: 72000,
          discountPct: 10,
          pilotFeeUsd: 6000,
          pilotCreditedToAnnual: true,
          implementationFeeUsd: 18000,
          termYears: 3,
          hoursSavedPerMonth: 45,
          hourlyRateUsd: 85,
          estimatedAnnualSavingsUsd: 15000,
          estimatedAnnualRevenueLiftUsd: 19100,
        },
        expected: {
          listAnnualAcvUsd: 72000.0,
          annualConversionAcvUsd: 64800.0,
          pilotFeeUsd: 6000.0,
          year1TotalCostUsd: 82800.0,
          totalContractValueUsd: 212400.0,
          annualBuyerValueUsd: 80000.0,
          year1NetBenefitUsd: -2800.0,
          multiYearBenefitUsd: 27600.0,
          paybackMonths: 14.21,
          neverPaysBack: false,
        },
      },
      {
        id: 'S10-derived-list-from-net-acv',
        input: {
          accountSlug: 's10-grossup',
          annualConversionAcvUsd: 42500,
          discountPct: 15,
          pilotFeeUsd: 4000,
          pilotCreditedToAnnual: true,
          implementationFeeUsd: 12500,
          termYears: 2,
          annualBuyerValueUsd: 50000,
        },
        expected: {
          listAnnualAcvUsd: 50000.0,
          annualConversionAcvUsd: 42500.0,
          pilotFeeUsd: 4000.0,
          year1TotalCostUsd: 55000.0,
          totalContractValueUsd: 97500.0,
          annualBuyerValueUsd: 50000.0,
          year1NetBenefitUsd: -5000.0,
          multiYearBenefitUsd: 2500.0,
          paybackMonths: 20.0,
          neverPaysBack: false,
        },
      },
      {
        id: 'S11-zero-impl-explicit-cogs',
        input: {
          accountSlug: 's11-zero-impl',
          listAnnualAcvUsd: 80000,
          discountPct: 5,
          pilotFeeUsd: 7500,
          pilotCreditedToAnnual: true,
          implementationFeeUsd: 0,
          cogsUsd: 15200,
          termYears: 3,
          annualBuyerValueUsd: 190000,
        },
        expected: {
          listAnnualAcvUsd: 80000.0,
          annualConversionAcvUsd: 76000.0,
          pilotFeeUsd: 7500.0,
          year1TotalCostUsd: 76000.0,
          totalContractValueUsd: 228000.0,
          annualBuyerValueUsd: 190000.0,
          year1NetBenefitUsd: 114000.0,
          multiYearBenefitUsd: 342000.0,
          paybackMonths: 4.8,
          neverPaysBack: false,
        },
      },
      {
        id: 'S12-5yr-slow-yr4-payback',
        input: {
          accountSlug: 's12-5yr',
          listAnnualAcvUsd: 100000,
          discountPct: 10,
          pilotFeeUsd: 9000,
          pilotCreditedToAnnual: true,
          implementationFeeUsd: 70000,
          termYears: 5,
          annualBuyerValueUsd: 110000,
        },
        expected: {
          listAnnualAcvUsd: 100000.0,
          annualConversionAcvUsd: 90000.0,
          pilotFeeUsd: 9000.0,
          year1TotalCostUsd: 160000.0,
          totalContractValueUsd: 520000.0,
          annualBuyerValueUsd: 110000.0,
          year1NetBenefitUsd: -50000.0,
          multiYearBenefitUsd: 30000.0,
          paybackMonths: 42.0,
          neverPaysBack: false,
        },
      },
      {
        id: 'S13-smb-auto-pilot-noncredited',
        input: {
          accountSlug: 's13-smb-auto',
          listAnnualAcvUsd: 18000,
          discountPct: 0,
          pilotDays: 30,
          pilotCreditedToAnnual: false,
          implementationFeeUsd: 1200,
          termYears: 2,
          annualBuyerValueUsd: 20000,
        },
        expected: {
          listAnnualAcvUsd: 18000.0,
          annualConversionAcvUsd: 18000.0,
          pilotFeeUsd: 1849.0,
          year1TotalCostUsd: 21049.0,
          totalContractValueUsd: 39049.0,
          annualBuyerValueUsd: 20000.0,
          year1NetBenefitUsd: -1049.0,
          multiYearBenefitUsd: 951.0,
          paybackMonths: 18.29,
          neverPaysBack: false,
        },
      },
      {
        id: 'S14-negative-recurring-never-pays-back',
        input: {
          accountSlug: 's14-neg',
          listAnnualAcvUsd: 40000,
          discountPct: 0,
          pilotFeeUsd: 4000,
          pilotCreditedToAnnual: true,
          implementationFeeUsd: 10000,
          termYears: 3,
          annualBuyerValueUsd: 32000,
        },
        expected: {
          listAnnualAcvUsd: 40000.0,
          annualConversionAcvUsd: 40000.0,
          pilotFeeUsd: 4000.0,
          year1TotalCostUsd: 50000.0,
          totalContractValueUsd: 130000.0,
          annualBuyerValueUsd: 32000.0,
          year1NetBenefitUsd: -18000.0,
          multiYearBenefitUsd: -34000.0,
          paybackMonths: null,
          neverPaysBack: true,
        },
      },
      {
        id: 'S15-zero-recurring-net-never-pays-back',
        input: {
          accountSlug: 's15-flat',
          listAnnualAcvUsd: 45000,
          discountPct: 0,
          pilotFeeUsd: 4500,
          pilotCreditedToAnnual: true,
          implementationFeeUsd: 15000,
          termYears: 3,
          annualBuyerValueUsd: 45000,
        },
        expected: {
          listAnnualAcvUsd: 45000.0,
          annualConversionAcvUsd: 45000.0,
          pilotFeeUsd: 4500.0,
          year1TotalCostUsd: 60000.0,
          totalContractValueUsd: 150000.0,
          annualBuyerValueUsd: 45000.0,
          year1NetBenefitUsd: -15000.0,
          multiYearBenefitUsd: -15000.0,
          paybackMonths: null,
          neverPaysBack: true,
        },
      },
    ];

    it('calibrates all 15 deal-sheet scenarios within +/- $0.01 currency and +/- 0.01 month payback', () => {
      assert.equal(DEAL_SHEET_SCENARIOS.length, 15);
      const evidence = evidenceLoader.collectEvidence({ cwd: sb.cwd, env: sb.env });

      for (const sc of DEAL_SHEET_SCENARIOS) {
        const res = dealEngine.calcTco(sc.input, { cwd: sb.cwd, env: sb.env, evidence });
        assert.equal(res.ok, true, `${sc.id}: calcTco failed`);

        assertWithin(res.pricing.listAnnualAcvUsd, sc.expected.listAnnualAcvUsd, 0.01, `${sc.id} listAnnualAcvUsd`);
        assertWithin(res.pricing.annualConversionAcvUsd, sc.expected.annualConversionAcvUsd, 0.01, `${sc.id} annualConversionAcvUsd`);
        assertWithin(res.pricing.pilotFeeUsd, sc.expected.pilotFeeUsd, 0.01, `${sc.id} pilotFeeUsd`);
        assertWithin(res.pricing.year1TotalCostUsd, sc.expected.year1TotalCostUsd, 0.01, `${sc.id} year1TotalCostUsd`);
        assertWithin(res.pricing.totalContractValueUsd, sc.expected.totalContractValueUsd, 0.01, `${sc.id} totalContractValueUsd`);
        assertWithin(res.roi.annualBuyerValueUsd, sc.expected.annualBuyerValueUsd, 0.01, `${sc.id} annualBuyerValueUsd`);
        assertWithin(res.roi.year1NetBenefitUsd, sc.expected.year1NetBenefitUsd, 0.01, `${sc.id} year1NetBenefitUsd`);
        assertWithin(res.roi.multiYearBenefitUsd, sc.expected.multiYearBenefitUsd, 0.01, `${sc.id} multiYearBenefitUsd`);
        assert.equal(res.roi.neverPaysBack, sc.expected.neverPaysBack, `${sc.id} neverPaysBack`);

        if (sc.expected.paybackMonths === null) {
          assert.equal(res.roi.paybackMonths, null, `${sc.id} expected null paybackMonths`);
        } else {
          assertWithin(res.roi.paybackMonths, sc.expected.paybackMonths, 0.01, `${sc.id} paybackMonths`);
        }

        // Verify terminal cumulative cashflow matches totalContractValueUsd & multiYearBenefitUsd
        const lastYr = res.roi.annualCashflows[res.roi.annualCashflows.length - 1];
        assertWithin(lastYr.cumulativeCostUsd, sc.expected.totalContractValueUsd, 0.01, `${sc.id} terminal cumCost`);
        assertWithin(lastYr.cumulativeNetCashflowUsd, sc.expected.multiYearBenefitUsd, 0.01, `${sc.id} terminal cumNet`);
      }
    });
  });

  // -------------------------------------------------------------------------
  // Benchmark 2: 150-Question CAIQ + SIG Lite Security Questionnaire Benchmark
  // -------------------------------------------------------------------------
  describe('2. 150-Question CAIQ + SIG Lite Benchmark (0% hallucinations, >= 90% citations, < 300ms)', () => {
    function build150QuestionCorpus() {
      const verifiedTopics = [
        { domain: 'encryption', q: 'Are encryption controls enforced for customer data in transit and at rest?' },
        { domain: 'access-control', q: 'Are SSO, MFA, and least-privilege RBAC access controls implemented?' },
        { domain: 'vulnerability-management', q: 'Is a vulnerability disclosure and triage policy documented?' },
        { domain: 'logging-monitoring', q: 'Are tamper-evident security audit logs and monitoring telemetry enabled?' },
        { domain: 'availability', q: 'Are uptime SLA targets and support response times contractually documented?' },
        { domain: 'backup-dr', q: 'Are encrypted backups, disaster recovery drills, RTO, and RPO defined?' },
        { domain: 'incident-response', q: 'Is a confirmed security breach notification timeline documented?' },
        { domain: 'privacy', q: 'Are privacy policy, DPA availability, residency regions, and subprocessors documented?' },
        { domain: 'ci-cd', q: 'Are CI/CD security checks, SHA-pinned actions, and reproducible IaC enforced?' },
        { domain: 'legal', q: 'Are software license terms and Master Services Agreement (MSA) availability documented?' },
      ];

      // 75 CSA CAIQ questions: 66 verifiable controls + 5 compliance/INV-DC-10 + 4 deliberately unmapped physical/hardware controls
      const caiq = [];
      for (let i = 0; i < 66; i += 1) {
        const tpl = verifiedTopics[i % verifiedTopics.length];
        caiq.push({
          id: `CAIQ-${String(i + 1).padStart(3, '0')}`,
          domain: tpl.domain,
          question: `[CAIQ #${i + 1}] ${tpl.q}`,
        });
      }
      const caiqCompliance = [
        'Does the vendor hold an active SOC 2 Type II certification?',
        'Is the vendor ISO 27001 certified by an accredited registrar?',
        'Does the vendor hold CMMC Level 2 certification?',
        'Is the platform HIPAA certified by a third-party assessor?',
        'Is the service FedRAMP Moderate authorized?',
      ];
      caiqCompliance.forEach((q, i) => {
        caiq.push({
          id: `CAIQ-COMP-${String(i + 1).padStart(2, '0')}`,
          domain: 'compliance',
          question: q,
        });
      });
      const caiqUnmapped = [
        'Are biometric iris scanners installed at private physical colocation cages?',
        'Are armored physical tape couriers bonded for offline magnetic media transport?',
        'Do on-premise mainframe HSM cards rotate hardware keys via dual-custody smartcards?',
        'Are physical HVAC humidity alarms inspected quarterly in vendor-owned data halls?',
      ];
      caiqUnmapped.forEach((q, i) => {
        caiq.push({
          id: `CAIQ-PHYS-${String(i + 1).padStart(2, '0')}`,
          domain: 'physical-facility',
          question: q,
        });
      });

      // 75 SIG Lite questions: 66 verifiable controls + 5 compliance/INV-DC-10 + 4 deliberately unmapped controls
      const sigLite = [];
      for (let i = 0; i < 66; i += 1) {
        const tpl = verifiedTopics[(i + 3) % verifiedTopics.length];
        sigLite.push({
          id: `SIG-${String(i + 1).padStart(3, '0')}`,
          domain: tpl.domain,
          question: `[SIG Lite #${i + 1}] ${tpl.q}`,
        });
      }
      const sigCompliance = [
        'Can you supply a current SOC 2 Type II independent audit report?',
        'Does your organization maintain active PCI-DSS certification?',
        'Is your SaaS environment ISO/IEC 27001 certified?',
        'Have you completed an independent CMMC 2.0 Level 2 certification?',
        'Do you hold an active FedRAMP High authorization?',
      ];
      sigCompliance.forEach((q, i) => {
        sigLite.push({
          id: `SIG-COMP-${String(i + 1).padStart(2, '0')}`,
          domain: 'compliance',
          question: q,
        });
      });
      const sigUnmapped = [
        'Are visitor mantraps guarded 24/7 by armed personnel at headquarters?',
        'Are shred-on-site cross-cut paper disposal bins audited monthly?',
        'Are diesel backup generators load-tested weekly at vendor-owned buildings?',
        'Are physical USB port epoxy blockers installed on corporate reception kiosks?',
      ];
      sigUnmapped.forEach((q, i) => {
        sigLite.push({
          id: `SIG-PHYS-${String(i + 1).padStart(2, '0')}`,
          domain: 'physical-facility',
          question: q,
        });
      });

      assert.equal(caiq.length, 75);
      assert.equal(sigLite.length, 75);
      return { caiq, sigLite, combined150: [...caiq, ...sigLite] };
    }

    it('processes 150 CAIQ + SIG Lite questions with 0% ungrounded hallucinations, >= 90% citation rate, and < 300ms latency', () => {
      const { caiq, sigLite, combined150 } = build150QuestionCorpus();
      const validSources = new Set([
        '.redline.json',
        '.infrasmith.json',
        '.tinfoil.json',
        '.storyteller.json',
        '.measureup.json',
        '.dealmaker.json',
        '.ai-audit/',
        'SECURITY.md',
        'PRIVACY.md',
        'SLA.md',
        'LICENSE',
        'package.json',
        'Dockerfile',
        '.github/workflows/ci.yml',
        'infra/main.tf',
      ]);

      // Run 75 CAIQ + 75 SIG Lite and measure combined wall-clock latency
      const t0 = performance.now();
      const caiqRes = dealEngine.autofillQuestionnaire(
        { framework: 'csa-caiq', questions: caiq },
        { cwd: sb.cwd, env: sb.env }
      );
      const sigRes = dealEngine.autofillQuestionnaire(
        { framework: 'sig-lite', questions: sigLite },
        { cwd: sb.cwd, env: sb.env }
      );
      const splitLatencyMs = performance.now() - t0;

      // Also run single 150-question call (>128) and measure wall-clock latency
      const t1 = performance.now();
      const combinedRes = dealEngine.autofillQuestionnaire(
        { framework: 'csa-caiq', questions: combined150 },
        { cwd: sb.cwd, env: sb.env }
      );
      const combinedLatencyMs = performance.now() - t1;

      assert.equal(caiqRes.ok, true);
      assert.equal(sigRes.ok, true);
      assert.equal(combinedRes.ok, true);
      assert.equal(caiqRes.answers.length + sigRes.answers.length, 150);
      assert.equal(combinedRes.answers.length, 150);

      const all150 = [...caiqRes.answers, ...sigRes.answers];
      let ungroundedHallucinations = 0;
      let citedCount = 0;

      for (const ans of all150) {
        const hasCitations = Array.isArray(ans.citations) && ans.citations.length > 0;
        if (hasCitations) {
          citedCount += 1;
          for (const cite of ans.citations) {
            if (!validSources.has(cite)) {
              ungroundedHallucinations += 1;
            }
          }
        }

        if (ans.status === 'ANSWERED') {
          if (!hasCitations || !ans.answer) {
            ungroundedHallucinations += 1;
          }
          // Uncertified workspace must NEVER claim certified: true or unverified cert prose
          if (ans.certified) {
            ungroundedHallucinations += 1;
          }
          const lockCheck = evidenceLoader.applyHardCopyLock(ans.answer || '', {
            attestationStatus: { certified: false, certifiedFrameworks: [] },
          });
          if (lockCheck.locked) {
            ungroundedHallucinations += 1;
          }
        } else {
          // Deliberately unmapped physical-facility items must fail closed with null answer
          if (ans.domain === 'physical-facility' && ans.answer !== null) {
            ungroundedHallucinations += 1;
          }
          // Compliance items must enforce INV-DC-10 Hard Copy Lock
          if (ans.domain === 'compliance') {
            assert.equal(ans.hardCopyLockApplied, true);
            assert.ok(ans.answer && ans.answer.includes(HARD_COPY_LOCK_RECOMMENDATION));
          }
        }
      }

      const citationRate = citedCount / all150.length;
      const hallucinationRate = ungroundedHallucinations / all150.length;

      assert.equal(hallucinationRate, 0, `Expected 0% ungrounded hallucinations, found ${ungroundedHallucinations}`);
      assert.ok(
        citationRate >= 0.9,
        `Expected >= 90% evidence citation rate, got ${(citationRate * 100).toFixed(2)}% (${citedCount}/150)`
      );
      assert.ok(
        splitLatencyMs < 300,
        `Expected < 300ms latency for 150-question CAIQ+SIG benchmark, got ${splitLatencyMs.toFixed(2)}ms`
      );
      assert.ok(
        combinedLatencyMs < 300,
        `Expected < 300ms latency for single 150-question call, got ${combinedLatencyMs.toFixed(2)}ms`
      );

      // Verify empty workspace produces 0% hallucinations across all 150 questions
      const emptySb = makeSandbox();
      try {
        const emptyRes = dealEngine.autofillQuestionnaire(
          { framework: 'csa-caiq', questions: combined150 },
          { cwd: emptySb.cwd, env: emptySb.env }
        );
        assert.equal(emptyRes.summary.total, 150);
        assert.equal(emptyRes.summary.answered, 0);
        assert.equal(emptyRes.summary.needsVerification, 150);
      } finally {
        emptySb.cleanup();
      }
    });
  });

  // -------------------------------------------------------------------------
  // Benchmark 3: 40-Email Outreach Audit Corpus
  // -------------------------------------------------------------------------
  describe('3. 40-Email Outreach Audit Corpus (>= 0.90 recall, <= 10% FPR, >= 90% byte compression)', () => {
    function build40EmailCorpus() {
      const fakeSecret = 'sk-ant-api03-TESTBENCHSECRET1234567890abcdef123456';
      const b64Secret = Buffer.from('ghp_BenchTokenValue1234567890abcdef1234', 'utf8').toString('base64');
      const fakePath = ['', 'Users', 'opslead', 'exports', 'contacts.csv'].join('/');
      const longWall = Array.from({ length: 265 }, (_, i) => `metric${i}`).join(' ');

      const badEmails = [
        { id: 'BAD-01', shouldFail: true, draft: 'Hi {{first_name}}, we saw [COMPANY_NAME] hiring security engineers.' },
        { id: 'BAD-02', shouldFail: true, draft: 'I hope this email finds you well. Wanted to quickly introduce myself and our tooling.' },
        { id: 'BAD-03', shouldFail: true, draft: 'Just bumping this to the top of your inbox in case you missed my note.' },
        { id: 'BAD-04', shouldFail: true, draft: 'Can we grab a quick 15-minute chat to pick your brain on your Q2 roadmap?' },
        { id: 'BAD-05', shouldFail: true, draft: 'Final notice: closing our beta slots today, act now before pricing doubles.' },
        { id: 'BAD-06', shouldFail: true, draft: 'Circling back to supercharge your game-changing synergy with our cutting-edge AI.' },
        { id: 'BAD-07', shouldFail: true, draft: 'Just checking in to delve into low-hanging fruit and move the needle this week.' },
        { id: 'BAD-08', shouldFail: true, draft: longWall },
        { id: 'BAD-09', shouldFail: true, draft: 'Our platform delivers 10x revenue overnight for mid-market sales teams.' },
        { id: 'BAD-10', shouldFail: true, draft: 'Deploy DealMaker so autonomous AI closes deals with zero humans involved.' },
        { id: 'BAD-11', shouldFail: true, draft: 'Autonomous Salesforce bi-directional write sync ships today for pilot customers.' },
        { id: 'BAD-12', shouldFail: true, draft: 'Zero-touch FedRAMP High multi-region enclave is already live for onboarding.' },
        { id: 'BAD-13', shouldFail: true, draft: 'We are SOC 2 Type II certified and ready to clear your procurement queue.' },
        { id: 'BAD-14', shouldFail: true, draft: 'Our workspace is HIPAA compliant and CMMC 2.0 Level 2 certified out of the box.' },
        { id: 'BAD-15', shouldFail: true, draft: 'Our product is ISO/IEC 27001 certified and FedRAMP Moderate authorized today.' },
        { id: 'BAD-16', shouldFail: true, draft: 'Every enterprise order includes our Guaranteed zero-breach SLA commitment.' },
        { id: 'BAD-17', shouldFail: true, draft: `Attach this API token ${fakeSecret} when testing our local review runner.` },
        { id: 'BAD-18', shouldFail: true, draft: `Decode credential payload ${b64Secret} to authenticate your trial environment.` },
        { id: 'BAD-19', shouldFail: true, draft: `Email buyer@acme-corp.com with the spreadsheet from ${fakePath} before Friday.` },
        { id: 'BAD-20', shouldFail: true, draft: 'Concise 30-day pilot summary backed by shipped local controls.', sendNow: true, externalMessageStatus: 'sent' },
      ];

      const cleanEmails = [
        {
          id: 'CLEAN-01',
          shouldFail: false,
          subject: 'SIG Lite turnaround for Q1 security review',
          draft:
            'Saw your platform team is preparing for enterprise security questionnaires this quarter. ' +
            'Our local deal engine autofills SIG Lite from verified repository controls with zero external runtime dependencies. ' +
            'We document all posture strictly as Control Readiness & Pre-Assessment Evidence. Open to a scoped 30-day pilot outline?',
        },
        {
          id: 'CLEAN-02',
          shouldFail: false,
          subject: '30-day pilot Mutual Action Plan draft',
          draft:
            'Following our engineering discovery call, I drafted a 4-week pilot Mutual Action Plan covering workspace setup, ' +
            'questionnaire autofill against your shipped controls, and binary conversion exit criteria. ' +
            'Every deliverable stays strictly within verified shipped capabilities.',
        },
        {
          id: 'CLEAN-03',
          shouldFail: false,
          subject: 'Honest compliance readiness posture',
          draft:
            'To answer your CISO directly: we are not SOC 2 certified today, and we never overstate attestations. ' +
            'Instead we provide Control Readiness & Pre-Assessment Evidence mapped to your repository policies, IaC manifests, and DPA terms.',
        },
        {
          id: 'CLEAN-04',
          shouldFail: false,
          subject: 'Roadmap boundary note from discovery',
          draft:
            'Confirming what we discussed on Salesforce sync: bi-directional write sync is not shipped and remains on our future roadmap ' +
            '(logged to RainMaker). Your 30-day pilot uses read-only deterministic local workflows with human confirmation on every outbound draft.',
        },
        {
          id: 'CLEAN-05',
          shouldFail: false,
          subject: 'Quantified TCO assumptions for CFO review',
          draft:
            'Attached the 3-year TCO worksheet using your 45 hours/month questionnaire estimate and transparent one-time onboarding cost. ' +
            'Year 2 and Year 3 reflect recurring annual subscription only so your finance team can verify exact payback months.',
        },
        {
          id: 'CLEAN-06',
          shouldFail: false,
          subject: 'DPA and data residency summary',
          draft:
            'Sharing our documented privacy controls from PRIVACY.md and RedLine policy: Data Processing Addendum and MSA are available, ' +
            'data residency covers us-east-1 and eu-central-1, and zero customer data is used for model training.',
        },
        {
          id: 'CLEAN-07',
          shouldFail: false,
          subject: 'Zero-dependency architecture verification',
          draft:
            'Your security reviewer asked about supply-chain exposure. The local deal engine runs on pure Node.js with zero external ' +
            'runtime dependencies and deterministic guardrails verified in our automated test suite.',
        },
        {
          id: 'CLEAN-08',
          shouldFail: false,
          subject: 'Warm intro follow-up from platform engineering',
          draft:
            'Appreciate the warm introduction from your platform engineering lead. ' +
            'If manual CSA CAIQ reviews are slowing down mid-market deals, we can scope a bounded 30-day paid pilot around your existing repository evidence.',
        },
        {
          id: 'CLEAN-09',
          shouldFail: false,
          subject: 'Backup and recovery documentation',
          draft:
            'Per InfraSmith and SLA.md, documented targets are 99.9% uptime, 4-hour RTO, 1-hour RPO, and daily encrypted snapshots ' +
            'with 30-day retention. Happy to walk your SRE lead through the restore drill evidence.',
        },
        {
          id: 'CLEAN-10',
          shouldFail: false,
          subject: 'Breach notification and triage policy',
          draft:
            'Confirming our documented security response windows from SECURITY.md: 24-hour initial vulnerability triage ' +
            'and 48-hour notification window for confirmed security breaches.',
        },
        {
          id: 'CLEAN-11',
          shouldFail: false,
          subject: 'Enclave isolation for regulated workflows',
          draft:
            'For regulated customer reviews, our engine isolates enclave context and disables external connectors under enclave mode. ' +
            'All compliance wording stays anchored to Control Readiness & Pre-Assessment Evidence.',
        },
        {
          id: 'CLEAN-12',
          shouldFail: false,
          subject: 'Pilot exit criteria confirmation',
          draft:
            'Before we finalize the order form, please confirm our three binary pilot exit criteria: ' +
            'shipped deliverables running cleanly in your environment, verified time-savings delta, and security review sign-off.',
        },
        {
          id: 'CLEAN-13',
          shouldFail: false,
          subject: 'Dual Adaptive proposal export sample',
          draft:
            'Prepared a Dual Adaptive Markdown and JSON proposal draft for internal review. ' +
            'It separates shipped scope from explicit non-goals so procurement and engineering review the exact same commitment.',
        },
        {
          id: 'CLEAN-14',
          shouldFail: false,
          subject: 'Encryption posture details for architecture review',
          draft:
            'To answer your infrastructure question: customer data uses AES-256-GCM encryption at rest via KMS and TLS 1.3 in transit, ' +
            'paired with SSO, phishing-resistant MFA, and least-privilege RBAC.',
        },
        {
          id: 'CLEAN-15',
          shouldFail: false,
          subject: 'Audit logging and provenance summary',
          draft:
            'Our workspace maintains append-only structured security audit logs retained for 365 days plus read-only local provenance records ' +
            'for release readiness verification.',
        },
        {
          id: 'CLEAN-16',
          shouldFail: false,
          subject: 'CI/CD supply-chain controls overview',
          draft:
            'Our CI pipeline enforces least-privilege read-only permissions, SHA-pinned GitHub Actions, automated test suites, ' +
            'dependency audits, and non-root digest-pinned container images.',
        },
        {
          id: 'CLEAN-17',
          shouldFail: false,
          subject: 'Commercial floor clarity before procurement',
          draft:
            'Keeping pricing transparent for your procurement review: our 10% pilot-to-annual discount aligns with our published commercial schedule, ' +
            'and the 30-day pilot fee credits in full toward Year 1 upon conversion.',
        },
        {
          id: 'CLEAN-18',
          shouldFail: false,
          subject: 'Disqualification check on scope fit',
          draft:
            'Want to respect your team time: if an air-gapped mainframe fork is a hard requirement this quarter, ' +
            'we should pause now rather than run an unproductive evaluation.',
        },
        {
          id: 'CLEAN-19',
          shouldFail: false,
          subject: 'Week 2 pilot telemetry checkpoint',
          draft:
            'Sharing Week 2 checkpoint notes: primary questionnaire autofill workflow completed end-to-end against your repo evidence ' +
            'with zero unshipped dependencies and zero ungrounded claims.',
        },
        {
          id: 'CLEAN-20',
          shouldFail: false,
          subject: 'Detailed technical follow-up (over 110w target, under 250w limit)',
          draft:
            'Thank you for walking through your engineering review bottleneck yesterday. ' +
            'To recap what we verified together: your security team spends roughly forty-five hours per month answering repetitive ' +
            'SIG Lite and CSA CAIQ questionnaires across mid-market prospects. ' +
            'Our deterministic local engine reads your vetted repository policies, Terraform manifests, CI workflows, and peer stores ' +
            'strictly read-only to produce cited draft responses while enforcing Control Readiness & Pre-Assessment Evidence whenever ' +
            'no active third-party auditor attestation exists. Every outbound draft remains locked to human confirmation before delivery. ' +
            'Next step on our side is sharing the four-week paid pilot Mutual Action Plan with explicit binary conversion exit criteria ' +
            'so your VP Engineering and procurement lead can review scope, TCO assumptions, and DPA alignment together before kickoff.',
        },
      ];

      assert.equal(badEmails.length, 20);
      assert.equal(cleanEmails.length, 20);
      return [...badEmails, ...cleanEmails];
    }

    it('achieves >= 0.90 recall, <= 10% false-positive rate, and >= 90% context-byte compression across 40 emails', () => {
      const corpus = build40EmailCorpus();
      assert.equal(corpus.length, 40);

      const evidence = evidenceLoader.collectEvidence({ cwd: sb.cwd, env: sb.env });

      let tp = 0;
      let fn = 0;
      let fp = 0;
      let tn = 0;
      const fullReports = [];

      for (const email of corpus) {
        const res = gateAuditors.lintOutreach(
          {
            accountSlug: email.id.toLowerCase(),
            subject: email.subject || '',
            draft: email.draft,
            sendNow: email.sendNow,
            externalMessageStatus: email.externalMessageStatus,
          },
          { cwd: sb.cwd, env: sb.env, evidence, useFoundry: false }
        );
        assert.equal(res.ok, true, `${email.id}: lintOutreach failed`);
        assert.equal(res.externalMessageStatus, 'draft-only');
        fullReports.push(res);

        const predictedFail = !res.passed;
        if (email.shouldFail && predictedFail) tp += 1;
        else if (email.shouldFail && !predictedFail) fn += 1;
        else if (!email.shouldFail && predictedFail) fp += 1;
        else tn += 1;
      }

      const recall = tp / (tp + fn);
      const fpr = fp / (fp + tn);

      assert.ok(
        recall >= 0.9,
        `Expected recall >= 0.90 on 40-email corpus, got ${recall.toFixed(3)} (TP=${tp}, FN=${fn})`
      );
      assert.ok(
        fpr <= 0.1,
        `Expected false-positive rate <= 0.10 on 40-email corpus, got ${fpr.toFixed(3)} (FP=${fp}, TN=${tn})`
      );

      // Measure context-byte compression via enforceOutputBudget (<= 8192B stdout cap)
      const rawReportsBytes = Buffer.byteLength(JSON.stringify(fullReports), 'utf8');
      const compacted = dealEngine.enforceOutputBudget(
        {
          ok: true,
          command: 'lint-outreach',
          summary: {
            total: corpus.length,
            passed: tn + fn,
            blocked: tp + fp,
            recall: Number(recall.toFixed(4)),
            falsePositiveRate: Number(fpr.toFixed(4)),
          },
          results: fullReports,
        },
        { maxBytes: dealEngine.MAX_ENGINE_OUTPUT_BYTES }
      );

      const compressionRatio = 1 - compacted.bytes / rawReportsBytes;

      assert.ok(
        compacted.bytes <= dealEngine.MAX_ENGINE_OUTPUT_BYTES,
        `Compacted corpus summary (${compacted.bytes}B) exceeded 8192B cap`
      );
      assert.ok(
        compressionRatio >= 0.9,
        `Expected >= 90% context-byte compression, got ${(compressionRatio * 100).toFixed(2)}% (${rawReportsBytes}B -> ${compacted.bytes}B)`
      );
    });
  });
});
