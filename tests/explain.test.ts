import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runExplainCommand } from "../src/cli/commands/explain.js";
import { explainFileContext, matchesGlob, normalizePosixPath } from "../src/core/explain.js";
import {
  type LoadedWorkspace,
  parseRulesFile,
  parseSkillFile,
  serializeSwarmConfig,
} from "../src/core/index.js";
import { estimateTokens } from "../src/core/tokens.js";

const tempDirs: string[] = [];

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "swarm-forge-explain-test-"));
  tempDirs.push(dir);
  return dir;
}

function buildWorkspaceFixture(options?: {
  alwaysApply?: boolean;
  ruleGlobs?: string[];
}): LoadedWorkspace {
  const alwaysApply = options?.alwaysApply ?? true;
  const ruleGlobs = options?.ruleGlobs ?? ["**/*"];

  const rulesRaw = `---
id: project-rules
title: Core Engineering Rules
version: 1.0.0
description: Project-wide engineering conventions and guardrails.
globs:
${ruleGlobs.map((glob) => `  - "${glob}"`).join("\n")}
alwaysApply: ${alwaysApply}
tags:
  - core
---

# Engineering Rules

Always write clean, strictly typed TypeScript code with explicit return types and handle errors at boundaries.
`;

  const apiSkillRaw = `---
name: api-design
version: 1.2.0
description: Guidelines for designing validated REST API route handlers.
author: swarm-forge
tags:
  - api
  - security
appliesTo:
  - "src/api/**/*.ts"
permissions:
  - read
  - write
triggers:
  - endpoint
  - route
---

# API Design Guidelines

Validate all incoming request payloads using schemas, return structured error envelopes, and verify authorization on every mutating handler.
`;

  const migrationSkillRaw = `---
name: sql-migrations
version: 1.0.0
description: Safe database migration practices for schema evolution.
author: swarm-forge
tags:
  - database
appliesTo:
  - "migrations/**"
permissions:
  - read
  - execute
triggers:
  - migration
---

# SQL Migration Rules

Keep migrations additive and reversible whenever possible, avoid locking hot tables, and always include explicit index definitions for foreign keys.
`;

  const uiSkillRaw = `---
name: ui-components
version: 2.0.0
description: Component accessibility and state conventions for React UI.
author: swarm-forge
tags:
  - frontend
appliesTo:
  - "src/components/**/*.{ts,tsx}"
permissions:
  - read
  - write
triggers:
  - component
---

# UI Component Standards

Use semantic HTML elements, preserve full keyboard navigation across interactive controls, and keep state updates predictable and minimal.
`;

  const config = {
    version: "1.0",
    project: {
      name: "demo-app",
      language: "TypeScript",
      framework: "Next.js",
    },
    rulesFile: "rules.md",
    skillsDir: "skills",
    targets: ["cursor", "claude"] as ("cursor" | "claude")[],
    skills: ["api-design", "sql-migrations", "ui-components"],
    agents: [
      {
        id: "backend-dev",
        name: "Backend Developer",
        description: "Implements API routes and service logic.",
        permissions: ["read", "write", "execute"] as ("read" | "write" | "execute")[],
        skills: ["api-design"],
        focus: ["api"],
      },
      {
        id: "security-auditor",
        name: "Security Auditor",
        description: "Reviews sensitive code paths without mutating files.",
        permissions: ["read", "network"] as ("read" | "network")[],
        skills: ["api-design"],
        focus: ["security"],
      },
      {
        id: "db-reviewer",
        name: "Database Reviewer",
        description: "Audits SQL migrations for safety.",
        permissions: ["read"] as "read"[],
        skills: ["sql-migrations"],
        focus: ["migrations/"],
      },
      {
        id: "release-bot",
        name: "Release Bot",
        description: "Handles git tagging and release steps.",
        permissions: ["read", "git"] as ("read" | "git")[],
        skills: [],
        focus: ["scripts/**"],
      },
    ],
  };

  return {
    rootDir: "/tmp/demo-app",
    configPath: "/tmp/demo-app/swarm.config.yaml",
    config,
    rules: parseRulesFile(rulesRaw, "/tmp/demo-app/rules.md"),
    skills: [
      parseSkillFile(apiSkillRaw, "/tmp/demo-app/skills/api-design.md"),
      parseSkillFile(migrationSkillRaw, "/tmp/demo-app/skills/sql-migrations.md"),
      parseSkillFile(uiSkillRaw, "/tmp/demo-app/skills/ui-components.md"),
    ],
    missingSkills: [],
  };
}

async function seedWorkspaceOnDisk(dir: string): Promise<void> {
  const fixture = buildWorkspaceFixture();
  const skillsDir = path.join(dir, "skills");
  await mkdir(skillsDir, { recursive: true });

  await writeFile(
    path.join(dir, "swarm.config.yaml"),
    serializeSwarmConfig(fixture.config),
    "utf8",
  );
  await writeFile(
    path.join(dir, "rules.md"),
    `---
id: project-rules
title: Core Engineering Rules
version: 1.0.0
description: Project-wide engineering conventions and guardrails.
globs:
  - "**/*"
alwaysApply: true
tags:
  - core
---

${fixture.rules.content}
`,
    "utf8",
  );

  for (const skill of fixture.skills) {
    await writeFile(
      path.join(skillsDir, `${skill.frontmatter.name}.md`),
      `---
name: ${skill.frontmatter.name}
version: ${skill.frontmatter.version}
description: ${skill.frontmatter.description}
author: ${skill.frontmatter.author}
tags:
${skill.frontmatter.tags.map((tag) => `  - ${tag}`).join("\n")}
appliesTo:
${skill.frontmatter.appliesTo.map((pattern) => `  - "${pattern}"`).join("\n")}
permissions:
${skill.frontmatter.permissions.map((perm) => `  - ${perm}`).join("\n")}
triggers:
${skill.frontmatter.triggers.map((trigger) => `  - ${trigger}`).join("\n")}
---

${skill.content}
`,
      "utf8",
    );
  }
}

afterEach(async () => {
  vi.restoreAllMocks();
  process.exitCode = 0;
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe("normalizePosixPath", () => {
  it("normalizes slashes, leading dot-slash, and trailing slash", () => {
    expect(normalizePosixPath("src\\api\\auth.ts")).toBe("src/api/auth.ts");
    expect(normalizePosixPath("./src//api/auth.ts/")).toBe("src/api/auth.ts");
    expect(normalizePosixPath(".\\./src\\\\api///auth.ts///")).toBe("src/api/auth.ts");
    expect(normalizePosixPath("README.md")).toBe("README.md");
  });
});

describe("matchesGlob", () => {
  it("supports **/* and **/*.ts across root and nested paths", () => {
    expect(matchesGlob("README.md", "**/*")).toBe(true);
    expect(matchesGlob("src/api/auth.ts", "**/*")).toBe(true);
    expect(matchesGlob("index.ts", "**/*.ts")).toBe(true);
    expect(matchesGlob("src/api/auth.ts", "**/*.ts")).toBe(true);
    expect(matchesGlob("src/api/auth.js", "**/*.ts")).toBe(false);
    expect(matchesGlob("src/api/auth.tsx", "**/*.ts")).toBe(false);
  });

  it("supports single-segment wildcards, braces, character classes, and ?", () => {
    expect(matchesGlob("src/api/auth.ts", "src/api/*.ts")).toBe(true);
    expect(matchesGlob("src/api/v2/auth.ts", "src/api/*.ts")).toBe(false);
    expect(matchesGlob("src/other/auth.ts", "src/api/*.ts")).toBe(false);

    expect(matchesGlob("index.ts", "*.{ts,tsx}")).toBe(true);
    expect(matchesGlob("Button.tsx", "*.{ts,tsx}")).toBe(true);
    expect(matchesGlob("styles.css", "*.{ts,tsx}")).toBe(false);
    expect(matchesGlob("src/Button.tsx", "*.{ts,tsx}")).toBe(false);

    expect(matchesGlob("src/components/Button.tsx", "src/components/**/*.{ts,tsx}")).toBe(true);
    expect(matchesGlob("src/components/ui/Input.ts", "src/components/**/*.{ts,tsx}")).toBe(true);
    expect(matchesGlob("src/components/Button.css", "src/components/**/*.{ts,tsx}")).toBe(false);

    expect(matchesGlob("src/a.ts", "src/[a-c].ts")).toBe(true);
    expect(matchesGlob("src/d.ts", "src/[a-c].ts")).toBe(false);
    expect(matchesGlob("src/d.ts", "src/[!a-c].ts")).toBe(true);
    expect(matchesGlob("src/b.ts", "src/[!a-c].ts")).toBe(false);

    expect(matchesGlob("src/foo.ts", "src/?oo.ts")).toBe(true);
    expect(matchesGlob("src/fooo.ts", "src/?oo.ts")).toBe(false);
  });

  it("supports directory globstars, trailing slashes, and case sensitivity", () => {
    expect(matchesGlob("migrations/001_init.sql", "migrations/**")).toBe(true);
    expect(matchesGlob("migrations/nested/002.sql", "migrations/**")).toBe(true);
    expect(matchesGlob("migrations", "migrations/**")).toBe(false);
    expect(matchesGlob("src/migrations/001.sql", "migrations/**")).toBe(false);

    expect(matchesGlob("migrations/001_init.sql", "migrations/")).toBe(true);
    expect(matchesGlob("migrations-old/001.sql", "migrations/")).toBe(false);

    expect(matchesGlob("src/Api/auth.ts", "src/api/*.ts")).toBe(false);
    expect(matchesGlob("api", "src/api/*.ts")).toBe(false);
  });
});

describe("explainFileContext", () => {
  it("matches alwaysApply rule, scoped skills, agents (by segment/tag/glob), and token savings", () => {
    const workspace = buildWorkspaceFixture({ alwaysApply: true, ruleGlobs: ["**/*"] });
    const result = explainFileContext(workspace, "./src\\api\\auth.ts");

    expect(result.filePath).toBe("src/api/auth.ts");
    expect(result.rule.matched).toBe(true);
    expect(result.rule.alwaysApply).toBe(true);

    expect(result.matchedSkillCount).toBe(1);
    expect(result.totalSkillCount).toBe(3);
    expect(result.skills.find((s) => s.name === "api-design")?.matched).toBe(true);
    expect(result.skills.find((s) => s.name === "sql-migrations")?.matched).toBe(false);
    expect(result.skills.find((s) => s.name === "ui-components")?.matched).toBe(false);

    const backendAgent = result.agents.find((a) => a.id === "backend-dev");
    const securityAgent = result.agents.find((a) => a.id === "security-auditor");
    const dbAgent = result.agents.find((a) => a.id === "db-reviewer");

    expect(backendAgent?.matched).toBe(true);
    expect(backendAgent?.matchedFocus).toEqual(["api"]);
    expect(backendAgent?.isReadOnly).toBe(false);

    expect(securityAgent?.matched).toBe(true);
    expect(securityAgent?.matchedFocus).toEqual(["security"]);
    expect(securityAgent?.isReadOnly).toBe(true);

    expect(dbAgent?.matched).toBe(false);
    expect(dbAgent?.isReadOnly).toBe(true);
    expect(result.agents.find((a) => a.id === "release-bot")?.isReadOnly).toBe(false);

    expect(result.matchedAgentCount).toBe(2);
    expect(result.totalAgentCount).toBe(4);

    const expectedRuleTokens = estimateTokens(workspace.rules.content);
    const expectedApiTokens = estimateTokens(workspace.skills[0].content);
    const expectedTotalTokens =
      expectedRuleTokens +
      workspace.skills.reduce((sum, skill) => sum + estimateTokens(skill.content), 0);
    const expectedMatchedTokens = expectedRuleTokens + expectedApiTokens;
    const expectedSaved = expectedTotalTokens - expectedMatchedTokens;
    const expectedPercent = Math.round((expectedSaved / expectedTotalTokens) * 1000) / 10;

    expect(result.matchedTokens).toBe(expectedMatchedTokens);
    expect(result.totalWorkspaceTokens).toBe(expectedTotalTokens);
    expect(result.savedTokens).toBe(expectedSaved);
    expect(result.savingsPercent).toBe(expectedPercent);
  });

  it("handles glob-scoped rules with alwaysApply set to false", () => {
    const workspace = buildWorkspaceFixture({
      alwaysApply: false,
      ruleGlobs: ["src/**/*.ts"],
    });

    const matched = explainFileContext(workspace, "src/api/auth.ts");
    expect(matched.rule.matched).toBe(true);
    expect(matched.rule.matchedGlobs).toEqual(["src/**/*.ts"]);
    expect(matched.rule.reason).toContain("src/**/*.ts");

    const unmatched = explainFileContext(workspace, "README.md");
    expect(unmatched.rule.matched).toBe(false);
    expect(unmatched.matchedSkillCount).toBe(0);
    expect(unmatched.matchedAgentCount).toBe(0);
    expect(unmatched.matchedTokens).toBe(0);
    expect(unmatched.savedTokens).toBe(unmatched.totalWorkspaceTokens);
    expect(unmatched.savingsPercent).toBe(100);
  });

  it("matches agents using trailing-slash directory focus globs", () => {
    const workspace = buildWorkspaceFixture();
    const result = explainFileContext(workspace, "migrations/001_init.sql");

    expect(result.skills.filter((s) => s.matched).map((s) => s.name)).toEqual(["sql-migrations"]);
    const dbAgent = result.agents.find((a) => a.id === "db-reviewer");
    expect(dbAgent?.matched).toBe(true);
    expect(dbAgent?.matchedFocus).toEqual(["migrations/"]);
    expect(dbAgent?.isReadOnly).toBe(true);
  });
});

describe("runExplainCommand", () => {
  it("prints readable output for matched items by default", async () => {
    const dir = await createTempDir();
    await seedWorkspaceOnDisk(dir);

    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    await runExplainCommand("src/api/auth.ts", { dir });

    expect(process.exitCode).toBe(0);
    const output = logSpy.mock.calls.map((args) => args.join(" ")).join("\n");
    expect(output).toContain("swarm-forge explain");
    expect(output).toContain("src/api/auth.ts");
    expect(output).toContain("api-design");
    expect(output).not.toContain("sql-migrations");
    expect(output).toContain("Security Auditor");
    expect(output).toContain("[READ-ONLY]");
    expect(output).toContain("Saved:");
  });

  it("includes unmatched skills and agents when --all is enabled", async () => {
    const dir = await createTempDir();
    await seedWorkspaceOnDisk(dir);

    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    await runExplainCommand("src/api/auth.ts", { dir, all: true });

    expect(process.exitCode).toBe(0);
    const output = logSpy.mock.calls.map((args) => args.join(" ")).join("\n");
    expect(output).toContain("api-design");
    expect(output).toContain("sql-migrations");
    expect(output).toContain("ui-components");
    expect(output).toContain("Database Reviewer");
    expect(output).toContain("[SKIPPED]");
  });

  it("outputs valid JSON ExplainResult when --json is enabled", async () => {
    const dir = await createTempDir();
    await seedWorkspaceOnDisk(dir);

    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    await runExplainCommand("migrations/001_init.sql", { dir, json: true });

    expect(process.exitCode).toBe(0);
    const raw = logSpy.mock.calls.map((args) => args.join(" ")).join("\n");
    const parsed = JSON.parse(raw);

    expect(parsed.filePath).toBe("migrations/001_init.sql");
    expect(parsed.rule.matched).toBe(true);
    expect(parsed.matchedSkillCount).toBe(1);
    expect(parsed.totalSkillCount).toBe(3);
    expect(parsed.matchedAgentCount).toBe(1);
    expect(parsed.totalAgentCount).toBe(4);
    expect(parsed.totalWorkspaceTokens).toBeGreaterThan(parsed.matchedTokens);
    expect(parsed.savedTokens).toBe(parsed.totalWorkspaceTokens - parsed.matchedTokens);
  });

  it("exits with code 1 when workspace configuration is missing", async () => {
    const dir = await createTempDir();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    await runExplainCommand("src/api/auth.ts", { dir });

    expect(process.exitCode).toBe(1);
    const output = errorSpy.mock.calls.map((args) => args.join(" ")).join("\n");
    expect(output).toContain("swarm.config.yaml");
  });
});
