# swarm-forge

**Single source of truth for AI agent rules, reusable skills, security auditing, token budgets, HTML governance reports, an MCP stdio server, and multi-agent swarm plans across 8 AI coding IDEs.**

Modern engineering teams collaborate across **Google Antigravity**, **Cursor**, **Windsurf**, **GitHub Copilot**, **Claude Code**, **AGENTS.md**, **Gemini CLI**, and **Cline / Roo Code**—each expecting its own rule files and metadata conventions. Maintaining `.antigravity/rules.md`, `.cursor/rules/*.mdc`, `.windsurfrules`, `.github/copilot-instructions.md`, `CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, and `.clinerules` by hand causes rule drift, context bloat, contradictory instructions, hidden prompt injections, and over-privileged agent roles.

**`swarm-forge`** lets you author or reverse-import your project rules, skills, token budgets, and agent roles once in `swarm.config.yaml`, `rules.md`, and `skills/`, optimize them deterministically, audit them for security threats, conflicts, and permission hygiene, generate self-contained HTML governance reports, expose governance tools over native MCP stdio, sync across all 8 IDE targets, and plan wave-structured multi-agent executions.

![swarm-forge terminal demo](./assets/demo.svg)

**[Docs & Interactive Context Explorer →](https://tarik-ys.github.io/swarm-forge/)**

---

## Key Features

- **Write Once, Sync Across 8 IDEs**: Compile `rules.md` + `skills/` into deterministic native files for Google Antigravity, Cursor, Windsurf, GitHub Copilot, Claude Code, `AGENTS.md`, Gemini CLI, and Cline / Roo Code—with live `--watch` mode (`startSyncWatch`).
- **Per-File Context Inspector (`explain`)**: Check exactly which rule, skills, agents, permissions (`[READ-ONLY]` badges), and estimated BPE tokens apply to any file path—and how many tokens are saved by glob scoping.
- **Native MCP Stdio Server (`mcp`)**: Zero-dependency JSON-RPC 2.0 server (`2024-11-05`) exposing 8 tools (`list_skills`, `load_skill`, `audit_security`, `check_conflicts`, `get_token_budget`, `plan_swarm_task`, `explain_file`, `analyze_graph`) and resources (`swarm://config`, `swarm://rules`, `swarm://skills/<name>`).
- **Self-Contained HTML Governance Report (`report`)**: Generate an offline, flat monochrome HTML dashboard covering token budgets, Agent × Permission × Skill matrix, redacted security findings with search/filters, and IDE sync drift.
- **Deterministic Rule Optimizer (`optimize`)**: Deduplicate exact rules per section, normalize whitespace/CRLF, and trim safe filler prose while preserving YAML frontmatter and fenced code blocks verbatim—preview by default, idempotent.
- **Security Audit Scanner & Skill Gate (`audit`, `add` & `doctor --security`)**: Scan `swarm.config.yaml`, `rules.md`, `skills/*.md`, standalone files (`--file`), and compiled IDE outputs (`--include-generated`) for Unicode stealth smuggling, prompt injections, command/credential exfiltration, obfuscated Base64 payloads, and secret leaks (always redacted with `***REDACTED***`).
- **Reverse-Import Existing Rules (`import`)**: Discover hand-written IDE rules, strip frontmatter/generated headers, deduplicate identical directives, auto-detect language/framework from manifests, and flag contradictions.
- **Token Budget Analyzer & Diffs (`stats` & `diff`)**: Estimate BPE-calibrated tokens per file and target, enforce budget limits, and inspect unified `@@` hunks before writing.
- **Conflict Doctor & Auto-Fix (`doctor --fix`)**: Catch contradictory rules, missing skills, duplicate agent IDs, permission mismatches, sync drift, and security threats—and deterministically fix safe issues (`--fix`) without ever suppressing conflicts or security findings.
- **10 Skills, 4 Presets, Pre-Commit Hook & Swarm Planner**: Bootstrap from stack presets, manage `.git/hooks/pre-commit`, enforce rules in CI via `action.yml`, and generate wave-based multi-agent plans with Mermaid DAGs.

---

## Architecture

```mermaid
flowchart LR
  subgraph Legacy["Existing IDE Rules"]
    OLD["CLAUDE.md / .cursor/rules/*.mdc / .windsurfrules / AGENTS.md"]
  end

  subgraph Sources["Single Source of Truth"]
    PRESETS["Stack Presets (4 Built-in)"]
    CFG["swarm.config.yaml"]
    RULES["rules.md"]
    SKILLS["skills/*.md (10 Registry Skills)"]
  end

  subgraph Core["Core Engine"]
    IMPORTER["Reverse Importer & Deduplicator"]
    PARSER["Zod Schema & Markdown Parser"]
    SECURITY["Security Audit Scanner"]
    VALIDATOR["Conflict Validator & Drift Detector"]
    TOKENS["Token Budget Analyzer"]
    DIFF["Unified LCS Diff Engine"]
  end

  subgraph Outputs["8 IDE Adapters, Automation & Planner"]
    ADAPTERS["8 IDE Adapters (Antigravity, Cursor, Windsurf, Copilot, Claude, AGENTS.md, Gemini, Cline)"]
    HOOKS["Git Pre-Commit Hook & Sync Watch"]
    PLAN["Swarm Planner (Wave DAG + Mermaid)"]
  end

  OLD --> IMPORTER
  IMPORTER --> CFG
  IMPORTER --> RULES
  PRESETS --> CFG
  PRESETS --> RULES
  CFG --> SECURITY
  RULES --> SECURITY
  SKILLS --> SECURITY
  CFG --> PARSER
  RULES --> PARSER
  SKILLS --> PARSER
  SECURITY --> VALIDATOR
  PARSER --> VALIDATOR
  PARSER --> TOKENS
  PARSER --> DIFF
  VALIDATOR --> ADAPTERS
  TOKENS --> VALIDATOR
  ADAPTERS --> HOOKS
  CFG --> PLAN
```

---

## Quick Start

Initialize interactively with preset selection, or scaffold non-interactively with a built-in stack preset:

```bash
# Interactive wizard (preset picker + 8 IDE targets + 10 skills)
npx swarm-forge init

# Non-interactive setup from a stack preset
npx swarm-forge init --yes --preset node-ts-cli --targets antigravity,cursor,claude,agents-md,gemini
```

Already have `.cursor/rules/*.mdc`, `CLAUDE.md`, `.windsurfrules`, or `AGENTS.md` in a repository? Reverse-import them into a single source of truth:

```bash
npx swarm-forge import --sync
```

Inspect token budgets, optimize rules, preview diffs, scan for prompt-injection or secret-leak risks, generate an HTML governance report, check workspace health, install a Git pre-commit guard, start the MCP server, or plan a swarm execution:

```bash
npx swarm-forge stats
npx swarm-forge explain src/api/auth.ts
npx swarm-forge optimize --apply --sync
npx swarm-forge diff --stat
npx swarm-forge audit --include-generated
npx swarm-forge doctor --security --fix
npx swarm-forge report --out swarm-report.html
npx swarm-forge hook install
npx swarm-forge mcp --print-config
npx swarm-forge swarm-plan "Build OAuth2 RBAC middleware with rate limiting" --format markdown
```

---

## CLI Command Reference (18 Commands)

### 1. `swarm-forge init`

Scaffold `swarm.config.yaml`, `rules.md`, starter skills, and initial IDE target outputs.

```bash
swarm-forge init [options]
```

| Flag | Description |
| :--- | :--- |
| `-d, --dir <path>` | Target workspace directory (defaults to current working directory) |
| `-y, --yes` | Run non-interactively with defaults or provided flags |
| `-n, --name <name>` | Project name |
| `-l, --language <language>` | Primary programming language (e.g., `TypeScript`, `Python`, `Go`) |
| `-f, --framework <framework>` | Optional framework or runtime (e.g., `Next.js`, `FastAPI`, `Node.js CLI`) |
| `-t, --targets <targets>` | Comma-separated IDE targets (all 8 supported) |
| `-s, --skills <skills>` | Comma-separated starter skills from the registry (or `none`) |
| `-p, --preset <id>` | Apply a built-in stack preset from `registry/presets/` |
| `--list-presets` | List available stack presets in the built-in registry |
| `--force` | Overwrite existing `swarm.config.yaml`, `rules.md`, and skill files |

---

### 2. `swarm-forge sync`

Compile `swarm.config.yaml`, `rules.md`, and active `skills/` into deterministic target IDE configuration files, or watch for changes continuously.

```bash
swarm-forge sync [options]
```

| Flag | Description |
| :--- | :--- |
| `-d, --dir <path>` | Workspace root directory |
| `-t, --target <targets>` | Comma-separated subset of IDE targets to sync |
| `--dry-run` | Preview created, updated, and unchanged files without writing to disk |
| `--check` | Exit with code `1` if any generated target file is missing or outdated |
| `-w, --watch` | Watch `swarm.config.yaml`, `rulesFile`, and `skillsDir` for changes and re-sync automatically |

---

### 3. `swarm-forge import`

Reverse-import existing IDE rule files into canonical `swarm.config.yaml` and `rules.md`, deduplicating repeated directives and auto-detecting stack metadata.

```bash
swarm-forge import [options]
```

| Flag | Description |
| :--- | :--- |
| `-d, --dir <path>` | Workspace root directory |
| `--dry-run` | Preview discovered sources, deduplication counts, and conflicts without writing |
| `--force` | Overwrite existing `swarm.config.yaml` and `rules.md` files |
| `--sync` | Synchronize all detected IDE targets immediately after import |
| `--include-generated` | Include files previously generated by `swarm-forge` when scanning sources |
| `-n, --name <name>` | Override detected project name |
| `-l, --language <language>` | Override detected primary programming language |
| `-f, --framework <framework>` | Override detected framework or runtime |

---

### 4. `swarm-forge stats`

Analyze source and per-target token estimates, byte sizes, line counts, and budget utilization progress bars.

```bash
swarm-forge stats [options]
```

| Flag | Description |
| :--- | :--- |
| `-d, --dir <path>` | Workspace root directory |
| `-t, --target <targets>` | Comma-separated subset of IDE targets to analyze |
| `--json` | Output the full `WorkspaceTokenReport` structure as JSON |
| `-b, --budget <tokens>` | Override per-target token budget limit |

---

### 5. `swarm-forge diff`

Preview colorized unified line diffs between compiled rules/skills and target files currently on disk.

```bash
swarm-forge diff [options]
```

| Flag | Description |
| :--- | :--- |
| `-d, --dir <path>` | Workspace root directory |
| `-t, --target <targets>` | Comma-separated subset of IDE targets to diff |
| `--stat` | Show a compact summary table of insertions and deletions per file |
| `--exit-code` | Exit with status code `1` if any target file has pending changes (`created` or `modified`) |

---

### 6. `swarm-forge add [skill-name]`

List available registry skills or install a local/remote skill into `<skillsDir>/<name>.md`, run the built-in security gate (`scanContentSecurity`), register it in `swarm.config.yaml`, and sync IDE outputs.

```bash
swarm-forge add [skill-name] [options]
```

| Flag | Description |
| :--- | :--- |
| `-d, --dir <path>` | Workspace root directory |
| `-u, --url <raw-url>` | Fetch and validate a remote Markdown skill definition |
| `-l, --list` | Display all available skills in the built-in registry |
| `--force` | Overwrite an existing local skill file |
| `--allow-unsafe` | Install a skill even if security findings exceed the `high` threshold (prints a warning) |
| `--no-sync` | Skip automatic IDE target synchronization after installing the skill |

---

### 7. `swarm-forge remove <skill-name>`

Remove an installed skill from `swarm.config.yaml` (global `skills` and all agent assignments), delete its local Markdown file, and re-sync targets.

```bash
swarm-forge remove <skill-name> [options]
```

| Flag | Description |
| :--- | :--- |
| `-d, --dir <path>` | Workspace root directory |
| `--keep-file` | Keep the skill Markdown file in `<skillsDir>` while removing config references |
| `--no-sync` | Skip automatic IDE sync after removing the skill |

---

### 8. `swarm-forge search [query]`

Search built-in community skills by keyword, exact tag, or required permission.

```bash
swarm-forge search [query] [options]
```

| Flag | Description |
| :--- | :--- |
| `-t, --tag <tag>` | Filter skills by exact tag |
| `-p, --permission <perm>` | Filter skills requiring permission (`read`, `write`, `execute`, `network`, `git`) |
| `--json` | Output matching `RegistrySkillEntry[]` results as JSON |

---

### 9. `swarm-forge doctor`

Validate schema integrity, detect conflicting rules across `rules.md` and active skills, audit agent least-privilege permissions, inspect token budget thresholds, check IDE sync drift, and optionally run the Security Audit Scanner.

```bash
swarm-forge doctor [options]
```

| Flag | Description |
| :--- | :--- |
| `-d, --dir <path>` | Workspace root directory |
| `--json` | Emit structured JSON diagnostics, drift items, `tokens`, and optional `security` report |
| `--strict` | Fail (`exit 1`) on warnings in addition to errors and sync drift |
| `--security` | Run `auditWorkspaceSecurity` and fail (`exit 1`) on unsafe security findings |
| `--fix` | Apply safe deterministic fixes before validating (deduplicate skill lists, add default permissions, re-sync drifted targets; never suppresses conflicts or security findings) |

---

### 10. `swarm-forge audit`

Scan canonical workspace files (`swarm.config.yaml`, `rules.md`, active `skills/*.md`), standalone Markdown/YAML files (`--file`), or compiled IDE outputs (`--include-generated`) for Unicode stealth smuggling, prompt injections, command/credential exfiltration, obfuscated Base64 payloads, and leaked secrets (always redacted with `***REDACTED***`).

```bash
swarm-forge audit [options]
```

| Flag | Description |
| :--- | :--- |
| `-d, --dir <path>` | Workspace root directory (defaults to current working directory) |
| `-f, --file <paths...>` | Scan specific local Markdown/YAML/rule files directly without requiring `swarm.config.yaml` |
| `--include-generated` | Also scan compiled IDE target files in workspace mode |
| `--fail-on <severity>` | Minimum severity threshold to fail (`critical`, `high`, `medium`, `low`; defaults to `high`) |
| `--json` | Output structured `SecurityScanReport` JSON |

---

### 11. `swarm-forge hook <action>`

Manage a marker-delimited `.git/hooks/pre-commit` hook (`install`, `uninstall`, or `status`) that runs `swarm-forge doctor` while preserving existing custom hook lines.

```bash
swarm-forge hook <install|uninstall|status> [options]
```

| Flag | Description |
| :--- | :--- |
| `-d, --dir <path>` | Workspace root directory containing `.git/hooks` |
| `--strict` | Run `swarm-forge doctor --strict` inside the pre-commit hook |
| `--force` | Replace an existing `swarm-forge` hook block or repair malformed markers |

---

### 12. `swarm-forge swarm-plan <task>`

Generate a wave-based multi-agent execution plan with domain tagging, dependency DAGs, file ownership boundaries, and verification gates.

```bash
swarm-forge swarm-plan <task> [options]
```

| Flag | Description |
| :--- | :--- |
| `-f, --format <markdown\|json>` | Output format (`markdown` with Mermaid diagram, or structured `json`) |
| `-o, --out <path>` | Write the generated plan to a file path in addition to stdout |
| `-d, --dir <path>` | Workspace directory containing optional `swarm.config.yaml` context |

---

### 13. `swarm-forge optimize`

Deterministically tighten `rules.md` to reduce token usage while preserving YAML frontmatter and fenced code blocks verbatim. Normalizes CRLF, trims trailing whitespace, collapses blank lines, deduplicates exact rules within the same section, and strips safe filler prose. Preview by default and idempotent.

```bash
swarm-forge optimize [options]
```

| Flag | Description |
| :--- | :--- |
| `-d, --dir <path>` | Workspace root directory |
| `--apply` | Write optimized `rules.md` back to disk |
| `--dry-run` | Force preview mode without modifying files |
| `--json` | Output structured JSON optimization report |
| `--sync` | Re-sync IDE target files after applying optimizations |

---

### 14. `swarm-forge report`

Generate a self-contained, offline, flat monochrome HTML governance report covering token budget bars, Agent × Permission × Skill matrix (flagging over-privileged reviewers), redacted security findings with search and severity filters, and IDE sync drift.

```bash
swarm-forge report [options]
```

| Flag | Description |
| :--- | :--- |
| `-d, --dir <path>` | Workspace root directory |
| `-o, --out <path>` | Output HTML file path (defaults to `swarm-report.html`) |
| `--include-generated` | Include compiled IDE target files in the security audit |
| `--fail-on <severity>` | Exit `1` if findings meet threshold (`critical`, `high`, `medium`, `low`) |
| `--title <title>` | Custom HTML report title |

---

### 15. `swarm-forge mcp`

Start a zero-dependency native MCP server over newline-delimited JSON-RPC 2.0 stdio (`2024-11-05`). Exposes 8 tools (`list_skills`, `load_skill`, `audit_security`, `check_conflicts`, `get_token_budget`, `plan_swarm_task`, `explain_file`, `analyze_graph`) and resources (`swarm://config`, `swarm://rules`, `swarm://skills/<name>`).

```bash
swarm-forge mcp [options]
```

| Flag | Description |
| :--- | :--- |
| `-d, --dir <path>` | Workspace root directory |
| `--print-config` | Print ready-to-paste MCP client JSON configuration and exit |

---

### 16. `swarm-forge explain <file-path>`

Inspect which workspace rule document, skills, agents, permissions (`[READ-ONLY]` badges), and estimated BPE tokens apply to a specific file path—showing exact matched glob patterns and tokens saved.

```bash
swarm-forge explain <file-path> [options]
```

| Flag | Description |
| :--- | :--- |
| `-d, --dir <path>` | Workspace root directory |
| `-a, --all` | Show unmatched skills and agents as well |
| `--json` | Output the full `ExplainResult` structure as JSON |

---

### 17. `swarm-forge migrate`

Analyze feature fidelity and lossy conversions when moving rules between any two of the 8 supported IDEs (glob scoping, frontmatter, single- vs multi-file layout, skill isolation, token/character delta). `--apply` compiles the target IDE files and never overwrites hand-written files (those without the swarm-forge header).

```bash
swarm-forge migrate --from <ide> --to <ide> [options]
```

| Flag | Description |
| :--- | :--- |
| `--from <ide>` | Source IDE target (required) |
| `--to <ide>` | Destination IDE target (required) |
| `-d, --dir <path>` | Workspace root directory |
| `--apply` | Write the target IDE files (safe writes) |
| `--json` | Machine-readable plan with fidelity score, lossy list, deltas, and steps |

---

### 18. `swarm-forge graph`

Map rules, skills, agents, and IDE targets as a dependency graph. Detects orphan skills (not assigned to any agent), skills referenced but missing on disk, and overloaded agents (more than 4 skills or all 5 permissions).

```bash
swarm-forge graph [--format mermaid|dot|json] [--dir <path>]
```

---

## Supported AI IDEs Matrix (8 Targets)

| Target ID | IDE / Tool | Output Path(s) | Default Token Limit | Multi-Skill Support |
| :--- | :--- | :--- | :---: | :--- |
| `antigravity` | Google Antigravity | `.antigravity/rules.md`, `.antigravity/skills/<name>/SKILL.md` | `6,000` | Native per-skill `SKILL.md` directories (never clobbers root `rules.md`) |
| `cursor` | Cursor | `.cursor/rules/project-rules.mdc`, `.cursor/rules/skill-<name>.mdc` | `3,500` | Dedicated `.mdc` file per skill with `description`, `globs`, `alwaysApply` |
| `windsurf` | Windsurf | `.windsurfrules` | `4,000` | Embedded agent roles & active skills guide |
| `copilot` | GitHub Copilot | `.github/copilot-instructions.md` | `4,000` | Embedded agent roles & active skills guide |
| `claude` | Claude Code | `CLAUDE.md` | `5,000` | Embedded agent roles & active skills guide |
| `agents-md` | AGENTS.md | `AGENTS.md` | `4,500` | Open standard agent instructions with embedded skills & roles |
| `gemini` | Gemini CLI | `GEMINI.md` | `5,000` | Embedded agent roles & active skills guide |
| `cline` | Cline / Roo Code | `.clinerules` | `4,000` | Embedded agent roles & active skills guide |

Token budgets are configurable per workspace in `swarm.config.yaml` under `budget` (`maxTokensPerTarget`, `warnThresholdPercent`, and per-target overrides in `targetLimits`).

---

## Built-in Community Skills Registry (10 Skills)

All 10 built-in skills in [`registry/index.json`](./registry/index.json) enforce least-privilege permissions and are continuously validated together across all 8 IDE targets for zero rule conflicts and zero security findings:

| Skill | Permissions | Tags | Description |
| :--- | :--- | :--- | :--- |
| `security-auditor` | `read` | `security`, `owasp`, `audit`, `appsec`, `vulnerabilities` | Performs read-only application security audits covering OWASP Top 10 risks, authentication, secrets hygiene, and dependency safety. |
| `test-architect` | `read`, `write`, `execute` | `testing`, `quality`, `tdd`, `integration`, `coverage` | Designs and implements deterministic unit, integration, and end-to-end test suites with comprehensive edge-case coverage. |
| `api-designer` | `read`, `write` | `api`, `contracts`, `schema`, `rest`, `interfaces` | Designs consistent, backwards-compatible HTTP, RPC, and programmatic interface contracts with strict validation and error semantics. |
| `perf-optimizer` | `read`, `write`, `execute` | `performance`, `profiling`, `optimization`, `benchmarks`, `latency` | Profiles runtime hotspots and eliminates algorithmic, I/O, memory, and bundle bottlenecks using measurement-driven optimization. |
| `pr-reviewer` | `read` | `code-review`, `pull-request`, `quality`, `correctness`, `maintainability` | Conducts thorough read-only code and pull request reviews focused on correctness, edge cases, maintainability, and test adequacy. |
| `docs-maintainer` | `read`, `write` | `documentation`, `readme`, `guides`, `reference`, `markdown` | Authors and synchronizes accurate technical documentation, READMEs, CLI references, and architecture guides with implemented code. |
| `db-migration-guardian` | `read`, `write` | `database`, `migrations`, `sql`, `schema`, `zero-downtime` | Designs zero-downtime database schema migrations with safe rollbacks, lock awareness, backfill strategies, and index hygiene. |
| `a11y-auditor` | `read` | `accessibility`, `a11y`, `wcag`, `aria`, `frontend` | Performs read-only WCAG 2.2 AA accessibility audits covering semantic HTML, keyboard navigation, ARIA correctness, and color contrast. |
| `devops-ci-architect` | `read`, `write` | `devops`, `ci-cd`, `containers`, `automation`, `release` | Architects deterministic CI/CD pipelines, multi-stage containers, least-privilege workflows, and reproducible release automation. |
| `refactoring-surgeon` | `read`, `write`, `execute` | `refactoring`, `architecture`, `clean-code`, `maintainability`, `tech-debt` | Executes behavior-preserving structural refactors in small verified steps to reduce complexity, coupling, and technical debt. |

---

## Built-in Stack Presets (4 Presets)

Start immediately with a pre-configured stack preset via `npx swarm-forge init --preset <id>` or inspect them via `npx swarm-forge init --list-presets`:

| Preset ID | Stack | Default IDE Targets | Included Skills | Description |
| :--- | :--- | :--- | :--- | :--- |
| `nextjs-fullstack` | TypeScript / Next.js | `antigravity`, `cursor`, `copilot`, `claude`, `agents-md` | `security-auditor`, `a11y-auditor`, `api-designer`, `test-architect` | Production full-stack Next.js and TypeScript workspace preset with security, accessibility, API contracts, and testing guardrails. |
| `node-ts-cli` | TypeScript / Node.js CLI | `antigravity`, `cursor`, `windsurf`, `copilot`, `claude` | `test-architect`, `pr-reviewer`, `docs-maintainer`, `security-auditor` | Command-line tool preset for Node.js and TypeScript focusing on deterministic execution, typed schemas, PR quality, and docs. |
| `python-fastapi` | Python / FastAPI | `antigravity`, `cursor`, `copilot`, `claude`, `gemini` | `api-designer`, `security-auditor`, `db-migration-guardian`, `test-architect` | Backend API preset for Python and FastAPI featuring strict Pydantic contracts, safe database migrations, security, and testing. |
| `go-microservice` | Go / Microservice | `antigravity`, `cursor`, `claude`, `agents-md`, `cline` | `perf-optimizer`, `security-auditor`, `devops-ci-architect`, `test-architect` | High-throughput Go microservice preset emphasizing context propagation, profiling, CI/CD container hygiene, security, and testing. |

---

## Programmatic Usage

`swarm-forge` exports its core engine, security audit scanner, 8 IDE adapters, token analyzer, diff engine, reverse-importer, hook helpers, watch runner, and swarm planner as an ESM TypeScript library:

```ts
import {
  analyzeWorkspaceTokens,
  auditWorkspaceSecurity,
  diffWorkspaceTargets,
  generateForTargets,
  generateSwarmPlan,
  importFromExistingRules,
  installPreCommitHook,
  loadWorkspace,
  scanContentSecurity,
  startSyncWatch,
  validateWorkspace,
} from "swarm-forge";

const workspace = await loadWorkspace(process.cwd());
const { validation, drift } = await validateWorkspace(workspace);
const security = await auditWorkspaceSecurity(workspace, { includeGenerated: true });
const tokens = analyzeWorkspaceTokens({
  config: workspace.config,
  rules: workspace.rules,
  skills: workspace.skills,
});
const diffs = await diffWorkspaceTargets(workspace);

if (!validation.valid || !drift.inSync || !security.safe) {
  console.error(validation.errors, drift.items, security.findings, diffs.length);
}

const files = generateForTargets({
  config: workspace.config,
  rules: workspace.rules,
  skills: workspace.skills,
});

const plan = generateSwarmPlan("Implement OAuth2 RBAC middleware", workspace.config);
console.log(files.length, tokens.totalSourceTokens, plan.waves.length);
```

---

## GitHub Action

Run `swarm-forge` directly in CI using the reusable composite action in [`action.yml`](./action.yml) (no npm registry publish required):

```yaml
name: AI Rules Check

on:
  pull_request:
  push:
    branches: [main]

jobs:
  swarm-forge:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - id: forge
        uses: Tarik-ys/swarm-forge@main
        with:
          working-directory: "."
          strict: "false"
          security: "true"
          sync-check: "true"
          fail-on: "high"
          node-version: "22"
      - name: Print summary outputs
        if: always()
        env:
          OK: ${{ steps.forge.outputs.ok }}
          ERRORS: ${{ steps.forge.outputs.error-count }}
          WARNINGS: ${{ steps.forge.outputs.warning-count }}
          SECURITY_SAFE: ${{ steps.forge.outputs.security-safe }}
          REPORT_JSON: ${{ steps.forge.outputs.report-json }}
        run: |
          echo "ok=$OK errors=$ERRORS warnings=$WARNINGS security_safe=$SECURITY_SAFE report=$REPORT_JSON"
```

| Input | Default | Description |
| :--- | :---: | :--- |
| `working-directory` | `"."` | Workspace directory containing `swarm.config.yaml` |
| `strict` | `"false"` | Treat validation warnings as errors (`doctor --strict`) |
| `security` | `"true"` | Enable security auditing (`doctor --security` and `audit --fail-on`) |
| `sync-check` | `"true"` | Verify generated IDE outputs are synced (`sync --check`) |
| `fail-on` | `"high"` | Minimum security severity threshold (`critical`, `high`, `medium`, `low`) |
| `node-version` | `"22"` | Node.js version configured via `actions/setup-node@v4` |

Outputs: `ok`, `error-count`, `warning-count`, `security-safe`, and `report-json`. A Markdown summary table with error, warning, drift, sync, and security counts is written automatically to `$GITHUB_STEP_SUMMARY`.

---

## Contributing, Security & Releases

1. Create skills in `registry/skills/<skill-name>.md` or presets in `registry/presets/<preset-id>.json`, register them in [`registry/index.json`](./registry/index.json), and run:

```bash
npm run typecheck
npm run lint
npm test
npm run build
npm run validate:registry
```

- [Contributing Guide](./CONTRIBUTING.md) — Local development, adapter contract, and PR checklist
- [Pull Request Template](./.github/pull_request_template.md) — Verification gates for contributors
- [Security Policy](./SECURITY.md) — Vulnerability disclosure process, `swarm-forge audit` scanner, and remote skill security gate
- [Changelog](./CHANGELOG.md) — Release notes for `0.6.0`, `0.5.0`, `0.4.0`, `0.3.0`, `0.2.0`, and `0.1.0`
- [Code of Conduct](./CODE_OF_CONDUCT.md) — Community standards

---

## License

[MIT](./LICENSE) © 2026 swarm-forge contributors
