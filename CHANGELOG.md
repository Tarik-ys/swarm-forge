# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.6.0] - 2026-12-31

### Added

- **Cross-IDE Migration & Parity Matrix (`src/core/migrate.ts`, `swarm-forge migrate --from <ide> --to <ide> [--dir] [--apply] [--json]`):** per-IDE capability profiles (glob scoping, frontmatter, single/multi-file, skill isolation), fidelity score (0-100), lossy-conversion report, file/char/token deltas measured from real adapter output, actionable steps, and `--apply` safe writes that never overwrite hand-written files.
- **Dependency Graph (`src/core/graph.ts`, `swarm-forge graph [--format mermaid|dot|json] [--dir]`):** maps rules, skills, agents, and IDE targets; detects orphan skills, missing skills, and overloaded agents (>4 skills or all 5 permissions); exports Mermaid `flowchart`, Graphviz DOT, or JSON.
- **MCP tools 6 -> 8:** `explain_file` (reuses `explainFileContext`) and `analyze_graph` (reuses `buildDependencyGraph`).
- Tests: `tests/migrate.test.ts` (full 8x8 IDE matrix), `tests/graph.test.ts`, expanded `tests/mcp.test.ts`, shared `tests/fixture.ts`.

### Changed

- 18 total CLI commands; package and fallback version bumped to `0.6.0`; `package-lock.json` version synced.
## [0.6.0] - 2026-12-31

### Added

- **Cross-IDE Migration & Parity Matrix (`src/core/migrate.ts`, `swarm-forge migrate --from <ide> --to <ide> [--dir] [--apply] [--json]`):** per-IDE capability profiles (glob scoping, frontmatter, single/multi-file, skill isolation), fidelity score (0-100), lossy-conversion report, file/char/token deltas measured from real adapter output, actionable steps, and `--apply` safe writes that never overwrite hand-written files.
- **Dependency Graph (`src/core/graph.ts`, `swarm-forge graph [--format mermaid|dot|json] [--dir]`):** maps rules, skills, agents, and IDE targets; detects orphan skills, missing skills, and overloaded agents (>4 skills or all 5 permissions); exports Mermaid `flowchart`, Graphviz DOT, or JSON.
- **MCP tools 6 -> 8:** `explain_file` (reuses `explainFileContext`) and `analyze_graph` (reuses `buildDependencyGraph`).
- Tests: `tests/migrate.test.ts` (full 8x8 IDE matrix), `tests/graph.test.ts`, expanded `tests/mcp.test.ts`, shared `tests/fixture.ts`.

### Changed

- 18 total CLI commands; package and fallback version bumped to `0.6.0`; `package-lock.json` version synced.
## [0.5.0] - 2026-12-19

### Added

- **Per-File Context Inspector (`src/core/explain.ts`, `swarm-forge explain <file>`):**
  - Resolves which workspace rule document, skills, and agent roles apply to any normalized POSIX file path using full glob matching (including `**`, `*`, `?`, and brace expansion).
  - Surfaces matched glob patterns, skill permissions, triggers, agent focus rules, `[READ-ONLY]` role badges, and exact BPE-estimated token usage vs. tokens saved (`--dir`, `--all`, `--json`).
  - Exported `normalizePosixPath`, `matchesGlob`, `explainFileContext`, and TypeScript types (`ExplainedRule`, `ExplainedSkill`, `ExplainedAgent`, `ExplainResult`) plus `ExplainCommandOptions` and `runExplainCommand`.
  - Added `tests/explain.test.ts` covering glob matching, path normalization, rule/skill/agent matching, read-only badges, token savings, and CLI flags.
- **Static Docs & Interactive File Context Explorer (`docs/index.html`, `.github/workflows/pages.yml`):**
  - Added a flat, static monochrome documentation site and GitHub Pages deployment workflow (`docs/.nojekyll`, `actions/configure-pages@v5`, `actions/upload-pages-artifact@v3`, `actions/deploy-pages@v4`).
  - Includes an interactive browser-based File Context Explorer simulating `swarm-forge explain <file>` across the 10 built-in registry skills with sample file chips, editable path input, read-only role indicators, and live token savings bars.
  - Added concise 16-command CLI reference grouped by category and 8-IDE output matrix.

### Changed

- Registered 16 total CLI commands in `src/cli/index.ts` and updated fallback version string to `0.5.0`.
- Bumped package version to `0.5.0` and updated `README.md` with `swarm-forge explain` documentation and the live Pages link.

## [0.4.0] - 2026-12-19

### Added

- **Native MCP Stdio Server (`src/core/mcp.ts`, `swarm-forge mcp`):**
  - Implements a zero-dependency JSON-RPC 2.0 MCP server over newline-delimited stdio (`MCP_PROTOCOL_VERSION = "2024-11-05"`).
  - Exposes 6 governance tools: `list_skills`, `load_skill`, `audit_security`, `check_conflicts`, `get_token_budget`, and `plan_swarm_task`.
  - Exposes resources: `swarm://config`, `swarm://rules`, and `swarm://skills/<name>`.
  - Added `--print-config` flag to output ready-to-paste MCP client configuration JSON (`-d/--dir`, `--print-config`).
  - Added `tests/mcp.test.ts` covering protocol lifecycle, all 6 tools (including secret redaction), resources, stdio framing, and `--print-config`.
- **Self-Contained HTML Governance Report (`src/core/report.ts`, `swarm-forge report`):**
  - Generates a static, offline-ready, flat monochrome HTML report (`-d/--dir`, `-o/--out`, `--include-generated`, `--fail-on`, `--title`) with zero external assets, gradients, shadows, or animations.
  - Includes token budget utilization bars, Agent × Permission × Skill matrix flagging over-privileged reviewers, redacted security findings with live search and severity filtering, and IDE sync drift status.
  - Added `tests/report.test.ts` covering HTML/XSS escaping, secret redaction, inline JS syntax, determinism, and CLI execution.
- **Deterministic Rule Optimizer (`src/core/optimizer.ts`, `swarm-forge optimize`):**
  - Optimizes `rules.md` deterministically (CRLF normalization, trailing whitespace trim, blank line collapsing, per-section exact rule deduplication, and safe filler prose trimming) while preserving YAML frontmatter and fenced code blocks verbatim.
  - Defaults to safe preview mode (`--apply` to write, `--dry-run` to force preview, `--json`, `--sync` to re-sync IDE targets).
  - Added `tests/optimizer.test.ts` covering edge cases, idempotency, CLI options, and `doctor --fix`.
- **Doctor Auto-Fix (`swarm-forge doctor --fix`):**
  - Applies safe deterministic fixes before validating: deduplicates `config.skills` and per-agent `skills`, adds default `permissions` on `MISSING_PERMISSIONS_METADATA`, and re-syncs drifted IDE targets. Never suppresses `RULE_CONFLICT` or security findings.
- **Reusable Composite GitHub Action (`action.yml`):**
  - Runs `swarm-forge doctor`, optional security auditing (`doctor --security` and `audit --fail-on`), and `sync --check` directly from the repository with zero npm publish dependency.
  - Exposes `ok`, `error-count`, `warning-count`, `security-safe`, and `report-json` outputs, passes all inputs via `env:` to prevent script injection, and writes a Markdown summary table to `$GITHUB_STEP_SUMMARY`.
  - Added manifest validation tests in `tests/action.test.ts` and usage documentation in `README.md`.

### Changed

- Registered 15 total CLI commands in `src/cli/index.ts` and exported `mcp`, `optimizer`, and `report` modules and command runners from `src/core/index.ts` and `src/index.ts`.
- Bumped package version to `0.4.0` and added `mcp` and `governance` package keywords.
- Updated `assets/demo.svg` and `README.md` for `v0.4.0`.

## [0.3.0] - 2026-12-15

### Added

- **Core Security Audit Scanner (`src/core/security.ts`):**
  - Added `scanContentSecurity`, `summarizeSecurityFindings`, `auditWorkspaceSecurity`, and `redactSecret` with full TypeScript types (`SecuritySeverity`, `SecurityCategory`, `SecurityFinding`, `SecurityScanReport`, `SecurityScanOptions`).
  - Detects threats across 5 categories: `unicode-stealth` (BiDi overrides, zero-width smuggling, Unicode Tag block), `prompt-injection` (instruction overrides, jailbreak/DAN mode, hidden malicious HTML comments, covert user-hiding directives), `command-exfiltration` (pipe-to-shell downloads, credential/env exfiltration, reverse shells/destructive commands), `obfuscated-payload` (Base64 shell execution and suspicious decoded blobs while ignoring `data:image/...` URIs), and `secret-leak` (AWS, GitHub, OpenAI/Anthropic/Stripe/Slack tokens, PEM private keys, and assigned secret literals).
  - Enforces automatic credential redaction (`***REDACTED***`) in all finding excerpts so raw secrets are never exposed in terminal or JSON reports.
- **New `swarm-forge audit` CLI Command (12 Commands Total):**
  - Scan canonical workspace files (`-d/--dir`), standalone local Markdown/YAML/rule files (`-f/--file`), or compiled IDE target outputs (`--include-generated`).
  - Supports configurable failure thresholds (`--fail-on <critical|high|medium|low>`, defaulting to `high`) and structured `--json` output (`SecurityScanReport`).
- **Remote & Local Skill Security Gate (`swarm-forge add --allow-unsafe`):**
  - Automatically scans fetched and local skill Markdown before writing `<skillsDir>/<name>.md` or modifying `swarm.config.yaml`, blocking unsafe skills (`exit 1`) unless explicitly bypassed with `--allow-unsafe`.
- **Workspace Doctor Security Integration (`swarm-forge doctor --security`):**
  - Runs `auditWorkspaceSecurity` alongside conflict, permission, token-budget, and sync-drift checks, failing with `exit 1` and including `security` in `--json` reports when unsafe findings exist.
- **Registry & Test Security Gates:**
  - Updated `scripts/validate-registry.ts` and `tests/registry.test.ts` to run `scanContentSecurity` across all 10 built-in skills and all 4 stack presets (`rulesBody`) with zero findings.
  - Added comprehensive unit, integration, and CLI tests in `tests/security.test.ts` and `tests/cli.test.ts`.

### Changed

- Bumped package version to `0.3.0` and added `security` and `prompt-injection` package keywords.
- Updated `SECURITY.md`, `CHANGELOG.md`, and `README.md` with v0.3.0 security policy, 12-command reference, and Security Audit Scanner architecture diagram.

## [0.2.0] - 2026-12-14

### Added

- **3 New IDE Adapters (8 Targets Total):**
  - `AgentsMdAdapter` emitting `AGENTS.md` (`agents-md`)
  - `GeminiAdapter` emitting `GEMINI.md` (`gemini`)
  - `ClineAdapter` emitting `.clinerules` (`cline`)
- **6 New CLI Commands (11 Commands Total):**
  - `swarm-forge import`: Reverse-import existing IDE rule files (`.cursor/rules/*.mdc`, `CLAUDE.md`, `.windsurfrules`, `.github/copilot-instructions.md`, `AGENTS.md`, `GEMINI.md`, `.clinerules`, `.antigravity/rules.md`), deduplicate rules, auto-detect language/framework from manifests, detect conflicts, and optionally sync (`--sync`, `--dry-run`, `--force`, `--include-generated`).
  - `swarm-forge stats`: Analyze source and per-target token budgets, byte sizes, line counts, and color-coded ASCII progress bars (`--json`, `--target`, `--budget`).
  - `swarm-forge diff`: Compute unified line diffs between disk files and compiled outputs (`--stat`, `--exit-code`, `--target`).
  - `swarm-forge remove <skill>`: Remove a skill from `swarm.config.yaml` and agent assignments, delete its local Markdown file unless `--keep-file`, and re-sync targets (`--no-sync`).
  - `swarm-forge search [query]`: Filter local community skills by keyword, `--tag`, or `--permission` (`--json`).
  - `swarm-forge hook <install|uninstall|status>`: Manage marker-delimited `.git/hooks/pre-commit` hooks while preserving pre-existing hook scripts and setting `0o755` permissions (`--strict`, `--force`).
- **Live Watch Mode:** Added `sync --watch` (`startSyncWatch`) with debounced `fs.watch` monitoring on `swarm.config.yaml`, `rulesFile`, and `skillsDir`.
- **Token Budget & Core Engines:**
  - `src/core/tokens.ts`: `DEFAULT_TARGET_TOKEN_LIMITS`, `estimateTokens`, `analyzeWorkspaceTokens`, and `TokenBudgetConfigSchema`.
  - `src/core/diff.ts`: Pure unified LCS line diff engine (`computeLineDiff`, `diffWorkspaceTargets`).
  - `src/core/importer.ts`: Existing IDE rule discovery and deduplicated canonical workspace generation (`discoverExistingIdeRules`, `importFromExistingRules`).
  - Budget diagnostics (`TOKEN_BUDGET_EXCEEDED`, `TOKEN_BUDGET_WARNING`) in `validateRulesAndConfig` and token budget summaries in `swarm-forge doctor`.
- **Expanded Community Registry (10 Skills & 4 Presets):**
  - 4 new conflict-free skills: `db-migration-guardian`, `a11y-auditor`, `devops-ci-architect`, and `refactoring-surgeon`.
  - 4 curated stack presets: `nextjs-fullstack`, `node-ts-cli`, `python-fastapi`, and `go-microservice` (selectable via `init --preset <id>` and `--list-presets`).
- **Open-Source Showcase & Governance:** Added animated terminal SVG demo (`assets/demo.svg`), `SECURITY.md`, `CHANGELOG.md`, and `.github/pull_request_template.md`.

### Changed

- Expanded `IDE_TARGETS` to `["antigravity", "cursor", "windsurf", "copilot", "claude", "agents-md", "gemini", "cline"]`.
- Extended `SwarmConfigSchema` with optional `budget` configuration and `RegistryIndexSchema` with `presets`.
- Updated `scripts/validate-registry.ts` and `tests/registry.test.ts` to enforce bidirectional parity for all 10 skills and 4 presets, verify preset skill references, and validate compatibility across all 8 IDE targets.
- Upgraded `README.md` with v0.2.0 architecture diagram, 11-command reference, 8-IDE matrix, 10-skill table, and 4-preset table.

## [0.1.0] - 2026-12-14

### Added

- Initial release of `swarm-forge` CLI and TypeScript ESM library.
- Strict Zod schemas and YAML/Markdown frontmatter parser (`swarm.config.yaml`, `rules.md`, `skills/*.md`).
- Rule conflict validator (tabs vs. spaces, quotes, semicolons, ESM vs. CommonJS, `any` policy, package managers, force-push rules), permission audits, and sync drift detector.
- 5 initial IDE adapters: Google Antigravity, Cursor, Windsurf, GitHub Copilot, and Claude Code.
- 5 initial CLI commands: `init`, `sync`, `add`, `doctor`, and `swarm-plan`.
- 6 built-in community skills: `security-auditor`, `test-architect`, `api-designer`, `perf-optimizer`, `pr-reviewer`, and `docs-maintainer`.
- Automated CI workflows, registry validation script, Vitest test suite, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, and MIT `LICENSE`.

[0.4.0]: https://github.com/Tarik-ys/swarm-forge/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/Tarik-ys/swarm-forge/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/Tarik-ys/swarm-forge/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/Tarik-ys/swarm-forge/releases/tag/v0.1.0
