import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type DoctorJsonReport, runDoctorCommand } from "../src/cli/commands/doctor.js";
import { type OptimizeJsonReport, runOptimizeCommand } from "../src/cli/commands/optimize.js";
import { parseSwarmConfig } from "../src/core/index.js";
import { optimizeRulesMarkdown } from "../src/core/optimizer.js";
import { estimateTokens } from "../src/core/tokens.js";

const tempDirs: string[] = [];

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "swarm-forge-opt-test-"));
  tempDirs.push(dir);
  return dir;
}

async function createTestWorkspace(
  dir: string,
  options: {
    rulesContent: string;
    configYaml?: string;
    skillContent?: string;
    skillName?: string;
  },
): Promise<void> {
  const skillName = options.skillName ?? "reviewer-skill";
  const configYaml =
    options.configYaml ??
    [
      'version: "1.0"',
      "project:",
      "  name: opt-test-app",
      "  language: TypeScript",
      "rulesFile: rules.md",
      "skillsDir: skills",
      "targets:",
      "  - claude",
      "skills:",
      `  - ${skillName}`,
      "agents:",
      "  - id: engineer",
      "    name: Engineer",
      "    description: Implements features safely.",
      "    permissions:",
      "      - read",
      "      - write",
      "      - execute",
      "    skills:",
      `      - ${skillName}`,
      "    focus:",
      '      - "src/**/*"',
      "",
    ].join("\n");

  const skillContent =
    options.skillContent ??
    [
      "---",
      `name: ${skillName}`,
      'version: "1.0.0"',
      "description: Reviews code quality and edge cases carefully.",
      "author: swarm-forge-test",
      "tags:",
      "  - quality",
      "permissions:",
      "  - read",
      "triggers:",
      "  - pull request",
      "---",
      "# Quality Review",
      "",
      "Check input validation, error handling, boundary cases, and test coverage systematically.",
      "",
    ].join("\n");

  await writeFile(path.join(dir, "swarm.config.yaml"), configYaml, "utf8");
  await writeFile(path.join(dir, "rules.md"), options.rulesContent, "utf8");
  const skillsDir = path.join(dir, "skills");
  const { mkdir } = await import("node:fs/promises");
  await mkdir(skillsDir, { recursive: true });
  await writeFile(path.join(skillsDir, `${skillName}.md`), skillContent, "utf8");
}

afterEach(async () => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe("optimizeRulesMarkdown", () => {
  it("handles empty markdown cleanly and idempotently", () => {
    const result = optimizeRulesMarkdown("");
    expect(result.changed).toBe(false);
    expect(result.optimized).toBe("");
    expect(result.stats.originalTokens).toBe(0);
    expect(result.stats.optimizedTokens).toBe(0);
    expect(result.stats.savedTokens).toBe(0);
    expect(result.stats.savedPercent).toBe(0);
    expect(result.diff.hunks).toEqual([]);
  });

  it("normalizes CRLF, trims trailing whitespace, collapses blank lines, and ensures single trailing newline", () => {
    const input = [
      "# Engineering Rules   ",
      "",
      "",
      "",
      "Keep functions small.\t ",
      "",
      "",
      "- Run unit tests.  ",
      "",
      "",
    ].join("\r\n");

    const result = optimizeRulesMarkdown(input);
    expect(result.changed).toBe(true);
    expect(result.optimized).toBe(
      "# Engineering Rules\n\nKeep functions small.\n\n- Run unit tests.\n",
    );
    expect(result.stats.trailingWhitespaceTrimmed).toBe(3);
    expect(result.stats.blankLinesCollapsed).toBeGreaterThanOrEqual(3);
    expect(result.optimized.includes("\r")).toBe(false);
    expect(result.optimized.endsWith("\n")).toBe(true);
    expect(result.optimized.endsWith("\n\n")).toBe(false);

    const secondPass = optimizeRulesMarkdown(result.optimized);
    expect(secondPass.changed).toBe(false);
    expect(secondPass.optimized).toBe(result.optimized);
  });

  it("deduplicates exact bullets and directive lines within the same section only", () => {
    const input = [
      "# Section A",
      "",
      "- Use strict types.",
      "- Use strict types.",
      "Always validate inputs.",
      "Always validate inputs.",
      "- Parent One",
      "  - Check boundaries.",
      "- Parent Two",
      "  - Check boundaries.",
      "",
      "# Section B",
      "",
      "- Use strict types.",
      "Always validate inputs.",
      "",
    ].join("\n");

    const result = optimizeRulesMarkdown(input);
    expect(result.stats.duplicateLinesRemoved).toBe(2);
    expect(result.optimized).toBe(
      [
        "# Section A",
        "",
        "- Use strict types.",
        "Always validate inputs.",
        "- Parent One",
        "  - Check boundaries.",
        "- Parent Two",
        "  - Check boundaries.",
        "",
        "# Section B",
        "",
        "- Use strict types.",
        "Always validate inputs.",
        "",
      ].join("\n"),
    );

    expect(optimizeRulesMarkdown(result.optimized).changed).toBe(false);
  });

  it("preserves fenced code blocks completely verbatim (backticks and tildes)", () => {
    const input = [
      "# Code Examples",
      "",
      "- Keep code clean.",
      "- Keep code clean.",
      "",
      "```ts",
      "  const alpha = 1;   ",
      "",
      "",
      "  // - Keep code clean.",
      "  // - Keep code clean.",
      "  // Please make sure to always keep this comment verbatim.",
      "```",
      "",
      "~~~yaml",
      "key: value   ",
      "",
      "",
      "key: value   ",
      "~~~",
      "",
    ].join("\n");

    const result = optimizeRulesMarkdown(input);
    expect(result.stats.duplicateLinesRemoved).toBe(1);
    expect(result.stats.fillerPhrasesTrimmed).toBe(0);

    expect(result.optimized).toContain(
      [
        "```ts",
        "  const alpha = 1;   ",
        "",
        "",
        "  // - Keep code clean.",
        "  // - Keep code clean.",
        "  // Please make sure to always keep this comment verbatim.",
        "```",
      ].join("\n"),
    );
    expect(result.optimized).toContain(
      ["~~~yaml", "key: value   ", "", "", "key: value   ", "~~~"].join("\n"),
    );

    expect(optimizeRulesMarkdown(result.optimized).changed).toBe(false);
  });

  it("preserves YAML frontmatter untouched except trailing whitespace cleanup", () => {
    const input = [
      "---   ",
      "id: project-rules",
      "title: My Project Rules  ",
      "tags:",
      "  - core",
      "",
      "  - core",
      "---",
      "",
      "# Rules",
      "",
      "- Please make sure to always write tests.",
      "",
    ].join("\n");

    const result = optimizeRulesMarkdown(input);
    expect(result.optimized).toBe(
      [
        "---",
        "id: project-rules",
        "title: My Project Rules",
        "tags:",
        "  - core",
        "",
        "  - core",
        "---",
        "",
        "# Rules",
        "",
        "- Always write tests.",
        "",
      ].join("\n"),
    );
    expect(result.stats.duplicateLinesRemoved).toBe(0);
    expect(result.stats.fillerPhrasesTrimmed).toBe(1);
    expect(optimizeRulesMarkdown(result.optimized).changed).toBe(false);
  });

  it("trims safe redundant prose filler prefixes with clean capitalization and accurate token savings", () => {
    const input = [
      "# Directives",
      "",
      "- Please make sure to always run unit tests before committing.",
      "- It is very important that you validate all external input.",
      "- Please ensure that you handle errors explicitly.",
      "- It is very important that you `npm test` exits with zero.",
      "",
    ].join("\n");

    const result = optimizeRulesMarkdown(input);
    expect(result.optimized).toBe(
      [
        "# Directives",
        "",
        "- Always run unit tests before committing.",
        "- Validate all external input.",
        "- Ensure handle errors explicitly.",
        "- `npm test` exits with zero.",
        "",
      ].join("\n"),
    );
    expect(result.stats.fillerPhrasesTrimmed).toBe(4);
    expect(result.stats.originalTokens).toBe(estimateTokens(input));
    expect(result.stats.optimizedTokens).toBe(estimateTokens(result.optimized));
    expect(result.stats.savedTokens).toBe(
      result.stats.originalTokens - result.stats.optimizedTokens,
    );
    expect(result.stats.savedTokens).toBeGreaterThan(0);
    expect(result.stats.savedPercent).toBeGreaterThan(0);
    expect(result.diff.additions).toBeGreaterThan(0);
    expect(result.diff.deletions).toBeGreaterThan(0);
    expect(optimizeRulesMarkdown(result.optimized).changed).toBe(false);
  });

  it("never removes headings or structural markers like horizontal rules and table separators", () => {
    const input = [
      "# Overview",
      "",
      "---",
      "",
      "| Check | Status |",
      "| --- | --- |",
      "| Lint | Pass |",
      "| Lint | Pass |",
      "",
      "---",
      "",
      "# Details",
      "",
    ].join("\n");

    const result = optimizeRulesMarkdown(input);
    expect(result.optimized).toBe(input);
    expect(result.changed).toBe(false);
    expect(result.stats.duplicateLinesRemoved).toBe(0);
  });
});

describe("runOptimizeCommand", () => {
  it("previews without modifying disk by default and writes when --apply is set", async () => {
    const dir = await createTempDir();
    const unoptimizedRules = [
      "---",
      "id: test-rules",
      "title: Test Rules",
      'version: "1.0.0"',
      "description: Rules for optimize CLI test.",
      "permissions:",
      "  - read",
      "---",
      "",
      "# Rules",
      "",
      "",
      "",
      "- Please make sure to always run tests.",
      "- Always run tests.",
      "",
    ].join("\n");

    await createTestWorkspace(dir, { rulesContent: unoptimizedRules });
    const rulesPath = path.join(dir, "rules.md");

    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    // Preview mode (default)
    await runOptimizeCommand({ dir, json: true });
    expect(process.exitCode).toBe(0);
    const previewJson = JSON.parse(String(logSpy.mock.calls[0]?.[0])) as OptimizeJsonReport;
    expect(previewJson.applied).toBe(false);
    expect(previewJson.dryRun).toBe(true);
    expect(previewJson.changed).toBe(true);
    expect(previewJson.stats.savedTokens).toBeGreaterThan(0);
    expect(await readFile(rulesPath, "utf8")).toBe(unoptimizedRules);

    // --apply + --dry-run keeps preview safety
    logSpy.mockClear();
    await runOptimizeCommand({ dir, apply: true, dryRun: true, json: true });
    const forcedDryRun = JSON.parse(String(logSpy.mock.calls[0]?.[0])) as OptimizeJsonReport;
    expect(forcedDryRun.applied).toBe(false);
    expect(await readFile(rulesPath, "utf8")).toBe(unoptimizedRules);

    // --apply + --sync writes optimized rules and syncs IDE target
    logSpy.mockClear();
    await runOptimizeCommand({ dir, apply: true, sync: true, json: true });
    expect(process.exitCode).toBe(0);
    const applyJson = JSON.parse(String(logSpy.mock.calls[0]?.[0])) as OptimizeJsonReport;
    expect(applyJson.applied).toBe(true);
    expect(applyJson.changed).toBe(true);
    expect(applyJson.sync?.createdCount).toBeGreaterThan(0);

    const written = await readFile(rulesPath, "utf8");
    expect(written).not.toBe(unoptimizedRules);
    expect(written).toContain("- Always run tests.");
    expect(optimizeRulesMarkdown(written).changed).toBe(false);
  });
});

describe("runDoctorCommand --fix", () => {
  it("deduplicates config/agent skills, adds missing permissions metadata, and re-syncs drifted targets", async () => {
    const dir = await createTempDir();
    const configWithDuplicates = [
      'version: "1.0"',
      "project:",
      "  name: fix-test-app",
      "  language: TypeScript",
      "rulesFile: rules.md",
      "skillsDir: skills",
      "targets:",
      "  - claude",
      "skills:",
      "  - reviewer-skill",
      "  - reviewer-skill",
      "agents:",
      "  - id: engineer",
      "    name: Engineer",
      "    description: Implements features safely.",
      "    permissions:",
      "      - read",
      "      - write",
      "      - execute",
      "    skills:",
      "      - reviewer-skill",
      "      - reviewer-skill",
      "    focus:",
      '      - "src/**/*"',
      "",
    ].join("\n");

    const rulesWithoutPermissions = [
      "---",
      "id: fix-rules",
      "title: Fix Rules",
      'version: "1.0.0"',
      "description: Rules missing permissions metadata.",
      "---",
      "",
      "# Engineering Standards",
      "",
      "- Always use TypeScript strict mode.",
      "",
    ].join("\n");

    await createTestWorkspace(dir, {
      configYaml: configWithDuplicates,
      rulesContent: rulesWithoutPermissions,
    });

    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    await runDoctorCommand({ dir, fix: true, json: true });

    expect(process.exitCode).toBe(0);
    const report = JSON.parse(String(logSpy.mock.calls[0]?.[0])) as DoctorJsonReport;
    expect(report.ok).toBe(true);
    expect(report.inSync).toBe(true);
    expect(report.errors).toEqual([]);
    expect(report.warnings).toEqual([]);
    expect(report.infos.some((d) => d.code === "MISSING_PERMISSIONS_METADATA")).toBe(false);
    expect(report.fixesApplied?.length).toBeGreaterThanOrEqual(3);

    const updatedConfig = parseSwarmConfig(
      await readFile(path.join(dir, "swarm.config.yaml"), "utf8"),
    );
    expect(updatedConfig.skills).toEqual(["reviewer-skill"]);
    expect(updatedConfig.agents[0]?.skills).toEqual(["reviewer-skill"]);

    const updatedRules = await readFile(path.join(dir, "rules.md"), "utf8");
    expect(updatedRules).toContain("permissions:");
    expect(updatedRules).toContain("- read");
    expect(updatedRules).toContain("- write");
    expect(updatedRules).toContain("- execute");
  });

  it("replaces empty permissions array and never suppresses RULE_CONFLICT errors", async () => {
    const dir = await createTempDir();
    const conflictingRules = [
      "---",
      "id: conflict-rules",
      "title: Conflict Rules",
      'version: "1.0.0"',
      "description: Rules with empty permissions and conflicting directives.",
      "permissions: []",
      "---",
      "",
      "# Style",
      "",
      "- Always use tabs for indentation.",
      "- Always use spaces for indentation.",
      "",
    ].join("\n");

    await createTestWorkspace(dir, { rulesContent: conflictingRules });

    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    await runDoctorCommand({ dir, fix: true, json: true });

    expect(process.exitCode).toBe(1);
    const report = JSON.parse(String(logSpy.mock.calls[0]?.[0])) as DoctorJsonReport;
    expect(report.ok).toBe(false);
    expect(report.errors.some((d) => d.code === "RULE_CONFLICT")).toBe(true);
    expect(report.infos.some((d) => d.code === "MISSING_PERMISSIONS_METADATA")).toBe(false);
    expect(report.inSync).toBe(true);

    const updatedRules = await readFile(path.join(dir, "rules.md"), "utf8");
    expect(updatedRules).toContain("- read");
    expect(updatedRules).toContain("- write");
    expect(updatedRules).toContain("- execute");
  });
});
