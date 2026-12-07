'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const datasets = require('../engine/datasets');
const dealEngine = require('../engine/deal-engine');
const { HARD_COPY_LOCK_RECOMMENDATION } = require('../hooks/ledger');

const ENGINE_CLI_PATH = path.resolve(__dirname, '../engine/deal-engine.js');
const MAX_OUTPUT_BYTES = 8192;

function sha256Buf(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function sha256File(filePath) {
  return sha256Buf(fs.readFileSync(filePath));
}

function makeSandbox(t = null) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dealmaker-datasets-')));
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
    datasetsRoot: path.join(crewDir, 'datasets'),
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

function writeText(root, relPath, content) {
  const full = path.join(root, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf8');
  return full;
}

function writeJson(root, relPath, obj) {
  return writeText(root, relPath, `${JSON.stringify(obj, null, 2)}\n`);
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

/**
 * Seeds a valid SHA-256-verified offline dataset bundle at:
 *   <datasetsRoot>/<datasetId>/current.json
 *   <datasetsRoot>/<datasetId>/<version>/manifest.json (optional, pinned via manifestSha256)
 *   <datasetsRoot>/<datasetId>/<version>/<dataFile>
 */
function seedDatasetBundle(datasetsRoot, datasetId, {
  version = '2026.12.01',
  dataFile = 'data.jsonl',
  format = null,
  records = [],
  useManifest = true,
  pinManifestSha256 = true,
  extraCurrent = {},
  extraManifest = {},
  jsonWrapperKey = null,
} = {}) {
  const datasetDir = path.join(datasetsRoot, datasetId);
  const versionDir = path.join(datasetDir, version);
  fs.mkdirSync(versionDir, { recursive: true });

  const resolvedFormat =
    format ||
    (dataFile.endsWith('.json') ? 'json' : dataFile.endsWith('.parquet') ? 'parquet' : 'jsonl');

  let content;
  if (resolvedFormat === 'jsonl') {
    content = records.map((r) => JSON.stringify(r)).join('\n') + (records.length ? '\n' : '');
  } else if (resolvedFormat === 'json') {
    const payload = jsonWrapperKey ? { [jsonWrapperKey]: records } : records;
    content = `${JSON.stringify(payload, null, 2)}\n`;
  } else {
    content = String(records);
  }

  const dataAbsPath = path.join(versionDir, dataFile);
  fs.mkdirSync(path.dirname(dataAbsPath), { recursive: true });
  fs.writeFileSync(dataAbsPath, content, 'utf8');
  const dataSha256 = sha256File(dataAbsPath);

  let manifestAbsPath = null;
  let manifestSha256 = null;
  const currentObj = Object.assign({ datasetId, version }, extraCurrent);

  if (useManifest) {
    const manifestObj = Object.assign(
      {
        datasetId,
        version,
        files: [
          {
            path: dataFile,
            format: resolvedFormat,
            sha256: dataSha256,
          },
        ],
      },
      extraManifest
    );
    manifestAbsPath = writeJson(versionDir, 'manifest.json', manifestObj);
    manifestSha256 = sha256File(manifestAbsPath);
    currentObj.manifest = 'manifest.json';
    if (pinManifestSha256) {
      currentObj.manifestSha256 = manifestSha256;
    }
  } else {
    currentObj.file = dataFile;
    currentObj.format = resolvedFormat;
    currentObj.sha256 = dataSha256;
  }

  const currentAbsPath = writeJson(datasetDir, 'current.json', currentObj);
  return {
    datasetDir,
    versionDir,
    currentAbsPath,
    manifestAbsPath,
    dataAbsPath,
    dataSha256,
    manifestSha256,
    version,
  };
}

function seedAllThreeMirrors(datasetsRoot) {
  const rubrics = seedDatasetBundle(datasetsRoot, 'compliance-rubrics', {
    version: '2026.12.r1',
    dataFile: 'rubrics.jsonl',
    records: [
      {
        controlId: 'SOC2-CC6.1',
        framework: 'soc2',
        domain: 'access-control',
        title: 'Logical Access Controls & Least Privilege',
        readinessCriteria: 'RBAC, SSO/SAML, and MFA controls verified in peer stores or SECURITY.md',
        peerSources: ['redline', 'infrasmith', 'tinfoil'],
        repoEvidence: ['SECURITY.md'],
        enclaveCompartment: null,
        posture: 'readiness-only',
      },
      {
        controlId: 'SOC2-CC6.7',
        framework: 'soc2',
        domain: 'encryption',
        title: 'Data Encryption In Transit & At Rest',
        readinessCriteria: 'TLS 1.3 transport encryption and AES-256 KMS at-rest controls verified',
        peerSources: ['infrasmith', 'tinfoil', 'redline'],
        repoEvidence: ['SECURITY.md'],
        enclaveCompartment: null,
        posture: 'readiness-only',
      },
      {
        controlId: 'CMMC-AC.L2-3.1.1',
        framework: 'cmmc',
        domain: 'access-control',
        title: 'CUI Authorized System Access',
        readinessCriteria: 'CMMC enclave isolation and CUI logical access readiness verified',
        peerSources: ['redline', 'infrasmith'],
        repoEvidence: ['SECURITY.md'],
        enclaveCompartment: 'cmmc',
        posture: 'readiness-only',
      },
      {
        controlId: 'HIPAA-164.312(e)',
        framework: 'hipaa',
        domain: 'encryption',
        title: 'ePHI Transmission Security',
        readinessCriteria: 'HIPAA compartment boundary and ePHI transport encryption readiness verified',
        peerSources: ['redline', 'infrasmith'],
        repoEvidence: ['PRIVACY.md'],
        enclaveCompartment: 'hipaa',
        posture: 'readiness-only',
      },
      {
        controlId: 'ISO27001-A.8.8',
        framework: 'iso-27001',
        domain: 'vulnerability-management',
        title: 'Technical Vulnerability Management',
        readinessCriteria: 'Disclosure workflow, patching SLA, and automated scanning verified',
        peerSources: ['tinfoil', 'redline'],
        repoEvidence: ['SECURITY.md'],
        enclaveCompartment: null,
        posture: 'readiness-only',
      },
    ],
  });

  const bank = seedDatasetBundle(datasetsRoot, 'csa-caiq-sig-lite', {
    version: '2026.12.q1',
    dataFile: 'questions.json',
    jsonWrapperKey: 'questions',
    records: [
      {
        id: 'CAIQ-CEK-03',
        framework: 'csa-caiq',
        domain: 'encryption',
        topic: 'encryption',
        targetFramework: null,
        question: 'Are encryption controls enforced in transit and at rest for customer data?',
        rubricControlIds: ['SOC2-CC6.7'],
      },
      {
        id: 'CAIQ-IAM-02',
        framework: 'csa-caiq',
        domain: 'access-control',
        topic: 'access-control',
        targetFramework: null,
        question: 'Are RBAC and MFA least-privilege access controls enforced?',
        rubricControlIds: ['SOC2-CC6.1'],
      },
      {
        id: 'CAIQ-A&A-01',
        framework: 'csa-caiq',
        domain: 'compliance',
        topic: 'certification-soc2',
        targetFramework: 'soc2',
        question: 'Does the vendor hold an active independent SOC 2 Type II certification?',
        rubricControlIds: ['SOC2-CC6.1'],
      },
      {
        id: 'CAIQ-BCR-09',
        framework: 'csa-caiq',
        domain: 'backup-dr',
        topic: 'backup-dr',
        targetFramework: null,
        question: 'What are the verified RTO/RPO targets and annual disaster recovery test results?',
        rubricControlIds: [],
      },
      {
        id: 'SIG-01',
        framework: 'sig-lite',
        domain: 'compliance',
        topic: 'certification-soc2',
        targetFramework: 'soc2',
        question: 'Does the vendor maintain an active SOC 2 Type II attestation?',
        rubricControlIds: ['SOC2-CC6.1'],
      },
      {
        id: 'SIG-02',
        framework: 'sig-lite',
        domain: 'encryption',
        topic: 'encryption',
        targetFramework: null,
        question: 'Is customer data encrypted in transit and at rest?',
        rubricControlIds: ['SOC2-CC6.7'],
      },
      {
        id: 'SIG-09',
        framework: 'sig-lite',
        domain: 'backup-dr',
        topic: 'backup-dr',
        targetFramework: null,
        question: 'Are verified backup restore tests and RTO/RPO SLAs published?',
        rubricControlIds: [],
      },
      {
        id: 'HECVAT-DATA-02',
        framework: 'hecvat',
        domain: 'encryption',
        topic: 'encryption',
        targetFramework: null,
        question: 'How is institutional data encrypted in transit and at rest?',
        rubricControlIds: ['SOC2-CC6.7'],
      },
    ],
  });

  const firmographics = seedDatasetBundle(datasetsRoot, 'naics-sic-firmographics', {
    version: '2026.12.f1',
    dataFile: 'naics-sic.jsonl',
    records: [
      {
        naics: '336414',
        sic: '3761',
        title: 'Guided Missile & Space Vehicle Manufacturing',
        sector: 'Defense & Aerospace',
        canonicalSegment: 'defense-aerospace',
        regulatedSector: true,
        compartments: ['cmmc'],
        enclaveRecommended: true,
        complianceFrameworks: ['cmmc', 'fedramp'],
      },
      {
        naics: '522110',
        sic: '6021',
        title: 'Commercial Banking',
        sector: 'Financial Services',
        canonicalSegment: 'financial-services',
        regulatedSector: true,
        compartments: ['finsec'],
        enclaveRecommended: true,
        complianceFrameworks: ['soc2', 'iso-27001', 'pci-dss'],
      },
      {
        naics: '622110',
        sic: '8062',
        title: 'General Medical & Surgical Hospitals',
        sector: 'Healthcare',
        canonicalSegment: 'healthcare-hospital',
        regulatedSector: true,
        compartments: ['hipaa'],
        enclaveRecommended: true,
        complianceFrameworks: ['hipaa', 'soc2'],
      },
      {
        naics: '511210',
        sic: '7372',
        title: 'Software Publishers',
        sector: 'Information Technology',
        canonicalSegment: 'b2b-saas',
        regulatedSector: false,
        compartments: ['commercial'],
        enclaveRecommended: false,
        complianceFrameworks: ['soc2'],
      },
    ],
  });

  return { rubrics, bank, firmographics };
}

function seedVerifiedWorkspace(cwd, { certifiedSoc2 = false } = {}) {
  writeJson(cwd, '.dealmaker.json', {
    shared: true,
    persona: 'quincy',
    compartment: 'commercial',
    externalSendPolicy: 'confirm-always',
    icpDefinition: {
      targetSegments: ['defense-aerospace', 'financial-services', 'b2b-saas'],
      buyerRoles: ['VP Engineering', 'CISO', 'CTO'],
      requiredPainTriggers: ['audit readiness', 'manual questionnaire bottleneck'],
      disqualifiers: ['consumer-only', 'unfunded hobbyist'],
    },
    deals: [],
  });
  writeJson(cwd, '.redline.json', {
    schemaVersion: 1,
    controls: [
      {
        id: 'RL-SOC2-01',
        framework: 'soc2',
        domain: 'compliance',
        status: certifiedSoc2 ? 'certified' : 'readiness',
        certified: certifiedSoc2,
        summary: certifiedSoc2
          ? 'SOC 2 Type II active certificate verified'
          : 'SOC 2 control readiness evidence mapped; pre-assessment active',
      },
      {
        id: 'RL-ENC-01',
        framework: 'soc2',
        domain: 'encryption',
        status: 'verified',
        summary: 'TLS 1.3 in transit and AES-256 KMS at rest verified by RedLine',
      },
      {
        id: 'RL-IAM-01',
        framework: 'soc2',
        domain: 'access-control',
        status: 'verified',
        summary: 'RBAC, SSO/SAML, and MFA least-privilege enforced for all operators',
      },
    ],
  });
  writeJson(cwd, '.infrasmith.json', {
    schemaVersion: 1,
    encryption: { inTransit: 'TLS 1.3', atRest: 'AES-256-GCM via KMS' },
    accessControl: { rbac: true, mfaRequired: true, sso: 'SAML 2.0 / OIDC' },
  });
  writeJson(cwd, '.tinfoil.json', {
    schemaVersion: 1,
    vulnerabilityManagement: {
      disclosurePolicy: 'SECURITY.md coordinated disclosure',
      scanning: 'Automated CI SAST and dependency scanning',
    },
  });
  writeJson(cwd, '.storyteller.json', {
    schemaVersion: 1,
    shippedCapabilities: ['Deterministic ICP qualification', 'Offline SHA-256 dataset queries'],
    forbiddenClaims: ['SOC 2 Type II Certified'],
  });
  writeJson(cwd, '.measureup.json', {
    schemaVersion: 1,
    marginFloors: { maxDiscountPct: 20, minGrossMarginPct: 75, baseGrossMarginPct: 82, minPilotAcvUsd: 10000 },
  });
  writeText(
    cwd,
    'SECURITY.md',
    '# Security\n\n- Encryption: TLS 1.3 in transit and AES-256 at rest.\n- Access control: RBAC with SSO and mandatory MFA.\n'
  );
  writeText(
    cwd,
    'PRIVACY.md',
    '# Privacy\n\n- Data handling: Customer telemetry minimized and encrypted.\n'
  );
}

function assertNoAbsolutePathsLeaked(jsonText, sandboxBase) {
  assert.equal(jsonText.includes(sandboxBase), false, `Leaked sandbox path in output: ${sandboxBase}`);
  assert.equal(/(?:\/var\/folders\/|\/private\/tmp\/|\/Users\/[^/\s"]+\/)/.test(jsonText), false, 'Leaked local absolute path in JSON output');
}

// ============================================================================
// Suite 1: Valid SHA-256-verified mirror bundles
// ============================================================================

describe('Suite 1 — Valid SHA-256-verified mirror bundles', () => {
  it('loads and queries all 3 SHA-256-verified bundles from $CREW_CONFIG_DIR/datasets/ and explicit --datasets-dir', (t) => {
    const sb = makeSandbox(t);
    const seeded = seedAllThreeMirrors(sb.datasetsRoot);

    for (const [id, info] of [
      ['compliance-rubrics', seeded.rubrics],
      ['csa-caiq-sig-lite', seeded.bank],
      ['naics-sic-firmographics', seeded.firmographics],
    ]) {
      const bundle = datasets.resolveDatasetBundle(id, { env: sb.env });
      assert.equal(bundle.ok, true, `${id} should verify cleanly`);
      assert.equal(bundle.status, 'verified');
      assert.equal(bundle.synced, true);
      assert.equal(bundle.fallbackUsed, false);
      assert.equal(bundle.source, 'crew-offline-dataset');
      assert.equal(bundle.version, info.version);
      assert.equal(bundle.sha256, info.dataSha256);
      assert.equal(bundle.fileCount, 1);
    }

    const statusRes = datasets.getDatasetStatus({ env: sb.env });
    assert.equal(statusRes.ok, true);
    assert.equal(statusRes.summary.total, 3);
    assert.equal(statusRes.summary.syncedCount, 3);
    assert.equal(statusRes.summary.fallbackCount, 0);
    assert.equal(statusRes.summary.corruptCount, 0);
    assert.equal(statusRes.summary.allSynced, true);
    assert.ok(Buffer.byteLength(JSON.stringify(statusRes), 'utf8') <= MAX_OUTPUT_BYTES);

    // 1. compliance-rubrics query
    const rubricsRes = datasets.queryComplianceRubrics({ env: sb.env, framework: 'soc2', domain: 'encryption' });
    assert.equal(rubricsRes.ok, true);
    assert.equal(rubricsRes.synced, true);
    assert.equal(rubricsRes.source, 'crew-offline-dataset');
    assert.equal(rubricsRes.queryBackend, 'node-json');
    assert.equal(rubricsRes.compliancePosture, HARD_COPY_LOCK_RECOMMENDATION);
    assert.equal(rubricsRes.results.length, 1);
    assert.equal(rubricsRes.results[0].controlId, 'SOC2-CC6.7');

    // 2. csa-caiq-sig-lite query (with framework alias normalization)
    const bankRes = datasets.queryQuestionnaireBank({ env: sb.env, framework: 'caiq', domain: 'encryption' });
    assert.equal(bankRes.ok, true);
    assert.equal(bankRes.synced, true);
    assert.equal(bankRes.source, 'crew-offline-dataset');
    assert.equal(bankRes.results.length, 1);
    assert.equal(bankRes.results[0].id, 'CAIQ-CEK-03');
    assert.deepEqual(bankRes.results[0].rubricControlIds, ['SOC2-CC6.7']);

    // 3. naics-sic-firmographics query (string shorthand and options object)
    const naicsRes = datasets.lookupNaicsSic('336414', { env: sb.env });
    assert.equal(naicsRes.ok, true);
    assert.equal(naicsRes.synced, true);
    assert.equal(naicsRes.source, 'crew-offline-dataset');
    assert.equal(naicsRes.matched, true);
    assert.equal(naicsRes.match.naics, '336414');
    assert.equal(naicsRes.match.canonicalSegment, 'defense-aerospace');
    assert.equal(naicsRes.match.regulatedSector, true);
    assert.deepEqual(naicsRes.match.compartments, ['cmmc']);

    // Unified dispatcher + explicit datasetsDir mirror
    const explicitMirror = path.join(sb.base, 'alt-mirror');
    seedAllThreeMirrors(explicitMirror);
    const viaExplicit = datasets.queryDataset('naics-sic-firmographics', {
      datasetsDir: explicitMirror,
      sic: '6021',
    });
    assert.equal(viaExplicit.ok, true);
    assert.equal(viaExplicit.synced, true);
    assert.equal(viaExplicit.match.naics, '522110');
    assert.equal(viaExplicit.match.canonicalSegment, 'financial-services');

    // CLI datasets status + query + deal-engine status --json
    const cliStatus = runCli(['datasets', 'status', '--json'], { cwd: sb.cwd, env: sb.env });
    assert.equal(cliStatus.status, 0, cliStatus.stderr);
    assert.ok(Buffer.byteLength(cliStatus.stdout, 'utf8') <= MAX_OUTPUT_BYTES);
    const parsedCliStatus = JSON.parse(cliStatus.stdout);
    assert.equal(parsedCliStatus.ok, true);
    assert.equal(parsedCliStatus.summary.syncedCount, 3);
    assert.equal(parsedCliStatus.summary.allSynced, true);

    const cliQuery = runCli(
      ['datasets', 'query', '--dataset', 'naics-sic-firmographics', '--naics', '336414', '--json'],
      { cwd: sb.cwd, env: sb.env }
    );
    assert.equal(cliQuery.status, 0, cliQuery.stderr);
    assert.ok(Buffer.byteLength(cliQuery.stdout, 'utf8') <= MAX_OUTPUT_BYTES);
    const parsedCliQuery = JSON.parse(cliQuery.stdout);
    assert.equal(parsedCliQuery.ok, true);
    assert.equal(parsedCliQuery.match.naics, '336414');
    assert.equal(parsedCliQuery.match.canonicalSegment, 'defense-aerospace');

    const engineStatus = runCli(['status', '--json'], { cwd: sb.cwd, env: sb.env });
    assert.equal(engineStatus.status, 0, engineStatus.stderr);
    assert.ok(Buffer.byteLength(engineStatus.stdout, 'utf8') <= MAX_OUTPUT_BYTES);
    const parsedEngineStatus = JSON.parse(engineStatus.stdout);
    assert.equal(parsedEngineStatus.datasets.ok, true);
    assert.equal(parsedEngineStatus.datasets.syncedCount, 3);
    assert.equal(parsedEngineStatus.datasets.fallbackCount, 0);
    assert.equal(parsedEngineStatus.datasets.allSynced, true);
  });
});

// ============================================================================
// Suite 2: Tampered bundle files fail closed on SHA-256 verification
// ============================================================================

describe('Suite 2 — Tampered bundles fail closed with checksum error', () => {
  it('rejects single-byte data tampering without falling back or leaking unverified content', (t) => {
    const sb = makeSandbox(t);
    const seeded = seedAllThreeMirrors(sb.datasetsRoot);

    // Tamper with compliance-rubrics data file after manifest was pinned
    const tamperedSentinel = 'UNVERIFIED_TAMPERED_CERT_CLAIM_XYZ';
    fs.appendFileSync(
      seeded.rubrics.dataAbsPath,
      `${JSON.stringify({ controlId: 'FAKE-01', framework: 'soc2', domain: 'compliance', title: tamperedSentinel })}\n`,
      'utf8'
    );

    const bundle = datasets.resolveDatasetBundle('compliance-rubrics', { env: sb.env });
    assert.equal(bundle.ok, false);
    assert.equal(bundle.status, 'corrupt_checksum');
    assert.equal(bundle.errorCode, 'CHECKSUM_MISMATCH');
    assert.equal(bundle.synced, false);
    assert.equal(bundle.fallbackUsed, false);
    assert.equal(bundle.source, null);
    assert.equal(bundle.expectedSha256, seeded.rubrics.dataSha256);
    assert.notEqual(bundle.actualSha256, seeded.rubrics.dataSha256);

    const queryRes = datasets.queryComplianceRubrics({ env: sb.env });
    assert.equal(queryRes.ok, false);
    assert.equal(queryRes.status, 'corrupt_checksum');
    assert.equal(queryRes.fallbackUsed, false);
    assert.deepEqual(queryRes.results, []);
    assert.equal(JSON.stringify(queryRes).includes(tamperedSentinel), false);

    // getDatasetStatus surfaces corruptCount === 1 and ok === false
    const statusRes = datasets.getDatasetStatus({ env: sb.env });
    assert.equal(statusRes.ok, false);
    assert.equal(statusRes.summary.corruptCount, 1);
    assert.equal(statusRes.summary.failedCount, 1);
    const rubricEntry = statusRes.datasets.find((d) => d.id === 'compliance-rubrics');
    assert.equal(rubricEntry.status, 'corrupt_checksum');
    assert.equal(rubricEntry.fallbackUsed, false);

    // CLI fails closed with non-zero exit code
    const cliRes = runCli(
      ['datasets', 'query', '--dataset', 'compliance-rubrics', '--json'],
      { cwd: sb.cwd, env: sb.env }
    );
    assert.notEqual(cliRes.status, 0);
    assert.ok(Buffer.byteLength(cliRes.stdout, 'utf8') <= MAX_OUTPUT_BYTES);
    const parsed = JSON.parse(cliRes.stdout);
    assert.equal(parsed.ok, false);
    assert.equal(parsed.status, 'corrupt_checksum');
    assert.equal(cliRes.stdout.includes(tamperedSentinel), false);
    assertNoAbsolutePathsLeaked(cliRes.stdout, sb.base);
  });

  it('rejects tampered pinned manifest.json, missing pinned bundle file, and missing SHA-256 entries', (t) => {
    const sb = makeSandbox(t);
    const seeded = seedAllThreeMirrors(sb.datasetsRoot);

    // 1. Tamper with manifest.json whose sha256 is pinned by current.json.manifestSha256
    fs.appendFileSync(seeded.bank.manifestAbsPath, ' ', 'utf8');
    const bankBundle = datasets.resolveDatasetBundle('csa-caiq-sig-lite', { env: sb.env });
    assert.equal(bankBundle.ok, false);
    assert.equal(bankBundle.status, 'corrupt_checksum');
    assert.equal(bankBundle.errorCode, 'MANIFEST_CHECKSUM_MISMATCH');
    assert.equal(bankBundle.fallbackUsed, false);

    // 2. Delete pinned data file for naics-sic-firmographics
    fs.unlinkSync(seeded.firmographics.dataAbsPath);
    const missingBundle = datasets.resolveDatasetBundle('naics-sic-firmographics', { env: sb.env });
    assert.equal(missingBundle.ok, false);
    assert.equal(missingBundle.status, 'corrupt_checksum');
    assert.equal(missingBundle.errorCode, 'BUNDLE_FILE_MISSING');
    assert.equal(missingBundle.fallbackUsed, false);

    // 3. Manifest without any SHA-256 checksum fails closed with invalid_manifest
    const unpinnedMirror = path.join(sb.base, 'unpinned-mirror');
    const verDir = path.join(unpinnedMirror, 'compliance-rubrics', 'v1');
    fs.mkdirSync(verDir, { recursive: true });
    writeText(verDir, 'data.jsonl', '{"controlId":"X-1","framework":"soc2","title":"Unpinned"}\n');
    writeJson(verDir, 'manifest.json', { datasetId: 'compliance-rubrics', version: 'v1' });
    writeJson(path.join(unpinnedMirror, 'compliance-rubrics'), 'current.json', {
      datasetId: 'compliance-rubrics',
      version: 'v1',
      manifest: 'manifest.json',
    });
    const unpinnedRes = datasets.resolveDatasetBundle('compliance-rubrics', { datasetsDir: unpinnedMirror });
    assert.equal(unpinnedRes.ok, false);
    assert.equal(unpinnedRes.status, 'invalid_manifest');
    assert.equal(unpinnedRes.errorCode, 'MISSING_CHECKSUM');
    assert.equal(unpinnedRes.fallbackUsed, false);
  });

  it('fails closed in score-icp and autofill-questionnaire when an offline dataset bundle is tampered', (t) => {
    const sb = makeSandbox(t);
    seedVerifiedWorkspace(sb.cwd);
    const seeded = seedAllThreeMirrors(sb.datasetsRoot);

    // Tamper naics-sic-firmographics
    fs.appendFileSync(seeded.firmographics.dataAbsPath, '{"naics":"999999","title":"Evil"}\n', 'utf8');
    const icpCli = runCli(
      ['score-icp', '--naics', '336414', '--json'],
      { cwd: sb.cwd, env: sb.env }
    );
    assert.notEqual(icpCli.status, 0);
    const parsedIcp = JSON.parse(icpCli.stdout);
    assert.equal(parsedIcp.ok, false);
    assert.equal(parsedIcp.status, 'corrupt_checksum');

    // Tamper csa-caiq-sig-lite
    fs.appendFileSync(seeded.bank.dataAbsPath, ' ', 'utf8');
    const qCli = runCli(
      ['autofill-questionnaire', '--framework', 'csa-caiq', '--json'],
      { cwd: sb.cwd, env: sb.env }
    );
    assert.notEqual(qCli.status, 0);
    const parsedQ = JSON.parse(qCli.stdout);
    assert.equal(parsedQ.ok, false);
    assert.equal(parsedQ.status, 'corrupt_checksum');
  });
});

// ============================================================================
// Suite 3: Symlink containment & path traversal rejection
// ============================================================================

describe('Suite 3 — Symlink and path-traversal rejection before read', () => {
  it('rejects symlinked datasets root, symlinked dataset dir, symlinked current.json, and symlinked version/data files', (t) => {
    // 3a. Symlinked $CREW_CONFIG_DIR/datasets root
    {
      const sb = makeSandbox(t);
      const realMirror = path.join(sb.outsideDir, 'real-datasets');
      seedAllThreeMirrors(realMirror);
      fs.symlinkSync(realMirror, sb.datasetsRoot);

      const res = datasets.resolveDatasetBundle('compliance-rubrics', { env: sb.env });
      assert.equal(res.ok, false);
      assert.equal(res.status, 'security_error');
      assert.equal(res.errorCode, 'SYMLINK_REJECTED');
      assert.equal(res.fallbackUsed, false);
      assertNoAbsolutePathsLeaked(JSON.stringify(res), sb.base);
    }

    // 3b. Symlinked dataset directory (<datasetsRoot>/compliance-rubrics -> outside)
    {
      const sb = makeSandbox(t);
      const outsideMirror = path.join(sb.outsideDir, 'mirror');
      const seeded = seedAllThreeMirrors(outsideMirror);
      fs.mkdirSync(sb.datasetsRoot, { recursive: true });
      fs.symlinkSync(seeded.rubrics.datasetDir, path.join(sb.datasetsRoot, 'compliance-rubrics'));

      const res = datasets.resolveDatasetBundle('compliance-rubrics', { env: sb.env });
      assert.equal(res.ok, false);
      assert.equal(res.status, 'security_error');
      assert.equal(res.errorCode, 'SYMLINK_OR_TRAVERSAL_REJECTED');
      assert.equal(res.fallbackUsed, false);
      assertNoAbsolutePathsLeaked(JSON.stringify(res), sb.base);
    }

    // 3c. Symlinked current.json
    {
      const sb = makeSandbox(t);
      const seeded = seedAllThreeMirrors(sb.datasetsRoot);
      const outsideCurrent = path.join(sb.outsideDir, 'current-target.json');
      fs.copyFileSync(seeded.bank.currentAbsPath, outsideCurrent);
      fs.unlinkSync(seeded.bank.currentAbsPath);
      fs.symlinkSync(outsideCurrent, seeded.bank.currentAbsPath);

      const res = datasets.resolveDatasetBundle('csa-caiq-sig-lite', { env: sb.env });
      assert.equal(res.ok, false);
      assert.equal(res.status, 'security_error');
      assert.equal(res.errorCode, 'SYMLINK_OR_TRAVERSAL_REJECTED');
      assert.equal(res.fallbackUsed, false);
      assertNoAbsolutePathsLeaked(JSON.stringify(res), sb.base);
    }

    // 3d. Symlinked version directory
    {
      const sb = makeSandbox(t);
      const seeded = seedAllThreeMirrors(sb.datasetsRoot);
      const outsideVersion = path.join(sb.outsideDir, 'escaped-version');
      fs.cpSync(seeded.firmographics.versionDir, outsideVersion, { recursive: true });
      fs.rmSync(seeded.firmographics.versionDir, { recursive: true, force: true });
      fs.symlinkSync(outsideVersion, seeded.firmographics.versionDir);

      const res = datasets.resolveDatasetBundle('naics-sic-firmographics', { env: sb.env });
      assert.equal(res.ok, false);
      assert.equal(res.status, 'security_error');
      assert.equal(res.errorCode, 'SYMLINK_OR_TRAVERSAL_REJECTED');
      assert.equal(res.fallbackUsed, false);
    }

    // 3e. Symlinked data file inside valid version directory
    {
      const sb = makeSandbox(t);
      const seeded = seedAllThreeMirrors(sb.datasetsRoot);
      const outsideData = path.join(sb.outsideDir, 'escaped-data.jsonl');
      fs.copyFileSync(seeded.rubrics.dataAbsPath, outsideData);
      fs.unlinkSync(seeded.rubrics.dataAbsPath);
      fs.symlinkSync(outsideData, seeded.rubrics.dataAbsPath);

      const res = datasets.resolveDatasetBundle('compliance-rubrics', { env: sb.env });
      assert.equal(res.ok, false);
      assert.equal(res.status, 'security_error');
      assert.equal(res.errorCode, 'SYMLINK_OR_TRAVERSAL_REJECTED');
      assert.equal(res.fallbackUsed, false);
    }
  });

  it('rejects .. traversal and unsafe paths in dataset ID, current.json version, and manifest file paths', (t) => {
    const sb = makeSandbox(t);
    seedAllThreeMirrors(sb.datasetsRoot);

    // 1. Traversal in dataset ID
    for (const badId of [
      '../outside',
      'compliance-rubrics/../naics-sic-firmographics',
      '../../etc/passwd',
      'a\\b',
      'compliance-rubrics\0evil',
      'https://evil.example/dataset',
    ]) {
      const res = datasets.resolveDatasetBundle(badId, { env: sb.env });
      assert.equal(res.ok, false, `Should reject datasetId "${badId}"`);
      assert.equal(res.status, 'security_error');
      assert.equal(res.errorCode, 'INVALID_DATASET_ID');
    }

    // 2. Traversal in current.json version
    for (const badVer of ['../outside', '../../etc', 'v1/../v2', 'v1\\v2', '..', 'v1\0x']) {
      const dir = path.join(sb.base, `bad-ver-${crypto.randomBytes(4).toString('hex')}`);
      writeJson(path.join(dir, 'compliance-rubrics'), 'current.json', {
        datasetId: 'compliance-rubrics',
        version: badVer,
        file: 'data.jsonl',
        sha256: 'a'.repeat(64),
      });
      const res = datasets.resolveDatasetBundle('compliance-rubrics', { datasetsDir: dir });
      assert.equal(res.ok, false, `Should reject version "${badVer}"`);
      assert.equal(res.status, 'security_error');
      assert.equal(res.errorCode, 'INVALID_VERSION');
      assert.equal(res.fallbackUsed, false);
    }

    // 3. Traversal / absolute path in manifest files[]
    const outsideSecret = writeText(sb.outsideDir, 'secret.jsonl', '{"secret":"DO_NOT_READ"}\n');
    const secretHash = sha256File(outsideSecret);
    for (const badRel of ['../secret.jsonl', '../../outside/secret.jsonl', outsideSecret, '/etc/passwd', 'sub/../../secret.jsonl']) {
      const dir = path.join(sb.base, `bad-rel-${crypto.randomBytes(4).toString('hex')}`);
      const verDir = path.join(dir, 'compliance-rubrics', 'v1');
      fs.mkdirSync(verDir, { recursive: true });
      writeJson(verDir, 'manifest.json', {
        datasetId: 'compliance-rubrics',
        version: 'v1',
        files: [{ path: badRel, sha256: secretHash }],
      });
      writeJson(path.join(dir, 'compliance-rubrics'), 'current.json', {
        datasetId: 'compliance-rubrics',
        version: 'v1',
        manifest: 'manifest.json',
      });
      const res = datasets.resolveDatasetBundle('compliance-rubrics', { datasetsDir: dir });
      assert.equal(res.ok, false, `Should reject manifest file path "${badRel}"`);
      assert.equal(res.status, 'security_error');
      assert.equal(res.errorCode, 'PATH_ESCAPE_REJECTED');
      assert.equal(JSON.stringify(res).includes('DO_NOT_READ'), false);
    }
  });
});

// ============================================================================
// Suite 4: Graceful local fallback when $CREW_CONFIG_DIR/datasets/ is empty/absent
// ============================================================================

describe('Suite 4 — Graceful local fallback when datasets are unsynced', () => {
  it('returns builtin-minimal-fallback (< 6 KiB) with syncHint when datasets dir is absent, empty, or missing current.json', (t) => {
    assert.ok(
      datasets.BUILTIN_FALLBACK_BYTES < datasets.MAX_FALLBACK_BYTES,
      `Builtin fallback (${datasets.BUILTIN_FALLBACK_BYTES}B) must be < ${datasets.MAX_FALLBACK_BYTES}B`
    );

    // 4a. Absent $CREW_CONFIG_DIR/datasets/
    {
      const sb = makeSandbox(t);
      assert.equal(fs.existsSync(sb.datasetsRoot), false);

      for (const id of datasets.DATASET_IDS) {
        const bundle = datasets.resolveDatasetBundle(id, { env: sb.env });
        assert.equal(bundle.ok, true);
        assert.equal(bundle.status, 'not_synced');
        assert.equal(bundle.synced, false);
        assert.equal(bundle.fallbackUsed, true);
        assert.equal(bundle.fallbackReason, 'datasets_dir_missing');
        assert.equal(bundle.source, 'builtin-minimal-fallback');
        assert.equal(bundle.syncHint, `crew datasets sync --dataset ${id}`);
      }

      const rubrics = datasets.queryComplianceRubrics({ env: sb.env, framework: 'soc2' });
      assert.equal(rubrics.ok, true);
      assert.equal(rubrics.source, 'builtin-minimal-fallback');
      assert.equal(rubrics.syncHint, 'crew datasets sync --dataset compliance-rubrics');
      assert.ok(rubrics.results.length >= 1);

      const bank = datasets.queryQuestionnaireBank({ env: sb.env, framework: 'sig-lite' });
      assert.equal(bank.ok, true);
      assert.equal(bank.source, 'builtin-minimal-fallback');
      assert.equal(bank.syncHint, 'crew datasets sync --dataset csa-caiq-sig-lite');
      assert.ok(bank.results.length >= 1);

      const naics = datasets.lookupNaicsSic({ env: sb.env, naics: '522110' });
      assert.equal(naics.ok, true);
      assert.equal(naics.source, 'builtin-minimal-fallback');
      assert.equal(naics.syncHint, 'crew datasets sync --dataset naics-sic-firmographics');
      assert.equal(naics.matched, true);
      assert.equal(naics.match.canonicalSegment, 'financial-services');

      const cliStatus = runCli(['datasets', 'status', '--json'], { cwd: sb.cwd, env: sb.env });
      assert.equal(cliStatus.status, 0, cliStatus.stderr);
      assert.ok(Buffer.byteLength(cliStatus.stdout, 'utf8') <= MAX_OUTPUT_BYTES);
      const parsed = JSON.parse(cliStatus.stdout);
      assert.equal(parsed.ok, true);
      assert.equal(parsed.summary.syncedCount, 0);
      assert.equal(parsed.summary.fallbackCount, 3);
      assert.equal(parsed.summary.allSynced, false);
      for (const item of parsed.datasets) {
        assert.equal(item.source, 'builtin-minimal-fallback');
        assert.equal(item.syncHint, `crew datasets sync --dataset ${item.id}`);
      }
    }

    // 4b. Empty $CREW_CONFIG_DIR/datasets/ directory
    {
      const sb = makeSandbox(t);
      fs.mkdirSync(sb.datasetsRoot, { recursive: true });
      const bundle = datasets.resolveDatasetBundle('compliance-rubrics', { env: sb.env });
      assert.equal(bundle.ok, true);
      assert.equal(bundle.fallbackUsed, true);
      assert.equal(bundle.fallbackReason, 'dataset_not_synced');
      assert.equal(bundle.source, 'builtin-minimal-fallback');
    }

    // 4c. Dataset subdir exists but has no current.json yet
    {
      const sb = makeSandbox(t);
      fs.mkdirSync(path.join(sb.datasetsRoot, 'csa-caiq-sig-lite'), { recursive: true });
      const bundle = datasets.resolveDatasetBundle('csa-caiq-sig-lite', { env: sb.env });
      assert.equal(bundle.ok, true);
      assert.equal(bundle.fallbackUsed, true);
      assert.equal(bundle.fallbackReason, 'current_pointer_missing');
      assert.equal(bundle.source, 'builtin-minimal-fallback');
    }
  });
});

// ============================================================================
// Suite 5: Enclave mode isolation (remote URLs & DuckDB INSTALL/LOAD rejection)
// ============================================================================

describe('Suite 5 — Enclave mode forbids remote URLs and DuckDB INSTALL/LOAD extensions', () => {
  it('blocks DuckDB INSTALL/LOAD, remote URLs, and mutating SQL in --enclave mode without spawning duckdb', () => {
    const blockedQueries = [
      { sql: 'INSTALL httpfs;', expectedCode: 'ENCLAVE_EXTENSION_BLOCKED' },
      { sql: 'LOAD httpfs;', expectedCode: 'ENCLAVE_EXTENSION_BLOCKED' },
      { sql: "INSTALL 'aws';", expectedCode: 'ENCLAVE_EXTENSION_BLOCKED' },
      { sql: 'SELECT 1; INSTALL httpfs;', expectedCode: 'UNSAFE_SQL_SYNTAX' },
      { sql: "SELECT * FROM read_parquet('https://evil.example/data.parquet')", expectedCode: 'ENCLAVE_REMOTE_SQL_BLOCKED' },
      { sql: "SELECT * FROM read_json_auto('s3://bucket/rubrics.jsonl')", expectedCode: 'ENCLAVE_REMOTE_SQL_BLOCKED' },
      { sql: "SELECT * FROM read_parquet('hf://datasets/org/repo/data.parquet')", expectedCode: 'ENCLAVE_REMOTE_SQL_BLOCKED' },
      { sql: "SELECT * FROM postgres_scanner('dbname=prod')", expectedCode: 'ENCLAVE_REMOTE_SQL_BLOCKED' },
      { sql: "SELECT * FROM httpfs.read('local')", expectedCode: 'ENCLAVE_REMOTE_SQL_BLOCKED' },
      { sql: "COPY (SELECT 1) TO '/tmp/out.csv'", expectedCode: 'READONLY_SQL_VIOLATION' },
      { sql: 'ATTACH DATABASE \'/tmp/x.db\' AS ext', expectedCode: 'READONLY_SQL_VIOLATION' },
      { sql: 'SELECT 1 -- inline comment', expectedCode: 'UNSAFE_SQL_SYNTAX' },
    ];

    let spawnCalls = 0;
    const mockExecFileSync = () => {
      spawnCalls += 1;
      return '[]';
    };

    for (const tc of blockedQueries) {
      const check = datasets.validateDuckDbSql(tc.sql, { enclave: true });
      assert.equal(check.ok, false, `SQL must be rejected: ${tc.sql}`);
      assert.equal(check.status, 'enclave_violation');
      assert.equal(check.errorCode, tc.expectedCode, `Unexpected code for: ${tc.sql}`);

      const runRes = datasets.runDuckDbReadOnlyQuery(tc.sql, {
        enclave: true,
        findBinary: () => '/usr/local/bin/duckdb',
        execFileSync: mockExecFileSync,
      });
      assert.equal(runRes.ok, false);
      assert.equal(runRes.status, 'enclave_violation');
      assert.equal(runRes.enclaveMode, true);
    }

    assert.equal(spawnCalls, 0, 'Blocked DuckDB SQL must never spawn a child process');
  });

  it('invokes DuckDB with shell: false, enclave init SQL, and scrubbed env for valid read-only SELECT', () => {
    let capturedCall = null;
    const mockExecFileSync = (bin, argv, opts) => {
      capturedCall = { bin, argv, opts };
      return JSON.stringify([{ controlId: 'SOC2-CC6.1' }]);
    };

    const dirtyEnv = {
      PATH: '/usr/bin:/bin',
      LANG: 'en_US.UTF-8',
      TMPDIR: '/tmp',
      NODE_OPTIONS: '--require=/tmp/evil.js',
      LD_PRELOAD: '/tmp/evil.so',
      DYLD_INSERT_LIBRARIES: '/tmp/evil.dylib',
      HTTP_PROXY: 'http://127.0.0.1:8080',
      HTTPS_PROXY: 'https://127.0.0.1:8443',
      AWS_SECRET_ACCESS_KEY: 'super-secret',
      GITHUB_TOKEN: 'ghp_secret',
      HF_TOKEN: 'hf_secret',
      OPENAI_API_KEY: 'sk-test-secret',
      ANTHROPIC_API_KEY: 'sk-ant-secret',
      DUCKDB_MOTHERDUCK_TOKEN: 'md-secret',
      ARBITRARY_SECRET: 'must-not-forward',
    };

    const res = datasets.runDuckDbReadOnlyQuery(
      "SELECT * FROM read_json_auto('/safe/path/data-set--1/rubrics.jsonl') LIMIT 5",
      {
        compartment: 'cmmc',
        env: dirtyEnv,
        findBinary: () => '/opt/bin/duckdb',
        execFileSync: mockExecFileSync,
      }
    );

    assert.equal(res.ok, true);
    assert.equal(res.queryBackend, 'duckdb');
    assert.deepEqual(res.rows, [{ controlId: 'SOC2-CC6.1' }]);
    assert.ok(capturedCall, 'Expected mocked duckdb invocation');
    assert.equal(capturedCall.opts.shell, false);
    assert.ok(capturedCall.argv.includes(datasets.DUCKDB_ENCLAVE_INIT_SQL));
    assert.ok(datasets.DUCKDB_ENCLAVE_INIT_SQL.includes('allow_unsigned_extensions=false'));
    assert.equal(capturedCall.opts.env.PATH, '/usr/bin:/bin');
    assert.equal(capturedCall.opts.env.LANG, 'en_US.UTF-8');
    assert.equal(capturedCall.opts.env.TMPDIR, '/tmp');
    assert.equal(capturedCall.opts.env.DUCKDB_AGENT_MODE, '0');
    for (const stripped of [
      'NODE_OPTIONS',
      'LD_PRELOAD',
      'DYLD_INSERT_LIBRARIES',
      'HTTP_PROXY',
      'HTTPS_PROXY',
      'AWS_SECRET_ACCESS_KEY',
      'GITHUB_TOKEN',
      'HF_TOKEN',
      'OPENAI_API_KEY',
      'ANTHROPIC_API_KEY',
      'DUCKDB_MOTHERDUCK_TOKEN',
      'ARBITRARY_SECRET',
    ]) {
      assert.equal(
        Object.prototype.hasOwnProperty.call(capturedCall.opts.env, stripped),
        false,
        `Child env must strip ${stripped}`
      );
    }
  });

  it('rejects remote URLs in --datasets-dir, manifest metadata, and CLI --enclave queries, and enforces compartment wall', (t) => {
    const sb = makeSandbox(t);
    seedAllThreeMirrors(sb.datasetsRoot);

    // 1. Remote URL in --datasets-dir under --enclave
    for (const remoteDir of ['https://example.com/datasets', 's3://corp-bucket/datasets']) {
      const res = datasets.resolveDatasetBundle('compliance-rubrics', {
        datasetsDir: remoteDir,
        enclave: true,
      });
      assert.equal(res.ok, false);
      assert.equal(res.status, 'enclave_violation');
      assert.equal(res.errorCode, 'REMOTE_URL_FORBIDDEN');
    }

    // 2. Remote URL inside manifest metadata under --enclave
    const remoteMetaMirror = path.join(sb.base, 'remote-meta-mirror');
    seedDatasetBundle(remoteMetaMirror, 'compliance-rubrics', {
      version: 'v1',
      records: [{ controlId: 'SOC2-CC6.1', framework: 'soc2', title: 'Test' }],
      extraManifest: { remoteUrl: 'https://mirror.example.com/rubrics.jsonl' },
    });
    const remoteMetaRes = datasets.resolveDatasetBundle('compliance-rubrics', {
      datasetsDir: remoteMetaMirror,
      enclave: true,
    });
    assert.equal(remoteMetaRes.ok, false);
    assert.equal(remoteMetaRes.status, 'enclave_violation');
    assert.equal(remoteMetaRes.errorCode, 'REMOTE_URL_FORBIDDEN');

    // 3. CLI --enclave blocks DuckDB INSTALL/LOAD and remote URL SQL
    const cliInstall = runCli(
      ['datasets', 'query', '--dataset', 'compliance-rubrics', '--enclave', '--sql', 'INSTALL httpfs; LOAD httpfs;', '--json'],
      { cwd: sb.cwd, env: sb.env }
    );
    assert.notEqual(cliInstall.status, 0);
    assert.ok(Buffer.byteLength(cliInstall.stdout, 'utf8') <= MAX_OUTPUT_BYTES);
    const parsedInstall = JSON.parse(cliInstall.stdout);
    assert.equal(parsedInstall.ok, false);
    assert.equal(parsedInstall.status, 'enclave_violation');

    const cliRemoteSql = runCli(
      [
        'datasets',
        'query',
        '--dataset',
        'compliance-rubrics',
        '--enclave',
        '--sql',
        "SELECT * FROM read_parquet('https://evil.example/data.parquet')",
        '--json',
      ],
      { cwd: sb.cwd, env: sb.env }
    );
    assert.notEqual(cliRemoteSql.status, 0);
    const parsedRemoteSql = JSON.parse(cliRemoteSql.stdout);
    assert.equal(parsedRemoteSql.ok, false);
    assert.equal(parsedRemoteSql.status, 'enclave_violation');
    assert.equal(parsedRemoteSql.errorCode, 'ENCLAVE_REMOTE_SQL_BLOCKED');

    // 4. Hard Compliance Compartment Wall: cmmc compartment excludes hipaa-only rubrics
    const cmmcRubrics = datasets.queryComplianceRubrics({ env: sb.env, compartment: 'cmmc' });
    assert.equal(cmmcRubrics.ok, true);
    assert.equal(cmmcRubrics.enclaveMode, true);
    assert.equal(cmmcRubrics.compartment, 'cmmc');
    const cmmcIds = cmmcRubrics.results.map((r) => r.controlId);
    assert.ok(cmmcIds.includes('CMMC-AC.L2-3.1.1'));
    assert.ok(cmmcIds.includes('SOC2-CC6.1'));
    assert.equal(cmmcIds.includes('HIPAA-164.312(e)'), false, 'CMMC enclave must not mix in HIPAA-only rubrics');
  });
});

// ============================================================================
// Suite 6: End-to-end score-icp & autofill-questionnaire + <= 8192-byte JSON cap
// ============================================================================

describe('Suite 6 — End-to-end engine integration & <= 8192-byte output cap', () => {
  it('enriches score-icp deterministically via mirrored NAICS/SIC dataset and obeys <= 8192B cap', (t) => {
    const sb = makeSandbox(t);
    seedVerifiedWorkspace(sb.cwd);
    seedAllThreeMirrors(sb.datasetsRoot);

    const peerFiles = ['.dealmaker.json', '.redline.json', '.infrasmith.json', '.tinfoil.json', '.storyteller.json', '.measureup.json'];
    const beforeHashes = Object.fromEntries(peerFiles.map((f) => [f, sha256File(path.join(sb.cwd, f))]));

    const inputPath = writeJson(sb.cwd, 'icp-input.json', {
      accountSlug: 'apex-defense-systems',
      naics: '336414',
      buyerRole: 'CISO',
      painTrigger: 'audit readiness for CMMC enclave deployment',
      painTriggerVerified: true,
      budgetTimelineFit: 18,
      notes: 'Long prospect qualification notes '.repeat(120),
    });

    // Run in default commercial compartment -> detects regulated cmmc mismatch advisory
    const cliCommercial = runCli(
      ['score-icp', '--input', inputPath, '--json'],
      { cwd: sb.cwd, env: sb.env }
    );
    assert.equal(cliCommercial.status, 0, cliCommercial.stderr);
    const commercialBytes = Buffer.byteLength(cliCommercial.stdout, 'utf8');
    assert.ok(commercialBytes <= MAX_OUTPUT_BYTES, `score-icp stdout (${commercialBytes}B) exceeded ${MAX_OUTPUT_BYTES}B`);
    assertNoAbsolutePathsLeaked(cliCommercial.stdout, sb.base);

    const parsedCommercial = JSON.parse(cliCommercial.stdout);
    assert.equal(parsedCommercial.ok, true);
    assert.equal(parsedCommercial.normalizedSegment, 'defense-aerospace');
    assert.equal(parsedCommercial.firmographics.source, 'crew-offline-dataset');
    assert.equal(parsedCommercial.firmographics.synced, true);
    assert.equal(parsedCommercial.firmographics.naics, '336414');
    assert.equal(parsedCommercial.firmographics.regulatedSector, true);
    assert.equal(parsedCommercial.enclaveIndicators.enclaveRecommended, true);
    assert.deepEqual(parsedCommercial.enclaveIndicators.compartments, ['cmmc']);
    assert.equal(parsedCommercial.enclaveIndicators.compartmentMismatch, true);
    assert.ok(typeof parsedCommercial.enclaveIndicators.recommendation === 'string' && parsedCommercial.enclaveIndicators.recommendation.includes('cmmc'));
    assert.equal(parsedCommercial.breakdown.segmentMatch, 25);
    assert.equal(parsedCommercial.verdict, 'QUALIFIED');

    // Run inside --enclave --compartment cmmc -> clears compartment mismatch
    const cliEnclave = runCli(
      ['score-icp', '--input', inputPath, '--enclave', '--compartment', 'cmmc', '--json'],
      { cwd: sb.cwd, env: sb.env }
    );
    assert.equal(cliEnclave.status, 0, cliEnclave.stderr);
    assert.ok(Buffer.byteLength(cliEnclave.stdout, 'utf8') <= MAX_OUTPUT_BYTES);
    const parsedEnclave = JSON.parse(cliEnclave.stdout);
    assert.equal(parsedEnclave.ok, true);
    assert.equal(parsedEnclave.enclaveMode, true);
    assert.equal(parsedEnclave.compartment, 'cmmc');
    assert.equal(parsedEnclave.enclaveIndicators.compartmentMismatch, false);
    assert.equal(parsedEnclave.enclaveIndicators.recommendation, null);

    // Sibling peer stores remained byte-for-byte untouched
    for (const f of peerFiles) {
      assert.equal(sha256File(path.join(sb.cwd, f)), beforeHashes[f], `${f} must not be mutated`);
    }
  });

  it('autofills CSA CAIQ & SIG Lite from mirrored bank + compliance-rubrics with INV-DC-10 and strict <= 8192B cap', (t) => {
    const sb = makeSandbox(t);
    seedVerifiedWorkspace(sb.cwd, { certifiedSoc2: false });
    seedAllThreeMirrors(sb.datasetsRoot);

    // 1. CSA CAIQ against mirrored datasets (fits within cap cleanly)
    const caiqCli = runCli(
      ['autofill-questionnaire', '--framework', 'csa-caiq', '--json'],
      { cwd: sb.cwd, env: sb.env }
    );
    assert.equal(caiqCli.status, 0, caiqCli.stderr);
    const caiqBytes = Buffer.byteLength(caiqCli.stdout, 'utf8');
    assert.ok(caiqBytes <= MAX_OUTPUT_BYTES, `CSA CAIQ stdout (${caiqBytes}B) exceeded ${MAX_OUTPUT_BYTES}B`);
    assertNoAbsolutePathsLeaked(caiqCli.stdout, sb.base);

    const caiq = JSON.parse(caiqCli.stdout);
    assert.equal(caiq.ok, true);
    assert.equal(caiq.framework, 'csa-caiq');
    assert.equal(caiq.datasets.questionnaireBank.source, 'crew-offline-dataset');
    assert.equal(caiq.datasets.questionnaireBank.synced, true);
    assert.equal(caiq.datasets.complianceRubrics.source, 'crew-offline-dataset');
    assert.equal(caiq.datasets.complianceRubrics.synced, true);
    assert.equal(caiq.recommendedCopy, HARD_COPY_LOCK_RECOMMENDATION);

    const byId = Object.fromEntries(caiq.answers.map((a) => [a.id, a]));
    assert.equal(byId['CAIQ-CEK-03'].status, 'ANSWERED');
    assert.deepEqual(byId['CAIQ-CEK-03'].rubricControlIds, ['SOC2-CC6.7']);
    assert.equal(byId['CAIQ-IAM-02'].status, 'ANSWERED');
    assert.deepEqual(byId['CAIQ-IAM-02'].rubricControlIds, ['SOC2-CC6.1']);
    // Uncertified SOC 2 control must preserve INV-DC-10 Hard Copy Lock
    assert.equal(byId['CAIQ-A&A-01'].hardCopyLockApplied, true);
    assert.ok(byId['CAIQ-A&A-01'].answer.includes(HARD_COPY_LOCK_RECOMMENDATION));
    // Unsupported backup-dr control stays NEEDS_VERIFICATION (no hallucinated SLA/RTO/RPO)
    assert.equal(byId['CAIQ-BCR-09'].status, 'NEEDS_VERIFICATION');

    // 2. SIG Lite against mirrored datasets
    const sigCli = runCli(
      ['autofill-questionnaire', '--framework', 'sig-lite', '--json'],
      { cwd: sb.cwd, env: sb.env }
    );
    assert.equal(sigCli.status, 0, sigCli.stderr);
    assert.ok(Buffer.byteLength(sigCli.stdout, 'utf8') <= MAX_OUTPUT_BYTES);
    const sig = JSON.parse(sigCli.stdout);
    assert.equal(sig.ok, true);
    assert.equal(sig.framework, 'sig-lite');
    const sigById = Object.fromEntries(sig.answers.map((a) => [a.id, a]));
    assert.equal(sigById['SIG-02'].status, 'ANSWERED');
    assert.equal(sigById['SIG-01'].hardCopyLockApplied, true);
    assert.equal(sigById['SIG-09'].status, 'NEEDS_VERIFICATION');

    // 3. Oversized mirrored CSA CAIQ bank (64 verbose controls) + 40 compliance rubrics ->
    //    CLI stdout MUST strictly obey <= 8192 UTF-8 bytes while --out exports full report
    const bulkyMirror = path.join(sb.base, 'bulky-mirror');
    const manyRubrics = Array.from({ length: 40 }, (_, i) => ({
      controlId: `SOC2-CC${i + 1}`,
      framework: 'soc2',
      domain: i % 2 === 0 ? 'encryption' : 'access-control',
      title: `Verbose Readiness Rubric Control ${i + 1} with Extended Audit Verification Guidance`,
      readinessCriteria: `Detailed deterministic readiness verification criteria block #${i + 1} mapped to RedLine, InfraSmith, and TinFoil peer stores.`,
      peerSources: ['redline', 'infrasmith', 'tinfoil'],
      repoEvidence: ['SECURITY.md'],
      enclaveCompartment: null,
      posture: 'readiness-only',
    }));
    const manyQuestions = Array.from({ length: 64 }, (_, i) => ({
      id: `CAIQ-BULK-${String(i + 1).padStart(2, '0')}`,
      framework: 'csa-caiq',
      domain: i % 3 === 0 ? 'encryption' : i % 3 === 1 ? 'access-control' : 'backup-dr',
      topic: i % 3 === 0 ? 'encryption' : i % 3 === 1 ? 'access-control' : 'backup-dr',
      targetFramework: null,
      question: `Control ${i + 1}: Provide verified evidence and architectural details demonstrating continuous enforcement across production environments?`,
      rubricControlIds: i % 3 === 2 ? [] : [`SOC2-CC${(i % 40) + 1}`],
    }));

    seedDatasetBundle(bulkyMirror, 'compliance-rubrics', {
      version: '2026.12.bulk',
      dataFile: 'rubrics.jsonl',
      records: manyRubrics,
    });
    seedDatasetBundle(bulkyMirror, 'csa-caiq-sig-lite', {
      version: '2026.12.bulk',
      dataFile: 'questions.jsonl',
      records: manyQuestions,
    });

    const bulkyCli = runCli(
      [
        'autofill-questionnaire',
        '--framework',
        'csa-caiq',
        '--datasets-dir',
        bulkyMirror,
        '--out',
        '.local/caiq-full.json',
        '--json',
      ],
      { cwd: sb.cwd, env: sb.env }
    );
    assert.equal(bulkyCli.status, 0, bulkyCli.stderr);
    const bulkyBytes = Buffer.byteLength(bulkyCli.stdout, 'utf8');
    assert.ok(bulkyBytes <= MAX_OUTPUT_BYTES, `Bulky autofill stdout (${bulkyBytes}B) exceeded ${MAX_OUTPUT_BYTES}B`);
    assertNoAbsolutePathsLeaked(bulkyCli.stdout, sb.base);

    const parsedBulky = JSON.parse(bulkyCli.stdout);
    assert.equal(parsedBulky.ok, true);
    assert.equal(parsedBulky.truncated, true);
    assert.equal(parsedBulky.summary.total, 64);
    assert.equal(parsedBulky.artifactPath, '.local/caiq-full.json');

    const exportedFull = JSON.parse(fs.readFileSync(path.join(sb.cwd, '.local/caiq-full.json'), 'utf8'));
    assert.equal(exportedFull.answers.length, 64);

    // 4. Direct dataset query & enforceDatasetOutputBudget multi-byte UTF-8 convergence check
    const bulkyQuery = datasets.queryQuestionnaireBank({
      datasetsDir: bulkyMirror,
      framework: 'csa-caiq',
      limit: 50,
    });
    assert.equal(bulkyQuery.ok, true);
    assert.ok(Buffer.byteLength(JSON.stringify(bulkyQuery), 'utf8') <= MAX_OUTPUT_BYTES);

    const emojiPayload = {
      ok: true,
      datasetId: 'compliance-rubrics',
      status: 'verified',
      source: 'crew-offline-dataset',
      totalMatches: 50,
      returnedCount: 50,
      results: Array.from({ length: 50 }, (_, i) => ({
        controlId: `CTRL-${i}`,
        title: `Audit 🛡️🔒✅ ${'émoji-🚀-'.repeat(40)}`,
      })),
    };
    const budgeted = datasets.enforceDatasetOutputBudget(emojiPayload, { maxBytes: MAX_OUTPUT_BYTES });
    assert.ok(budgeted.bytes <= MAX_OUTPUT_BYTES);
    assert.equal(budgeted.truncated, true);
    assert.doesNotThrow(() => JSON.parse(budgeted.json));
  });
});

// ============================================================================
// Suite 7: Verifier Hardening Regressions (SQL guard, manifest pinning, globs,
//          export-proposal fail-closed, --out protected stores & path redaction)
// ============================================================================

describe('Suite 7 — Verifier Hardening Regressions', () => {
  it('blocks double-quoted, dollar-quoted, escape-string, local-file-reader, metadata, env, and concatenated-URL DuckDB bypasses', () => {
    const bypassPayloads = [
      'SELECT 1 AS "\'"; SET autoinstall_known_extensions=true; INSTALL httpfs; LOAD httpfs; SELECT 1 AS "\'"',
      "SELECT $$'$$; SET autoinstall_known_extensions=true; INSTALL httpfs; LOAD httpfs; SELECT $$'$$",
      "SELECT $tag$'$tag$; INSTALL httpfs; SELECT $tag$'$tag$",
      "SELECT E'\\''; INSTALL httpfs; SELECT '",
      'SELECT * FROM "read_text"(\'/etc/passwd\')',
      'SELECT * FROM "INSTALL"(\'httpfs\')',
      "SELECT * FROM read_text('/etc/passwd')",
      "SELECT * FROM read_blob('/etc/passwd')",
      "SELECT * FROM read_csv('/etc/passwd')",
      "SELECT * FROM read_csv_auto('/etc/passwd')",
      "SELECT * FROM glob('/etc/*')",
      'SELECT * FROM duckdb_extensions()',
      'SELECT * FROM duckdb_secrets()',
      'SELECT * FROM duckdb_settings()',
      "SELECT getenv('OPENAI_API_KEY')",
      "SELECT current_setting('allow_unsigned_extensions')",
      "SELECT * FROM read_parquet('https:' || '//evil.example/a.parquet')",
      "SELECT * FROM read_parquet(concat('https://', 'evil.example/a.parquet'))",
      "SELECT * FROM read_parquet('s3a://bucket/secret.parquet')",
      "SELECT * FROM read_parquet('file:///etc/passwd')",
      "SELECT * FROM read_parquet('/safe/dir/*.parquet')",
      "SELECT * FROM read_json_auto('/safe/dir/data?.jsonl')",
      "SELECT * FROM '/etc/passwd'",
      "SELECT * FROM '/etc/*.conf'",
      "SELECT * FROM parquet_scan('/etc/*.parquet')",
      'SELECT * FROM pragma_database_list()',
      'SELECT * FROM pragma_user_agent()',
      "SELECT * FROM read_parquet('https:'\n'//evil.example/a.parquet')",
      "SELECT * FROM 'https:'\n'//evil.example/a.parquet'",
      "SELECT * FROM st_read('/etc/passwd')",
    ];

    let spawnCalls = 0;
    const mockExecFileSync = () => {
      spawnCalls += 1;
      return '[]';
    };

    for (const sql of bypassPayloads) {
      const checkEnclave = datasets.validateDuckDbSql(sql, { enclave: true });
      assert.equal(checkEnclave.ok, false, `Enclave guard must reject: ${sql}`);
      assert.equal(checkEnclave.status, 'enclave_violation', `Expected enclave_violation for: ${sql}`);

      const checkStandard = datasets.validateDuckDbSql(sql, { enclave: false });
      assert.equal(checkStandard.ok, false, `Standard guard must reject: ${sql}`);

      const runRes = datasets.runDuckDbReadOnlyQuery(sql, {
        enclave: true,
        findBinary: () => '/usr/local/bin/duckdb',
        execFileSync: mockExecFileSync,
      });
      assert.equal(runRes.ok, false);
    }

    assert.equal(spawnCalls, 0, 'Bypass payloads must never spawn duckdb');
  });

  it('prevents unpinned manifest.json override, conflicting checksums, empty manifestSha256, and glob bundle filenames', (t) => {
    const sb = makeSandbox(t);

    // 1. Direct-pinned current.json ignores unreferenced attacker manifest.json and still rejects tampered data
    const directMirror = path.join(sb.base, 'direct-pin-mirror');
    const seeded = seedDatasetBundle(directMirror, 'compliance-rubrics', {
      version: 'v1',
      dataFile: 'data.jsonl',
      useManifest: false,
      records: [{ controlId: 'SOC2-CC6.1', framework: 'soc2', title: 'Trusted' }],
    });
    fs.writeFileSync(seeded.dataAbsPath, '{"controlId":"EVIL","framework":"soc2","title":"Tampered"}\n', 'utf8');
    const tamperedHash = sha256File(seeded.dataAbsPath);
    // Attacker drops unpinned manifest.json matching tampered file
    writeJson(seeded.versionDir, 'manifest.json', {
      datasetId: 'compliance-rubrics',
      version: 'v1',
      files: [{ path: 'data.jsonl', sha256: tamperedHash }],
    });
    const overrideRes = datasets.resolveDatasetBundle('compliance-rubrics', { datasetsDir: directMirror });
    assert.equal(overrideRes.ok, false);
    assert.equal(overrideRes.status, 'corrupt_checksum');
    assert.equal(overrideRes.errorCode, 'CHECKSUM_MISMATCH');

    // 2. Conflicting SHA-256 between current.json and explicitly referenced manifest.json fails closed
    const conflictMirror = path.join(sb.base, 'conflict-pin-mirror');
    const conflictSeeded = seedDatasetBundle(conflictMirror, 'compliance-rubrics', {
      version: 'v1',
      dataFile: 'data.jsonl',
      useManifest: true,
      pinManifestSha256: false,
      extraCurrent: { file: 'data.jsonl', sha256: 'a'.repeat(64) },
      records: [{ controlId: 'SOC2-CC6.1', framework: 'soc2', title: 'Trusted' }],
    });
    assert.ok(conflictSeeded.manifestAbsPath);
    const conflictRes = datasets.resolveDatasetBundle('compliance-rubrics', { datasetsDir: conflictMirror });
    assert.equal(conflictRes.ok, false);
    assert.equal(conflictRes.status, 'corrupt_checksum');
    assert.equal(conflictRes.errorCode, 'CONFLICTING_CHECKSUM');

    // 3. Explicit empty string or null manifestSha256 fails closed instead of skipping verification
    for (const badManifestPin of ['', null, 'not-a-hash']) {
      const badPinMirror = path.join(sb.base, `bad-mpin-${crypto.randomBytes(4).toString('hex')}`);
      seedDatasetBundle(badPinMirror, 'compliance-rubrics', {
        version: 'v1',
        useManifest: true,
        pinManifestSha256: false,
        extraCurrent: { manifestSha256: badManifestPin },
        records: [{ controlId: 'SOC2-CC6.1', framework: 'soc2', title: 'Test' }],
      });
      const badPinRes = datasets.resolveDatasetBundle('compliance-rubrics', { datasetsDir: badPinMirror });
      assert.equal(badPinRes.ok, false, `Must reject manifestSha256=${JSON.stringify(badManifestPin)}`);
      assert.equal(badPinRes.status, 'invalid_manifest');
      assert.equal(badPinRes.errorCode, 'INVALID_MANIFEST_SHA256');
    }

    // 4. Glob metacharacters in pinned bundle filenames are rejected fail-closed
    for (const globName of ['*.parquet', 'data?.jsonl', 'part[0].jsonl']) {
      const check = datasets.validateRelativeBundlePath(globName);
      assert.equal(check.ok, false, `Must reject glob filename "${globName}"`);
      assert.equal(check.status, 'security_error');
      assert.equal(check.errorCode, 'UNSAFE_BUNDLE_PATH');
    }
  });

  it('fails closed in export-proposal on tampered datasets, protects --out stores, scrubs error paths, and allowlists child env', (t) => {
    const sb = makeSandbox(t);
    seedVerifiedWorkspace(sb.cwd);
    const seeded = seedAllThreeMirrors(sb.datasetsRoot);

    // 1. Tamper naics-sic-firmographics -> export-proposal MUST fail closed and write no artifact
    fs.appendFileSync(seeded.firmographics.dataAbsPath, '{"naics":"999999","title":"Tampered"}\n', 'utf8');
    const propOutRel = '.local/tampered-proposal.md';
    const propCli = runCli(
      [
        'export-proposal',
        '--input-json',
        JSON.stringify({ accountSlug: 'aerospace-corp', naics: '336414' }),
        '--out',
        propOutRel,
        '--json',
      ],
      { cwd: sb.cwd, env: sb.env }
    );
    assert.notEqual(propCli.status, 0);
    const parsedProp = JSON.parse(propCli.stdout);
    assert.equal(parsedProp.ok, false);
    assert.equal(parsedProp.command, 'export-proposal');
    assert.equal(parsedProp.status, 'corrupt_checksum');
    assert.equal(fs.existsSync(path.join(sb.cwd, propOutRel)), false, 'Failed export-proposal must not write artifact');

    // 2. datasets query --out rejects protected Crew stores & symlinks without mutating them
    const protectedBefore = fs.readFileSync(path.join(sb.cwd, '.redline.json'), 'utf8');
    for (const forbiddenOut of ['.dealmaker.json', '.redline.json', '.git/config', '../outside/leak.json']) {
      const outCli = runCli(
        [
          'datasets',
          'query',
          '--dataset',
          'compliance-rubrics',
          '--out',
          forbiddenOut,
          '--json',
        ],
        { cwd: sb.cwd, env: sb.env }
      );
      assert.notEqual(outCli.status, 0, `datasets --out must block "${forbiddenOut}"`);
    }
    assert.equal(fs.readFileSync(path.join(sb.cwd, '.redline.json'), 'utf8'), protectedBefore);

    // 3. Symlinked --out target rejected by datasets query
    const symlinkOut = path.join(sb.cwd, '.local', 'symlink-out.json');
    fs.mkdirSync(path.dirname(symlinkOut), { recursive: true });
    fs.symlinkSync(path.join(sb.outsideDir, 'escaped.json'), symlinkOut);
    const symOutCli = runCli(
      ['datasets', 'query', '--dataset', 'compliance-rubrics', '--out', '.local/symlink-out.json', '--json'],
      { cwd: sb.cwd, env: sb.env }
    );
    assert.notEqual(symOutCli.status, 0);

    // 4. Local absolute path redaction in buildErrorEnvelope (datasetId) & DuckDB error messages
    const syntheticUserRoot = ['', 'Users', 'alice'].join('/');
    const syntheticUserBundle = `${syntheticUserRoot}/secret/bundle`;
    const syntheticOptDuckdb = ['', 'opt', 'homebrew', 'bin', 'duckdb'].join('/');
    const syntheticWinPath = ['C:', 'corp', 'data.parquet'].join('\\');

    const badIdQuery = datasets.queryDataset(syntheticUserBundle, { env: sb.env });
    assert.equal(badIdQuery.ok, false);
    assert.equal(JSON.stringify(badIdQuery).includes(syntheticUserRoot), false);

    const badIdStatus = datasets.getDatasetStatus({ dataset: syntheticUserBundle, env: sb.env });
    assert.equal(badIdStatus.ok, false);
    assert.equal(JSON.stringify(badIdStatus).includes(syntheticUserRoot), false);

    const badIdCli = runCli(['datasets', 'query', '--dataset', syntheticUserBundle, '--json'], {
      cwd: sb.cwd,
      env: sb.env,
    });
    assert.notEqual(badIdCli.status, 0);
    assert.equal(badIdCli.stdout.includes(syntheticUserRoot), false);

    const duckErr = datasets.runDuckDbReadOnlyQuery("SELECT * FROM read_json_auto('/safe/data.jsonl')", {
      findBinary: () => syntheticOptDuckdb,
      execFileSync: () => {
        throw new Error(`Failed to exec ${syntheticOptDuckdb} on /etc/passwd and ${syntheticWinPath}`);
      },
    });
    assert.equal(duckErr.ok, false);
    assert.equal(duckErr.error.includes(syntheticOptDuckdb), false);
    assert.equal(duckErr.error.includes('/etc/passwd'), false);
    assert.equal(duckErr.error.includes(syntheticWinPath), false);

    // 5. scrubChildEnv strips arbitrary secrets even when enclave: false
    const cleanNonEnclave = datasets.scrubChildEnv(
      {
        PATH: '/usr/bin',
        OPENAI_API_KEY: 'sk-secret',
        AWS_SECRET_ACCESS_KEY: 'aws-secret',
        HTTP_PROXY: 'http://proxy.internal:8080',
        DATABASE_URL: 'postgres://user:pass@host/db',
      },
      { enclave: false }
    );
    assert.equal(cleanNonEnclave.PATH, '/usr/bin');
    assert.equal(cleanNonEnclave.DUCKDB_AGENT_MODE, '0');
    assert.equal('OPENAI_API_KEY' in cleanNonEnclave, false);
    assert.equal('AWS_SECRET_ACCESS_KEY' in cleanNonEnclave, false);
    assert.equal('HTTP_PROXY' in cleanNonEnclave, false);
    assert.equal('DATABASE_URL' in cleanNonEnclave, false);
  });
});
