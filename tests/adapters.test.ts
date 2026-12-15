import { describe, expect, it } from "vitest";
import {
  type AdapterContext,
  AgentsMdAdapter,
  AntigravityAdapter,
  ClaudeAdapter,
  ClineAdapter,
  CopilotAdapter,
  CursorAdapter,
  GENERATED_HEADER,
  GeminiAdapter,
  WindsurfAdapter,
  generateForTargets,
  getAdapter,
  getAllAdapters,
} from "../src/adapters/index.js";
import {
  IDE_TARGETS,
  type SwarmConfig,
  extractFrontmatter,
  parseRulesFile,
  parseSkillFile,
} from "../src/core/index.js";

function createTestContext(overrides?: Partial<SwarmConfig>): AdapterContext {
  const rules = parseRulesFile(
    [
      "---",
      "id: core-rules",
      "title: Core Engineering Rules",
      'version: "1.0.0"',
      "description: Shared rules for multi-agent software engineering.",
      "globs:",
      '  - "src/**/*"',
      '  - "tests/**/*"',
      "alwaysApply: true",
      "tags:",
      "  - typescript",
      "  - architecture",
      "permissions:",
      "  - read",
      "  - write",
      "---",
      "# Architecture",
      "",
      "Keep business logic separated from CLI transport code.",
      "",
      "## Verification",
      "",
      "Run typecheck and unit tests after every change.",
    ].join("\n"),
    "rules.md",
  );

  const skill = parseSkillFile(
    [
      "---",
      "name: security-auditor",
      'version: "1.0.0"',
      "description: Audits codebases for injection, auth, and secret leaks.",
      "author: swarm-forge-team",
      "tags:",
      "  - security",
      "  - owasp",
      "appliesTo:",
      '  - "src/**/*"',
      "permissions:",
      "  - read",
      "triggers:",
      "  - authentication changes",
      "---",
      "# Role & Mission",
      "",
      "Perform read-only security reviews across route handlers, configuration loaders, and data layers.",
    ].join("\n"),
    "skills/security-auditor.md",
  );

  const config: SwarmConfig = {
    version: "1.0",
    project: {
      name: "acme-service",
      language: "TypeScript",
      framework: "Node.js",
      description: "Production backend service",
    },
    rulesFile: "rules.md",
    skillsDir: "skills",
    targets: [...IDE_TARGETS],
    skills: ["security-auditor"],
    agents: [
      {
        id: "architect",
        name: "Architect",
        description: "Defines module boundaries and contracts",
        permissions: ["read", "write"],
        skills: ["security-auditor"],
        focus: ["src/core/**"],
      },
      {
        id: "reviewer",
        name: "Reviewer",
        description: "Audits changes without modifying source files",
        permissions: ["read"],
        skills: ["security-auditor"],
        focus: ["**/*"],
      },
    ],
    ...overrides,
  };

  return {
    config,
    rules,
    skills: [skill],
  };
}

describe("adapter registry and exports", () => {
  it("exports deterministic GENERATED_HEADER without timestamps or dates", () => {
    expect(GENERATED_HEADER.length).toBeGreaterThan(10);
    expect(GENERATED_HEADER).not.toMatch(/\b\d{4}-\d{2}-\d{2}\b/);
    expect(GENERATED_HEADER).not.toMatch(/\b\d{2}:\d{2}:\d{2}\b/);
  });

  it("provides adapters for all 8 IDE targets via getAdapter and getAllAdapters", () => {
    const all = getAllAdapters();
    expect(IDE_TARGETS).toHaveLength(8);
    expect(all).toHaveLength(8);

    for (const target of IDE_TARGETS) {
      const adapter = getAdapter(target);
      expect(adapter.target).toBe(target);
      expect(adapter.displayName.length).toBeGreaterThan(0);
    }
  });
});

describe("IDE adapter output formats and invariants", () => {
  it("AntigravityAdapter generates .antigravity/rules.md and skill SKILL.md without clobbering root rules.md", () => {
    const adapter = new AntigravityAdapter();
    const defaultCtx = createTestContext({ rulesFile: "rules.md" });
    const files = adapter.generate(defaultCtx);

    const paths = files.map((file) => file.relativePath);
    expect(paths).toContain(".antigravity/rules.md");
    expect(paths).toContain(".antigravity/skills/security-auditor/SKILL.md");
    expect(paths).not.toContain("rules.md");

    const rulesOut = files.find((f) => f.relativePath === ".antigravity/rules.md");
    expect(rulesOut?.content).toContain(GENERATED_HEADER);
    expect(rulesOut?.content).toContain("acme-service");
    expect(rulesOut?.content).toContain("Keep business logic separated from CLI transport code.");
    expect(rulesOut?.content).toContain("Architect");

    const skillOut = files.find(
      (f) => f.relativePath === ".antigravity/skills/security-auditor/SKILL.md",
    );
    expect(skillOut?.content).toContain("security-auditor");
    expect(skillOut?.content).toContain("Perform read-only security reviews");

    // When rulesFile is NOT root rules.md, adapter may emit root rules.md safely
    const customRulesCtx = createTestContext({ rulesFile: "docs/project-rules.md" });
    const customFiles = adapter.generate(customRulesCtx);
    expect(customFiles.map((f) => f.relativePath)).toContain("rules.md");
  });

  it("CursorAdapter generates .mdc files with valid YAML frontmatter", () => {
    const adapter = new CursorAdapter();
    const files = adapter.generate(createTestContext());

    const paths = files.map((file) => file.relativePath);
    expect(paths).toContain(".cursor/rules/project-rules.mdc");
    expect(paths).toContain(".cursor/rules/skill-security-auditor.mdc");

    for (const file of files) {
      expect(file.target).toBe("cursor");
      const { data, content } = extractFrontmatter(file.content);
      expect(typeof data.description).toBe("string");
      expect(Array.isArray(data.globs)).toBe(true);
      expect(typeof data.alwaysApply).toBe("boolean");
      expect(content).toContain(GENERATED_HEADER);
    }

    const projectMdc = files.find((f) => f.relativePath === ".cursor/rules/project-rules.mdc");
    expect(projectMdc?.content).toContain("acme-service");
    expect(projectMdc?.content).toContain("Core Engineering Rules");
  });

  it("WindsurfAdapter generates .windsurfrules with rules, agents, and active skills", () => {
    const adapter = new WindsurfAdapter();
    const files = adapter.generate(createTestContext());

    expect(files).toHaveLength(1);
    const [file] = files;
    expect(file?.relativePath).toBe(".windsurfrules");
    expect(file?.target).toBe("windsurf");
    expect(file?.content).toContain(GENERATED_HEADER);
    expect(file?.content).toContain("acme-service");
    expect(file?.content).toContain("security-auditor");
    expect(file?.content).toContain("Keep business logic separated");
  });

  it("CopilotAdapter generates .github/copilot-instructions.md with rules, agents, and active skills", () => {
    const adapter = new CopilotAdapter();
    const files = adapter.generate(createTestContext());

    expect(files).toHaveLength(1);
    const [file] = files;
    expect(file?.relativePath).toBe(".github/copilot-instructions.md");
    expect(file?.target).toBe("copilot");
    expect(file?.content).toContain(GENERATED_HEADER);
    expect(file?.content).toContain("acme-service");
    expect(file?.content).toContain("security-auditor");
    expect(file?.content).toContain("Architect");
  });

  it("ClaudeAdapter generates CLAUDE.md with rules, agents, and active skills", () => {
    const adapter = new ClaudeAdapter();
    const files = adapter.generate(createTestContext());

    expect(files).toHaveLength(1);
    const [file] = files;
    expect(file?.relativePath).toBe("CLAUDE.md");
    expect(file?.target).toBe("claude");
    expect(file?.content).toContain(GENERATED_HEADER);
    expect(file?.content).toContain("acme-service");
    expect(file?.content).toContain("security-auditor");
    expect(file?.content).toContain("Reviewer");
  });

  it("AgentsMdAdapter generates AGENTS.md with rules, agents, and active skills", () => {
    const adapter = new AgentsMdAdapter();
    expect(adapter.target).toBe("agents-md");
    expect(adapter.displayName).toBe("AGENTS.md");

    const files = adapter.generate(createTestContext());
    expect(files).toHaveLength(1);
    const [file] = files;
    expect(file?.relativePath).toBe("AGENTS.md");
    expect(file?.target).toBe("agents-md");
    expect(file?.content).toContain(GENERATED_HEADER);
    expect(file?.content).toContain("acme-service");
    expect(file?.content).toContain("security-auditor");
    expect(file?.content).toContain("Architect");
  });

  it("GeminiAdapter generates GEMINI.md with rules, agents, and active skills", () => {
    const adapter = new GeminiAdapter();
    expect(adapter.target).toBe("gemini");
    expect(adapter.displayName).toBe("Gemini CLI");

    const files = adapter.generate(createTestContext());
    expect(files).toHaveLength(1);
    const [file] = files;
    expect(file?.relativePath).toBe("GEMINI.md");
    expect(file?.target).toBe("gemini");
    expect(file?.content).toContain(GENERATED_HEADER);
    expect(file?.content).toContain("acme-service");
    expect(file?.content).toContain("security-auditor");
    expect(file?.content).toContain("Keep business logic separated");
  });

  it("ClineAdapter generates .clinerules with rules, agents, and active skills", () => {
    const adapter = new ClineAdapter();
    expect(adapter.target).toBe("cline");
    expect(adapter.displayName).toBe("Cline / Roo Code");

    const files = adapter.generate(createTestContext());
    expect(files).toHaveLength(1);
    const [file] = files;
    expect(file?.relativePath).toBe(".clinerules");
    expect(file?.target).toBe("cline");
    expect(file?.content).toContain(GENERATED_HEADER);
    expect(file?.content).toContain("acme-service");
    expect(file?.content).toContain("security-auditor");
    expect(file?.content).toContain("Reviewer");
  });
});

describe("determinism and target filtering", () => {
  it("produces byte-for-byte identical output across repeated generate calls for all 8 targets", () => {
    const ctx = createTestContext();

    const firstPass = generateForTargets(ctx);
    const secondPass = generateForTargets(ctx);
    expect(firstPass).toEqual(secondPass);

    const generatedTargets = new Set(firstPass.map((file) => file.target));
    expect(generatedTargets).toEqual(new Set(IDE_TARGETS));

    for (const adapter of getAllAdapters()) {
      expect(adapter.generate(ctx)).toEqual(adapter.generate(ctx));
    }
  });

  it("filters generated files when explicit subset of targets is passed", () => {
    const ctx = createTestContext();
    const subset = generateForTargets(ctx, ["cursor", "claude", "agents-md", "gemini", "cline"]);

    const targets = new Set(subset.map((file) => file.target));
    expect(targets).toEqual(new Set(["cursor", "claude", "agents-md", "gemini", "cline"]));
    expect(subset.map((f) => f.relativePath)).toContain("CLAUDE.md");
    expect(subset.map((f) => f.relativePath)).toContain("AGENTS.md");
    expect(subset.map((f) => f.relativePath)).toContain("GEMINI.md");
    expect(subset.map((f) => f.relativePath)).toContain(".clinerules");
    expect(subset.map((f) => f.relativePath)).toContain(".cursor/rules/project-rules.mdc");
    expect(subset.map((f) => f.relativePath)).not.toContain(".windsurfrules");
  });
});
