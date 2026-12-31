import path from "node:path";
import type { Command } from "commander";
import pc from "picocolors";
import {
  GRAPH_FORMATS,
  type GraphFormat,
  buildDependencyGraph,
  renderGraph,
} from "../../core/graph.js";
import { loadWorkspace } from "../../core/index.js";
import { logError } from "../utils/ui.js";

export interface GraphCommandOptions {
  format?: string;
  dir?: string;
}

export async function runGraphCommand(options: GraphCommandOptions = {}): Promise<void> {
  const format = (options.format ?? "mermaid").toLowerCase();
  try {
    if (!(GRAPH_FORMATS as readonly string[]).includes(format)) {
      throw new Error(`Unknown format '${format}'. Supported: ${GRAPH_FORMATS.join(", ")}`);
    }
    const workspace = await loadWorkspace(path.resolve(options.dir ?? process.cwd()));
    const graph = buildDependencyGraph(workspace);
    process.stdout.write(renderGraph(graph, format as GraphFormat));
    if (format !== "json") {
      const s = graph.summary;
      process.stderr.write(
        pc.dim(
          `${s.nodeCount} nodes, ${s.edgeCount} edges, ${s.orphanSkillCount} orphan skill(s), ${s.overloadedAgentCount} overloaded agent(s)\n`,
        ),
      );
    }
    process.exitCode = 0;
  } catch (err) {
    logError(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}

export function registerGraphCommand(program: Command): void {
  program
    .command("graph")
    .description(
      "Map rules, skills, agents, and IDE targets; detect orphan skills and overloaded agents",
    )
    .option("-f, --format <format>", "Output format: mermaid, dot, json", "mermaid")
    .option("-d, --dir <path>", "Workspace root directory", process.cwd())
    .action(async (options: GraphCommandOptions) => {
      await runGraphCommand(options);
    });
}
