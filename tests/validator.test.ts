import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { generateForTargets } from "../src/adapters/index.js";
import {
  type RuleDocument,
  type SkillDocument,
  type SwarmConfig,
  detectSyncDrift,
  loadWorkspace,
  parseRulesFile,
  parseSkillFile,
  validateRulesAndConfig,
  validateWorkspace,
} from "../src/core/index.js";

const tempDirs: string[] = [];

function createTempDir(prefix = "swarm-forge-validator-"): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

function makeRules(body: string, withPermissions = true): RuleDocument {
  const permissionsBlock = withPermissions
    ? ["permissions:", "  - read", "  - write", "  - execute"]
    : [];

  return parseRulesFile(
    [
      "---",
      "id: project-rules",
      "title: Project Rules",
      'version: "1.0.0"',
      "description: Baseline engineering rules for validation tests.",
      "globs:",
      '  - "**/*"',
      "alwaysApply: true",
      "tags:",
      "  - core",
      ...permissionsBlock,
      "---",
      body,
    ].join("\n"),
    "rules.md",
  );
}

function makeSkill(
  name: string,
  body: string,
  permissions: Array<"read" | "write" | "execute" | "network" | "git"> = ["read"],
): SkillDocument {
  const permLines = permissions.map((p) => `  - ${p}`);
  return parseSkillFile(
    [
      "---",
      `name: ${name}`,
      'version: "1.0.0"',
      `description: Validation test skill for ${name}.`,
      "author: test-suite",
      "tags:",
      "  - validation",
      "permissions:",
      ...permLines,
      "triggers:",
      "  - pull request",
      "---",
      body,
    ].join("\n"),
    `skills/${name}.md`,
  );
}

function makeConfig(overrides?: Partial<SwarmConfig>): SwarmConfig {
  return {
    version: "1.0",
    project: {
      name: "validator-demo",
      language: "TypeScript",
    },
    rulesFile: "rules.md",
    skillsDir: "skills",
    targets: ["claude", "windsurf"],
    skills: [],
    agents: [
      {
        id: "coder",
        name: "Coder",
        description: "Implements requested features",
        permissions: ["read", "write", "execute"],
        skills: [],
        focus: ["src/**"],
      },
    ],
    ...overrides,
  };
}

describe("validateRulesAndConfig — rule conflict detection", () => {
  const conflictCases: Array<{ label: string; ruleA: string; ruleB: string }> = [
    {
      label: "tabs vs spaces",
      ruleA: "Always use tabs for indentation across source files.",
      ruleB: "Always use spaces for indentation across source files.",
    },
    {
      label: "single vs double quotes",
      ruleA: "Always use single quotes for string literals.",
      ruleB: "Always use double quotes for string literals.",
    },
    {
      label: "semicolons vs no semicolons",
      ruleA: "Always use semicolons at the end of statements.",
      ruleB: "Never use semicolons at the end of statements.",
    },
    {
      label: "ESM vs CommonJS",
      ruleA: "Use ESM imports across all modules.",
      ruleB: "Use CommonJS require across all modules.",
    },
    {
      label: "any type policy",
      ruleA: "Never use the any type in TypeScript.",
      ruleB: "Allow the any type in TypeScript.",
    },
    {
      label: "force push policy",
      ruleA: "Never force push to shared repository branches.",
      ruleB: "Force push is allowed on active branches.",
    },
    {
      label: "package manager policy",
      ruleA: "Always use pnpm for dependency management.",
      ruleB: "Always use npm for dependency management.",
    },
  ];

  for (const testCase of conflictCases) {
    it(`detects RULE_CONFLICT for ${testCase.label}`, () => {
      const rules = makeRules(`# Style\n\n${testCase.ruleA}`);
      const skill = makeSkill(
        "style-override",
        `# Style Override\n\n${testCase.ruleB}\n\nKeep modules clean and readable across the project.`,
      );
      const config = makeConfig({
        skills: ["style-override"],
        agents: [
          {
            id: "coder",
            name: "Coder",
            description: "Implements changes",
            permissions: ["read", "write"],
            skills: ["style-override"],
            focus: ["src/**"],
          },
        ],
      });

      const result = validateRulesAndConfig({
        config,
        rules,
        skills: [skill],
      });

      expect(result.valid).toBe(false);
      expect(result.errors.some((d) => d.code === "RULE_CONFLICT")).toBe(true);
    });
  }

  it("ignores contradictory phrases that appear only inside fenced code blocks", () => {
    const rules = makeRules(
      [
        "# Style",
        "",
        "Always use spaces for indentation across source files.",
        "",
        "```markdown",
        "Always use tabs for indentation inside this historical example.",
        "```",
      ].join("\n"),
    );

    const result = validateRulesAndConfig({
      config: makeConfig(),
      rules,
      skills: [],
    });

    expect(result.valid).toBe(true);
    expect(result.diagnostics.some((d) => d.code === "RULE_CONFLICT")).toBe(false);
  });
});

describe("validateRulesAndConfig — structural, agent, and permission diagnostics", () => {
  it("reports MISSING_SKILL_FILE as an error", () => {
    const result = validateRulesAndConfig({
      config: makeConfig({ skills: ["missing-skill"] }),
      rules: makeRules("# Rules\n\nFollow engineering best practices."),
      skills: [],
      missingSkills: ["missing-skill"],
    });

    expect(result.valid).toBe(false);
    expect(
      result.errors.some(
        (d) => d.code === "MISSING_SKILL_FILE" && d.message.includes("missing-skill"),
      ),
    ).toBe(true);
  });

  it("reports DUPLICATE_AGENT_ID as an error", () => {
    const config = makeConfig({
      agents: [
        {
          id: "coder",
          name: "Coder One",
          description: "First coder",
          permissions: ["read", "write"],
          skills: [],
          focus: ["src/**"],
        },
        {
          id: "coder",
          name: "Coder Two",
          description: "Second coder with duplicate ID",
          permissions: ["read", "write"],
          skills: [],
          focus: ["tests/**"],
        },
      ],
    });

    const result = validateRulesAndConfig({
      config,
      rules: makeRules("# Rules\n\nFollow clean module boundaries."),
      skills: [],
    });

    expect(result.valid).toBe(false);
    expect(result.errors.some((d) => d.code === "DUPLICATE_AGENT_ID")).toBe(true);
  });

  it("reports SKILL_PERMISSION_MISMATCH when an agent lacks permissions required by an assigned skill", () => {
    const execSkill = makeSkill(
      "test-runner",
      "# Test Runner\n\nRun automated unit and integration test suites before approving PRs.",
      ["read", "write", "execute"],
    );
    const config = makeConfig({
      skills: ["test-runner"],
      agents: [
        {
          id: "coder",
          name: "Read-Only Coder",
          description: "Lacks write and execute permissions",
          permissions: ["read"],
          skills: ["test-runner"],
          focus: ["tests/**"],
        },
      ],
    });

    const result = validateRulesAndConfig({
      config,
      rules: makeRules("# Rules\n\nKeep tests deterministic."),
      skills: [execSkill],
    });

    expect(result.warnings.some((d) => d.code === "SKILL_PERMISSION_MISMATCH")).toBe(true);
  });

  it("reports OVERPRIVILEGED_AGENT when a reviewer or auditor agent has write or git permissions", () => {
    const config = makeConfig({
      agents: [
        {
          id: "reviewer",
          name: "PR Reviewer",
          description: "Reviews pull requests",
          permissions: ["read", "write", "git"],
          skills: [],
          focus: ["**/*"],
        },
      ],
    });

    const result = validateRulesAndConfig({
      config,
      rules: makeRules("# Rules\n\nKeep pull requests small and focused."),
      skills: [],
    });

    expect(result.warnings.some((d) => d.code === "OVERPRIVILEGED_AGENT")).toBe(true);
  });

  it("reports DUPLICATE_SKILL_ENTRY, UNKNOWN_AGENT_SKILL, NO_AGENTS_DEFINED, and MISSING_PERMISSIONS_METADATA", () => {
    const skill = makeSkill(
      "docs-helper",
      "# Documentation Helper\n\nKeep architecture guides and API examples accurate and up to date.",
      ["read"],
    );

    const configWithWarnings = makeConfig({
      skills: ["docs-helper", "docs-helper"],
      agents: [
        {
          id: "coder",
          name: "Coder",
          description: "Writes code",
          permissions: ["read", "write"],
          skills: ["nonexistent-skill"],
          focus: ["src/**"],
        },
      ],
    });

    const res1 = validateRulesAndConfig({
      config: configWithWarnings,
      rules: makeRules("# Rules\n\nDocument public functions.", false),
      skills: [skill],
    });

    expect(res1.warnings.some((d) => d.code === "DUPLICATE_SKILL_ENTRY")).toBe(true);
    expect(res1.warnings.some((d) => d.code === "UNKNOWN_AGENT_SKILL")).toBe(true);
    expect(res1.infos.some((d) => d.code === "MISSING_PERMISSIONS_METADATA")).toBe(true);

    const resNoAgents = validateRulesAndConfig({
      config: makeConfig({ agents: [] }),
      rules: makeRules("# Rules\n\nDefine agents explicitly."),
      skills: [],
    });
    expect(resNoAgents.warnings.some((d) => d.code === "NO_AGENTS_DEFINED")).toBe(true);
  });
});

describe("detectSyncDrift and validateWorkspace", () => {
  it("detects missing, synced, and outdated IDE target files", async () => {
    const root = createTempDir();

    writeFileSync(
      path.join(root, "swarm.config.yaml"),
      [
        'version: "1.0"',
        "project:",
        "  name: drift-demo",
        "  language: TypeScript",
        "targets:",
        "  - claude",
        "  - windsurf",
        "agents:",
        "  - id: coder",
        "    name: Coder",
        "    description: Implements features",
        "    permissions: [read, write]",
      ].join("\n"),
      "utf8",
    );

    writeFileSync(
      path.join(root, "rules.md"),
      [
        "---",
        "title: Drift Demo Rules",
        "description: Rules for sync drift tests",
        "permissions: [read, write]",
        "---",
        "# Standards",
        "",
        "Write clear, testable TypeScript modules.",
      ].join("\n"),
      "utf8",
    );

    const workspace = await loadWorkspace(root);

    // 1. Missing before initial sync
    const missingReport = await detectSyncDrift(workspace);
    expect(missingReport.inSync).toBe(false);
    expect(missingReport.items.every((item) => item.status === "missing")).toBe(true);

    // 2. Synced after writing generated files
    const generated = generateForTargets({
      config: workspace.config,
      rules: workspace.rules,
      skills: workspace.skills,
    });
    for (const file of generated) {
      const dest = path.join(root, file.relativePath);
      mkdirSync(path.dirname(dest), { recursive: true });
      writeFileSync(dest, file.content, "utf8");
    }

    const syncedCheck = await validateWorkspace(workspace);
    expect(syncedCheck.validation.valid).toBe(true);
    expect(syncedCheck.drift.inSync).toBe(true);
    expect(syncedCheck.drift.items.every((item) => item.status === "synced")).toBe(true);

    // 3. Outdated after manual edit to CLAUDE.md
    writeFileSync(path.join(root, "CLAUDE.md"), "# Manually edited outdated file\n", "utf8");
    const outdatedReport = await detectSyncDrift(workspace);
    expect(outdatedReport.inSync).toBe(false);
    const claudeItem = outdatedReport.items.find((item) => item.relativePath === "CLAUDE.md");
    const windsurfItem = outdatedReport.items.find(
      (item) => item.relativePath === ".windsurfrules",
    );
    expect(claudeItem?.status).toBe("outdated");
    expect(windsurfItem?.status).toBe("synced");
  });
});
