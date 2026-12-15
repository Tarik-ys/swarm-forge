import type { Command } from "commander";
import pc from "picocolors";
import { AGENT_PERMISSIONS, type AgentPermission } from "../../core/index.js";
import { searchLocalSkills } from "../utils/registry.js";
import { formatTable, logError, logInfo } from "../utils/ui.js";

export interface SearchCommandOptions {
  tag?: string;
  permission?: string;
  json?: boolean;
}

export async function runSearchCommand(
  query?: string,
  options: SearchCommandOptions = {},
): Promise<void> {
  try {
    let permission: AgentPermission | undefined;
    if (options.permission !== undefined) {
      const normalizedPerm = options.permission.trim().toLowerCase();
      if (!AGENT_PERMISSIONS.includes(normalizedPerm as AgentPermission)) {
        throw new Error(
          `Invalid permission '${options.permission}'. Supported permissions: ${AGENT_PERMISSIONS.join(", ")}`,
        );
      }
      permission = normalizedPerm as AgentPermission;
    }

    const results = await searchLocalSkills(query, {
      tag: options.tag,
      permission,
    });

    if (options.json) {
      console.log(JSON.stringify(results, null, 2));
      process.exitCode = 0;
      return;
    }

    if (results.length === 0) {
      logInfo("No matching skills found in the local registry.");
      process.exitCode = 0;
      return;
    }

    const rows = results.map((skill) => [
      pc.bold(pc.cyan(skill.name)),
      skill.version,
      skill.permissions.join(", "),
      skill.tags.join(", "),
      skill.description,
    ]);

    console.log(pc.bold(`Found ${results.length} matching skill(s) in registry:`));
    console.log("");
    console.log(formatTable(["Name", "Version", "Permissions", "Tags", "Description"], rows));
    process.exitCode = 0;
  } catch (err) {
    logError(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}

export function registerSearchCommand(program: Command): void {
  program
    .command("search")
    .description("Search built-in community skills by keyword, tag, or permission")
    .argument("[query]", "Search keyword matching skill name, tags, or description")
    .option("-t, --tag <tag>", "Filter skills by exact tag")
    .option(
      "-p, --permission <perm>",
      `Filter skills requiring permission (${AGENT_PERMISSIONS.join(", ")})`,
    )
    .option("--json", "Output matching registry entries as JSON", false)
    .action(async (query: string | undefined, options: SearchCommandOptions) => {
      await runSearchCommand(query, options);
    });
}
