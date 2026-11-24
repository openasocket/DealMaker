# DealMaker Build — Phase 3: Session Hooks, Slash Commands & Native Harness Adapters

> **Effort:** Wire DealMaker's Claude/Codex hook pipeline (`claude-hooks.json`, `session-start.js`, `subagent-start.js`, `prompt.js`) and native Pi / Oh My Pi (`pi-extension/`) and OpenCode / Kilo Code (`.opencode/plugins/dealmaker.mjs`) adapters.
> **Playbook Mode:** Task-based (every `- [ ]` checkbox is fully self-contained and machine-executable in a fresh agent context).
> **Canonical References:** Read `AGENTS.md`, `CREW_PROTOCOL.md`, `hooks/lib.js`, `hooks/ledger.js`, `hooks/memory.js`, and `hooks/guard.js`.

## Tasks

- [ ] Create `hooks/claude-hooks.json`, `hooks/session-start.js`, and `hooks/subagent-start.js`:
  - `hooks/claude-hooks.json`: registers `SessionStart` (`startup|resume|clear|compact` -> `node "${CLAUDE_PLUGIN_ROOT}/hooks/session-start.js"`), `SubagentStart` (`node "${CLAUDE_PLUGIN_ROOT}/hooks/subagent-start.js"`), `UserPromptSubmit` (`node "${CLAUDE_PLUGIN_ROOT}/hooks/prompt.js"`), and `PreToolUse` (`Write|Edit|MultiEdit|NotebookEdit|Bash` -> `node "${CLAUDE_PLUGIN_ROOT}/hooks/guard.js"`), each with `"timeout": 10`.
  - `hooks/session-start.js`: reads stdin input, resolves level (`readLevel`), writes active level, exits silently on `off`, detects Crew ensemble (`detectCrewEnsemble('dealmaker', cwd, process.env)`), loads active persona (`quinn` or `quincy`), formats ensemble-aware rules, appends `formatLedgerContext` (including deviation-driven 3-Tier Memory digest and Crew Peers only when `isEnsembleLeader`), and emits `SessionStart` context.
  - `hooks/subagent-start.js`: honors `DEALMAKER_SUBAGENTS=0`, loads session level and persona, injects compact DealMaker gates (`ICP-Qualified`, `Value-Not-Spam`, `Pipeline-Truth`), `ExternalMessage` confirmation rule, `roadmapDoNotPromise`, and active deal/memory digest into spawned child subagents via `SubagentStart`.
  - Verify JSON validity of `hooks/claude-hooks.json` and dry-run both hooks with empty `{}` JSON on stdin (`echo '{}' | node hooks/session-start.js` and `echo '{}' | node hooks/subagent-start.js`), confirming valid `hookSpecificOutput` JSON output.

- [ ] Implement `hooks/prompt.js` (`UserPromptSubmit` command parser & dispatcher):
  - Parses `/dealmaker`, `/quota`, `/quinn`, `/quincy` (plus `@` and `$` prefixes and `stop dealmaker` / `dealmaker off` / `quota off`) for:
    - Levels: `lite`, `full`, `paranoid`, `ultra` (alias for `paranoid`), `off`
    - Personas: `persona quinn|quincy` or direct `/quinn`, `/quincy`
    - ICP & Pipeline commands: `icp [summary]`, `deal [add|list|stage ...]`, `notpromise [item]` (adds to `roadmapDoNotPromise`), `pipeline` (renders pipeline truth scorecard & flags deals missing `verifiedExitCriteria` or low ICP scores), `inbox <summary>` (appends a censored `prospect-gap` to `.rainmaker-inbox.jsonl`)
    - 3-Tier Memory Inspector commands: `memory [list|pin <id>|unpin <id>|forget <id>|reset [bucket]]`
    - Crew & Sharing commands: `crew` (displays active Crew Universe peer stores), `share [on|off]` (toggles Git sharing of `.dealmaker.json`)
    - Skill shortcuts: `/dealmaker-icp`, `/dealmaker-outreach`, `/dealmaker-discovery`, `/dealmaker-proposal`, `/dealmaker-pipeline`, `/dealmaker-memory`
  - Exports `{ parseCommand, handleSubcommand }` and runs `main()` when executed directly.
  - Verify `node -e "const p = require('./hooks/prompt'); console.log(p.parseCommand('/dealmaker paranoid'), p.parseCommand('/quincy'), p.parseCommand('/dealmaker memory list'))"` returns expected command objects.

- [ ] Implement native adapters for **Pi / Oh My Pi** (`pi-extension/package.json`, `pi-extension/index.js`) and **OpenCode / Kilo Code** (`.opencode/plugins/dealmaker.mjs`):
  - `pi-extension/package.json`: `"name": "dealmaker-pi-extension"`, `"private": true`, `"type": "module"`, `"main": "./index.js"`.
  - `pi-extension/index.js`: ESM module using `createRequire(import.meta.url)` to load `../hooks/lib.js` and `../hooks/ledger.js`. Renders a live TUI status strip (`● 💼 dealmaker(quinn): FULL · <activeDeals> deals · 🔒 ExtConfirm`), registers `/dealmaker`, `/quota`, and all `/dealmaker-*` skill commands with argument completions, and hooks `session_start`, `agent_start`, `agent_end`, and `before_agent_start` to inject ensemble-aware rules, `.dealmaker.json` digest, and 3-Tier Memory context.
  - `.opencode/plugins/dealmaker.mjs`: ESM plugin (`id: 'dealmaker'`) loading bundled skills from `../../skills/`, registering the `dealmaker` command, hooking `context` and `compaction` events, and implementing `server()` config + `experimental.chat.system.transform`.
  - Verify both ESM modules import cleanly with `node --input-type=module -e "import('./pi-extension/index.js').then(()=>import('./.opencode/plugins/dealmaker.mjs')).then(()=>console.log('ESM_OK'))"`.
