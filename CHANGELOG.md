# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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

[0.2.0]: https://github.com/Tarik-ys/swarm-forge/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/Tarik-ys/swarm-forge/releases/tag/v0.1.0
