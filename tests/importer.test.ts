import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GENERATED_HEADER } from "../src/adapters/index.js";
import {
  discoverExistingIdeRules,
  importFromExistingRules,
  parseRulesFile,
} from "../src/core/index.js";

const tempDirs: string[] = [];

function createTempDir(prefix = "swarm-forge-importer-"): string {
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

describe("discoverExistingIdeRules", () => {
  it("discovers rules across all supported IDE rule locations and filters swarm-forge generated files by default", async () => {
    const root = createTempDir();

    mkdirSync(path.join(root, ".cursor", "rules"), { recursive: true });
    mkdirSync(path.join(root, ".github"), { recursive: true });
    mkdirSync(path.join(root, ".antigravity"), { recursive: true });

    writeFileSync(
      path.join(root, ".cursor", "rules", "typescript.mdc"),
      [
        "---",
        "description: TypeScript guidelines",
        "globs:",
        '  - "**/*.ts"',
        "alwaysApply: true",
        "---",
        "Prefer strict type narrowing over assertions.",
      ].join("\n"),
      "utf8",
    );
    writeFileSync(
      path.join(root, "CLAUDE.md"),
      "# Claude Rules\nRun tests before commit.\n",
      "utf8",
    );
    writeFileSync(path.join(root, ".windsurfrules"), "Keep functions focused.\n", "utf8");
    writeFileSync(path.join(root, "AGENTS.md"), "Document public module boundaries.\n", "utf8");
    writeFileSync(path.join(root, "GEMINI.md"), "Validate external inputs with Zod.\n", "utf8");
    writeFileSync(path.join(root, ".clinerules"), "Avoid global mutable state.\n", "utf8");
    writeFileSync(
      path.join(root, ".github", "copilot-instructions.md"),
      `${GENERATED_HEADER}\n# Generated Copilot Rules\n`,
      "utf8",
    );
    writeFileSync(
      path.join(root, ".antigravity", "rules.md"),
      `${GENERATED_HEADER}\n# Generated Antigravity Rules\n`,
      "utf8",
    );

    const handWrittenOnly = await discoverExistingIdeRules(root);
    const pathsDefault = handWrittenOnly.map((item) => item.relativePath);
    expect(pathsDefault).toContain(".cursor/rules/typescript.mdc");
    expect(pathsDefault).toContain("CLAUDE.md");
    expect(pathsDefault).toContain(".windsurfrules");
    expect(pathsDefault).toContain("AGENTS.md");
    expect(pathsDefault).toContain("GEMINI.md");
    expect(pathsDefault).toContain(".clinerules");
    expect(pathsDefault).not.toContain(".github/copilot-instructions.md");
    expect(pathsDefault).not.toContain(".antigravity/rules.md");
    expect(handWrittenOnly.every((item) => item.isGenerated === false)).toBe(true);

    const withGenerated = await discoverExistingIdeRules(root, { includeGenerated: true });
    const pathsAll = withGenerated.map((item) => item.relativePath);
    expect(pathsAll).toContain(".github/copilot-instructions.md");
    expect(pathsAll).toContain(".antigravity/rules.md");
    expect(
      withGenerated.find((item) => item.relativePath === ".github/copilot-instructions.md")
        ?.isGenerated,
    ).toBe(true);
  });
});

describe("importFromExistingRules", () => {
  it("deduplicates identical lines, auto-detects TypeScript + Next.js from package.json, and builds valid rules", async () => {
    const root = createTempDir();

    writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify(
        {
          name: "acme-web",
          dependencies: {
            next: "^15.0.0",
            react: "^19.0.0",
          },
          devDependencies: {
            typescript: "^5.9.0",
          },
        },
        null,
        2,
      ),
      "utf8",
    );

    mkdirSync(path.join(root, ".cursor", "rules"), { recursive: true });
    writeFileSync(
      path.join(root, "CLAUDE.md"),
      [
        "# Project Guidelines",
        "- Validate all HTTP payloads with schemas.",
        "- Keep business logic independent from transport handlers.",
      ].join("\n"),
      "utf8",
    );
    writeFileSync(
      path.join(root, ".windsurfrules"),
      [
        "# Windsurf Guidelines",
        "- Validate all HTTP payloads with schemas.",
        "- Keep business logic independent from transport handlers.",
        "- Add regression tests for every bug fix.",
      ].join("\n"),
      "utf8",
    );
    writeFileSync(
      path.join(root, ".cursor", "rules", "ui.mdc"),
      [
        "---",
        "description: UI rules",
        "globs:",
        '  - "src/**/*"',
        "alwaysApply: true",
        "---",
        "- Validate all HTTP payloads with schemas.",
        "- Ensure interactive components support keyboard navigation.",
      ].join("\n"),
      "utf8",
    );

    const imported = await importFromExistingRules(root);

    expect(imported.detectedLanguage).toBe("TypeScript");
    expect(imported.detectedFramework).toBe("Next.js");
    expect(imported.config.project.name).toBe("acme-web");
    expect(imported.config.project.language).toBe("TypeScript");
    expect(imported.config.project.framework).toBe("Next.js");
    expect(imported.detectedTargets).toEqual(["claude", "windsurf", "cursor"]);
    expect(imported.config.targets).toEqual(["claude", "windsurf", "cursor"]);
    expect(imported.deduplicatedLinesCount).toBe(3);
    expect(imported.validation.valid).toBe(true);

    const parsed = parseRulesFile(imported.rulesMarkdown, "rules.md");
    expect(parsed.frontmatter.title).toContain("acme-web");
    expect(parsed.content).toContain("Validate all HTTP payloads with schemas.");
    expect(parsed.content).toContain("Add regression tests for every bug fix.");
    expect(parsed.content).toContain("Ensure interactive components support keyboard navigation.");
    expect(parsed.content).not.toContain("alwaysApply: true");
  });

  it("auto-detects Python and FastAPI from pyproject.toml and honors explicit overrides", async () => {
    const root = createTempDir();

    writeFileSync(
      path.join(root, "pyproject.toml"),
      [
        "[project]",
        'name = "billing-api"',
        'dependencies = ["fastapi>=0.115.0", "pydantic>=2.9.0"]',
      ].join("\n"),
      "utf8",
    );
    writeFileSync(path.join(root, "AGENTS.md"), "- Keep FastAPI routers thin and typed.\n", "utf8");

    const autoDetected = await importFromExistingRules(root);
    expect(autoDetected.config.project.name).toBe("billing-api");
    expect(autoDetected.detectedLanguage).toBe("Python");
    expect(autoDetected.detectedFramework).toBe("FastAPI");

    const overridden = await importFromExistingRules(root, {
      projectName: "custom-service",
      language: "Python 3.12",
      framework: "Litestar",
    });
    expect(overridden.config.project.name).toBe("custom-service");
    expect(overridden.detectedLanguage).toBe("Python 3.12");
    expect(overridden.detectedFramework).toBe("Litestar");
  });

  it("surfaces RULE_CONFLICT when imported IDE files contain contradictory rules", async () => {
    const root = createTempDir();

    writeFileSync(
      path.join(root, "CLAUDE.md"),
      "# Style\nAlways use tabs for indentation across source files.\n",
      "utf8",
    );
    writeFileSync(
      path.join(root, ".clinerules"),
      "# Style\nAlways use spaces for indentation across source files.\n",
      "utf8",
    );

    const imported = await importFromExistingRules(root);
    expect(imported.validation.valid).toBe(false);
    expect(imported.validation.errors.some((diag) => diag.code === "RULE_CONFLICT")).toBe(true);
  });
});
