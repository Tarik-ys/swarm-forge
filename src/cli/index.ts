#!/usr/bin/env node
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Command } from "commander";
import { registerAddCommand } from "./commands/add.js";
import { registerAuditCommand } from "./commands/audit.js";
import { registerDiffCommand } from "./commands/diff.js";
import { registerDoctorCommand } from "./commands/doctor.js";
import { registerExplainCommand } from "./commands/explain.js";
import { registerGraphCommand } from "./commands/graph.js";
import { registerHookCommand } from "./commands/hook.js";
import { registerImportCommand } from "./commands/import.js";
import { registerInitCommand } from "./commands/init.js";
import { registerMcpCommand } from "./commands/mcp.js";
import { registerMigrateCommand } from "./commands/migrate.js";
import { registerOptimizeCommand } from "./commands/optimize.js";
import { registerRemoveCommand } from "./commands/remove.js";
import { registerReportCommand } from "./commands/report.js";
import { registerSearchCommand } from "./commands/search.js";
import { registerStatsCommand } from "./commands/stats.js";
import { registerSwarmPlanCommand } from "./commands/swarm-plan.js";
import { registerSyncCommand } from "./commands/sync.js";
import { logError } from "./utils/ui.js";

function readPackageVersion(): string {
  try {
    let current = path.dirname(fileURLToPath(import.meta.url));
    while (true) {
      const candidate = path.join(current, "package.json");
      if (existsSync(candidate)) {
        const parsed = JSON.parse(readFileSync(candidate, "utf8")) as {
          name?: string;
          version?: string;
        };
        if (parsed.name === "swarm-forge" && typeof parsed.version === "string") {
          return parsed.version;
        }
      }
      const parent = path.dirname(current);
      if (parent === current) {
        break;
      }
      current = parent;
    }
  } catch {
    return "0.6.0";
  }
  return "0.6.0";
}

export function createProgram(): Command {
  const program = new Command();

  program
    .name("swarm-forge")
    .description(
      "Single source of truth for AI agent rules, skills, conflict validation, IDE sync, and multi-agent swarm plans.",
    )
    .version(readPackageVersion());

  registerInitCommand(program);
  registerSyncCommand(program);
  registerImportCommand(program);
  registerStatsCommand(program);
  registerExplainCommand(program);
  registerOptimizeCommand(program);
  registerDiffCommand(program);
  registerAuditCommand(program);
  registerReportCommand(program);
  registerAddCommand(program);
  registerRemoveCommand(program);
  registerSearchCommand(program);
  registerDoctorCommand(program);
  registerHookCommand(program);
  registerMcpCommand(program);
  registerSwarmPlanCommand(program);
  registerMigrateCommand(program);
  registerGraphCommand(program);

  return program;
}

function isDirectCliInvocation(): boolean {
  const invokedPath = process.argv[1];
  if (!invokedPath) {
    return false;
  }

  try {
    const resolvedEntry = realpathSync(invokedPath);
    const resolvedSelf = realpathSync(fileURLToPath(import.meta.url));
    return resolvedEntry === resolvedSelf;
  } catch {
    return false;
  }
}

if (isDirectCliInvocation()) {
  const program = createProgram();
  program.parseAsync(process.argv).catch((err: unknown) => {
    logError(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
