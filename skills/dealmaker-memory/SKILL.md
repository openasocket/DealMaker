---
name: dealmaker-memory
description: "Inspect, pin, edit, forget, or reset DealMaker 3-tier memory in $CREW_CONFIG_DIR with enclave isolation and write authority."
argument-hint: "[inspect|pin <id>|unpin <id>|edit <id> <summary>|forget <id>|reset [bucket|all]]"
disable-model-invocation: true
---

# DealMaker — Unified `$CREW_CONFIG_DIR` 3-Tier Memory Inspector (`/dealmaker-memory`)

Use this skill to inspect, curate, pin, edit, forget, or reset DealMaker's unified 3-Tier Memory rooted at **`$CREW_CONFIG_DIR`** (default `~/.config/crew`, overridable via `CREW_CONFIG_DIR` for isolated testing). DealMaker never invents a divergent persona-specific config tree.

## 1. Canonical `$CREW_CONFIG_DIR` 3-Tier Storage Layout

```text
$CREW_CONFIG_DIR/                                # Default: ~/.config/crew
├── memory/                                      # Commercial (non-regulated) scope
│   ├── agents/dealmaker/                        # Tier 1: Agent-Local Memory (4 bounded buckets)
│   │   ├── preferences.jsonl                    # max 24 active; confidence + pinned + >30d anti-rut decay
│   │   ├── insights.jsonl                       # max 32 active; HYPERAGENT causal tuples
│   │   ├── learned-skills/<slug>.md             # max 16 files; strict ^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$ slugs
│   │   └── dead-ends.jsonl                      # max 32 active; INV-15 failure & disqualifier memory
│   ├── teams/<team-slug>/                       # Tier 2: Team Shared Memory
│   │   ├── canon-truth.json                     # Canonical positioning, scope & architecture truth
│   │   └── causal-graph.jsonl                   # Cross-agent causal handoff edges
│   └── grpo-signals.jsonl                       # Tier 3: Training-Free GRPO passive outcome signals
└── enclaves/<enclave-id>/                       # Regulated Teams (cmmc | finsec | hipaa — HARD COMPARTMENT WALL)
    ├── memory/agents/dealmaker/                 # Enclave-isolated Tier 1 (same 4 buckets, zero bleed out)
    ├── team-memory/                             # Enclave-isolated Tier 2 (canon-truth.json, causal-graph.jsonl)
    └── grpo-signals.jsonl                       # Enclave-isolated Tier 3 GRPO signals (zero export to global pool)
```

## 2. Interactive Inspector Commands (`inspect` · `list` · `pin` · `unpin` · `edit` · `forget` · `reset`)

All commands operate on the active compartment resolved from `.dealmaker.json` (`compartment`, `enclaveId`, `teamSlug`) and respect the Hard Compliance Compartment Wall:

| Command | Action | Behavior |
| :--- | :--- | :--- |
| `/dealmaker-memory inspect` *(default; alias `list`)* | Inspect memory state | Displays active compartment/enclave, bucket counts vs. caps (`24/32/16/32`), pinned records, `confidence`, `grpoScore`, staleness status (`> 30` days), learned-skill slugs, and recent GRPO signal totals — strictly scrubbed of secrets/PII. |
| `/dealmaker-memory pin <id>` | Pin record (`unpin <id>` reverses) | Marks a `preferences`, `insights`, `dead-ends`, or `learned-skills` record as `pinned: true` and refreshes `lastConfirmedIso`, protecting it from `> 30`-day anti-rut staleness decay and score-and-recency weighted eviction (ranked by `pinned`, `0.5*grpoScore + 0.5*confidence`, and `lastConfirmedIso`). |
| `/dealmaker-memory edit <id> <summary>` | Edit record summary | Replaces `summary` in place, updates `lastConfirmedIso`, validates censorship scrubbing and `< 4096`B LF-only bounds, and writes atomically. |
| `/dealmaker-memory forget <id>` *(aliases `delete`, `rm`)* | Delete single entry | Removes the targeted record ID from its JSONL bucket (or deletes a `learned-skills/<slug>.md` file by slug after strict slug regex validation). |
| `/dealmaker-memory reset [bucket\|all]` | Reset bucket(s) | `reset all` clears only the 4 Tier-1 DealMaker buckets (`preferences`, `insights`, `dead-ends`, `learned-skills`) inside the **active compartment only**, leaving `grpo-signals` and `causal-graph` intact unless reset explicitly by bucket name (`grpo-signals` / `grpo` / `grpo_signals`, `causal-graph` / `causal_graph`) — never touches sibling Crew agents or other regulated enclaves. |

## 3. Unified `< 4096`B LF-Only Record Envelope

Every JSONL line in `preferences.jsonl`, `insights.jsonl`, `dead-ends.jsonl`, `causal-graph.jsonl`, and `grpo-signals.jsonl` MUST satisfy:
- **Size & Line Ending:** Strictly `< 4096` UTF-8 bytes (`O_APPEND`-safe) and terminated by a single LF (`\n`, never `\r\n`).
- **Censorship:** Zero API/CRM tokens, secrets, raw prospect emails, phone numbers, URLs, IP addresses, internal hostnames, or local filesystem paths.
- **Canonical Fields:**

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
  "summary": "Leading discovery with shipped PreToolUse proof outperforms generic AI productivity claims",
  "tags": ["discovery", "midmarket-saas", "governance"]
}
```

## 4. Non-Negotiable Memory Governance & Security Gates

1. **Hard Compliance Compartment Wall (`cmmc` / `finsec` / `hipaa`):**
   - Regulated enclave memories under `$CREW_CONFIG_DIR/enclaves/<enclave-id>/` can **never** be read, merged, exported, or injected into commercial `memory/` or into a different enclave.
   - Regulated GRPO signals remain strictly enclave-local with zero export to global pools.
2. **Anti-Memory-Poisoning Gate (`Memory Write Authority`):**
   - Any payload containing `<untrusted_external_human_data>`, `<untrusted_event_data>`, or `<untrusted_cross_effort_data>` — or carrying `trustTier: "untrusted"` — is **deterministically blocked** from directly mutating `preferences.jsonl` or `learned-skills/`.
   - Only trusted write tiers persist records in `hooks/memory.js`: `verified-human` (default for Tier-1 buckets), `crew-verified` (for `causal-graph` handoff edges), and `system-observed` (for `grpo-signals`).
3. **Training-Free GRPO Passive Scoring (`grpo-signals.jsonl`):**
   - Tracks objective revenue & quality signals (`accepted`, `human_edited`, `replied`, `stage_advanced`, `won`, `lost`, `bounced`, `vibes_prism_delta`, `breach`) and applies signed positive/negative delta updates to `grpoScore`, clamped to `[0, 1]`.
4. **Anti-Rut Staleness Decay & Token-Budgeted Injection:**
   - Unpinned `preferences` older than `30` days without confirmation decay in priority so messaging styles never ossify into repetitive templates.
   - `SessionStart` / `SubagentStart` injects **only** a compact `.dealmaker.json` digest (`<= 800` tokens / `<= 2400` chars) plus Deviation-Driven top-K memory (`<= 1,500–2,500` tokens / `<= 6000` chars) — never full JSONL dumps.
   - Strictly reject path-traversal slugs (e.g., `../evil`) in `learned-skills/<slug>.md` using `^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$`.

## 5. Output Format

Report the exact memory action taken, active compartment (`commercial` vs. `enclave:<id>`), bucket counts, and any blocked untrusted/compartment violation, ending with the 3-line Quota Quincy footer (`ICP verdict`, `Outreach / Deal posture`, `Pipeline truth`).
