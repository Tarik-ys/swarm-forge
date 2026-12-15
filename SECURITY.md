# Security Policy

## Supported Versions

Security updates and bug fixes are actively provided for the following releases of **swarm-forge**:

| Version | Supported |
| :--- | :--- |
| `0.2.x` | Yes |
| `0.1.x` | No (upgrade to `0.2.x`) |

---

## Reporting a Vulnerability

Please **do not** disclose security vulnerabilities through public GitHub issues or pull requests.

If you discover a security issue in `swarm-forge`, please report it privately using GitHub Security Advisories:

- **Preferred channel:** [Open a private Security Advisory](https://github.com/Tarik-ys/swarm-forge/security/advisories/new) on `Tarik-ys/swarm-forge`

### What to Include

To help us triage and resolve the report quickly, please include:

1. The affected `swarm-forge` version and Node.js version.
2. The CLI command, programmatic API, or adapter involved.
3. Minimal reproduction steps or a proof-of-concept workspace configuration.
4. Expected versus actual security behavior and potential impact.

### Response Timeline

- **Acknowledgement:** Within 48 hours of receipt.
- **Initial triage:** Within 5 business days with severity assessment and affected scope.
- **Remediation & disclosure:** Coordinated fix release and advisory publication once a patch is verified.

---

## Security Scope & Hardening Model

`swarm-forge` compiles project rules and skill definitions into native AI IDE configuration files. Its security boundaries focus on deterministic validation, safe filesystem operations, and explicit least-privilege metadata:

### 1. Remote Skill Fetching (`swarm-forge add --url`)

- Remote skills are only fetched when explicitly requested via `--url <raw-url>`.
- Fetched Markdown content is parsed strictly through `parseSkillFile` and validated against `SkillFrontmatterSchema` (Zod) before writing to `<skillsDir>/<name>.md`.
- Skill identifiers are constrained to `/^[a-z0-9-]+$/`, preventing arbitrary filenames or directory traversal during installation.
- `swarm-forge` never executes scripts embedded in Markdown skill files during `add`, `sync`, or `doctor`. However, because compiled rule files are consumed as instructions by AI coding assistants, always inspect third-party remote skills before adding them to shared repositories.

### 2. Path Traversal & Filesystem Boundaries

- Workspace loading (`loadWorkspace`), sync outputs (`generateForTargets`), preset loading (`loadLocalPreset`), and skill removal (`remove`) validate identifiers and resolve paths within the configured workspace root or package `registry/` directory.
- Generated adapter outputs never overwrite the user's canonical `rules.md` source file when `rulesFile === "rules.md"`.

### 3. Git Pre-Commit Hook Isolation (`swarm-forge hook`)

- `swarm-forge hook install` requires an existing `.git/hooks` directory and restricts modifications to `.git/hooks/pre-commit`.
- Managed commands are enclosed between `# BEGIN swarm-forge hook` and `# END swarm-forge hook` markers so existing repository hook logic is preserved on install and uninstall.
- Hook files are written with explicit `0o755` executable permissions and only run local `swarm-forge doctor` checks.

### 4. Agent Least-Privilege Auditing

- `swarm-forge doctor` audits agent permissions against assigned skills (`SKILL_PERMISSION_MISMATCH`) and flags reviewer or auditor agents granted `write` or `git` access (`OVERPRIVILEGED_AGENT`).

### Out of Scope

- Vulnerabilities inside third-party AI coding IDEs that consume generated files.
- Prompt injection risks inside user-authored `rules.md` or untrusted private repositories.
- Compromise of the host operating system or local environment outside `swarm-forge`.
