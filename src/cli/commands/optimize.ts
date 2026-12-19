import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Command } from "commander";
import pc from "picocolors";
import { type IdeTarget, loadWorkspace } from "../../core/index.js";
import { type OptimizationStats, optimizeRulesMarkdown } from "../../core/optimizer.js";
import { formatTable, formatUnifiedDiff, logError, logInfo, logSuccess } from "../utils/ui.js";
import { type SyncSummary, executeSync } from "./sync.js";

export interface OptimizeCommandOptions {
  dir?: string;
  apply?: boolean;
  dryRun?: boolean;
  json?: boolean;
  sync?: boolean;
}

export interface OptimizeJsonReport {
  rootDir: string;
  rulesFile: string;
  applied: boolean;
  dryRun: boolean;
  changed: boolean;
  stats: OptimizationStats;
  diff: {
    additions: number;
    deletions: number;
    hunks: ReturnType<typeof optimizeRulesMarkdown>["diff"]["hunks"];
  };
  sync?: SyncSummary;
}

function formatDelta(before: number, after: number, suffix = ""): string {
  const delta = after - before;
  if (delta === 0) {
    return pc.dim(`0${suffix}`);
  }
  if (delta < 0) {
    return pc.green(`${delta}${suffix}`);
  }
  return pc.yellow(`+${delta}${suffix}`);
}

export async function runOptimizeCommand(options: OptimizeCommandOptions = {}): Promise<void> {
  const rootDir = path.resolve(options.dir ?? process.cwd());
  const jsonOutput = Boolean(options.json);
  const shouldApply = Boolean(options.apply) && !options.dryRun;

  try {
    const workspace = await loadWorkspace(rootDir);
    const rulesPath = path.resolve(workspace.rootDir, workspace.config.rulesFile);
    const rawRules = await readFile(rulesPath, "utf8");
    const result = optimizeRulesMarkdown(rawRules);

    let applied = false;
    let syncSummary: SyncSummary | undefined;

    if (shouldApply && result.changed) {
      await writeFile(rulesPath, result.optimized, "utf8");
      applied = true;
    }

    if (shouldApply && options.sync) {
      syncSummary = await executeSync({ dir: workspace.rootDir });
    }

    if (jsonOutput) {
      const report: OptimizeJsonReport = {
        rootDir: workspace.rootDir,
        rulesFile: workspace.config.rulesFile,
        applied,
        dryRun: !shouldApply,
        changed: result.changed,
        stats: result.stats,
        diff: result.diff,
        ...(syncSummary ? { sync: syncSummary } : {}),
      };
      console.log(JSON.stringify(report, null, 2));
      process.exitCode = 0;
      return;
    }

    const { stats } = result;
    console.log(pc.bold(pc.cyan("swarm-forge optimize")));
    console.log(
      formatTable(
        ["Metric", "Before", "After", "Delta"],
        [
          [
            "Tokens",
            String(stats.originalTokens),
            String(stats.optimizedTokens),
            formatDelta(
              stats.originalTokens,
              stats.optimizedTokens,
              stats.savedPercent !== 0
                ? ` (${stats.savedPercent > 0 ? "-" : "+"}${Math.abs(stats.savedPercent)}%)`
                : "",
            ),
          ],
          [
            "Lines",
            String(stats.originalLines),
            String(stats.optimizedLines),
            formatDelta(stats.originalLines, stats.optimizedLines),
          ],
          [
            "Bytes",
            String(stats.originalBytes),
            String(stats.optimizedBytes),
            formatDelta(stats.originalBytes, stats.optimizedBytes),
          ],
        ],
      ),
    );
    console.log("");

    if (!result.changed) {
      logSuccess(`${workspace.config.rulesFile} is already optimized (no changes needed).`);
      if (syncSummary) {
        logInfo(
          `Synced IDE targets (Created: ${syncSummary.createdCount}, Updated: ${syncSummary.updatedCount}, Unchanged: ${syncSummary.unchangedCount}).`,
        );
      }
      process.exitCode = 0;
      return;
    }

    const cleanupDetails: string[] = [];
    if (stats.duplicateLinesRemoved > 0) {
      cleanupDetails.push(`Duplicates removed: ${stats.duplicateLinesRemoved}`);
    }
    if (stats.blankLinesCollapsed > 0) {
      cleanupDetails.push(`Blank lines collapsed: ${stats.blankLinesCollapsed}`);
    }
    if (stats.trailingWhitespaceTrimmed > 0) {
      cleanupDetails.push(`Trailing whitespace trimmed: ${stats.trailingWhitespaceTrimmed}`);
    }
    if (stats.fillerPhrasesTrimmed > 0) {
      cleanupDetails.push(`Filler phrases trimmed: ${stats.fillerPhrasesTrimmed}`);
    }
    if (cleanupDetails.length > 0) {
      console.log(`  ${pc.dim(cleanupDetails.join(" | "))}`);
      console.log("");
    }

    console.log(
      formatUnifiedDiff({
        target: "rules" as IdeTarget,
        relativePath: workspace.config.rulesFile,
        status: "modified",
        additions: result.diff.additions,
        deletions: result.diff.deletions,
        hunks: result.diff.hunks,
      }),
    );
    console.log("");

    if (applied) {
      logSuccess(
        `Optimized ${workspace.config.rulesFile} (saved ${stats.savedTokens} tokens / ${stats.savedPercent}%).`,
      );
      if (syncSummary) {
        logInfo(
          `Synced IDE targets (Created: ${syncSummary.createdCount}, Updated: ${syncSummary.updatedCount}, Unchanged: ${syncSummary.unchangedCount}).`,
        );
      }
    } else {
      logInfo(
        "Preview only — no files were modified. Re-run with --apply to write optimized rules.",
      );
    }

    process.exitCode = 0;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (jsonOutput) {
      console.log(JSON.stringify({ ok: false, rootDir, error: message }, null, 2));
    } else {
      logError(message);
    }
    process.exitCode = 1;
  }
}

export function registerOptimizeCommand(program: Command): void {
  program
    .command("optimize")
    .description("Optimize rules.md deterministically to reduce token usage (preview by default)")
    .option("-d, --dir <path>", "Workspace root directory", process.cwd())
    .option("--apply", "Write optimized rules back to disk", false)
    .option("--dry-run", "Force preview mode without modifying any files", false)
    .option("--json", "Output structured JSON optimization report", false)
    .option("--sync", "Re-sync IDE target files after applying optimizations", false)
    .action(async (options: OptimizeCommandOptions) => {
      await runOptimizeCommand(options);
    });
}
