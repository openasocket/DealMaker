'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const {
  PLUGIN_ID,
  DEFAULT_INTERVAL_HOURS,
  MIN_INTERVAL_HOURS,
  MAX_INTERVAL_HOURS,
  LOCK_STALE_MS,
  MAX_AUTO_UPDATE_CLI_BYTES,
  HARDENED_GIT_FLAGS,
  GITHUB_LATEST_RELEASE_URL,
  REPO_GIT_URL,
  scrubChildEnv,
  resolveAutoUpdatePaths,
  normalizeSemver,
  compareSemver,
  parseIntervalHours,
  isRunningInCliHarness,
  shouldDeferToFlashMob,
  readAutoUpdateState,
  writeAutoUpdateState,
  updateAutoUpdateConfig,
  isUpdateCheckDue,
  tryAcquireUpdateLock,
  fetchJsonHttps,
  fetchLatestReleaseVersion,
  applyDealMakerUpdate,
  checkAndMaybeAutoUpdate,
  maybeSpawnBackgroundUpdateCheck,
  getAutoUpdateStatusSummary,
  runAutoUpdateCli,
} = require('../lib/auto-update');

const REPO_ROOT = path.resolve(__dirname, '..');

function makeTempDir(prefix = 'dealmaker-auto-upd-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createCleanEnv(cfgDir, extra = {}) {
  const base = { ...process.env };
  for (const key of [
    'NODE_TEST_CONTEXT',
    'VITEST',
    'JEST_WORKER_ID',
    'MOCHA_COLORS',
    'CREW_HARNESS',
    'CREW_APP',
    'CREW_ACTIVE_PERSONA',
    'CREW_ENCLAVE',
    'CREW_NO_NETWORK',
    'CREW_AUTO_UPDATE',
    'CREW_AUTO_UPDATE_PERSONAS',
    'CREW_AUTO_UPDATE_ALLOW_IN_TEST',
    'DEALMAKER_AUTO_UPDATE',
    'DEALMAKER_LEVEL',
    'CLAUDE_PLUGIN_ROOT',
    'CLAUDECODE',
    'CLAUDE_CODE_ENTRYPOINT',
    'CODEX_THREAD_ID',
    'CODEX_SANDBOX',
    'CODEX_CI',
    'ANTIGRAVITY_CLI',
    'AGY_SESSION_ID',
    'ANTIGRAVITY_SESSION_ID',
    'ANTIGRAVITY_CONVERSATION_ID',
    'ANTIGRAVITY_AGENT',
    'AGY_CONFIG_DIR',
    'GROK_SESSION_ID',
    'GROK_HOOK_EVENT',
    'GROK_WORKSPACE_ROOT',
    'GROK_LEADER_SOCKET',
    'CURSOR_PLUGIN_ROOT',
    'CURSOR_AGENT',
    'CURSOR_TRACE_ID',
    'GEMINI_CLI',
    'GEMINI_EXTENSION_DIR',
    'COPILOT_CLI',
    'GITHUB_COPILOT_CLI',
    'OPENCODE',
    'OPENCODE_SESSION_ID',
    'PI_CODING_AGENT',
    'OMP_SESSION_ID',
  ]) {
    delete base[key];
  }
  return { ...base, CREW_CONFIG_DIR: cfgDir, ...extra };
}

function writeFlashmobPresence(cfgDir, autoUpdatePayload = undefined) {
  const regDir = path.join(cfgDir, 'registry', 'personas');
  fs.mkdirSync(regDir, { recursive: true });
  fs.writeFileSync(
    path.join(regDir, 'flashmob.json'),
    JSON.stringify({ id: 'flashmob', version: '0.8.9' }),
    'utf8'
  );
  if (autoUpdatePayload !== undefined) {
    fs.writeFileSync(
      path.join(cfgDir, 'auto-update.json'),
      JSON.stringify(autoUpdatePayload, null, 2),
      'utf8'
    );
  }
}

describe('DealMaker Solo-Mode Daily Auto-Update (lib/auto-update.js)', () => {
  it('1. enforces 24-hour default cadence, strict semver validation, interval bounds (1..168h), and env kill-switches', () => {
    assert.equal(PLUGIN_ID, 'dealmaker');
    assert.equal(DEFAULT_INTERVAL_HOURS, 24);
    assert.equal(MIN_INTERVAL_HOURS, 1);
    assert.equal(MAX_INTERVAL_HOURS, 168);
    assert.equal(GITHUB_LATEST_RELEASE_URL, 'https://api.github.com/repos/openasocket/DealMaker/releases/latest');
    assert.equal(REPO_GIT_URL, 'https://github.com/openasocket/DealMaker.git');

    assert.equal(normalizeSemver('v0.2.4'), '0.2.4');
    assert.equal(normalizeSemver('0.2.3'), '0.2.3');
    assert.equal(normalizeSemver('not-a-version'), null);
    assert.equal(normalizeSemver('0.2.4; rm -rf /'), null);
    assert.equal(normalizeSemver('../0.2.4'), null);

    assert.equal(compareSemver('0.2.4', '0.2.3'), 1);
    assert.equal(compareSemver('0.2.3', '0.2.3'), 0);
    assert.equal(compareSemver('0.2.2', '0.2.3'), -1);
    assert.equal(compareSemver('1.0.0', '0.99.99'), 1);
    assert.equal(compareSemver('0.2.4', '0.2.4-rc.1'), 1);

    assert.equal(parseIntervalHours(undefined), 24);
    assert.equal(parseIntervalHours(1), 1);
    assert.equal(parseIntervalHours(24), 24);
    assert.equal(parseIntervalHours(168), 168);
    assert.throws(() => parseIntervalHours(0), /Invalid auto-update interval/i);
    assert.throws(() => parseIntervalHours(169), /Invalid auto-update interval/i);
    assert.throws(() => parseIntervalHours(1.5), /Invalid auto-update interval/i);
    assert.throws(() => parseIntervalHours('abc'), /Invalid auto-update interval/i);

    const baseMs = Date.parse('2026-12-12T00:00:00.000Z');
    const dayMs = 24 * 60 * 60 * 1000;

    // Never checked -> due immediately
    assert.equal(isUpdateCheckDue({ enabled: true, intervalHours: 24, lastCheckedAt: null }, baseMs).due, true);

    // Checked 23h 59m ago -> NOT due
    const notDue = isUpdateCheckDue(
      { enabled: true, intervalHours: 24, lastCheckedAt: new Date(baseMs).toISOString() },
      baseMs + dayMs - 60_000
    );
    assert.equal(notDue.due, false);
    assert.equal(notDue.reason, 'not_due');

    // Checked 24h 00m ago -> DUE
    const dueNow = isUpdateCheckDue(
      { enabled: true, intervalHours: 24, lastCheckedAt: new Date(baseMs).toISOString() },
      baseMs + dayMs
    );
    assert.equal(dueNow.due, true);
    assert.equal(dueNow.reason, 'interval_elapsed');

    // Disabled -> NEVER due
    assert.equal(
      isUpdateCheckDue({ enabled: false, intervalHours: 24, lastCheckedAt: null }, baseMs).due,
      false
    );

    // Env kill-switches disable even when persisted state says enabled: true
    const tmp = makeTempDir('dm-upd-kill-');
    try {
      const cfgDir = path.join(tmp, 'crew-cfg');
      const env = createCleanEnv(cfgDir);
      writeAutoUpdateState({ enabled: true, intervalHours: 24 }, { env });
      assert.equal(readAutoUpdateState({ env }).enabled, true);
      assert.equal(readAutoUpdateState({ env: { ...env, CREW_AUTO_UPDATE: '0' } }).enabled, false);
      assert.equal(readAutoUpdateState({ env: { ...env, DEALMAKER_AUTO_UPDATE: 'false' } }).enabled, false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('2. defers to CrewFlashMob (deferred_to_flashmob) when installed with active persona updates, and resumes solo updates if CrewFlashMob disables them', async () => {
    const tmp = makeTempDir('dm-upd-defer-');
    const cfgDir = path.join(tmp, 'crew-cfg');
    const fakeRoot = path.join(tmp, 'fake-pkg');
    fs.mkdirSync(fakeRoot, { recursive: true });
    fs.writeFileSync(path.join(fakeRoot, 'package.json'), JSON.stringify({ name: 'dealmaker', version: '0.2.3' }), 'utf8');

    try {
      const claudeEnv = createCleanEnv(cfgDir, { CLAUDECODE: '1' });

      // (a) No flashmob.json -> solo mode active (does NOT defer)
      assert.equal(shouldDeferToFlashMob(claudeEnv).defer, false);

      // (b) flashmob.json exists without auto-update.json (CrewFlashMob defaults: enabled=true, updatePersonas=true) -> DEFERS
      writeFlashmobPresence(cfgDir);
      assert.equal(shouldDeferToFlashMob(claudeEnv).defer, true);

      const deferCheck = await checkAndMaybeAutoUpdate({
        env: claudeEnv,
        rootDir: fakeRoot,
        force: true,
        fetchLatest: async () => {
          throw new Error('fetchLatest MUST NOT be called when deferred to CrewFlashMob');
        },
        applyUpdate: async () => {
          throw new Error('applyUpdate MUST NOT be called when deferred to CrewFlashMob');
        },
      });
      assert.equal(deferCheck.ok, true);
      assert.equal(deferCheck.checked, false);
      assert.equal(deferCheck.updated, false);
      assert.equal(deferCheck.deferred, true);
      assert.equal(deferCheck.status, 'deferred_to_flashmob');

      const deferSpawn = maybeSpawnBackgroundUpdateCheck({
        env: claudeEnv,
        rootDir: fakeRoot,
        allowInTest: true,
        spawn: () => {
          throw new Error('spawn MUST NOT be called when deferred to CrewFlashMob');
        },
      });
      assert.equal(deferSpawn.spawned, false);
      assert.equal(deferSpawn.reason, 'deferred_to_flashmob');

      const summaryDeferred = getAutoUpdateStatusSummary({ env: claudeEnv, rootDir: fakeRoot });
      assert.equal(summaryDeferred.deferredToFlashMob, true);
      assert.equal(summaryDeferred.status, 'deferred_to_flashmob');
      assert.equal(summaryDeferred.checkDue, false);

      // (c) flashmob.json exists AND auto-update.json has updatePersonas: false -> does NOT defer
      writeFlashmobPresence(cfgDir, { enabled: true, updatePersonas: false, intervalHours: 8 });
      assert.equal(shouldDeferToFlashMob(claudeEnv).defer, false);
      assert.equal(shouldDeferToFlashMob(claudeEnv).reason, 'flashmob_personas_disabled');

      let fetchCalls = 0;
      const soloWhenFmPersonasOff = await checkAndMaybeAutoUpdate({
        env: claudeEnv,
        rootDir: fakeRoot,
        nowMs: Date.parse('2026-12-12T10:00:00.000Z'),
        fetchLatest: async () => {
          fetchCalls += 1;
          return { ok: true, version: '0.2.3', source: 'mock' };
        },
      });
      assert.equal(soloWhenFmPersonasOff.status, 'up_to_date');
      assert.equal(fetchCalls, 1);

      // (d) flashmob.json exists AND auto-update.json has enabled: false -> does NOT defer
      writeFlashmobPresence(cfgDir, { enabled: false, updatePersonas: true, intervalHours: 8 });
      assert.equal(shouldDeferToFlashMob(claudeEnv).defer, false);
      assert.equal(shouldDeferToFlashMob(claudeEnv).reason, 'flashmob_auto_update_disabled');

      // (e) flashmob.json exists AND auto-update.json has enabled: true, updatePersonas: true -> DEFERS again
      writeFlashmobPresence(cfgDir, { enabled: true, updatePersonas: true, intervalHours: 8 });
      assert.equal(shouldDeferToFlashMob(claudeEnv).defer, true);

      // (f) CREW_AUTO_UPDATE_PERSONAS=0 overrides CrewFlashMob persona updates -> does NOT defer
      assert.equal(
        shouldDeferToFlashMob({ ...claudeEnv, CREW_AUTO_UPDATE_PERSONAS: '0' }).defer,
        false
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('3. persists state atomically at $CREW_CONFIG_DIR/auto-update/dealmaker.json (0o600, symlink fail-closed) and enforces exclusive wx lockfile with 5m stale guard', async () => {
    const tmp = makeTempDir('dm-upd-atomic-');
    const cfgDir = path.join(tmp, 'crew-cfg');
    const env = createCleanEnv(cfgDir, { CLAUDECODE: '1' });

    try {
      const paths = resolveAutoUpdatePaths(env);
      assert.equal(paths.statePath, path.join(cfgDir, 'auto-update', 'dealmaker.json'));
      assert.equal(paths.lockPath, path.join(cfgDir, 'auto-update', 'dealmaker.lock'));

      const saved = writeAutoUpdateState(
        {
          enabled: true,
          intervalHours: 24,
          latestVersion: '0.2.4',
          lastCheckStatus: 'up_to_date',
          lastCheckedAt: '2026-12-12T00:00:00.000Z',
        },
        { env }
      );
      assert.equal(saved.intervalHours, 24);
      assert.equal(fs.existsSync(paths.statePath), true);
      if (process.platform !== 'win32') {
        const mode = fs.lstatSync(paths.statePath).mode & 0o777;
        assert.equal(mode, 0o600, `Expected 0o600 mode on dealmaker.json, got 0o${mode.toString(8)}`);
      }

      // Exclusive lockfile acquisition & contention
      const t0 = Date.now();
      const release1 = tryAcquireUpdateLock(paths.lockPath, cfgDir, t0);
      assert.equal(typeof release1, 'function');

      // Second acquire within 5 minutes MUST fail (return null)
      const release2 = tryAcquireUpdateLock(paths.lockPath, cfgDir, t0 + LOCK_STALE_MS - 10_000);
      assert.equal(release2, null);

      // After 5 minutes (stale lock) -> recovers & acquires cleanly
      const stalePast = new Date(t0 - LOCK_STALE_MS - 5000);
      fs.utimesSync(paths.lockPath, stalePast, stalePast);
      const release3 = tryAcquireUpdateLock(paths.lockPath, cfgDir, t0);
      assert.equal(typeof release3, 'function');
      release3();
      assert.equal(fs.existsSync(paths.lockPath), false);

      // Symlink fail-closed on dealmaker.json and dealmaker.lock
      const outsideTarget = path.join(tmp, 'outside-secret.json');
      fs.writeFileSync(outsideTarget, JSON.stringify({ enabled: false, intervalHours: 1 }), 'utf8');
      fs.unlinkSync(paths.statePath);
      fs.symlinkSync(outsideTarget, paths.statePath);

      assert.throws(
        () => writeAutoUpdateState({ enabled: true, intervalHours: 24 }, { env }),
        /symlink/i
      );
      // Reading a symlinked state file fails safe to defaults (never follows symlink)
      const readFromSymlink = readAutoUpdateState({ env });
      assert.equal(readFromSymlink.enabled, true);
      assert.equal(readFromSymlink.intervalHours, 24);

      fs.symlinkSync(outsideTarget, paths.lockPath);
      const symlinkLock = tryAcquireUpdateLock(paths.lockPath, cfgDir, t0);
      assert.equal(symlinkLock, null);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('4. enforces 24h cadence, Crew Desktop (CREW_APP=1), enclave/no-network, and non-CLI guards end-to-end', async () => {
    const tmp = makeTempDir('dm-upd-guards-');
    const cfgDir = path.join(tmp, 'crew-cfg');
    const fakeRoot = path.join(tmp, 'fake-pkg');
    fs.mkdirSync(fakeRoot, { recursive: true });
    fs.writeFileSync(path.join(fakeRoot, 'package.json'), JSON.stringify({ name: 'dealmaker', version: '0.2.3' }), 'utf8');

    try {
      const t0 = Date.parse('2026-12-12T00:00:00.000Z');
      let applyCalls = 0;

      // (a) Crew Desktop (`CREW_APP=1`, even if CLAUDECODE=1 is also present) -> NEVER auto-applies
      const desktopEnv = createCleanEnv(cfgDir, { CREW_APP: '1', CLAUDECODE: '1' });
      assert.equal(isRunningInCliHarness(desktopEnv).isCliHarness, false);
      assert.equal(isRunningInCliHarness(desktopEnv, 'claude').isCliHarness, false);
      const desktopRes = await checkAndMaybeAutoUpdate({
        env: desktopEnv,
        rootDir: fakeRoot,
        nowMs: t0,
        fetchLatest: async () => ({ ok: true, version: '0.2.4', source: 'mock' }),
        applyUpdate: async () => {
          applyCalls += 1;
          return { ok: true, installedVersion: '0.2.4' };
        },
      });
      assert.equal(desktopRes.ok, true);
      assert.equal(desktopRes.checked, true);
      assert.equal(desktopRes.updated, false);
      assert.equal(desktopRes.updateAvailable, true);
      assert.equal(desktopRes.status, 'skipped_non_cli');
      assert.equal(applyCalls, 0);

      // (b) 12 hours later in Claude CLI -> throttled (< 24h cadence)
      let fetchCalls = 0;
      const claudeEnv = createCleanEnv(cfgDir, { CLAUDECODE: '1' });
      const tooSoon = await checkAndMaybeAutoUpdate({
        env: claudeEnv,
        rootDir: fakeRoot,
        nowMs: t0 + 12 * 60 * 60 * 1000,
        fetchLatest: async () => {
          fetchCalls += 1;
          return { ok: true, version: '0.2.4', source: 'mock' };
        },
      });
      assert.equal(tooSoon.checked, false);
      assert.equal(tooSoon.reason, 'not_due');
      assert.equal(fetchCalls, 0);

      // (c) 24 hours later in Claude CLI -> DUE -> applies automatically!
      const updated = await checkAndMaybeAutoUpdate({
        env: claudeEnv,
        rootDir: fakeRoot,
        nowMs: t0 + 24 * 60 * 60 * 1000,
        fetchLatest: async () => {
          fetchCalls += 1;
          return { ok: true, version: '0.2.4', source: 'mock' };
        },
        applyUpdate: async ({ latestVersion, harness }) => {
          applyCalls += 1;
          assert.equal(latestVersion, '0.2.4');
          assert.equal(harness, 'claude');
          return { ok: true, method: 'mock-install', installedVersion: '0.2.4' };
        },
      });
      assert.equal(updated.ok, true);
      assert.equal(updated.updated, true);
      assert.equal(updated.status, 'updated');
      assert.equal(updated.previousVersion, '0.2.3');
      assert.equal(updated.installedVersion, '0.2.4');
      assert.equal(fetchCalls, 1);
      assert.equal(applyCalls, 1);

      // (d) Enclave & CREW_NO_NETWORK hard-block all network calls even with force: true
      for (const blockVar of [{ CREW_ENCLAVE: '1' }, { CREW_NO_NETWORK: '1' }]) {
        const res = await checkAndMaybeAutoUpdate({
          env: createCleanEnv(cfgDir, { CLAUDECODE: '1', ...blockVar }),
          rootDir: fakeRoot,
          nowMs: t0 + 72 * 60 * 60 * 1000,
          force: true,
          fetchLatest: async () => {
            throw new Error('fetchLatest MUST NOT run under enclave/no-network');
          },
        });
        assert.equal(res.checked, false);
        assert.equal(res.status, 'skipped_enclave');
      }

      // (e) Disabled via user config -> skips without network
      updateAutoUpdateConfig({ enabled: false }, { env: claudeEnv, rootDir: fakeRoot });
      const disabledRes = await checkAndMaybeAutoUpdate({
        env: claudeEnv,
        rootDir: fakeRoot,
        nowMs: t0 + 72 * 60 * 60 * 1000,
        fetchLatest: async () => {
          throw new Error('fetchLatest MUST NOT run when disabled');
        },
      });
      assert.equal(disabledRes.checked, false);
      assert.equal(disabledRes.status, 'skipped_disabled');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('5. protects dirty local git worktrees (update_available), rejects non-HTTPS URLs, and verifies standalone hardened shallow-clone + manifest version check', async () => {
    const tmp = makeTempDir('dm-upd-git-');
    const cfgDir = path.join(tmp, 'crew-cfg');
    const repo = path.join(tmp, 'repo');
    const standaloneRoot = path.join(tmp, 'standalone-plugin');
    const env = createCleanEnv(cfgDir, { CODEX_THREAD_ID: 'thr-1' });

    try {
      // (a) HTTPS-only enforcement
      await assert.rejects(
        () => fetchJsonHttps('http://api.github.com/repos/openasocket/DealMaker/releases/latest'),
        /Refusing non-HTTPS/i
      );

      // (b) Strict semver tag check on release metadata (zero live network via mocked fetchJson)
      const validRel = await fetchLatestReleaseVersion({
        installedVersion: '0.2.3',
        disableGitFallback: true,
        fetchJson: async (url) => {
          assert.equal(url, GITHUB_LATEST_RELEASE_URL);
          return { tag_name: 'v0.2.4' };
        },
      });
      assert.equal(validRel.ok, true);
      assert.equal(validRel.version, '0.2.4');

      const badTagRel = await fetchLatestReleaseVersion({
        installedVersion: '0.2.3',
        disableGitFallback: true,
        fetchJson: async () => ({ tag_name: 'v0.2.4;evil' }),
      });
      assert.equal(badTagRel.ok, false);
      assert.equal(badTagRel.version, null);

      // (c) Dirty local git worktree MUST NOT be overwritten -> reports update_available
      fs.mkdirSync(repo, { recursive: true });
      execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo, stdio: 'ignore' });
      execFileSync('git', ['remote', 'add', 'origin', REPO_GIT_URL], { cwd: repo, stdio: 'ignore' });
      fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ name: 'dealmaker', version: '0.2.3' }), 'utf8');
      execFileSync('git', ['add', 'package.json'], { cwd: repo, stdio: 'ignore' });
      execFileSync('git', ['commit', '-m', 'init'], { cwd: repo, stdio: 'ignore' });
      fs.writeFileSync(path.join(repo, 'wip.txt'), 'uncommitted work\n', 'utf8');

      const dirtyApply = applyDealMakerUpdate({ latestVersion: '0.2.4', rootDir: repo, env });
      assert.equal(dirtyApply.ok, false);
      assert.equal(dirtyApply.skippedDirtyWorktree, true);
      assert.match(dirtyApply.error, /uncommitted changes/i);

      const dirtyCheck = await checkAndMaybeAutoUpdate({
        env,
        rootDir: repo,
        force: true,
        fetchLatest: async () => ({ ok: true, version: '0.2.4', source: 'mock' }),
      });
      assert.equal(dirtyCheck.ok, true);
      assert.equal(dirtyCheck.updated, false);
      assert.equal(dirtyCheck.updateAvailable, true);
      assert.equal(dirtyCheck.status, 'update_available');
      assert.equal(fs.readFileSync(path.join(repo, 'wip.txt'), 'utf8'), 'uncommitted work\n');

      // (d) Standalone install: hardened shallow-clone + manifest version verification + harness sync
      fs.mkdirSync(standaloneRoot, { recursive: true });
      fs.writeFileSync(path.join(standaloneRoot, 'package.json'), JSON.stringify({ name: 'dealmaker', version: '0.2.3' }), 'utf8');

      // Hardened git flags verification
      assert.ok(HARDENED_GIT_FLAGS.includes('core.hooksPath=/dev/null'));
      assert.ok(HARDENED_GIT_FLAGS.includes('core.symlinks=false'));
      assert.ok(HARDENED_GIT_FLAGS.includes('protocol.file.allow=never'));

      const scrubbed = scrubChildEnv({
        PATH: '/usr/bin',
        NODE_OPTIONS: '--require /evil.js',
        GIT_SSH_COMMAND: 'evil',
        LD_PRELOAD: '/evil.so',
        DYLD_INSERT_LIBRARIES: '/evil.dylib',
      });
      assert.equal(scrubbed.NODE_OPTIONS, undefined);
      assert.equal(scrubbed.GIT_SSH_COMMAND, undefined);
      assert.equal(scrubbed.LD_PRELOAD, undefined);
      assert.equal(scrubbed.DYLD_INSERT_LIBRARIES, undefined);
      assert.equal(scrubbed.GIT_TERMINAL_PROMPT, '0');

      // Manifest mismatch MUST abort before running install-all.js
      let installRuns = 0;
      const mismatchRes = applyDealMakerUpdate({
        latestVersion: '0.2.4',
        rootDir: standaloneRoot,
        env,
        runGit: (args) => {
          assert.deepEqual(args.slice(0, 5), ['clone', '--depth', '1', '--branch', 'v0.2.4']);
          const cloneDir = args[6];
          fs.mkdirSync(path.join(cloneDir, 'scripts'), { recursive: true });
          fs.writeFileSync(path.join(cloneDir, 'package.json'), JSON.stringify({ version: '0.2.3' }), 'utf8');
          fs.writeFileSync(path.join(cloneDir, 'scripts', 'install-all.js'), '// stub\n', 'utf8');
          return { ok: true, status: 0, stdout: '', stderr: '' };
        },
        runInstall: () => {
          installRuns += 1;
          return { ok: true, status: 0, stdout: '', stderr: '' };
        },
      });
      assert.equal(mismatchRes.ok, false);
      assert.match(mismatchRes.error, /version mismatch/i);
      assert.equal(installRuns, 0);

      // Matching package.json + crew-persona.json -> runs install-all.js --no-pull cleanly
      const matchRes = applyDealMakerUpdate({
        latestVersion: '0.2.4',
        rootDir: standaloneRoot,
        env,
        runGit: (args) => {
          const cloneDir = args[6];
          fs.mkdirSync(path.join(cloneDir, 'scripts'), { recursive: true });
          fs.writeFileSync(path.join(cloneDir, 'package.json'), JSON.stringify({ version: '0.2.4' }), 'utf8');
          fs.writeFileSync(path.join(cloneDir, 'crew-persona.json'), JSON.stringify({ version: '0.2.4' }), 'utf8');
          fs.writeFileSync(path.join(cloneDir, 'scripts', 'install-all.js'), '// stub\n', 'utf8');
          return { ok: true, status: 0, stdout: '', stderr: '' };
        },
        runInstall: (scriptPath) => {
          installRuns += 1;
          assert.ok(scriptPath.endsWith(path.join('scripts', 'install-all.js')));
          return { ok: true, status: 0, stdout: '', stderr: '' };
        },
      });
      assert.equal(matchRes.ok, true);
      assert.equal(matchRes.method, 'release-clone-install');
      assert.equal(matchRes.installedVersion, '0.2.4');
      assert.equal(installRuns, 1);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('6. spawns detached unref background updater ONLY when due (>=24h), CLI harness, solo, non-test, non-enclave, and wires CLI & SessionStart hook with 0 extra stdout bytes', async () => {
    const tmp = makeTempDir('dm-upd-hook-');
    const cfgDir = path.join(tmp, 'crew-cfg');
    const fakeCwd = path.join(tmp, 'workspace');
    fs.mkdirSync(fakeCwd, { recursive: true });

    try {
      const t0 = Date.parse('2026-12-12T00:00:00.000Z');
      const env = createCleanEnv(cfgDir, { ANTIGRAVITY_CLI: '1' });

      // (a) Test-context guard blocks spawning by default when NODE_TEST_CONTEXT is set
      const blockedTest = maybeSpawnBackgroundUpdateCheck({
        env: { ...env, NODE_TEST_CONTEXT: 'child-v8' },
        nowMs: t0,
        spawn: () => {
          throw new Error('spawn MUST NOT run under NODE_TEST_CONTEXT');
        },
      });
      assert.equal(blockedTest.spawned, false);
      assert.equal(blockedTest.reason, 'test_context');

      // (b) Solo + CLI harness + never checked -> spawns detached unref'd background updater
      const spawned = [];
      let unrefCalled = false;
      const mockSpawn = (cmd, args, opts) => {
        spawned.push({ cmd, args, opts });
        return {
          unref() {
            unrefCalled = true;
          },
        };
      };

      const first = maybeSpawnBackgroundUpdateCheck({
        env,
        nowMs: t0,
        allowInTest: true,
        spawn: mockSpawn,
      });
      assert.equal(first.spawned, true);
      assert.equal(first.harness, 'antigravity');
      assert.equal(unrefCalled, true);
      assert.equal(spawned.length, 1);
      assert.deepEqual(spawned[0].args.slice(-4), ['check', '--background', '--harness', 'antigravity']);
      assert.equal(spawned[0].opts.detached, true);
      assert.equal(spawned[0].opts.stdio, 'ignore');
      assert.equal(spawned[0].opts.shell, false);

      // (c) Record check at t0 -> 23h later MUST NOT spawn; 24h later MUST spawn
      writeAutoUpdateState(
        { enabled: true, intervalHours: 24, lastCheckedAt: new Date(t0).toISOString(), lastCheckStatus: 'up_to_date' },
        { env }
      );
      const tooSoon = maybeSpawnBackgroundUpdateCheck({
        env,
        nowMs: t0 + 23 * 60 * 60 * 1000,
        allowInTest: true,
        spawn: mockSpawn,
      });
      assert.equal(tooSoon.spawned, false);
      assert.equal(tooSoon.reason, 'not_due');
      assert.equal(spawned.length, 1);

      const after24h = maybeSpawnBackgroundUpdateCheck({
        env,
        nowMs: t0 + 24 * 60 * 60 * 1000,
        allowInTest: true,
        spawn: mockSpawn,
      });
      assert.equal(after24h.spawned, true);
      assert.equal(spawned.length, 2);

      // (d) Crew Desktop (`CREW_APP=1`) & Enclave (`CREW_ENCLAVE=1`) MUST NOT spawn
      const desktopSpawn = maybeSpawnBackgroundUpdateCheck({
        env: createCleanEnv(cfgDir, { CREW_APP: '1', CLAUDECODE: '1' }),
        nowMs: t0 + 48 * 60 * 60 * 1000,
        allowInTest: true,
        spawn: mockSpawn,
      });
      assert.equal(desktopSpawn.spawned, false);
      assert.equal(desktopSpawn.reason, 'non_cli_harness');

      const enclaveSpawn = maybeSpawnBackgroundUpdateCheck({
        env: createCleanEnv(cfgDir, { CLAUDECODE: '1', CREW_ENCLAVE: '1' }),
        nowMs: t0 + 48 * 60 * 60 * 1000,
        allowInTest: true,
        spawn: mockSpawn,
      });
      assert.equal(enclaveSpawn.spawned, false);
      assert.equal(enclaveSpawn.reason, 'enclave');

      // (e) CLI status / config / background check (bounded <= 8 KiB JSON, 0 bytes on --background)
      const stRes = await runAutoUpdateCli(['status', '--json'], { env });
      assert.equal(stRes.ok, true);
      assert.ok(Buffer.byteLength(stRes.stdout, 'utf8') <= MAX_AUTO_UPDATE_CLI_BYTES);
      const stJson = JSON.parse(stRes.stdout);
      assert.equal(stJson.intervalHours, 24);
      assert.equal(stJson.plugin, 'dealmaker');

      const cfgOff = await runAutoUpdateCli(['config', '--disable', '--json'], { env });
      assert.equal(JSON.parse(cfgOff.stdout).enabled, false);
      const cfg12 = await runAutoUpdateCli(['config', '--enable', '--interval-hours', '12', '--json'], { env });
      assert.equal(JSON.parse(cfg12.stdout).intervalHours, 12);
      await assert.rejects(() => runAutoUpdateCli(['config', '--enable', '--disable'], { env }), /at most one/i);

      const bgRes = await runAutoUpdateCli(['check', '--background', '--harness', 'claude'], {
        env,
        fetchLatest: async () => ({ ok: true, version: '0.2.3', source: 'mock' }),
      });
      assert.equal(bgRes.ok, true);
      assert.equal(bgRes.stdout, '');

      // (f) Live SessionStart hook emits strictly 0 stdout & 0 stderr bytes in standby
      const sessionStartSrc = fs.readFileSync(path.join(REPO_ROOT, 'hooks', 'session-start.js'), 'utf8');
      assert.ok(
        sessionStartSrc.includes('maybeSpawnBackgroundUpdateCheck'),
        'hooks/session-start.js must wire maybeSpawnBackgroundUpdateCheck'
      );
      const hookEnv = {
        ...createCleanEnv(cfgDir, {
          HOME: tmp,
          CLAUDECODE: '1',
          DEALMAKER_STATE_DIR: path.join(tmp, 'state'),
          NODE_TEST_CONTEXT: 'child-v8',
        }),
      };
      const hookRes = spawnSync(
        process.execPath,
        [path.join(REPO_ROOT, 'hooks', 'session-start.js')],
        {
          input: JSON.stringify({ session_id: 'auto-upd-hook-01', cwd: fakeCwd, source: 'startup' }),
          encoding: 'utf8',
          env: hookEnv,
          shell: false,
          timeout: 10000,
        }
      );
      assert.equal(hookRes.status, 0, `session-start.js failed: ${hookRes.stderr}`);
      assert.equal(hookRes.stdout, '', 'session-start.js must emit 0 stdout bytes on standby');
      assert.equal(hookRes.stderr, '', 'session-start.js must emit 0 stderr bytes on standby');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
