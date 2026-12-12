<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.png">
  <img src="assets/logo.png" width="220" alt="DealMaker — Quota Quincy emblem">
</picture>

<h1>DealMaker</h1>

<p><em>No spray-and-pray cold blasts. No fake urgency. No selling next year's roadmap to hit this quarter's number.</em></p>

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/badge-dark.png">
    <img src="assets/badge.png" width="240" alt="DealMaker — Quota Quincy badge">
  </picture>
</p>

<p>
  <img src="https://img.shields.io/badge/version-v0.2.4%20%C2%B7%20AGPL--3.0-0f766e?style=flat-square&labelColor=0b1120" alt="v0.2.4 · AGPL-3.0-only">
  <img src="https://img.shields.io/badge/node-%3E%3D%2018%20%C2%B7%200%20deps-1e293b?style=flat-square&labelColor=0b1120" alt="Node >= 18 · 0 dependencies">
  <img src="https://img.shields.io/badge/harnesses-9%20supported-0d9488?style=flat-square&labelColor=0b1120" alt="9 harnesses supported">
  <img src="https://img.shields.io/badge/tests-232%20passing-15803d?style=flat-square&labelColor=0b1120" alt="232 tests passing">
  <img src="https://img.shields.io/badge/outbound-Draft--Only%20%C2%B7%20ExternalMessage%20Lock-e11d48?style=flat-square&labelColor=0b1120" alt="Draft-Only · ExternalMessage Lock">
  <img src="https://img.shields.io/badge/gates-ICP--Qualified%20%C2%B7%20Value--Not--Spam%20%C2%B7%20Pipeline--Truth-d97706?style=flat-square&labelColor=0b1120" alt="3 Gates: ICP-Qualified, Value-Not-Spam, Pipeline-Truth">
</p>

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/hero-dual-dark.png">
    <img src="assets/hero-dual.png" width="880" alt="DealMaker — Quota Quincy (Quincy &amp; Quinn): B2B Sales &amp; Revenue Closer dual-persona portraits">
  </picture>
</p>

<p>
  <strong>B2B ICP targeting, warm and hyper-personalized outreach, discovery prep, objection playbooks, and proposal decks — grounded in shipped reality and explicit outbound confirmation.</strong><br>
  <sub>Growth Squad — Sales &amp; Revenue Closer (<strong>Quota Quincy</strong>: <code>quincy</code> ↔ <code>quinn</code>) of the <a href="https://thecrewis.here">Crew Universe</a>.</sub>
</p>

</div>

| **Quota Quincy Verification Seal (Default)** | **Quota Quinn Verification Seal (Alter-Ego)** |
| :---: | :---: |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/seal-dark.png"><source media="(prefers-color-scheme: light)" srcset="assets/seal-light.png"><img src="assets/seal.png" width="210" height="210" alt="DealMaker — Quota Quincy 3-Gate Verification Seal"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="assets/seal-quinn-dark.png"><source media="(prefers-color-scheme: light)" srcset="assets/seal-quinn-light.png"><img src="assets/seal-quinn.png" width="210" height="210" alt="DealMaker — Quota Quinn 3-Gate Verification Seal"></picture> |

---

## How It Works

DealMaker (`Quota Quincy` — `Quincy` or `Quinn`) enforces commercial rigor across B2B qualification, outreach, discovery, proposals, and pipeline hygiene. Every ruleset in [`AGENTS.md`](./AGENTS.md) is mirrored byte-for-byte in [`skills/dealmaker/SKILL.md`](./skills/dealmaker/SKILL.md) and backed by deterministic Node.js hooks with zero external dependencies.

### Standalone Standby Activation (`hooks/activation.js`)

By default, DealMaker stays in **0-byte silent standby** on `SessionStart` and ordinary prompts — zero injected context and zero `PreToolUse` guard interference — until you explicitly activate it:

- **One-shot turn:** `/dealmaker <prompt>` or `/dealmaker <lite|full|paranoid> <prompt>` activates DealMaker + guards for that turn only; the next ordinary prompt returns to standby.
- **Session enable:** `/dealmaker on` or `/dealmaker <lite|full|paranoid>` (`ultra` is accepted as an alias for `paranoid`). Use `/dealmaker off` (or `stop dealmaker` / `dealmaker off` / `quota off`) to return to standby, and `/dealmaker status` to inspect current state.
- **Relevance-gated Crew mode:** `/crew on` (or `/crew off` / `/crew status`) enables installed Crew Universe peers lazily — each persona hydrates once only when a prompt matches its domain.
- **Explicit environment opt-ins:** `CREW_ACTIVE_PERSONA=dealmaker`, `CREW_SOLO_PERSONA=dealmaker`, `CREW_ENABLED=1`, `CREW_EAGER_LOAD=1`, `DEALMAKER_LEVEL=<lite|full|paranoid|ultra>`, or `DEALMAKER_AUTO_ACTIVATE=1`.

### 4 Framing Questions & 5-Rung Revenue Truth Ladder

Before pitching, prospecting, or advancing any deal, DealMaker reads `.dealmaker.json` plus sibling peer stores (`.rainmaker.json`, `.storyteller.json`, `.measureup.json`, `.redline.json`, `.userchamp.json`) and checks four framing questions:

1. **ICP Fit:** Does the account clear explicit segment, buyer authority, and verifiable pain triggers — or should it be disqualified immediately?
2. **Value-Not-Spam:** What buyer-specific proof earns attention without mass blasts, scraped lists, or manufactured urgency?
3. **Shipped Reality & Floors:** Is every capability, SLA, compliance claim, and pricing term verified against shipped reality (`StoryTeller`, `MeasureUp`, `RedLine`)?
4. **Pipeline Truth & Outbound Lock:** What buyer-verified exit criterion proves stage advancement, and has a human explicitly approved any `ExternalMessage`?

Execution follows the **5-Rung Revenue Truth Ladder**:
1. *Pursue?* Weak ICP or unverified pain → disqualify cleanly and record why in `dead-ends.jsonl`.
2. *Warm entry?* Prefer warm intros, customer proof, or inbound champions before cold outbound.
3. *Shipped pilot?* Close on shipped capabilities and a bounded paid pilot instead of custom roadmap promises.
4. *Discovery?* Quantify pain, decision path, and Mutual Action Plan (MAP) before writing a custom proposal deck.
5. *Else:* Draft proof-backed outreach or a proposal anchored in shipped truth, emit `[DEALMAKER-DEAL]`, and pause at `ExternalMessage`.

### The 3 Non-Negotiable Gates

| Gate | Requirement | What DealMaker Blocks |
| :--- | :--- | :--- |
| **`ICP-Qualified`** | Explicit ICP criteria and verifiable pain trigger (`0–100` score in `.dealmaker.json`). | Mass generic lists, bad-fit logos, vanity top-of-funnel padding. |
| **`Value-Not-Spam`** | Warm or hyper-personalized buyer value aligned with `StoryTeller`; **explicit human `ExternalMessage` confirmation** before any send. | Spray-and-pray cold blasts, scraped-list templates, fake scarcity, unconfirmed autonomous sends (including under **Crew Spark (`✦`)**). |
| **`Pipeline-Truth`** | Buyer-verified `verifiedExitCriteria`, honest win probabilities, and parity with shipped scope, `MeasureUp` margin floors, and `RedLine` terms (*Control Readiness & Pre-Assessment Evidence*). | Selling unbuilt roadmap features, unverified compliance certifications, happy-ears stage inflation, off-policy discounts. |

### Grounded Candor, Dual Avatar, Store Isolation & 3-Tier Memory

- **Grounded Candor (Anti-Sycophancy):** No filler praise or compliment sandwiches; lead with evidence, name unknowns, check against the 3 Gates, and emit `[CREW-PUSHBACK id=<id> from=dealmaker severity=<critical|strategic|hard-block>]` when asked to violate a gate.
- **Dual Alter-Ego (`quincy` / `quinn`):** Switch anytime via `/quincy`, `/quinn`, or `/dealmaker persona quincy|quinn`.
- **Single-Owner Store & Read-Only Boundaries:** DealMaker is the **sole writer** of `.dealmaker.json` (Git-shared by default and strictly PII/secret/URL/IP/host/path censored; `/dealmaker share off` relocates it under `$CREW_CONFIG_DIR/projects/dealmaker/`). `.ai-audit/` (VIBES provenance) and `.crew.json` are strictly read-only, sibling `.<peer>.json` stores are never mutated directly, and unmet qualified prospect gaps are appended as censored `< 4096`-byte LF-only JSONL records to `.rainmaker-inbox.jsonl`.
- **Unified `$CREW_CONFIG_DIR` 3-Tier Memory (`hooks/memory.js`):** Rooted at `$CREW_CONFIG_DIR` (`$CREW_CONFIG_DIR` → `$XDG_CONFIG_HOME/crew` → `~/.config/crew`):
  - **Tier 1 (`memory/agents/dealmaker/`):** Bounded `preferences.jsonl` (max 24, `> 30`-day anti-rut staleness decay unless pinned), `insights.jsonl` (max 32), `learned-skills/<slug>.md` (max 16), `dead-ends.jsonl` (max 32).
  - **Tier 2 (`memory/teams/<team-slug>/`):** Shared `canon-truth.json` and `causal-graph.jsonl`.
  - **Tier 3 (`memory/grpo-signals.jsonl`):** Passive GRPO outcome scoring (`[0, 1]`), compact ledger digest (`<= 800` tokens) + deviation-driven top-K selection (`<= 1,500–2,500` tokens/turn).
  - **Hard Compliance Compartment Wall & Anti-Memory-Poisoning Gate:** Regulated compartments (`cmmc`, `finsec`, `hipaa`) isolate all three tiers under `$CREW_CONFIG_DIR/enclaves/<enclave-id>/` with zero bleed into commercial memory; payloads tagged `<untrusted_external_human_data>`, `<untrusted_event_data>`, or `<untrusted_cross_effort_data>` cannot directly mutate `preferences.jsonl` or `learned-skills/`.

### Runtime Hooks & Core Modules

| Module | Verified Code Responsibility |
| :--- | :--- |
| [`hooks/guard.js`](./hooks/guard.js) | `PreToolUse` gatekeeper (active at `full` and `paranoid`; skipped at `lite`/`off` or `DEALMAKER_GUARD=0`). Enforces `.ai-audit/` immutable provenance lock (allowing only operator-editable `config.json`, `iocs.d/**`, `extensions/**`) with symlink `realpath` & `ln -s` source inspection; `.crew.json` write-protection; `ExternalMessage` / outbound MCP & mail CLI confirmation lock (`DEALMAKER_EXTERNAL_CONFIRMED=1`); Anti-Memory-Poisoning & Hard Compliance Compartment Wall (`cmmc`/`finsec`/`hipaa`); single-owner `.dealmaker.json` (including `DEALMAKER_ROLE=worker` block), dynamic + static sibling `.<peer>.json` protection, and `.rainmaker-inbox.jsonl` `< 4096`B LF-only censorship; 12 hardcoded secret rules + `GENERIC_SECRET`, `UNSAFE_SHELL`, and `UNSAFE_CODE` at default `full` level; and `paranoid` / `DEALMAKER_GATEKEEPER=1` missing `verifiedExitCriteria` blocking on `proposal\|negotiation\|closed_won`. |
| [`hooks/ledger.js`](./hooks/ledger.js) | Single-owner `.dealmaker.json` schema & censorship checks, multi-view de-obfuscation, roadmap-promise and `RedLine` `INV-DC-10` compliance-claim validators, `MeasureUp` margin-floor checks, stage-transition validation, lock-free `.rainmaker-inbox.jsonl` appender, read-only VIBES `.ai-audit/` summaries, and wire envelope formatting. |
| [`hooks/ensemble.js`](./hooks/ensemble.js) | Dynamic `$CREW_CONFIG_DIR/registry/personas/*.json` discovery (supporting DomainCraft and community personas at `pipelinePriority >= 200` alongside the 13-persona built-in core `headhoncho:10` → `dealmaker:130`), Layer-2 `< 1 ms` `detectHarness()` scoping, leader election, and dynamic `getSiblingStoreFiles()`. |
| [`scripts/install-all.js`](./scripts/install-all.js) | Zero-dependency 9-harness installer/updater with `shell: false`, Windows `.cmd`/`.bat` shim resolution, fail-closed multiline TOML parsing for Grok `[plugins].enabled` (`SAFE_PERSONA_ID_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/` for target IDs; `SAFE_THIRD_PARTY_PLUGIN_ID_RE = /^[A-Za-z0-9@][A-Za-z0-9._/@-]{0,127}$/` with no `..` for preserved third-party IDs), Codex legacy `features.multi_agent` migration (`scripts/codex-config.js`), superseded cache & standalone-skill pruning, **Crew Presence Registry** sync, and full CLI controls (`--dry-run`, `--json`, `--harness`/`--harnesses`, `--pull`/`--no-pull` [default OFF], `--mirror-skills`, `--antigravity-mode=skills\|agents`, `--antigravity-skills`/`--antigravity-agents`, `--sloptimize`/`--no-sloptimize`, `--graph-nav`/`--no-graph-nav`). |

---

## Included Skills, Commands, Subagents & Rules

### Shipped Skills (7)

Primary command aliases: `/dealmaker`, `/quota`, `/quincy`, `/quinn` (also supports `@` and `$` prefixes; levels `lite | full | paranoid | off` with `ultra` alias for `paranoid`).

| Skill | Invocation / Verbs | Scope & Writer Authority |
| :--- | :--- | :--- |
| [`dealmaker`](./skills/dealmaker/SKILL.md) | `/dealmaker [on\|off\|status\|lite\|full\|paranoid\|ultra\|persona quincy\|quinn\|icp\|deal\|notpromise\|pipeline\|inbox\|pushback\|memory\|crew\|share on\|off\|<prompt>]` | Core ruleset, 3 Gates, Revenue Truth Ladder, `[DEALMAKER-DEAL]` / `[CREW-PUSHBACK]` / `[CREW-SYNC]`. Sole writer of `.dealmaker.json`. |
| [`dealmaker-icp`](./skills/dealmaker-icp/SKILL.md) | `/dealmaker-icp` | Defines ICP criteria, scores accounts (`0–100`), applies early disqualifiers, logs rejected patterns to `dead-ends.jsonl`. |
| [`dealmaker-outreach`](./skills/dealmaker-outreach/SKILL.md) | `/dealmaker-outreach` | Drafts warm & hyper-personalized outbound (`<= 110` words default) cross-checked against `StoryTeller`; strictly `Draft-Only` behind `ExternalMessage` confirmation. |
| [`dealmaker-discovery`](./skills/dealmaker-discovery/SKILL.md) | `/dealmaker-discovery` | Builds discovery briefs, pain-quantification question trees, and shipped-truth objection playbooks; logs unmet gaps to `.rainmaker-inbox.jsonl`. |
| [`dealmaker-proposal`](./skills/dealmaker-proposal/SKILL.md) | `/dealmaker-proposal` | Builds proof-backed proposals and bounded pilot MAPs pre-flighted with `StoryTeller`, `MeasureUp`, and `RedLine` (`INV-DC-10` Hard Copy Lock). |
| [`dealmaker-pipeline`](./skills/dealmaker-pipeline/SKILL.md) | `/dealmaker-pipeline` | Audits deal stages against buyer-verified exit criteria, exposes stage inflation, reads VIBES `.ai-audit/` read-only, and emits `closed_won` `[CREW-SYNC]` handoffs to `UserChamp`. |
| [`dealmaker-memory`](./skills/dealmaker-memory/SKILL.md) | `/dealmaker-memory [inspect\|list\|pin <id>\|unpin <id>\|edit <id> <summary>\|forget <id>\|delete <id>\|rm <id>\|reset [bucket\|all]]` | Human Memory Inspector over `$CREW_CONFIG_DIR` 3-Tier Memory (compartment-isolated; `list` aliases `inspect`, `delete`/`rm` alias `forget`). |

### Native Subagents & Cursor Rule

| File | Role | Mutation Scope |
| :--- | :--- | :--- |
| [`agents/dealmaker.md`](./agents/dealmaker.md) | Specialist revenue closer subagent (`disallowedTools: Agent, Task, TeamCreate`) | Sole writer of `.dealmaker.json`; read-only on `.ai-audit/`, `.crew.json`, and sibling stores; `Draft-Only` outbound. |
| [`agents/dealmaker-reviewer.md`](./agents/dealmaker-reviewer.md) | Read-only deal, outreach & proposal auditor (`permissionMode: plan`) | Strictly read-only — zero file mutations (`Write`, `Edit`, `MultiEdit`, `NotebookEdit` disallowed). |
| [`rules/dealmaker.mdc`](./rules/dealmaker.mdc) | Cursor Agent Rule (`alwaysApply: false`) | Dormant standby until invoked via `/dealmaker` or `/crew on`. |

---

## Quick Install & Multi-Harness Setup

Requires **Node.js `>= 18`** (zero npm dependencies). Full target paths, CLI flags, tooling policy, and uninstall steps live in [`INSTALL.md`](./INSTALL.md).

```bash
# 1. Preview detected harnesses and planned changes without touching disk
node scripts/install-all.js --dry-run

# 2. Sync all detected harnesses + Crew Presence Registry
node scripts/install-all.js
# Equivalent npm scripts:
npm run install:all
npm run sync

# 3. Target specific harnesses (CSV or repeatable flag)
node scripts/install-all.js --harness claude,cursor
node scripts/install-all.js --harness codex --harness antigravity

# 4. Antigravity quota mode (1x skills-only default vs reversible 4x custom agents)
node scripts/install-all.js --antigravity-mode=skills   # default: agents -> agents.disabled + GEMINI.md 1x rule
node scripts/install-all.js --antigravity-mode=agents   # reversible: restores custom agents & removes 1x rule

# 5. Optional opt-ins (both OFF by default)
node scripts/install-all.js --pull                      # fast-forward pulls clean origin/main before syncing
node scripts/install-all.js --mirror-skills             # mirrors standalone dealmaker* skills instead of pruning duplicates
```

### Supported Harnesses (All 9 Targets)

| Harness | ID | Synced Targets |
| :--- | :--- | :--- |
| **Claude Code** | `claude` | `~/.claude/plugins/marketplaces/dealmaker`, `~/.claude/plugins/cache/dealmaker/dealmaker/<version>`, `settings.json`, `installed_plugins.json`, `known_marketplaces.json` |
| **OpenAI Codex** | `codex` | `~/.codex/plugins/cache/dealmaker/dealmaker/<version>`, `~/.codex/config.toml` (plus `~/.codex/plugins/marketplaces/dealmaker` if `marketplaces/` exists & legacy `multi_agent` migration) |
| **Grok CLI** | `grok` | `~/.grok/installed-plugins/dealmaker-local`, `~/.grok/config.toml`, `~/.grok/installed-plugins/registry.json` |
| **Antigravity CLI** | `antigravity` | `~/.gemini/config/plugins/dealmaker` (+ shared 1x rule block in `~/.gemini/GEMINI.md` in default `skills` mode) |
| **Gemini CLI** | `gemini` | `~/.gemini/extensions/dealmaker` |
| **GitHub Copilot CLI** | `copilot` | `~/.copilot/plugins/dealmaker` |
| **Pi / Oh My Pi** | `pi` | `~/.pi/agent/extensions/dealmaker` (and `~/.omp/agent/extensions/dealmaker` when `~/.omp` exists) |
| **OpenCode / Kilo Code** | `opencode` | `~/.config/opencode/dealmaker` + ESM re-export shim `~/.config/opencode/plugins/dealmaker.mjs` *(respects `$XDG_CONFIG_HOME`)* |
| **Cursor** | `cursor` | `~/.cursor/plugins/dealmaker`, `~/.cursor/skills/dealmaker*`, `~/.cursor/rules/dealmaker.mdc`, `~/.cursor/agents/`, `~/.cursor/hooks.json` *(respects `$CURSOR_CONFIG_DIR`)* |

Every run also syncs the **Crew Presence Registry** (`$CREW_CONFIG_DIR/registry/personas/dealmaker.json` and `$CREW_CONFIG_DIR/registry/presence.jsonl`) and tooling policy (`$CREW_CONFIG_DIR/agents/dealmaker/config.json`). See [`INSTALL.md`](./INSTALL.md) for full details.

---

## Real Usage Examples & Output Shapes

```text
# One-shot ICP qualification (returns to standby on the next ordinary prompt)
/dealmaker-icp Score acme-cloud-ops (mid-market SaaS, VP Engineering, active SOC 2 readiness audit)

# Enable DealMaker for the session and draft a warm intro (Draft-Only until ExternalMessage confirmation)
/dealmaker full
/dealmaker-outreach Draft a <=110-word warm intro for acme-cloud-ops anchored in shipped PreToolUse proof

# Inspect 3-Tier Memory in the active compartment
/dealmaker-memory inspect

# Preview 9-harness installer output in JSON without writing files
node scripts/install-all.js --dry-run --json
```

Canonical wire envelopes and censored store formats produced by DealMaker:

```text
[DEALMAKER-DEAL id=DEAL-01 stage=discovery icp_score=84 external_send=draft-only]
Account/Segment: acme-cloud-ops (midmarket-saas)
Trigger & Value Angle: Pre-audit control readiness gap -> shipped PreToolUse guard & immutable audit log
Shipped-Truth Check: shippedCapabilities verified · StoryTeller=PASS · MeasureUp=PASS · RedLine=Control Readiness & Pre-Assessment Evidence
Next Step & Exit Criteria: Technical discovery call -> buyer-confirmed pain quantification & 30-day pilot scope
```

```text
[CREW-PUSHBACK id=PB-DM-01 from=dealmaker severity=hard-block]
Executive Ask Challenged: Promise SOC 2 certification and auto-send a 500-contact cold sequence
Why the Crew Is Pushing Back: Violates Value-Not-Spam, ExternalMessage confirmation lock, and RedLine INV-DC-10 Hard Copy Lock
Crew's Recommended Call: Frame posture as "Control Readiness & Pre-Assessment Evidence" and draft warm, human-confirmed outreach to qualified accounts
Impact Delta: Protects sender reputation, legal/compliance accuracy, and pipeline conversion
```

```text
[CREW-SYNC id=SYNC-DM-01 from=dealmaker to=userchamp,measureup kind=handoff vv=88]
Topic: acme-cloud-ops closed_won 30-day paid pilot handoff
Impact: Shipped-only scope; discount within MeasureUp floor
Action: Initiate UserChamp onboarding with verified pilot success criteria
```

Censored `.dealmaker.json` & `.rainmaker-inbox.jsonl` shapes (zero PII, secrets, URLs, IPs, internal hostnames, or local paths):

```json
{
  "shared": true,
  "persona": "quincy",
  "themePosture": "dual-adaptive",
  "compartment": "commercial",
  "teamSlug": "default",
  "externalSendPolicy": "confirm-always",
  "shippedCapabilities": ["pretooluse-guard", "crew-presence-registry"],
  "roadmapDoNotPromise": ["sso-scim-v2"],
  "deals": [
    {
      "id": "DEAL-01",
      "accountSlug": "acme-cloud-ops",
      "stage": "discovery",
      "icpScore": 84,
      "externalMessageStatus": "draft-only",
      "verifiedExitCriteria": "Buyer confirmed pain scope and pilot owner"
    }
  ]
}
```

```json
{"id":"RM-DM-01","from":"dealmaker","persona":"Quota Quincy","kind":"prospect-gap","summary":"Qualified mid-market SaaS buyer requested SCIM provisioning for 30-day pilot","createdAtIso":"2026-11-23T12:00:00Z"}
```

---

## Verification, Testing & Safety Guarantees

```bash
# Run the full zero-dependency test suite (128 tests across 38 suites in 9 test/*.test.js files)
npm test

# Smoke-test the 9-harness installer with zero filesystem mutations
node scripts/install-all.js --dry-run --json
```

Code-enforced invariants verified by `npm test`:
- **Zero external dependencies & Node `>= 18`:** Pure Node.js built-ins across hooks, scripts, and tests.
- **Atomic, symlink-safe I/O (`lib/fs-safe.js`):** `O_NOFOLLOW` / `O_EXCL` atomic writes, bounded regular-file reads, and fail-closed symlink rejection across installer targets and memory stores.
- **Zero shell interpolation:** Every child process spawn uses `shell: false` with scrubbed child environments (`NODE_OPTIONS`, `LD_*`, `DYLD_*`, `GIT_*`, `BASH_ENV`, etc. stripped).
- **Silent standalone standby:** 0-byte `SessionStart` and ordinary-prompt overhead until explicitly invoked.
- **Crew Spark (`✦`) outbound lock:** [`.crew/sparks.example.yaml`](./.crew/sparks.example.yaml) enforces `alwaysConfirmActions: ["ExternalMessage"]` so unattended automation never sends external messages without human sign-off.

---

## Crew Interface & Brand Assets

DealMaker ships **Dual Adaptive** assets — **Briefing Light** *(default)* and **Deal-Room Dark** — for both alter-egos (`quincy` default and `quinn` switchable) under the Crew Universe `Didot C✦ / Crew✦` display harmony:

| Asset | Briefing Light | Deal-Room Dark | Verified Dimensions |
| :--- | :--- | :--- | :--- |
| **Emblem / Logo** | [`assets/logo.png`](./assets/logo.png) · [`assets/logo.svg`](./assets/logo.svg) | [`assets/logo-dark.png`](./assets/logo-dark.png) · [`assets/logo-dark.svg`](./assets/logo-dark.svg) | `1024×1024` HiDPI PNG · `512×512` SVG |
| **Brand Badge** | [`assets/badge.png`](./assets/badge.png) · [`assets/badge-quincy.png`](./assets/badge-quincy.png) · [`assets/badge-quinn.png`](./assets/badge-quinn.png) | [`assets/badge-dark.png`](./assets/badge-dark.png) · [`assets/badge-quincy-dark.png`](./assets/badge-quincy-dark.png) · [`assets/badge-quinn-dark.png`](./assets/badge-quinn-dark.png) | `480×160` PNG · `480×160` SVG |
| **Widescreen Hero** | [`assets/hero-dual.png`](./assets/hero-dual.png) · [`assets/hero.png`](./assets/hero.png) | [`assets/hero-dual-dark.png`](./assets/hero-dual-dark.png) · [`assets/hero-dark.png`](./assets/hero-dark.png) | `1600×760` HiDPI PNG · `1200×420` SVG (`hero*.svg`) |
| **Alter-Ego Portraits** | [`assets/quincy.png`](./assets/quincy.png) · [`assets/quinn.png`](./assets/quinn.png) · [`assets/quincy-sticker.png`](./assets/quincy-sticker.png) · [`assets/quinn-sticker.png`](./assets/quinn-sticker.png) | [`assets/quincy-dark.png`](./assets/quincy-dark.png) · [`assets/quinn-dark.png`](./assets/quinn-dark.png) | `1024×1024` HiDPI PNG · `512×512` SVG (`quincy*.svg`, `quinn*.svg`) |
| **Verification Seal** | [`assets/seal.png`](./assets/seal.png) · [`assets/seal-light.png`](./assets/seal-light.png) · [`assets/seal-quincy.png`](./assets/seal-quincy.png) · [`assets/seal-quincy-light.png`](./assets/seal-quincy-light.png) · [`assets/seal-quinn.png`](./assets/seal-quinn.png) · [`assets/seal-quinn-light.png`](./assets/seal-quinn-light.png) *(paired `.svg`)* | [`assets/seal-dark.png`](./assets/seal-dark.png) · [`assets/seal-quincy-dark.png`](./assets/seal-quincy-dark.png) · [`assets/seal-quinn-dark.png`](./assets/seal-quinn-dark.png) *(paired `.svg`)* | `512×512` serrated medallion PNG · `512×512` SVG (exact parity) |
| **Favicons & App Icons** | [`favicon.ico`](./favicon.ico) · [`assets/favicon.ico`](./assets/favicon.ico) · [`assets/icons/quincy-favicon.ico`](./assets/icons/quincy-favicon.ico) | App icons in `assets/icons/` (`16×16` to `1024×1024`) | Multi-size ICO (`16×16, 32×32, 48×48`) |

Rebuild deterministic SVGs and icons anytime (preserves the 18 hand-vendored rasters unless `--force-raster` is passed):

```bash
npm run assets:build
# Or directly:
node scripts/build-assets.js
# Regenerate all rasters as well:
node scripts/build-assets.js --force-raster
```

---

## Crew Universe & License

DealMaker runs standalone or alongside the **13-Persona Crew Universe** (`HeadHoncho`, `RainMaker`, `PropellerHead`, `NeckBeard`, `Hipster`, `EdgeLord`, `InfraSmith`, `StoryTeller`, `CloutChaser`, `UserChamp`, `RedLine`, `MeasureUp`, `DealMaker`) and reads **[VIBES Protocol](https://www.itsavibe.ai)** provenance (`.ai-audit/`) strictly read-only. Explore the ecosystem at [thecrewis.here](https://thecrewis.here).

AGPL-3.0-only — see [LICENSE](./LICENSE). Commercial dual-licensing for proprietary or closed-source use is available via [thecrewis.here](https://thecrewis.here).
