import path from "node:path";
import type { Command } from "commander";
import pc from "picocolors";
import { IDE_TARGETS, diffWorkspaceTargets, loadWorkspace } from "../../core/index.js";
import {
  formatStatusBadge,
  formatTable,
  formatUnifiedDiff,
  logError,
  logInfo,
  logSuccess,
} from "../utils/ui.js";
import { parseTargetsOption } from "./sync.js";

export interface DiffCommandOptions {
  dir?: string;
  target?: string;
  stat?: boolean;
  exitCode?: boolean;
}

export async function runDiffCommand(options: DiffCommandOptions = {}): Promise<void> {
  const rootDir = path.resolve(options.dir ?? process.cwd());

  try {
    const targets = parseTargetsOption(options.target);
    const workspace = await loadWorkspace(rootDir);
    const diffs = await diffWorkspaceTargets(workspace, targets);
    const changed = diffs.filter((item) => item.status === "created" || item.status === "modified");
    const totalAdditions = changed.reduce((sum, item) => sum + item.additions, 0);
    const totalDeletions = changed.reduce((sum, item) => sum + item.deletions, 0);

    if (options.stat) {
      const rows = diffs.map((item) => {
        const badge =
          item.status === "created"
            ? formatStatusBadge("created")
            : item.status === "modified"
              ? formatStatusBadge("updated")
              : formatStatusBadge("unchanged");
        return [
          pc.cyan(item.target),
          item.relativePath,
          badge,
          pc.green(`+${item.additions}`),
          pc.red(`-${item.deletions}`),
        ];
      });

      console.log(formatTable(["Target", "File", "Status", "Insertions", "Deletions"], rows));
      console.log("");
      logInfo(
        `${changed.length} file(s) changed (${diffs.length - changed.length} unchanged), ${totalAdditions} insertion(s), ${totalDeletions} deletion(s).`,
      );
    } else if (changed.length === 0) {
      logSuccess(`All ${diffs.length} target file(s) are up to date (no diff).`);
    } else {
      for (let i = 0; i < changed.length; i += 1) {
        if (i > 0) {
          console.log("");
        }
        console.log(formatUnifiedDiff(changed[i]));
      }
      console.log("");
      logInfo(
        `${changed.length} file(s) with pending changes (${diffs.length - changed.length} unchanged), +${totalAdditions} -${totalDeletions}.`,
      );
    }

    if (options.exitCode && changed.length > 0) {
      process.exitCode = 1;
      return;
    }
    process.exitCode = 0;
  } catch (err) {
    logError(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}

export function registerDiffCommand(program: Command): void {
  program
    .command("diff")
    .description("Preview unified diffs between compiled rules/skills and target files on disk")
    .option("-d, --dir <path>", "Workspace root directory", process.cwd())
    .option("-t, --target <targets>", `Comma-separated IDE targets (${IDE_TARGETS.join(", ")})`)
    .option("--stat", "Show a compact summary table of changed files", false)
    .option("--exit-code", "Exit with status code 1 if any target file has pending changes", false)
    .action(async (options: DiffCommandOptions) => {
      await runDiffCommand(options);
    });
}
