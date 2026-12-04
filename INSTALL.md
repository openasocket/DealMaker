# Installing DealMaker (`Quota Quinn` — Quinn ↔ Quincy)

DealMaker ships a zero-dependency, cross-platform **9-harness installer & updater** (`scripts/install-all.js`, Node.js `>= 18`, `shell: false` on every child process).

## Quick Install

Run from a clone of `openasocket/DealMaker` (or via the `dealmaker-sync` binary):

```bash
# Detect and sync all installed harnesses + Crew Presence Registry
node scripts/install-all.js

# Or via npm script / bin alias
npm run sync
npx dealmaker-sync

# Preview detected harnesses and planned changes without writing files
node scripts/install-all.js --dry-run
node scripts/install-all.js --dry-run --json
```

---

## Supported Harnesses (All 9 Targets)

The installer auto-detects installed CLIs and config directories (or syncs only the harnesses passed via `--harness`):

| Harness | ID | Synced Target Paths | Native CLI Alternative |
| :--- | :--- | :--- | :--- |
| **Claude Code** | `claude` | `~/.claude/plugins/marketplaces/dealmaker`, `~/.claude/plugins/cache/dealmaker/dealmaker/<version>`, `~/.claude/settings.json`, `~/.claude/plugins/installed_plugins.json` *(respects `$CLAUDE_CONFIG_DIR`)* | `claude plugin marketplace add openasocket/DealMaker && claude plugin install dealmaker@dealmaker` |
| **OpenAI Codex** | `codex` | `~/.codex/plugins/cache/dealmaker/dealmaker/<version>`, `~/.codex/plugins/marketplaces/dealmaker`, `~/.codex/config.toml` *(respects `$CODEX_HOME`)* | `codex plugin marketplace add openasocket/DealMaker && codex plugin add dealmaker@dealmaker` |
| **Grok CLI** | `grok` | `~/.grok/installed-plugins/dealmaker-local`, `~/.grok/config.toml`, `~/.grok/installed-plugins/registry.json` | `grok plugin install openasocket/DealMaker --trust` |
| **Antigravity CLI** | `antigravity` | `~/.gemini/config/plugins/dealmaker` (+ `~/.gemini/GEMINI.md` 1x skills rule when in `skills` mode) | `agy plugin install https://github.com/openasocket/DealMaker` |
| **Gemini CLI** | `gemini` | `~/.gemini/extensions/dealmaker` | `gemini extensions install https://github.com/openasocket/DealMaker` |
| **GitHub Copilot CLI** | `copilot` | `~/.copilot/plugins/dealmaker` *(also checks `$XDG_CONFIG_HOME/github-copilot`)* | `copilot plugin marketplace add openasocket/DealMaker && copilot plugin install dealmaker@dealmaker` |
| **Pi Coding Agent / Oh My Pi** | `pi` | `~/.pi/agent/extensions/dealmaker` *(and `~/.omp/agent/extensions/dealmaker` if `~/.omp` exists)* | `pi install .` |
| **OpenCode / Kilo Code** | `opencode` | `~/.config/opencode/dealmaker` + ESM shim `~/.config/opencode/plugins/dealmaker.mjs` *(respects `$XDG_CONFIG_HOME`)* | Load `.opencode/plugins/dealmaker.mjs` |
| **Cursor** | `cursor` | `~/.cursor/plugins/dealmaker`, `~/.cursor/skills/dealmaker*`, `~/.cursor/rules/dealmaker.mdc`, `~/.cursor/agents/`, `~/.cursor/hooks.json` *(respects `$CURSOR_CONFIG_DIR`)* | `node scripts/install-all.js --harness cursor` |

---

## Crew Presence Registry

Every sync writes DealMaker's canonical persona descriptor and appends a bounded (`< 4096`-byte, LF-only JSONL) presence record under `$CREW_CONFIG_DIR` (defaults to `~/.config/crew`):

- **Persona descriptor:** `$CREW_CONFIG_DIR/registry/personas/dealmaker.json`
- **Presence log:** `$CREW_CONFIG_DIR/registry/presence.jsonl`

This allows sibling Crew personas (`HeadHoncho`, `RainMaker`, `StoryTeller`, `MeasureUp`, `RedLine`, `UserChamp`, etc.) to discover DealMaker automatically without scanning arbitrary filesystem paths.

---

## CLI Flags Reference

```bash
node scripts/install-all.js [options]
```

### Output & Preview
- `--dry-run` — Preview detected harnesses, registry entries, and planned filesystem changes without mutating any files.
- `--json` — Emit a machine-readable JSON sync report covering all 9 harnesses, registry state, and tooling policy.
- `--help`, `-h` — Print usage and exit `0`.

### Selective Harness Targeting
- `--harness <id[,id...]>` / `--harnesses <id[,id...]>` — Sync only the specified harness(es). Accepts comma-separated values or repeated flags across all 9 IDs (`claude`, `codex`, `grok`, `antigravity`, `gemini`, `copilot`, `pi`, `opencode`, `cursor`).

```bash
node scripts/install-all.js --harness claude,cursor
node scripts/install-all.js --harness codex --harness antigravity
```

### Standalone Skill Pruning & `--mirror-skills`
- By default, the installer **prunes stale standalone `dealmaker` / `dealmaker-*` skill directories** under `~/.claude/skills`, `~/.codex/skills`, and `~/.agents/skills` when the plugin bundle is installed. This prevents duplicate slash commands (e.g., `/dealmaker` appearing twice from both the plugin bundle and a standalone skill copy).
- `--mirror-skills` — Opt in to mirroring standalone `dealmaker` and `dealmaker-*` skill directories into those standalone skill locations instead of pruning them.

### Antigravity Quota Mode
- `--antigravity-mode=<skills|agents>` — Switch Antigravity between the **1x quota-safe `skills` default** (disables custom subagent definitions via `agents` → `agents.disabled` and syncs the global `~/.gemini/GEMINI.md` rule) and **4x custom `agents` mode** (re-enables custom subagents and removes the 1x override rule). Also keeps `plugin.json` and `.cursor-plugin/plugin.json` `"agents"` references reversibly in sync.
- `--antigravity-skills` — Shorthand alias for `--antigravity-mode=skills` (default; also configurable via `CREW_ANTIGRAVITY_MODE=skills`).
- `--antigravity-agents` — Shorthand alias for `--antigravity-mode=agents` (also configurable via `CREW_ANTIGRAVITY_MODE=agents`).

### Git Auto-Pull (`--pull` / `--no-pull`)
- Auto-pull is **OFF by default** so running the installer never unexpectedly mutates a local checkout or performs network I/O.
- `--pull` — Opt in to updating the checkout before syncing. Safely runs `git pull --ff-only` **only** when the repository is on a clean `main` branch tracking `origin` (skips dirty working trees, non-`main` branches, or non-`origin` upstreams).
- `--no-pull` — Explicitly disable git pull (matches the safe default).

### Optional Crew Tooling Policy
- `--sloptimize[=auto|enabled|disabled]` — Configure SlopTimize (`st`) command-output condensation mode (default: `CREW_SLOPTIMIZE_MODE` or `auto`).
- `--no-sloptimize` — Disable SlopTimize (`st`) prefixing cleanly (alias for `--sloptimize=disabled`).
- `--graph-nav[=auto|enabled|disabled]` — Configure RustyGraphify codebase graph-navigation mode (default: `CREW_GRAPH_NAVIGATION_MODE` or `auto`).
- `--no-graph-nav` — Disable graph navigation cleanly (alias for `--graph-nav=disabled`).

---

## Verification

Run the zero-dependency test suite and installer dry-run check:

```bash
npm test
node scripts/install-all.js --dry-run --json
```

Expected: all tests pass with exit code `0`, and `--dry-run --json` reports `"totalHarnesses": 9` with `"registry.id": "dealmaker"` and zero `stderr` warnings.

---

## Uninstall & Reset

1. **Remove synced harness bundles** for any harnesses you installed:
   - Claude Code: `~/.claude/plugins/marketplaces/dealmaker`, `~/.claude/plugins/cache/dealmaker`, and remove `"dealmaker@dealmaker"` from `~/.claude/settings.json` / `~/.claude/plugins/installed_plugins.json`.
   - OpenAI Codex: `~/.codex/plugins/cache/dealmaker`, `~/.codex/plugins/marketplaces/dealmaker`, and remove `[marketplaces.dealmaker]` / `[plugins."dealmaker@dealmaker"]` from `~/.codex/config.toml`.
   - Grok CLI: `~/.grok/installed-plugins/dealmaker-local`, `"dealmaker-local"` in `~/.grok/installed-plugins/registry.json`, and `"dealmaker"` in `~/.grok/config.toml`.
   - Antigravity CLI: `~/.gemini/config/plugins/dealmaker` (and remove the DealMaker block from `~/.gemini/GEMINI.md` if present).
   - Gemini CLI: `~/.gemini/extensions/dealmaker`.
   - GitHub Copilot CLI: `~/.copilot/plugins/dealmaker`.
   - Pi / Oh My Pi: `~/.pi/agent/extensions/dealmaker` (and `~/.omp/agent/extensions/dealmaker` if present).
   - OpenCode / Kilo Code: `~/.config/opencode/dealmaker` and `~/.config/opencode/plugins/dealmaker.mjs`.
   - Cursor: `~/.cursor/plugins/dealmaker`, `~/.cursor/skills/dealmaker*`, `~/.cursor/rules/dealmaker.mdc`, DealMaker agent files in `~/.cursor/agents/`, and DealMaker hook entries in `~/.cursor/hooks.json`.
2. **Remove Crew Presence Registry descriptor:**
   - Delete `$CREW_CONFIG_DIR/registry/personas/dealmaker.json`.
3. **Optional — reset DealMaker memory:**
   - Run `/dealmaker-memory reset` inside any supported harness, or remove `$CREW_CONFIG_DIR/memory/agents/dealmaker/`.
   - Project-local deal state lives in `.dealmaker.json` at your repository root (or `$CREW_CONFIG_DIR/projects/dealmaker/` when `/dealmaker share off` is enabled).
