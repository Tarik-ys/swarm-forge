import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import * as clack from "@clack/prompts";
import type { Command } from "commander";
import pc from "picocolors";
import { stringify as stringifyYaml } from "yaml";
import {
  type AgentPermission,
  type AgentRole,
  IDE_TARGETS,
  type IdeTarget,
  type RegistryIndex,
  type SwarmConfig,
  type TokenBudgetConfig,
  serializeSwarmConfig,
} from "../../core/index.js";
import {
  type LoadedLocalPreset,
  loadLocalPreset,
  loadLocalRegistryIndex,
  loadLocalSkill,
} from "../utils/registry.js";
import {
  formatTable,
  logError,
  logInfo,
  logSuccess,
  printBanner,
  printOutro,
} from "../utils/ui.js";
import { executeSync, parseTargetsOption, printSyncSummary } from "./sync.js";

export interface InitCommandOptions {
  dir?: string;
  yes?: boolean;
  name?: string;
  language?: string;
  framework?: string;
  targets?: string;
  skills?: string;
  preset?: string;
  listPresets?: boolean;
  force?: boolean;
}

const DEFAULT_NON_INTERACTIVE_SKILLS = ["security-auditor", "pr-reviewer"];

function sanitizeProjectName(rawName: string): string {
  const trimmed = rawName.trim();
  return trimmed.length > 0 ? trimmed : "my-project";
}

function parseSkillsOption(rawSkills: string | undefined, registryIndex: RegistryIndex): string[] {
  const availableNames = new Set(registryIndex.skills.map((skill) => skill.name));

  if (rawSkills === undefined) {
    return DEFAULT_NON_INTERACTIVE_SKILLS.filter((name) => availableNames.has(name));
  }

  const normalized = rawSkills.trim().toLowerCase();
  if (normalized === "" || normalized === "none") {
    return [];
  }

  const parsed = normalized
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);

  const unique: string[] = [];
  for (const skillName of parsed) {
    if (!availableNames.has(skillName)) {
      const available = registryIndex.skills.map((item) => item.name).join(", ");
      throw new Error(`Unknown skill '${skillName}'. Available registry skills: ${available}`);
    }
    if (!unique.includes(skillName)) {
      unique.push(skillName);
    }
  }

  return unique;
}

function hasAllPermissions(
  agentPermissions: AgentPermission[],
  requiredPermissions: AgentPermission[],
): boolean {
  return requiredPermissions.every((permission) => agentPermissions.includes(permission));
}

export function buildDefaultAgents(
  selectedSkills: string[],
  registryIndex: RegistryIndex,
): AgentRole[] {
  const skillMap = new Map(registryIndex.skills.map((entry) => [entry.name, entry]));

  const assignEligibleSkills = (
    preferred: string[],
    agentPermissions: AgentPermission[],
  ): string[] =>
    preferred.filter((skillName) => {
      if (!selectedSkills.includes(skillName)) {
        return false;
      }
      const entry = skillMap.get(skillName);
      if (!entry) {
        return false;
      }
      return hasAllPermissions(agentPermissions, entry.permissions);
    });

  return [
    {
      id: "architect",
      name: "System Architect",
      description:
        "Designs module boundaries, typed interfaces, and wave-based execution plans before implementation begins.",
      permissions: ["read", "write"],
      skills: assignEligibleSkills(
        ["api-designer", "db-migration-guardian", "devops-ci-architect", "docs-maintainer"],
        ["read", "write"],
      ),
      focus: ["architecture", "contracts", "specs"],
    },
    {
      id: "coder",
      name: "Feature Engineer",
      description:
        "Implements production features strictly within assigned file ownership boundaries and defined interface contracts.",
      permissions: ["read", "write", "execute"],
      skills: assignEligibleSkills(
        [
          "api-designer",
          "db-migration-guardian",
          "devops-ci-architect",
          "refactoring-surgeon",
          "perf-optimizer",
          "docs-maintainer",
        ],
        ["read", "write", "execute"],
      ),
      focus: ["implementation", "refactoring", "performance"],
    },
    {
      id: "reviewer",
      name: "Code & Security Reviewer",
      description:
        "Performs read-only audits for correctness, security hygiene, rule compliance, and architectural integrity.",
      permissions: ["read"],
      skills: assignEligibleSkills(["security-auditor", "pr-reviewer", "a11y-auditor"], ["read"]),
      focus: ["review", "security", "compliance"],
    },
    {
      id: "tester",
      name: "Quality & Test Engineer",
      description:
        "Authors deterministic unit and integration tests and validates all quality gates and regression suites.",
      permissions: ["read", "write", "execute"],
      skills: assignEligibleSkills(
        ["test-architect", "perf-optimizer"],
        ["read", "write", "execute"],
      ),
      focus: ["testing", "coverage", "verification"],
    },
  ];
}

function buildLanguageGuidance(language: string, framework?: string): string[] {
  const normalized = language.trim().toLowerCase();
  const stackLabel = framework ? `${language} (${framework})` : language;

  if (normalized.includes("typescript")) {
    return [
      `- Keep ${stackLabel} types explicit at module boundaries and avoid unchecked unsafe casts.`,
      "- Validate external inputs, configuration files, and API payloads at trust boundaries using schemas.",
      "- Handle async rejections and I/O errors explicitly with contextual error messages.",
    ];
  }
  if (normalized.includes("python")) {
    return [
      `- Use explicit type annotations and structured docstrings across ${stackLabel} modules.`,
      "- Validate external data at boundaries and isolate side effects behind clear service interfaces.",
      "- Raise domain-specific exceptions rather than silently swallowing errors.",
    ];
  }
  if (normalized.includes("go")) {
    return [
      `- Propagate and wrap errors with context across ${stackLabel} packages rather than ignoring return values.`,
      "- Keep package interfaces small, cohesive, and decoupled from transport details.",
      "- Respect context cancellation and timeouts on all network and I/O operations.",
    ];
  }
  if (normalized.includes("rust")) {
    return [
      `- Prefer explicit Result propagation and clear error enums across ${stackLabel} crates.`,
      "- Avoid panicking unwraps in production code paths; handle edge cases explicitly.",
      "- Keep ownership boundaries clean and document any safety invariants.",
    ];
  }

  return [
    `- Keep ${stackLabel} modules cohesive with clear interfaces and minimal cross-module coupling.`,
    "- Validate untrusted inputs at boundaries and surface actionable error messages.",
    "- Keep runtime behavior deterministic and avoid hidden global mutable state.",
  ];
}

export function generateStarterRulesMarkdown(params: {
  projectName: string;
  language: string;
  framework?: string;
  rulesBody?: string;
  tags?: string[];
}): string {
  const tags = [
    params.language
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "general",
    "engineering-standards",
  ];
  if (params.framework) {
    const fwTag = params.framework
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "");
    if (fwTag.length > 0 && !tags.includes(fwTag)) {
      tags.push(fwTag);
    }
  }
  for (const extraTag of params.tags ?? []) {
    const normalizedTag = extraTag.trim().toLowerCase();
    if (normalizedTag.length > 0 && !tags.includes(normalizedTag)) {
      tags.push(normalizedTag);
    }
  }

  const frontmatter = stringifyYaml({
    id: "project-rules",
    title: `${params.projectName} Engineering Rules`,
    version: "1.0.0",
    description: `Core engineering standards, security hygiene, and multi-agent workflow rules for ${params.projectName}.`,
    globs: ["**/*"],
    alwaysApply: true,
    tags,
    permissions: ["read", "write", "execute"],
  }).trimEnd();

  if (params.rulesBody && params.rulesBody.trim().length > 0) {
    return `---\n${frontmatter}\n---\n\n${params.rulesBody.trim()}\n`;
  }

  const stackSummary = params.framework
    ? `${params.language} / ${params.framework}`
    : params.language;
  const languageLines = buildLanguageGuidance(params.language, params.framework);

  const body = [
    `# ${params.projectName} — Engineering Rules`,
    "",
    `> Primary stack: **${stackSummary}**`,
    "",
    "## Architecture & Code Quality",
    "",
    ...languageLines,
    "- Keep functions focused, readable, and backed by automated tests for critical logic and edge cases.",
    "- Never leave placeholder stubs, unimplemented branches, or hardcoded secrets in source files.",
    "",
    "## Multi-Agent Coordination",
    "",
    "- Respect assigned file ownership boundaries; do not modify files owned by another active agent.",
    "- Keep reviewers strictly read-only so audits remain independent from implementation changes.",
    "- Re-run `swarm-forge sync` and `swarm-forge doctor` whenever `rules.md`, skills, or `swarm.config.yaml` change.",
    "",
    "## Security & Reliability",
    "",
    "- Never commit credentials, API keys, tokens, or private certificates into the repository.",
    "- Sanitize filesystem paths and external parameters before performing disk, process, or network operations.",
    "- Verify changes with type checks, linting, and automated tests before marking tasks complete.",
    "",
  ].join("\n");

  return `---\n${frontmatter}\n---\n\n${body}`;
}

export async function listRegistryPresets(): Promise<void> {
  const { index } = await loadLocalRegistryIndex();
  if (index.presets.length === 0) {
    logInfo("No stack presets are currently registered in the local registry.");
    return;
  }

  const rows = index.presets.map((preset) => [
    pc.bold(pc.cyan(preset.id)),
    preset.name,
    preset.framework ? `${preset.language} (${preset.framework})` : preset.language,
    preset.skills.join(", ") || "none",
    preset.description,
  ]);

  console.log(
    pc.bold(`Stack Presets Registry (v${index.schemaVersion}, updated ${index.updatedAt})`),
  );
  console.log("");
  console.log(formatTable(["ID", "Name", "Stack", "Skills", "Description"], rows));
}

export async function runInitCommand(options: InitCommandOptions = {}): Promise<void> {
  if (options.listPresets) {
    try {
      await listRegistryPresets();
      process.exitCode = 0;
    } catch (err) {
      logError(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
    return;
  }

  const rootDir = path.resolve(options.dir ?? process.cwd());
  const configPath = path.join(rootDir, "swarm.config.yaml");
  const isNonInteractive = Boolean(options.yes);

  let registryData: Awaited<ReturnType<typeof loadLocalRegistryIndex>>;
  try {
    registryData = await loadLocalRegistryIndex();
  } catch (err) {
    logError(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
    return;
  }

  let loadedPreset: LoadedLocalPreset | undefined;
  if (options.preset !== undefined) {
    try {
      loadedPreset = await loadLocalPreset(options.preset);
    } catch (err) {
      logError(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
      return;
    }
  }

  if (!isNonInteractive) {
    printBanner("swarm-forge", "Initialize AI engineering workspace");
  }

  if (existsSync(configPath) && !options.force) {
    if (isNonInteractive) {
      logError(
        `Configuration already exists at '${configPath}'. Pass --force to overwrite existing files.`,
      );
      process.exitCode = 1;
      return;
    }

    const overwrite = await clack.confirm({
      message: "swarm.config.yaml already exists. Overwrite existing configuration?",
      initialValue: false,
    });
    if (clack.isCancel(overwrite) || !overwrite) {
      clack.cancel("Initialization cancelled.");
      process.exitCode = 0;
      return;
    }
  }

  let projectName: string;
  let language: string;
  let framework: string | undefined;
  let targets: IdeTarget[];
  let selectedSkills: string[];
  let shouldRunSync: boolean;
  let budget: TokenBudgetConfig | undefined;
  let presetRulesBody: string | undefined;
  let presetTags: string[] | undefined;

  try {
    if (isNonInteractive) {
      projectName = sanitizeProjectName(options.name ?? path.basename(rootDir));
      language = options.language?.trim() || loadedPreset?.preset.language || "TypeScript";
      framework = options.framework?.trim()
        ? options.framework.trim()
        : loadedPreset?.preset.framework;
      targets =
        parseTargetsOption(options.targets) ??
        (loadedPreset ? [...loadedPreset.preset.targets] : [...IDE_TARGETS]);

      if (options.skills !== undefined) {
        selectedSkills = parseSkillsOption(options.skills, registryData.index);
      } else if (loadedPreset) {
        const presetSkillList =
          loadedPreset.preset.skills.length > 0 ? loadedPreset.preset.skills.join(",") : "none";
        selectedSkills = parseSkillsOption(presetSkillList, registryData.index);
      } else {
        selectedSkills = parseSkillsOption(undefined, registryData.index);
      }

      budget = loadedPreset?.preset.budget;
      presetRulesBody = loadedPreset?.preset.rulesBody;
      presetTags = loadedPreset?.preset.tags;
      shouldRunSync = true;
    } else {
      if (!loadedPreset && registryData.index.presets.length > 0) {
        const chosenPreset = await clack.select<string>({
          message: "Select a starter stack preset (optional)",
          options: [
            {
              value: "",
              label: "Custom setup (no preset)",
              hint: "Configure language, targets, and skills manually",
            },
            ...registryData.index.presets.map((entry) => ({
              value: entry.id,
              label: `${entry.id} — ${entry.name}`,
              hint: `${entry.language}${entry.framework ? ` / ${entry.framework}` : ""}`,
            })),
          ],
          initialValue: "",
        });
        if (clack.isCancel(chosenPreset)) {
          clack.cancel("Initialization cancelled.");
          process.exitCode = 0;
          return;
        }
        if (chosenPreset.length > 0) {
          loadedPreset = await loadLocalPreset(chosenPreset);
        }
      }

      const defaultName = sanitizeProjectName(options.name ?? path.basename(rootDir));
      const nameAnswer = await clack.text({
        message: "Project name",
        placeholder: defaultName,
        defaultValue: defaultName,
        validate: (value) =>
          !value || value.trim().length === 0 ? "Project name is required." : undefined,
      });
      if (clack.isCancel(nameAnswer)) {
        clack.cancel("Initialization cancelled.");
        process.exitCode = 0;
        return;
      }
      projectName = sanitizeProjectName(nameAnswer);

      const defaultLanguage =
        options.language?.trim() || loadedPreset?.preset.language || "TypeScript";
      const languageAnswer = await clack.text({
        message: "Primary programming language",
        placeholder: defaultLanguage,
        defaultValue: defaultLanguage,
        validate: (value) =>
          !value || value.trim().length === 0 ? "Language is required." : undefined,
      });
      if (clack.isCancel(languageAnswer)) {
        clack.cancel("Initialization cancelled.");
        process.exitCode = 0;
        return;
      }
      language = languageAnswer.trim();

      const defaultFramework = options.framework?.trim() ?? loadedPreset?.preset.framework ?? "";
      const frameworkAnswer = await clack.text({
        message: "Framework or runtime (optional)",
        placeholder: defaultFramework || "e.g. Next.js, FastAPI, Node.js",
        defaultValue: defaultFramework,
      });
      if (clack.isCancel(frameworkAnswer)) {
        clack.cancel("Initialization cancelled.");
        process.exitCode = 0;
        return;
      }
      framework = frameworkAnswer.trim() ? frameworkAnswer.trim() : undefined;

      const defaultTargets =
        parseTargetsOption(options.targets) ??
        (loadedPreset ? [...loadedPreset.preset.targets] : ["antigravity", "cursor", "claude"]);
      const targetsAnswer = await clack.multiselect<IdeTarget>({
        message: "Select target AI IDEs to generate configurations for",
        options: IDE_TARGETS.map((target) => ({
          value: target,
          label: target,
        })),
        initialValues: defaultTargets,
        required: true,
      });
      if (clack.isCancel(targetsAnswer)) {
        clack.cancel("Initialization cancelled.");
        process.exitCode = 0;
        return;
      }
      targets = targetsAnswer;

      const skillInitial =
        options.skills !== undefined
          ? parseSkillsOption(options.skills, registryData.index)
          : loadedPreset
            ? parseSkillsOption(
                loadedPreset.preset.skills.length > 0
                  ? loadedPreset.preset.skills.join(",")
                  : "none",
                registryData.index,
              )
            : parseSkillsOption(undefined, registryData.index);

      const skillsAnswer = await clack.multiselect<string>({
        message: "Select starter community skills to install",
        options: registryData.index.skills.map((skill) => ({
          value: skill.name,
          label: skill.name,
          hint: skill.description,
        })),
        initialValues: skillInitial,
        required: false,
      });
      if (clack.isCancel(skillsAnswer)) {
        clack.cancel("Initialization cancelled.");
        process.exitCode = 0;
        return;
      }
      selectedSkills = skillsAnswer;

      const syncConfirm = await clack.confirm({
        message: "Run initial IDE sync right now?",
        initialValue: true,
      });
      if (clack.isCancel(syncConfirm)) {
        clack.cancel("Initialization cancelled.");
        process.exitCode = 0;
        return;
      }
      shouldRunSync = syncConfirm;

      budget = loadedPreset?.preset.budget;
      presetRulesBody = loadedPreset?.preset.rulesBody;
      presetTags = loadedPreset?.preset.tags;
    }
  } catch (err) {
    logError(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
    return;
  }

  try {
    await mkdir(rootDir, { recursive: true });
    const skillsDirPath = path.join(rootDir, "skills");
    await mkdir(skillsDirPath, { recursive: true });

    if (loadedPreset) {
      logInfo(`Applying preset ${pc.bold(loadedPreset.preset.id)} (${loadedPreset.preset.name})`);
    }

    const agents = buildDefaultAgents(selectedSkills, registryData.index);
    const config: SwarmConfig = {
      version: "1.0",
      project: {
        name: projectName,
        language,
        ...(framework ? { framework } : {}),
      },
      rulesFile: "rules.md",
      skillsDir: "skills",
      targets,
      skills: selectedSkills,
      agents,
      ...(budget ? { budget } : {}),
    };

    const configYaml = serializeSwarmConfig(config);
    await writeFile(configPath, configYaml, "utf8");
    logSuccess(`Created ${pc.bold("swarm.config.yaml")}`);

    const rulesPath = path.join(rootDir, config.rulesFile);
    if (!existsSync(rulesPath) || options.force) {
      const starterRules = generateStarterRulesMarkdown({
        projectName,
        language,
        framework,
        rulesBody: presetRulesBody,
        tags: presetTags,
      });
      await writeFile(rulesPath, starterRules, "utf8");
      logSuccess(`Created ${pc.bold(config.rulesFile)}`);
    } else {
      logInfo(`Preserved existing ${pc.bold(config.rulesFile)} (use --force to overwrite).`);
    }

    for (const skillName of selectedSkills) {
      const destSkillPath = path.join(skillsDirPath, `${skillName}.md`);
      if (!existsSync(destSkillPath) || options.force) {
        const loadedSkill = await loadLocalSkill(skillName);
        await writeFile(destSkillPath, loadedSkill.raw, "utf8");
        logSuccess(`Installed skill ${pc.bold(skillName)} -> skills/${skillName}.md`);
      } else {
        logInfo(`Preserved existing skills/${skillName}.md`);
      }
    }

    if (shouldRunSync) {
      const summary = await executeSync({ dir: rootDir });
      printSyncSummary(summary);
    }

    if (!isNonInteractive) {
      printOutro("Workspace initialized! Run 'swarm-forge doctor' anytime to verify health.");
    }
    process.exitCode = 0;
  } catch (err) {
    logError(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}

export function registerInitCommand(program: Command): void {
  program
    .command("init")
    .description("Initialize swarm.config.yaml, starter rules.md, and community skills")
    .option("-d, --dir <path>", "Target project directory", process.cwd())
    .option("-y, --yes", "Run non-interactively with defaults or provided flags", false)
    .option("-n, --name <name>", "Project name")
    .option("-l, --language <language>", "Primary programming language")
    .option("-f, --framework <framework>", "Framework or runtime name")
    .option("-t, --targets <targets>", `Comma-separated IDE targets (${IDE_TARGETS.join(", ")})`)
    .option("-s, --skills <skills>", "Comma-separated starter skill names (or 'none')")
    .option("-p, --preset <id>", "Apply a built-in stack preset from the registry")
    .option("--list-presets", "List available stack presets in the built-in registry", false)
    .option("--force", "Overwrite existing configuration, rules, and skill files", false)
    .action(async (options: InitCommandOptions) => {
      await runInitCommand(options);
    });
}
