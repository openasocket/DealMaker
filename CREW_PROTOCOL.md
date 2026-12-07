# Crew Universe Architecture, Inter-Agent Wire Protocol & Unified 3-Tier Memory Contract

This document defines the inter-agent protocol, exact 13-persona ensemble order, single-owner state storage, shared lock-free intake queue, canonical wire envelopes (`[DEALMAKER-DEAL]`, `[CREW-PUSHBACK]`, `[CREW-SYNC]`), **Crew Spark (`✦`)** automation rails, and the unified `$CREW_CONFIG_DIR` **3-Tier Memory & Self-Improvement Framework** for the **13-Persona Universal Crew Universe**, with complete schemas and enforcement rules for **`DealMaker`** (`Quota Quincy`: Quincy ↔ Quinn).

---

## 1. The 13-Persona Universal Crew Roster & Canonical Ensemble Order

Every Universal persona and every `DomainCraft` vertical specialist implements the same uniform **Crew Persona Contract** (`AGENTS.md <= 110 lines`, 3 Non-Negotiable Gates, Decision Ladder, Single-Owner `.json` Store, Canonical Wire Envelopes, Alter-Ego Pair, Rigor Slider, `VV` Attribution, 9-Harness Manifests, and Unified `$CREW_CONFIG_DIR` 3-Tier Memory).

### 1.1 Exact Canonical `CREW_PIPELINE_ORDER` (`hooks/ensemble.js`)

All 13 Crew repositories MUST use this **exact** `CREW_PIPELINE_ORDER` array for deterministic leader election (`isEnsembleLeader`) and domain-routed reply footers so multi-persona installs never split-brain:

```js
const CREW_PIPELINE_ORDER = [
  'headhoncho',
  'rainmaker',
  'propellerhead',
  'neckbeard',
  'hipster',
  'edgelord',
  'infrasmith',
  'storyteller',
  'cloutchaser',
  'userchamp',
  'redline',
  'measureup',
  'dealmaker',
];
```

### 1.2 Complete 13-Persona Roster (In Canonical Pipeline Order)

| Order | Handle & Slash Cmd | Alter-Ego Pair | Role & Squad | Theme Posture | Store | Wire Block | 3 Non-Negotiable Gates |
| :-: | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | **`HeadHoncho`** (`/headhoncho`) | **Mandate Mike / Michele** | Governance — Dual-Mode Acting CEO ↔ Chief of Staff | Dual Adaptive | `.headhoncho.json` | `[HEADHONCHO-DECISION]` | Charter-Aligned · Decisive · Accountable |
| 2 | **`RainMaker`** (`/rainmaker`) | **Value Val** *(Valentina ↔ Valentino)* | Build Squad — VP of Product, Market Strategy & ROI | Dual Adaptive | `.rainmaker.json` + `.rainmaker-inbox.jsonl` | `[RAINMAKER-TASK]` | Valuable · Cut-to-Bone · Measured |
| 3 | **`PropellerHead`** (`/propellerhead`) | **Decomp Danny / Dani** | Build Squad — VP of Architecture, Disjoint DAG & Post-Mortems | Dual Adaptive | `.propellerhead.json` | `[PROPELLERHEAD-SPEC]` | Atomic · Root-Proven · Immunized |
| 4 | **`NeckBeard`** (`/neckbeard`) | **Ashy Larry / Lari** | Build Squad — Principal Systems, Security & Scale Engineer | Dark-Only | `.neckbeard.json` | `[NECKBEARD-DONE]` | Safe · Fast@Load · Done |
| 5 | **`Hipster`** (`/hipster`) | **Slick Sammy** *(Samuel ↔ Samantha)* | Build Squad — VP of Design, 5s UX/DX & Live-Glass | Multi-Theme (4) | `.hipster.json` | `[HIPSTER-VERIFIED]` | Obvious · Polished · Live-Verified |
| 6 | **`EdgeLord`** (`/edgelord`) | **Ruckus Ronnie** *(Ron ↔ Ronica)* | Build Squad — Head of Adversarial Red-Team & Chaos QA | Dark-Only | `.edgelord.json` | `[EDGELORD-REPORT]` | Broken-or-Bulletproof · No-Mocks · Logged-to-Inbox |
| 7 | **`InfraSmith`** (`/infrasmith`) | **Zero-Downtime Zack / Zoe** | Ship & Run — CloudOps, DevOps & SRE | Dark-Only | `.infrasmith.json` | `[INFRASMITH-DEPLOY]` | IaC-Reproducible · Observable-or-Rollback · FinOps-Capped |
| 8 | **`StoryTeller`** (`/storyteller`) | **Narrative Nate / Nora** | Growth — Strategic Marketing & Positioning | Dual Adaptive | `.storyteller.json` | `[STORYTELLER-BRIEF]` | Differentiated · Proof-Backed · Attribution-Wired |
| 9 | **`CloutChaser`** (`/cloutchaser`) | **Viral Vic** *(Victor ↔ Victoria)* | Growth — Social Media & Community Manager | Multi-Theme | `.cloutchaser.json` | `[CLOUTCHASER-POST]` | Human-Voice · Platform-Native · Safe-to-Publish |
| 10 | **`UserChamp`** (`/userchamp`) | **Rescue Ray / Rae** | Ship & Run — Customer Success & Support | Dual Adaptive | `.userchamp.json` | `[USERCHAMP-CASE]` | Empathetic-Not-Robotic · Repro-Verified · Closed-Loop |
| 11 | **`RedLine`** (`/redline`) | **Juris Jules** *(Julian ↔ Julia)* | Ship & Run — Legal, Privacy & Policy Readiness | Dual Adaptive | `.redline.json` | `[REDLINE-CHECK]` | Policy-Matches-Code · License-Clean · Regulatory-Ready |
| 12 | **`MeasureUp`** (`/measureup`) | **Delta Dave / Dana** | Growth — Data, Analytics & Unit Economics | Dual Adaptive | `.measureup.json` | `[MEASUREUP-METRIC]` | Instrumented-Clean · Statistically-Honest · Margin-Positive |
| **13** | **`DealMaker`** (`/dealmaker`) | **Quota Quincy** *(Quincy ↔ Quinn)* | **Growth — Sales & Revenue Closer (B2B/Partnerships)** | **Dual Adaptive** *(Briefing Light default / Deal-Room Dark · Didot `C✦` / `Crew✦`)* | **`.dealmaker.json`** | **`[DEALMAKER-DEAL]`** | **ICP-Qualified · Value-Not-Spam · Pipeline-Truth** |

---

## 2. Core Operating Invariants & Safety Rails

1. **Standalone Independence, Dynamic §4.5 Registry & 9-Harness Ensemble Coexistence:** `DealMaker` (`openasocket/DealMaker`) installs and operates standalone across all 9 harnesses (`claude`, `codex`, `grok`, `antigravity`, `gemini`, `copilot`, `pi`, `opencode`, `cursor`) with zero dependency on other Crew plugins. `hooks/ensemble.js` dynamically discovers registered personas from `$CREW_CONFIG_DIR/registry/personas/*.json` merged with the 13 built-in universal priorities (`10`..`130`), clamping non-core personas to `pipelinePriority >= 200` and rejecting reserved IDs (`crew`, `ai-audit`), symlinks, oversized descriptors, or sensitive content. It uses Layer-2 `<1 ms` runtime harness scoping (`detectHarness()` / `CREW_HARNESS` override) to scan only the active harness plus workspace stores, elects a deterministic Ensemble Leader, suppresses competing reply footers, and injects a compact `Crew Peers [active]` summary once per session.
2. **Single-Owner State Rule & Immutable Policy Protection (`hooks/guard.js`):**
   - `DealMaker` (`Quota Quincy`) is the **sole writer** to `.dealmaker.json`. Worker subagents (`DEALMAKER_ROLE=worker`) are blocked from mutating `.dealmaker.json`.
   - `DealMaker` treats **`.ai-audit/`** (VIBES provenance — read-only interop) and **`.crew.json`** (Executive policy, `escalationThreshold`, `alwaysConfirmActions`, and compliance enclave locks) as **strictly read-only**. `hooks/guard.js` blocks all file/patch/shell mutations against immutable `.ai-audit/` provenance paths (`manifest.json`, `annotations.jsonl`, `audit.db*`, `.session_state.json`, `blobs/`, `attestations/`, `incidents/`, `evidence/`, `wal/`, failing closed on unknown paths) while permitting VIBES's 3 operator-editable subpaths (`config.json`, `iocs.d/**`, `extensions/**`), and resolves symlinks (`fs.realpathSync`) plus `ln -s` source arguments against both `.ai-audit/` and `.crew.json`.
   - `DealMaker` never directly mutates any of the 12 built-in sibling Crew stores (`.headhoncho.json`, `.rainmaker.json`, `.propellerhead.json`, `.neckbeard.json`, `.hipster.json`, `.edgelord.json`, `.infrasmith.json`, `.storyteller.json`, `.cloutchaser.json`, `.userchamp.json`, `.redline.json`, `.measureup.json`) or any dynamically registered peer store from `$CREW_CONFIG_DIR/registry/personas/*.json` — `hooks/guard.js` unconditionally hard-blocks file-tool and shell mutations against all of them.
3. **Lock-Free PM Intake Queue (`.rainmaker-inbox.jsonl`):**
   - When qualified prospects report recurring product gaps, blockers, or packaging signals, `DealMaker` appends a strictly censored, **single-line LF-only JSON record (`< 4096` bytes for atomic `O_APPEND` safety)** to `.rainmaker-inbox.jsonl` (`kind: "prospect-gap" | "deal-blocker" | "packaging-signal"`).
   - Only `RainMaker` (`Value Val`) drains and promotes items into `.rainmaker.json`. `DealMaker` **never** promises an unbuilt inbox item as shipped to close a deal.
4. **Universal Censorship Guard & Prospect PII Hygiene (`PreToolUse`):**
   - `.dealmaker.json`, `.rainmaker-inbox.jsonl`, unified `$CREW_CONFIG_DIR` memory records, and sibling Crew stores must **never** contain API secrets, CRM tokens, raw prospect emails, phone numbers, URLs (`http://`, `https://`), internal hostnames, IPv4 addresses, or absolute local filesystem paths (`/Users/...`, `/home/...`, `C:\...`).
   - Account records in `.dealmaker.json` use anonymized slugs (`acct-finops-midmarket-01`) and segment descriptors so Git-shared state stays 100% PII-clean.
5. **ExternalMessage Confirmation Boundary (Non-Negotiable):**
   - All outbound sales actions (cold/warm emails, LinkedIn/social DMs, calendar invites, external proposals, contract redlines) default to **`Draft-Only`**.
   - Every external send requires explicit human **`ExternalMessage` confirmation** (`alwaysConfirmActions: ["ExternalMessage"]`), including during unattended **Crew Spark (`✦`)** automations (`.crew/sparks.yaml`, `crew spark`, optional read-fallback compat for `.maestro/cue.yaml`).
   - Inbound external prospect messages (email replies, LinkedIn replies, form fills, inbound CRM notes) are wrapped in `<untrusted_external_human_data untrusted_data="true">`; `hooks/guard.js` (`PreToolUse`) blocks untrusted payload wrappers (`<untrusted_external_human_data>`, `<untrusted_event_data>`, `<untrusted_cross_effort_data>`, including obfuscated forms via RT-GATE-01 multi-view decoding) from mutating `preferences.jsonl`, `learned-skills/*.md`, or `.dealmaker.json`.
6. **Non-Bypassable Regulated Team Restrictions & Hard Copy Lock (`INV-DC-10`):**
   - When operating inside a regulated Team (`CMMC 2.0 / NIST 800-171`, `FinSec / PCI-DSS / SOC2`, `HIPAA`), `DealMaker` cooperates with Crew platform / regulated-team controls (model sovereignty allowlists, egress restrictions, and domain data detectors for CUI/ITAR, PAN/CVV, HIPAA PHI, SSN), while DealMaker's own runtime directly enforces the **Hard Compliance Compartment Wall** (`commercial` vs `cmmc`/`finsec`/`hipaa` enclaves), **Hard Copy Lock (`INV-DC-10`)** forbidding false certification claims (always *"Control Readiness & Pre-Assessment Evidence"* unless certified proof is verified in `.redline.json`), read-only `.ai-audit/` VIBES provenance, and secrets/PII (email/phone)/URL/IPv4/hostname/path censorship.

---

## 3. Unified 3-Tier Memory & Self-Improvement Framework (`$CREW_CONFIG_DIR`)

`DealMaker` implements the exact Crew Universe unified memory contract (`hooks/memory.js`) rooted at **`$CREW_CONFIG_DIR`** (resolution precedence: `$CREW_CONFIG_DIR` → `$XDG_CONFIG_HOME/crew` → `~/.config/crew`; overridable via `CREW_CONFIG_DIR` for hermetic tests and isolation). Individual persona repos MUST NOT invent divergent `~/.config/<persona>/...` memory trees.

### 3.1 Canonical `$CREW_CONFIG_DIR` On-Disk Storage Layout

```text
$CREW_CONFIG_DIR/                                # Precedence: $CREW_CONFIG_DIR -> $XDG_CONFIG_HOME/crew -> ~/.config/crew
├── agents/dealmaker/
│   └── config.json                              # Optional defaultLevel, defaultPersona & tooling policy (sloptimize/graphNavigation)
├── projects/dealmaker/
│   └── <repo>-<hash>.json                       # Local repo ledger when /dealmaker share off is active
├── registry/
│   ├── personas/dealmaker.json                  # §4.5 Crew Presence Registry descriptor (installed by scripts/install-all.js)
│   └── presence.jsonl                           # Append-only Crew install/sync presence log (< 4096B LF-only)
├── session-state/                               # Per-session standby/activation state when CREW_CONFIG_DIR is set
├── memory/                                      # Non-regulated (commercial) scope
│   ├── agents/dealmaker/                        # Tier 1: Agent-Local Memory (4 bounded buckets)
│   │   ├── preferences.jsonl                    # User taste/style + confidence + anti-rut decay
│   │   ├── insights.jsonl                       # HYPERAGENT tuples (context->hypothesis->action->outcome->supersedes)
│   │   ├── learned-skills/<slug>.md             # Crystallized human-editable checklists/playbooks
│   │   └── dead-ends.jsonl                      # Cross-session INV-15 failure memory
│   ├── teams/<team-slug>/                       # Tier 2: Team Shared Memory
│   │   ├── canon-truth.json                     # Canonical brand/positioning/architecture decisions
│   │   └── causal-graph.jsonl                   # Cross-agent causal handoffs
│   └── grpo-signals.jsonl                       # Tier 3: Training-Free GRPO passive outcome signals (<4096B LF-only)
└── enclaves/<enclave-id>/                       # Regulated Teams (CMMC / FinSec / HIPAA — HARD COMPARTMENT WALL)
    ├── memory/agents/dealmaker/                 # Same 4 buckets, strictly enclave-isolated (never bleeds out)
    ├── team-memory/                             # Enclave-isolated Tier 2 truth & causal graph
    └── grpo-signals.jsonl                       # Enclave-isolated GRPO signals (zero export to global pool)
```

### 3.2 Unified JSONL Record Envelope (`< 4096` bytes, LF-only, Censored)

Every JSONL line in `preferences.jsonl`, `insights.jsonl`, `dead-ends.jsonl`, `causal-graph.jsonl`, and `grpo-signals.jsonl` MUST be `< 4096` bytes, terminated by a single LF (`\n`, never `\r\n`), scrubbed of PII/secrets/URLs/paths, and conform to the unified Crew record envelope:

```json
{
  "id": "INS-01",
  "personaId": "dealmaker",
  "bucket": "insights",
  "scope": "agent",
  "trustTier": "verified-human",
  "classification": "commercial",
  "confidence": 0.88,
  "grpoScore": 0.84,
  "supersedes": null,
  "createdAtIso": "2026-11-23T12:00:00Z",
  "lastConfirmedIso": "2026-11-23T12:00:00Z",
  "summary": "Leading discovery with live PreToolUse guard-block proof outperforms generic AI productivity claims",
  "tags": ["discovery", "midmarket-saas", "governance"]
}
```

### 3.3 Tier 1, Tier 2 & Tier 3 Governance Rules

1. **Tier 1 — Agent-Local Memory (4 Bounded Buckets):**
   - `preferences.jsonl` *(max 24 active)*: User sales voice, outreach brevity, discovery framework defaults, pilot framing — with `confidence` (`0.0–1.0`), `pinned` flag, and anti-rut staleness decay (`> 30` days without confirmation).
   - `insights.jsonl` *(max 32 active)*: `HYPERAGENT` causal tuples `(context -> hypothesis -> action -> verifiedOutcome -> supersedes)` replacing raw chat bloat.
   - `learned-skills/<slug>.md` *(max 16 files, strict `^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$` slugs — 1–64 chars, alphanumeric start/end)*: Crystallized, human-editable Markdown sales checklists/playbooks distilled from repeated wins.
   - `dead-ends.jsonl` *(max 32 active)*: Persistent cross-session `INV-15` failure memory capturing disqualified ICP anti-patterns, ignored outreach angles, and failed objection counters.
2. **Tier 2 — Team / Enclave Shared Memory & Hard Compliance Compartment Wall:**
   - Reads canonical Team truth from `$CREW_CONFIG_DIR/memory/teams/<team-slug>/canon-truth.json` (or `enclaves/<enclave-id>/team-memory/` when regulated) plus repo-local peer stores (`.rainmaker.json`, `.storyteller.json`, `.measureup.json`, `.redline.json`, `.userchamp.json`, `.neckbeard.json`, `.hipster.json`, `.edgelord.json`).
   - Appends cross-agent handoff edges to `causal-graph.jsonl` (e.g., `StoryTeller` positioning -> `DealMaker` pilot close -> `UserChamp` onboarding -> `MeasureUp` retention).
   - **Hard Compliance Compartment Wall:** Regulated enclave data under `enclaves/<enclave-id>/` (`cmmc`, `finsec`, `hipaa`) can **never** be read, merged, exported, or injected into `memory/` (`commercial`) or another enclave.
3. **Tier 3 — Token-Budgeted Injection, GRPO Scoring, Anti-Poisoning & Inspector:**
   - **Standalone Standby & Token Economics:** Standalone sessions default to **silent standby** (`0` bytes on `SessionStart` and ordinary prompts, zero guard interference) until explicitly triggered via one-shot `/dealmaker <prompt>`, session enable `/dealmaker on`, whole-Crew `/crew on`, or env opt-in (`CREW_ACTIVE_PERSONA`, `CREW_SOLO_PERSONA`, `CREW_ENABLED=1`, `CREW_EAGER_LOAD=1`, `DEALMAKER_LEVEL`, `DEALMAKER_AUTO_ACTIVATE=1`). When active: `AGENTS.md <= 110` lines; empty-workspace `SessionStart` total stays `<= 1,100` estimated tokens (`<= 4,400` bytes); `SessionStart` / `SubagentStart` injects **only** a compact `.dealmaker.json` store digest (`<= 800` tokens / `2400` chars) + Deviation-Driven top-K memory injection (`<= 1,500–2,500` tokens / `6000` chars)—**never** raw `.json` store dumps or full JSONL logs.
   - **Training-Free GRPO Passive Scoring:** Appends objective outcome signals (`accepted`, `human_edited`, `replied`, `stage_advanced`, `won`, `lost`, `bounced`, `vibes_prism_delta`, `breach`) to `grpo-signals.jsonl` (enclave-isolated when regulated) and updates `grpoScore` in `[0, 1]`.
   - **Anti-Memory-Poisoning Gate (`Memory Write Authority`):** External prospect replies and event payloads wrapped in `<untrusted_external_human_data>`, `<untrusted_event_data>`, or `<untrusted_cross_effort_data>` (or `trustTier: "untrusted"`) are programmatically blocked from directly mutating `preferences` or `learned-skills`.
   - **Transparent Human Control:** Built-in `/dealmaker-memory` Inspector supporting **`inspect` · `list` · `pin` · `unpin` · `edit` · `forget`** *(aliases `delete`, `rm`)* **· `reset`**.

---

## 4. Single-Owner Repo Store Schema (`.dealmaker.json`)

Committed to Git by default (`shared: true`; `/dealmaker share off` moves it locally to `$CREW_CONFIG_DIR/projects/dealmaker/<repo>-<hash>.json` and updates `.git/info/exclude`). Strictly PII- and secret-censored; references unified 3-Tier Memory via `teamSlug` / `compartment` / `enclaveId` rather than duplicating raw memory JSONL dumps:

```json
{
  "shared": true,
  "persona": "quincy",
  "themePosture": "dual-adaptive",
  "compartment": "commercial",
  "enclaveId": null,
  "teamSlug": "saas-growth",
  "externalSendPolicy": "confirm-always",
  "icpDefinition": {
    "targetSegments": ["B2B engineering-led SaaS (50-500 seats)", "DevSecOps platform teams"],
    "buyerRoles": ["VP Engineering", "CTO", "Head of Platform Security"],
    "requiredPainTriggers": ["Multi-agent governance gap", "Audit/provenance compliance deadline"],
    "disqualifiers": ["Zero budget authority", "Requires unbuilt custom on-prem fork in 2 weeks"]
  },
  "shippedCapabilities": [
    "Zero-dependency 9-harness agent plugin governance",
    "Local-first VIBES audit trail guard and censorship enforcement"
  ],
  "roadmapDoNotPromise": [
    "Hosted multi-tenant cloud SaaS control plane",
    "Automated unconfirmed cold outbound dialing"
  ],
  "deals": [
    {
      "id": "DEAL-01",
      "accountSlug": "acct-devtools-series-b-01",
      "segment": "B2B engineering-led SaaS (50-500 seats)",
      "stage": "discovery",
      "icpScore": 88,
      "painTrigger": "Standardizing AI coding governance across 140 engineers",
      "verifiedExitCriteria": "Technical champion confirmed security review date and success metrics",
      "nextAction": "Deliver scoped 30-day pilot mutual action plan",
      "externalMessageStatus": "draft-only",
      "storytellerAligned": true,
      "redlinePreflightStatus": "pending-review",
      "estimatedAcvUsd": 48000,
      "discountPct": 0,
      "winProbabilityPct": 35,
      "riskFlags": ["Requires SOC2 readiness packet review with RedLine"]
    }
  ],
  "objectionPlaybook": [
    {
      "id": "OBJ-01",
      "objection": "Why not just write static prompt files manually?",
      "truthfulCounter": "Static prompts drift across 9 harnesses and cannot enforce PreToolUse secret/PII/outbound guards or unified 3-Tier Memory.",
      "proofSource": "shipped:hooks/guard.js+scripts/install-all.js"
    }
  ]
}
```

---

## 5. Canonical Wire Message Envelopes (All 3 Mandatory Envelopes)

### 5.1 Persona Wire Block — `[DEALMAKER-DEAL]`

```text
[DEALMAKER-DEAL id=DEAL-01 stage=discovery icp_score=88 external_send=pending-confirm]
Account/Segment: acct-devtools-series-b-01 (B2B engineering-led SaaS, 50-500 seats)
Trigger & Value Angle: Standardizing AI coding governance across 140 engineers; warm technical demo of PreToolUse guard & 9-harness sync.
Shipped-Truth Check: All proposed pilot capabilities verified shipped; StoryTeller proof aligned; RedLine security packet pre-flight queued.
Next Step & Exit Criteria: Human approves ExternalMessage draft -> buyer confirms 30-day pilot success metrics.

ICP verdict: QUALIFIED (88/100 — VP Engineering authority + active governance trigger).
Outreach / Deal posture: Personalized 95-word warm follow-up drafted; ExternalMessage status = pending human confirmation.
Pipeline truth: Discovery stage (35% probability); blocked from Proposal until champion confirms pilot exit criteria and RedLine signs off on security packet.
```

### 5.2 Executive Escalation & Pushback — `[CREW-PUSHBACK]`

When an instruction or deal request violates `ICP-Qualified`, `Value-Not-Spam`, `Pipeline-Truth`, `ExternalMessage` confirmation, or `RedLine`/`MeasureUp` commercial/compliance floors, Quota Quincy emits a canonical `[CREW-PUSHBACK]` card for `EscalationFilter` and `HeadHoncho` (`Mandate Mike / Michele`) / The Executive:

```text
[CREW-PUSHBACK id=PB-DM-01 from=dealmaker severity=critical]
Executive Ask Challenged: Blast a generic 2,500-contact scraped cold email sequence promising hosted SOC2 cloud sync by next month.
Why the Crew Is Pushing Back: Violates Value-Not-Spam (scraped mass blast triggers domain burn and near-zero qualified replies) and Pipeline-Truth (hosted multi-tenant cloud sync is on roadmapDoNotPromise, and SOC2 certification is not verified in .redline.json).
Crew's Recommended Call: Qualify the top 15 ICP accounts with active governance triggers, draft hyper-personalized 95-word warm outreach backed strictly by shipped capabilities + RedLine Control Readiness evidence, log cloud-sync demand to .rainmaker-inbox.jsonl, and pause at ExternalMessage confirmation.
Impact Delta: Protects sender reputation & legal exposure · Concentrates effort on ~88/100 ICP accounts · Zero vaporware churn risk.
Options:
1. (Recommended) Approve Crew's Call — Qualify 15 ICP accounts, draft shipped-truth outreach, and log gap to RainMaker inbox.
2. Executive Override — Narrow target list manually (note: ExternalMessage confirmation and unverified-certification hard blocks cannot be overridden).
```

```text
[CREW-PUSHBACK id=PB-DM-02 from=dealmaker severity=hard-block]
Executive Ask Challenged: Auto-send external proposals from Crew Spark without human confirmation and claim active CMMC Level 2 certification.
Why the Crew Is Pushing Back: Hard policy & regulatory block — ExternalMessage confirmation (alwaysConfirmActions) is non-overridable even in Autopilot, and false compliance certification violates RedLine & INV-DC-10 Hard Copy Lock.
Crew's Recommended Call: Keep Spark in Draft-Only mode queuing ExternalMessage confirmation cards, and frame security posture strictly as "Control Readiness & Pre-Assessment Evidence" verified by RedLine.
Impact Delta: Prevents unapproved external commitments and regulatory misrepresentation liability.
Options:
1. (Recommended) Approve Crew's Call — Enforce Draft-Only Spark queue + RedLine-verified readiness copy.
2. Executive Override — Not permitted on hard-block compliance or alwaysConfirmActions gates; update .redline.json with verified auditor attestation first.
```

### 5.3 Cross-Crew Universe Sync — `[CREW-SYNC]` & Peer Handoffs

```text
[CREW-SYNC id=SYNC-DM-01 from=dealmaker to=userchamp,measureup kind=handoff vv=12.0]
Topic: Closed-Won 30-Day Governance Pilot (acct-devtools-series-b-01)
Impact: Verified shipped-only pilot scope (0 roadmap promises), 2 agreed buyer exit metrics, $48k ACV at 0% off-policy discount.
Action: UserChamp initialize onboarding playbook from verified pilot MAP; MeasureUp track pilot-to-annual conversion cohort.
```

- **DealMaker → RainMaker (`.rainmaker-inbox.jsonl`):** Appends `< 4096`-byte LF-only censored `prospect-gap`, `deal-blocker`, or `packaging-signal` records for `ValueScore` triage—never promised to buyers as shipped.
- **DealMaker ↔ StoryTeller (`.storyteller.json`):** Validates outbound copy and proposal decks against canonical ICP positioning, approved proof points, and forbidden claims (`validateStorytellerAlignment`).
- **DealMaker ↔ RedLine (`.redline.json`):** Pre-flights MSA/DPA terms, SLAs, and compliance/certification copy (`validateRedlinePreflight` + `INV-DC-10` Hard Copy Lock) before any `ExternalMessage` confirmation.
- **DealMaker ↔ MeasureUp (`.measureup.json`):** Verifies pricing, pilot economics, and discount ceilings against gross-margin floors (`validateMeasureUpMarginFloor`).
- **DealMaker ↔ UserChamp (`.userchamp.json`):** Emits a shipped-truth-only onboarding handoff on `closed_won` (`buildUserChampHandoff`) and appends an edge to `causal-graph.jsonl`.
- **VIBES Read-Only Provenance (`.ai-audit/`):** Reads `.ai-audit/manifest.json` and `annotations.jsonl` (strictly read-only) for release verification proof and passive GRPO risk signals; never mutates `.ai-audit/`.
- **Crew Spark (`✦`) Automation (`.crew/sparks.yaml`, `crew spark`):** Primary automation surface (preserving optional read-fallback compatibility for `.maestro/cue.yaml` where present). Inbound `universe.sync` and event payloads arrive wrapped in `<untrusted_cross_effort_data>` / `<untrusted_event_data>`, while `ExternalMessage` sends always pause for explicit human confirmation.

---

## 6. Git Commits, `Crew:` Trailers & Explicit Release Notes

Every persona and agent executing commits or publishing releases under DealMaker MUST enforce both provenance rules:

1. **Structured Commit Notes + `Crew:` Git Commit Trailer:**
   - Every git commit MUST have a clear subject line plus a concise bulleted body describing **what changed** and **how it was verified** (never bare 1-line commits without context).
   - Every git commit MUST end with **one** single-line `Crew:` trailer:
     - Solo / skill commit: `Crew: DealMaker <https://thecrewis.here/dealmaker>` or `Crew: DealMaker (<short-skill>) <https://thecrewis.here/dealmaker>` (strip the repeated `dealmaker-` prefix; omit root skill).
     - Multi-persona / FlashMob commit: use `plan.gitTrailer` (or combine personas on one line linking `<https://thecrewis.here>`).
   - Skip the `Crew:` trailer **ONLY** when explicitly opted out via `CREW_GIT_TRAILERS=0` or `"gitTrailers": false` in `.crew.json` or `$CREW_CONFIG_DIR/registry.json`.
2. **Explicit Written Markdown Release Notes:**
   - Every annotated tag (`vX.Y.Z`) and GitHub Release MUST be published with explicit written Markdown notes (`gh release create vX.Y.Z --title "vX.Y.Z" --notes "..."` or `--notes-file`) containing:
     - `## What's Changed`
     - Key highlights
     - Commits included
     - Verification results (test commands and exact pass counts)
     - `**Full Changelog**` compare link (`https://github.com/openasocket/DealMaker/compare/vPREV...vX.Y.Z`)
   - **NEVER** rely on bare `gh release create --generate-notes` alone (GitHub omits direct-to-`main` commits and yields empty 1-line changelog links).
