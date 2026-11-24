# DealMaker Build — Phase 3: Session Hooks, Slash Commands & Native Harness Adapters

> **Effort:** Wire DealMaker's Claude/Codex hook pipeline (`claude-hooks.json`, `session-start.js`, `subagent-start.js`, `prompt.js`) with compact token-budgeted injection and native Pi / Oh My Pi (`pi-extension/`) and OpenCode / Kilo Code (`.opencode/plugins/dealmaker.mjs`) adapters.
> **Playbook Mode:** Task-based (every `- [ ]` checkbox is fully self-contained and machine-executable in a fresh agent context).
> **Canonical References:** Read `AGENTS.md`, `CREW_PROTOCOL.md`, `SPEC.md`, `hooks/lib.js`, `hooks/memory.js`, `hooks/ledger.js`, and `hooks/guard.js`.

## Tasks

- [ ] Create `hooks/claude-hooks.json`, `hooks/session-start.js`, and `hooks/subagent-start.js`:
  - `hooks/claude-hooks.json`: registers `SessionStart` (`startup|resume|clear|compact` -> `node "${CLAUDE_PLUGIN_ROOT}/hooks/session-start.js"`), `SubagentStart` (`node "${CLAUDE_PLUGIN_ROOT}/hooks/subagent-start.js"`), `UserPromptSubmit` (`node "${CLAUDE_PLUGIN_ROOT}/hooks/prompt.js"`), and `PreToolUse` (`Write|Edit|MultiEdit|NotebookEdit|Bash|ExternalMessage|mcp__.*(?:mail|email|send|slack|linkedin|hubspot|salesforce|crm|outreach|calendar).*` -> `node "${CLAUDE_PLUGIN_ROOT}/hooks/guard.js"`), each with `"timeout": 10`.
  - `hooks/session-start.js`: reads stdin input, resolves level (`readLevel`), writes active level, exits silently on `off`, detects 13-persona Crew ensemble (`detectCrewEnsemble('dealmaker', cwd, process.env)`), loads active persona (`quinn` or `quincy`), formats ensemble-aware rules, appends compact store digest (`formatLedgerContext` `<= 800` tokens / `2400` chars, never dumping raw `.dealmaker.json`) + Deviation-Driven top-K unified `$CREW_CONFIG_DIR` memory injection (`<= 1,500–2,500` tokens / `6000` chars) + `Crew Peers [active]` ONLY when `isEnsembleLeader`, and emits `SessionStart` context.
  - `hooks/subagent-start.js`: honors `DEALMAKER_SUBAGENTS=0`, loads session level and persona, injects compact DealMaker gates (`ICP-Qualified`, `Value-Not-Spam`, `Pipeline-Truth`), `ExternalMessage` confirmation lock, `[CREW-PUSHBACK]` trigger rules, `roadmapDoNotPromise`, compact store digest (`<= 800` tokens), and Deviation-Driven top-K memory slice into spawned child subagents via `SubagentStart`.
  - Verify JSON validity of `hooks/claude-hooks.json` and dry-run both hooks with empty `{}` JSON on stdin (`echo '{}' | node hooks/session-start.js` and `echo '{}' | node hooks/subagent-start.js`), confirming valid `hookSpecificOutput` JSON output with bounded length.

- [ ] Implement `hooks/prompt.js` (`UserPromptSubmit` command parser & dispatcher):
  - Parses `/dealmaker`, `/quota`, `/quinn`, `/quincy` (plus `@` and `$` prefixes and `stop dealmaker` / `dealmaker off` / `quota off`) for:
    - Levels: `lite`, `full`, `paranoid`, `ultra` (alias for `paranoid`), `off`
    - Personas: `persona quinn|quincy` or direct `/quinn`, `/quincy`
    - ICP, Pipeline & Interop commands: `icp [summary]`, `deal [add|list|stage ...]`, `notpromise [item]` (adds to `roadmapDoNotPromise`), `pipeline` (renders pipeline truth scorecard, flags deals missing `verifiedExitCriteria` or low ICP scores, and surfaces `StoryTeller`/`RedLine`/`MeasureUp` readiness status), `inbox <summary>` (appends a `< 4096`B LF-only censored `prospect-gap` to `.rainmaker-inbox.jsonl`), `pushback <critical|strategic|hard-block> <summary>` (emits canonical `[CREW-PUSHBACK id=... from=dealmaker severity=...]`)
    - Unified `$CREW_CONFIG_DIR` 3-Tier Memory Inspector commands: `memory [inspect|list|pin <id>|unpin <id>|edit <id> <summary>|forget <id>|reset [bucket]]`
    - Crew & Sharing commands: `crew` (displays active 13-persona Crew Universe peer stores), `share [on|off]` (toggles Git sharing of `.dealmaker.json` vs. `$CREW_CONFIG_DIR/projects/dealmaker/`)
    - Skill shortcuts: `/dealmaker-icp`, `/dealmaker-outreach`, `/dealmaker-discovery`, `/dealmaker-proposal`, `/dealmaker-pipeline`, `/dealmaker-memory`
  - Exports `{ parseCommand, handleSubcommand }` and runs `main()` when executed directly.
  - Verify `node -e "const p = require('./hooks/prompt'); console.log(p.parseCommand('/dealmaker paranoid'), p.parseCommand('/quincy'), p.parseCommand('/dealmaker memory inspect'), p.parseCommand('/dealmaker memory edit INS-01 updated'))"` returns expected command objects.

- [ ] Implement native adapters for **Pi / Oh My Pi** (`pi-extension/package.json`, `pi-extension/index.js`) and **OpenCode / Kilo Code** (`.opencode/plugins/dealmaker.mjs`):
  - `pi-extension/package.json`: `"name": "dealmaker-pi-extension"`, `"private": true`, `"type": "module"`, `"main": "./index.js"`.
  - `pi-extension/index.js`: ESM module using `createRequire(import.meta.url)` to load `../hooks/lib.js`, `../hooks/ledger.js`, and `../hooks/memory.js`. Renders a live TUI status strip (`● 💼 dealmaker(quinn): FULL · <activeDeals> deals · 🔒 ExtConfirm`), registers `/dealmaker`, `/quota`, and all 6 `/dealmaker-*` branch skill commands with argument completions (including `memory inspect|pin|edit|forget|reset`), and hooks `session_start`, `agent_start`, `agent_end`, and `before_agent_start` to inject 13-persona ensemble-aware rules, compact `.dealmaker.json` digest (`<= 800` tokens), and Deviation-Driven `$CREW_CONFIG_DIR` 3-Tier Memory context.
  - `.opencode/plugins/dealmaker.mjs`: ESM plugin (`id: 'dealmaker'`) loading bundled skills from `../../skills/`, registering the `dealmaker` command (delegating to `parseCommand` + `handleSubcommand`), hooking `context` and `compaction` events with compact digest + top-K memory payload, and implementing `server()` config + `experimental.chat.system.transform`.
  - Verify both ESM modules import cleanly with `node --input-type=module -e "import('./pi-extension/index.js').then(()=>import('./.opencode/plugins/dealmaker.mjs')).then(()=>console.log('ESM_OK'))"`.
