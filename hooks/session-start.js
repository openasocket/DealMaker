'use strict';
// SessionStart: load DealMaker (Quota Quinn: Quinn <-> Quincy) ruleset for this session's
// level and active persona, adapt cleanly for Solo vs. 13-Persona Crew Ensemble mode,
// append compact .dealmaker.json store digest (<= 800 tokens / 2400 chars — never raw JSON dumps),
// Deviation-Driven top-K unified $CREW_CONFIG_DIR 3-Tier Memory (<= 1,500-2,500 tokens / 6000 chars),
// and emit Crew Peers [active] ONLY when elected deterministic Ensemble Leader.

const fs = require('fs');
const {
  readInput,
  readLevel,
  writeLevel,
  readPersona,
  defaultPersona,
  personaStatePath,
  normalizePersona,
  emitContext,
  rules,
  detectCrewEnsemble,
  formatEnsembleRules,
} = require('./lib');
const {
  readLedger,
  sharedLedgerFile,
  localLedgerFile,
  formatLedgerContext,
} = require('./ledger');
const {
  DIGEST_CHAR_BUDGET,
  INJECTION_CHAR_BUDGET,
  selectRelevantMemories,
} = require('./memory');

function resolveActivePersona(sessionId, cwd, cfg, env = process.env) {
  const sessionFile = personaStatePath(sessionId, env);
  if (sessionFile && fs.existsSync(sessionFile)) {
    return readPersona(sessionId, env);
  }
  const hasPersistedLedger =
    fs.existsSync(sharedLedgerFile(cwd)) || fs.existsSync(localLedgerFile(cwd, env));
  if (hasPersistedLedger && cfg && normalizePersona(cfg.persona)) {
    return normalizePersona(cfg.persona);
  }
  return defaultPersona(env);
}

function buildQueryContext(cfg, input = {}) {
  const tokens = [];
  if (input && input.prompt) tokens.push(String(input.prompt).slice(0, 240));
  if (cfg && cfg.teamSlug && cfg.teamSlug !== 'default') tokens.push(cfg.teamSlug);
  if (cfg && cfg.icpDefinition) {
    if (Array.isArray(cfg.icpDefinition.targetSegments)) {
      tokens.push(...cfg.icpDefinition.targetSegments.slice(0, 3));
    }
    if (Array.isArray(cfg.icpDefinition.requiredPainTriggers)) {
      tokens.push(...cfg.icpDefinition.requiredPainTriggers.slice(0, 3));
    }
  }
  if (cfg && Array.isArray(cfg.deals)) {
    for (const deal of cfg.deals.slice(0, 4)) {
      if (!deal) continue;
      if (deal.stage) tokens.push(deal.stage);
      if (deal.segment) tokens.push(deal.segment);
      if (deal.painTrigger) tokens.push(deal.painTrigger);
    }
  }
  return tokens.filter(Boolean).join(' ').slice(0, 512);
}

function buildSessionContext(input = {}, env = process.env) {
  const sessionId = input.session_id || input.sessionId || '';
  const level = readLevel(sessionId, env);
  try {
    writeLevel(sessionId, level, env);
  } catch {
    // Best-effort session state persistence
  }
  if (level === 'off') return '';

  const cwd = input.cwd || process.cwd();
  const cfg = readLedger(cwd, env);
  const persona = resolveActivePersona(sessionId, cwd, cfg, env);
  const ensembleInfo = detectCrewEnsemble('dealmaker', cwd, env);

  const blocks = [formatEnsembleRules(rules(level, persona), ensembleInfo)];
  const hasPersistedLedger =
    fs.existsSync(sharedLedgerFile(cwd)) || fs.existsSync(localLedgerFile(cwd, env));

  try {
    const digest = formatLedgerContext(cwd, env, {
      isEnsembleLeader: Boolean(ensembleInfo.isEnsembleLeader && ensembleInfo.isEnsemble),
      installedPeers: ensembleInfo.installedPeers,
      includeMemory: false,
      compactEmpty: !hasPersistedLedger,
      maxChars: DIGEST_CHAR_BUDGET,
    });
    if (digest) {
      blocks.push(digest.slice(0, DIGEST_CHAR_BUDGET));
    }
  } catch {
    // Best-effort compact ledger digest
  }

  try {
    const mem = selectRelevantMemories({
      queryContext: buildQueryContext(cfg, input),
      activeCompartment: (cfg && cfg.compartment) || 'commercial',
      enclaveId: (cfg && cfg.enclaveId) || null,
      teamSlug: (cfg && cfg.teamSlug) || 'default',
      env,
      maxChars: INJECTION_CHAR_BUDGET,
    });
    if (mem && mem.text && Array.isArray(mem.items) && mem.items.length > 0) {
      blocks.push(mem.text.slice(0, INJECTION_CHAR_BUDGET));
    }
  } catch {
    // Best-effort Deviation-Driven top-K memory slice
  }

  return blocks.filter(Boolean).join('\n\n');
}

async function main() {
  const input = await readInput();
  const text = buildSessionContext(input, process.env);
  if (text) {
    emitContext('SessionStart', text);
  }
}

module.exports = {
  buildSessionContext,
  resolveActivePersona,
  buildQueryContext,
};

if (require.main === module) {
  main()
    .catch(() => {
      // Never crash SessionStart hook unexpectedly
    })
    .finally(() => setTimeout(() => process.exit(0), 0));
}
