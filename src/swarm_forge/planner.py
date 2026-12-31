"""Wave-based multi-agent swarm task planner with Mermaid DAG rendering."""

from __future__ import annotations

import re
from dataclasses import dataclass

from .schema import SwarmConfig

_DOMAIN_RULES: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("auth", re.compile(r"\b(auth|oauth|oauth2|oidc|rbac|abac|acl|login|logout|session|sso|jwt|token|mfa|permission|role)\b", re.I)),
    ("security", re.compile(r"\b(security|rate[- ]?limit(?:ing)?|csrf|xss|sql[- ]?injection|encrypt|decrypt|sanitize|audit|secret|helmet|cors|csp|hardening|vuln(?:erability)?)\b", re.I)),
    ("api", re.compile(r"\b(api|rest|graphql|grpc|endpoint|route|middleware|webhook|http|controller|openapi|swagger|server)\b", re.I)),
    ("frontend", re.compile(r"\b(ui|ux|frontend|react|vue|svelte|next(?:\.js)?|component|css|tailwind|dashboard|page|form|browser)\b", re.I)),
    ("database", re.compile(r"\b(db|database|sql|postgres(?:ql)?|mysql|sqlite|mongo(?:db)?|prisma|drizzle|schema|migration|query|redis|storage|repository)\b", re.I)),
    ("performance", re.compile(r"\b(perf|performance|latency|throughput|benchmark|cache|caching|optimize|optimization|memory|profiling|pool|concurrency)\b", re.I)),
    ("cli", re.compile(r"\b(cli|command|terminal|prompt|flag|arg(?:ument)?|subcommand|stdin|stdout|tui)\b", re.I)),
    ("docs", re.compile(r"\b(doc|docs|documentation|readme|guide|changelog|jsdoc|typedoc|manual)\b", re.I)),
    ("testing", re.compile(r"\b(test|tests|testing|e2e|unit|integration|coverage|mock|vitest|jest|playwright|pytest|regression)\b", re.I)),
)


@dataclass(slots=True)
class SwarmSubTask:
    id: str
    role: str  # "architect" | "coder" | "reviewer" | "tester"
    title: str
    wave: int
    depends_on: list[str]
    objectives: list[str]
    deliverables: list[str]
    ownership_boundary: list[str]
    verification: list[str]

    def to_dict(self) -> dict[str, object]:
        return {
            "id": self.id,
            "role": self.role,
            "title": self.title,
            "wave": self.wave,
            "dependsOn": list(self.depends_on),
            "objectives": list(self.objectives),
            "deliverables": list(self.deliverables),
            "ownershipBoundary": list(self.ownership_boundary),
            "verification": list(self.verification),
        }


@dataclass(slots=True)
class SwarmWave:
    wave: int
    name: str
    parallel: bool
    task_ids: list[str]

    def to_dict(self) -> dict[str, object]:
        return {
            "wave": self.wave,
            "name": self.name,
            "parallel": self.parallel,
            "taskIds": list(self.task_ids),
        }


@dataclass(slots=True)
class SwarmExecutionPlan:
    task: str
    domain_tags: list[str]
    waves: list[SwarmWave]
    subtasks: list[SwarmSubTask]
    coordination_rules: list[str]
    verification_gates: list[str]
    project_context: dict[str, object] | None = None

    def to_dict(self) -> dict[str, object]:
        out: dict[str, object] = {
            "task": self.task,
            "domainTags": list(self.domain_tags),
            "waves": [w.to_dict() for w in self.waves],
            "subtasks": [s.to_dict() for s in self.subtasks],
            "coordinationRules": list(self.coordination_rules),
            "verificationGates": list(self.verification_gates),
        }
        if self.project_context is not None:
            out["projectContext"] = dict(self.project_context)
        return out


def detect_domain_tags(task: str) -> list[str]:
    matched = [tag for tag, pattern in _DOMAIN_RULES if pattern.search(task)]
    return matched if matched else ["general"]


def _verification_commands(config: SwarmConfig | None) -> list[str]:
    lang = config.project.language.lower() if config else ""
    if "typescript" in lang or lang == "ts":
        return ["npm run typecheck", "npm run lint", "npm test", "npm run build"]
    if "javascript" in lang or lang == "js" or "node" in lang:
        return ["npm run lint", "npm test"]
    if "python" in lang:
        return ["ruff check .", "mypy .", "pytest"]
    if "go" in lang:
        return ["go vet ./...", "go test ./..."]
    if "rust" in lang:
        return ["cargo clippy --all-targets", "cargo test"]
    return [
        "Run project static typecheck and linter",
        "Run unit and integration test suite",
        "Verify clean build artifacts",
    ]


def _build_coder_subtasks(
    task: str, domain_tags: list[str], base_verify: list[str]
) -> list[SwarmSubTask]:
    has = domain_tags.__contains__
    is_multi = sum(1 for t in domain_tags if t != "general") >= 2 or bool(
        re.search(r"\b(with|and)\b", task, re.I)
    )

    if has("frontend") and (has("api") or has("database") or has("auth")):
        return [
            SwarmSubTask(
                id="coder-1",
                role="coder",
                title="Implement backend endpoints, domain logic, and persistence",
                wave=2,
                depends_on=["arch-1"],
                objectives=[
                    f"Implement core backend handlers and validation for: {task}",
                    "Enforce strict input validation, error mapping, and contract parity",
                ],
                deliverables=[
                    "Backend route/controller handlers and domain services",
                    "Typed request/response schemas and error responses",
                ],
                ownership_boundary=["src/api/**", "src/server/**", "src/core/**", "src/db/**"],
                verification=base_verify[:2],
            ),
            SwarmSubTask(
                id="coder-2",
                role="coder",
                title="Implement frontend views, state management, and API integration",
                wave=2,
                depends_on=["arch-1"],
                objectives=[
                    f"Build user-facing UI flows and client integration for: {task}",
                    "Handle loading, empty, authorization, and validation error states cleanly",
                ],
                deliverables=[
                    "UI components and client state/API hooks",
                    "Accessible form/action feedback and error boundary handling",
                ],
                ownership_boundary=["src/ui/**", "src/components/**", "src/pages/**", "src/client/**"],
                verification=base_verify[:2],
            ),
        ]

    if has("auth") and (has("security") or has("api")):
        return [
            SwarmSubTask(
                id="coder-1",
                role="coder",
                title="Implement authentication verification and RBAC policy engine",
                wave=2,
                depends_on=["arch-1"],
                objectives=[
                    f"Build token validation, principal extraction, and RBAC permission evaluation for: {task}",
                    "Enforce fail-closed authorization defaults when claims, scopes, or roles are missing",
                ],
                deliverables=[
                    "Token/session verifier and RBAC policy evaluator",
                    "Typed auth context and structured 401/403 error types",
                ],
                ownership_boundary=["src/auth/**", "src/policies/**", "src/core/**"],
                verification=base_verify[:2],
            ),
            SwarmSubTask(
                id="coder-2",
                role="coder",
                title="Implement middleware pipeline, rate limiting, and security controls",
                wave=2,
                depends_on=["arch-1"],
                objectives=[
                    "Wire request middleware ordering (rate limit, auth, RBAC enforcement, audit logging)",
                    "Implement sliding-window/token-bucket rate limiting with safe fallback and headers",
                ],
                deliverables=[
                    "Composable middleware and rate limiter implementation",
                    "Standardized 429 Too Many Requests handling and Retry-After headers",
                ],
                ownership_boundary=["src/middleware/**", "src/security/**", "src/routes/**"],
                verification=base_verify[:2],
            ),
        ]

    if has("database") and (has("api") or has("performance")):
        return [
            SwarmSubTask(
                id="coder-1",
                role="coder",
                title="Implement data schema, migrations, and repository queries",
                wave=2,
                depends_on=["arch-1"],
                objectives=[
                    f"Design schema constraints, indexes, and parameterized data access for: {task}",
                    "Prevent N+1 queries and ensure transactional consistency",
                ],
                deliverables=[
                    "Schema definitions and reversible migration scripts",
                    "Typed repository/store layer with query bounds",
                ],
                ownership_boundary=["src/db/**", "src/models/**", "migrations/**"],
                verification=base_verify[:2],
            ),
            SwarmSubTask(
                id="coder-2",
                role="coder",
                title="Implement service orchestration, caching, and API transport",
                wave=2,
                depends_on=["arch-1"],
                objectives=[
                    "Expose service endpoints wired to the repository layer with bounded latency",
                    "Add input validation, structured errors, and cache invalidation hooks",
                ],
                deliverables=[
                    "Service and route handlers adhering to Wave 1 contracts",
                    "Response serialization and error-handling middleware",
                ],
                ownership_boundary=["src/api/**", "src/services/**", "src/cache/**"],
                verification=base_verify[:2],
            ),
        ]

    if is_multi:
        return [
            SwarmSubTask(
                id="coder-1",
                role="coder",
                title="Implement core domain engine and primary modules",
                wave=2,
                depends_on=["arch-1"],
                objectives=[
                    f"Implement primary domain models, state transitions, and core logic for: {task}",
                    "Keep public interfaces strictly aligned with Wave 1 contracts",
                ],
                deliverables=[
                    "Core domain modules with typed exports",
                    "Deterministic validation and explicit error paths",
                ],
                ownership_boundary=["src/core/**", "src/domain/**"],
                verification=base_verify[:2],
            ),
            SwarmSubTask(
                id="coder-2",
                role="coder",
                title="Implement integration adapters, handlers, and configuration wiring",
                wave=2,
                depends_on=["arch-1"],
                objectives=[
                    f"Build integration surface, CLI/API entrypoints, and cross-cutting safeguards for: {task}",
                    "Ensure zero overlapping file edits with coder-1",
                ],
                deliverables=[
                    "Adapters, handlers, or command wiring consuming core contracts",
                    "Configuration parsing and user-facing diagnostics",
                ],
                ownership_boundary=["src/adapters/**", "src/cli/**", "src/handlers/**"],
                verification=base_verify[:2],
            ),
        ]

    return [
        SwarmSubTask(
            id="coder-1",
            role="coder",
            title=f"Implement core functionality for {domain_tags[0]} task",
            wave=2,
            depends_on=["arch-1"],
            objectives=[
                f"Implement all required modules and error handling for: {task}",
                "Follow Wave 1 contracts and workspace rules without modifying test files",
            ],
            deliverables=[
                "Production source implementation matching Wave 1 interface contracts",
                "Structured error handling and input validation",
            ],
            ownership_boundary=["src/**"],
            verification=base_verify[:2],
        )
    ]


def generate_swarm_plan(task: str, config: SwarmConfig | None = None) -> SwarmExecutionPlan:
    """Generate a wave-based multi-agent execution plan for a task."""
    normalized = task.strip()
    if not normalized:
        raise ValueError("Task description cannot be empty.")

    domain_tags = detect_domain_tags(normalized)
    base_verify = _verification_commands(config)

    arch = SwarmSubTask(
        id="arch-1",
        role="architect",
        title="Define architecture contracts, boundaries, and acceptance criteria",
        wave=1,
        depends_on=[],
        objectives=[
            f'Break down "{normalized}" into explicit module boundaries and typed interfaces',
            "Assign disjoint file ownership for downstream Coder and Tester tracks",
            (
                "Document threat model, fail-closed authz rules, and rate-limit/abuse boundaries"
                if ("auth" in domain_tags or "security" in domain_tags)
                else "Specify error semantics, edge cases, and non-functional constraints"
            ),
        ],
        deliverables=[
            "Shared interface contracts and data flow specification",
            "Disjoint file ownership matrix and acceptance checklist",
        ],
        ownership_boundary=["docs/architecture/**", "specs/**", "shared type contracts only"],
        verification=[
            "Verify interface contracts cover all functional requirements and error states",
            "Confirm zero file-ownership overlap between Wave 2 parallel tracks",
        ],
    )

    coders = _build_coder_subtasks(normalized, domain_tags, base_verify)
    coder_ids = [c.id for c in coders]

    rev_objectives = [
        "Audit all Wave 2 changes for correctness, edge cases, and contract adherence",
        "Verify strict compliance with workspace rules and active skills",
    ]
    if "auth" in domain_tags or "security" in domain_tags:
        rev_objectives.append(
            "Perform security review: check fail-closed RBAC, token validation, rate-limit bypasses, and secret handling"
        )
    if "performance" in domain_tags:
        rev_objectives.append(
            "Inspect hot paths for algorithmic complexity, unbounded allocations, and blocking I/O"
        )

    reviewer = SwarmSubTask(
        id="rev-1",
        role="reviewer",
        title="Conduct read-only code quality, rules, and security review",
        wave=3,
        depends_on=coder_ids,
        objectives=rev_objectives,
        deliverables=[
            "Structured review report with severity-ranked findings (blocker/major/minor)",
            "Verification sign-off or concrete remediation instructions for Coder tracks",
        ],
        ownership_boundary=["Read-only inspection across src/** (must NOT modify source files)"],
        verification=[
            "Confirm zero rule conflicts, zero security regressions, and zero unfinished stubs",
            "Verify every public contract matches Wave 1 specification",
        ],
    )

    test_objectives = [
        f"Write deterministic unit and integration tests covering: {normalized}",
        "Test both happy paths and negative/boundary failure scenarios",
    ]
    if "auth" in domain_tags or "security" in domain_tags:
        test_objectives.append(
            "Verify invalid/expired tokens (401), insufficient role/scope (403), and rate-limit bursts (429)"
        )

    tester = SwarmSubTask(
        id="test-1",
        role="tester",
        title="Build automated test suite and execute full verification gates",
        wave=3,
        depends_on=coder_ids,
        objectives=test_objectives,
        deliverables=[
            "Isolated unit and integration test suites with deterministic fixtures",
            "Full verification run report (typecheck, lint, tests, build)",
        ],
        ownership_boundary=["tests/**", "test fixtures and verification scripts only"],
        verification=base_verify,
    )

    waves = [
        SwarmWave(wave=1, name="Architecture & Contracts", parallel=False, task_ids=[arch.id]),
        SwarmWave(
            wave=2,
            name="Parallel Implementation" if len(coders) > 1 else "Core Implementation",
            parallel=len(coders) > 1,
            task_ids=coder_ids,
        ),
        SwarmWave(wave=3, name="Review & Testing", parallel=True, task_ids=[reviewer.id, tester.id]),
    ]

    project_ctx: dict[str, object] | None = None
    if config is not None:
        project_ctx = {
            "name": config.project.name,
            "language": config.project.language,
            "activeSkills": list(config.skills),
        }
        if config.project.framework:
            project_ctx["framework"] = config.project.framework

    return SwarmExecutionPlan(
        task=normalized,
        domain_tags=domain_tags,
        waves=waves,
        subtasks=[arch, *coders, reviewer, tester],
        coordination_rules=[
            "No two active agents may edit the same file simultaneously; respect each subtask's ownershipBoundary.",
            "Wave N+1 subtasks start only after every task in their dependsOn list is marked complete.",
            "Reviewer operates strictly read-only and routes defects back to the owning Coder subtask.",
            "Do not mark the swarm complete until all verification gates pass with zero errors.",
        ],
        verification_gates=[
            *base_verify,
            "Confirm swarm-forge doctor passes with zero errors and zero sync drift",
        ],
        project_context=project_ctx,
    )


def _mermaid_id(task_id: str) -> str:
    return re.sub(r"[^a-zA-Z0-9_]", "_", task_id)


def format_swarm_plan_markdown(plan: SwarmExecutionPlan) -> str:
    """Format a SwarmExecutionPlan as Markdown with an embedded Mermaid flowchart."""
    lines: list[str] = [
        "# Swarm Execution Plan",
        "",
        f"**Task:** {plan.task}",
        "**Domain Tags:** " + ", ".join(f"`{t}`" for t in plan.domain_tags),
        "",
    ]

    if plan.project_context:
        lines.extend(["## Project Context", ""])
        lines.append(f"- **Project:** {plan.project_context['name']}")
        lines.append(f"- **Language:** {plan.project_context['language']}")
        if "framework" in plan.project_context:
            lines.append(f"- **Framework:** {plan.project_context['framework']}")
        skills = plan.project_context["activeSkills"]
        skills_label = ", ".join(f"`{s}`" for s in skills) if isinstance(skills, list) and skills else "_none_"
        lines.append(f"- **Active Skills:** {skills_label}")
        lines.append("")

    lines.extend(["## Dependency Graph", "", "```mermaid", "flowchart TD"])
    for st in plan.subtasks:
        label = f"{st.id} ({st.role.capitalize()}): {st.title}".replace('"', "'")
        lines.append(f'  {_mermaid_id(st.id)}["{label}"]')
    for st in plan.subtasks:
        tid = _mermaid_id(st.id)
        for dep in st.depends_on:
            lines.append(f"  {_mermaid_id(dep)} --> {tid}")
    lines.extend(["```", ""])

    lines.extend(
        [
            "## Wave Breakdown",
            "",
            "| Wave | Phase | Execution | Subtasks |",
            "| --- | --- | --- | --- |",
        ]
    )
    for w in plan.waves:
        mode = "Parallel" if w.parallel else "Sequential"
        tlist = ", ".join(f"`{tid}`" for tid in w.task_ids)
        lines.append(f"| Wave {w.wave} | {w.name} | {mode} | {tlist} |")
    lines.append("")

    lines.extend(["## Role Assignments", ""])
    for role in ("architect", "coder", "reviewer", "tester"):
        r_tasks = [s for s in plan.subtasks if s.role == role]
        if not r_tasks:
            continue
        lines.extend([f"### {role.capitalize()}", ""])
        for st in r_tasks:
            deps = ", ".join(f"`{d}`" for d in st.depends_on) if st.depends_on else "_none_"
            lines.extend(
                [
                    f"#### `{st.id}` — {st.title}",
                    "",
                    f"- **Wave:** {st.wave}",
                    f"- **Depends On:** {deps}",
                    "- **Objectives:**",
                    *[f"  - {o}" for o in st.objectives],
                    "- **Deliverables:**",
                    *[f"  - {d}" for d in st.deliverables],
                    "- **Ownership Boundary:**",
                    *[f"  - `{b}`" for b in st.ownership_boundary],
                    "- **Verification:**",
                    *[f"  - `{v}`" for v in st.verification],
                    "",
                ]
            )

    lines.extend(
        [
            "## Coordination Rules",
            "",
            *[f"- {r}" for r in plan.coordination_rules],
            "",
            "## Verification Gates",
            "",
            *[f"- `{g}`" for g in plan.verification_gates],
            "",
        ]
    )
    return "\n".join(lines)
