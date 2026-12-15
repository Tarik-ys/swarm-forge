import { existsSync } from "node:fs";
import { readFile, readdir, rm, rmdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Command } from "commander";
import pc from "picocolors";
import { parseSwarmConfig, serializeSwarmConfig } from "../../core/index.js";
import { logError, logInfo, logSuccess } from "../utils/ui.js";
import { executeSync, printSyncSummary } from "./sync.js";

export interface RemoveCommandOptions {
  dir?: string;
  keepFile?: boolean;
  sync?: boolean;
}

function isEnoent(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: string }).code === "ENOENT"
  );
}

function validateSkillName(skillName: string): string {
  const trimmed = skillName.trim();
  if (!trimmed || !/^[a-z0-9-]+$/.test(trimmed)) {
    throw new Error(
      `Invalid skill name '${skillName}'. Skill names must be lowercase kebab-case (a-z, 0-9, -).`,
    );
  }
  return trimmed;
}

function resolveInsideDir(baseDir: string, ...segments: string[]): string {
  const resolved = path.resolve(baseDir, ...segments);
  const rel = path.relative(baseDir, resolved);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Refusing path outside skills directory: '${segments.join("/")}'.`);
  }
  return resolved;
}

export async function runRemoveCommand(
  skillNameArg: string,
  options: RemoveCommandOptions = {},
): Promise<void> {
  let skillName: string;
  try {
    skillName = validateSkillName(skillNameArg);
  } catch (err) {
    logError(err instanceof Error ? err.message : String(err));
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
    const skillsDirPath = path.resolve(rootDir, config.skillsDir);
    const flatSkillPath = resolveInsideDir(skillsDirPath, `${skillName}.md`);
    const nestedSkillDir = resolveInsideDir(skillsDirPath, skillName);
    const nestedSkillPath = resolveInsideDir(nestedSkillDir, "SKILL.md");

    const inConfigSkills = config.skills.includes(skillName);
    const inAgentSkills = config.agents.some((agent) => agent.skills.includes(skillName));
    const hasFlatFile = existsSync(flatSkillPath);
    const hasNestedFile = existsSync(nestedSkillPath);

    if (!inConfigSkills && !inAgentSkills && !hasFlatFile && !hasNestedFile) {
      logError(
        `Skill '${skillName}' is not configured in swarm.config.yaml and no local skill file exists in '${config.skillsDir}'.`,
      );
      process.exitCode = 1;
      return;
    }

    if (inConfigSkills || inAgentSkills) {
      const updatedConfig = {
        ...config,
        skills: config.skills.filter((name) => name !== skillName),
        agents: config.agents.map((agent) => ({
          ...agent,
          skills: agent.skills.filter((name) => name !== skillName),
        })),
      };
      await writeFile(configPath, serializeSwarmConfig(updatedConfig), "utf8");
      logSuccess(`Removed ${pc.bold(skillName)} from swarm.config.yaml`);
    }

    if (options.keepFile) {
      if (hasFlatFile || hasNestedFile) {
        logInfo(`Kept local skill file for '${skillName}' (--keep-file).`);
      }
    } else {
      if (hasFlatFile) {
        await rm(flatSkillPath, { force: true });
        logSuccess(`Deleted ${path.relative(rootDir, flatSkillPath)}`);
      }
      if (hasNestedFile) {
        await rm(nestedSkillPath, { force: true });
        logSuccess(`Deleted ${path.relative(rootDir, nestedSkillPath)}`);
        try {
          const remaining = await readdir(nestedSkillDir);
          if (remaining.length === 0) {
            await rmdir(nestedSkillDir);
          }
        } catch {
          // Ignore directory cleanup failures if files remain.
        }
      }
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

export function registerRemoveCommand(program: Command): void {
  program
    .command("remove")
    .description("Remove an installed skill from swarm.config.yaml, skills directory, and IDE sync")
    .argument("<skill-name>", "Skill name to remove")
    .option("-d, --dir <path>", "Workspace root directory", process.cwd())
    .option("--keep-file", "Keep the skill Markdown file in the skills directory", false)
    .option("--no-sync", "Skip automatic IDE sync after removing the skill")
    .action(async (skillName: string, options: RemoveCommandOptions) => {
      await runRemoveCommand(skillName, options);
    });
}
