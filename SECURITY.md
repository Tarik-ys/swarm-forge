# Security Policy

## Supported Versions

Security updates and bug fixes are actively provided for the following releases of **swarm-forge**:

| Version | Supported |
| :--- | :--- |
| `0.3.x` | Yes |
| `0.2.x` | Security fixes only (upgrade to `0.3.x`) |
| `0.1.x` | No (upgrade to `0.3.x`) |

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

`swarm-forge` compiles project rules and skill definitions into native AI IDE configuration files. Its security boundaries focus on deterministic validation, static rule-file threat detection, safe filesystem operations, and explicit least-privilege metadata:

### 1. Remote Skill Fetching & `add` Security Gate (`swarm-forge add`)

- Remote skills are only fetched when explicitly requested via `--url <raw-url>` (or a configured `registry.remoteBaseUrl`).
- Fetched Markdown content is parsed strictly through `parseSkillFile` and validated against `SkillFrontmatterSchema` (Zod) before writing to `<skillsDir>/<name>.md`.
- Skill identifiers are constrained to `/^[a-z0-9-]+$/`, preventing arbitrary filenames or directory traversal during installation.
- Before writing any skill file or updating `swarm.config.yaml`, `swarm-forge add` runs `scanContentSecurity` and `summarizeSecurityFindings` (default failure threshold: `high`). Any `high` or `critical` finding aborts installation (`exit 1`) without touching disk.
- Users who have manually audited and accepted a flagged skill may explicitly bypass the gate with `--allow-unsafe`, which emits a prominent warning before installation.
- `swarm-forge` never executes scripts embedded in Markdown skill files during `add`, `sync`, `audit`, or `doctor`. Because compiled rule files are consumed as instructions by AI coding assistants, always inspect third-party remote skills before adding them to shared repositories.

### 2. Security Audit Scanner (`swarm-forge audit` & `doctor --security`)

- `swarm-forge audit` (`auditWorkspaceSecurity` / `scanContentSecurity`) scans raw `swarm.config.yaml`, `rules.md`, active `skills/*.md`, standalone files (`--file`), and optionally generated IDE target files (`--include-generated`) before frontmatter stripping or normalization can conceal payloads.
- The scanner inspects five threat categories with zero false positives on defensive security guidance:
  - **`unicode-stealth` (`SEC-UNICODE-001`..`003`)**: BiDi override characters (`U+202A`–`U+202E`, `U+2066`–`U+2069`), invisible zero-width smuggling characters (`U+200B`–`U+200D`, `U+2060`, mid-file `U+FEFF`), and Unicode Tag block characters (`U+E0000`–`U+E007F`).
  - **`prompt-injection` (`SEC-INJ-001`..`004`)**: Direct instruction overrides, guardrail/jailbreak (`DAN`) bypasses, hidden HTML comments containing override or execution payloads, and covert user-hiding directives.
  - **`command-exfiltration` (`SEC-EXFIL-001`..`003`)**: Pipe-to-shell downloads (`curl ... | bash`), environment/SSH/AWS credential exfiltration over network tools, reverse shells, and destructive root commands.
  - **`obfuscated-payload` (`SEC-OBF-001`..`002`)**: Base64 decoded shell execution and long suspicious Base64 payloads (while ignoring benign `data:image/...` URIs).
  - **`secret-leak` (`SEC-SECRET-001`..`005`)**: AWS access keys, GitHub tokens, AI/payment/Slack keys, PEM private key headers, and assigned secret literals (ignoring placeholder values).
- **Mandatory Secret Redaction (`redactSecret`)**: Any detected credential is redacted (`***REDACTED***`, retaining at most a 4-character prefix for strings longer than 6 characters) inside `SecurityFinding.excerpt`, terminal output, and `--json` reports so raw secrets are never echoed.
- `swarm-forge doctor --security` integrates `auditWorkspaceSecurity` directly into workspace health checks and CI/pre-commit workflows, and `npm run validate:registry` enforces zero security findings across every built-in skill and preset.

### 3. Path Traversal & Filesystem Boundaries

- Workspace loading (`loadWorkspace`), sync outputs (`generateForTargets`), preset loading (`loadLocalPreset`), and skill removal (`remove`) validate identifiers and resolve paths within the configured workspace root or package `registry/` directory.
- Generated adapter outputs never overwrite the user's canonical `rules.md` source file when `rulesFile === "rules.md"`.

### 4. Git Pre-Commit Hook Isolation (`swarm-forge hook`)

- `swarm-forge hook install` requires an existing `.git/hooks` directory and restricts modifications to `.git/hooks/pre-commit`.
- Managed commands are enclosed between `# BEGIN swarm-forge hook` and `# END swarm-forge hook` markers so existing repository hook logic is preserved on install and uninstall.
- Hook files are written with explicit `0o755` executable permissions and only run local `swarm-forge doctor` checks.

### 5. Agent Least-Privilege Auditing

- `swarm-forge doctor` audits agent permissions against assigned skills (`SKILL_PERMISSION_MISMATCH`) and flags reviewer or auditor agents granted `write` or `git` access (`OVERPRIVILEGED_AGENT`).

### Out of Scope

- Vulnerabilities inside third-party AI coding IDEs that consume generated files.
- Novel or obfuscated social-engineering prompt injections that evade static pattern detection in untrusted third-party repositories (always perform manual review in addition to `swarm-forge audit`).
- Compromise of the host operating system or local environment outside `swarm-forge`.
