import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Command } from "commander";
import pc from "picocolors";
import {
  analyzeWorkspaceTokens,
  auditWorkspaceSecurity,
  loadWorkspace,
  validateWorkspace,
} from "../../core/index.js";
import { renderGovernanceReportHtml } from "../../core/report.js";
import { formatKeyValueList, logError, logSuccess, logWarn } from "../utils/ui.js";
import { parseFailOnSeverity } from "./audit.js";

export interface ReportCommandOptions {
  dir?: string;
  out?: string;
  includeGenerated?: boolean;
  failOn?: string;
  title?: string;
}

export async function runReportCommand(options: ReportCommandOptions = {}): Promise<void> {
  const rootDir = path.resolve(options.dir ?? process.cwd());
  const outPath = path.resolve(rootDir, options.out ?? "swarm-report.html");

  try {
    const failOn = parseFailOnSeverity(options.failOn);
    const workspace = await loadWorkspace(rootDir);
    const { validation, drift } = await validateWorkspace(workspace);
    const tokens = analyzeWorkspaceTokens({
      config: workspace.config,
      rules: workspace.rules,
      skills: workspace.skills,
    });
    const security = await auditWorkspaceSecurity(workspace, {
      failOn,
      includeGenerated: Boolean(options.includeGenerated),
    });

    const html = renderGovernanceReportHtml(
      { workspace, validation, drift, tokens, security },
      { title: options.title },
    );

    await mkdir(path.dirname(outPath), { recursive: true });
    await writeFile(outPath, html, "utf8");

    const driftCount = drift.items.filter((item) => item.status !== "synced").length;
    const isHealthy = validation.errors.length === 0 && security.safe && drift.inSync;

    console.log(pc.bold(pc.cyan("swarm-forge report")));
    console.log(
      formatKeyValueList([
        { label: "Output:", value: outPath },
        {
          label: "Project:",
          value: `${workspace.config.project.name} (${workspace.config.project.language})`,
        },
        { label: "Status:", value: isHealthy ? pc.green("Healthy") : pc.yellow("Issues Detected") },
        { label: "Targets:", value: String(tokens.targets.length) },
        { label: "Active Skills:", value: String(workspace.skills.length) },
        { label: "Source Tokens:", value: String(tokens.totalSourceTokens) },
        {
          label: "Diagnostics:",
          value: `${validation.errors.length} error(s), ${validation.warnings.length} warning(s), ${validation.infos.length} info(s)`,
        },
        {
          label: "Security Findings:",
          value: `${security.summary.total} (critical: ${security.summary.critical}, high: ${security.summary.high}, medium: ${security.summary.medium}, low: ${security.summary.low}, fail-on: ${failOn})`,
        },
        { label: "Sync Drift:", value: `${driftCount} of ${drift.items.length} file(s)` },
      ]),
    );
    console.log("");

    if (isHealthy) {
      logSuccess(`Governance report written to ${outPath}`);
    } else {
      logWarn(`Governance report written to ${outPath} (issues detected).`);
    }

    process.exitCode = 0;
  } catch (err) {
    logError(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}

export function registerReportCommand(program: Command): void {
  program
    .command("report")
    .description("Generate a self-contained HTML governance report for the workspace")
    .option("-d, --dir <path>", "Workspace root directory", process.cwd())
    .option("-o, --out <path>", "Output HTML file path", "swarm-report.html")
    .option(
      "--include-generated",
      "Also scan generated IDE target files during the security audit",
      false,
    )
    .option(
      "--fail-on <severity>",
      "Minimum security severity threshold marking the report unhealthy (critical, high, medium, low)",
      "high",
    )
    .option("--title <title>", "Custom HTML report title")
    .action(async (options: ReportCommandOptions) => {
      await runReportCommand(options);
    });
}
