import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Command } from "commander";
import { startMcpStdioServer } from "../../core/mcp.js";

export interface McpCommandOptions {
  dir?: string;
  printConfig?: boolean;
}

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
    return "0.4.0";
  }
  return "0.4.0";
}

function formatMcpClientConfig(rootDir: string): string {
  const snippet = {
    mcpServers: {
      "swarm-forge": {
        command: "npx",
        args: ["-y", "swarm-forge", "mcp", "--dir", rootDir],
      },
    },
  };
  return JSON.stringify(snippet, null, 2);
}

export async function runMcpCommand(options: McpCommandOptions = {}): Promise<void> {
  const rootDir = path.resolve(options.dir ?? process.cwd());

  if (options.printConfig) {
    process.stdout.write(`${formatMcpClientConfig(rootDir)}\n`);
    process.exitCode = 0;
    return;
  }

  const serverVersion = readPackageVersion();
  const handle = startMcpStdioServer({
    rootDir,
    serverName: "swarm-forge",
    serverVersion,
    input: process.stdin,
    output: process.stdout,
  });

  await new Promise<void>((resolve) => {
    let settled = false;
    const shutdown = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      process.stdin.off("end", shutdown);
      process.stdin.off("close", shutdown);
      process.off("SIGINT", shutdown);
      process.off("SIGTERM", shutdown);
      handle.close();
      resolve();
    };

    process.stdin.once("end", shutdown);
    process.stdin.once("close", shutdown);
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  });
}

export function registerMcpCommand(program: Command): void {
  program
    .command("mcp")
    .description(
      "Start the native Model Context Protocol (MCP) stdio server for on-demand skills, security audits, conflict checks, and swarm planning",
    )
    .option("-d, --dir <path>", "Workspace root directory", process.cwd())
    .option(
      "--print-config",
      "Print a ready-to-paste MCP client configuration snippet (Cursor, Claude Code, Antigravity) instead of starting the server",
      false,
    )
    .action(async (options: McpCommandOptions) => {
      await runMcpCommand(options);
    });
}
