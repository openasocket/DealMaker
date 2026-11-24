# DealMaker Build — Phase 1: Package, Multi-Harness Manifests & Core Runtime

> **Effort:** Build the complete standalone, zero-dependency, 8-harness **`DealMaker`** (`Quota Quinn`: Quinn ↔ Quincy) Crew Universe plugin repository.
> **Playbook Mode:** Task-based (every `- [ ]` checkbox is fully self-contained and machine-executable in a fresh agent context).
> **Canonical References:** Read `AGENTS.md`, `CREW_PROTOCOL.md`, and `README.md` in the repository root before executing any task.
> **Shared Description Pitch (must match identically across all manifests and `README.md`):**
> `B2B ICP targeting, warm and hyper-personalized outreach, discovery prep, objection playbooks, and proposal decks — grounded in shipped reality and explicit outbound confirmation.`

## Tasks

- [ ] Create `LICENSE` (MIT License, copyright `DealMaker contributors`), `SPEC.md`, and `package.json` in the repository root:
  - `SPEC.md` documents the full DealMaker repository layout, Single-Owner `.dealmaker.json` schema, 3-Tier Memory contract (`preferences`, `insights`, `learned-skills`, `dead-ends` + Hard Compliance Compartment Wall + Anti-Memory-Poisoning Gate), `PreToolUse` guard rules (`ExternalMessage` confirmation, anti-spam, roadmap-overpromise check, PII/secret censorship, VIBES `.ai-audit/` immutability), **Crew Spark (`✦`)** integration (`.crew/sparks.yaml`, `crew spark`), and verification criteria (`npm test` passing with zero dependencies, `AGENTS.md` === `skills/dealmaker/SKILL.md` body `<= 110` lines, zero local paths).
  - `package.json` sets `"name": "dealmaker"`, `"version": "0.1.0"`, `"private": true`, the exact shared description pitch above, `"license": "MIT"`, `"repository": "https://github.com/openasocket/DealMaker"`, `"engines": { "node": ">=18" }`, `"pi": "./pi-extension/index.js"`, `"bin": { "dealmaker-sync": "./scripts/install-all.js" }`, and scripts `"test": "node --test test/*.test.js"`, `"sync": "node scripts/install-all.js"`, `"install:all": "node scripts/install-all.js"`.
  - Verify `node -e "JSON.parse(require('fs').readFileSync('package.json','utf8'))"` exits 0 and no local filesystem paths appear in `SPEC.md`.

- [ ] Create all 8-harness plugin manifests using the exact shared description pitch and matching the Crew Persona Contract split-hook layout (no `hooks` key in root `plugin.json`, `skills/plugin.json`, or `.github/plugin/plugin.json`):
  - `plugin.json` (`name: "dealmaker"`, `description`, `skills: "./skills"`)
  - `skills/plugin.json` (`name: "dealmaker"`, `version: "0.1.0"`, `description`)
  - `gemini-extension.json` (`name: "dealmaker"`, `version: "0.1.0"`, `description`, `contextFileName: "AGENTS.md"`)
  - `.claude-plugin/plugin.json` (`name: "dealmaker"`, `version: "0.1.0"`, `description`, `author: { "name": "dealmaker contributors" }`, `keywords: ["sales", "b2b-icp", "outreach", "revenue-closer", "pipeline-truth", "multi-agent-crew", "crew-spark", "vibes"]`, `hooks: ["./hooks/claude-hooks.json"]`)
  - `.claude-plugin/marketplace.json` (`$schema`, `name: "dealmaker"`, `description`, `owner`, `plugins: [{ name: "dealmaker", description, source: "./", category: "growth" }]`)
  - `.codex-plugin/plugin.json` (`name: "dealmaker"`, `version: "0.1.0"`, `description`, `skills: "./skills/"`, `hooks: "./hooks/claude-hooks.json"`)
  - `.github/plugin/plugin.json` (`name: "dealmaker"`, `version: "0.1.0"`, `description`, `skills: "skills/"`)
  - `.github/copilot-instructions.md` referencing `AGENTS.md` and summarizing DealMaker's 3 Gates (`ICP-Qualified`, `Value-Not-Spam`, `Pipeline-Truth`) and `ExternalMessage` confirmation rule
  - `.grok-plugin/marketplace.json` (`name: "dealmaker"`, `plugins: [{ name: "dealmaker", description, source: "./skills", category: "growth" }]`)
  - Verify every created JSON file parses cleanly via a single `node -e` script and check that `hooks` exists ONLY in `.claude-plugin/plugin.json` and `.codex-plugin/plugin.json`.

- [ ] Implement `hooks/ensemble.js` and `hooks/lib.js` with zero external dependencies (Node built-ins only):
  - `hooks/ensemble.js`: supports all 13 Universal Crew personas in `CREW_PIPELINE_ORDER` (`headhoncho`, `rainmaker`, `propellerhead`, `neckbeard`, `hipster`, `edgelord`, `infrasmith`, `storyteller`, `cloutchaser`, `userchamp`, `redline`, `measureup`, `dealmaker`) and `CREW_STORE_FILES` mapping each to `.<id>.json`. Implements `detectCrewEnsemble(selfId, cwd, env)` (respecting `CREW_SOLO_PERSONA=dealmaker`, checking Claude, Codex, Antigravity, Gemini, OpenCode, Grok, and workspace store files) and `formatEnsembleRules(rawRulesText, ensembleInfo)` adapting the mandatory 3-line footer so multi-persona installs never stack competing footers.
  - `hooks/lib.js`: exports `LEVELS = ['lite', 'full', 'paranoid']`, `DEFAULT_LEVEL = 'full'`, `PERSONAS = ['quinn', 'quincy']`, `DEFAULT_PERSONA = 'quinn'`, `normalizeLevel` (`ultra` -> `paranoid`), `normalizePersona` (`quinn`, `quota` -> `quinn`; `quincy` -> `quincy`), `personaLabel` (`Quota Quinn (Quinn)` / `Quota Quinn (Quincy)`), `defaultLevel` (`DEALMAKER_LEVEL` env or `~/.config/dealmaker/config.json`), `defaultPersona` (`DEALMAKER_PERSONA`), per-session atomic state files (`DEALMAKER_STATE_DIR` or `os.tmpdir()/dealmaker-<uid>` with SHA-256 hashed session IDs, mode `0o700`/`0o600`), `recordGuardBlock`/`readGuardStats`, bounded `readInput` (`4 MB` cap + timeout), `emitContext`, `emitDeny`, `rules(level, persona)` loading `skills/dealmaker/SKILL.md` (with fallback to `AGENTS.md`), and re-exports `detectCrewEnsemble` and `formatEnsembleRules`.
  - Verify `node -e "const lib = require('./hooks/lib'); console.log(lib.personaLabel('quinn'), lib.personaLabel('quincy'), lib.normalizeLevel('ultra'))"` executes cleanly with zero errors.
