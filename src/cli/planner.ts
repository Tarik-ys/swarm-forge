import type { SwarmConfig } from "../core/index.js";

export interface SwarmSubTask {
  id: string;
  role: "architect" | "coder" | "reviewer" | "tester";
  title: string;
  wave: number;
  dependsOn: string[];
  objectives: string[];
  deliverables: string[];
  ownershipBoundary: string[];
  verification: string[];
}

export interface SwarmExecutionPlan {
  task: string;
  domainTags: string[];
  projectContext?: {
    name: string;
    language: string;
    framework?: string;
    activeSkills: string[];
  };
  waves: Array<{
    wave: number;
    name: string;
    parallel: boolean;
    taskIds: string[];
  }>;
  subtasks: SwarmSubTask[];
  coordinationRules: string[];
  verificationGates: string[];
}

interface DomainRule {
  tag: string;
  pattern: RegExp;
}

const DOMAIN_RULES: DomainRule[] = [
  {
    tag: "auth",
    pattern:
      /\b(auth|oauth|oauth2|oidc|rbac|abac|acl|login|logout|session|sso|jwt|token|mfa|permission|role)\b/i,
  },
  {
    tag: "security",
    pattern:
      /\b(security|rate[- ]?limit(?:ing)?|csrf|xss|sql[- ]?injection|encrypt|decrypt|sanitize|audit|secret|helmet|cors|csp|hardening|vuln(?:erability)?)\b/i,
  },
  {
    tag: "api",
    pattern:
      /\b(api|rest|graphql|grpc|endpoint|route|middleware|webhook|http|controller|openapi|swagger|server)\b/i,
  },
  {
    tag: "frontend",
    pattern:
      /\b(ui|ux|frontend|react|vue|svelte|next(?:\.js)?|component|css|tailwind|dashboard|page|form|browser)\b/i,
  },
  {
    tag: "database",
    pattern:
      /\b(db|database|sql|postgres(?:ql)?|mysql|sqlite|mongo(?:db)?|prisma|drizzle|schema|migration|query|redis|storage|repository)\b/i,
  },
  {
    tag: "performance",
    pattern:
      /\b(perf|performance|latency|throughput|benchmark|cache|caching|optimize|optimization|memory|profiling|pool|concurrency)\b/i,
  },
  {
    tag: "cli",
    pattern: /\b(cli|command|terminal|prompt|flag|arg(?:ument)?|subcommand|stdin|stdout|tui)\b/i,
  },
  {
    tag: "docs",
    pattern: /\b(doc|docs|documentation|readme|guide|changelog|jsdoc|typedoc|manual)\b/i,
  },
  {
    tag: "testing",
    pattern:
      /\b(test|tests|testing|e2e|unit|integration|coverage|mock|vitest|jest|playwright|regression)\b/i,
  },
];

export function detectDomainTags(task: string): string[] {
  const matched: string[] = [];
  for (const rule of DOMAIN_RULES) {
    if (rule.pattern.test(task)) {
      matched.push(rule.tag);
    }
  }

  if (matched.length === 0) {
    return ["general"];
  }
  return matched;
}

function getVerificationCommands(config?: SwarmConfig): string[] {
  const language = config?.project.language.toLowerCase() ?? "";

  if (language.includes("typescript") || language === "ts") {
    return ["npm run typecheck", "npm run lint", "npm test", "npm run build"];
  }
  if (language.includes("javascript") || language === "js" || language.includes("node")) {
    return ["npm run lint", "npm test"];
  }
  if (language.includes("python")) {
    return ["ruff check .", "mypy .", "pytest"];
  }
  if (language.includes("go")) {
    return ["go vet ./...", "go test ./..."];
  }
  if (language.includes("rust")) {
    return ["cargo clippy --all-targets", "cargo test"];
  }

  return [
    "Run project static typecheck and linter",
    "Run unit and integration test suite",
    "Verify clean build artifacts",
  ];
}

function buildCoderSubtasks(
  task: string,
  domainTags: string[],
  baseVerification: string[],
): SwarmSubTask[] {
  const has = (tag: string): boolean => domainTags.includes(tag);
  const isMultiPart =
    domainTags.filter((t) => t !== "general").length >= 2 || /\b(with|and)\b/i.test(task);

  if (has("frontend") && (has("api") || has("database") || has("auth"))) {
    return [
      {
        id: "coder-1",
        role: "coder",
        title: "Implement backend endpoints, domain logic, and persistence",
        wave: 2,
        dependsOn: ["arch-1"],
        objectives: [
          `Implement core backend handlers and validation for: ${task}`,
          "Enforce strict input validation, error mapping, and contract parity",
        ],
        deliverables: [
          "Backend route/controller handlers and domain services",
          "Typed request/response schemas and error responses",
        ],
        ownershipBoundary: ["src/api/**", "src/server/**", "src/core/**", "src/db/**"],
        verification: baseVerification.slice(0, 2),
      },
      {
        id: "coder-2",
        role: "coder",
        title: "Implement frontend views, state management, and API integration",
        wave: 2,
        dependsOn: ["arch-1"],
        objectives: [
          `Build user-facing UI flows and client integration for: ${task}`,
          "Handle loading, empty, authorization, and validation error states cleanly",
        ],
        deliverables: [
          "UI components and client state/API hooks",
          "Accessible form/action feedback and error boundary handling",
        ],
        ownershipBoundary: ["src/ui/**", "src/components/**", "src/pages/**", "src/client/**"],
        verification: baseVerification.slice(0, 2),
      },
    ];
  }

  if (has("auth") && (has("security") || has("api"))) {
    return [
      {
        id: "coder-1",
        role: "coder",
        title: "Implement authentication verification and RBAC policy engine",
        wave: 2,
        dependsOn: ["arch-1"],
        objectives: [
          `Build token validation, principal extraction, and RBAC permission evaluation for: ${task}`,
          "Enforce fail-closed authorization defaults when claims, scopes, or roles are missing",
        ],
        deliverables: [
          "Token/session verifier and RBAC policy evaluator",
          "Typed auth context and structured 401/403 error types",
        ],
        ownershipBoundary: ["src/auth/**", "src/policies/**", "src/core/**"],
        verification: baseVerification.slice(0, 2),
      },
      {
        id: "coder-2",
        role: "coder",
        title: "Implement middleware pipeline, rate limiting, and security controls",
        wave: 2,
        dependsOn: ["arch-1"],
        objectives: [
          "Wire request middleware ordering (rate limit, auth, RBAC enforcement, audit logging)",
          "Implement sliding-window/token-bucket rate limiting with safe fallback and headers",
        ],
        deliverables: [
          "Composable middleware and rate limiter implementation",
          "Standardized 429 Too Many Requests handling and Retry-After headers",
        ],
        ownershipBoundary: ["src/middleware/**", "src/security/**", "src/routes/**"],
        verification: baseVerification.slice(0, 2),
      },
    ];
  }

  if (has("database") && (has("api") || has("performance"))) {
    return [
      {
        id: "coder-1",
        role: "coder",
        title: "Implement data schema, migrations, and repository queries",
        wave: 2,
        dependsOn: ["arch-1"],
        objectives: [
          `Design schema constraints, indexes, and parameterized data access for: ${task}`,
          "Prevent N+1 queries and ensure transactional consistency",
        ],
        deliverables: [
          "Schema definitions and reversible migration scripts",
          "Typed repository/store layer with query bounds",
        ],
        ownershipBoundary: ["src/db/**", "src/models/**", "migrations/**"],
        verification: baseVerification.slice(0, 2),
      },
      {
        id: "coder-2",
        role: "coder",
        title: "Implement service orchestration, caching, and API transport",
        wave: 2,
        dependsOn: ["arch-1"],
        objectives: [
          "Expose service endpoints wired to the repository layer with bounded latency",
          "Add input validation, structured errors, and cache invalidation hooks",
        ],
        deliverables: [
          "Service and route handlers adhering to Wave 1 contracts",
          "Response serialization and error-handling middleware",
        ],
        ownershipBoundary: ["src/api/**", "src/services/**", "src/cache/**"],
        verification: baseVerification.slice(0, 2),
      },
    ];
  }

  if (isMultiPart) {
    return [
      {
        id: "coder-1",
        role: "coder",
        title: "Implement core domain engine and primary modules",
        wave: 2,
        dependsOn: ["arch-1"],
        objectives: [
          `Implement primary domain models, state transitions, and core logic for: ${task}`,
          "Keep public interfaces strictly aligned with Wave 1 contracts",
        ],
        deliverables: [
          "Core domain modules with typed exports",
          "Deterministic validation and explicit error paths",
        ],
        ownershipBoundary: ["src/core/**", "src/domain/**"],
        verification: baseVerification.slice(0, 2),
      },
      {
        id: "coder-2",
        role: "coder",
        title: "Implement integration adapters, handlers, and configuration wiring",
        wave: 2,
        dependsOn: ["arch-1"],
        objectives: [
          `Build integration surface, CLI/API entrypoints, and cross-cutting safeguards for: ${task}`,
          "Ensure zero overlapping file edits with coder-1",
        ],
        deliverables: [
          "Adapters, handlers, or command wiring consuming core contracts",
          "Configuration parsing and user-facing diagnostics",
        ],
        ownershipBoundary: ["src/adapters/**", "src/cli/**", "src/handlers/**"],
        verification: baseVerification.slice(0, 2),
      },
    ];
  }

  return [
    {
      id: "coder-1",
      role: "coder",
      title: `Implement core functionality for ${domainTags[0] ?? "target"} task`,
      wave: 2,
      dependsOn: ["arch-1"],
      objectives: [
        `Implement all required modules and error handling for: ${task}`,
        "Follow Wave 1 contracts and workspace rules without modifying test files",
      ],
      deliverables: [
        "Production source implementation matching Wave 1 interface contracts",
        "Structured error handling and input validation",
      ],
      ownershipBoundary: ["src/**"],
      verification: baseVerification.slice(0, 2),
    },
  ];
}

export function generateSwarmPlan(task: string, config?: SwarmConfig): SwarmExecutionPlan {
  const normalizedTask = task.trim();
  if (normalizedTask.length === 0) {
    throw new Error("Task description cannot be empty.");
  }

  const domainTags = detectDomainTags(normalizedTask);
  const baseVerification = getVerificationCommands(config);

  const archTask: SwarmSubTask = {
    id: "arch-1",
    role: "architect",
    title: "Define architecture contracts, boundaries, and acceptance criteria",
    wave: 1,
    dependsOn: [],
    objectives: [
      `Break down "${normalizedTask}" into explicit module boundaries and typed interfaces`,
      "Assign disjoint file ownership for downstream Coder and Tester tracks",
      domainTags.includes("auth") || domainTags.includes("security")
        ? "Document threat model, fail-closed authz rules, and rate-limit/abuse boundaries"
        : "Specify error semantics, edge cases, and non-functional constraints",
    ],
    deliverables: [
      "Shared TypeScript/domain interface contracts and data flow specification",
      "Disjoint file ownership matrix and acceptance checklist",
    ],
    ownershipBoundary: ["docs/architecture/**", "specs/**", "shared type contracts only"],
    verification: [
      "Verify interface contracts cover all functional requirements and error states",
      "Confirm zero file-ownership overlap between Wave 2 parallel tracks",
    ],
  };

  const coderTasks = buildCoderSubtasks(normalizedTask, domainTags, baseVerification);
  const coderIds = coderTasks.map((item) => item.id);

  const reviewerObjectives = [
    "Audit all Wave 2 changes for correctness, edge cases, and contract adherence",
    "Verify strict compliance with workspace rules and active skills",
  ];
  if (domainTags.includes("auth") || domainTags.includes("security")) {
    reviewerObjectives.push(
      "Perform security review: check fail-closed RBAC, token validation, rate-limit bypasses, and secret handling",
    );
  }
  if (domainTags.includes("performance")) {
    reviewerObjectives.push(
      "Inspect hot paths for algorithmic complexity, unbounded allocations, and blocking I/O",
    );
  }

  const reviewerTask: SwarmSubTask = {
    id: "rev-1",
    role: "reviewer",
    title: "Conduct read-only code quality, rules, and security review",
    wave: 3,
    dependsOn: coderIds,
    objectives: reviewerObjectives,
    deliverables: [
      "Structured review report with severity-ranked findings (blocker/major/minor)",
      "Verification sign-off or concrete remediation instructions for Coder tracks",
    ],
    ownershipBoundary: ["Read-only inspection across src/** (must NOT modify source files)"],
    verification: [
      "Confirm zero rule conflicts, zero security regressions, and zero unfinished stubs or incomplete implementations",
      "Verify every public contract matches Wave 1 specification",
    ],
  };

  const testerObjectives = [
    `Write deterministic unit and integration tests covering: ${normalizedTask}`,
    "Test both happy paths and negative/boundary failure scenarios",
  ];
  if (domainTags.includes("auth") || domainTags.includes("security")) {
    testerObjectives.push(
      "Verify invalid/expired tokens (401), insufficient role/scope (403), and rate-limit bursts (429)",
    );
  }

  const testerTask: SwarmSubTask = {
    id: "test-1",
    role: "tester",
    title: "Build automated test suite and execute full verification gates",
    wave: 3,
    dependsOn: coderIds,
    objectives: testerObjectives,
    deliverables: [
      "Isolated unit and integration test suites with deterministic fixtures",
      "Full verification run report (typecheck, lint, tests, build)",
    ],
    ownershipBoundary: ["tests/**", "test fixtures and verification scripts only"],
    verification: baseVerification,
  };

  const subtasks: SwarmSubTask[] = [archTask, ...coderTasks, reviewerTask, testerTask];

  const waves: SwarmExecutionPlan["waves"] = [
    {
      wave: 1,
      name: "Architecture & Contracts",
      parallel: false,
      taskIds: [archTask.id],
    },
    {
      wave: 2,
      name: coderTasks.length > 1 ? "Parallel Implementation" : "Core Implementation",
      parallel: coderTasks.length > 1,
      taskIds: coderIds,
    },
    {
      wave: 3,
      name: "Review & Testing",
      parallel: true,
      taskIds: [reviewerTask.id, testerTask.id],
    },
  ];

  const coordinationRules = [
    "No two active agents may edit the same file simultaneously; respect each subtask's ownershipBoundary.",
    "Wave N+1 subtasks start only after every task in their dependsOn list is marked complete.",
    "Reviewer operates strictly read-only and routes defects back to the owning Coder subtask.",
    "Do not mark the swarm complete until all verification gates pass with zero errors.",
  ];

  const verificationGates = [
    ...baseVerification,
    "Confirm swarm-forge doctor passes with zero errors and zero sync drift",
  ];

  const plan: SwarmExecutionPlan = {
    task: normalizedTask,
    domainTags,
    waves,
    subtasks,
    coordinationRules,
    verificationGates,
  };

  if (config) {
    plan.projectContext = {
      name: config.project.name,
      language: config.project.language,
      activeSkills: [...config.skills],
      ...(config.project.framework ? { framework: config.project.framework } : {}),
    };
  }

  return plan;
}

function toMermaidId(taskId: string): string {
  return taskId.replace(/[^a-zA-Z0-9_]/g, "_");
}

function escapeMermaidLabel(label: string): string {
  return label.replace(/"/g, "'");
}

function capitalizeRole(role: SwarmSubTask["role"]): string {
  return `${role.charAt(0).toUpperCase()}${role.slice(1)}`;
}

export function formatSwarmPlanMarkdown(plan: SwarmExecutionPlan): string {
  const lines: string[] = [];

  lines.push("# Swarm Execution Plan");
  lines.push("");
  lines.push(`**Task:** ${plan.task}`);
  lines.push(`**Domain Tags:** ${plan.domainTags.map((tag) => `\`${tag}\``).join(", ")}`);
  lines.push("");

  if (plan.projectContext) {
    lines.push("## Project Context");
    lines.push("");
    lines.push(`- **Project:** ${plan.projectContext.name}`);
    lines.push(`- **Language:** ${plan.projectContext.language}`);
    if (plan.projectContext.framework) {
      lines.push(`- **Framework:** ${plan.projectContext.framework}`);
    }
    const skillsLabel =
      plan.projectContext.activeSkills.length > 0
        ? plan.projectContext.activeSkills.map((skill) => `\`${skill}\``).join(", ")
        : "_none_";
    lines.push(`- **Active Skills:** ${skillsLabel}`);
    lines.push("");
  }

  lines.push("## Dependency Graph");
  lines.push("");
  lines.push("```mermaid");
  lines.push("flowchart TD");
  for (const subtask of plan.subtasks) {
    const nodeId = toMermaidId(subtask.id);
    const label = escapeMermaidLabel(
      `${subtask.id} (${capitalizeRole(subtask.role)}): ${subtask.title}`,
    );
    lines.push(`  ${nodeId}["${label}"]`);
  }
  for (const subtask of plan.subtasks) {
    const targetId = toMermaidId(subtask.id);
    for (const dep of subtask.dependsOn) {
      lines.push(`  ${toMermaidId(dep)} --> ${targetId}`);
    }
  }
  lines.push("```");
  lines.push("");

  lines.push("## Wave Breakdown");
  lines.push("");
  lines.push("| Wave | Phase | Execution | Subtasks |");
  lines.push("| --- | --- | --- | --- |");
  for (const wave of plan.waves) {
    const mode = wave.parallel ? "Parallel" : "Sequential";
    const taskList = wave.taskIds.map((id) => `\`${id}\``).join(", ");
    lines.push(`| Wave ${wave.wave} | ${wave.name} | ${mode} | ${taskList} |`);
  }
  lines.push("");

  lines.push("## Role Assignments");
  lines.push("");

  const roles: Array<SwarmSubTask["role"]> = ["architect", "coder", "reviewer", "tester"];
  for (const role of roles) {
    const roleTasks = plan.subtasks.filter((item) => item.role === role);
    if (roleTasks.length === 0) {
      continue;
    }

    lines.push(`### ${capitalizeRole(role)}`);
    lines.push("");

    for (const subtask of roleTasks) {
      lines.push(`#### \`${subtask.id}\` — ${subtask.title}`);
      lines.push("");
      lines.push(`- **Wave:** ${subtask.wave}`);
      lines.push(
        `- **Depends On:** ${subtask.dependsOn.length > 0 ? subtask.dependsOn.map((id) => `\`${id}\``).join(", ") : "_none_"}`,
      );
      lines.push("- **Objectives:**");
      for (const objective of subtask.objectives) {
        lines.push(`  - ${objective}`);
      }
      lines.push("- **Deliverables:**");
      for (const deliverable of subtask.deliverables) {
        lines.push(`  - ${deliverable}`);
      }
      lines.push("- **Ownership Boundary:**");
      for (const boundary of subtask.ownershipBoundary) {
        lines.push(`  - \`${boundary}\``);
      }
      lines.push("- **Verification:**");
      for (const step of subtask.verification) {
        lines.push(`  - \`${step}\``);
      }
      lines.push("");
    }
  }

  lines.push("## Coordination Rules");
  lines.push("");
  for (const rule of plan.coordinationRules) {
    lines.push(`- ${rule}`);
  }
  lines.push("");

  lines.push("## Verification Gates");
  lines.push("");
  for (const gate of plan.verificationGates) {
    lines.push(`- \`${gate}\``);
  }
  lines.push("");

  return lines.join("\n");
}
