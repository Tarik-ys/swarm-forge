import { describe, expect, it } from "vitest";
import {
  DEFAULT_TARGET_TOKEN_LIMITS,
  IDE_TARGETS,
  type RuleDocument,
  type SkillDocument,
  type SwarmConfig,
  analyzeWorkspaceTokens,
  estimateTokens,
  parseRulesFile,
  parseSkillFile,
  validateRulesAndConfig,
} from "../src/core/index.js";

function createRules(body: string): RuleDocument {
  return parseRulesFile(
    [
      "---",
      "id: token-test-rules",
      "title: Token Test Rules",
      'version: "1.0.0"',
      "description: Rules used for token budget analysis tests.",
      "globs:",
      '  - "**/*"',
      "alwaysApply: true",
      "tags:",
      "  - testing",
      "permissions:",
      "  - read",
      "  - write",
      "---",
      body,
    ].join("\n"),
    "rules.md",
  );
}

function createSkill(name: string, body: string): SkillDocument {
  return parseSkillFile(
    [
      "---",
      `name: ${name}`,
      'version: "1.0.0"',
      `description: Token analysis test skill for ${name}.`,
      "author: swarm-forge-team",
      "tags:",
      "  - testing",
      "permissions:",
      "  - read",
      "triggers:",
      "  - pull request",
      "---",
      body,
    ].join("\n"),
    `skills/${name}.md`,
  );
}

function createConfig(overrides?: Partial<SwarmConfig>): SwarmConfig {
  return {
    version: "1.0",
    project: {
      name: "token-demo",
      language: "TypeScript",
      framework: "Node.js",
    },
    rulesFile: "rules.md",
    skillsDir: "skills",
    targets: ["antigravity", "cursor", "claude", "agents-md"],
    skills: ["sample-skill"],
    agents: [
      {
        id: "reviewer",
        name: "Reviewer",
        description: "Performs read-only code review checks.",
        permissions: ["read"],
        skills: ["sample-skill"],
        focus: ["**/*"],
      },
    ],
    ...overrides,
  };
}

describe("DEFAULT_TARGET_TOKEN_LIMITS and estimateTokens", () => {
  it("defines positive default limits for all 8 IDE targets", () => {
    for (const target of IDE_TARGETS) {
      expect(DEFAULT_TARGET_TOKEN_LIMITS[target]).toBeGreaterThan(0);
    }
  });

  it("returns 0 for empty or whitespace-only text and scales deterministically", () => {
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens("   \n\t\r\n  ")).toBe(0);

    const shortText = "Keep modules deterministic and well tested.";
    const longText = `${shortText} `.repeat(20);

    const firstEstimate = estimateTokens(shortText);
    const secondEstimate = estimateTokens(shortText);
    expect(firstEstimate).toBe(secondEstimate);
    expect(firstEstimate).toBeGreaterThan(0);
    expect(estimateTokens(longText)).toBeGreaterThan(firstEstimate);
    expect(estimateTokens("Multi-byte UTF-8 symbols: ✓ → —")).toBeGreaterThan(0);
  });
});

describe("analyzeWorkspaceTokens", () => {
  it("computes source stats, per-target reports, heaviestTarget, and default limits", () => {
    const rules = createRules(
      "# Engineering Standards\n\nKeep modules deterministic and strictly typed across all files.",
    );
    const skill = createSkill(
      "sample-skill",
      "# Role & Mission\n\nAudit edge cases, input validation, and boundary behavior systematically.",
    );
    const config = createConfig({
      targets: ["antigravity", "cursor", "claude", "agents-md"],
    });

    const report = analyzeWorkspaceTokens({
      config,
      rules,
      skills: [skill],
    });

    expect(report.rules.relativePath).toBe("rules.md");
    expect(report.rules.tokens).toBeGreaterThan(0);
    expect(report.rules.bytes).toBeGreaterThan(0);
    expect(report.rules.lines).toBeGreaterThan(0);
    expect(report.rules.words).toBeGreaterThan(0);

    expect(report.skills).toHaveLength(1);
    expect(report.skills[0]?.name).toBe("sample-skill");
    expect(report.skills[0]?.tokens).toBeGreaterThan(0);
    expect(report.totalSourceTokens).toBe(report.rules.tokens + (report.skills[0]?.tokens ?? 0));

    expect(report.targets).toHaveLength(4);
    expect(report.heaviestTarget).not.toBeNull();

    const cursorReport = report.targets.find((item) => item.target === "cursor");
    expect(cursorReport?.budgetLimit).toBe(DEFAULT_TARGET_TOKEN_LIMITS.cursor);
    expect(cursorReport?.files.length).toBeGreaterThanOrEqual(2);
    expect(cursorReport?.status).toBe("ok");
    expect(report.exceededTargets).toEqual([]);
    expect(report.warningTargets).toEqual([]);
  });

  it("supports target filtering, deduplication, targetLimits, and budgetOverride", () => {
    const rules = createRules("# Rules\n\nVerify every boundary condition cleanly.");
    const skill = createSkill(
      "sample-skill",
      "# Checklist\n\nConfirm input schemas, error handling, and clean cleanup paths.",
    );
    const config = createConfig({
      targets: ["claude", "cursor", "gemini"],
      budget: {
        maxTokensPerTarget: 2500,
        warnThresholdPercent: 80,
        targetLimits: {
          claude: 9000,
        },
      },
    });

    const customLimitReport = analyzeWorkspaceTokens(
      { config, rules, skills: [skill] },
      { targets: ["claude", "claude", "cursor"] },
    );

    expect(customLimitReport.targets.map((item) => item.target)).toEqual(["claude", "cursor"]);
    expect(customLimitReport.targets.find((item) => item.target === "claude")?.budgetLimit).toBe(
      9000,
    );
    expect(customLimitReport.targets.find((item) => item.target === "cursor")?.budgetLimit).toBe(
      2500,
    );

    const overrideReport = analyzeWorkspaceTokens(
      { config, rules, skills: [skill] },
      { budgetOverride: 10 },
    );
    expect(overrideReport.targets.every((item) => item.budgetLimit === 10)).toBe(true);
    expect(overrideReport.targets.every((item) => item.status === "exceeded")).toBe(true);
    expect(overrideReport.exceededTargets).toEqual(["claude", "cursor", "gemini"]);
  });

  it("classifies ok, warning, and exceeded states accurately based on warnThresholdPercent", () => {
    const rules = createRules("# Rules\n\nKeep CLI handlers small and side-effect aware.");
    const skill = createSkill(
      "sample-skill",
      "# Audit\n\nEnsure deterministic error outputs and strict schema parsing across modules.",
    );
    const baseConfig = createConfig({ targets: ["claude"] });
    const baseline = analyzeWorkspaceTokens({
      config: baseConfig,
      rules,
      skills: [skill],
    });
    const claudeTokens = baseline.targets[0]?.totalTokens ?? 0;
    expect(claudeTokens).toBeGreaterThan(20);

    // Warning state: usagePercent >= 80 and <= 100
    const warnLimit = Math.ceil(claudeTokens / 0.85);
    const warnConfig = createConfig({
      targets: ["claude"],
      budget: {
        maxTokensPerTarget: warnLimit,
        warnThresholdPercent: 80,
      },
    });
    const warnReport = analyzeWorkspaceTokens({
      config: warnConfig,
      rules,
      skills: [skill],
    });
    expect(warnReport.targets[0]?.status).toBe("warning");
    expect(warnReport.warningTargets).toEqual(["claude"]);
    expect(warnReport.exceededTargets).toEqual([]);

    // Exceeded state: totalTokens > budgetLimit
    const exceededConfig = createConfig({
      targets: ["claude"],
      budget: {
        maxTokensPerTarget: Math.max(1, claudeTokens - 10),
        warnThresholdPercent: 80,
      },
    });
    const exceededReport = analyzeWorkspaceTokens({
      config: exceededConfig,
      rules,
      skills: [skill],
    });
    expect(exceededReport.targets[0]?.status).toBe("exceeded");
    expect(exceededReport.exceededTargets).toEqual(["claude"]);
  });
});

describe("validateRulesAndConfig — token budget diagnostics", () => {
  it("emits TOKEN_BUDGET_EXCEEDED (warning) and TOKEN_BUDGET_WARNING (info) when config.budget is set", () => {
    const rules = createRules("# Rules\n\nKeep business logic clean and testable.");
    const skill = createSkill(
      "sample-skill",
      "# Guidelines\n\nCheck boundary validation, error formatting, and test coverage.",
    );

    const baseline = analyzeWorkspaceTokens({
      config: createConfig({ targets: ["claude", "windsurf"] }),
      rules,
      skills: [skill],
    });
    const claudeTokens =
      baseline.targets.find((item) => item.target === "claude")?.totalTokens ?? 0;
    const windsurfTokens =
      baseline.targets.find((item) => item.target === "windsurf")?.totalTokens ?? 0;

    const config = createConfig({
      targets: ["claude", "windsurf"],
      budget: {
        maxTokensPerTarget: 10000,
        warnThresholdPercent: 80,
        targetLimits: {
          claude: Math.max(1, claudeTokens - 5), // Exceeded
          windsurf: Math.ceil(windsurfTokens / 0.85), // Warning (~85%)
        },
      },
    });

    const validation = validateRulesAndConfig({
      config,
      rules,
      skills: [skill],
    });

    expect(validation.valid).toBe(true);
    expect(
      validation.warnings.some(
        (diag) => diag.code === "TOKEN_BUDGET_EXCEEDED" && diag.source === "claude",
      ),
    ).toBe(true);
    expect(
      validation.infos.some(
        (diag) => diag.code === "TOKEN_BUDGET_WARNING" && diag.source === "windsurf",
      ),
    ).toBe(true);
  });

  it("does not emit token budget diagnostics when config.budget is omitted", () => {
    const rules = createRules("# Rules\n\nKeep functions small and focused.");
    const skill = createSkill(
      "sample-skill",
      "# Scope\n\nValidate inputs and handle errors gracefully.",
    );

    const validation = validateRulesAndConfig({
      config: createConfig({ targets: ["claude"], budget: undefined }),
      rules,
      skills: [skill],
    });

    expect(validation.diagnostics.some((d) => d.code.startsWith("TOKEN_BUDGET_"))).toBe(false);
  });
});
