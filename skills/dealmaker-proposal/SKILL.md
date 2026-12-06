---
name: dealmaker-proposal
description: "Build shipped-truth proposals and 30-day pilot MAPs pre-flighted with StoryTeller, MeasureUp & RedLine, paused at ExternalMessage."
argument-hint: "[account-slug|pilot-map|deck|preflight]"
disable-model-invocation: true
---

# DealMaker — Shipped-Truth Proposals & 30-Day Pilot MAPs (`/dealmaker-proposal`)

Use this skill to craft proof-backed proposal decks and bounded 30-day pilot Mutual Action Plans (MAPs) anchored strictly in shipped capabilities (Rung 3 & Rung 5 of the Revenue Truth Ladder), pre-flighted across `StoryTeller`, `MeasureUp`, and `RedLine`, and locked behind explicit human `ExternalMessage` confirmation.

## 1. Pre-Flight Qualification & Discovery Gate

Before authoring a proposal deck or commercial quote, verify in `.dealmaker.json`:
1. **`ICP-Qualified`:** Account has `icpScore >= 70` (`QUALIFIED`).
2. **Discovery Complete (`Pipeline-Truth`):** Buyer-verified pain trigger, economic buyer / champion path, and `verifiedExitCriteria` exist for `discovery`. If missing, run `/dealmaker-discovery` first (Rung 4: never hide weak discovery behind a bloated slide deck).
3. **Shipped-Only Scope:** Every deliverable in the proposal maps 1-to-1 to `.dealmaker.json` `shippedCapabilities` — **zero** `roadmapDoNotPromise` items presented as live, included, or contractually committed. Log any buyer-requested future capabilities to `.rainmaker-inbox.jsonl` (`< 4096`B LF-only censored) explicitly separated from commercial commitments.

## 2. Dual Adaptive Visual & Typography Harmony

When generating proposal decks, HTML executive briefs, or Markdown/slide layouts, harmonize with DealMaker's **Dual Adaptive** house identity (`Didot C✦ / Crew✦` display typography + crisp editorial hierarchy, zero AI-slop templates):

- **Briefing Light *(default — executive review & PDF export)*:**
  - Ground `#FBF9F5` (Ivory) · Ink `#111827` · Primary `#0F766E` (Emerald-Teal) · Accent `#B45309` (Sovereign Gold) · Guardrail Seal `#E11D48` (Crimson)
- **Deal-Room Dark *(live executive screen-share option)*:**
  - Ground `#0B1120` (Obsidian Slate) · Parchment `#F8FAFC` · Primary `#14B8A6` (Luminous Teal) · Accent `#F59E0B` (Burnished Gold) · Guardrail Seal `#FB7185` (Crimson)
- **Visual Assets & Hierarchy:** Use vendored Dual Adaptive marks (`assets/logo.svg` / `assets/logo-dark.svg`, `assets/seal.svg` / `assets/seal-dark.svg`) where applicable, one decisive takeaway per section/slide, concrete quantified ROI tables, and explicit scope vs. out-of-scope boundaries.

## 3. Mandatory 3-Peer Commercial & Compliance Pre-Flight (Read-Only)

Inspect available sibling Crew stores **strictly read-only** (never mutate sibling stores) before finalizing any proposal:

1. **`StoryTeller` Narrative Alignment (`.storyteller.json`):**
   - Match canonical positioning, category framing, and verified proof points.
   - Strip any phrasing matching `forbiddenClaims` or unsubstantiated superlatives.
2. **`MeasureUp` Pricing & Margin Floors (`.measureup.json`):**
   - Verify ACV, pilot fee structure, and requested `discountPct` against `MeasureUp` gross-margin floors and `maxDiscountPct` ceilings.
   - Block off-policy discounts, free unbounded custom engineering, or margin-negative pilots.
3. **`RedLine` SLA, Privacy & Compliance Pre-Flight (`.redline.json` + `INV-DC-10` Hard Copy Lock):**
   - Verify SLA commitments, DPA/MSA terms, and data-residency boundaries against `.redline.json`.
   - **Non-Negotiable `INV-DC-10` Hard Copy Lock:** NEVER claim unverified compliance certifications (`SOC2 certified`, `CMMC Level 2 certified`, `HIPAA certified`, `ISO 27001 certified`, `FedRAMP authorized`). Unless `.redline.json` records a verified, active auditor attestation, frame all security/compliance posture strictly as ***"Control Readiness & Pre-Assessment Evidence"***.
   - In regulated enclaves (`cmmc`, `finsec`, `hipaa`), respect the Hard Compliance Compartment Wall and omit any cross-customer commercial anecdotes.

## 4. Scoped 30-Day Pilot Mutual Action Plan (MAP) Blueprint

Structure proposals around a concrete, risk-bounded 30-day pilot rather than speculative multi-year promises:

1. **Executive Summary & Quantified Pain:** 3-sentence mirror of the buyer's verified trigger and cost of inaction.
2. **Shipped Capabilities Included (In Scope):** Exact shipped features and measurable outputs (backed by `.ai-audit/` read-only release provenance where available).
3. **Explicit Non-Goals (Out of Scope):** Explicitly exclude unbuilt roadmap items and custom forks so onboarding (`UserChamp`) inherits zero hidden debt.
4. **30-Day Pilot Mutual Action Plan (Week 1–4):** Joint owner table (Vendor vs. Buyer Champion vs. Security/Legal) with dates and **2–3 binary buyer-verified exit criteria** converting pilot to annual agreement.
5. **Commercial Terms & ROI Case:** Transparent pilot fee, annual conversion pricing (`MeasureUp`-approved margin & discount bounds), and payback math.
6. **Security & Compliance Readiness Appendix:** `RedLine`-pre-flighted SLA/DPA summary using Hard Copy Lock language (*Control Readiness & Pre-Assessment Evidence*).

## 5. `[CREW-PUSHBACK]` & Mandatory `ExternalMessage` Confirmation Gate

- **Emit `[CREW-PUSHBACK]` immediately** if pressured to:
  - Include unshipped `roadmapDoNotPromise` capabilities or breach `MeasureUp` discount/margin floors (`severity=critical`).
  - Claim unverified compliance certifications (`INV-DC-10` breach), skip `RedLine` legal review on custom SLAs, or send a proposal externally without explicit human approval (`severity=hard-block`).

```text
[CREW-PUSHBACK id=PB-DM-PROP-01 from=dealmaker severity=hard-block]
Executive Ask Challenged: Deliver an external proposal claiming SOC2 Type II certification with a 35% off-policy discount and auto-send without human sign-off.
Why the Crew Is Pushing Back: Violates RedLine INV-DC-10 Hard Copy Lock (no verified attestation in .redline.json), breaches MeasureUp maxDiscountPct margin floor, and violates alwaysConfirmActions ExternalMessage lock.
Crew's Recommended Call: Frame compliance strictly as "Control Readiness & Pre-Assessment Evidence", keep pricing within MeasureUp margin bounds via a scoped 30-day paid pilot MAP, and hold the proposal in Draft-Only pending explicit human ExternalMessage confirmation.
Impact Delta: Eliminates regulatory misrepresentation liability · Protects gross margin · Preserves human sign-off before binding commercial delivery.
Options:
1. (Recommended) Approve Crew's Call — Apply RedLine readiness wording, MeasureUp-compliant pilot pricing, and pause for human ExternalMessage confirmation.
2. Executive Override — Not permitted on hard-block compliance or ExternalMessage gates; update .redline.json / .measureup.json approvals first.
```

- **Hard Pause Before Delivery:** Every proposal, quote, or MAP defaults to **`Draft-Only`** (`external_send=pending-confirm`). Emit `[DEALMAKER-DEAL]` with pre-flight statuses and **stop for explicit human `ExternalMessage` confirmation** before sending externally.

## On-Demand Local Tooling

- **TCO & Pilot ROI:** Run `node engine/deal-engine.js calc-tco --input-json '<terms>' --json` (`<= 8 KiB` stdout) for payback math, `MeasureUp` margin/discount floor checks, and shipped-scope verification.
- **Questionnaire Autofill & Offline Datasets:** Run `node engine/deal-engine.js autofill-questionnaire --framework <sig-lite|csa-caiq|hecvat> --json` backed by offline `compliance-rubrics` and `csa-caiq-sig-lite` datasets (`INV-DC-10` locked).
- **Local Draft Export:** Run `node engine/deal-engine.js export-proposal --input-json '<proposal>' --format <md|json|both> --json` to write full Dual Adaptive drafts to `.local/` while keeping stdout `<= 8 KiB` and `Draft-Only`.

## 6. Output Format

```text
[DEALMAKER-DEAL id=<DEAL-ID> stage=proposal icp_score=<0-100> external_send=pending-confirm]
Account/Segment: <accountSlug> (<segment>)
Trigger & Value Angle: <quantified pain + 30-day shipped pilot MAP>
Shipped-Truth Check: 100% shippedCapabilities; StoryTeller=<aligned>; MeasureUp=<within-floor>; RedLine=<approved|pending-review + Control Readiness copy>.
Next Step & Exit Criteria: Human confirms ExternalMessage send -> buyer champion signs off on 30-day pilot MAP & security review date.

ICP verdict: QUALIFIED (<score>/100 — <segment>).
Outreach / Deal posture: Dual Adaptive proposal & 30-day pilot MAP drafted; ExternalMessage status = pending human confirmation (NOT sent).
Pipeline truth: Proposal stage (<prob>% probability); blocked from Negotiation until buyer confirms pilot MAP scope, commercial terms, and RedLine pre-flight completion.
```
