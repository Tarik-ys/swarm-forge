import path from "node:path";
import type { Command } from "commander";
import pc from "picocolors";
import { explainFileContext } from "../../core/explain.js";
import { loadWorkspace } from "../../core/index.js";
import { formatKeyValueList, formatStatusBadge, logError, renderProgressBar } from "../utils/ui.js";

export interface ExplainCommandOptions {
  dir?: string;
  all?: boolean;
  json?: boolean;
}

function formatTokenCount(tokens: number): string {
  return `${tokens} tok`;
}

export async function runExplainCommand(
  filePath: string,
  options: ExplainCommandOptions = {},
): Promise<void> {
  const rootDir = path.resolve(options.dir ?? process.cwd());

  try {
    const workspace = await loadWorkspace(rootDir);
    const result = explainFileContext(workspace, filePath);

    if (options.json) {
      console.log(JSON.stringify(result, null, 2));
      process.exitCode = 0;
      return;
    }

    const showAll = Boolean(options.all);
    const usagePercent =
      result.totalWorkspaceTokens > 0
        ? Math.round((result.matchedTokens / result.totalWorkspaceTokens) * 1000) / 10
        : 0;

    console.log(pc.bold(pc.cyan("swarm-forge explain")));
    console.log(
      formatKeyValueList([
        { label: "File:", value: pc.bold(result.filePath) },
        {
          label: "Project:",
          value: `${workspace.config.project.name} (${workspace.config.project.language})`,
        },
        {
          label: "Skills:",
          value: `${result.matchedSkillCount} / ${result.totalSkillCount} matched`,
        },
        {
          label: "Agents:",
          value: `${result.matchedAgentCount} / ${result.totalAgentCount} matched`,
        },
      ]),
    );
    console.log("");

    console.log(pc.bold("Rule:"));
    const ruleBadge = result.rule.matched ? formatStatusBadge("ok") : formatStatusBadge("skipped");
    console.log(
      `  ${ruleBadge} ${pc.bold(result.rule.title)} ${pc.dim(`(${result.rule.id})`)}  ${pc.dim(formatTokenCount(result.rule.tokens))}`,
    );
    console.log(`    ${pc.dim(result.rule.reason)}`);
    console.log("");

    const visibleSkills = showAll ? result.skills : result.skills.filter((skill) => skill.matched);
    console.log(pc.bold("Skills:"));
    if (visibleSkills.length === 0) {
      console.log(`  ${pc.dim("No matching skills for this file.")}`);
    } else {
      for (const skill of visibleSkills) {
        const badge = skill.matched ? formatStatusBadge("ok") : formatStatusBadge("skipped");
        console.log(
          `  ${badge} ${pc.bold(skill.name)}${pc.dim(`@${skill.version}`)}  ${pc.dim(formatTokenCount(skill.tokens))}`,
        );
        console.log(`    ${pc.dim("reason:")}      ${skill.reason}`);
        console.log(`    ${pc.dim("permissions:")} ${skill.permissions.join(", ")}`);
        if (skill.triggers.length > 0) {
          console.log(`    ${pc.dim("triggers:")}    ${skill.triggers.join(", ")}`);
        }
      }
    }
    console.log("");

    const visibleAgents = showAll ? result.agents : result.agents.filter((agent) => agent.matched);
    console.log(pc.bold("Agents:"));
    if (visibleAgents.length === 0) {
      console.log(`  ${pc.dim("No matching agents for this file.")}`);
    } else {
      for (const agent of visibleAgents) {
        const badge = agent.matched ? formatStatusBadge("ok") : formatStatusBadge("skipped");
        const readOnlyTag = agent.isReadOnly ? ` ${pc.yellow("[READ-ONLY]")}` : "";
        console.log(`  ${badge} ${pc.bold(agent.name)} ${pc.dim(`(${agent.id})`)}${readOnlyTag}`);
        console.log(`    ${pc.dim("permissions:")} ${agent.permissions.join(", ")}`);
        if (agent.matchedFocus.length > 0) {
          console.log(`    ${pc.dim("matched:")}     ${agent.matchedFocus.join(", ")}`);
        } else if (agent.focus.length > 0) {
          console.log(`    ${pc.dim("focus:")}       ${agent.focus.join(", ")}`);
        }
        if (agent.skills.length > 0) {
          console.log(`    ${pc.dim("skills:")}      ${agent.skills.join(", ")}`);
        }
      }
    }
    console.log("");

    console.log(pc.bold("Context Tokens:"));
    console.log(
      `  ${renderProgressBar(usagePercent, 20)} ${pc.bold(String(result.matchedTokens))} / ${result.totalWorkspaceTokens} tokens (${usagePercent}%)`,
    );
    console.log(
      `  ${pc.dim("Saved:")} ${pc.green(`${result.savedTokens} tokens (${result.savingsPercent}%)`)} excluded from context`,
    );

    process.exitCode = 0;
  } catch (err) {
    logError(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}

export function registerExplainCommand(program: Command): void {
  program
    .command("explain <file-path>")
    .description("Inspect which rules, skills, agents, permissions, and tokens apply to a file")
    .option("-d, --dir <path>", "Workspace root directory", process.cwd())
    .option("-a, --all", "Show unmatched skills and agents as well", false)
    .option("--json", "Output full ExplainResult as JSON", false)
    .action(async (filePath: string, options: ExplainCommandOptions) => {
      await runExplainCommand(filePath, options);
    });
}
