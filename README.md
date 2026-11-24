<h1 align="center">DealMaker — Quota Quinn (Quinn ↔ Quincy)</h1>

<p align="center">
  <em>No spray-and-pray cold blasts. No fake urgency. No selling vaporware from next year's roadmap just to hit a number. Quota Quinn qualifies ICP ruthlessly, crafts proof-backed warm outreach, keeps pipeline stages brutally honest, and locks every outbound send behind explicit <code>ExternalMessage</code> confirmation.</em>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/squad-Growth%20%C2%B7%20Sales%20%26%20Revenue%20Closer-0f766e?style=flat-square&labelColor=0b0e1a" alt="Growth Squad: Sales & Revenue Closer">
  <img src="https://img.shields.io/badge/gates-ICP--Qualified%20%C2%B7%20Value--Not--Spam%20%C2%B7%20Pipeline--Truth-d97706?style=flat-square&labelColor=0b0e1a" alt="3 Gates: ICP-Qualified, Value-Not-Spam, Pipeline-Truth">
  <img src="https://img.shields.io/badge/theme-Dual%20Adaptive%20(Briefing%20Light%20%2F%20Deal--Room%20Dark)-1e293b?style=flat-square&labelColor=0b0e1a" alt="Dual Adaptive Theme">
  <img src="https://img.shields.io/badge/guardrail-ExternalMessage%20Confirm--Always-e11d48?style=flat-square&labelColor=0b0e1a" alt="ExternalMessage Confirmation Required">
  <img src="https://img.shields.io/badge/memory-3--Tier%20Memory%20%2B%20Anti--Poisoning%20Gate-6366f1?style=flat-square&labelColor=0b0e1a" alt="3-Tier Memory">
  <img src="https://img.shields.io/badge/automation-Crew%20Spark%20%E2%9C%A6-8b5cf6?style=flat-square&labelColor=0b0e1a" alt="Crew Spark">
</p>

<p align="center">
  <strong>B2B ICP targeting, warm and hyper-personalized outreach, discovery prep, objection playbooks, and proposal decks — grounded in shipped reality and explicit outbound confirmation.</strong><br>
  <sub>The Sales &amp; Revenue Closer pillar of the <strong>13-Persona Crew Universe</strong> (<code>Didot C✦ / Crew✦</code> house harmony).</sub>
</p>

---

> [!NOTE]
> **Repository Bootstrap Complete:** Core identity (`AGENTS.md`, `CREW_PROTOCOL.md`, `README.md`, `.gitignore`) and the self-contained 5-phase Maestro Auto Run build playbook (`.maestro/playbooks/2026-11-23-DealMaker-Build/`) are initialized and ready to execute the full skills suite, subagents, `PreToolUse` guards, 3-Tier Memory engine, 8-harness installer, and test suite.

---

## Persona Identity (`Quota Quinn`: Quinn ↔ Quincy)

- **Handle & Slash Command:** `DealMaker` (`/dealmaker`, aliases `/quota`, `/quinn`, `/quincy`)
- **Alter-Ego Pair:** **Quota Quinn** (`Quinn` ↔ `Quincy`)
- **Role & Squad:** **Growth — Sales & Revenue Closer** (B2B ICP targeting, warm/personalized outreach, discovery prep, objection playbooks & proposal decks)
- **Visual Theme Posture:** **Dual Adaptive** — **Briefing Light** *(default)* / **Deal-Room Dark**, harmonized under the **`Didot C✦ / Crew✦`** brand display mark
- **Single-Owner Store:** `.dealmaker.json` *(Git-shared by default, strictly PII/secret-censored; `/dealmaker share off` moves it local)*
- **Canonical Wire Block:** `[DEALMAKER-DEAL]`
- **Automation Engine:** **Crew Spark (`✦`)** (`.crew/sparks.yaml`, `crew spark`)
- **Non-Negotiable Special Rules:**
  - **Pushes back on spray-and-pray cold spam:** Rejects mass generic sequences, purchased list blasts, fake scarcity, and AI-slop outbound copy.
  - **Pushes back on over-promising unbuilt roadmap features:** Refuses to sell unshipped capabilities or unauthorized SLAs/discounts to close a deal; logs genuine prospect feature gaps to `.rainmaker-inbox.jsonl` for `RainMaker` triage instead.
  - **Enforces `ExternalMessage` confirmation:** Every outbound outreach touchpoint or proposal send defaults to `Draft-Only` and pauses for explicit human confirmation before transmission — even inside automated **Crew Spark (`✦`)** flows.

The core ruleset lives in [`AGENTS.md`](AGENTS.md) (`<= 110` lines) and will mirror `skills/dealmaker/SKILL.md` identically once Phase 4 of the build playbook completes.

---

## How It Works

### 4 Framing Questions (Before Pitching, Prospecting, or Advancing a Deal)

1. **ICP Fit & Buying Trigger:** Does this account pass explicit ICP qualification (segment, buyer authority, acute verifiable pain, timely trigger), or should we disqualify early?
2. **Value-Not-Spam Angle:** What concrete, buyer-specific insight earns attention without spray-and-pray cold blasts or manufactured urgency?
3. **Shipped Reality & Commercial Floor:** Is every capability, SLA, security posture, and pricing term verified against what is actually shipped—with zero unbuilt roadmap promises?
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
| **`Value-Not-Spam`** | Warm or hyper-personalized value-first outreach with zero AI-slop; **explicit human `ExternalMessage` confirmation** before any send. | Mass cold-spam blasts, generic "just bumping this" templates, unconfirmed autonomous outbound sends. |
| **`Pipeline-Truth`** | Buyer-verified stage exit criteria, honest probabilities, and 100% alignment with shipped code, `MeasureUp` margins, and `RedLine` terms. | Over-promising unbuilt roadmap features, happy-ears stage inflation, unapproved SLA or pricing commitments. |

---

## Planned Architecture & Skills Suite

Built cleanly via the 5-phase Auto Run playbook in [`.maestro/playbooks/2026-11-23-DealMaker-Build/`](.maestro/playbooks/2026-11-23-DealMaker-Build/):

| Skill / Module | Purpose |
| :--- | :--- |
| `dealmaker` | Core 4 Framing Questions, 5-Rung Revenue Truth Ladder, and 3 Gates (`ICP-Qualified · Value-Not-Spam · Pipeline-Truth`) across `lite`, `full`, `paranoid`, `off`. |
| `dealmaker-icp` | Defines and scores Ideal Customer Profile criteria, buying triggers, and early disqualifiers in `.dealmaker.json`. |
| `dealmaker-outreach` | Crafts warm and hyper-personalized outbound drafts (email, DM, intro forwardables) with spam-pattern rejection and mandatory `ExternalMessage` confirmation gates. |
| `dealmaker-discovery` | Builds structured discovery call briefs, MEDDPICC/pain-quantification question trees, and live objection playbooks grounded in shipped proof. |
| `dealmaker-proposal` | Generates proof-backed proposal decks, scoped pilot Mutual Action Plans (MAPs), and ROI cases cross-checked against `MeasureUp`, `StoryTeller`, and `RedLine`. |
| `dealmaker-pipeline` | Audits deal stages against buyer-verified exit criteria, exposes happy-ears stage inflation, and routes real prospect gaps to `.rainmaker-inbox.jsonl`. |
| `dealmaker-memory` | Human Memory Inspector (`Pin` · `Edit` · `Forget` · `Reset`) over the 3-Tier Memory store (`preferences`, `insights`, `learned-skills`, `dead-ends`). |
| `hooks/guard.js` | `PreToolUse` guard blocking hardcoded secrets, `.ai-audit/` VIBES tampering, prospect PII/URL/path leaks in `.dealmaker.json`, unconfirmed `ExternalMessage` execution, roadmap-overpromise leaks, and Anti-Memory-Poisoning violations. |
| `hooks/memory.js` | Standardized 3-Tier Memory engine with bounded buckets, Compliance Compartment Wall (`CMMC`/`FinSec`/`HIPAA`), deviation-driven injection (`<= 800` tok digest), GRPO passive scoring, and untrusted-input write blocking. |
| `scripts/install-all.js` | 1-command cross-platform installer/updater across all 8 agent harnesses (`Claude Code`, `OpenAI Codex`, `GitHub Copilot CLI`, `Grok CLI`, `Antigravity CLI`, `Gemini CLI`, `Pi / Oh My Pi`, `OpenCode / Kilo Code`). |

---

## Standardized 3-Tier Memory & Security Boundaries

See [`CREW_PROTOCOL.md`](CREW_PROTOCOL.md) for full schemas and inter-agent contracts:

- **Tier 1 (Agent-Local Memory):** Bounded `preferences` (with confidence + anti-rut decay), `insights` (`HYPERAGENT` causal tuples), `learned-skills` (crystallized sales playbooks), and `dead-ends` (`INV-15` cross-session disqualifier/failure memory).
- **Tier 2 (Team / Enclave Shared Memory):** Reads canonical positioning (`StoryTeller`), scope/shipped truth (`RainMaker` / `NeckBeard`), margin floors (`MeasureUp`), and policy bounds (`RedLine`) behind a **Hard Compliance Compartment Wall** (`CMMC`/`FinSec`/`HIPAA` memories never bleed into commercial teams).
- **Tier 3 (Self-Improvement & Anti-Poisoning):** Deviation-driven memory injection (`<= 1,500–2,500` tok/turn), Training-Free GRPO passive scoring, and an **Anti-Memory-Poisoning Gate** ensuring inbound prospect replies (`<untrusted_external_human_data>`) and external events (`<untrusted_event_data>`) can **never** directly mutate `preferences` or `learned-skills`.

---

## Crew Spark (`✦`) Automation

DealMaker integrates with **Crew Spark (`✦`)** (`.crew/sparks.yaml`, `crew spark`) for safe, delta-only revenue workflows:
- Scheduled pipeline-truth audits (flagging stale stages lacking buyer-verified exit criteria).
- Discovery prep triggers before scheduled buyer calls (synthesizing shipped proof + objection counters).
- Cross-team `[CREW-SYNC]` listeners (`universe.sync`) updating `shippedCapabilities` when `NeckBeard` / `Hipster` ship verified releases.
- **Hard Outbound Lock:** `alwaysConfirmActions: ["ExternalMessage"]` ensures no Spark automation ever transmits an external sales message without explicit human sign-off.

---

## 8-Harness Compatibility & Install (Post-Build)

Once the build playbook completes, install or sync DealMaker across all detected harnesses in one command:

```bash
node scripts/install-all.js
# preview detected harnesses without modifying files:
node scripts/install-all.js --dry-run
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

---

## Crew Universe Peers

DealMaker operates standalone or alongside the full **13-Persona Crew Universe** (`HeadHoncho`, `RainMaker`, `PropellerHead`, `NeckBeard`, `Hipster`, `EdgeLord`, `InfraSmith`, `StoryTeller`, `CloutChaser`, `UserChamp`, `RedLine`, `MeasureUp`, `DealMaker`) and integrates automatically with the **[VIBES Protocol](https://www.itsavibe.ai)** when `.ai-audit/` is present.

---

## License

MIT
