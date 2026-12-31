import path from "node:path";
import type { Command } from "commander";
import pc from "picocolors";
import { loadWorkspace } from "../../core/index.js";
import { applyMigration, isIdeTarget, planMigration } from "../../core/migrate.js";
import { IDE_TARGETS } from "../../core/schema.js";
import { logError } from "../utils/ui.js";

export interface MigrateCommandOptions {
  from?: string;
  to?: string;
  dir?: string;
  apply?: boolean;
  json?: boolean;
}

export async function runMigrateCommand(options: MigrateCommandOptions): Promise<void> {
  try {
    const { from, to } = options;
    if (!from || !to || !isIdeTarget(from) || !isIdeTarget(to)) {
      throw new Error(`--from and --to must each be one of: ${IDE_TARGETS.join(", ")}`);
    }
    const workspace = await loadWorkspace(path.resolve(options.dir ?? process.cwd()));
    const plan = planMigration(workspace, from, to);
    const writes = options.apply ? await applyMigration(workspace, to) : undefined;

    if (options.json) {
      console.log(JSON.stringify({ ...plan, applied: writes ?? null }, null, 2));
      process.exitCode = 0;
      return;
    }
    console.log(pc.bold(pc.cyan(`swarm-forge migrate ${from} -> ${to}`)));
    console.log(`Fidelity: ${pc.bold(`${plan.fidelityScore}/100`)}`);
    console.log(
      `Files: ${plan.source.files} -> ${plan.target.files} | Tokens: ${plan.source.tokens} -> ${plan.target.tokens} (${plan.delta.tokensPercent}%) | Chars: ${plan.source.chars} -> ${plan.target.chars}`,
    );
    console.log(pc.bold("Lossy conversions:"));
    if (plan.lossy.length === 0) {
      console.log("  none");
    }
    for (const item of plan.lossy) {
      console.log(`  [${item.severity}] ${item.feature}: ${item.detail}`);
    }
    console.log(pc.bold("Steps:"));
    plan.steps.forEach((step, i) => console.log(`  ${i + 1}. ${step}`));
    if (writes) {
      console.log(pc.bold("Applied:"));
      for (const w of writes) {
        console.log(`  ${w.status.padEnd(9)} ${w.relativePath}${w.reason ? ` (${w.reason})` : ""}`);
      }
    }
    process.exitCode = 0;
  } catch (err) {
    logError(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}

export function registerMigrateCommand(program: Command): void {
  program
    .command("migrate")
    .description(
      "Analyze fidelity of migrating rules between two IDE targets and optionally compile the target",
    )
    .requiredOption("--from <ide>", `Source IDE (${IDE_TARGETS.join(", ")})`)
    .requiredOption("--to <ide>", "Destination IDE")
    .option("-d, --dir <path>", "Workspace root directory", process.cwd())
    .option("--apply", "Write target IDE files (never overwrites hand-written files)", false)
    .option("--json", "Output machine-readable JSON", false)
    .action(async (options: MigrateCommandOptions) => {
      await runMigrateCommand(options);
    });
}
