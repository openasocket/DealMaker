'use strict';
const _act = require('./activation');
// UserPromptSubmit command parser & dispatcher for DealMaker (Quota Quincy: Quincy <-> Quinn).
// Parses /dealmaker, /quota, /quincy, /quinn (plus @ and $ prefixes, stop dealmaker / dealmaker off / quota off,
// and /dealmaker-{icp,outreach,discovery,proposal,pipeline,memory} skill shortcuts).
// Exports { parseCommand, handleSubcommand } and runs main() when executed directly.

const {
  readInput,
  readLevel,
  writeLevel,
  writePersona,
  normalizeLevel,
  normalizePersona,
  personaLabel,
  emitContext,
  rules,
  CREW_PIPELINE_ORDER,
  CREW_STORE_FILES,
  detectCrewEnsemble,
  formatEnsembleRules,
  stateDir,
  defaultLevel,
} = require('./lib');
const {
  DEAL_STAGES,
  GATED_STAGES,
  PUSHBACK_SEVERITIES,
  INBOX_KINDS,
  readLedger,
  writeLedger,
  validateStageTransition,
  readCrewPeerStores,
  validateRedlinePreflight,
  validateMeasureUpMarginFloor,
  readVibesSummary,
  appendRainmakerInbox,
  formatLedgerContext,
  formatDealEnvelope,
  formatPushbackEnvelope,
} = require('./ledger');
const {
  DIGEST_CHAR_BUDGET,
  INJECTION_CHAR_BUDGET,
  handleMemoryAction,
  formatMemoryDigest,
  selectRelevantMemories,
} = require('./memory');
const { resolveActivePersona } = require('./session-start');

const SKILL_SHORTCUTS = new Set([
  'dealmaker-icp',
  'dealmaker-outreach',
  'dealmaker-discovery',
  'dealmaker-proposal',
  'dealmaker-pipeline',
  'dealmaker-memory',
]);

function parseMemoryArgs(rest) {
  const trimmed = String(rest || '').trim();
  if (!trimmed) {
    return { action: 'memory', subaction: 'inspect' };
  }
  const tokens = trimmed.split(/\s+/);
  const subaction = tokens[0].toLowerCase();

  if (subaction === 'inspect' || subaction === 'list') {
    return { action: 'memory', subaction };
  }
  if (subaction === 'pin' || subaction === 'unpin' || subaction === 'forget' || subaction === 'delete' || subaction === 'rm') {
    const normalizedSub = subaction === 'delete' || subaction === 'rm' ? 'forget' : subaction;
    return { action: 'memory', subaction: normalizedSub, id: tokens[1] || '' };
  }
  if (subaction === 'edit') {
    const id = tokens[1] || '';
    const afterSub = trimmed.slice(tokens[0].length).trim();
    const summary = id ? afterSub.slice(id.length).trim() : '';
    return { action: 'memory', subaction: 'edit', id, summary };
  }
  if (subaction === 'reset') {
    return { action: 'memory', subaction: 'reset', bucket: (tokens[1] || 'all').toLowerCase() };
  }
  return { action: 'memory', subaction, raw: trimmed };
}

function parseDealArgs(rest) {
  const trimmed = String(rest || '').trim();
  if (!trimmed) {
    return { action: 'deal', subaction: 'list', args: '' };
  }
  const tokens = trimmed.split(/\s+/);
  const subaction = tokens[0].toLowerCase();
  const tail = trimmed.slice(tokens[0].length).trim();

  if (subaction === 'list') {
    return { action: 'deal', subaction: 'list', args: tail };
  }
  if (subaction === 'add') {
    return { action: 'deal', subaction: 'add', args: tail };
  }
  if (subaction === 'stage') {
    const dealId = tokens[1] || '';
    const nextStage = (tokens[2] || '').toLowerCase();
    const afterDeal = dealId ? tail.slice(dealId.length).trim() : '';
    const exitCriteria = nextStage ? afterDeal.slice(nextStage.length).trim() : '';
    return {
      action: 'deal',
      subaction: 'stage',
      dealId,
      stage: nextStage,
      exitCriteria,
    };
  }
  return { action: 'deal', subaction, args: tail };
}

function parseCommand(prompt) {
  const raw = String(prompt || '').trim();
  if (!raw) return null;
  const lower = raw.toLowerCase();

  if (/^(?:stop\s+dealmaker|dealmaker\s+off|quota\s+off)\b/.test(lower)) {
    return 'off';
  }

  // Skill shortcuts: /dealmaker-icp, /dealmaker-outreach, /dealmaker-discovery,
  // /dealmaker-proposal, /dealmaker-pipeline, /dealmaker-memory (also @ and $ prefixes)
  const skillMatch = raw.match(
    /^[/@$](?:dealmaker:)?(dealmaker-(?:icp|outreach|discovery|proposal|pipeline|memory))(?:\s+([\s\S]+))?$/i
  );
  if (skillMatch) {
    const skill = skillMatch[1].toLowerCase();
    const args = (skillMatch[2] || '').trim();
    if (skill === 'dealmaker-memory') {
      return Object.assign(parseMemoryArgs(args), { skill });
    }
    if (skill === 'dealmaker-pipeline' && !args) {
      return { action: 'pipeline', skill };
    }
    return { action: 'skill', skill, args };
  }

  // Direct bare persona toggle: /quincy, /quinn (with @ or $ prefix)
  if (/^[/@$]quincy(?:\s*)$/i.test(raw)) {
    return { action: 'persona', value: 'quincy' };
  }
  if (/^[/@$]quinn(?:\s*)$/i.test(raw)) {
    return { action: 'persona', value: 'quinn' };
  }

  // Primary slash/prefix invocation: /dealmaker, /quota, /quincy, /quinn
  const m = raw.match(/^[/@$](?:dealmaker(?::dealmaker)?|quota|quincy|quinn)(?:\s+([\s\S]+))?$/i);
  if (!m) return null;
  if (!m[1]) return 'on';

  const rest = m[1].trim();
  const tokens = rest.split(/\s+/);
  const sub = tokens[0].toLowerCase();
  const afterSub = rest.slice(tokens[0].length).trim();

  if (tokens.length === 1) {
    if (sub === 'on' || sub === 'enable') return 'on';
    if (sub === 'disable') return 'off';
    if (sub === 'status') return { action: 'status' };
    const lvl = normalizeLevel(sub);
    if (lvl) return lvl;
    const per = normalizePersona(sub);
    if (per) return { action: 'persona', value: per };
    if (sub === 'persona') return { action: 'persona', value: '' };
    if (sub === 'icp') return { action: 'icp', value: '' };
    if (sub === 'deal') return { action: 'deal', subaction: 'list', args: '' };
    if (sub === 'notpromise') return { action: 'notpromise', value: '' };
    if (sub === 'pipeline') return { action: 'pipeline' };
    if (sub === 'inbox') return { action: 'inbox', kind: 'prospect-gap', summary: '' };
    if (sub === 'pushback') return { action: 'pushback', severity: '', summary: '' };
    if (sub === 'memory') return { action: 'memory', subaction: 'inspect' };
    if (sub === 'crew') return { action: 'crew' };
    if (sub === 'share') return { action: 'share', value: '' };
    return 'unknown';
  }

  if (sub === 'persona') {
    const per = normalizePersona(tokens[1]);
    return per ? { action: 'persona', value: per } : 'unknown';
  }
  if (sub === 'icp') return { action: 'icp', value: afterSub };
  if (sub === 'deal') return parseDealArgs(afterSub);
  if (sub === 'notpromise') return { action: 'notpromise', value: afterSub };
  if (sub === 'pipeline') return { action: 'pipeline', args: afterSub };
  if (sub === 'inbox') {
    const maybeKind = tokens[1].toLowerCase();
    if (INBOX_KINDS.includes(maybeKind)) {
      const summary = afterSub.slice(tokens[1].length).trim();
      return { action: 'inbox', kind: maybeKind, summary };
    }
    return { action: 'inbox', kind: 'prospect-gap', summary: afterSub };
  }
  if (sub === 'pushback') {
    const severity = (tokens[1] || '').toLowerCase();
    const summary = afterSub.slice((tokens[1] || '').length).trim();
    return { action: 'pushback', severity, summary };
  }
  if (sub === 'memory') return parseMemoryArgs(afterSub);
  if (sub === 'crew') return { action: 'crew' };
  if (sub === 'share') {
    const mode = tokens[1].toLowerCase();
    return mode === 'on' || mode === 'off' ? { action: 'share', value: mode } : 'unknown';
  }

  const _lvlHead = normalizeLevel(sub);
  if (_lvlHead && _lvlHead !== 'off' && tokens.length >= 2) {
    return { action: 'oneshot', level: _lvlHead, prompt: rest.slice(tokens[0].length).trim() };
  }
  if (tokens.length >= 2) {
    return { action: 'oneshot', prompt: rest };
  }
  return 'unknown';
}

function parseAddDealArgs(rawArgs) {
  const trimmed = String(rawArgs || '').trim();
  if (!trimmed) return null;
  const parts = trimmed.split(/\s+/);
  const accountSlug = parts[0];
  const rest = parts.slice(1);

  const deal = {
    accountSlug,
    stage: 'lead',
    icpScore: 70,
    externalMessageStatus: 'draft-only',
    storytellerAligned: false,
    redlinePreflightStatus: 'pending-review',
  };
  const freeText = [];

  for (const tok of rest) {
    const kv = tok.match(/^([a-zA-Z]+)=(.+)$/);
    if (kv) {
      const key = kv[1].toLowerCase();
      const val = kv[2].replace(/^["']|["']$/g, '');
      if (key === 'stage') deal.stage = val.toLowerCase();
      else if (key === 'icp' || key === 'icpscore') deal.icpScore = Number(val) || 0;
      else if (key === 'acv' || key === 'estimatedacvusd') deal.estimatedAcvUsd = Number(val) || 0;
      else if (key === 'discount' || key === 'discountpct') deal.discountPct = Number(val) || 0;
      else if (key === 'prob' || key === 'winprobabilitypct') deal.winProbabilityPct = Number(val) || 0;
      else if (key === 'segment') deal.segment = val;
      else if (key === 'exit' || key === 'exitcriteria') deal.verifiedExitCriteria = val;
      else if (key === 'pain' || key === 'trigger') deal.painTrigger = val;
      else freeText.push(tok);
    } else {
      freeText.push(tok);
    }
  }

  if (freeText.length > 0 && !deal.painTrigger) {
    deal.painTrigger = freeText.join(' ');
  }
  return deal;
}

function formatPipelineScorecard(cwd, env) {
  const ledger = readLedger(cwd, env);
  const peers = readCrewPeerStores(cwd);
  const vibes = readVibesSummary(cwd);
  const deals = Array.isArray(ledger.deals) ? ledger.deals : [];
  const active = deals.filter((d) => d.stage !== 'closed_won' && d.stage !== 'closed_lost');

  const flags = [];
  const rows = [];
  let totalActiveAcv = 0;

  for (const deal of deals) {
    const isClosed = deal.stage === 'closed_won' || deal.stage === 'closed_lost';
    if (!isClosed) totalActiveAcv += Number(deal.estimatedAcvUsd) || 0;

    const dealFlags = [];
    if (GATED_STAGES.includes(deal.stage) && !String(deal.verifiedExitCriteria || '').trim()) {
      dealFlags.push('MISSING-EXIT-CRITERIA');
    }
    if (Number(deal.icpScore) < 50) {
      dealFlags.push(`LOW-ICP(${deal.icpScore})`);
    } else if (Number(deal.icpScore) < 70) {
      dealFlags.push(`BORDERLINE-ICP(${deal.icpScore})`);
    }
    const marginCheck = validateMeasureUpMarginFloor(deal, peers);
    if (!marginCheck.passed) {
      dealFlags.push('MARGIN-FLOOR-BREACH');
    }
    const redlineCheck = validateRedlinePreflight(deal, peers);
    if (redlineCheck.hardBlocked) {
      dealFlags.push('REDLINE-HARD-BLOCK');
    } else if (redlineCheck.pendingReview && ['proposal', 'negotiation', 'closed_won'].includes(deal.stage)) {
      dealFlags.push('REDLINE-PENDING');
    }
    if (!deal.storytellerAligned && peers.storyteller) {
      dealFlags.push('STORYTELLER-UNVERIFIED');
    }

    if (dealFlags.length > 0) {
      flags.push(`${deal.id} (${deal.accountSlug}): ${dealFlags.join(', ')}`);
    }
    rows.push(
      `- ${deal.id} [${deal.accountSlug}] stage=${deal.stage} icp=${deal.icpScore}/100 prob=${deal.winProbabilityPct}% acv=$${deal.estimatedAcvUsd} send=${deal.externalMessageStatus}${dealFlags.length ? ` ⚠ ${dealFlags.join(' · ')}` : ' ✓ clean'}`
    );
  }

  const storytellerReady = peers.storyteller
    ? `present (${(peers.storyteller.proofPoints || []).length} proof points, ${(peers.storyteller.forbiddenClaims || []).length} forbidden claims)`
    : 'not initialized (.storyteller.json absent)';
  const redlineReady = peers.redline
    ? `present (posture: ${peers.redline.compliancePosture || 'Control Readiness & Pre-Assessment Evidence'})`
    : 'not initialized (.redline.json absent — enforce INV-DC-10 Hard Copy Lock)';
  const measureupReady = peers.measureup
    ? `present (maxDiscount=${peers.measureup.maxDiscountPct ?? 20}%, minMargin=${peers.measureup.minGrossMarginPct ?? 70}%)`
    : 'not initialized (.measureup.json absent — default 20% discount / 70% margin floor)';
  const vibesReady = vibes.present
    ? `read-only present (${vibes.attestationsCount} attestations, latestRisk=${vibes.latestPrismRisk ?? 'n/a'})`
    : 'not present';

  const lines = [
    `DEALMAKER PIPELINE-TRUTH SCORECARD (${deals.length} total · ${active.length} active · $${totalActiveAcv} active ACV):`,
    rows.length > 0 ? rows.join('\n') : '- No deals recorded in .dealmaker.json yet. Add one with `/dealmaker deal add <accountSlug> <painTrigger>`.',
    flags.length > 0
      ? `Pipeline-Truth Flags (${flags.length}):\n${flags.map((f) => `  - ${f}`).join('\n')}`
      : 'Pipeline-Truth Flags: 0 violations detected.',
    'Peer Alignment Readiness:',
    `- StoryTeller: ${storytellerReady}`,
    `- RedLine: ${redlineReady}`,
    `- MeasureUp: ${measureupReady}`,
    `- VIBES (.ai-audit/): ${vibesReady}`,
    `Do-Not-Promise Guardrail: ${ledger.roadmapDoNotPromise.length} item(s) blocked from sales claims.`,
  ];

  return `${lines.join('\n')}\n\n${formatLedgerContext(cwd, env, { maxChars: DIGEST_CHAR_BUDGET })}`;
}

function handleSubcommand(cmd, cwd = process.cwd(), env = process.env, sessionId = '') {
  if (!cmd || typeof cmd !== 'object' || !cmd.action) return '';

  if (cmd.action === 'persona') {
    const cfg = readLedger(cwd, env);
    if (!cmd.value) {
      const cur = resolveActivePersona(sessionId, cwd, cfg, env);
      return `DEALMAKER persona is currently ${personaLabel(cur)}. Switch with /dealmaker persona quincy|quinn or /quincy / /quinn. Confirm in one short line.`;
    }
    const saved = writeLedger(cwd, { persona: cmd.value }, env);
    if (sessionId) {
      try {
        writePersona(sessionId, cmd.value, env);
      } catch {
        // Best-effort per-session persona sync
      }
    }
    return `DEALMAKER persona switched to ${personaLabel(saved.ledger.persona)} (${saved.shared ? '.dealmaker.json, shared' : 'local'}). Confirm in one short line.\n\n${formatLedgerContext(cwd, env)}`;
  }

  if (cmd.action === 'icp') {
    const cfg = readLedger(cwd, env);
    if (!cmd.value) {
      const icp = cfg.icpDefinition || {};
      return (
        'DEALMAKER ICP Definition:\n' +
        `- Target Segments: ${(icp.targetSegments && icp.targetSegments.length) ? icp.targetSegments.join(' | ') : 'unset'}\n` +
        `- Buyer Roles: ${(icp.buyerRoles && icp.buyerRoles.length) ? icp.buyerRoles.join(' | ') : 'unset'}\n` +
        `- Required Pain Triggers: ${(icp.requiredPainTriggers && icp.requiredPainTriggers.length) ? icp.requiredPainTriggers.join(' | ') : 'unset'}\n` +
        `- Disqualifiers: ${(icp.disqualifiers && icp.disqualifiers.length) ? icp.disqualifiers.join(' | ') : 'unset'}\n` +
        'Add segments with `/dealmaker icp <segment1; segment2>` or run `/dealmaker-icp` for full ICP scoring.\n\n' +
        formatLedgerContext(cwd, env)
      );
    }
    const items = cmd.value.split(/[;|]/).map((s) => s.trim()).filter(Boolean);
    const existing = (cfg.icpDefinition && Array.isArray(cfg.icpDefinition.targetSegments))
      ? cfg.icpDefinition.targetSegments
      : [];
    const saved = writeLedger(
      cwd,
      { icpDefinition: { targetSegments: [...existing, ...items] } },
      env
    );
    return `DEALMAKER ICP updated (${saved.shared ? '.dealmaker.json, shared' : 'local'}): ${saved.ledger.icpDefinition.targetSegments.join(' | ')}. Confirm in one short line.\n\n${formatLedgerContext(cwd, env)}`;
  }

  if (cmd.action === 'notpromise') {
    const cfg = readLedger(cwd, env);
    if (!cmd.value) {
      const list = cfg.roadmapDoNotPromise || [];
      return `DEALMAKER roadmapDoNotPromise (${list.length}): ${list.length ? list.join(' | ') : 'none recorded'}. Add unshipped items with /dealmaker notpromise <item1; item2>. Confirm in one short line.`;
    }
    const items = cmd.value.split(/[;|]/).map((s) => s.trim()).filter(Boolean);
    const existing = Array.isArray(cfg.roadmapDoNotPromise) ? cfg.roadmapDoNotPromise : [];
    const saved = writeLedger(cwd, { roadmapDoNotPromise: [...existing, ...items] }, env);
    return `DEALMAKER roadmapDoNotPromise updated (${saved.ledger.roadmapDoNotPromise.length} item(s)): ${saved.ledger.roadmapDoNotPromise.join(' | ')}. Never sell these as shipped.\n\n${formatLedgerContext(cwd, env)}`;
  }

  if (cmd.action === 'deal') {
    const cfg = readLedger(cwd, env);
    if (cmd.subaction === 'list') {
      const deals = cfg.deals || [];
      if (deals.length === 0) {
        return `DEALMAKER Active Deals: 0 deals in .dealmaker.json. Add one with /dealmaker deal add <accountSlug> [stage=<stage>] [icp=<0-100>] <painTrigger>.\n\n${formatLedgerContext(cwd, env)}`;
      }
      const lines = deals.map(
        (d) =>
          `- ${d.id} (${d.accountSlug}) stage=${d.stage} icp=${d.icpScore} send=${d.externalMessageStatus} exit=${d.verifiedExitCriteria ? 'verified' : 'MISSING'}`
      );
      return `DEALMAKER Deals (${deals.length}):\n${lines.join('\n')}\n\n${formatLedgerContext(cwd, env)}`;
    }

    if (cmd.subaction === 'add') {
      const draft = parseAddDealArgs(cmd.args);
      if (!draft || !draft.accountSlug) {
        return 'DEALMAKER deal add usage: /dealmaker deal add <accountSlug> [icp=<0-100>] [stage=<stage>] [acv=<usd>] <painTrigger>.';
      }
      if (draft.stage !== 'lead') {
        const check = validateStageTransition(draft, draft.stage);
        if (!check.allowed) {
          return `DEALMAKER Pipeline-Truth blocked deal creation at stage "${draft.stage}": ${check.reasons.join('; ')}. Start at stage=lead or provide verifiedExitCriteria and icp>=50.`;
        }
      }
      const nextId = `DEAL-${String((cfg.deals || []).length + 1).padStart(2, '0')}`;
      const newDeal = Object.assign({ id: nextId }, draft);
      const saved = writeLedger(cwd, { deals: [...(cfg.deals || []), newDeal] }, env);
      const stored = saved.ledger.deals[saved.ledger.deals.length - 1];
      return `DEALMAKER deal added (${saved.shared ? '.dealmaker.json, shared' : 'local'}):\n${formatDealEnvelope(stored)}\n\n${formatLedgerContext(cwd, env)}`;
    }

    if (cmd.subaction === 'stage') {
      if (!cmd.dealId || !cmd.stage) {
        return `DEALMAKER deal stage usage: /dealmaker deal stage <dealId> <${DEAL_STAGES.join('|')}> [verifiedExitCriteria].`;
      }
      const deals = (cfg.deals || []).slice();
      const idx = deals.findIndex((d) => String(d.id).toLowerCase() === cmd.dealId.toLowerCase());
      if (idx < 0) {
        return `DEALMAKER deal "${cmd.dealId}" not found in .dealmaker.json.`;
      }
      const candidate = Object.assign({}, deals[idx]);
      if (cmd.exitCriteria) {
        candidate.verifiedExitCriteria = cmd.exitCriteria;
      }
      const check = validateStageTransition(candidate, cmd.stage);
      if (!check.allowed) {
        return (
          `DEALMAKER Pipeline-Truth blocked transition ${candidate.id} (${check.fromStage} -> ${check.toStage}): ${check.reasons.join('; ')}.\n` +
          formatPushbackEnvelope({
            id: `PB-${candidate.id}`,
            severity: 'strategic',
            askChallenged: `Advance ${candidate.id} from ${check.fromStage} to ${check.toStage} without verified gate evidence`,
            reason: check.reasons.join('; '),
            recommendation: 'Record buyer-verified exit criteria and verify ICP >= 50 before advancing stage',
            impactDelta: 'Eliminates happy-ears pipeline inflation',
          })
        );
      }
      candidate.stage = check.toStage;
      deals[idx] = candidate;
      const saved = writeLedger(cwd, { deals }, env);
      return `DEALMAKER deal ${candidate.id} advanced (${check.fromStage} -> ${check.toStage}):\n${formatDealEnvelope(saved.ledger.deals[idx])}\n\n${formatLedgerContext(cwd, env)}`;
    }

    return 'DEALMAKER deal usage: /dealmaker deal [list | add <accountSlug> ... | stage <dealId> <stage> [exitCriteria]].';
  }

  if (cmd.action === 'pipeline') {
    return formatPipelineScorecard(cwd, env);
  }

  if (cmd.action === 'inbox') {
    if (!cmd.summary) {
      return `DEALMAKER inbox usage: /dealmaker inbox [${INBOX_KINDS.join('|')}] <censored gap summary>. Appends a <4096B LF-only record to .rainmaker-inbox.jsonl for RainMaker triage (never sold as shipped).`;
    }
    try {
      const rec = appendRainmakerInbox(cwd, {
        kind: cmd.kind || 'prospect-gap',
        summary: cmd.summary,
      });
      return `DEALMAKER logged ${rec.kind} (${rec.id}) to .rainmaker-inbox.jsonl for RainMaker triage: "${rec.summary}". Do NOT sell this unbuilt gap as shipped.\n\n${formatLedgerContext(cwd, env)}`;
    } catch (err) {
      return `DEALMAKER inbox append blocked: ${err.message}`;
    }
  }

  if (cmd.action === 'pushback') {
    if (!PUSHBACK_SEVERITIES.includes(cmd.severity) || !cmd.summary) {
      return `DEALMAKER pushback usage: /dealmaker pushback <${PUSHBACK_SEVERITIES.join('|')}> <ask challenged / summary>.`;
    }
    const id = `PB-DM-${Date.now().toString(36).slice(-4).toUpperCase()}`;
    const card = formatPushbackEnvelope({
      id,
      severity: cmd.severity,
      askChallenged: cmd.summary,
      reason:
        cmd.severity === 'hard-block'
          ? 'Hard policy/regulatory boundary — ExternalMessage confirmation or unverified compliance certification cannot be bypassed.'
          : 'Conflicts with DealMaker 3 Gates (ICP-Qualified, Value-Not-Spam, Pipeline-Truth).',
      recommendation:
        'Stay grounded in shipped capabilities, verified ICP triggers, RedLine Control Readiness copy, and explicit ExternalMessage confirmation.',
      impactDelta: 'Protects sender reputation, compliance integrity, and honest pipeline velocity.',
    });
    return `${card}\n\nConfirm this pushback posture clearly to the user.`;
  }

  if (cmd.action === 'memory') {
    const cfg = readLedger(cwd, env);
    const memOpts = {
      env,
      compartment: (cfg && cfg.compartment) || 'commercial',
      enclaveId: (cfg && cfg.enclaveId) || null,
      teamSlug: (cfg && cfg.teamSlug) || 'default',
    };
    const sub = cmd.subaction || 'inspect';
    const res = handleMemoryAction(
      sub,
      { id: cmd.id, summary: cmd.summary, bucket: cmd.bucket },
      memOpts
    );

    if (!res.ok) {
      return `DEALMAKER Memory Inspector (${sub}) blocked/failed: ${res.error || 'unknown error'}. Usage: /dealmaker memory [inspect|list|pin <id>|unpin <id>|edit <id> <summary>|forget <id>|reset [bucket]].`;
    }
    if (sub === 'inspect' || sub === 'list') {
      const digest = res.digest || formatMemoryDigest(res, DIGEST_CHAR_BUDGET);
      return `DEALMAKER 3-Tier Memory Inspector (${res.compartment}${res.enclaveId ? `:${res.enclaveId}` : ''}):\n${digest}`;
    }
    if (sub === 'pin' || sub === 'unpin') {
      return `DEALMAKER Memory ${sub === 'pin' ? 'pinned' : 'unpinned'}: ${res.id} (${res.bucket}).\n\n${formatMemoryDigest(memOpts, DIGEST_CHAR_BUDGET)}`;
    }
    if (sub === 'edit') {
      return `DEALMAKER Memory updated: ${res.id} (${res.bucket}) -> "${res.record.summary}".\n\n${formatMemoryDigest(memOpts, DIGEST_CHAR_BUDGET)}`;
    }
    if (sub === 'forget') {
      return `DEALMAKER Memory forgotten: ${res.id} removed from ${res.bucket}.\n\n${formatMemoryDigest(memOpts, DIGEST_CHAR_BUDGET)}`;
    }
    if (sub === 'reset') {
      const clearedStr = res.cleared && res.cleared.length ? res.cleared.join(', ') : 'none (already empty)';
      return `DEALMAKER Memory reset (${cmd.bucket || 'all'}) in ${res.compartment}${res.enclaveId ? `:${res.enclaveId}` : ''}: cleared [${clearedStr}].`;
    }
    return formatMemoryDigest(memOpts, DIGEST_CHAR_BUDGET);
  }

  if (cmd.action === 'crew') {
    const ensembleInfo = detectCrewEnsemble('dealmaker', cwd, env);
    const peerStores = readCrewPeerStores(cwd);
    const vibes = readVibesSummary(cwd);
    const peerOrder = Array.isArray(ensembleInfo.peerOrder) ? ensembleInfo.peerOrder : CREW_PIPELINE_ORDER;
    const storeFiles = (ensembleInfo && ensembleInfo.storeFiles) || CREW_STORE_FILES;
    const rows = peerOrder.map((id, idx) => {
      const installed = ensembleInfo.installedPeers.includes(id);
      const storeFile = storeFiles[id] || `.${id}.json`;
      const hasStore = Boolean(peerStores[id]);
      const leaderTag = ensembleInfo.leaderId === id ? ' [LEADER]' : '';
      return `${idx + 1}. ${id}${leaderTag}: plugin=${installed ? 'active' : 'absent'} · store=${storeFile}(${hasStore ? 'present' : 'absent'})`;
    });
    return (
      `DEALMAKER 13-Persona Crew Universe Status (mode: ${ensembleInfo.isEnsemble ? 'ensemble' : 'solo'} · leader: ${ensembleInfo.leaderId}):\n` +
      `${rows.join('\n')}\n` +
      `VIBES (.ai-audit/): ${vibes.present ? `read-only present (${vibes.attestationsCount} attestations)` : 'absent'}\n\n` +
      formatLedgerContext(cwd, env, {
        isEnsembleLeader: Boolean(ensembleInfo.isEnsembleLeader),
        installedPeers: ensembleInfo.installedPeers,
      })
    );
  }

  if (cmd.action === 'share') {
    const cfg = readLedger(cwd, env);
    if (!cmd.value) {
      const shared = !cfg || cfg.shared !== false;
      return `DEALMAKER sharing is currently ${shared ? 'ON (stored in .dealmaker.json for git commit)' : 'OFF (stored locally under $CREW_CONFIG_DIR/projects/dealmaker/ and excluded via .git/info/exclude)'}. Toggle with /dealmaker share on|off. Confirm in one short line.`;
    }
    const shared = cmd.value === 'on';
    writeLedger(cwd, { shared }, env);
    return shared
      ? `DEALMAKER sharing enabled: strictly censored ledger written to .dealmaker.json (ready for git). Confirm in one short line.\n\n${formatLedgerContext(cwd, env)}`
      : 'DEALMAKER sharing disabled: .dealmaker.json moved to $CREW_CONFIG_DIR/projects/dealmaker/ and added to .git/info/exclude. Confirm in one short line.';
  }

  if (cmd.action === 'skill' && SKILL_SHORTCUTS.has(cmd.skill)) {
    const cfg = readLedger(cwd, env);
    const mem = selectRelevantMemories({
      queryContext: `${cmd.skill} ${cmd.args || ''}`,
      activeCompartment: (cfg && cfg.compartment) || 'commercial',
      enclaveId: (cfg && cfg.enclaveId) || null,
      teamSlug: (cfg && cfg.teamSlug) || 'default',
      env,
      maxChars: INJECTION_CHAR_BUDGET,
    });
    const guidance = {
      'dealmaker-icp': 'Apply DealMaker ICP qualification (0-100 deterministic score, early disqualifiers, log rejected patterns to dead-ends.jsonl).',
      'dealmaker-outreach': 'Apply DealMaker Value-Not-Spam outreach (warm/hyper-personalized <=110 words, StoryTeller proof check, Draft-Only + ExternalMessage confirmation gate).',
      'dealmaker-discovery': 'Apply DealMaker Discovery & Objection Playbook (pain quantification, shipped-truth counters, log genuine gaps to .rainmaker-inbox.jsonl).',
      'dealmaker-proposal': 'Apply DealMaker Proposal & Pilot MAP (shipped-only scope, StoryTeller + MeasureUp + RedLine INV-DC-10 Hard Copy Lock pre-flight, ExternalMessage gate).',
      'dealmaker-pipeline': 'Apply DealMaker Pipeline-Truth audit (verified exit criteria, honest probabilities, read-only VIBES check, UserChamp closed_won handoff).',
    };
    const parts = [
      `DEALMAKER SKILL INVOKED: /${cmd.skill}${cmd.args ? ` (${cmd.args})` : ''}`,
      guidance[cmd.skill] || '',
      formatLedgerContext(cwd, env, { maxChars: DIGEST_CHAR_BUDGET }),
      mem && mem.text ? mem.text : '',
    ].filter(Boolean);
    return parts.join('\n\n');
  }

  return '';
}


function _buildActivationFullContext(input, env, ensembleInfo, level) {
  try {
    const ss = require('./session-start');
    if (typeof ss.buildFullContext === 'function') {
      const out = ss.buildFullContext(input, env, ensembleInfo, level);
      if (out) return typeof out === 'string' ? out : (typeof out.text === 'string' ? out.text : '');
    }
    if (typeof ss.buildSessionStartContext === 'function') {
      const out = ss.buildSessionStartContext(input, { ...(env || process.env), DEALMAKER_LEVEL: level });
      if (out) return typeof out === 'string' ? out : (typeof out.text === 'string' ? out.text : '');
    }
    if (typeof ss.buildSessionContext === 'function') {
      const out = ss.buildSessionContext(input, { ...(env || process.env), DEALMAKER_LEVEL: level });
      if (out) return typeof out === 'string' ? out : (typeof out.text === 'string' ? out.text : '');
    }
  } catch { /* fallback to rules */ }
  try {
    return typeof formatEnsembleRules === 'function'
      ? formatEnsembleRules(rules(level), ensembleInfo)
      : rules(level);
  } catch {
    return '';
  }
}

function _handleActivatedPrompt(input, env = process.env) {
  const safeInput = input && typeof input === 'object' ? input : {};
  const safeEnv = env || process.env;
  const promptText = String(safeInput.prompt || '');
  const sessionId = safeInput.session_id || safeInput.sessionId || '';
  const cwd = safeInput.cwd || process.cwd();
  const sDir = typeof stateDir === 'function' ? stateDir(safeEnv) : null;
  const ensembleInfo = detectCrewEnsemble('dealmaker', cwd, safeEnv);
  const isLeader = Boolean(ensembleInfo.isEnsembleLeader || !ensembleInfo.installedPeers || ensembleInfo.installedPeers.length <= 1);
  const defLvl = (typeof defaultLevel === 'function' && defaultLevel(safeEnv) !== 'off') ? defaultLevel(safeEnv) : 'full';

  // 1. Global /crew on | /crew off | /crew status toggle
  const crewCmd = _act.parseCrewCommand(promptText);
  if (crewCmd) {
    if (crewCmd.crewAction === 'on') {
      _act.writeCrewSessionState(sessionId, { enabled: true, level: crewCmd.level || defLvl }, safeEnv);
      _act.writePersonaSessionState('dealmaker', sessionId, { enabled: null, oneShot: false, oneShotLevel: null }, safeEnv, sDir);
      _act.clearHydrated('dealmaker', sessionId, sDir);
      return isLeader ? _act.formatCrewRosterBanner(ensembleInfo, crewCmd.level || defLvl) : '';
    }
    if (crewCmd.crewAction === 'off') {
      _act.writeCrewSessionState(sessionId, { enabled: false }, safeEnv);
      _act.writePersonaSessionState('dealmaker', sessionId, { enabled: false, level: 'off', oneShot: false }, safeEnv, sDir);
      _act.clearHydrated('dealmaker', sessionId, sDir);
      return isLeader
        ? 'CREW MODE OFF for this session. All personas returned to standby (use /<persona> <prompt> for one-shot tasks, /<persona> on to enable one persona, or /crew on to re-enable Crew). Confirm in one short line.'
        : '';
    }
    if (crewCmd.crewAction === 'status') {
      return isLeader ? _act.formatCrewStatusBanner(ensembleInfo, sessionId, safeEnv) : '';
    }
  }

  const cmd = parseCommand(promptText);
  const actBefore = _act.resolveActivation('dealmaker', sessionId, safeEnv, {
    personaStateDir: sDir,
    defaultLevelFn: typeof defaultLevel === 'function' ? defaultLevel : null,
  });

  // 2. Ordinary prompt (no /<persona> command)
  if (!cmd) {
    if (_act.isPersonaBranchSlash('dealmaker', ["quota","quincy","quinn"], promptText)) {
      _act.writePersonaSessionState('dealmaker', sessionId, { oneShot: true, oneShotLevel: actBefore.active ? actBefore.level : defLvl }, safeEnv, sDir);
      return '';
    }
    _act.clearPersonaOneShot('dealmaker', sessionId, safeEnv, sDir);
    const act = _act.resolveActivation('dealmaker', sessionId, safeEnv, {
      personaStateDir: sDir,
      defaultLevelFn: typeof defaultLevel === 'function' ? defaultLevel : null,
    });
    if (!act.active) return '';
    if ((act.mode === 'crew' || act.mode === 'persona') && !_act.isHydrated('dealmaker', sessionId, sDir) && _act.matchesPersonaRelevance('dealmaker', promptText)) {
      _act.markHydrated('dealmaker', sessionId, sDir);
      return _buildActivationFullContext(safeInput, safeEnv, ensembleInfo, act.level);
    }
    return '';
  }

  // 3. One-shot ("onesie-twosie") task invocation: /<id> <prompt>
  if (typeof cmd === 'object' && cmd.action === 'oneshot') {
    const oneLevel = cmd.level || (actBefore.active ? actBefore.level : defLvl);
    _act.writePersonaSessionState('dealmaker', sessionId, { oneShot: true, oneShotLevel: oneLevel }, safeEnv, sDir);
    const fullCtx = _buildActivationFullContext(safeInput, safeEnv, ensembleInfo, oneLevel);
    return _act.formatOneShotHeader('DealMaker', 'dealmaker', oneLevel) + (fullCtx ? '\n\n' + fullCtx : '');
  }

  // 4. Status query: /<id> status
  if (typeof cmd === 'object' && cmd.action === 'status') {
    return _act.formatPersonaStatusLine('DealMaker', 'dealmaker', actBefore);
  }

  // 5. Known subcommands (map, load, memory, triage, verify, persona, share, etc.)
  if (typeof cmd === 'object' && cmd.action) {
    return null; // delegate to native main() subcommand handler
  }

  // 6. Explicit enable / disable / level switch
  if (cmd === 'off') {
    _act.writePersonaSessionState('dealmaker', sessionId, { enabled: false, level: 'off', oneShot: false }, safeEnv, sDir);
    _act.clearHydrated('dealmaker', sessionId, sDir);
    try { writeLevel(sessionId, 'off', safeEnv); } catch { /* best-effort */ }
    return 'DEALMAKER MODE OFF for this session (returned to standby). Confirm in one short line.';
  }
  if (cmd === 'on' || cmd === 'lite' || cmd === 'full' || cmd === 'paranoid') {
    const curLvl = actBefore.active ? actBefore.level : defLvl;
    const next = cmd === 'on' ? curLvl : cmd;
    _act.writePersonaSessionState('dealmaker', sessionId, { enabled: true, level: next, oneShot: false }, safeEnv, sDir);
    _act.markHydrated('dealmaker', sessionId, sDir);
    try { writeLevel(sessionId, next, safeEnv); } catch { /* best-effort */ }
    return null; // delegate to native main() to emit persona-flavored level confirmation + rules
  }

  return null;
}

async function main() {
  const input = await readInput();
  const _activatedOut = _handleActivatedPrompt(input, process.env);
  if (_activatedOut !== null) {
    if (_activatedOut) emitContext('UserPromptSubmit', _activatedOut);
    return;
  }
  const cmd = parseCommand(input.prompt);
  if (!cmd) return;

  const sessionId = input.session_id || input.sessionId || '';
  const cwd = input.cwd || process.cwd();
  const current = readLevel(sessionId, process.env);
  const cfg = readLedger(cwd, process.env);
  const persona = resolveActivePersona(sessionId, cwd, cfg, process.env);

  if (typeof cmd === 'object' && cmd.action) {
    const out = handleSubcommand(cmd, cwd, process.env, sessionId);
    if (out) emitContext('UserPromptSubmit', out);
    return;
  }

  if (cmd === 'unknown') {
    emitContext(
      'UserPromptSubmit',
      `DEALMAKER: unknown command or level. Use lite, full, paranoid (ultra), off, persona quincy|quinn, icp [summary], deal [list|add|stage], notpromise [item], pipeline, inbox <summary>, pushback <critical|strategic|hard-block> <summary>, memory [inspect|pin|unpin|edit|forget|reset], crew, or share [on|off]. Level stays ${current}.`
    );
    return;
  }

  const next = cmd === 'on' ? (current === 'off' ? 'full' : current) : cmd;
  writeLevel(sessionId, next, process.env);
  if (next === 'off') {
    emitContext('UserPromptSubmit', 'DEALMAKER MODE OFF for this session. Confirm in one short line.');
    return;
  }

  const ensembleInfo = detectCrewEnsemble('dealmaker', cwd, process.env);
  const text =
    `DEALMAKER level is now ${next} (${personaLabel(persona)}). Confirm in one short line.\n\n` +
    `${formatEnsembleRules(rules(next, persona), ensembleInfo)}\n\n` +
    formatLedgerContext(cwd, process.env, {
      isEnsembleLeader: Boolean(ensembleInfo.isEnsembleLeader),
      installedPeers: ensembleInfo.installedPeers,
      maxChars: DIGEST_CHAR_BUDGET,
    });
  emitContext('UserPromptSubmit', text);
}

module.exports = {
  parseCommand,
  handleSubcommand,
};

if (require.main === module) {
  main()
    .catch(() => {
      // Never crash UserPromptSubmit hook unexpectedly
    })
    .finally(() => setTimeout(() => process.exit(0), 0));
}
