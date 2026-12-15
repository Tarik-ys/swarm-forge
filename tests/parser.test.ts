import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ParseError,
  extractFrontmatter,
  extractMarkdownSections,
  loadWorkspace,
  parseRulesFile,
  parseSkillFile,
  parseSwarmConfig,
  serializeSwarmConfig,
} from "../src/core/index.js";

const tempDirs: string[] = [];

function createTempDir(prefix = "swarm-forge-parser-"): string {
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

describe("parseSwarmConfig and serializeSwarmConfig", () => {
  it("parses valid YAML config and applies schema defaults", () => {
    const raw = [
      'version: "1.0"',
      "project:",
      "  name: payment-gateway",
      "  language: TypeScript",
      "targets:",
      "  - cursor",
      "  - claude",
    ].join("\n");

    const config = parseSwarmConfig(raw);
    expect(config.project.name).toBe("payment-gateway");
    expect(config.project.language).toBe("TypeScript");
    expect(config.rulesFile).toBe("rules.md");
    expect(config.skillsDir).toBe("skills");
    expect(config.targets).toEqual(["cursor", "claude"]);
    expect(config.skills).toEqual([]);
    expect(config.agents).toEqual([]);
  });

  it("round-trips config through serializeSwarmConfig and parseSwarmConfig", () => {
    const original = parseSwarmConfig(
      [
        'version: "1.0"',
        "project:",
        "  name: api-platform",
        "  language: TypeScript",
        "  framework: Fastify",
        "  description: Multi-tenant REST API",
        "rulesFile: rules.md",
        "skillsDir: skills",
        "targets:",
        "  - antigravity",
        "  - windsurf",
        "skills:",
        "  - security-auditor",
        "agents:",
        "  - id: reviewer",
        "    name: Code Reviewer",
        "    description: Reviews pull requests for correctness and security",
        "    permissions:",
        "      - read",
        "    skills:",
        "      - security-auditor",
        "    focus:",
        '      - "src/**"',
      ].join("\n"),
    );

    const yaml = serializeSwarmConfig(original);
    const reparsed = parseSwarmConfig(yaml);
    expect(reparsed).toEqual(original);
  });

  it("rejects malformed YAML, non-object roots, and invalid target values", () => {
    expect(() => parseSwarmConfig("project:\n  name: [unclosed")).toThrow(/Invalid YAML syntax/i);
    expect(() => parseSwarmConfig("- item1\n- item2")).toThrow(/root value must be/i);
    expect(() =>
      parseSwarmConfig(
        [
          "project:",
          "  name: bad-target",
          "  language: TypeScript",
          "targets:",
          "  - unknown-ide",
        ].join("\n"),
      ),
    ).toThrow(/Invalid swarm\.config\.yaml configuration/i);
  });
});

describe("extractFrontmatter", () => {
  it("extracts YAML frontmatter and body with LF or CRLF line endings", () => {
    const raw =
      "---\r\ntitle: Core Rules\r\ndescription: Engineering standards\r\n---\r\n# Heading\r\n\r\nBody text.\r\n";

    const result = extractFrontmatter(raw);
    expect(result.data).toEqual({
      title: "Core Rules",
      description: "Engineering standards",
    });
    expect(result.content).toContain("# Heading");
    expect(result.content).toContain("Body text.");
  });

  it("throws ParseError when frontmatter delimiters are missing or invalid", () => {
    expect(() => extractFrontmatter("# No frontmatter here")).toThrow(ParseError);
    expect(() => extractFrontmatter("---\ntitle: Unclosed\n# Body")).toThrow(ParseError);
    expect(() => extractFrontmatter("---\ntitle: [invalid\n---\nBody")).toThrow(ParseError);
    expect(() => extractFrontmatter("---\n- just-a-list\n---\nBody")).toThrow(ParseError);
  });
});

describe("extractMarkdownSections", () => {
  it("parses multi-level headings and ignores # lines inside fenced code blocks", () => {
    const markdown = [
      "# Project Standards",
      "",
      "General introduction.",
      "",
      "```bash",
      "# This comment inside a backtick fence is not a heading",
      "echo '# also not a heading'",
      "```",
      "",
      "## Type Safety",
      "",
      "Avoid unsafe casts.",
      "",
      "~~~python",
      "# Comment inside tilde fence",
      "def greet(): pass",
      "~~~",
      "",
      "### Strict Mode",
      "",
      "Enable strict compiler checks.",
    ].join("\n");

    const sections = extractMarkdownSections(markdown);
    expect(sections).toHaveLength(3);
    expect(sections[0]).toMatchObject({
      heading: "Project Standards",
      level: 1,
    });
    expect(sections[0]?.body).toContain("# This comment inside a backtick fence");
    expect(sections[1]).toMatchObject({
      heading: "Type Safety",
      level: 2,
    });
    expect(sections[1]?.body).toContain("# Comment inside tilde fence");
    expect(sections[2]).toMatchObject({
      heading: "Strict Mode",
      level: 3,
    });
    expect(sections[2]?.body).toContain("Enable strict compiler checks.");
  });
});

describe("parseRulesFile and parseSkillFile", () => {
  it("parses a valid rules file with frontmatter defaults and sections", () => {
    const raw = [
      "---",
      "title: Workspace Rules",
      "description: Shared engineering conventions for all agents",
      "---",
      "# Architecture",
      "",
      "Keep modules decoupled.",
      "",
      "## Testing",
      "",
      "Write deterministic unit tests.",
    ].join("\n");

    const doc = parseRulesFile(raw, "rules.md");
    expect(doc.sourcePath).toBe("rules.md");
    expect(doc.frontmatter.id).toBe("project-rules");
    expect(doc.frontmatter.globs).toEqual(["**/*"]);
    expect(doc.frontmatter.alwaysApply).toBe(true);
    expect(doc.sections).toHaveLength(2);
  });

  it("throws ParseError for invalid rules frontmatter or empty content", () => {
    const missingTitle = "---\ndescription: Missing title\n---\n# Rules\nBody";
    const emptyBody = "---\ntitle: Empty\ndescription: Has no markdown body\n---\n   ";

    expect(() => parseRulesFile(missingTitle)).toThrow(ParseError);
    expect(() => parseRulesFile(emptyBody)).toThrow(ParseError);
  });

  it("parses a valid skill file and enforces schema constraints", () => {
    const validSkill = [
      "---",
      "name: api-contract-guard",
      'version: "1.2.0"',
      "description: Validates HTTP API contracts and backwards compatibility.",
      "author: platform-team",
      "tags:",
      "  - api",
      "  - openapi",
      "permissions:",
      "  - read",
      "  - write",
      "triggers:",
      "  - route changes",
      "---",
      "# Role & Mission",
      "",
      "Review all endpoint handlers and request schemas for breaking changes before merging.",
    ].join("\n");

    const skill = parseSkillFile(validSkill, "skills/api-contract-guard.md");
    expect(skill.frontmatter.name).toBe("api-contract-guard");
    expect(skill.frontmatter.appliesTo).toEqual(["**/*"]);
    expect(skill.sourcePath).toBe("skills/api-contract-guard.md");

    const invalidName = validSkill.replace("api-contract-guard", "Invalid_Name");
    expect(() => parseSkillFile(invalidName)).toThrow(ParseError);

    const shortBody = [
      "---",
      "name: short-skill",
      'version: "1.0.0"',
      "description: Skill with a body shorter than 50 characters.",
      "author: tester",
      "tags: [test]",
      "permissions: [read]",
      "---",
      "Too short.",
    ].join("\n");
    expect(() => parseSkillFile(shortBody)).toThrow(ParseError);
  });
});

describe("loadWorkspace", () => {
  it("loads flat skills, nested SKILL.md directories, and records missingSkills", async () => {
    const root = createTempDir();

    writeFileSync(
      path.join(root, "swarm.config.yaml"),
      [
        'version: "1.0"',
        "project:",
        "  name: workspace-demo",
        "  language: TypeScript",
        "targets:",
        "  - antigravity",
        "  - cursor",
        "skills:",
        "  - flat-skill",
        "  - nested-skill",
        "  - absent-skill",
      ].join("\n"),
      "utf8",
    );

    writeFileSync(
      path.join(root, "rules.md"),
      [
        "---",
        "title: Demo Rules",
        "description: Rules for workspace loading test",
        "---",
        "# General",
        "Keep functions concise and well-typed.",
      ].join("\n"),
      "utf8",
    );

    const skillsDir = path.join(root, "skills");
    mkdirSync(skillsDir, { recursive: true });

    writeFileSync(
      path.join(skillsDir, "flat-skill.md"),
      [
        "---",
        "name: flat-skill",
        'version: "1.0.0"',
        "description: Flat skill stored directly inside skills directory.",
        "author: qa-team",
        "tags: [testing]",
        "permissions: [read]",
        "---",
        "# Flat Skill",
        "",
        "This skill provides thorough guidance when reviewing unit and integration test suites.",
      ].join("\n"),
      "utf8",
    );

    const nestedDir = path.join(skillsDir, "nested-skill");
    mkdirSync(nestedDir, { recursive: true });
    writeFileSync(
      path.join(nestedDir, "SKILL.md"),
      [
        "---",
        "name: nested-skill",
        'version: "1.0.0"',
        "description: Nested skill stored under skills/nested-skill/SKILL.md.",
        "author: qa-team",
        "tags: [architecture]",
        "permissions: [read, write]",
        "---",
        "# Nested Skill",
        "",
        "This skill guides architectural boundary checks across layered modules and interfaces.",
      ].join("\n"),
      "utf8",
    );

    const workspace = await loadWorkspace(root);
    expect(workspace.rootDir).toBe(root);
    expect(workspace.config.project.name).toBe("workspace-demo");
    expect(workspace.rules.frontmatter.title).toBe("Demo Rules");
    expect(workspace.skills.map((s) => s.frontmatter.name)).toEqual(["flat-skill", "nested-skill"]);
    expect(workspace.missingSkills).toEqual(["absent-skill"]);
  });

  it("throws when swarm.config.yaml or rulesFile is missing", async () => {
    const emptyRoot = createTempDir();
    await expect(loadWorkspace(emptyRoot)).rejects.toThrow();

    const missingRulesRoot = createTempDir();
    writeFileSync(
      path.join(missingRulesRoot, "swarm.config.yaml"),
      [
        'version: "1.0"',
        "project:",
        "  name: missing-rules",
        "  language: TypeScript",
        "targets:",
        "  - claude",
      ].join("\n"),
      "utf8",
    );
    await expect(loadWorkspace(missingRulesRoot)).rejects.toThrow();
  });
});
