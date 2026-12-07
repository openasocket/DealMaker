// DealMaker (Quota Quincy: Quincy <-> Quinn) native plugin for OpenCode & Kilo Code.
// Loads bundled DealMaker skills, registers the /dealmaker command (delegating to parseCommand
// and handleSubcommand), hooks context & compaction with compact .dealmaker.json digest (<= 800 tokens)
// + Deviation-Driven $CREW_CONFIG_DIR 3-Tier Memory (<= 1,500-2,500 tokens), and exposes server().

import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pluginDir = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

const {
  DEFAULT_MAX_CONFIG_BYTES,
  assertNotSymlinkIfExists,
  readBoundedFileIfExistsNoFollow,
} = require('../../lib/fs-safe.js');
const {
  defaultLevel,
  normalizeLevel,
  rules,
  detectCrewEnsemble,
  formatEnsembleRules,
} = require('../../hooks/lib.js');
const {
  parseCommand,
  handleSubcommand,
} = require('../../hooks/prompt.js');
const {
  readLedger,
  formatLedgerContext,
} = require('../../hooks/ledger.js');
const {
  DIGEST_CHAR_BUDGET,
  INJECTION_CHAR_BUDGET,
  selectRelevantMemories,
} = require('../../hooks/memory.js');
const {
  resolveActivePersona,
  buildQueryContext,
} = require('../../hooks/session-start.js');

let sessionLevel = defaultLevel();

export function assembleContextPayload(workspaceRoot = process.cwd(), env = process.env) {
  if (!sessionLevel || sessionLevel === 'off') return '';
  const cfg = readLedger(workspaceRoot, env);
  const persona = resolveActivePersona('', workspaceRoot, cfg, env);
  const ensembleInfo = detectCrewEnsemble('dealmaker', workspaceRoot, env);

  const blocks = [formatEnsembleRules(rules(sessionLevel, persona), ensembleInfo)];
  try {
    const ledgerBlock = formatLedgerContext(workspaceRoot, env, {
      isEnsembleLeader: Boolean(ensembleInfo.isEnsembleLeader),
      installedPeers: ensembleInfo.installedPeers,
      includeMemory: false,
      maxChars: DIGEST_CHAR_BUDGET,
    });
    if (ledgerBlock) blocks.push(ledgerBlock.slice(0, DIGEST_CHAR_BUDGET));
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
    if (mem && mem.text) blocks.push(mem.text.slice(0, INJECTION_CHAR_BUDGET));
  } catch {
    // Best-effort top-K memory slice
  }
  return blocks.filter(Boolean).join('\n\n');
}

export function loadBundledSkills() {
  const rootSkillsDir = path.resolve(pluginDir, '../../skills');
  try {
    const rootStat = assertNotSymlinkIfExists(rootSkillsDir, 'skills directory');
    if (!rootStat || !rootStat.isDirectory()) return [];
    return fs
      .readdirSync(rootSkillsDir, { withFileTypes: true })
      .filter((ent) => ent.isDirectory() && !ent.isSymbolicLink())
      .map((ent) => {
        const skillPath = path.join(rootSkillsDir, ent.name, 'SKILL.md');
        let raw;
        try {
          raw = readBoundedFileIfExistsNoFollow(
            skillPath,
            DEFAULT_MAX_CONFIG_BYTES,
            'bundled skill'
          );
        } catch {
          return null;
        }
        if (raw === null) return null;
        return {
          id: ent.name,
          name: ent.name,
          description: `DealMaker skill (${ent.name})`,
          path: skillPath,
          content: raw.replace(/^---[\s\S]{0,16384}?---\s*/, '').trim(),
        };
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

export default {
  id: 'dealmaker',

  async setup(hostCtx) {
    const skills = loadBundledSkills();
    if (hostCtx?.skill?.transform) {
      await hostCtx.skill.transform((registry) => {
        for (const s of skills) registry.add(s);
      });
    }
    if (hostCtx?.command?.transform) {
      await hostCtx.command.transform((registry) => {
        registry.add({
          name: 'dealmaker',
          description:
            'Manage DealMaker (Quota Quincy) level, persona (quincy|quinn), ICP, deals, pipeline truth, RainMaker inbox, pushback, and 3-Tier Memory',
          execute: async ({ prompt }) => {
            const rawText = (prompt && prompt.text) || '';
            const parsed = parseCommand(`/dealmaker ${rawText}`.trim());
            if (typeof parsed === 'string' && normalizeLevel(parsed)) {
              sessionLevel = normalizeLevel(parsed);
              return `DealMaker level is now ${sessionLevel}.`;
            }
            if (parsed === 'on') {
              sessionLevel = sessionLevel === 'off' ? 'full' : sessionLevel;
              return `DealMaker level is now ${sessionLevel}.`;
            }
            if (parsed && typeof parsed === 'object') {
              return handleSubcommand(parsed, process.cwd(), process.env);
            }
            return '';
          },
        });
      });
    }
    const appendSystemContext = (evt) => {
      const payload = assembleContextPayload(process.cwd(), process.env);
      if (payload && Array.isArray(evt?.system)) {
        evt.system.push({ type: 'text', text: payload });
      }
    };
    if (hostCtx?.session?.hook) {
      await hostCtx.session.hook('context', appendSystemContext);
      await hostCtx.session.hook('compaction', appendSystemContext);
    }
  },

  async server() {
    return {
      config: async (cfg) => {
        cfg.skills = cfg.skills || {};
        cfg.skills.paths = cfg.skills.paths || [];
        const rootSkillsDir = path.resolve(pluginDir, '../../skills');
        if (!cfg.skills.paths.includes(rootSkillsDir)) {
          cfg.skills.paths.push(rootSkillsDir);
        }
      },
      'experimental.chat.system.transform': async (_req, res) => {
        const payload = assembleContextPayload(process.cwd(), process.env);
        if (!payload) return;
        if (Array.isArray(res?.system)) {
          if (res.system.length > 0) {
            res.system[res.system.length - 1] += `\n\n${payload}`;
          } else {
            res.system.push(payload);
          }
        }
      },
    };
  },
};
