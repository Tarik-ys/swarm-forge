import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { generateForTargets } from "../src/adapters/index.js";
import {
  IDE_TARGETS,
  PresetSchema,
  RegistryIndexSchema,
  type SkillDocument,
  type SwarmConfig,
  parseRulesFile,
  parseSkillFile,
  scanContentSecurity,
  validateRulesAndConfig,
} from "../src/core/index.js";

const currentFile = fileURLToPath(import.meta.url);
const repoRoot = path.resolve(path.dirname(currentFile), "..");
const registryDir = path.join(repoRoot, "registry");
const indexPath = path.join(registryDir, "index.json");
const skillsDir = path.join(registryDir, "skills");
const presetsDir = path.join(registryDir, "presets");

const EXPECTED_SKILLS = [
  "security-auditor",
  "test-architect",
  "api-designer",
  "perf-optimizer",
  "pr-reviewer",
  "docs-maintainer",
  "db-migration-guardian",
  "a11y-auditor",
  "devops-ci-architect",
  "refactoring-surgeon",
] as const;

const EXPECTED_PRESETS = [
  "nextjs-fullstack",
  "node-ts-cli",
  "python-fastapi",
  "go-microservice",
] as const;

describe("community skill and preset registry", () => {
  it("validates registry/index.json against RegistryIndexSchema with all 10 skills and 4 presets", () => {
    expect(existsSync(indexPath)).toBe(true);
    const rawJson = JSON.parse(readFileSync(indexPath, "utf8")) as unknown;
    const index = RegistryIndexSchema.parse(rawJson);

    const skillNames = index.skills.map((entry) => entry.name);
    expect(new Set(skillNames).size).toBe(skillNames.length);
    expect(skillNames).toHaveLength(EXPECTED_SKILLS.length);
    for (const expectedName of EXPECTED_SKILLS) {
      expect(skillNames).toContain(expectedName);
    }

    const presetIds = index.presets.map((entry) => entry.id);
    expect(new Set(presetIds).size).toBe(presetIds.length);
    expect(presetIds).toHaveLength(EXPECTED_PRESETS.length);
    for (const expectedId of EXPECTED_PRESETS) {
      expect(presetIds).toContain(expectedId);
    }
  });

  it("maintains strict bidirectional parity between registry/index.json and registry/skills/*.md", () => {
    const rawJson = JSON.parse(readFileSync(indexPath, "utf8")) as unknown;
    const index = RegistryIndexSchema.parse(rawJson);

    const diskFiles = readdirSync(skillsDir)
      .filter((fileName) => fileName.endsWith(".md"))
      .sort();
    const indexFiles = index.skills.map((entry) => path.basename(entry.file)).sort();

    expect(diskFiles).toEqual(indexFiles);

    for (const entry of index.skills) {
      expect(entry.file).toBe(`skills/${entry.name}.md`);
      const fullPath = path.join(registryDir, entry.file);
      expect(existsSync(fullPath)).toBe(true);

      const skillDoc = parseSkillFile(readFileSync(fullPath, "utf8"), `registry/${entry.file}`);
      expect(skillDoc.frontmatter.name).toBe(entry.name);
      expect(skillDoc.frontmatter.version).toBe(entry.version);
      expect(skillDoc.frontmatter.description).toBe(entry.description);
      expect(skillDoc.frontmatter.author).toBe(entry.author);
      expect(skillDoc.frontmatter.tags).toEqual(entry.tags);
      expect(skillDoc.frontmatter.permissions).toEqual(entry.permissions);
      expect(skillDoc.frontmatter.triggers.length).toBeGreaterThan(0);
    }
  });

  it("maintains strict bidirectional parity between registry/index.json and registry/presets/*.json", () => {
    const rawJson = JSON.parse(readFileSync(indexPath, "utf8")) as unknown;
    const index = RegistryIndexSchema.parse(rawJson);
    const knownSkillNames = new Set(index.skills.map((skill) => skill.name));

    const diskFiles = readdirSync(presetsDir)
      .filter((fileName) => fileName.endsWith(".json"))
      .sort();
    const indexFiles = index.presets.map((entry) => path.basename(entry.file)).sort();

    expect(diskFiles).toEqual(indexFiles);

    for (const entry of index.presets) {
      expect(entry.file).toBe(`presets/${entry.id}.json`);
      const fullPath = path.join(registryDir, entry.file);
      expect(existsSync(fullPath)).toBe(true);

      const presetRaw = JSON.parse(readFileSync(fullPath, "utf8")) as unknown;
      const preset = PresetSchema.parse(presetRaw);

      expect(preset.id).toBe(entry.id);
      expect(preset.name).toBe(entry.name);
      expect(preset.description).toBe(entry.description);
      expect(preset.language).toBe(entry.language);
      expect(preset.framework).toBe(entry.framework);
      expect(preset.skills).toEqual(entry.skills);

      for (const referencedSkill of preset.skills) {
        expect(knownSkillNames.has(referencedSkill)).toBe(true);
      }
    }
  });

  it("triggers zero rule conflicts or validation errors when all 10 skills are enabled across all 8 IDE targets", () => {
    const rawJson = JSON.parse(readFileSync(indexPath, "utf8")) as unknown;
    const index = RegistryIndexSchema.parse(rawJson);

    const skillDocs: SkillDocument[] = index.skills.map((entry) => {
      const fullPath = path.join(registryDir, entry.file);
      return parseSkillFile(readFileSync(fullPath, "utf8"), `registry/${entry.file}`);
    });

    const baselineRules = parseRulesFile(
      [
        "---",
        "id: registry-integration-rules",
        "title: Combined Registry Rules",
        'version: "1.0.0"',
        "description: Baseline rules ensuring all community skills combine cleanly.",
        "globs:",
        '  - "**/*"',
        "alwaysApply: true",
        "tags:",
        "  - registry",
        "permissions:",
        "  - read",
        "  - write",
        "  - execute",
        "  - network",
        "  - git",
        "---",
        "# Engineering Standards",
        "",
        "Maintain high code quality, security, accessibility, database safety, CI hygiene, test coverage, and documentation.",
      ].join("\n"),
      "rules.md",
    );

    const allSkillNames = skillDocs.map((s) => s.frontmatter.name);
    const config: SwarmConfig = {
      version: "1.0",
      project: {
        name: "combined-skills-project",
        language: "TypeScript",
        framework: "Node.js",
      },
      rulesFile: "rules.md",
      skillsDir: "skills",
      targets: [...IDE_TARGETS],
      skills: allSkillNames,
      agents: [
        {
          id: "architect",
          name: "Architect",
          description: "Designs APIs, database migrations, CI pipelines, and documentation",
          permissions: ["read", "write"],
          skills: [
            "api-designer",
            "docs-maintainer",
            "db-migration-guardian",
            "devops-ci-architect",
          ],
          focus: ["src/**", "docs/**", ".github/**"],
        },
        {
          id: "coder",
          name: "Coder",
          description: "Implements features, refactoring, tests, and performance optimizations",
          permissions: ["read", "write", "execute"],
          skills: ["test-architect", "perf-optimizer", "refactoring-surgeon"],
          focus: ["src/**", "tests/**"],
        },
        {
          id: "reviewer",
          name: "Reviewer",
          description: "Audits security, accessibility, and pull requests",
          permissions: ["read"],
          skills: ["security-auditor", "pr-reviewer", "a11y-auditor"],
          focus: ["**/*"],
        },
      ],
    };

    const result = validateRulesAndConfig({
      config,
      rules: baselineRules,
      skills: skillDocs,
      missingSkills: [],
    });

    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.diagnostics.some((d) => d.code === "RULE_CONFLICT")).toBe(false);

    const generated = generateForTargets({
      config,
      rules: baselineRules,
      skills: skillDocs,
    });
    expect(new Set(generated.map((item) => item.target))).toEqual(new Set(IDE_TARGETS));
  });

  it("validates every preset rulesBody and referenced skills cleanly with zero errors", () => {
    const rawJson = JSON.parse(readFileSync(indexPath, "utf8")) as unknown;
    const index = RegistryIndexSchema.parse(rawJson);

    const skillByName = new Map<string, SkillDocument>(
      index.skills.map((entry) => {
        const fullPath = path.join(registryDir, entry.file);
        const doc = parseSkillFile(readFileSync(fullPath, "utf8"), `registry/${entry.file}`);
        return [entry.name, doc];
      }),
    );

    for (const presetEntry of index.presets) {
      const preset = PresetSchema.parse(
        JSON.parse(readFileSync(path.join(registryDir, presetEntry.file), "utf8")),
      );
      const skills = preset.skills.map((name) => {
        const doc = skillByName.get(name);
        if (!doc) {
          throw new Error(`Missing skill ${name} for preset ${preset.id}`);
        }
        return doc;
      });
      const rules = parseRulesFile(
        [
          "---",
          `id: ${preset.id}-rules`,
          `title: ${preset.name} Rules`,
          'version: "1.0.0"',
          `description: ${preset.description}`,
          "globs:",
          '  - "**/*"',
          "alwaysApply: true",
          "tags:",
          ...preset.tags.map((tag) => `  - ${tag}`),
          "permissions:",
          "  - read",
          "  - write",
          "  - execute",
          "---",
          preset.rulesBody,
        ].join("\n"),
        "rules.md",
      );

      const config: SwarmConfig = {
        version: "1.0",
        project: {
          name: `preset-${preset.id}`,
          language: preset.language,
          ...(preset.framework ? { framework: preset.framework } : {}),
        },
        rulesFile: "rules.md",
        skillsDir: "skills",
        targets: preset.targets,
        skills: preset.skills,
        agents: [
          {
            id: "coder",
            name: "Coder",
            description: "Executes preset workflow tasks",
            permissions: ["read", "write", "execute"],
            skills: preset.skills,
            focus: ["**/*"],
          },
        ],
        ...(preset.budget ? { budget: preset.budget } : {}),
      };

      const validation = validateRulesAndConfig({
        config,
        rules,
        skills,
        missingSkills: [],
      });

      expect(validation.valid).toBe(true);
      expect(validation.errors).toEqual([]);
      expect(validation.warnings).toEqual([]);
    }
  });

  it("passes scanContentSecurity with zero security findings across all 10 skills and 4 presets", () => {
    const rawJson = JSON.parse(readFileSync(indexPath, "utf8")) as unknown;
    const index = RegistryIndexSchema.parse(rawJson);

    for (const entry of index.skills) {
      const fullPath = path.join(registryDir, entry.file);
      const rawSkill = readFileSync(fullPath, "utf8");
      const findings = scanContentSecurity(rawSkill, `registry/${entry.file}`);
      expect(findings).toEqual([]);
    }

    for (const entry of index.presets) {
      const fullPath = path.join(registryDir, entry.file);
      const preset = PresetSchema.parse(JSON.parse(readFileSync(fullPath, "utf8")));
      const findings = scanContentSecurity(preset.rulesBody, `registry/${entry.file}#rulesBody`);
      expect(findings).toEqual([]);
    }
  });
});
