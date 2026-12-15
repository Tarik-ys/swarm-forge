import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { generateForTargets } from "../src/adapters/index.js";
import {
  IDE_TARGETS,
  type Preset,
  PresetSchema,
  RegistryIndexSchema,
  type SkillDocument,
  type SwarmConfig,
  formatZodError,
  parseRulesFile,
  parseSkillFile,
  scanContentSecurity,
  validateRulesAndConfig,
} from "../src/core/index.js";

function arraysEqual(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) {
    return false;
  }
  return left.every((value, index) => value === right[index]);
}

function buildBaselineRules(body?: string, id = "registry-compatibility-rules") {
  const effectiveBody =
    body ??
    "# Registry Compatibility Baseline\n\nKeep every skill focused on its specialized engineering domain.";

  return parseRulesFile(
    [
      "---",
      `id: ${id}`,
      "title: Registry Compatibility Rules",
      'version: "1.0.0"',
      "description: Baseline rules for verifying combined community skills and presets without conflicts.",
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
      effectiveBody,
    ].join("\n"),
    "rules.md",
  );
}

function main(): void {
  const currentFile = fileURLToPath(import.meta.url);
  const repoRoot = path.resolve(path.dirname(currentFile), "..");
  const registryDir = path.join(repoRoot, "registry");
  const indexPath = path.join(registryDir, "index.json");
  const skillsDir = path.join(registryDir, "skills");
  const presetsDir = path.join(registryDir, "presets");

  const failures: string[] = [];

  if (!existsSync(indexPath)) {
    console.error(`Registry validation failed: missing index file at ${indexPath}`);
    process.exit(1);
  }

  if (!existsSync(skillsDir)) {
    console.error(`Registry validation failed: missing skills directory at ${skillsDir}`);
    process.exit(1);
  }

  if (!existsSync(presetsDir)) {
    console.error(`Registry validation failed: missing presets directory at ${presetsDir}`);
    process.exit(1);
  }

  let rawIndexJson: unknown;
  try {
    const rawText = readFileSync(indexPath, "utf8");
    rawIndexJson = JSON.parse(rawText);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`Registry validation failed: invalid JSON in registry/index.json: ${message}`);
    process.exit(1);
  }

  const parsedIndex = RegistryIndexSchema.safeParse(rawIndexJson);
  if (!parsedIndex.success) {
    console.error("Registry validation failed: registry/index.json failed schema validation:");
    console.error(formatZodError(parsedIndex.error));
    process.exit(1);
  }

  const index = parsedIndex.data;
  const seenSkillNames = new Set<string>();
  const seenSkillFiles = new Set<string>();
  const indexedSkillFiles = new Set<string>();
  const parsedSkills: SkillDocument[] = [];
  const skillByName = new Map<string, SkillDocument>();

  for (const entry of index.skills) {
    if (seenSkillNames.has(entry.name)) {
      failures.push(`Duplicate skill name in registry/index.json: "${entry.name}".`);
    }
    seenSkillNames.add(entry.name);

    if (seenSkillFiles.has(entry.file)) {
      failures.push(`Duplicate skill file reference in registry/index.json: "${entry.file}".`);
    }
    seenSkillFiles.add(entry.file);

    const expectedRelativeFile = `skills/${entry.name}.md`;
    if (entry.file !== expectedRelativeFile) {
      failures.push(
        `Skill entry "${entry.name}" has file "${entry.file}", expected "${expectedRelativeFile}".`,
      );
    }

    const absoluteSkillPath = path.join(registryDir, entry.file);
    indexedSkillFiles.add(path.basename(absoluteSkillPath));

    if (!existsSync(absoluteSkillPath)) {
      failures.push(
        `Missing skill file for "${entry.name}": expected file at registry/${entry.file}.`,
      );
      continue;
    }

    let rawSkill: string;
    let skillDoc: SkillDocument;
    try {
      rawSkill = readFileSync(absoluteSkillPath, "utf8");
      skillDoc = parseSkillFile(rawSkill, `registry/${entry.file}`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      failures.push(`Failed to parse registry/${entry.file}: ${message}`);
      continue;
    }

    const skillSecurityFindings = scanContentSecurity(rawSkill, `registry/${entry.file}`);
    for (const finding of skillSecurityFindings) {
      failures.push(
        `Security finding [${finding.id}/${finding.severity}] in ${finding.source}:${finding.line}: ${finding.message}`,
      );
    }

    parsedSkills.push(skillDoc);
    skillByName.set(skillDoc.frontmatter.name, skillDoc);
    const fm = skillDoc.frontmatter;

    if (fm.name !== entry.name) {
      failures.push(
        `Parity mismatch in ${entry.file}: frontmatter.name ("${fm.name}") !== index.name ("${entry.name}").`,
      );
    }
    if (fm.version !== entry.version) {
      failures.push(
        `Parity mismatch in ${entry.file}: frontmatter.version ("${fm.version}") !== index.version ("${entry.version}").`,
      );
    }
    if (fm.description !== entry.description) {
      failures.push(
        `Parity mismatch in ${entry.file}: frontmatter.description !== index.description.`,
      );
    }
    if (fm.author !== entry.author) {
      failures.push(
        `Parity mismatch in ${entry.file}: frontmatter.author ("${fm.author}") !== index.author ("${entry.author}").`,
      );
    }
    if (!arraysEqual(fm.tags, entry.tags)) {
      failures.push(
        `Parity mismatch in ${entry.file}: frontmatter.tags [${fm.tags.join(", ")}] !== index.tags [${entry.tags.join(", ")}].`,
      );
    }
    if (!arraysEqual(fm.permissions, entry.permissions)) {
      failures.push(
        `Parity mismatch in ${entry.file}: frontmatter.permissions [${fm.permissions.join(", ")}] !== index.permissions [${entry.permissions.join(", ")}].`,
      );
    }
  }

  const diskSkillEntries = readdirSync(skillsDir, { withFileTypes: true });
  for (const dirent of diskSkillEntries) {
    if (!dirent.isFile() || !dirent.name.endsWith(".md")) {
      failures.push(`Unexpected non-skill entry in registry/skills/: "${dirent.name}".`);
      continue;
    }
    if (!indexedSkillFiles.has(dirent.name)) {
      failures.push(
        `Unlisted skill file on disk: registry/skills/${dirent.name} is missing from registry/index.json.`,
      );
    }
  }

  if (index.presets.length === 0) {
    failures.push("Registry must define at least one preset in registry/index.json.");
  }

  const seenPresetIds = new Set<string>();
  const seenPresetFiles = new Set<string>();
  const indexedPresetFiles = new Set<string>();
  const parsedPresets: Preset[] = [];

  for (const entry of index.presets) {
    if (seenPresetIds.has(entry.id)) {
      failures.push(`Duplicate preset id in registry/index.json: "${entry.id}".`);
    }
    seenPresetIds.add(entry.id);

    if (seenPresetFiles.has(entry.file)) {
      failures.push(`Duplicate preset file reference in registry/index.json: "${entry.file}".`);
    }
    seenPresetFiles.add(entry.file);

    const expectedRelativeFile = `presets/${entry.id}.json`;
    if (entry.file !== expectedRelativeFile) {
      failures.push(
        `Preset entry "${entry.id}" has file "${entry.file}", expected "${expectedRelativeFile}".`,
      );
    }

    const absolutePresetPath = path.join(registryDir, entry.file);
    indexedPresetFiles.add(path.basename(absolutePresetPath));

    if (!existsSync(absolutePresetPath)) {
      failures.push(
        `Missing preset file for "${entry.id}": expected file at registry/${entry.file}.`,
      );
      continue;
    }

    let rawPresetJson: unknown;
    try {
      rawPresetJson = JSON.parse(readFileSync(absolutePresetPath, "utf8"));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      failures.push(`Invalid JSON in registry/${entry.file}: ${message}`);
      continue;
    }

    const parsedPreset = PresetSchema.safeParse(rawPresetJson);
    if (!parsedPreset.success) {
      failures.push(
        `Schema validation failed for registry/${entry.file}:\n${formatZodError(parsedPreset.error)}`,
      );
      continue;
    }

    const preset = parsedPreset.data;
    parsedPresets.push(preset);

    const presetSecurityFindings = scanContentSecurity(
      preset.rulesBody,
      `registry/${entry.file}#rulesBody`,
    );
    for (const finding of presetSecurityFindings) {
      failures.push(
        `Security finding [${finding.id}/${finding.severity}] in ${finding.source}:${finding.line}: ${finding.message}`,
      );
    }

    if (preset.id !== entry.id) {
      failures.push(
        `Parity mismatch in ${entry.file}: preset.id ("${preset.id}") !== index.id ("${entry.id}").`,
      );
    }
    if (preset.name !== entry.name) {
      failures.push(
        `Parity mismatch in ${entry.file}: preset.name ("${preset.name}") !== index.name ("${entry.name}").`,
      );
    }
    if (preset.description !== entry.description) {
      failures.push(`Parity mismatch in ${entry.file}: preset.description !== index.description.`);
    }
    if (preset.language !== entry.language) {
      failures.push(
        `Parity mismatch in ${entry.file}: preset.language ("${preset.language}") !== index.language ("${entry.language}").`,
      );
    }
    if ((preset.framework ?? undefined) !== (entry.framework ?? undefined)) {
      failures.push(
        `Parity mismatch in ${entry.file}: preset.framework ("${preset.framework ?? ""}") !== index.framework ("${entry.framework ?? ""}").`,
      );
    }
    if (!arraysEqual(preset.skills, entry.skills)) {
      failures.push(
        `Parity mismatch in ${entry.file}: preset.skills [${preset.skills.join(", ")}] !== index.skills [${entry.skills.join(", ")}].`,
      );
    }

    for (const referencedSkill of new Set([...entry.skills, ...preset.skills])) {
      if (!seenSkillNames.has(referencedSkill)) {
        failures.push(
          `Preset "${preset.id}" references unknown skill "${referencedSkill}" not found in registry/index.json.`,
        );
      }
    }

    const presetSkills = preset.skills
      .map((name) => skillByName.get(name))
      .filter((skill): skill is SkillDocument => skill !== undefined);
    if (presetSkills.length === preset.skills.length) {
      const presetRules = buildBaselineRules(preset.rulesBody, `preset-${preset.id}`);
      const presetConfig: SwarmConfig = {
        version: "1.0",
        project: {
          name: `preset-check-${preset.id}`,
          language: preset.language,
          ...(preset.framework ? { framework: preset.framework } : {}),
          description: preset.description,
        },
        rulesFile: "rules.md",
        skillsDir: "skills",
        targets: [...preset.targets],
        skills: [...preset.skills],
        agents: [
          {
            id: "preset-validator",
            name: "Preset Validator",
            description: "Validates preset rules and skills together",
            permissions: ["read", "write", "execute", "network", "git"],
            skills: [...preset.skills],
            focus: ["**/*"],
          },
        ],
        ...(preset.budget ? { budget: preset.budget } : {}),
      };

      const presetValidation = validateRulesAndConfig({
        config: presetConfig,
        rules: presetRules,
        skills: presetSkills,
        missingSkills: [],
      });
      for (const diagnostic of presetValidation.errors) {
        failures.push(
          `Preset "${preset.id}" validator error [${diagnostic.code}] (${diagnostic.source}): ${diagnostic.message}`,
        );
      }
    }
  }

  const diskPresetEntries = readdirSync(presetsDir, { withFileTypes: true });
  for (const dirent of diskPresetEntries) {
    if (!dirent.isFile() || !dirent.name.endsWith(".json")) {
      failures.push(`Unexpected non-preset entry in registry/presets/: "${dirent.name}".`);
      continue;
    }
    if (!indexedPresetFiles.has(dirent.name)) {
      failures.push(
        `Unlisted preset file on disk: registry/presets/${dirent.name} is missing from registry/index.json.`,
      );
    }
  }

  if (parsedSkills.length > 0) {
    const baselineRules = buildBaselineRules();
    const skillNames = parsedSkills.map((skill) => skill.frontmatter.name);
    const config: SwarmConfig = {
      version: "1.0",
      project: {
        name: "swarm-forge-registry-check",
        language: "TypeScript",
        description: "Synthetic workspace validating all registry skills combined across all IDEs",
      },
      rulesFile: "rules.md",
      skillsDir: "skills",
      targets: [...IDE_TARGETS],
      skills: skillNames,
      agents: [
        {
          id: "registry-validator",
          name: "Registry Validator",
          description: "Validates combined skill compatibility across all IDE targets",
          permissions: ["read", "write", "execute", "network", "git"],
          skills: skillNames,
          focus: ["**/*"],
        },
      ],
    };

    const validation = validateRulesAndConfig({
      config,
      rules: baselineRules,
      skills: parsedSkills,
      missingSkills: [],
    });

    for (const diagnostic of validation.errors) {
      failures.push(
        `Combined validator error [${diagnostic.code}] (${diagnostic.source}): ${diagnostic.message}`,
      );
    }

    const generated = generateForTargets({
      config,
      rules: baselineRules,
      skills: parsedSkills,
    });
    const emittedTargets = new Set(generated.map((file) => file.target));
    for (const target of IDE_TARGETS) {
      if (!emittedTargets.has(target)) {
        failures.push(`IDE target "${target}" emitted no generated files for combined registry.`);
      }
    }
  }

  if (failures.length > 0) {
    console.error(`Registry validation failed with ${failures.length} issue(s):`);
    for (const failure of failures) {
      console.error(`  - ${failure}`);
    }
    process.exit(1);
  }

  console.log(
    `Registry validation passed: ${parsedSkills.length} skill(s) and ${parsedPresets.length} preset(s) verified across ${IDE_TARGETS.length} IDE targets with exact parity, zero rule conflicts, and zero security findings.`,
  );
}

main();
