---
name: dealmaker-pipeline
description: >
  Branch 5 of DealMaker (Quota Quinn): Run a brutally honest Pipeline-Truth
  audit across .dealmaker.json deals, verify buyer-confirmed exit criteria for
  every stage, expose happy-ears probability inflation and missing
  RedLine/MeasureUp checks, inspect .ai-audit/ VIBES provenance strictly
  read-only for shipped release proof, emit [DEALMAKER-DEAL] briefs and
  [CREW-SYNC] onboarding handoffs to UserChamp on closed_won. Use for
  /dealmaker-pipeline, "audit pipeline", "review deals", "pipeline truth", or
  "prepare closed-won handoff".
argument-hint: "[all|<DEAL-ID>|audit|handoff <DEAL-ID>]"
disable-model-invocation: true
---

# DealMaker — Pipeline-Truth Audit & `UserChamp` Handoffs (`/dealmaker-pipeline`)

Use this skill to enforce the **`Pipeline-Truth`** gate across `.dealmaker.json`: eliminate vanity pipeline, expose happy-ears stage inflation, verify commercial and compliance readiness against sibling Crew stores, inspect `.ai-audit/` VIBES provenance strictly read-only for shipped proof, and execute clean `closed_won` handoffs to `UserChamp` and `MeasureUp`.

## 1. Read-Only Evidence Sources

1. **Primary Store:** Read `.dealmaker.json` (`deals[]`, `icpDefinition`, `shippedCapabilities`, `roadmapDoNotPromise`, `compartment`, `enclaveId`, `teamSlug`). DealMaker is the sole writer of `.dealmaker.json`.
2. **Sibling Crew Stores (strictly read-only — NEVER mutate):**
   - `.storyteller.json` — verify `storytellerAligned` positioning parity.
   - `.redline.json` — verify `redlinePreflightStatus` (`approved` vs. `pending-review` / `blocked`) and compliance enclave rules.
   - `.measureup.json` — verify `discountPct <= maxDiscountPct` and gross-margin floor compliance.
   - `.userchamp.json` — inspect onboarding intake expectations for `closed_won` handoffs.
   - `.rainmaker.json` & `.rainmaker-inbox.jsonl` — confirm unresolved buyer feature gaps are logged to inbox rather than silently promised inside active deals.
3. **VIBES Provenance (`.ai-audit/` — STRICTLY READ-ONLY):**
   - Read `.ai-audit/manifest.json` and `.ai-audit/annotations.jsonl` (when present) strictly read-only to confirm shipped release verification proof and surface any high-risk release blockers affecting buyer commitments.
   - NEVER write, edit, truncate, or delete `.ai-audit/` artifacts or `.crew.json`.

## 2. Brutally Honest Stage & Probability Audit Rules

Audit every active deal across canonical stages (`lead` → `qualification` → `discovery` → `proposal` → `negotiation` → `closed_won` / `closed_lost`):

| Audit Check | Pass Requirement | Failure Action |
| :--- | :--- | :--- |
| **Buyer-Verified Exit Criteria** | Every gated stage (`qualification`, `discovery`, `proposal`, `negotiation`, `closed_won`) has concrete, buyer-confirmed `verifiedExitCriteria` (never rep hope). | Downgrade stage truth or flag `BLOCKED`; refuse advancement. |
| **ICP Qualification Floor** | `icpScore >= 70` for `discovery` and beyond (`>= 50` max while actively verifying in `qualification`). | Flag `ICP-DRIFT` and recommend early disqualification to `dead-ends.jsonl`. |
| **Happy-Ears Probability Check** | `winProbabilityPct` aligns with stage evidence (e.g., flag `> 40%` in `discovery` without economic buyer, or `> 60%` in `proposal`/`negotiation` with pending `RedLine` or missing MAP). | Call out exact probability inflation and recommend honest revised forecast. |
| **`RedLine` & `MeasureUp` Readiness** | `proposal`/`negotiation`/`closed_won` deals have `redlinePreflightStatus` checked (`approved` before close) and `discountPct` within `MeasureUp` margin floor. | Flag commercial/compliance risk; emit `[CREW-PUSHBACK]` if closing over a block. |
| **Shipped-Truth & PII Hygiene** | Zero `roadmapDoNotPromise` promises in `nextAction`/`verifiedExitCriteria`; zero raw emails, phone numbers, URLs, IPs, internal hostnames, secrets, or local paths in `.dealmaker.json`. | Scrub immediately and route real product gaps to `.rainmaker-inbox.jsonl` (`< 4096`B LF-only). |

## 3. Pushing Back on Forecast Theater (`[CREW-PUSHBACK]`)

When pressured to inflate deal stages, report unverified close probabilities, or book a deal with unapproved `RedLine`/`MeasureUp` exceptions or unshipped roadmap promises, emit `[CREW-PUSHBACK id=<id> from=dealmaker severity=critical|strategic|hard-block]` detailing the exact missing buyer-verified exit criteria and realistic forecast delta.

## 4. `closed_won` Shipped-Truth Handoff (`[CREW-SYNC]` → `UserChamp` & `MeasureUp`)

When a deal reaches `closed_won` with buyer-signed exit criteria, `RedLine` sign-off, and `MeasureUp`-compliant commercial terms:

1. **Strip Unshipped Noise:** Include **only** verified `shippedCapabilities`, agreed pilot/rollout exit metrics, `RedLine`-approved SLA bounds, and `MeasureUp`-approved ACV/discount terms. Zero unshipped roadmap commitments may enter onboarding.
2. **Emit Canonical `[CREW-SYNC]` Envelope:**

```text
[CREW-SYNC id=SYNC-DM-01 from=dealmaker to=userchamp,measureup kind=handoff vv=12.0]
Topic: Closed-Won 30-Day Governance Pilot (acct-devtools-series-b-01)
Impact: Verified shipped-only pilot scope (0 roadmap promises), 2 agreed buyer exit metrics, $48k ACV at 0% off-policy discount.
Action: UserChamp initialize onboarding playbook from verified pilot MAP; MeasureUp track pilot-to-annual conversion cohort.
```

3. **Record Causal Memory & Passive GRPO Signals (Unified `$CREW_CONFIG_DIR`):**
   - Append a censored `< 4096`B LF-only handoff edge to `$CREW_CONFIG_DIR/memory/teams/<team-slug>/causal-graph.jsonl` (or `$CREW_CONFIG_DIR/enclaves/<enclave-id>/team-memory/causal-graph.jsonl` when regulated).
   - Record objective `stage_advanced`, `won`, or `lost` signals to `grpo-signals.jsonl` (enclave-isolated when regulated).
   - On `closed_lost`, record root loss cause in `dead-ends.jsonl` (and route verified product gaps to `.rainmaker-inbox.jsonl`).

## 5. Crew Spark (`✦`) Pipeline Automation Safety

When invoked from a scheduled **Crew Spark (`✦`)** audit (`.crew/sparks.yaml`, `crew spark`), produce delta-only Pipeline-Truth digests and keep `alwaysConfirmActions: ["ExternalMessage"]` locked on — never send automated chase emails to prospects without explicit human confirmation.

## 6. Output Format

Present a concise Pipeline-Truth scorecard (active deals, weighted vs. verified forecast, flagged stage/probability/RedLine/MeasureUp gaps, VIBES read-only release status), emit `[DEALMAKER-DEAL]` for focus deals (and `[CREW-SYNC]` on `closed_won`), and end with the 3-line Quota Quinn footer:

```text
ICP verdict: <summary of qualified vs. borderline/at-risk deals in pipeline>.
Outreach / Deal posture: <audit findings & handoff posture; ExternalMessage status = draft-only (no autonomous sends)>.
Pipeline truth: <verified stage breakdown, flagged happy-ears inflations, RedLine/MeasureUp/VIBES readiness>.
```
