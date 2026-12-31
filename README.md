# swarm-forge

[![CI](https://github.com/Tarik-ys/swarm-forge/actions/workflows/ci.yml/badge.svg)](https://github.com/Tarik-ys/swarm-forge/actions/workflows/ci.yml)
[![Python 3.11+](https://img.shields.io/badge/python-3.11%2B-blue.svg)](https://www.python.org/)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)

Single source of truth for AI agent rules, skills, security audits, IDE sync, MCP server, and multi-agent swarm plans across **8 AI coding IDEs**.

Pure **Python 3.11+** rewrite (`v1.0.0`) with a single runtime dependency (`PyYAML>=6.0`).

![swarm-forge CLI workflow](assets/demo.svg)

## Quick Start

```bash
# Install from GitHub or locally
pip install "git+https://github.com/Tarik-ys/swarm-forge.git"
# or run with uvx
uvx --from "git+https://github.com/Tarik-ys/swarm-forge.git" swarm-forge --help

# Initialize from a built-in preset and sync to multiple IDEs
swarm-forge init -p nextjs-fullstack --targets cursor,claude,antigravity
swarm-forge sync
swarm-forge doctor --security
```

You can also invoke it as a module: `python -m swarm_forge <command>`.

## 8 Supported IDE Targets

| Target | Output Path(s) | Frontmatter | Glob Scoping |
| :--- | :--- | :---: | :---: |
| `antigravity` | `.antigravity/rules.md`, `.antigravity/skills/<name>/SKILL.md` | Yes | Rule-level |
| `cursor` | `.cursor/rules/project-rules.mdc`, `.cursor/rules/skill-<name>.mdc` | Yes | Per-file |
| `windsurf` | `.windsurfrules` | No | Global |
| `copilot` | `.github/copilot-instructions.md` | No | Global |
| `claude` | `CLAUDE.md` | No | Global |
| `agents-md` | `AGENTS.md` | No | Global |
| `gemini` | `GEMINI.md` | No | Global |
| `cline` | `.clinerules` | No | Global |

## 18 CLI Commands

| Command | Purpose |
| :--- | :--- |
| `init` | Initialize workspace (`--preset`, `--targets`, `--name`, `--language`, `--framework`) |
| `sync` | Generate or check IDE target rule files (`--check`, `--targets`, `--json`) |
| `doctor` | Validate rules, permissions, conflicts, drift, and security (`--fix`, `--strict`, `--security`, `--json`) |
| `audit` | Scan for Unicode stealth, prompt injection, exfiltration, base64 payloads, and secret leaks (`--fail-on`, `--json`) |
| `stats` | Estimate token usage and check per-IDE budgets (`--budget`, `--fail-on-budget`, `--json`) |
| `diff` | Show unified diff for out-of-date IDE targets (`--targets`, `--json`) |
| `explain` | POSIX glob matching & per-file context/token savings (`--json`) |
| `graph` | Dependency graph (`--format mermaid\|dot\|json`, `--out`) |
| `migrate` | 8-IDE parity matrix, lossy checks, token delta, safe `--apply` (`--from`, `--to`, `--json`) |
| `optimize` | Idempotent rules optimizer preserving frontmatter & code fences (`--write`, `--json`) |
| `report` | Offline flat-dark HTML governance report (`--out`) |
| `mcp` | Zero-dep JSON-RPC 2.0 stdio MCP server (`2024-11-05`) |
| `import` | Import existing IDE rule files with deduplication (`--dry-run`, `--json`) |
| `add` | Add skill from built-in registry or URL (`--sync`) |
| `remove` | Remove skill from workspace (`--delete-file`, `--sync`) |
| `search` | Search built-in skills (`--tag`, `--permission`) or `--presets` |
| `hook` | Cross-platform Git pre-commit hook (`install`, `uninstall`, `status`) |
| `plan` | Wave-based multi-agent swarm plan with Mermaid DAG (`--json`, `--out`) |

## MCP Server (8 Tools + 3 Resources)

Start via `swarm-forge mcp`:

- **Tools (8):** `list_skills`, `load_skill`, `audit_security`, `check_conflicts`, `get_token_budget`, `plan_swarm_task`, `explain_file`, `analyze_graph`
- **Resources (3):** `swarm://config`, `swarm://rules`, `swarm://skills/<name>`

## Built-in Registry

10 curated skills (`security-auditor`, `test-architect`, `api-designer`, `perf-optimizer`, `pr-reviewer`, `docs-maintainer`, `db-migration-guardian`, `a11y-auditor`, `devops-ci-architect`, `refactoring-surgeon`) and 4 presets (`nextjs-fullstack`, `node-ts-cli`, `python-fastapi`, `go-microservice`).

## Development

```bash
uv venv .venv --python 3.12
uv pip install --python .venv/Scripts/python.exe -e ".[dev]"
ruff check src tests
pytest -q
```

## License

[MIT](LICENSE)
