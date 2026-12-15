import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Command } from "commander";
import pc from "picocolors";
import {
  type SkillDocument,
  parseSkillFile,
  parseSwarmConfig,
  scanContentSecurity,
  serializeSwarmConfig,
  summarizeSecurityFindings,
} from "../../core/index.js";
import {
  fetchRemoteSkillByName,
  fetchSkillFromUrl,
  loadLocalRegistryIndex,
  loadLocalSkill,
} from "../utils/registry.js";
import { formatTable, logError, logInfo, logSuccess, logWarn } from "../utils/ui.js";
import { formatSecurityFinding } from "./audit.js";
import { executeSync, printSyncSummary } from "./sync.js";

export interface AddCommandOptions {
  dir?: string;
  url?: string;
  list?: boolean;
  force?: boolean;
  sync?: boolean;
  allowUnsafe?: boolean;
}

function isEnoent(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: string }).code === "ENOENT"
  );
}

export async function listRegistrySkills(): Promise<void> {
  const { index } = await loadLocalRegistryIndex();
  const rows = index.skills.map((skill) => [
    pc.bold(pc.cyan(skill.name)),
    skill.version,
    skill.permissions.join(", "),
    skill.tags.join(", "),
    skill.description,
  ]);

  console.log(
    pc.bold(`Community Skills Registry (v${index.schemaVersion}, updated ${index.updatedAt})`),
  );
  console.log("");
  console.log(formatTable(["Name", "Version", "Permissions", "Tags", "Description"], rows));
}

export async function runAddCommand(
  skillNameArg: string | undefined,
  options: AddCommandOptions = {},
): Promise<void> {
  if (options.list) {
    try {
      await listRegistrySkills();
      process.exitCode = 0;
    } catch (err) {
      logError(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    }
    return;
  }

  const requestedName = skillNameArg?.trim();
  if (!requestedName && !options.url) {
    logError("Specify a skill name (e.g., 'swarm-forge add security-auditor') or pass --list.");
    process.exitCode = 1;
    return;
  }

  const rootDir = path.resolve(options.dir ?? process.cwd());
  const configPath = path.join(rootDir, "swarm.config.yaml");

  let rawConfig: string;
  try {
    rawConfig = await readFile(configPath, "utf8");
  } catch (err) {
    if (isEnoent(err)) {
      logError(`No 'swarm.config.yaml' found in '${rootDir}'. Run 'swarm-forge init' first.`);
      process.exitCode = 1;
      return;
    }
    logError(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
    return;
  }

  try {
    const config = parseSwarmConfig(rawConfig);
    let rawSkill: string;
    let parsedSkill: SkillDocument;
    let sourceLabel: string;

    if (options.url) {
      const fetched = await fetchSkillFromUrl(options.url);
      rawSkill = fetched.raw;
      parsedSkill = fetched.skill;
      sourceLabel = fetched.sourceUrl;

      if (requestedName && parsedSkill.frontmatter.name !== requestedName) {
        throw new Error(
          `Requested skill name '${requestedName}' does not match frontmatter name '${parsedSkill.frontmatter.name}'.`,
        );
      }
    } else if (requestedName) {
      const { index } = await loadLocalRegistryIndex();
      const localMatch = index.skills.find((entry) => entry.name === requestedName);

      if (localMatch) {
        const loaded = await loadLocalSkill(requestedName);
        rawSkill = loaded.raw;
        parsedSkill = loaded.skill;
        sourceLabel = "local registry";
      } else if (config.registry?.remoteBaseUrl) {
        const fetched = await fetchRemoteSkillByName(requestedName, config.registry.remoteBaseUrl);
        rawSkill = fetched.raw;
        parsedSkill = fetched.skill;
        sourceLabel = fetched.sourceUrl;
      } else {
        const available = index.skills.map((entry) => entry.name).join(", ");
        throw new Error(
          `Skill '${requestedName}' was not found in local registry and no registry.remoteBaseUrl is configured. Available skills: ${available}`,
        );
      }
    } else {
      throw new Error("A skill name or --url is required.");
    }

    const validatedSkill = parseSkillFile(rawSkill, sourceLabel);
    const resolvedName = validatedSkill.frontmatter.name;
    const skillsDirPath = path.resolve(rootDir, config.skillsDir);
    const destPath = path.join(skillsDirPath, `${resolvedName}.md`);

    const relDest = path.relative(skillsDirPath, destPath);
    if (relDest.startsWith("..") || path.isAbsolute(relDest)) {
      throw new Error(`Invalid resolved skill destination path for '${resolvedName}'.`);
    }

    const securityFindings = scanContentSecurity(rawSkill, sourceLabel);
    const securityReport = summarizeSecurityFindings([sourceLabel], securityFindings, {
      failOn: "high",
    });

    if (!securityReport.safe) {
      if (!options.allowUnsafe) {
        logError(
          `Security check blocked installing skill '${resolvedName}' from ${sourceLabel} (${securityReport.summary.critical} critical, ${securityReport.summary.high} high, ${securityReport.summary.total} total finding(s)).`,
        );
        for (const finding of securityReport.findings) {
          console.error(formatSecurityFinding(finding));
        }
        logError(
          "Installation aborted; no files were written and swarm.config.yaml was not modified. Pass --allow-unsafe ONLY after explicitly auditing these findings.",
        );
        process.exitCode = 1;
        return;
      }

      logWarn(
        `Bypassing security gate for '${resolvedName}' via --allow-unsafe (${securityReport.summary.critical} critical, ${securityReport.summary.high} high, ${securityReport.summary.total} total finding(s)).`,
      );
      for (const finding of securityReport.findings) {
        console.warn(formatSecurityFinding(finding));
      }
    }

    if (existsSync(destPath) && !options.force) {
      logError(
        `Skill file '${path.relative(rootDir, destPath)}' already exists. Pass --force to overwrite.`,
      );
      process.exitCode = 1;
      return;
    }

    await mkdir(skillsDirPath, { recursive: true });
    await writeFile(destPath, rawSkill, "utf8");
    logSuccess(
      `Installed skill ${pc.bold(resolvedName)} (v${validatedSkill.frontmatter.version}) from ${sourceLabel} -> ${path.relative(rootDir, destPath)}`,
    );

    if (!config.skills.includes(resolvedName)) {
      const updatedConfig = {
        ...config,
        skills: [...config.skills, resolvedName],
      };
      await writeFile(configPath, serializeSwarmConfig(updatedConfig), "utf8");
      logInfo(`Added '${resolvedName}' to swarm.config.yaml`);
    }

    if (options.sync !== false) {
      const summary = await executeSync({ dir: rootDir });
      printSyncSummary(summary);
    }

    process.exitCode = 0;
  } catch (err) {
    logError(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}

export function registerAddCommand(program: Command): void {
  program
    .command("add")
    .description("Add a community skill from the built-in registry or a remote URL")
    .argument("[skill-name]", "Skill name from the registry")
    .option("-d, --dir <path>", "Workspace root directory", process.cwd())
    .option("-u, --url <raw-url>", "Fetch a raw Markdown skill definition from a URL")
    .option("-l, --list", "List available skills in the built-in registry", false)
    .option("--force", "Overwrite an existing skill file", false)
    .option("--no-sync", "Skip automatic IDE sync after installing the skill")
    .option(
      "--allow-unsafe",
      "Allow installing a skill even if high or critical security findings are detected (use only if explicitly audited)",
      false,
    )
    .action(async (skillName: string | undefined, options: AddCommandOptions) => {
      await runAddCommand(skillName, options);
    });
}
