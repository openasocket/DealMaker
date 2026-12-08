# Installing DealMaker (`Quota Quincy` — Quincy ↔ Quinn)

DealMaker ships a zero-dependency, cross-platform **9-harness installer & updater** (`scripts/install-all.js`, Node.js `>= 18`, `shell: false` on every child process).

## Quick Install

Run from a local clone of `openasocket/DealMaker`. Note that `package.json` is `"private": true`, so `npx dealmaker-sync` works inside a local clone or after running `npm link`:

```bash
# Detect and sync all installed harnesses + Crew Presence Registry
node scripts/install-all.js

# Equivalent npm scripts (or bin alias inside a local clone / after `npm link`)
npm run install:all
npm run sync
npx dealmaker-sync

# Preview detected harnesses and planned changes without writing files
node scripts/install-all.js --dry-run
node scripts/install-all.js --dry-run --json
```

---

## Supported Harnesses (All 9 Targets)

The installer auto-detects installed CLIs and config directories (or syncs only the harnesses passed via `--harness`):

| Harness | ID | Synced Target Paths & Behavior | Native CLI Alternative |
| :--- | :--- | :--- | :--- |
| **Claude Code** | `claude` | `~/.claude/plugins/marketplaces/dealmaker`, `~/.claude/plugins/cache/dealmaker/dealmaker/<version>` *(prunes superseded versions)*, `~/.claude/settings.json`, `~/.claude/plugins/installed_plugins.json`, `~/.claude/plugins/known_marketplaces.json` *(adds `dealmaker` entry; respects `$CLAUDE_CONFIG_DIR`)* | `claude plugin marketplace add openasocket/DealMaker && claude plugin install dealmaker@dealmaker` |
| **OpenAI Codex** | `codex` | `~/.codex/plugins/cache/dealmaker/dealmaker/<version>` *(prunes superseded cache versions & stale `plugin-install-*` temp dirs)*, `~/.codex/plugins/marketplaces/dealmaker` *(synced only when `~/.codex/plugins/marketplaces` already exists)*, `~/.codex/config.toml` *(merges `[marketplaces.dealmaker]` with `source_type = "git"` and `[plugins."dealmaker@dealmaker"]` with `enabled = true`; runs `migrateCodexConfig()` via `codex app-server` when legacy `features.multi_agent` is present; respects `$CODEX_HOME`)* | `codex plugin marketplace add openasocket/DealMaker && codex plugin add dealmaker@dealmaker` |
| **Grok CLI** | `grok` | `~/.grok/installed-plugins/dealmaker-local`, `~/.grok/config.toml`, `~/.grok/installed-plugins/registry.json` | `grok plugin install openasocket/DealMaker --trust` |
| **Antigravity CLI** | `antigravity` | Detected when `agy` or `antigravity` is on `PATH`, or `~/.gemini/config/plugins` or `~/.gemini/antigravity-cli` exists. Syncs `~/.gemini/config/plugins/dealmaker` and manages the shared 1x rule block in `~/.gemini/GEMINI.md` *(skips touching `~/.gemini/GEMINI.md` if Antigravity is undetected)* | `agy plugin install https://github.com/openasocket/DealMaker` |
| **Gemini CLI** | `gemini` | `~/.gemini/extensions/dealmaker` | `gemini extensions install https://github.com/openasocket/DealMaker` |
| **GitHub Copilot CLI** | `copilot` | `~/.copilot/plugins/dealmaker` *(also checks `$XDG_CONFIG_HOME/github-copilot` for detection)* | `copilot plugin marketplace add openasocket/DealMaker && copilot plugin install dealmaker@dealmaker` |
| **Pi Coding Agent / Oh My Pi** | `pi` | `~/.pi/agent/extensions/dealmaker` *(and `~/.omp/agent/extensions/dealmaker` if `~/.omp` exists)* | `pi install .` |
| **OpenCode / Kilo Code** | `opencode` | `~/.config/opencode/dealmaker` + ESM shim `~/.config/opencode/plugins/dealmaker.mjs` *(respects `$XDG_CONFIG_HOME`)* | Load `.opencode/plugins/dealmaker.mjs` |
| **Cursor** | `cursor` | `~/.cursor/plugins/dealmaker`, `~/.cursor/skills/dealmaker*`, `~/.cursor/rules/dealmaker.mdc`, `~/.cursor/agents/`, `~/.cursor/hooks.json` *(respects `$CURSOR_CONFIG_DIR`)* | `node scripts/install-all.js --harness cursor` |

---

## Crew Presence Registry & `$CREW_CONFIG_DIR`

`$CREW_CONFIG_DIR` resolves in strict precedence order:
1. `$CREW_CONFIG_DIR` (when set and non-empty)
2. `$XDG_CONFIG_HOME/crew` (when `$XDG_CONFIG_HOME` is set and non-empty)
3. `~/.config/crew` (default fallback)

Every live sync writes DealMaker's canonical persona descriptor, appends a bounded (`< 4096`-byte, LF-only JSONL) presence record, and persists tooling settings under `$CREW_CONFIG_DIR`:

- **Persona descriptor:** `$CREW_CONFIG_DIR/registry/personas/dealmaker.json`
- **Presence log:** `$CREW_CONFIG_DIR/registry/presence.jsonl`
- **Agent tooling config:** `$CREW_CONFIG_DIR/agents/dealmaker/config.json`

This allows sibling Crew personas (`HeadHoncho`, `RainMaker`, `StoryTeller`, `MeasureUp`, `RedLine`, `UserChamp`, and DomainCraft/community personas) to discover DealMaker automatically without scanning arbitrary filesystem paths.

---

## CLI Flags Reference

```bash
node scripts/install-all.js [options]
```

### Output & Preview
- `--dry-run` — Preview detected harnesses, registry entries, tooling policy, and planned filesystem changes without mutating any files.
- `--json` — Emit a machine-readable JSON sync report covering all 9 harnesses, registry state, and tooling policy.
- `--help`, `-h` — Print usage and exit `0`.

### Selective Harness Targeting
- `--harness <id[,id...]>` / `--harnesses <id[,id...]>` — Sync only the specified harness(es). Accepts comma-separated values or repeated flags across all 9 IDs (`claude`, `codex`, `grok`, `antigravity`, `gemini`, `copilot`, `pi`, `opencode`, `cursor`).

```bash
node scripts/install-all.js --harness claude,cursor
node scripts/install-all.js --harness codex --harness antigravity
```

### Standalone Skill Pruning & `--mirror-skills`
- By default, the installer **prunes stale standalone `dealmaker` / `dealmaker-*` skill directories** to prevent duplicate slash commands when plugin bundles are installed:
  - `$CLAUDE_CONFIG_DIR/skills` (defaults to `~/.claude/skills`) when `claude` is detected and selected.
  - `$CODEX_HOME/skills` (defaults to `~/.codex/skills`) when `codex` is detected and selected.
  - `~/.agents/skills` globally whenever `~/.agents/skills` already exists (or always created/synced when `--mirror-skills` is passed).
- `--mirror-skills` — Opt in to mirroring standalone `dealmaker` and `dealmaker-*` skill directories into those locations instead of pruning them.

### Antigravity Quota Mode
- `--antigravity-mode=<value>` or `--antigravity-mode <value>` — Switch Antigravity between the **1x quota-safe `skills` default** (moves `agents/` → `agents.disabled/`, removes `"agents"` from `plugin.json` and `.cursor-plugin/plugin.json` in the installed bundle, and upserts the shared fenced 1x rule block in `~/.gemini/GEMINI.md`) and **4x custom `agents` mode** (restores `agents.disabled/` → `agents/`, restores `"agents": "./agents"`, and strips the fenced 1x rule block).
- Accepted value aliases:
  - **1x skills mode:** `skills`, `skill`, `1x`, `off`, `disabled`, `false`, `0`
  - **4x custom agents mode:** `agents`, `agent`, `custom`, `4x`, `on`, `enabled`, `true`, `1`
- `--antigravity-skills` — Shorthand alias for `--antigravity-mode=skills` (default; also configurable via `CREW_ANTIGRAVITY_MODE`).
- `--antigravity-agents` — Shorthand alias for `--antigravity-mode=agents`.
- When Antigravity is not detected (`agy`/`antigravity` absent from `PATH`, and neither `~/.gemini/config/plugins` nor `~/.gemini/antigravity-cli` exists), the installer skips Antigravity and does not touch `~/.gemini/GEMINI.md`.

### Git Auto-Pull (`--pull` / `--no-pull`)
- Auto-pull is **OFF by default** so running the installer never unexpectedly mutates a local checkout or performs network I/O.
- `--pull` — Opt in to updating the checkout before syncing. Runs `git pull --ff-only origin main --tags` **only** when `.git` exists, `git` is on `PATH`, the current branch is `main`, an `origin` remote URL is configured, and the working tree is clean (skips otherwise).
- `--no-pull` — Explicitly disable git pull (matches the safe default).

### Optional Crew Tooling Policy
Live sync persists the resolved SlopTimize (`st`) and CrewGraph (`crew-graph`, https://github.com/openasocket/crew-graph) graph-navigation policy to `$CREW_CONFIG_DIR/agents/dealmaker/config.json`:

- `--sloptimize[=auto|enabled|disabled]` (or `--sloptimize <mode>`) — Configure SlopTimize (`st`) command-output condensation mode. Passing bare `--sloptimize` without a value resolves to `enabled` (default when omitted: `CREW_SLOPTIMIZE_MODE`, `ST_DISABLED=1`, persisted config, or `auto`).
- `--no-sloptimize` — Disable SlopTimize (`st`) prefixing cleanly (alias for `--sloptimize=disabled`).
- `--graph-nav[=auto|enabled|disabled]` (or `--graph-nav <mode>`) — Configure CrewGraph (`crew-graph`) codebase graph-navigation mode. Passing bare `--graph-nav` without a value resolves to `enabled` (default when omitted: `CREW_GRAPH_NAVIGATION_MODE`, persisted config, or `auto`).
- `--no-graph-nav` — Disable graph navigation cleanly (alias for `--graph-nav=disabled`).
- **Standalone `crew-graph` install & CrewFlashMob handoff:** In solo DealMaker mode, install `crew-graph` via `node scripts/install-tools.js --tools crew-graph` (downloads SHA-256-verified prebuilt binaries from `https://github.com/openasocket/crew-graph/releases/latest/download/`, with `cargo install --git https://github.com/openasocket/crew-graph.git --locked crew-graph` fallback) and build with `crew-graph build --json --owner dealmaker --respect-owner`. When CrewFlashMob is installed (`$CREW_CONFIG_DIR/graph-owner.json` has `"owner": "crew-flashmob"`), DealMaker yields graph installs/writes to CrewFlashMob and reads `.crew/graph.json` read-only (refresh via `crew-flashmob graph refresh`).
- **Environment variables:** `ST_DISABLED=1` (disables `st`), `CREW_SLOPTIMIZE_MODE`, `CREW_GRAPH_NAVIGATION_MODE`, `CREW_SLOPTIMIZE_PROMPT` (verified prompt file path), and `CREW_GRAPH_NAVIGATION_PROMPT` (verified prompt file path).

---

## Verification

Run the zero-dependency test suite and installer dry-run check:

```bash
npm test
node scripts/install-all.js --dry-run --json
```

Expected: all tests pass with exit code `0`, and `--dry-run --json` reports `summary.totalHarnesses` (`9`) and `registry.id` (`"dealmaker"`) with zero `stderr` warnings.

---

## Uninstall & Reset

1. **Remove synced harness bundles** for any harnesses you installed:
   - **Claude Code:** Remove `~/.claude/plugins/marketplaces/dealmaker` and `~/.claude/plugins/cache/dealmaker`, remove `"dealmaker@dealmaker"` from `~/.claude/settings.json` and `~/.claude/plugins/installed_plugins.json`, and remove `"dealmaker"` from `~/.claude/plugins/known_marketplaces.json`.
   - **OpenAI Codex:** Remove `~/.codex/plugins/cache/dealmaker` (and `~/.codex/plugins/marketplaces/dealmaker` if present), and remove `[marketplaces.dealmaker]` and `[plugins."dealmaker@dealmaker"]` from `~/.codex/config.toml`.
   - **Grok CLI:** Remove `~/.grok/installed-plugins/dealmaker-local`, `"dealmaker-local"` in `~/.grok/installed-plugins/registry.json`, and `"dealmaker"` in `~/.grok/config.toml`.
   - **Antigravity CLI:** Remove `~/.gemini/config/plugins/dealmaker`. Note that the block in `~/.gemini/GEMINI.md` (`<!-- crew-antigravity-1x:start -->` … `<!-- crew-antigravity-1x:end -->`) is the **shared Crew 1x rule block** (reversible via `--antigravity-mode=agents`); do **not** delete it if other installed Crew personas rely on 1x mode.
   - **Gemini CLI:** Remove `~/.gemini/extensions/dealmaker`.
   - **GitHub Copilot CLI:** Remove `~/.copilot/plugins/dealmaker`.
   - **Pi / Oh My Pi:** Remove `~/.pi/agent/extensions/dealmaker` (and `~/.omp/agent/extensions/dealmaker` if present).
   - **OpenCode / Kilo Code:** Remove `~/.config/opencode/dealmaker` and `~/.config/opencode/plugins/dealmaker.mjs` (or under `$XDG_CONFIG_HOME/opencode`).
   - **Cursor:** Remove `~/.cursor/plugins/dealmaker`, `~/.cursor/skills/dealmaker*`, `~/.cursor/rules/dealmaker.mdc`, DealMaker agent files in `~/.cursor/agents/`, and DealMaker hook entries in `~/.cursor/hooks.json` (or under `$CURSOR_CONFIG_DIR`).
2. **Remove Crew Presence Registry descriptor & agent tooling config:**
   - Delete `$CREW_CONFIG_DIR/registry/personas/dealmaker.json`.
   - Delete `$CREW_CONFIG_DIR/agents/dealmaker/config.json` (or `$CREW_CONFIG_DIR/agents/dealmaker/`).
3. **Optional — reset DealMaker memory & project state:**
   - Run `/dealmaker-memory reset` inside any supported harness, or remove `$CREW_CONFIG_DIR/memory/agents/dealmaker/`.
   - Project-local deal state lives in `.dealmaker.json` at your repository root (or `$CREW_CONFIG_DIR/projects/dealmaker/` when `/dealmaker share off` is enabled).
