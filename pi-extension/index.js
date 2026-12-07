// DealMaker (Quota Quincy: Quincy <-> Quinn) native extension for Pi and Oh My Pi (omp).
// Renders live TUI status strip, registers /dealmaker, /quota, and all 6 /dealmaker-* branch
// skill commands with argument completions (including unified 3-Tier Memory Inspector verbs),
// and injects 13-persona ensemble-aware rules, compact .dealmaker.json digest (<= 800 tokens),
// and Deviation-Driven $CREW_CONFIG_DIR 3-Tier Memory context on before_agent_start.

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  LEVELS,
  DEFAULT_LEVEL,
  normalizeLevel,
  personaLabel,
  defaultLevel,
  readGuardStats,
  rules,
  detectCrewEnsemble,
  formatEnsembleRules,
} = require('../hooks/lib.js');
const {
  readLedger,
  formatLedgerContext,
} = require('../hooks/ledger.js');
const {
  DIGEST_CHAR_BUDGET,
  INJECTION_CHAR_BUDGET,
  selectRelevantMemories,
} = require('../hooks/memory.js');
const {
  parseCommand,
  handleSubcommand,
} = require('../hooks/prompt.js');
const {
  resolveActivePersona,
  buildQueryContext,
} = require('../hooks/session-start.js');

export const BRANCH_SKILLS = [
  'dealmaker-icp',
  'dealmaker-outreach',
  'dealmaker-discovery',
  'dealmaker-proposal',
  'dealmaker-pipeline',
  'dealmaker-memory',
];

const BASE_COMPLETIONS = [
  ...LEVELS,
  'ultra',
  'off',
  'status',
  'persona quincy',
  'persona quinn',
  'icp ',
  'deal list',
  'deal add ',
  'deal stage ',
  'notpromise ',
  'pipeline',
  'inbox ',
  'pushback critical ',
  'pushback strategic ',
  'pushback hard-block ',
  'memory inspect',
  'memory list',
  'memory pin ',
  'memory unpin ',
  'memory edit ',
  'memory forget ',
  'memory reset',
  'crew',
  'share on',
  'share off',
];

const MEMORY_COMPLETIONS = [
  'inspect',
  'list',
  'pin ',
  'unpin ',
  'edit ',
  'forget ',
  'reset',
  'reset preferences',
  'reset insights',
  'reset learned-skills',
  'reset dead-ends',
];

export function parseDealmakerPiCommand(rawInput, currentLevel = DEFAULT_LEVEL) {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) {
    return currentLevel && currentLevel !== 'off'
      ? { type: 'status' }
      : { type: 'set-level', level: DEFAULT_LEVEL };
  }
  if (trimmed.toLowerCase() === 'status') {
    return { type: 'status' };
  }
  const parsed = parseCommand(`/dealmaker ${trimmed}`);
  if (parsed === 'on') {
    return {
      type: 'set-level',
      level: currentLevel && currentLevel !== 'off' ? currentLevel : DEFAULT_LEVEL,
    };
  }
  if (typeof parsed === 'string') {
    const lvl = normalizeLevel(parsed);
    return lvl ? { type: 'set-level', level: lvl } : { type: 'invalid' };
  }
  if (parsed && typeof parsed === 'object' && parsed.action) {
    return { type: 'subcommand', cmd: parsed };
  }
  return { type: 'invalid' };
}

export function buildPiContextBundle(activeLevel, cwd = process.cwd(), env = process.env) {
  if (!activeLevel || activeLevel === 'off') return '';
  const cfg = readLedger(cwd, env);
  const persona = resolveActivePersona('', cwd, cfg, env);
  const ensembleInfo = detectCrewEnsemble('dealmaker', cwd, env);

  const parts = [formatEnsembleRules(rules(activeLevel, persona), ensembleInfo)];
  try {
    const digest = formatLedgerContext(cwd, env, {
      isEnsembleLeader: Boolean(ensembleInfo.isEnsembleLeader),
      installedPeers: ensembleInfo.installedPeers,
      includeMemory: false,
      maxChars: DIGEST_CHAR_BUDGET,
    });
    if (digest) parts.push(digest.slice(0, DIGEST_CHAR_BUDGET));
  } catch {
    // Best-effort compact ledger digest
  }
  try {
    const mem = selectRelevantMemories({
      queryContext: buildQueryContext(cfg, {}),
      activeCompartment: (cfg && cfg.compartment) || 'commercial',
      enclaveId: (cfg && cfg.enclaveId) || null,
      teamSlug: (cfg && cfg.teamSlug) || 'default',
      env,
      maxChars: INJECTION_CHAR_BUDGET,
    });
    if (mem && mem.text) parts.push(mem.text.slice(0, INJECTION_CHAR_BUDGET));
  } catch {
    // Best-effort Deviation-Driven top-K memory slice
  }
  return parts.filter(Boolean).join('\n\n');
}

export function formatStatusStripText({
  activeLevel = DEFAULT_LEVEL,
  persona = 'quincy',
  activeDeals = 0,
  guardBlocks = 0,
  agentBusy = false,
  paint = (_tone, text) => text,
} = {}) {
  const dot = agentBusy ? paint('accent', '●') : paint('dim', '○');
  const badge = `${dot} 💼 ${paint('muted', `dealmaker(${persona}):`)} ${paint('text', String(activeLevel).toUpperCase())}`;
  const details = [`${activeDeals} deals`, '🔒 ExtConfirm'];
  if (guardBlocks > 0) details.push(`🛡️ ${guardBlocks} blocked`);
  return badge + paint('muted', ` · ${details.join(' · ')}`);
}

export default function registerDealmakerPi(host) {
  let activeLevel = defaultLevel();
  let agentBusy = false;

  function renderStatusStrip(ctx) {
    const ui = ctx?.ui;
    if (!ui?.setStatus) return;
    if (activeLevel === 'off') {
      ui.setStatus('dealmaker', undefined);
      return;
    }
    let paint = (_tone, text) => text;
    try {
      if (ui.theme && typeof ui.theme.fg === 'function') {
        paint = (tone, str) => ui.theme.fg(tone, str);
      }
    } catch {
      return;
    }
    const cwd = process.cwd();
    const cfg = readLedger(cwd);
    const persona = resolveActivePersona('', cwd, cfg, process.env);
    const activeDeals = Array.isArray(cfg?.deals)
      ? cfg.deals.filter((d) => d.stage !== 'closed_won' && d.stage !== 'closed_lost').length
      : 0;
    const guard = readGuardStats();
    const strip = formatStatusStripText({
      activeLevel,
      persona,
      activeDeals,
      guardBlocks: Number(guard?.total) || 0,
      agentBusy,
      paint,
    });
    ui.setStatus('dealmaker', strip);
  }

  const commandSpec = {
    description:
      'Configure DealMaker (Quota Quincy) level (lite|full|paranoid|off), persona (quincy|quinn), ICP, deals, pipeline truth, RainMaker inbox, pushback, 3-Tier Memory, or git sharing',
    getArgumentCompletions: (prefix) => {
      const p = String(prefix || '').trimStart().toLowerCase();
      return BASE_COMPLETIONS
        .filter((opt) => opt.toLowerCase().startsWith(p))
        .map((value) => ({ value, label: value }));
    },
    handler: async (args, ctx) => {
      const cwd = process.cwd();
      const parsed = parseDealmakerPiCommand(args, activeLevel);

      if (parsed.type === 'status') {
        const cfg = readLedger(cwd);
        const persona = resolveActivePersona('', cwd, cfg, process.env);
        const activeDeals = Array.isArray(cfg?.deals)
          ? cfg.deals.filter((d) => d.stage !== 'closed_won' && d.stage !== 'closed_lost').length
          : 0;
        ctx?.ui?.notify?.(
          `DealMaker [${activeLevel}] • ${personaLabel(persona)} • ${activeDeals} active deals • 🔒 ExternalMessage confirm-always`,
          'info'
        );
        return;
      }

      if (parsed.type === 'set-level') {
        activeLevel = parsed.level;
        host.appendEntry?.('dealmaker-level', { level: activeLevel });
        renderStatusStrip(ctx);
        ctx?.ui?.notify?.(`DealMaker level switched to ${activeLevel}.`, 'info');
        return;
      }

      if (parsed.type === 'subcommand') {
        const out = handleSubcommand(parsed.cmd, cwd, process.env);
        renderStatusStrip(ctx);
        ctx?.ui?.notify?.(out || 'DealMaker command completed.', 'info');
        return;
      }

      ctx?.ui?.notify?.(
        'Usage: /dealmaker [lite|full|paranoid|off|status|persona quincy|quinn|icp|deal|notpromise|pipeline|inbox|pushback|memory inspect|pin|edit|forget|reset|crew|share on|off]',
        'warning'
      );
    },
  };

  host.registerCommand('dealmaker', commandSpec);
  host.registerCommand('quota', commandSpec);

  for (const skillCmd of BRANCH_SKILLS) {
    const spec = {
      description: `Run /skill:${skillCmd}`,
      handler: (args, ctx) => {
        const trimmed = String(args || '').trim();
        if (skillCmd === 'dealmaker-memory') {
          const parsed = parseCommand(`/dealmaker-memory ${trimmed}`);
          if (parsed && typeof parsed === 'object') {
            const out = handleSubcommand(parsed, process.cwd(), process.env);
            ctx?.ui?.notify?.(out, 'info');
            return;
          }
        }
        const prompt = trimmed ? `/skill:${skillCmd} ${trimmed}` : `/skill:${skillCmd}`;
        if (ctx?.isIdle?.() === false) {
          host.sendUserMessage(prompt, { expandPromptTemplates: true, deliverAs: 'followUp' });
        } else {
          host.sendUserMessage(prompt, { expandPromptTemplates: true });
        }
      },
    };
    if (skillCmd === 'dealmaker-memory') {
      spec.getArgumentCompletions = (prefix) => {
        const p = String(prefix || '').trimStart().toLowerCase();
        return MEMORY_COMPLETIONS
          .filter((opt) => opt.toLowerCase().startsWith(p))
          .map((value) => ({ value, label: value }));
      };
    }
    host.registerCommand(skillCmd, spec);
  }

  host.on('session_start', async (_evt, ctx) => {
    activeLevel = defaultLevel();
    renderStatusStrip(ctx);
  });

  host.on('agent_start', async (_evt, ctx) => {
    agentBusy = true;
    renderStatusStrip(ctx);
  });

  host.on('agent_end', async (_evt, ctx) => {
    agentBusy = false;
    renderStatusStrip(ctx);
  });

  host.on('before_agent_start', async (evt) => {
    if (!activeLevel || activeLevel === 'off') {
      if (evt?.systemPromptOptions?.sections) {
        delete evt.systemPromptOptions.sections.dealmaker;
      }
      return;
    }
    const bundle = buildPiContextBundle(activeLevel, process.cwd(), process.env);
    if (!bundle) return;
    if (evt?.systemPromptOptions?.sections && typeof evt.systemPromptOptions.sections === 'object') {
      evt.systemPromptOptions.sections.dealmaker = bundle;
      return;
    }
    if (Array.isArray(evt?.systemPrompt)) {
      return { systemPrompt: [...evt.systemPrompt, bundle] };
    }
    const prefix = evt?.systemPrompt ? `${evt.systemPrompt}\n\n` : '';
    return { systemPrompt: `${prefix}${bundle}` };
  });
}
