import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Command } from "commander";
import { type SwarmConfig, parseSwarmConfig } from "../../core/index.js";
import { formatSwarmPlanMarkdown, generateSwarmPlan } from "../planner.js";
import { logError } from "../utils/ui.js";

export interface SwarmPlanCommandOptions {
  format?: string;
  out?: string;
  dir?: string;
}

export async function runSwarmPlanCommand(
  task: string,
  options: SwarmPlanCommandOptions = {},
): Promise<void> {
  const format = (options.format ?? "markdown").trim().toLowerCase();
  if (format !== "markdown" && format !== "json") {
    logError(`Unsupported format '${options.format}'. Expected 'markdown' or 'json'.`);
    process.exitCode = 1;
    return;
  }

  try {
    const rootDir = path.resolve(options.dir ?? process.cwd());
    const configPath = path.join(rootDir, "swarm.config.yaml");

    let config: SwarmConfig | undefined;
    if (existsSync(configPath)) {
      const rawConfig = await readFile(configPath, "utf8");
      config = parseSwarmConfig(rawConfig);
    }

    const plan = generateSwarmPlan(task, config);
    const rendered =
      format === "json" ? JSON.stringify(plan, null, 2) : formatSwarmPlanMarkdown(plan);

    if (options.out) {
      const outPath = path.resolve(options.out);
      await mkdir(path.dirname(outPath), { recursive: true });
      await writeFile(outPath, `${rendered}\n`, "utf8");
      process.stderr.write(`Wrote swarm plan (${format}) to ${outPath}\n`);
    }

    console.log(rendered);
    process.exitCode = 0;
  } catch (err) {
    logError(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}

export function registerSwarmPlanCommand(program: Command): void {
  program
    .command("swarm-plan")
    .description("Generate a wave-based multi-agent swarm execution plan for a task")
    .argument("<task>", "Feature or engineering task description")
    .option("-f, --format <format>", "Output format: markdown or json", "markdown")
    .option("-o, --out <path>", "Write the generated plan to a file path")
    .option(
      "-d, --dir <path>",
      "Workspace directory to inspect for optional swarm.config.yaml",
      process.cwd(),
    )
    .action(async (task: string, options: SwarmPlanCommandOptions) => {
      await runSwarmPlanCommand(task, options);
    });
}
