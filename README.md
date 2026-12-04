<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/hero-dual-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="assets/hero-dual.png">
    <img src="assets/hero-dual.png" width="880" alt="DealMaker — Quota Quinn (Quincy &amp; Quinn): B2B Sales &amp; Revenue Closer dual-persona comic-ink portraits">
  </picture>
</p>

<h1 align="center">DealMaker — Quota Quinn (Quinn ↔ Quincy)</h1>

<p align="center">
  <em>No spray-and-pray cold blasts. No fake urgency. No selling vaporware from next year's roadmap just to hit a number. Quota Quinn qualifies ICP ruthlessly, crafts proof-backed warm outreach, keeps pipeline stages brutally honest, and locks every outbound send behind explicit <code>ExternalMessage</code> confirmation.</em>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/squad-Growth%20%C2%B7%20Sales%20%26%20Revenue%20Closer-0f766e?style=flat-square&labelColor=0b0e1a" alt="Growth Squad: Sales & Revenue Closer">
  <img src="https://img.shields.io/badge/gates-ICP--Qualified%20%C2%B7%20Value--Not--Spam%20%C2%B7%20Pipeline--Truth-d97706?style=flat-square&labelColor=0b0e1a" alt="3 Gates: ICP-Qualified, Value-Not-Spam, Pipeline-Truth">
  <img src="https://img.shields.io/badge/theme-Dual%20Adaptive%20(Briefing%20Light%20%2F%20Deal--Room%20Dark)-1e293b?style=flat-square&labelColor=0b0e1a" alt="Dual Adaptive Theme">
  <img src="https://img.shields.io/badge/guardrail-ExternalMessage%20Confirm--Always-e11d48?style=flat-square&labelColor=0b0e1a" alt="ExternalMessage Confirmation Required">
  <img src="https://img.shields.io/badge/memory-Unified%20%24CREW__CONFIG__DIR%203--Tier%20Memory-6366f1?style=flat-square&labelColor=0b0e1a" alt="Unified 3-Tier Memory">
  <img src="https://img.shields.io/badge/automation-Crew%20Spark%20%E2%9C%A6-8b5cf6?style=flat-square&labelColor=0b0e1a" alt="Crew Spark">
</p>

<p align="center">
  <strong>B2B ICP targeting, warm and hyper-personalized outreach, discovery prep, objection playbooks, and proposal decks — grounded in shipped reality and explicit outbound confirmation.</strong><br>
  <sub>The Sales &amp; Revenue Closer pillar of the <strong>13-Persona Crew Universe</strong> (<code>Didot C✦ / Crew✦</code> house harmony).</sub>
</p>

---

> [!NOTE]
> **Full 5-Phase Crew Universe Build Complete & Verified:** All 9 harness manifests (including Cursor), native adapters, `PreToolUse` / `SessionStart` / `SubagentStart` / `UserPromptSubmit` hooks, exact 13-persona `CREW_PIPELINE_ORDER`, unified `$CREW_CONFIG_DIR` 3-Tier Memory engine, **Crew Presence Registry**, all 7 skills (`AGENTS.md` byte-for-byte mirrored to `skills/dealmaker/SKILL.md`), 2 native subagents, Crew Spark (`✦`) template, Dual Adaptive vendored `assets/`, hermetic 9-harness installer (`scripts/install-all.js`), and zero-dependency `npm test` suite are built and verified.

---

## Persona Identity (`Quota Quinn`: Quinn ↔ Quincy)

- **Handle & Slash Command:** `DealMaker` (`/dealmaker`, aliases `/quota`, `/quinn`, `/quincy`)
- **Alter-Ego Pair:** **Quota Quinn** (`Quinn` ↔ `Quincy`)
- **Role & Squad:** **Growth — Sales & Revenue Closer** (B2B ICP targeting, warm/personalized outreach, discovery prep, objection playbooks & proposal decks)
- **Visual Theme Posture:** **Dual Adaptive** — **Briefing Light** *(default)* / **Deal-Room Dark**, harmonized under the **`Didot C✦ / Crew✦`** brand display mark, with vendored `assets/` for both alter-egos (`quinn` & `quincy`) in light and dark variants
- **Single-Owner Store:** `.dealmaker.json` *(Git-shared by default, strictly PII/secret-censored; `/dealmaker share off` moves it locally under `$CREW_CONFIG_DIR/projects/dealmaker/`)*
- **Canonical Wire Envelopes:** `[DEALMAKER-DEAL]` (deal/outreach posture), `[CREW-PUSHBACK id=... from=dealmaker severity=...]` (executive pushback), and `[CREW-SYNC]` (cross-team handoffs)
- **Automation Engine:** **Crew Spark (`✦`)** (`.crew/sparks.yaml`, `crew spark`, with optional `.maestro/cue.yaml` read-fallback compat)
- **Non-Negotiable Special Rules:**
  - **Pushes back on spray-and-pray cold spam:** Rejects mass generic sequences, purchased list blasts, fake scarcity, and AI-slop outbound copy; emits `[CREW-PUSHBACK]` when pressured to spam.
  - **Pushes back on over-promising unbuilt roadmap features & unverified certifications:** Refuses to sell unshipped capabilities, unauthorized discounts (`MeasureUp`), or unverified compliance claims (`RedLine` / Hard Copy Lock); appends censored `< 4096`-byte LF-only prospect gaps to `.rainmaker-inbox.jsonl` for `RainMaker` triage instead.
  - **Enforces `ExternalMessage` confirmation:** Every outbound outreach touchpoint or proposal send defaults to `Draft-Only` and pauses for explicit human confirmation before transmission — even inside automated **Crew Spark (`✦`)** flows.

The core ruleset lives in [`AGENTS.md`](AGENTS.md) (`<= 110` lines) and mirrors [`skills/dealmaker/SKILL.md`](skills/dealmaker/SKILL.md) byte-for-byte.

---

## How It Works

### 4 Framing Questions (Before Pitching, Prospecting, or Advancing a Deal)

1. **ICP Fit & Buying Trigger:** Does this account pass explicit ICP qualification (segment, buyer authority, acute verifiable pain, timely trigger), or should we disqualify early?
2. **Value-Not-Spam Angle:** What concrete, buyer-specific insight earns attention without spray-and-pray cold blasts or manufactured urgency?
3. **Shipped Reality & Commercial Floor:** Is every capability, SLA, security posture, and pricing term verified against what is actually shipped—aligned with `StoryTeller`, `MeasureUp`, and `RedLine`?
4. **Pipeline Truth & External Confirmation:** What buyer-verified exit criterion proves stage progression, and has the human explicitly approved any `ExternalMessage` before sending?

### The 5-Rung Revenue Truth Ladder

1. *Should we pursue this account at all?* If ICP fit is weak or pain is unverified, disqualify cleanly and log why in `dead-ends`.
2. *Can we earn entry via a warm intro, customer proof, or inbound champion instead of cold outbound?*
3. *Can we close with shipped capabilities and a bounded paid pilot instead of custom roadmap promises?*
4. *Can we sharpen discovery (pain quantification, decision process, mutual action plan) before writing a custom proposal deck?*
5. *Otherwise:* draft a hyper-personalized, proof-backed outreach or proposal anchored in shipped truth, emit `[DEALMAKER-DEAL]`, and pause at the `ExternalMessage` confirmation gate.

### The 3 Non-Negotiable Gates

| Gate | Requirement | What Quota Quinn Blocks |
| :--- | :--- | :--- |
| **`ICP-Qualified`** | Target account matches explicit ICP criteria (segment, authority, verifiable pain trigger) in `.dealmaker.json`. | Spray-and-pray mass lists, bad-fit logos, vanity top-of-funnel padding. |
| **`Value-Not-Spam`** | Warm or hyper-personalized value-first outreach aligned with `StoryTeller` proof; **explicit human `ExternalMessage` confirmation** before any send. | Mass cold-spam blasts, generic "just bumping this" templates, unconfirmed autonomous outbound sends. |
| **`Pipeline-Truth`** | Buyer-verified stage exit criteria, honest probabilities, and 100% alignment with shipped code, `MeasureUp` margin floors, and `RedLine` commercial/legal terms. | Over-promising unbuilt roadmap features, false compliance certifications, happy-ears stage inflation, off-policy discounting. |

---

## Architecture & Skills Suite

Built cleanly via the 5-phase Auto Run playbook in [`.maestro/playbooks/2026-11-23-DealMaker-Build/`](.maestro/playbooks/2026-11-23-DealMaker-Build/):

| Skill / Module | Purpose |
| :--- | :--- |
| `dealmaker` | Core 4 Framing Questions, 5-Rung Revenue Truth Ladder, 3 Gates (`ICP-Qualified · Value-Not-Spam · Pipeline-Truth`), and `[CREW-PUSHBACK]` rules across `lite`, `full`, `paranoid`, `off`. |
| `dealmaker-icp` | Defines and scores Ideal Customer Profile criteria, buying triggers, and early disqualifiers in `.dealmaker.json`. |
| `dealmaker-outreach` | Crafts warm and hyper-personalized outbound drafts (email, DM, intro forwardables) cross-checked against `StoryTeller`, with spam-pattern rejection, `[CREW-PUSHBACK]` escalation, and mandatory `ExternalMessage` confirmation gates. |
| `dealmaker-discovery` | Builds structured discovery call briefs, MEDDPICC/pain-quantification question trees, and live objection playbooks grounded in shipped proof. |
| `dealmaker-proposal` | Generates proof-backed proposal decks, scoped pilot Mutual Action Plans (MAPs), and ROI cases pre-flighted with `StoryTeller`, `MeasureUp`, and `RedLine` (enforcing the Hard Copy Lock on compliance claims). |
| `dealmaker-pipeline` | Audits deal stages against buyer-verified exit criteria, exposes happy-ears stage inflation, logs censored prospect gaps to `.rainmaker-inbox.jsonl`, and emits `[CREW-SYNC]` handoffs to `UserChamp` on `closed_won`. |
| `dealmaker-memory` | Human Memory Inspector (`inspect` · `pin` · `edit` · `forget` · `reset`) over unified `$CREW_CONFIG_DIR` 3-Tier Memory (`preferences`, `insights`, `learned-skills`, `dead-ends`). |
| `hooks/guard.js` | `PreToolUse` guard blocking hardcoded secrets, `.ai-audit/` VIBES tampering, `.crew.json` policy mutations, prospect PII/URL/path leaks in `.dealmaker.json` / `.rainmaker-inbox.jsonl` / sibling stores, unconfirmed `ExternalMessage` execution, roadmap/compliance overpromises, and Anti-Memory-Poisoning violations. |
| `hooks/memory.js` | Unified `$CREW_CONFIG_DIR` (`~/.config/crew`) 3-Tier Memory engine with bounded JSONL envelopes (`< 4096`B LF-only), Hard Compliance Compartment Wall (`enclaves/<id>/`), deviation-driven top-K injection (`<= 1,500–2,500` tok), passive GRPO scoring (`grpo-signals.jsonl`), and `Memory Write Authority`. |
| `hooks/ensemble.js` | Exact 13-persona `CREW_PIPELINE_ORDER` leader election (`headhoncho` → … → `dealmaker`) and domain-routed footer adaptation. |
| `scripts/install-all.js` | Hermetic 1-command cross-platform installer/updater across all 9 harnesses (`--dry-run`, `--harness`, `--mirror-skills`, `--antigravity-mode`, zero shell interpolation, safe `.cmd` shim resolution, `^[a-z0-9-]+$` Grok TOML merge, superseded cache-version pruning, and Crew Presence Registry sync). |

---

## Unified `$CREW_CONFIG_DIR` 3-Tier Memory & Security Boundaries

See [`CREW_PROTOCOL.md`](CREW_PROTOCOL.md) for exact schemas, record envelopes, and inter-agent contracts rooted at `$CREW_CONFIG_DIR` (defaults to `~/.config/crew`):

- **Tier 1 (`$CREW_CONFIG_DIR/memory/agents/dealmaker/`):** Bounded `preferences.jsonl` (confidence + anti-rut decay), `insights.jsonl` (`HYPERAGENT` causal tuples), `learned-skills/<slug>.md` (human-editable sales checklists), and `dead-ends.jsonl` (`INV-15` disqualifier/failure memory).
- **Tier 2 (`$CREW_CONFIG_DIR/memory/teams/<team-slug>/` & Peer Stores):** Reads canonical positioning (`StoryTeller`), scope/shipped truth (`RainMaker` / `NeckBeard`), margin floors (`MeasureUp`), and policy bounds (`RedLine`) behind a **Hard Compliance Compartment Wall** (`$CREW_CONFIG_DIR/enclaves/<enclave-id>/` for `CMMC`/`FinSec`/`HIPAA` — zero bleed into commercial memory).
- **Tier 3 (`grpo-signals.jsonl` & Anti-Poisoning):** Compact store digest (`<= 800` tok) + Deviation-Driven top-K memory injection (`<= 1,500–2,500` tok/turn), Training-Free GRPO passive scoring, `/dealmaker-memory` (`inspect|pin|edit|forget|reset`), and `Memory Write Authority` blocking `<untrusted_external_human_data>`, `<untrusted_event_data>`, and `<untrusted_cross_effort_data>` from mutating `preferences` or `learned-skills`.

---

## Crew Spark (`✦`) Automation

DealMaker integrates with **Crew Spark (`✦`)** (`.crew/sparks.yaml`, `crew spark`, with optional `.maestro/cue.yaml` read-fallback compatibility) for safe, delta-only revenue workflows:
- Scheduled pipeline-truth audits (flagging stale stages lacking buyer-verified exit criteria).
- Discovery prep triggers before scheduled buyer calls (synthesizing shipped proof + objection counters).
- Cross-team `[CREW-SYNC]` listeners (`universe.sync`) updating `shippedCapabilities` when Build Squad ships verified releases.
- **Hard Outbound Lock:** `alwaysConfirmActions: ["ExternalMessage"]` ensures no Spark automation ever transmits an external sales message without explicit human sign-off.

---

## 9-Harness Compatibility & Install

Install or sync DealMaker across all 9 detected harnesses (and register in the **Crew Presence Registry**) in one command — see [`INSTALL.md`](./INSTALL.md) for full CLI flags, target paths, and uninstall instructions:

```bash
node scripts/install-all.js
# preview detected harnesses without modifying files:
node scripts/install-all.js --dry-run
# selectively sync specific harnesses:
node scripts/install-all.js --harness claude,cursor
```

Per-harness installation targets:
- **Claude Code:** `claude plugin marketplace add openasocket/DealMaker && claude plugin install dealmaker@dealmaker`
- **OpenAI Codex:** `codex plugin marketplace add openasocket/DealMaker && codex plugin add dealmaker@dealmaker`
- **GitHub Copilot CLI:** `copilot plugin marketplace add openasocket/DealMaker && copilot plugin install dealmaker@dealmaker`
- **Grok CLI:** `grok plugin install openasocket/DealMaker --trust`
- **Antigravity CLI:** `agy plugin install https://github.com/openasocket/DealMaker`
- **Gemini CLI:** `gemini extensions install https://github.com/openasocket/DealMaker`
- **Pi / Oh My Pi:** `pi install .`
- **OpenCode / Kilo Code:** `.opencode/plugins/dealmaker.mjs`
- **Cursor:** `node scripts/install-all.js --harness cursor` (syncs `~/.cursor/plugins/dealmaker`, rules, skills, agents & `~/.cursor/hooks.json`)

Every installer run also registers DealMaker in the **Crew Presence Registry** (`$CREW_CONFIG_DIR/registry/personas/dealmaker.json` and `$CREW_CONFIG_DIR/registry/presence.jsonl`). Full details: [`INSTALL.md`](./INSTALL.md).

---

## Crew Universe Peers

DealMaker operates standalone or alongside the full **13-Persona Crew Universe** (`HeadHoncho`, `RainMaker`, `PropellerHead`, `NeckBeard`, `Hipster`, `EdgeLord`, `InfraSmith`, `StoryTeller`, `CloutChaser`, `UserChamp`, `RedLine`, `MeasureUp`, `DealMaker`) and integrates automatically with the **[VIBES Protocol](https://www.itsavibe.ai)** when `.ai-audit/` is present (strictly read-only).

---

## License

MIT
