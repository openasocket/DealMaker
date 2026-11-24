# DealMaker Build — Phase 5: 8-Harness Installer, Test Suite & End-to-End Verification

> **Effort:** Build the 1-command cross-platform 8-harness installer/updater (`scripts/install-all.js`), write comprehensive unit, adversarial security, 3-Tier Memory, and parity tests (`test/hooks.test.js`, `test/memory.test.js`, `test/portable.test.js`), and verify 100% passing `npm test` and dry-run installer output.
> **Playbook Mode:** Task-based (every `- [ ]` checkbox is fully self-contained and machine-executable in a fresh agent context).
> **Canonical References:** Read `AGENTS.md`, `SPEC.md`, `CREW_PROTOCOL.md`, `hooks/lib.js`, `hooks/ledger.js`, `hooks/memory.js`, `hooks/guard.js`, `hooks/prompt.js`.

## Tasks

- [ ] Implement `scripts/install-all.js` (1-command cross-platform auto-discovery installer & updater for `openasocket/DealMaker` across Windows, macOS, and Linux):
  - Mirrors the multi-plugin coexistence safety architecture of the Crew Universe: syncs `AGENTS.md`, `README.md`, `SPEC.md`, `CREW_PROTOCOL.md`, `LICENSE`, `package.json`, `plugin.json`, `gemini-extension.json`, `.claude-plugin`, `.codex-plugin`, `.github`, `.grok-plugin`, `.opencode`, `.crew`, `pi-extension`, `agents`, `skills`, `hooks`.
  - Auto-detects and updates all 8 harnesses safely without clobbering sibling Crew plugins: **Claude Code**, **OpenAI Codex**, **Grok CLI** (merging `enabled = [...]` cleanly in `~/.grok/config.toml`), **Antigravity CLI** (`~/.gemini/config/plugins/dealmaker`), **Gemini CLI** (`~/.gemini/extensions/dealmaker`), **GitHub Copilot CLI**, **Pi / Oh My Pi**, and **OpenCode / Kilo Code** (`~/.config/opencode/plugins/dealmaker.mjs`).
  - Supports `--dry-run` and `--json` flags, uses argument-array `spawnSync` (zero shell injection), and exports `{ findBinaryOnPath, mergeGrokEnabledPluginsToml, syncAllHarnesses, formatSyncReport }`.
  - Verify `node scripts/install-all.js --dry-run --json` exits 0 and outputs valid JSON listing all 8 harnesses.

- [ ] Write `test/memory.test.js` using Node's built-in `node:test` and `node:assert` covering every 3-Tier Memory invariant:
  - Tier 1 bounded buckets (`preferences`, `insights` HYPERAGENT causal tuples, `learnedSkills`, `deadEnds` `INV-15`) enforce capacity caps, deduplication, and anti-rut staleness decay while protecting pinned preferences.
  - Tier 2 **Hard Compliance Compartment Wall**: verifies `cmmc`, `finsec`, and `hipaa` memories are strictly rejected from being injected, merged, or exported into `commercial` or cross-enclave contexts.
  - Tier 3 **Anti-Memory-Poisoning Gate (`Memory Write Authority`)**: verifies payloads containing `<untrusted_external_human_data>`, `<untrusted_event_data>`, `<untrusted_cross_effort_data>`, or `sourceTrust: 'untrusted'` are deterministically blocked from mutating `preferences` or `learnedSkills`.
  - Deviation-driven memory selection stays within `DIGEST_CHAR_BUDGET`, GRPO passive scoring updates `grpoScore` monotonically within `[0, 1]`, and Human Memory Inspector (`pin`, `edit`, `forget`, `reset`) works end-to-end.
  - Run `node --test test/memory.test.js` until 100% green.

- [ ] Write `test/hooks.test.js` using `node:test` and `node:assert` covering DealMaker's ledger, guard, prompt, ensemble, and installer contracts:
  - `hooks/ledger.js`: ICP scoring (`QUALIFIED`, `BORDERLINE`, `DISQUALIFIED`, instant `0` on disqualifier), spam-pattern detection (blocks spray-and-pray templates and fake urgency), roadmap-overpromise detection against `roadmapDoNotPromise`, `Pipeline-Truth` stage transition validation, strict censorship of secrets/emails/phones/URLs/IPs/internal hostnames/local paths, Git share on/off toggle in a temp git repo, `.rainmaker-inbox.jsonl` append-only gap logging, and canonical `[DEALMAKER-DEAL]` wire formatting.
  - `hooks/guard.js`: blocks hardcoded secrets, blocks VIBES `.ai-audit/` write/edit/bash tampering (including `../` traversal), blocks unconfirmed `ExternalMessage` outbound sends (e.g. SendGrid/Mailgun/HubSpot/SMTP curl or `"externalMessageStatus": "sent"`) while allowing them when `DEALMAKER_EXTERNAL_CONFIRMED=1`, blocks worker writes when `DEALMAKER_ROLE=worker`, blocks untrusted-wrapper poisoning of `memory.preferences` / `memory.learnedSkills`, blocks cross-compartment leaks, and enforces `verifiedExitCriteria` in `paranoid` mode.
  - `hooks/prompt.js`, `hooks/ensemble.js`, and `scripts/install-all.js`: parses all `/dealmaker`, `/quota`, `/quinn`, `/quincy`, `memory`, `pipeline`, `notpromise`, `share`, and `crew` commands; verifies Singleton vs. 13-Persona Ensemble leader election; tests `mergeGrokEnabledPluginsToml` preserving sibling Crew plugins alongside `dealmaker`.
  - Run `node --test test/hooks.test.js` until 100% green.

- [ ] Write `test/portable.test.js` and run the full repository verification suite:
  - Verifies exact repository layout matching `SPEC.md` (all manifests, hooks, adapters, 7 skills, 2 agents, `.crew/universe-links.json`, `.crew/sparks.example.yaml`, `scripts/install-all.js`, `LICENSE`).
  - Verifies split-hook contract (`hooks/hooks.json` absent; `hooks/claude-hooks.json` present and referenced ONLY by `.claude-plugin/plugin.json` and `.codex-plugin/plugin.json`).
  - Verifies `AGENTS.md` and `skills/dealmaker/SKILL.md` body after YAML frontmatter are byte-for-byte identical and `<= 110` lines, contain required verbatim DealMaker/Quota Quinn rules (`ICP-Qualified`, `Value-Not-Spam`, `Pipeline-Truth`, `ExternalMessage`, `Crew Spark`), and contain zero forbidden terms (`CLAUDE_PLUGIN_ROOT`, `hookSpecificOutput`).
  - Verifies shared description pitch parity across all 10 manifests and `README.md`, verifies zero legacy `"Crew Cue"` naming in DealMaker sources/docs, and verifies zero local user/workspace filesystem paths across all tracked text files.
  - Run `npm test` and `node scripts/install-all.js --dry-run` and confirm 100% pass rate with zero warnings or errors.

## Manual Follow-Up (not executed by Auto Run)

- Design and generate bespoke Dual Adaptive brand art assets (`Briefing Light` default / `Deal-Room Dark` with `Didot C✦ / Crew✦` harmony) for Quota Quinn (`quinn` and `quincy` avatars, badges, seals, hero banner, and favicon) under `assets/`.
- Run `node scripts/install-all.js` (without `--dry-run`) once ready to install DealMaker across local AI coding harnesses.
- Copy `.crew/sparks.example.yaml` to `.crew/sparks.yaml` and customize account/calendar triggers if enabling live Crew Spark (`✦`) automations.
