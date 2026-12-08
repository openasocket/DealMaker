# DealMaker (`Quota Quincy` — Quincy ↔ Quinn) — Engineering Specification (`SPEC.md`)

## 1. Goal & Scope

Build **`DealMaker`** (`openasocket/DealMaker`), a 100% standalone, zero-dependency, 9-harness AI agent plugin repository (`claude`, `codex`, `grok`, `antigravity`, `gemini`, `copilot`, `pi`, `opencode`, `cursor`) starring **`Quota Quincy`** (**Quincy** ↔ **Quinn**), the **Growth Squad — Sales & Revenue Closer** of the **13-Persona Crew Universe**.

- **Shared Description Pitch:**
  `B2B ICP targeting, warm and hyper-personalized outreach, discovery prep, objection playbooks, and proposal decks — grounded in shipped reality and explicit outbound confirmation.`
- **3 Non-Negotiable Gates:** `ICP-Qualified` · `Value-Not-Spam` · `Pipeline-Truth`
- **Visual Theme Posture:** **Dual Adaptive** — **Briefing Light** *(default)* / **Deal-Room Dark**, harmonized under the `Didot C✦ / Crew✦` display mark, with vendored geometric artwork for both alter-egos (`quincy` default & `quinn` switchable).
- **Hard Outbound Boundary:** Every external sales touchpoint defaults to `Draft-Only` and requires explicit human `ExternalMessage` confirmation before transmission (`alwaysConfirmActions: ["ExternalMessage"]`), including under unattended **Crew Spark (`✦`)** runs.

---

## 2. Complete Repository Layout

```text
DealMaker/
├── AGENTS.md                            # <= 110 lines core DealMaker ruleset (exact mirror of skills/dealmaker/SKILL.md body)
├── CREW_PROTOCOL.md                     # 13-persona interop, wire envelopes, single-owner store & unified 3-Tier Memory spec
├── INSTALL.md                           # 9-harness install, update, standby activation & Crew Presence Registry guide
├── LICENSE                              # GNU AGPL-3.0-only (verbatim FSF text)
├── README.md                            # Product overview, 3 gates, 9-harness install guide & Crew Universe integration
├── SPEC.md                              # This engineering specification
├── package.json                         # Zero-dependency Node >=18 package ("name": "dealmaker", "version": "0.2.2", bin.dealmaker-sync)
├── crew-persona.json                    # §4.5 Crew Presence Registry descriptor (pipelinePriority: 130, 9 installerTargets)
├── .gitignore                           # Ignores .crew/flashmob/, /.crew/graph.json, /.propellerhead-graph/, .sloptimize/ & temp artifacts
├── favicon.ico                          # Root multi-size ICO synced with assets/favicon.ico
├── plugin.json                          # Root harness manifest (skills: "./skills", agents: "./agents", no hooks key)
├── gemini-extension.json                # Gemini CLI extension manifest (contextFileName: AGENTS.md)
├── .claude-plugin/
│   ├── plugin.json                      # Claude Code plugin manifest (hooks: ["./hooks/claude-hooks.json"])
│   └── marketplace.json                 # Claude Code marketplace catalog (category: "growth")
├── .codex-plugin/
│   └── plugin.json                      # OpenAI Codex plugin manifest (skills: "./skills/", NO hooks key)
├── .cursor-plugin/
│   ├── plugin.json                      # Cursor plugin manifest (rules: "./rules", skills: "./skills", agents: "./agents", hooks: "./hooks/cursor-hooks.json")
│   └── marketplace.json                 # Cursor marketplace catalog (source: "./")
├── rules/
│   └── dealmaker.mdc                    # Cursor Agent Rule (alwaysApply: false lazy standby default)
├── .github/
│   ├── copilot-instructions.md          # GitHub Copilot summary referencing AGENTS.md, 3 Gates & ExternalMessage lock
│   ├── plugin/
│   │   └── plugin.json                  # GitHub Copilot CLI plugin manifest (no hooks key)
│   └── workflows/
│       └── ci.yml                       # Read-only CI matrix (Node 18/20/22: npm test + install-all --dry-run --json)
├── .grok-plugin/
│   └── marketplace.json                 # Grok CLI marketplace manifest (source: "./", category: "growth")
├── .opencode/
│   └── plugins/
│       └── dealmaker.mjs                # OpenCode / Kilo Code native ESM plugin adapter
├── pi-extension/
│   ├── package.json                     # Pi / Oh My Pi ESM extension manifest
│   └── index.js                         # Pi / Oh My Pi live TUI status bar & /dealmaker command adapter
├── .crew/
│   ├── universe-links.json              # Repo-safe Crew Universe topology manifest (schemaVersion: 1)
│   └── sparks.example.yaml              # Ready-to-copy Crew Spark automation template (Draft-Only + ExternalMessage lock)
├── lib/
│   └── fs-safe.js                       # Zero-dependency fail-closed FS primitives (O_NOFOLLOW, bounded reads, O_EXCL atomic writes)
├── agents/
│   ├── dealmaker.md                     # Native @dealmaker (Quota Quincy: Quincy <-> Quinn) subagent definition
│   └── dealmaker-reviewer.md            # Read-only Deal & Outreach Auditor subagent (zero file mutations)
├── skills/                              # NOTE: skills/plugin.json is forbidden and MUST NOT exist
│   ├── dealmaker/{SKILL.md,agents/openai.yaml}            # Core ruleset (body == AGENTS.md byte-for-byte, <= 110 lines)
│   ├── dealmaker-icp/{SKILL.md,agents/openai.yaml}        # Branch 1: ICP criteria, 0-100 scoring, disqualifiers & dead-ends
│   ├── dealmaker-outreach/{SKILL.md,agents/openai.yaml}   # Branch 2: Warm/personalized outreach, anti-spam & ExternalMessage gate
│   ├── dealmaker-discovery/{SKILL.md,agents/openai.yaml}  # Branch 3: Discovery prep, objection playbooks & .rainmaker-inbox.jsonl
│   ├── dealmaker-proposal/{SKILL.md,agents/openai.yaml}   # Branch 4: Shipped-truth proposals, pilot MAPs & 3-peer pre-flight
│   ├── dealmaker-pipeline/{SKILL.md,agents/openai.yaml}   # Branch 5: Pipeline-Truth audits, read-only VIBES & UserChamp handoffs
│   └── dealmaker-memory/{SKILL.md,agents/openai.yaml}     # Branch 6: Unified $CREW_CONFIG_DIR 3-Tier Memory Inspector
├── hooks/
│   ├── activation.js                    # Standalone silent standby, one-shot /dealmaker <prompt>, /crew on|off|status & env opt-ins
│   ├── claude-hooks.json                # Claude Code split-hook registry (SessionStart, SubagentStart, UserPromptSubmit, PreToolUse)
│   ├── cursor-hooks.json                # Cursor hooks v1 registry (sessionStart, subagentStart, beforeSubmitPrompt, preToolUse)
│   ├── cursor-adapter.js                # Cursor <-> native hook protocol bridge (shell: false, exit 2 fail-closed on deny)
│   ├── ensemble.js                      # §4.5 dynamic persona registry, 13-persona CREW_PIPELINE_ORDER & Layer-2 detectHarness()
│   ├── tooling.js                       # Tri-state (auto|enabled|disabled) SlopTimize (st) & CrewGraph (crew-graph) ownership/probe helper
│   ├── lib.js                           # Levels, personas (quincy|quinn), $CREW_CONFIG_DIR resolver, atomic state & hook I/O
│   ├── memory.js                        # Unified $CREW_CONFIG_DIR 3-Tier Memory, Compartment Wall, GRPO & Anti-Poisoning Gate
│   ├── ledger.js                        # Single-owner .dealmaker.json, RT-GATE-01 censorship, handoff validators, inbox & envelopes
│   ├── guard.js                         # PreToolUse guard: VIBES/.crew.json/symlink locks, sibling stores, PII/secrets & ExternalMessage
│   ├── prompt.js                        # UserPromptSubmit command parser (/dealmaker, /quota, /quincy, /quinn, /crew, memory, pushback)
│   ├── session-start.js                 # SessionStart hook (standby-gated; injects rules, tooling posture, digest & top-K memory)
│   └── subagent-start.js                # SubagentStart hook injecting compact gates, ExternalMessage lock, tooling & memory slice
├── scripts/
│   ├── install-all.js                   # Hermetic 1-command 9-harness installer/updater (shell:false, safe .cmd shim, presence registry)
│   ├── antigravity-mode.js              # Reversible Antigravity CLI 1x skills vs 4x custom-agents toggle & ~/.gemini/GEMINI.md rule
│   ├── codex-config.js                  # Fail-closed Codex config.toml migration via codex CLI with scrubbed child env
│   ├── cursor-sync.js                   # Cross-platform Cursor plugin/rules/skills/agents sync & idempotent ~/.cursor/hooks.json merge
│   └── build-assets.js                  # Zero-dependency deterministic generator for Dual Adaptive SVG, PNG & ICO brand assets
├── assets/
│   ├── logo.svg, logo.png, logo-dark.svg, logo-dark.png
│   ├── hero.svg, hero.png, hero-dark.svg, hero-dark.png, hero-dual.png, hero-dual-dark.png
│   ├── quincy.svg, quincy.png, quincy-dark.svg, quincy-dark.png, quincy-sticker.png
│   ├── quinn.svg, quinn.png, quinn-dark.svg, quinn-dark.png, quinn-sticker.png
│   ├── badge.svg, badge.png, badge-dark.svg, badge-dark.png
│   ├── badge-quincy.svg, badge-quincy.png, badge-quincy-dark.svg, badge-quincy-dark.png
│   ├── badge-quinn.svg, badge-quinn.png, badge-quinn-dark.svg, badge-quinn-dark.png
│   ├── seal.svg, seal.png, seal-dark.svg, seal-dark.png
│   ├── seal-quincy.svg, seal-quincy.png, seal-quincy-dark.svg, seal-quincy-dark.png
│   ├── seal-quinn.svg, seal-quinn.png, seal-quinn-dark.svg, seal-quinn-dark.png
│   ├── favicon.ico
│   └── icons/
│       ├── favicon-16x16.png, favicon-32x32.png, favicon-48x48.png
│       ├── apple-touch-icon.png, icon-192.png, icon-512.png, icon-1024.png
│       └── icon-quincy-512.png, icon-quinn-512.png, quincy-icon-512.png, quinn-icon-512.png, quincy-favicon.ico
└── test/
    ├── activation.test.js               # Standalone silent standby, one-shot, /crew on|off|status & disable-model-invocation tests
    ├── antigravity-mode.test.js         # Antigravity 1x skills vs 4x custom-agents toggle & GEMINI.md rule tests
    ├── cursor.test.js                   # Cursor manifests, .mdc rule, cursor-adapter.js exit-2 deny & cursor-sync.js merge tests
    ├── fs-safe.test.js                  # O_NOFOLLOW symlink rejection, bounded reads, atomic writes & copyTreeSafe tests
    ├── graph-navigation.test.js         # Standalone tooling tri-state policy, lazy-load pointer & anti-bloat guardrail tests
    ├── hooks.test.js                    # Ensemble, ledger, handoffs, wire envelopes, guard, prompt, SessionStart ceiling & installer tests
    ├── installer-hardening.test.js      # RT-GATE-10 installer security: shell:false, env scrubbing, shim safety & pruning tests
    ├── memory.test.js                   # Unified $CREW_CONFIG_DIR 3-Tier Memory, Compartment Wall, GRPO & Anti-Poisoning tests
    └── portable.test.js                 # Manifest parity, split-hook contract, ASSETS/PNG/ICO magic bytes, AGENTS==SKILL & path hygiene
```

### Split-Hook Harness Contract

- `hooks/hooks.json` and `skills/plugin.json` are **forbidden** and MUST NOT exist (asserted by `test/portable.test.js` and `test/cursor.test.js`).
- `hooks/claude-hooks.json` is referenced **only** by `.claude-plugin/plugin.json` (`"hooks": ["./hooks/claude-hooks.json"]`).
- `.codex-plugin/plugin.json` MUST NOT define a `hooks` key (`"skills": "./skills/"`, asserted by `test/portable.test.js`).
- `.cursor-plugin/plugin.json` declares `"hooks": "./hooks/cursor-hooks.json"` (asserted by `test/cursor.test.js`).
- `plugin.json` and `.github/plugin/plugin.json` MUST NOT define a `hooks` key.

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

`CREW_STORE_FILES` maps each core persona ID `<id>` to `.<id>.json`. When `CREW_SOLO_PERSONA=dealmaker` is set or only `dealmaker` is detected, DealMaker runs in solo mode; when 2+ Crew personas are present, `formatEnsembleRules` adapts reply-footer mandates to domain-routed mode and only the deterministic Ensemble Leader emits the shared `Crew Peers [active]` summary.

### Dynamic §4.5 Persona Registry & Layer-2 Harness Scoping (`hooks/ensemble.js`, `crew-persona.json`)

- **Self-Describing Descriptor (`crew-persona.json`):** Declares `schemaVersion: 1`, `id: "dealmaker"`, `handle: "DealMaker"`, `kind: "universal"`, `squad: "growth"`, `pipelinePriority: 130`, `storeFile: ".dealmaker.json"`, `memoryNamespace: "memory/agents/dealmaker"`, `enclaveAware: true`, `installerTargets` (all 9 harnesses via `--harness` CSV), and `wireEnvelope: "[DEALMAKER-PROPOSAL]"` (note: `crew-persona.json` carries the locked §4.5 schema value `[DEALMAKER-PROPOSAL]` asserted by `test/portable.test.js`, while runtime `hooks/ledger.js` emits `[DEALMAKER-DEAL]`).
- **Dynamic Discovery (`loadPersonaRegistry`):** Reads `$CREW_CONFIG_DIR/registry/personas/*.json` (rejecting symlinks via `O_NOFOLLOW`/`lstatSync`, files `> 32,768` bytes, reserved IDs `crew`/`ai-audit`, mismatched core filenames/kinds, or descriptors containing secrets/PII/URLs/IPv4/paths) and merges them with the 13 built-in core priorities (`10`..`130`). Non-core personas are clamped to `pipelinePriority >= 200`, and all peers sort deterministically by `(pipelinePriority ASC, id ASC)`.
- **Layer-2 `<1 ms` Runtime Harness Scoping (`detectHarness`):** Uses zero filesystem reads and zero child spawns (precedence: `CREW_HARNESS` override → active harness runtime env vars → `null`) so `detectCrewEnsemble` scans only the active harness's plugin directory plus current workspace stores instead of probing all 9 harnesses.

---

## 4. Single-Owner `.dealmaker.json`, Standby Activation & Guard Enforcement

### Standalone Standby Activation (`hooks/activation.js`)

- **Silent Standby Default:** Standalone sessions emit **0 bytes** on `SessionStart` and ordinary prompts with zero guard interference until explicitly activated.
- **Explicit Activation Modes:**
  1. **One-Shot Turn (`/dealmaker <prompt>` or `/dealmaker <level> <prompt>`):** Activates DealMaker + `hooks/guard.js` for that single turn; the next ordinary prompt automatically returns to standby.
  2. **Session Persona Enable (`/dealmaker on|enable|lite|full|paranoid`, with `ultra` as an alias for `paranoid`):** Keeps DealMaker active for the session (`/dealmaker off|disable` or `stop dealmaker` returns to standby; `/dealmaker status` inspects state).
  3. **Whole-Crew Toggle (`/crew on|off|status`):** Enables lazy relevance-gated Crew mode where each persona hydrates once only when a prompt matches its domain.
  4. **Environment Opt-Ins:** `CREW_ACTIVE_PERSONA=dealmaker`, `CREW_SOLO_PERSONA=dealmaker`, `CREW_ENABLED=1`, `CREW_EAGER_LOAD=1`, `DEALMAKER_LEVEL=lite|full|paranoid|ultra`, or `DEALMAKER_AUTO_ACTIVATE=1` (and `DEALMAKER_LEVEL=off` to disable).

### Single-Owner `.dealmaker.json` & Expanded `hooks/guard.js` Coverage

- **Sole Ownership (Unconditional Sibling Store Lock):** `DealMaker` (`Quota Quincy`) is the sole writer of `.dealmaker.json`. Worker subagents (`DEALMAKER_ROLE=worker`) are blocked from mutating `.dealmaker.json` via file tools or shell commands. Whenever active (`full`/`paranoid`), `hooks/guard.js` **unconditionally** hard-blocks file-tool and shell mutations targeting all 12 static sibling Crew stores PLUS every dynamically registered peer store discovered from `$CREW_CONFIG_DIR/registry/personas/*.json`.
- **Sharing Toggle:** Committed to Git by default (`shared: true`). Running `/dealmaker share off` moves state locally to `$CREW_CONFIG_DIR/projects/dealmaker/<repo>-<hash>.json` and updates `.git/info/exclude`.
- **Strict Schema & Censorship:** `.dealmaker.json` holds `shared`, `persona` (`quincy` | `quinn`), `themePosture` (`dual-adaptive`), `compartment` (`commercial` | `cmmc` | `finsec` | `hipaa`), `enclaveId`, `teamSlug`, `externalSendPolicy` (`confirm-always`), `icpDefinition` (`targetSegments`, `buyerRoles`, `requiredPainTriggers`, `disqualifiers`), `shippedCapabilities`, `roadmapDoNotPromise`, `deals[]` (using `id`, anonymized `accountSlug`, `segment`, `stage`, `icpScore`, `painTrigger`, `verifiedExitCriteria`, `nextAction`, `externalMessageStatus`, `storytellerAligned`, `redlinePreflightStatus`, `estimatedAcvUsd`, `discountPct`, `winProbabilityPct`, `riskFlags`), and `objectionPlaybook[]`. All persisted records are scrubbed of secrets, CRM/API tokens, raw prospect emails, phone numbers, URLs, IPv4 addresses, internal hostnames, and local filesystem paths.
- **Cross-Harness Tool & Symlink Coverage (`hooks/guard.js`):**
  - Inspects all file/patch tools (`Write`, `Edit`, `MultiEdit`, `NotebookEdit`, `write_file`, `edit_file`, `create_file`, `search_replace`, `apply_patch`, `patch_file`, plus Cursor `StrReplace` via `hooks/cursor-adapter.js`) and shell tools (`Bash`, `shell`, `run_command`, `run_terminal_command`, `terminal`, `exec_command`, `shell_command`).
  - **Strictly Read-Only `.ai-audit/` (VIBES) & `.crew.json`:** Blocks all file/patch/shell mutations against `.ai-audit/` immutable provenance paths (`manifest.json`, `annotations.jsonl`, `audit.db*`, `.session_state.json`, `blobs/`, `attestations/`, `incidents/`, `evidence/`, `wal/`, failing closed on unknown paths) while permitting VIBES's 3 operator-editable subpaths (`config.json`, `iocs.d/**`, `extensions/**`), and blocks all writes to `.crew.json` executive policy (`alwaysConfirmActions`, `escalationThreshold`, enclave locks). Resolves symlinks (`fs.realpathSync`) on existing paths/nearest existing ancestors AND inspects `ln` / `ln -s` source arguments so symlinks pointing into protected targets are blocked.
  - **RT-GATE-01 Multi-View De-obfuscation & Default-`full` Security Checks:** `buildInspectionViews` decodes invisible characters, NFKC/confusable separators, JSON/URL escapes, and Base64 spans before running secret, censorship, and untrusted-wrapper scans. `GENERIC_SECRET`, `UNSAFE_SHELL` (pipe-to-shell, TLS-disabled curl/git, world-writable `chmod`, `--no-verify`), and `UNSAFE_CODE` (TLS-disabled code patterns) are enforced at default `full` level as well as `paranoid`.
  - **Runtime Environment Controls:** `DEALMAKER_GUARD=0` disables `hooks/guard.js`; `DEALMAKER_GATEKEEPER=1` activates paranoid Pipeline-Truth stage-gate enforcement; `DEALMAKER_EXTERNAL_CONFIRMED=1` unlocks explicitly approved `ExternalMessage` sends and `externalMessageStatus: "sent"`; `DEALMAKER_SUBAGENTS=0` disables `hooks/subagent-start.js`.

---

## 5. Unified `$CREW_CONFIG_DIR` 3-Tier Memory & Self-Improvement Framework

Rooted at `$CREW_CONFIG_DIR` (resolution precedence: `$CREW_CONFIG_DIR` → `$XDG_CONFIG_HOME/crew` → `~/.config/crew`; overridable via `CREW_CONFIG_DIR` for hermetic testing):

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

1. **Unified `< 4096`B LF-Only JSONL Envelope:** Every JSONL line conforms to `{ id, personaId: "dealmaker", bucket, scope, trustTier, classification, confidence, grpoScore, supersedes?, createdAtIso, lastConfirmedIso, summary, tags[] }`, is strictly `< 4096` UTF-8 bytes (`O_APPEND`-safe), terminated by a single `\n` (never `\r\n`), and scrubbed of secrets, PII (emails/phones), URLs, IPv4 addresses, internal hostnames, and local paths.
2. **Hard Compliance Compartment Wall:** Records from regulated enclaves (`cmmc`, `finsec`, `hipaa`) can never be read, merged, exported, or injected into `commercial` memory or another enclave.
3. **Anti-Memory-Poisoning Gate (`Memory Write Authority`):** External prospect replies and event payloads wrapped in `<untrusted_external_human_data>`, `<untrusted_event_data>`, or `<untrusted_cross_effort_data>` (or carrying `trustTier: "untrusted"`) are deterministically blocked from directly mutating `preferences` or `learned-skills`.
4. **Human Control:** `/dealmaker-memory` exposes `inspect`, `list`, `pin`, `unpin`, `edit`, `forget` *(aliases `delete`, `rm`)*, and `reset` directly over `$CREW_CONFIG_DIR`.

---

## 6. Canonical Wire Envelopes & Lock-Free Intake Queue

1. **`[DEALMAKER-DEAL]`** — Deal & outreach status block:
   `[DEALMAKER-DEAL id=<id> stage=<stage> icp_score=<0-100> external_send=<draft-only|pending-confirm|confirmed|sent>]` (`sent` permitted only after explicit confirmation with `DEALMAKER_EXTERNAL_CONFIRMED=1`) with account/segment, trigger & value angle, shipped-truth check, next step & buyer-verified exit criteria, and the 3-line Quota Quincy footer (`ICP verdict`, `Outreach / Deal posture`, `Pipeline truth`).
2. **`[CREW-PUSHBACK]`** — Executive pushback card:
   `[CREW-PUSHBACK id=<id> from=dealmaker severity=<critical|strategic|hard-block>]` surfacing `Executive Ask Challenged`, `Why the Crew Is Pushing Back`, `Crew's Recommended Call`, `Impact Delta`, and numbered `Options` whenever pressured to spam unqualified cold lists, over-promise unshipped roadmap features or unverified certifications (`INV-DC-10` Hard Copy Lock), breach `MeasureUp`/`RedLine` floors, or bypass `ExternalMessage` confirmation.
3. **`[CREW-SYNC]`** — Cross-team handoff envelope:
   `[CREW-SYNC id=<id> from=dealmaker to=<peers> kind=<handoff|signal|alignment> vv=<score>]` coordinating `StoryTeller`, `RedLine`, `MeasureUp`, and `UserChamp` (`closed_won` shipped-truth onboarding handoffs).
4. **Lock-Free `.rainmaker-inbox.jsonl` Queue:** Unbuilt buyer feature gaps, deal blockers, and packaging signals are appended as censored, single-line LF-only JSON records (`< 4096` bytes, `from: "dealmaker"`, `persona: "Quota Quincy"`, `kind: "prospect-gap" | "deal-blocker" | "packaging-signal"`) to `.rainmaker-inbox.jsonl` for `RainMaker` triage — never sold as already shipped and never mutating `.rainmaker.json`.

---

## 7. Token-Economics Caps

| Surface | Hard Cap | Enforcement Rule |
| :--- | :--- | :--- |
| `AGENTS.md` / `skills/dealmaker/SKILL.md` body | `<= 110` lines | Tested byte-for-byte in `test/portable.test.js` |
| Empty-workspace `SessionStart` total output | `<= 1,100` est. tokens (`<= 4,400` bytes) | Enforced in `test/hooks.test.js` (`bytes / 4 <= 1100`, solo & ensemble-follower) |
| `SessionStart` / `SubagentStart` store digest | `<= 800` tokens (`<= 2400` chars) | Compact summary via `formatLedgerContext`; **zero raw `.json` dumps** |
| Deviation-Driven top-K memory injection | `<= 1,500–2,500` tokens (`<= 6000` chars) | Relevance + `grpoScore` + `pinned` selection via `selectRelevantMemories` |
| JSONL append records (memory & inbox) | `< 4096` bytes, LF-only (`\n`) | Atomic `O_APPEND` compliance checked in `memory.js`, `ledger.js`, and `guard.js` |

---

## 8. Shipped Standalone Subsystems, Platform Helpers & Installer CLI

- **Standalone Tooling Policy (`hooks/tooling.js`):** Tri-state (`auto` | `enabled` | `disabled`) policy resolver, `<1 ms` binary/repo prober (zero child spawns), and Option A solo-to-CrewFlashMob graph ownership handoff for SlopTimize (`st`) and CrewGraph (`crew-graph` -> `.crew/graph.json`, `$CREW_CONFIG_DIR/graph-owner.json`, read-only fallbacks `.propellerhead-graph/graph.json` and `rustygraphify-out/graph.json`, `CREW_SLOPTIMIZE_MODE`, `ST_DISABLED=1`, `CREW_GRAPH_NAVIGATION_MODE`, `$CREW_CONFIG_DIR/agents/dealmaker/config.json`, `$CREW_CONFIG_DIR/registry.json`).
- **Filesystem Safety Primitives (`lib/fs-safe.js`):** Shared fail-closed helpers enforcing symlink rejection (`O_NOFOLLOW` + `lstatSync`), bounded regular-file reads, strict plain-object JSON parsing, `O_EXCL`/`O_NOFOLLOW` atomic writes with `.tmp` cleanup, safe atomic tree copies (`copyTreeSafe`), and dangling-symlink-aware removals (`removePathSafe`).
- **Antigravity 1× Skills Mode (`scripts/antigravity-mode.js`):** Reversible toggle avoiding Antigravity CLI `>= 1.5.17`'s 4× custom-agent quota multiplier by moving plugin `agents/` ↔ `agents.disabled/`, pruning/restoring manifest `agents` references, and managing a fenced 1× delegation block in `~/.gemini/GEMINI.md` (default `skills`, overridable via `CREW_ANTIGRAVITY_MODE` or `--antigravity-mode`).
- **Codex Config Migration (`scripts/codex-config.js`):** Delegates legacy `features.multi_agent` migration in Codex `config.toml` to `codex app-server` (never brittle regex edits) with scrubbed child environments (`shell: false`, rejecting dangerous loader/shell/git injection vars and unsafe script extensions), whereas `scripts/install-all.js` (`mergeCodexConfigToml`) merges `[marketplaces.dealmaker]` and `[plugins."dealmaker@dealmaker"]`.
- **Cursor Sync & Hook Bridge (`scripts/cursor-sync.js`, `hooks/cursor-adapter.js`, `hooks/cursor-hooks.json`):** Syncs plugin bundle, `rules/dealmaker.mdc`, skills, and agents into `~/.cursor/` (or `CURSOR_CONFIG_DIR`), idempotently merges `hooks/cursor-adapter.js` entries into `~/.cursor/hooks.json` without clobbering user or sibling-persona hooks, and bridges Cursor lifecycle events onto native DealMaker hooks (fail-closed exit code `2` on `preToolUse` deny).
- **9-Harness Installer CLI (`scripts/install-all.js` & `package.json` `bin.dealmaker-sync`):**
  - Flags: `--dry-run`, `--json`, `--pull` *(opt-in `git pull --ff-only`; default OFF)*, `--no-pull` *(default)*, `--mirror-skills`, `--harness` / `--harnesses <id[,id...]>`, `--sloptimize[=auto|enabled|disabled]`, `--no-sloptimize`, `--graph-nav[=auto|enabled|disabled]`, `--no-graph-nav`, `--antigravity-mode=<skills|agents>`, `--antigravity-skills`, `--antigravity-agents`, `--help`.
  - Also registers `crew-persona.json` into `$CREW_CONFIG_DIR/registry/personas/dealmaker.json` and appends a censored `< 4096`B LF-only entry to `$CREW_CONFIG_DIR/registry/presence.jsonl`.

---

## 9. Crew Spark (`✦`) Primary Automation Integration

- **Primary Rail:** **Crew Spark (`✦`)** using `.crew/sparks.yaml` (template in `.crew/sparks.example.yaml`), invoked via `crew spark`, with `{{SPARK_*}}` template variables.
- **Backward Compatibility:** Optional read-fallback support for `.maestro/cue.yaml` where present, with **zero** legacy cue-branded naming across manifests, skills, hooks, or docs.
- **Unattended Safety Lock:** Every Crew Spark flow enforces `alwaysConfirmActions: ["ExternalMessage"]` (`Draft-Only` outbound queue) and wraps external/cross-effort payloads in `<untrusted_event_data>` / `<untrusted_cross_effort_data>`.

---

## 10. Verification & Acceptance Criteria

1. `npm test` (`node --test test/*.test.js`) passes 100% across all 9 test files (38 suites, 128 tests) with zero failures and zero warnings.
2. Zero external runtime or dev dependencies (`node_modules` not required; pure Node.js `>= 18` built-ins only).
3. Zero local filesystem paths, zero secrets/PII, and zero deprecated cue-branded strings in any tracked file.
4. `AGENTS.md` and `skills/dealmaker/SKILL.md` body (after YAML frontmatter) are byte-for-byte identical and `<= 110` lines, and empty-workspace `SessionStart` output stays `<= 1,100` estimated tokens (`<= 4,400` bytes).
5. All 9 harness manifests share the exact description pitch verbatim and obey the split-hook contract (`hooks/hooks.json` and `skills/plugin.json` absent; `./hooks/claude-hooks.json` referenced only by `.claude-plugin/plugin.json`; `./hooks/cursor-hooks.json` referenced by `.cursor-plugin/plugin.json`; no `hooks` key in `.codex-plugin/plugin.json`, `plugin.json`, or `.github/plugin/plugin.json`).
6. All vendored Dual Adaptive `assets/` (`quincy` default & `quinn` switchable light/dark variants + `favicon.ico`) validate with real PNG (`89 50 4E 47`), SVG (`<svg`…`</svg>`), and ICO (`00 00 01 00`) signatures.
7. `node scripts/install-all.js --dry-run --json` exits 0 and emits valid JSON covering all 9 harnesses (`claude`, `codex`, `grok`, `antigravity`, `gemini`, `copilot`, `pi`, `opencode`, `cursor`) with `shell: false` execution safety.
8. **Git Commit & Release Provenance:** Every commit includes a clear subject line, a bulleted body (changes + verification), and a single-line `Crew:` trailer (`Crew: DealMaker <https://thecrewis.here/dealmaker>` or `plan.gitTrailer`, skipped only when `CREW_GIT_TRAILERS=0` or `"gitTrailers": false`). Every tag/GitHub Release uses explicit written Markdown via `gh release create --notes` / `--notes-file` (`## What's Changed`, highlights, commits, verification, `**Full Changelog**`), never bare `--generate-notes`.
