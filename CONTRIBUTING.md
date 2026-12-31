# Contributing to swarm-forge

Thank you for helping improve **swarm-forge**! We welcome contributions across core validation, IDE adapters, CLI ergonomics, test coverage, documentation, and community skills.

Please read our [Code of Conduct](./CODE_OF_CONDUCT.md) before participating.

---

## Development Setup

### Prerequisites

- **Node.js** `>= 20.0.0` (Node 20 and Node 22 are tested in CI)
- **npm** (bundled with Node.js)
- **Git**

### Local Installation

```bash
git clone https://github.com/swarm-forge/swarm-forge.git
cd swarm-forge
npm install
```

### Verification Commands

Run the full verification suite before opening a pull request:

```bash
# Typecheck with TypeScript (tsc --noEmit)
npm run typecheck

# Lint and check formatting with Biome
npm run lint

# Auto-fix formatting and safe lint rules
npm run lint:fix

# Run the Vitest test suite
npm test

# Build ESM CLI and library bundles with tsup
npm run build

# Validate community skill registry parity and conflict safety
npm run validate:registry
```

You can also execute the built CLI directly after `npm run build`:

```bash
node dist/cli.js --help
```

---

## Project Architecture

```text
swarm-forge/
├── src/
│   ├── core/
│   │   ├── schema.ts       # Zod schemas & YAML config serialization
│   │   ├── parser.ts       # Frontmatter, Markdown sections & workspace loader
│   │   ├── validator.ts    # Conflict detection, permission audits & sync drift
│   │   └── index.ts
│   ├── adapters/
│   │   ├── base.ts         # IdeAdapter interface, AdapterContext & GENERATED_HEADER
│   │   ├── antigravity.ts  # .antigravity/rules.md + .antigravity/skills/*/SKILL.md
│   │   ├── cursor.ts       # .cursor/rules/*.mdc with YAML frontmatter
│   │   ├── windsurf.ts     # .windsurfrules
│   │   ├── copilot.ts      # .github/copilot-instructions.md
│   │   ├── claude.ts       # CLAUDE.md
│   │   └── index.ts
│   ├── cli/
│   │   ├── planner.ts      # Wave-based multi-agent swarm execution planner
│   │   ├── commands/       # init, sync, add, doctor, swarm-plan
│   │   ├── utils/          # Registry resolution & terminal UI formatting
│   │   └── index.ts
│   └── index.ts            # Public programmatic API entrypoint
├── registry/
│   ├── index.json          # Community skill catalog metadata
│   └── skills/             # Curated skill Markdown definitions
├── scripts/
│   └── validate-registry.ts
└── tests/                  # Unit & integration tests via Vitest
```

### Adapter Architecture Overview

Every IDE target implements the `IdeAdapter` contract defined in `src/adapters/base.ts`:

```ts
export interface AdapterContext {
  config: SwarmConfig;
  rules: RuleDocument;
  skills: SkillDocument[];
}

export interface GeneratedFile {
  relativePath: string;
  content: string;
  target: IdeTarget;
}

export interface IdeAdapter {
  readonly target: IdeTarget;
  readonly displayName: string;
  generate(ctx: AdapterContext): GeneratedFile[];
}
```

#### Key Adapter Design Principles

1. **Deterministic output:** `GENERATED_HEADER` and generated bodies must never contain timestamps, random IDs, or machine-specific paths. Calling `generate(ctx)` repeatedly with identical inputs must produce byte-for-byte identical output so `swarm-forge sync --check` and `swarm-forge doctor` work reliably in CI.
2. **Non-clobbering behavior:** Adapters must never overwrite the user's canonical source `rules.md` or `skills/` files. For example, `AntigravityAdapter` only emits a root `rules.md` if `config.rulesFile !== "rules.md"`.
3. **Valid target formats:** Adapters targeting frontmatter-based formats (such as Cursor `.mdc` files) must emit valid YAML frontmatter (`description`, `globs`, `alwaysApply`).
4. **Adding a new adapter:**
   - Add the target ID to `IDE_TARGETS` in `src/core/schema.ts`.
   - Implement `IdeAdapter` in `src/adapters/<target>.ts`.
   - Register the instance in `src/adapters/index.ts` (`getAdapter` / `getAllAdapters`).
   - Add deterministic output and format tests in `tests/adapters.test.ts` and update the README matrix.

---

## Submitting a New Community Skill PR

Community skills live in `registry/skills/<skill-name>.md` and are indexed in `registry/index.json`. Every PR modifying `registry/**` automatically triggers `.github/workflows/validate-registry.yml`.

### 1. Skill File Requirements (`registry/skills/<skill-name>.md`)

Every skill file must begin with YAML frontmatter delimited by `---` and satisfy `SkillFrontmatterSchema`:

| Field | Requirement | Example |
| :--- | :--- | :--- |
| `name` | Kebab-case matching filename without `.md` (`/^[a-z0-9-]+$/`) | `security-auditor` |
| `version` | Semantic version (`/^\d+\.\d+\.\d+$/`) | `"1.0.0"` |
| `description` | Clear summary, at least 10 characters | `"Audits codebases for OWASP Top 10..."` |
| `author` | Author handle or team identifier | `"your-github-handle"` |
| `tags` | Non-empty string array | `["security", "audit"]` |
| `appliesTo` | Glob patterns (defaults to `["**/*"]`) | `["src/**/*"]` |
| `permissions` | Non-empty subset of `read`, `write`, `execute`, `network`, `git` | `["read"]` |
| `triggers` | Array of contexts that activate the skill | `["auth changes", "API routes"]` |

Follow the frontmatter with a comprehensive Markdown body (minimum 50 characters; aim for 60–120 lines) structured with:
- **Role & Mission**
- **Core Workflow / Checklist**
- **Constraints & Guardrails**
- **Output Format**
- **Anti-Patterns to Avoid**

### 2. Conflict-Free Policy

Skills in the community registry are frequently combined together in the same workspace. **Do not include formatting or tooling mandates** in community skills that could conflict with project rules or sibling skills—for example:
- Do not mandate tabs vs. spaces, single vs. double quotes, or semicolons vs. no semicolons.
- Do not mandate a specific package manager (`npm`, `pnpm`, `yarn`, `bun`) or module system (`ESM` vs. `CommonJS`).
- Do not override `any` or `git push --force` policies globally unless the skill is explicitly dedicated to that boundary.

### 3. `registry/index.json` Checklist

Add an entry to the `skills` array in `registry/index.json` with **exact field parity** to your skill's YAML frontmatter:

- [ ] `name` matches frontmatter `name` and filename (`<name>.md`)
- [ ] `version` matches frontmatter `version`
- [ ] `description` matches frontmatter `description` verbatim
- [ ] `author` matches frontmatter `author`
- [ ] `tags` matches frontmatter `tags`
- [ ] `permissions` matches frontmatter `permissions`
- [ ] `file` is set to `"skills/<name>.md"`
- [ ] Least-privilege permissions applied (for example, review/audit skills should typically request `["read"]`, avoiding `write` or `git`)
- [ ] `npm run validate:registry` exits `0`
- [ ] `npx vitest run tests/registry.test.ts` passes cleanly

---

## Pull Request Process

1. Fork the repository and create a feature branch from `main`.
2. Ensure all code, comments, and docs are in clear English with zero `TODO`, `FIXME`, or placeholder stubs.
3. Add or update unit/integration tests under `tests/`.
4. Run `npm run typecheck && npm run lint && npm test && npm run build && npm run validate:registry`.
5. Open a pull request describing the motivation, changes, and verification results.
