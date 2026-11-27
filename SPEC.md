# DealMaker (`Quota Quinn` — Quinn ↔ Quincy) — Engineering Specification (`SPEC.md`)

## 1. Goal & Scope

Build **`DealMaker`** (`openasocket/DealMaker`), a 100% standalone, zero-dependency, 8-harness AI agent plugin repository starring **`Quota Quinn`** (**Quinn** ↔ **Quincy**), the **Growth Squad — Sales & Revenue Closer** of the **13-Persona Crew Universe**.

- **Shared Description Pitch:**
  `B2B ICP targeting, warm and hyper-personalized outreach, discovery prep, objection playbooks, and proposal decks — grounded in shipped reality and explicit outbound confirmation.`
- **3 Non-Negotiable Gates:** `ICP-Qualified` · `Value-Not-Spam` · `Pipeline-Truth`
- **Visual Theme Posture:** **Dual Adaptive** — **Briefing Light** *(default)* / **Deal-Room Dark**, harmonized under the `Didot C✦ / Crew✦` display mark, with vendored geometric artwork for both alter-egos (`quinn` & `quincy`).
- **Hard Outbound Boundary:** Every external sales touchpoint defaults to `Draft-Only` and requires explicit human `ExternalMessage` confirmation before transmission (`alwaysConfirmActions: ["ExternalMessage"]`), including under unattended **Crew Spark (`✦`)** runs.

---

## 2. Complete Repository Layout

```text
DealMaker/
├── AGENTS.md                            # <= 110 lines core DealMaker ruleset (exact mirror of skills/dealmaker/SKILL.md body)
├── CREW_PROTOCOL.md                     # 13-persona interop, wire envelopes, single-owner store & unified 3-Tier Memory spec
├── LICENSE                              # MIT License (copyright DealMaker contributors)
├── README.md                            # Product overview, 3 gates, 8-harness install guide & Crew Universe integration
├── SPEC.md                              # This engineering specification
├── package.json                         # Zero-dependency Node >=18 package ("name": "dealmaker", "version": "0.1.2")
├── favicon.ico                          # Root multi-size ICO synced with assets/favicon.ico
├── plugin.json                          # Root harness manifest (no hooks key)
├── gemini-extension.json                # Gemini CLI extension manifest (contextFileName: AGENTS.md)
├── .claude-plugin/
│   ├── plugin.json                      # Claude Code plugin manifest (hooks: ["./hooks/claude-hooks.json"])
│   └── marketplace.json                 # Claude Code marketplace catalog (category: "growth")
├── .codex-plugin/
│   └── plugin.json                      # OpenAI Codex plugin manifest (hooks: "./hooks/claude-hooks.json")
├── .github/
│   ├── copilot-instructions.md          # GitHub Copilot summary referencing AGENTS.md, 3 Gates & ExternalMessage lock
│   └── plugin/
│       └── plugin.json                  # GitHub Copilot CLI plugin manifest (no hooks key)
├── .grok-plugin/
│   └── marketplace.json                 # Grok CLI marketplace manifest (source: "./skills", category: "growth")
├── .opencode/
│   └── plugins/
│       └── dealmaker.mjs                # OpenCode / Kilo Code native ESM plugin adapter
├── pi-extension/
│   ├── package.json                     # Pi / Oh My Pi ESM extension manifest
│   └── index.js                         # Pi / Oh My Pi live TUI status bar & /dealmaker command adapter
├── .crew/
│   ├── universe-links.json              # Repo-safe Crew Universe topology manifest (schemaVersion: 1)
│   └── sparks.example.yaml              # Ready-to-copy Crew Spark automation template (Draft-Only + ExternalMessage lock)
├── agents/
│   ├── dealmaker.md                     # Native @dealmaker (Quota Quinn: Quinn <-> Quincy) subagent definition
│   └── dealmaker-reviewer.md            # Read-only Deal & Outreach Auditor subagent (zero file mutations)
├── skills/
│   ├── plugin.json                      # Shared skills manifest (skills: ".", no hooks key)
│   ├── dealmaker/SKILL.md               # Core ruleset (body byte-for-byte identical to AGENTS.md, <= 110 lines)
│   ├── dealmaker-icp/SKILL.md           # Branch 1: ICP criteria, 0-100 scoring, early disqualifiers & dead-ends logging
│   ├── dealmaker-outreach/SKILL.md      # Branch 2: Warm & hyper-personalized outreach, anti-spam & ExternalMessage gate
│   ├── dealmaker-discovery/SKILL.md     # Branch 3: Discovery prep, objection playbooks & .rainmaker-inbox.jsonl routing
│   ├── dealmaker-proposal/SKILL.md      # Branch 4: Shipped-truth proposals, pilot MAPs & StoryTeller/MeasureUp/RedLine pre-flight
│   ├── dealmaker-pipeline/SKILL.md      # Branch 5: Pipeline-Truth stage audits, read-only VIBES check & UserChamp handoffs
│   └── dealmaker-memory/SKILL.md        # Branch 6: Unified $CREW_CONFIG_DIR 3-Tier Memory Inspector (inspect|pin|edit|forget|reset)
├── hooks/
│   ├── claude-hooks.json                # Split-hook registry (SessionStart, SubagentStart, UserPromptSubmit, PreToolUse)
│   ├── ensemble.js                      # Exact 13-persona CREW_PIPELINE_ORDER leader election & domain-routed footer adapter
│   ├── lib.js                           # Levels, personas (quinn|quincy), $CREW_CONFIG_DIR resolver, atomic state & hook I/O
│   ├── memory.js                        # Unified $CREW_CONFIG_DIR 3-Tier Memory, Compartment Wall, GRPO & Anti-Poisoning Gate
│   ├── ledger.js                        # Single-owner .dealmaker.json, censorship, handoff validators, inbox & wire envelopes
│   ├── guard.js                         # PreToolUse guard: VIBES/.crew.json locks, PII/secret scan, ExternalMessage & memory safety
│   ├── prompt.js                        # UserPromptSubmit command parser (/dealmaker, /quota, /quinn, /quincy, memory, pushback)
│   ├── session-start.js                 # SessionStart hook injecting ensemble rules, compact digest & top-K memory slice
│   └── subagent-start.js                # SubagentStart hook injecting compact gates, ExternalMessage lock & memory slice
├── scripts/
│   ├── install-all.js                   # Hermetic 1-command 8-harness installer/updater (shell:false, safe .cmd shim, TOML merge)
│   └── build-assets.js                  # Zero-dependency deterministic generator for Dual Adaptive SVG, PNG & ICO brand assets
├── assets/
│   ├── logo.svg, logo.png, logo-dark.svg, logo-dark.png
│   ├── hero.svg, hero.png, hero-dark.svg, hero-dark.png
│   ├── quinn.svg, quinn.png, quinn-dark.svg, quinn-dark.png
│   ├── quincy.svg, quincy.png, quincy-dark.svg, quincy-dark.png
│   ├── badge.svg, badge.png, badge-dark.svg, badge-dark.png
│   ├── badge-quincy.svg, badge-quincy.png, badge-quincy-dark.svg, badge-quincy-dark.png
│   ├── seal.svg, seal.png, seal-dark.svg, seal-dark.png
│   ├── seal-quincy.svg, seal-quincy.png, seal-quincy-dark.svg, seal-quincy-dark.png
│   ├── favicon.ico
│   └── icons/
│       ├── favicon-16x16.png, favicon-32x32.png, favicon-48x48.png
│       ├── apple-touch-icon.png, icon-192.png, icon-512.png, icon-1024.png
│       └── quinn-icon-512.png, quincy-icon-512.png, quincy-favicon.ico
└── test/
    ├── memory.test.js                   # Unified $CREW_CONFIG_DIR 3-Tier Memory, Compartment Wall, GRPO & Anti-Poisoning tests
    ├── hooks.test.js                    # Ensemble, ledger, handoffs, wire envelopes, PreToolUse guard, prompt & installer tests
    └── portable.test.js                 # Manifest parity, split-hook contract, ASSETS/PNG/ICO magic bytes, AGENTS==SKILL & path hygiene
```

### Split-Hook Harness Contract

- `hooks/hooks.json` MUST NOT exist.
- `hooks/claude-hooks.json` is referenced **only** by `.claude-plugin/plugin.json` (`["./hooks/claude-hooks.json"]`) and `.codex-plugin/plugin.json` (`"./hooks/claude-hooks.json"`).
- `plugin.json`, `skills/plugin.json`, and `.github/plugin/plugin.json` MUST NOT define a `hooks` key.

---

## 3. Exact 13-Persona `CREW_PIPELINE_ORDER`

`hooks/ensemble.js` defines the canonical 13-persona pipeline order for deterministic leader election (`isEnsembleLeader`) and domain-routed reply footers across multi-persona installs:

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

`CREW_STORE_FILES` maps every persona ID `<id>` to `.<id>.json`. When `CREW_SOLO_PERSONA=dealmaker` is set or only `dealmaker` is detected, DealMaker runs in solo mode; when 2+ Crew personas are present, `formatEnsembleRules` adapts reply-footer mandates to domain-routed mode and only the deterministic Ensemble Leader emits the shared `Crew Peers [active]` summary.

---

## 4. Single-Owner `.dealmaker.json` & Read-Only Protection

- **Sole Ownership:** `DealMaker` (`Quota Quinn`) is the sole writer of `.dealmaker.json`. Worker subagents (`DEALMAKER_ROLE=worker`) are blocked from mutating `.dealmaker.json`, and direct writes to the 12 sibling Crew stores are blocked under `DEALMAKER_STRICT_SINGLE_OWNER=1`.
- **Sharing Toggle:** Committed to Git by default (`shared: true`). Running `/dealmaker share off` moves state locally to `$CREW_CONFIG_DIR/projects/dealmaker/<repo>-<hash>.json` and updates `.git/info/exclude`.
- **Strict Schema & Censorship:** `.dealmaker.json` holds `shared`, `persona` (`quinn` | `quincy`), `themePosture` (`dual-adaptive`), `compartment` (`commercial` | `cmmc` | `finsec` | `hipaa`), `enclaveId`, `teamSlug`, `externalSendPolicy` (`confirm-always`), `icpDefinition` (`targetSegments`, `buyerRoles`, `requiredPainTriggers`, `disqualifiers`), `shippedCapabilities`, `roadmapDoNotPromise`, `deals[]` (using anonymized `accountSlug`, `stage`, `icpScore`, `painTrigger`, `verifiedExitCriteria`, `nextAction`, `externalMessageStatus`, `storytellerAligned`, `redlinePreflightStatus`, `estimatedAcvUsd`, `discountPct`, `winProbabilityPct`, `riskFlags`), and `objectionPlaybook[]`. All persisted records are scrubbed of secrets, CRM/API tokens, raw prospect emails, phone numbers, URLs, IP addresses, internal hostnames, and local filesystem paths.
- **Strictly Read-Only `.ai-audit/` (VIBES) & `.crew.json`:** `hooks/guard.js` blocks all `Write`/`Edit`/`MultiEdit`/`NotebookEdit` and destructive `Bash` attempts targeting `.ai-audit/` immutable artifacts (`manifest.json`, `annotations.jsonl`, `audit.db`, `.session_state.json`, `blobs/`, `attestations/`, `incidents/`, `evidence/`, `wal/`, including traversal variants) and `.crew.json` executive policy (`alwaysConfirmActions`, `escalationThreshold`, enclave locks). Operator-editable `.ai-audit/iocs.d/`, `.ai-audit/extensions/`, and `.ai-audit/config.json` remain writable by operators.

---

## 5. Unified `$CREW_CONFIG_DIR` 3-Tier Memory & Self-Improvement Framework

Rooted at `$CREW_CONFIG_DIR` (defaulting to `~/.config/crew`, overridable via `CREW_CONFIG_DIR` for hermetic testing):

```text
$CREW_CONFIG_DIR/
├── memory/                                    # Commercial (non-regulated) scope
│   ├── agents/dealmaker/                      # Tier 1: Agent-Local Memory (4 bounded buckets)
│   │   ├── preferences.jsonl                  # max 24 active; confidence + pinned + >30d anti-rut decay
│   │   ├── insights.jsonl                     # max 32 active; HYPERAGENT causal tuples
│   │   ├── learned-skills/<slug>.md           # max 16 files; strict ^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$ slugs
│   │   └── dead-ends.jsonl                    # max 32 active; INV-15 failure & disqualifier memory
│   ├── teams/<team-slug>/                     # Tier 2: Team Shared Memory
│   │   ├── canon-truth.json                   # Canonical team positioning, scope & architecture truth
│   │   └── causal-graph.jsonl                 # Cross-agent causal handoff edges
│   └── grpo-signals.jsonl                     # Tier 3: Passive GRPO outcome signals (< 4096B LF-only)
└── enclaves/<enclave-id>/                     # Regulated Teams (cmmc | finsec | hipaa — HARD COMPARTMENT WALL)
    ├── memory/agents/dealmaker/               # Enclave-isolated Tier 1 (same 4 buckets)
    ├── team-memory/                           # Enclave-isolated Tier 2 (canon-truth.json, causal-graph.jsonl)
    └── grpo-signals.jsonl                     # Enclave-isolated GRPO signals (zero export to global pool)
```

### Memory Invariants

1. **Unified `< 4096`B LF-Only JSONL Envelope:** Every JSONL line conforms to `{ id, personaId: "dealmaker", bucket, scope, trustTier, classification, confidence, grpoScore, supersedes?, createdAtIso, lastConfirmedIso, summary, tags[] }`, is strictly `< 4096` UTF-8 bytes (`O_APPEND`-safe), terminated by a single `\n` (never `\r\n`), and scrubbed of secrets, PII, URLs, IPs, internal hostnames, and local paths.
2. **Hard Compliance Compartment Wall:** Records from regulated enclaves (`cmmc`, `finsec`, `hipaa`) can never be read, merged, exported, or injected into `commercial` memory or another enclave.
3. **Anti-Memory-Poisoning Gate (`Memory Write Authority`):** External prospect replies and event payloads wrapped in `<untrusted_external_human_data>`, `<untrusted_event_data>`, or `<untrusted_cross_effort_data>` (or carrying `trustTier: "untrusted"`) are deterministically blocked from directly mutating `preferences` or `learned-skills`.
4. **Human Control:** `/dealmaker-memory` exposes `inspect`, `pin`, `edit`, `forget`, and `reset` directly over `$CREW_CONFIG_DIR`.

---

## 6. Canonical Wire Envelopes & Lock-Free Intake Queue

1. **`[DEALMAKER-DEAL]`** — Deal & outreach status block:
   `[DEALMAKER-DEAL id=<id> stage=<stage> icp_score=<0-100> external_send=<draft-only|pending-confirm|confirmed>]` with account/segment, trigger & value angle, shipped-truth check, next step & buyer-verified exit criteria, and the 3-line Quota Quinn footer (`ICP verdict`, `Outreach / Deal posture`, `Pipeline truth`).
2. **`[CREW-PUSHBACK]`** — Executive pushback card:
   `[CREW-PUSHBACK id=<id> from=dealmaker severity=<critical|strategic|hard-block>]` surfacing `Executive Ask Challenged`, `Why the Crew Is Pushing Back`, `Crew's Recommended Call`, `Impact Delta`, and numbered `Options` whenever pressured to spam unqualified cold lists, over-promise unshipped roadmap features or unverified certifications (`INV-DC-10` Hard Copy Lock), breach `MeasureUp`/`RedLine` floors, or bypass `ExternalMessage` confirmation.
3. **`[CREW-SYNC]`** — Cross-team handoff envelope:
   `[CREW-SYNC id=<id> from=dealmaker to=<peers> kind=<handoff|signal|alignment> vv=<score>]` coordinating `StoryTeller`, `RedLine`, `MeasureUp`, and `UserChamp` (`closed_won` shipped-truth onboarding handoffs).
4. **Lock-Free `.rainmaker-inbox.jsonl` Queue:** Unbuilt buyer feature gaps, deal blockers, and packaging signals are appended as censored, single-line LF-only JSON records (`< 4096` bytes, `from: "dealmaker"`, `persona: "Quota Quinn"`, `kind: "prospect-gap" | "deal-blocker" | "packaging-signal"`) to `.rainmaker-inbox.jsonl` for `RainMaker` triage — never sold as already shipped and never mutating `.rainmaker.json`.

---

## 7. Token-Economics Caps

| Surface | Hard Cap | Enforcement Rule |
| :--- | :--- | :--- |
| `AGENTS.md` / `skills/dealmaker/SKILL.md` body | `<= 110` lines | Tested byte-for-byte in `test/portable.test.js` |
| `SessionStart` / `SubagentStart` store digest | `<= 800` tokens (`<= 2400` chars) | Compact summary via `formatLedgerContext`; **zero raw `.json` dumps** |
| Deviation-Driven top-K memory injection | `<= 1,500–2,500` tokens (`<= 6000` chars) | Relevance + `grpoScore` + `pinned` selection via `selectRelevantMemories` |
| JSONL append records (memory & inbox) | `< 4096` bytes, LF-only (`\n`) | Atomic `O_APPEND` compliance checked in `memory.js`, `ledger.js`, and `guard.js` |

---

## 8. Crew Spark (`✦`) Primary Automation Integration

- **Primary Rail:** **Crew Spark (`✦`)** using `.crew/sparks.yaml` (template in `.crew/sparks.example.yaml`), invoked via `crew spark`, with `{{SPARK_*}}` template variables.
- **Backward Compatibility:** Optional read-fallback support for `.maestro/cue.yaml` where present, with **zero** legacy cue-branded naming across manifests, skills, hooks, or docs.
- **Unattended Safety Lock:** Every Crew Spark flow enforces `alwaysConfirmActions: ["ExternalMessage"]` (`Draft-Only` outbound queue) and wraps external/cross-effort payloads in `<untrusted_event_data>` / `<untrusted_cross_effort_data>`.

---

## 9. Verification & Acceptance Criteria

1. `npm test` (`node --test test/*.test.js`) passes 100% with zero failures and zero warnings.
2. Zero external runtime or dev dependencies (`node_modules` not required; pure Node.js `>= 18` built-ins only).
3. Zero local filesystem paths, zero secrets/PII, and zero deprecated cue-branded strings in any tracked file.
4. `AGENTS.md` and `skills/dealmaker/SKILL.md` body (after YAML frontmatter) are byte-for-byte identical and `<= 110` lines.
5. All 8 harness manifests share the exact description pitch verbatim and obey the split-hook contract (`hooks/hooks.json` absent; `hooks` key only in `.claude-plugin/plugin.json` and `.codex-plugin/plugin.json`).
6. All vendored Dual Adaptive `assets/` (`quinn` & `quincy` light/dark variants + `favicon.ico`) validate with real PNG (`89 50 4E 47`), SVG (`<svg`…`</svg>`), and ICO (`00 00 01 00`) signatures.
7. `node scripts/install-all.js --dry-run --json` exits 0 and emits valid JSON covering all 8 harnesses with `shell: false` execution safety.
