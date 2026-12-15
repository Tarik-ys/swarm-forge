import path from "node:path";
import type { Command } from "commander";
import pc from "picocolors";
import { IDE_TARGETS, analyzeWorkspaceTokens, loadWorkspace } from "../../core/index.js";
import {
  formatKeyValueList,
  formatStatusBadge,
  formatTable,
  logError,
  logInfo,
  logWarn,
  renderProgressBar,
} from "../utils/ui.js";
import { parseTargetsOption } from "./sync.js";

export interface StatsCommandOptions {
  dir?: string;
  target?: string;
  json?: boolean;
  budget?: string | number;
}

function parseBudgetOption(rawBudget: string | number | undefined): number | undefined {
  if (rawBudget === undefined) {
    return undefined;
  }
  const numeric = typeof rawBudget === "number" ? rawBudget : Number(rawBudget.trim());
  if (!Number.isInteger(numeric) || numeric <= 0) {
    throw new Error(`Invalid --budget value '${rawBudget}'. Expected a positive integer.`);
  }
  return numeric;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  return `${(bytes / 1024).toFixed(1)} KB`;
}

export async function runStatsCommand(options: StatsCommandOptions = {}): Promise<void> {
  const rootDir = path.resolve(options.dir ?? process.cwd());

  try {
    const targets = parseTargetsOption(options.target);
    const budgetOverride = parseBudgetOption(options.budget);
    const workspace = await loadWorkspace(rootDir);
    const report = analyzeWorkspaceTokens(
      {
        config: workspace.config,
        rules: workspace.rules,
        skills: workspace.skills,
      },
      {
        ...(targets ? { targets } : {}),
        ...(budgetOverride !== undefined ? { budgetOverride } : {}),
      },
    );

    if (options.json) {
      console.log(JSON.stringify(report, null, 2));
      process.exitCode = 0;
      return;
    }

    console.log(pc.bold(pc.cyan("swarm-forge stats")));
    console.log(
      formatKeyValueList([
        { label: "Workspace:", value: workspace.rootDir },
        {
          label: "Project:",
          value: `${workspace.config.project.name} (${workspace.config.project.language})`,
        },
        { label: "Source Tokens:", value: String(report.totalSourceTokens) },
        { label: "Heaviest Target:", value: report.heaviestTarget ?? "none" },
      ]),
    );
    console.log("");

    console.log(pc.bold("Source Breakdown:"));
    const sourceRows: string[][] = [
      [
        pc.bold(report.rules.relativePath),
        String(report.rules.tokens),
        String(report.rules.lines),
        formatBytes(report.rules.bytes),
      ],
      ...report.skills.map((skill) => [
        `skill:${skill.name}`,
        String(skill.tokens),
        String(skill.lines),
        formatBytes(skill.bytes),
      ]),
    ];
    console.log(formatTable(["Source", "Tokens", "Lines", "Size"], sourceRows));
    console.log("");

    console.log(pc.bold("Target Token Budgets:"));
    const targetRows = report.targets.map((targetReport) => {
      const badge =
        targetReport.status === "ok"
          ? formatStatusBadge("ok")
          : targetReport.status === "warning"
            ? formatStatusBadge("warn")
            : formatStatusBadge("error");
      const progress = `${renderProgressBar(targetReport.usagePercent, 18)} ${Math.round(targetReport.usagePercent)}%`;

      return [
        pc.bold(pc.cyan(targetReport.target)),
        String(targetReport.files.length),
        String(targetReport.totalLines),
        formatBytes(targetReport.totalBytes),
        String(targetReport.totalTokens),
        String(targetReport.budgetLimit),
        progress,
        badge,
      ];
    });
    console.log(
      formatTable(
        ["Target", "Files", "Lines", "Size", "Tokens", "Budget", "Usage", "Status"],
        targetRows,
      ),
    );
    console.log("");

    if (report.exceededTargets.length > 0) {
      logWarn(`Budget exceeded for target(s): ${report.exceededTargets.join(", ")}.`);
    } else if (report.warningTargets.length > 0) {
      logInfo(`Approaching token budget for target(s): ${report.warningTargets.join(", ")}.`);
    }

    process.exitCode = 0;
  } catch (err) {
    logError(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}

export function registerStatsCommand(program: Command): void {
  program
    .command("stats")
    .description("Analyze source and per-target token usage, line counts, and budget utilization")
    .option("-d, --dir <path>", "Workspace root directory", process.cwd())
    .option("-t, --target <targets>", `Comma-separated IDE targets (${IDE_TARGETS.join(", ")})`)
    .option("--json", "Output full WorkspaceTokenReport as JSON", false)
    .option("-b, --budget <tokens>", "Override per-target token budget limit")
    .action(async (options: StatsCommandOptions) => {
      await runStatsCommand(options);
    });
}
