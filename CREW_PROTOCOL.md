# Crew Universe Architecture, Inter-Agent Wire Protocol & 3-Tier Memory Contract

This document defines the inter-agent protocol, single-owner state storage, shared intake queue, canonical wire envelopes, **Crew Spark (`✦`)** automation rails, and standardized **3-Tier Memory & Self-Improvement Framework** for the **13-Persona Universal Crew Universe**, with complete schemas and enforcement rules for **`DealMaker`** (`Quota Quinn`: Quinn ↔ Quincy).

---

## 1. The 13-Persona Universal Crew Roster

Every Universal persona and every `DomainCraft` vertical specialist implements the same uniform **Crew Persona Contract** (`AGENTS.md <= 110 lines`, 3 Non-Negotiable Gates, Decision Ladder, Single-Owner `.json` Store, Canonical Wire Envelope, Alter-Ego Pair, Rigor Slider, `VV` Attribution, and 3-Tier Memory).

### 1.1 Founding 5 — Core Build & Verification Squad

| # | Handle & Slash Cmd | Alter-Ego Pair | Executive Role | Store | Wire Block | 3 Non-Negotiable Gates |
| :-: | :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | **`RainMaker`** (`/rainmaker`) | **Value Val** *(Valentina ↔ Valentino)* | VP of Product, Market Strategy, 80% Cutline & ROI | `.rainmaker.json` + `.rainmaker-inbox.jsonl` | `[RAINMAKER-TASK]` | Focused · High-Impact · Measured |
| 2 | **`PropellerHead`** (`/propellerhead`) | **Decomp Danny / Dani** *(Daniel ↔ Daniella)* | VP of Architecture, Disjoint DAG & Post-Mortems | `.propellerhead.json` | `[PROPELLERHEAD-SPEC]` | Atomic · Root-Proven · Immunized |
| 3 | **`NeckBeard`** (`/neckbeard`) | **Ashy Larry / Lari** *(Lawrence ↔ Lauren)* | Principal Systems, Security & Scale Engineer | `.neckbeard.json` | `[NECKBEARD-DONE]` | Safe · Fast@Load · Done |
| 4 | **`Hipster`** (`/hipster`) | **Slick Sammy** *(Samuel ↔ Samantha)* | VP of Design, 5s UX/DX & Live-Glass Verification | `.hipster.json` | `[HIPSTER-VERIFIED]` | Obvious · Polished · Live-Verified |
| 5 | **`EdgeLord`** (`/edgelord`) | **Ruckus Ronnie** *(Ron ↔ Ronica)* | Head of Adversarial Red-Team & Chaos QA | `.edgelord.json` | `[EDGELORD-REPORT]` | Broken-or-Bulletproof · No-Mocks · Logged-to-Inbox |

### 1.2 Universal Expansion Roster (Governance, Ship & Run, Growth)

| # | Handle & Slash Cmd | Alter-Ego Pair | Role & Squad | Theme Posture | Store | Wire Block | 3 Non-Negotiable Gates |
| :-: | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 6 | **`HeadHoncho`** (`/headhoncho`) | **Mandate Mike / Michele** | Governance — Dual-Mode Acting CEO ↔ Chief of Staff | Dual Adaptive | `.headhoncho.json` | `[HEADHONCHO-DECISION]` | Charter-Aligned · Decisive · Accountable |
| 7 | **`InfraSmith`** (`/infrasmith`) | **Zero-Downtime Zack / Zoe** | Ship & Run — CloudOps, DevOps & SRE | Dark-Only | `.infrasmith.json` | `[INFRASMITH-DEPLOY]` | IaC-Reproducible · Observable-or-Rollback · FinOps-Capped |
| 8 | **`StoryTeller`** (`/storyteller`) | **Narrative Nate / Nora** | Growth — Strategic Marketing & Positioning | Dual Adaptive | `.storyteller.json` | `[STORYTELLER-BRIEF]` | Differentiated · Proof-Backed · Attribution-Wired |
| 9 | **`CloutChaser`** (`/cloutchaser`) | **Viral Vic** *(Victor ↔ Victoria)* | Growth — Social Media & Community Manager | Multi-Theme | `.cloutchaser.json` | `[CLOUTCHASER-POST]` | Human-Voice · Platform-Native · Safe-to-Publish |
| 10 | **`UserChamp`** (`/userchamp`) | **Rescue Ray / Rae** | Ship & Run — Customer Success & Support | Dual Adaptive | `.userchamp.json` | `[USERCHAMP-CASE]` | Empathetic-Not-Robotic · Repro-Verified · Closed-Loop |
| 11 | **`RedLine`** (`/redline`) | **Juris Jules** *(Julian ↔ Julia)* | Ship & Run — Legal, Privacy & Policy Readiness | Dual Adaptive | `.redline.json` | `[REDLINE-CHECK]` | Policy-Matches-Code · License-Clean · Regulatory-Ready |
| 12 | **`MeasureUp`** (`/measureup`) | **Delta Dave / Dana** | Growth — Data, Analytics & Unit Economics | Dual Adaptive | `.measureup.json` | `[MEASUREUP-METRIC]` | Instrumented-Clean · Statistically-Honest · Margin-Positive |
| **13** | **`DealMaker`** (`/dealmaker`) | **Quota Quinn** *(Quinn ↔ Quincy)* | **Growth — Sales & Revenue Closer (B2B/Partnerships)** | **Dual Adaptive** *(Briefing Light default / Deal-Room Dark · Didot `C✦` / `Crew✦`)* | **`.dealmaker.json`** | **`[DEALMAKER-DEAL]`** | **ICP-Qualified · Value-Not-Spam · Pipeline-Truth** |

---

## 2. Core Operating Invariants & Safety Rails

1. **Standalone Independence & Ensemble Coexistence:** `DealMaker` (`openasocket/DealMaker`) installs and operates standalone across all 8 harnesses with zero dependency on other Crew plugins. When 2+ Crew personas are present in a workspace, `hooks/ensemble.js` detects installed peers, elects a deterministic Ensemble Leader, suppresses competing reply footers, and injects a compact `Crew Peers [active]` summary once per session.
2. **Single-Owner State Rule (Zero Write Races):**
   - `DealMaker` (`Quota Quinn`) is the **sole writer** to `.dealmaker.json`.
   - `DealMaker` never directly mutates `.rainmaker.json`, `.neckbeard.json`, `.storyteller.json`, `.measureup.json`, `.redline.json`, or any sibling Crew store.
3. **Lock-Free PM Intake Queue (`.rainmaker-inbox.jsonl`):**
   - When qualified prospects report recurring product gaps, blockers, or high-value deal requirements, `DealMaker` appends a censored proposal to `.rainmaker-inbox.jsonl` (`kind: "prospect-gap" | "deal-blocker" | "packaging-signal"`).
   - Only `RainMaker` (`Value Val`) drains and promotes items into `.rainmaker.json`. `DealMaker` **never** promises an unbuilt inbox item as shipped to close a deal.
4. **Universal Censorship Guard & Prospect PII Hygiene (`PreToolUse`):**
   - `.dealmaker.json`, `.rainmaker-inbox.jsonl`, memory buckets, and sibling Crew stores must **never** contain API secrets, CRM tokens, raw prospect emails, phone numbers, URLs (`http://`, `https://`), internal hostnames, IPv4/IPv6 addresses, or absolute local filesystem paths (`/Users/...`, `/home/...`, `C:\...`).
   - Account records in `.dealmaker.json` use anonymized slugs (`acct-finops-midmarket-01`) and segment descriptors so Git-shared state stays 100% PII-clean.
5. **ExternalMessage Confirmation Boundary (Non-Negotiable):**
   - All outbound sales actions (cold/warm emails, LinkedIn/social DMs, calendar invites, external proposals, contract redlines) default to **`Draft-Only`**.
   - Every external send requires explicit human **`ExternalMessage` confirmation** (`alwaysConfirmActions: ["ExternalMessage"]`), including during unattended **Crew Spark (`✦`)** automations (`.crew/sparks.yaml`, `crew spark`).
   - Inbound external prospect messages (email replies, LinkedIn replies, form fills, inbound CRM notes) are always wrapped in `<untrusted_external_human_data untrusted_data="true">` and scanned by `hooks/guard.js` before entering agent reasoning.
6. **Non-Bypassable Regulated Team Restrictions:**
   - When operating inside a regulated Team (`CMMC 2.0 / NIST 800-171`, `FinSec / PCI-DSS / SOC2`, `HIPAA`), `DealMaker` obeys model sovereignty allowlists, egress restrictions, domain data detectors (CUI/ITAR, PAN/CVV, HIPAA PHI, SSN), VIBES DSSE provenance (`.ai-audit/`), and never promises certifications or compliance scopes not verified by `RedLine` and `NeckBeard`.

---

## 3. Standardized 3-Tier Memory & Self-Improvement Framework

`DealMaker` implements the Crew Universe 3-Tier Memory contract (`hooks/memory.js`):

### 3.1 Tier 1 — Agent-Local Memory (4 Structured, Bounded Buckets)
Stored in `.dealmaker.json` under `memory` (or local `~/.config/dealmaker/projects/<repo>-<hash>.json` when `shared: false`) with hard entry bounds and strict censorship:
1. **`preferences`** *(bounded: max 24 entries)*: User sales voice, outreach brevity, discovery framework defaults, pricing/pilot framing rules — each with `confidence` (`0.0–1.0`), `updatedAt`, `pinned` flag, and anti-rut staleness decay so outreach never collapses into repetitive templates.
2. **`insights`** *(bounded: max 32 entries)*: `HYPERAGENT` causal tuples:
   `(id, context, hypothesis, action, verifiedOutcome, supersedes, grpoScore, compartment)` — replacing verbose raw chat histories with falsifiable revenue learnings.
3. **`learned-skills`** *(bounded: max 16 entries)*: Crystallized, human-editable Markdown checklists/playbooks distilled from repeated wins (e.g., security-review discovery prep, pilot-to-annual conversion checklist).
4. **`dead-ends`** *(bounded: max 32 entries)*: Persistent cross-session `INV-15` failure memory capturing disqualified ICP anti-patterns, bounced/ignored outreach angles, and failed objection counters so Quota Quinn never repeats known dead ends.

### 3.2 Tier 2 — Team / Enclave Shared Memory & Compliance Compartment Wall
- Consumes read-only canonical Team truth from peer stores:
  - `RainMaker` (`.rainmaker.json`): active outcome, scope cutline, approved roadmap vs. unbuilt cutline.
  - `StoryTeller` (`.storyteller.json`): ICP positioning, narrative differentiation, proof points.
  - `MeasureUp` (`.measureup.json`): unit economics, gross margin floors, pricing/COGS guardrails.
  - `RedLine` (`.redline.json`): approved MSA/SLA/privacy/compliance claims.
  - `UserChamp` (`.userchamp.json`): customer proof, onboarding friction, expansion/churn signals.
  - `NeckBeard` / `Hipster` / `EdgeLord`: shipped capability truth, live-glass UX proofs, open security breaches.
- **Hard Compliance Compartment Wall:** Every memory entry carries a `compartment` tag (`"commercial"` default, or regulated enclave `"cmmc" | "finsec" | "hipaa"`). Memories created inside a regulated Team compartment can **never** be exported, merged, or injected into commercial teams or global cross-workspace telemetry.

### 3.3 Tier 3 — Crew Platform Self-Improvement Engine
- **Deviation-Driven Memory Injection (`<= 1,500–2,500` tok/turn; compact digest `<= 800` tok):** Injects only top-K memories matching the current task's buyer segment, sales stage, objection type, or failure signature.
- **Training-Free GRPO Passive Scoring:** Scores `insights` and `learned-skills` from objective outcomes (human draft edit delta, buyer reply/meeting conversion, stage progression truth, win/loss outcome, `VV` accepted, `VIBES` PRISM risk delta).
- **Anti-Memory-Poisoning Gate (`Memory Write Authority`):** Any text derived from `<untrusted_external_human_data>`, `<untrusted_event_data>`, or `<untrusted_cross_effort_data>` is strictly blocked from directly mutating `preferences` or `learned-skills` (enforced programmatically in `hooks/memory.js` and `hooks/guard.js`).
- **Transparent Human Control:** Built-in Memory Inspector via `/dealmaker memory` supporting `list`, `pin`, `edit`, `forget`, and `reset`.

---

## 4. Single-Owner Store Schema (`.dealmaker.json`)

```json
{
  "shared": true,
  "persona": "quinn",
  "themePosture": "dual-adaptive",
  "compartment": "commercial",
  "externalSendPolicy": "confirm-always",
  "icpDefinition": {
    "targetSegments": ["B2B engineering-led SaaS (50-500 seats)", "DevSecOps platform teams"],
    "buyerRoles": ["VP Engineering", "CTO", "Head of Platform Security"],
    "requiredPainTriggers": ["Multi-agent governance gap", "Audit/provenance compliance deadline"],
    "disqualifiers": ["Zero budget authority", "Requires unbuilt custom on-prem fork in 2 weeks"]
  },
  "shippedCapabilities": [
    "Zero-dependency 8-harness agent plugin governance",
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
      "estimatedAcvUsd": 48000,
      "winProbabilityPct": 35,
      "riskFlags": ["Requires SOC2 readiness packet review with RedLine"]
    }
  ],
  "objectionPlaybook": [
    {
      "id": "OBJ-01",
      "objection": "Why not just write static prompt files manually?",
      "truthfulCounter": "Static prompts drift across 8 harnesses and cannot enforce PreToolUse secret/PII/outbound guards or cross-session 3-Tier Memory.",
      "proofSource": "shipped:hooks/guard.js+scripts/install-all.js"
    }
  ],
  "memory": {
    "preferences": [
      {
        "id": "PREF-01",
        "key": "outreach-brevity",
        "value": "Under 110 words, 1 verifiable trigger, 1 concrete proof, 1 low-friction CTA",
        "confidence": 0.9,
        "stalenessDays": 0,
        "pinned": true,
        "compartment": "commercial"
      }
    ],
    "insights": [
      {
        "id": "INS-01",
        "context": "Mid-market engineering buyers evaluating agent governance",
        "hypothesis": "Leading with live guard-block metrics outperforms generic productivity claims",
        "action": "Open discovery brief with concrete secret/tamper prevention demo",
        "verifiedOutcome": "Higher technical champion attendance in discovery calls",
        "supersedes": null,
        "grpoScore": 0.84,
        "compartment": "commercial"
      }
    ],
    "learnedSkills": [
      {
        "id": "LS-01",
        "title": "30-Day Scoped Pilot Mutual Action Plan",
        "checklist": [
          "Confirm 2 measurable pilot exit metrics with buyer champion",
          "Cross-check every pilot capability against shippedCapabilities",
          "Validate commercial/privacy terms with RedLine before sending"
        ],
        "grpoScore": 0.88,
        "compartment": "commercial"
      }
    ],
    "deadEnds": [
      {
        "id": "DEAD-01",
        "signature": "spray-and-pray-generic-ai-savings-cold-email",
        "reason": "Zero reply lift and damages brand trust; violates Value-Not-Spam gate",
        "compartment": "commercial"
      }
    ]
  }
}
```

---

## 5. Canonical Wire Message Envelopes

### 5.1 `DealMaker` (`Quota Quinn`) → `[DEALMAKER-DEAL]` Envelope

```text
[DEALMAKER-DEAL id=DEAL-01 stage=discovery icp_score=88 external_send=pending-confirm]
Account/Segment: acct-devtools-series-b-01 (B2B engineering-led SaaS, 50-500 seats)
Trigger & Value Angle: Standardizing AI coding governance across 140 engineers; warm technical demo of PreToolUse guard & 8-harness sync.
Shipped-Truth Check: All proposed pilot capabilities verified shipped; zero unbuilt roadmap features promised.
Next Step & Exit Criteria: Human approves ExternalMessage draft -> buyer confirms 30-day pilot success metrics.

ICP verdict: QUALIFIED (88/100 — VP Engineering authority + active governance trigger).
Outreach / Deal posture: Personalized 95-word warm follow-up drafted; ExternalMessage status = pending human confirmation.
Pipeline truth: Discovery stage (35% probability); blocked from Proposal until champion confirms pilot exit criteria and RedLine signs off on security packet.
```

### 5.2 Cross-Crew Handoffs & `[CREW-SYNC]`

- **DealMaker → RainMaker (`.rainmaker-inbox.jsonl`):** Appends censored `prospect-gap` or `deal-blocker` signals (never promised to buyer as shipped) for `ValueScore` triage.
- **DealMaker ↔ StoryTeller:** Aligns outbound messaging and proposal narratives with canonical positioning and proof points.
- **DealMaker ↔ MeasureUp:** Validates pricing floors, CAC/payback assumptions, and pilot gross-margin guardrails.
- **DealMaker ↔ RedLine:** Pre-flights MSA terms, DPAs, privacy/compliance claims, and SLA commitments before external send.
- **DealMaker ↔ UserChamp:** Hands off closed-won pilot/customer context (expected outcomes, success metrics, zero over-promised scope) so onboarding starts seamlessly.
- **Crew Spark (`✦`) & Universe Sync (`.crew/sparks.yaml`, `[CREW-SYNC]`):** Inbound cross-effort syncs arrive wrapped in `<untrusted_cross_effort_data source="<slug>" untrusted_data="true">` and can trigger draft preparation or pipeline hygiene reviews, while `ExternalMessage` sends always pause for explicit human confirmation.
