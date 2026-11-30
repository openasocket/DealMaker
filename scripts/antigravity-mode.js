'use strict';

// Reversible Antigravity CLI 1x skills vs 4x custom-agents mode helper.
// Avoids Antigravity CLI >= 1.5.17's 4x custom-agent quota billing multiplier
// (antigravity-cli#1890) by toggling plugin agents/ <-> agents.disabled/
// and managing a fenced 1x delegation rule in ~/.gemini/GEMINI.md.
// Zero external dependencies (Node.js >= 18 built-ins only).

const fs = require('fs');
const path = require('path');

const SKILLS_ALIASES = new Set(['skills', 'skill', '1x', 'off', 'disabled', 'false', '0']);
const AGENTS_ALIASES = new Set(['agents', 'agent', 'custom', '4x', 'on', 'enabled', 'true', '1']);

const RULE_START_MARKER = '<!-- crew-antigravity-1x:start -->';
const RULE_END_MARKER = '<!-- crew-antigravity-1x:end -->';

const ANTIGRAVITY_1X_RULE_BLOCK = [
  RULE_START_MARKER,
  '## Crew Antigravity 1x Skills Mode (Quota-Safe Delegation)',
  '- Never use `define_subagent` or custom plugin agents on Antigravity CLI (triggers 4x quota multiplier in antigravity-cli >= 1.5.17).',
  '- Run specialist workflows inline via `skills/<skill>/SKILL.md`, or delegate via built-in `research` / `self` and read `~/.gemini/config/plugins/<persona>/agents.disabled/<role>.md` or `skills/<skill>/SKILL.md`.',
  '- Reversible anytime: re-run installer with `--antigravity-mode=agents` (or `--antigravity-agents`).',
  RULE_END_MARKER,
].join('\n');

let atomicNonce = 0;

function normalizeAntigravityMode(raw, flagName = '--antigravity-mode', opts = {}) {
  const requireValue = Boolean(opts && opts.requireValue);
  if (raw === undefined || raw === null) {
    if (requireValue) {
      throw new Error(`Invalid ${flagName}: expected skills or agents`);
    }
    return 'skills';
  }

  const normalized = String(raw).trim().toLowerCase();
  if (!normalized) {
    if (requireValue) {
      throw new Error(`Invalid ${flagName}: expected skills or agents`);
    }
    return 'skills';
  }

  if (SKILLS_ALIASES.has(normalized)) return 'skills';
  if (AGENTS_ALIASES.has(normalized)) return 'agents';
  throw new Error(`Invalid ${flagName}: expected skills or agents`);
}

function resolveAntigravityMode(options = {}, env = process.env) {
  const opts = options && typeof options === 'object' ? options : {};
  const sourceEnv = env && typeof env === 'object' ? env : {};

  if (opts.antigravityMode !== undefined && opts.antigravityMode !== null) {
    const rawOpt = String(opts.antigravityMode).trim();
    if (rawOpt !== '') {
      return normalizeAntigravityMode(opts.antigravityMode, '--antigravity-mode', {
        requireValue: true,
      });
    }
  }

  if (sourceEnv.CREW_ANTIGRAVITY_MODE !== undefined && sourceEnv.CREW_ANTIGRAVITY_MODE !== null) {
    const rawEnv = String(sourceEnv.CREW_ANTIGRAVITY_MODE).trim();
    if (rawEnv !== '') {
      return normalizeAntigravityMode(sourceEnv.CREW_ANTIGRAVITY_MODE, 'CREW_ANTIGRAVITY_MODE', {
        requireValue: true,
      });
    }
  }

  return 'skills';
}

function assertDirNotSymlinkIfExists(targetPath, label) {
  let st;
  try {
    st = fs.lstatSync(targetPath);
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
  if (st.isSymbolicLink()) {
    throw new Error(`Refusing symlink for ${label}: ${targetPath}`);
  }
  if (!st.isDirectory()) {
    throw new Error(`Expected directory for ${label}: ${targetPath}`);
  }
  return st;
}

function assertFileNotSymlinkIfExists(targetPath, label) {
  let st;
  try {
    st = fs.lstatSync(targetPath);
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
  if (st.isSymbolicLink()) {
    throw new Error(`Refusing symlink for ${label}: ${targetPath}`);
  }
  if (!st.isFile()) {
    throw new Error(`Expected regular file for ${label}: ${targetPath}`);
  }
  return st;
}

function swapDirectoryContents(pluginDir, srcDir, dstDir, dstAlreadyExists) {
  const tmpDir = path.join(
    pluginDir,
    `.agents-swap.${process.pid}.${Date.now()}-${++atomicNonce}.tmp`
  );
  try {
    fs.cpSync(srcDir, tmpDir, { recursive: true, dereference: false });
    if (dstAlreadyExists) {
      fs.rmSync(dstDir, { recursive: true, force: true });
    }
    fs.renameSync(tmpDir, dstDir);
    fs.rmSync(srcDir, { recursive: true, force: true });
  } catch (err) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    throw err;
  }
}

function applyAntigravityPluginMode(pluginDir, mode = 'skills') {
  const resolvedMode =
    mode === undefined
      ? 'skills'
      : normalizeAntigravityMode(mode, '--antigravity-mode', { requireValue: true });

  const resolvedPluginDir = path.resolve(String(pluginDir || ''));
  const agentsDir = path.join(resolvedPluginDir, 'agents');
  const disabledDir = path.join(resolvedPluginDir, 'agents.disabled');

  const pluginStat = assertDirNotSymlinkIfExists(resolvedPluginDir, 'pluginDir');
  const agentsStat = assertDirNotSymlinkIfExists(agentsDir, 'agents');
  const disabledStat = assertDirNotSymlinkIfExists(disabledDir, 'agents.disabled');

  if (!pluginStat) {
    return {
      mode: resolvedMode,
      changed: false,
      pluginDir: resolvedPluginDir,
      agentsDir,
      disabledDir,
      status: 'missing-plugin-dir',
    };
  }

  if (resolvedMode === 'skills') {
    if (agentsStat) {
      swapDirectoryContents(resolvedPluginDir, agentsDir, disabledDir, Boolean(disabledStat));
      return {
        mode: resolvedMode,
        changed: true,
        pluginDir: resolvedPluginDir,
        agentsDir,
        disabledDir,
        status: 'disabled-agents',
      };
    }
    return {
      mode: resolvedMode,
      changed: false,
      pluginDir: resolvedPluginDir,
      agentsDir,
      disabledDir,
      status: disabledStat ? 'already-skills' : 'no-agents-dir',
    };
  }

  if (disabledStat) {
    swapDirectoryContents(resolvedPluginDir, disabledDir, agentsDir, Boolean(agentsStat));
    return {
      mode: resolvedMode,
      changed: true,
      pluginDir: resolvedPluginDir,
      agentsDir,
      disabledDir,
      status: 'enabled-agents',
    };
  }

  return {
    mode: resolvedMode,
    changed: false,
    pluginDir: resolvedPluginDir,
    agentsDir,
    disabledDir,
    status: agentsStat ? 'already-agents' : 'no-agents-dir',
  };
}

function writeFileAtomicSameDir(targetPath, content) {
  const dir = path.dirname(targetPath);
  const base = path.basename(targetPath);
  const tmpPath = path.join(dir, `.${base}.${process.pid}.${Date.now()}-${++atomicNonce}.tmp`);
  try {
    fs.writeFileSync(tmpPath, content, 'utf8');
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

function stripFencedRuleBlock(content) {
  const normalized = String(content).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const startIdx = normalized.indexOf(RULE_START_MARKER);
  if (startIdx === -1) {
    return { found: false, content: normalized };
  }
  const endIdx = normalized.indexOf(RULE_END_MARKER, startIdx + RULE_START_MARKER.length);
  if (endIdx === -1) {
    return { found: false, content: normalized };
  }

  const before = normalized.slice(0, startIdx).replace(/\n+$/, '');
  const after = normalized.slice(endIdx + RULE_END_MARKER.length).replace(/^\n+/, '');

  let next = '';
  if (before && after) {
    next = `${before}\n\n${after.replace(/\n+$/, '')}\n`;
  } else if (before) {
    next = `${before}\n`;
  } else if (after) {
    next = `${after.replace(/\n+$/, '')}\n`;
  }
  return { found: true, content: next };
}

function upsertFencedRuleBlock(content) {
  const normalized = String(content).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const startIdx = normalized.indexOf(RULE_START_MARKER);
  if (startIdx !== -1) {
    const endIdx = normalized.indexOf(RULE_END_MARKER, startIdx + RULE_START_MARKER.length);
    if (endIdx !== -1) {
      const before = normalized.slice(0, startIdx);
      const after = normalized.slice(endIdx + RULE_END_MARKER.length);
      return `${before}${ANTIGRAVITY_1X_RULE_BLOCK}${after.endsWith('\n') || after === '' ? after : `${after}\n`}`.replace(
        /\n?$/,
        '\n'
      );
    }
  }
  if (!normalized.trim()) {
    return `${ANTIGRAVITY_1X_RULE_BLOCK}\n`;
  }
  return `${normalized.replace(/\n+$/, '')}\n\n${ANTIGRAVITY_1X_RULE_BLOCK}\n`;
}

function syncAntigravityGlobalRule(home, mode = 'skills') {
  const resolvedMode =
    mode === undefined
      ? 'skills'
      : normalizeAntigravityMode(mode, '--antigravity-mode', { requireValue: true });

  const resolvedHome = path.resolve(String(home || ''));
  const geminiDir = path.join(resolvedHome, '.gemini');
  const geminiMdPath = path.join(geminiDir, 'GEMINI.md');

  assertDirNotSymlinkIfExists(geminiDir, '.gemini');
  const mdStat = assertFileNotSymlinkIfExists(geminiMdPath, 'GEMINI.md');

  const existing = mdStat ? fs.readFileSync(geminiMdPath, 'utf8') : '';

  if (resolvedMode === 'agents') {
    if (!mdStat) {
      return {
        mode: resolvedMode,
        changed: false,
        path: geminiMdPath,
        status: 'absent',
      };
    }
    const stripped = stripFencedRuleBlock(existing);
    if (!stripped.found) {
      return {
        mode: resolvedMode,
        changed: false,
        path: geminiMdPath,
        status: 'unchanged',
      };
    }
    writeFileAtomicSameDir(geminiMdPath, stripped.content);
    return {
      mode: resolvedMode,
      changed: true,
      path: geminiMdPath,
      status: 'removed',
    };
  }

  fs.mkdirSync(geminiDir, { recursive: true });
  const nextContent = upsertFencedRuleBlock(existing);
  const normalizedExisting = existing.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (mdStat && normalizedExisting === nextContent) {
    return {
      mode: resolvedMode,
      changed: false,
      path: geminiMdPath,
      status: 'unchanged',
    };
  }

  writeFileAtomicSameDir(geminiMdPath, nextContent);
  return {
    mode: resolvedMode,
    changed: true,
    path: geminiMdPath,
    status: mdStat ? 'updated' : 'created',
  };
}

module.exports = {
  RULE_START_MARKER,
  RULE_END_MARKER,
  ANTIGRAVITY_1X_RULE_BLOCK,
  normalizeAntigravityMode,
  resolveAntigravityMode,
  applyAntigravityPluginMode,
  syncAntigravityGlobalRule,
};
