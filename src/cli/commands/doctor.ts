import path from "node:path";
import type { Command } from "commander";
import pc from "picocolors";
import {
  type DriftItem,
  type SecurityScanReport,
  type ValidationDiagnostic,
  type WorkspaceTokenReport,
  analyzeWorkspaceTokens,
  auditWorkspaceSecurity,
  loadWorkspace,
  validateWorkspace,
} from "../../core/index.js";
import {
  formatDiagnostic,
  formatDriftItem,
  formatKeyValueList,
  logError,
  logInfo,
  logSuccess,
  logWarn,
  renderProgressBar,
} from "../utils/ui.js";
import { formatSecurityFinding } from "./audit.js";

export interface DoctorCommandOptions {
  dir?: string;
  json?: boolean;
  strict?: boolean;
  security?: boolean;
}

export interface DoctorJsonReport {
  ok: boolean;
  rootDir: string;
  valid: boolean;
  inSync: boolean;
  strict: boolean;
  errors: ValidationDiagnostic[];
  warnings: ValidationDiagnostic[];
  infos: ValidationDiagnostic[];
  drift: DriftItem[];
  tokens?: WorkspaceTokenReport;
  security?: SecurityScanReport;
  summary: {
    errorCount: number;
    warningCount: number;
    infoCount: number;
    driftCount: number;
  };
}

export async function runDoctorCommand(options: DoctorCommandOptions = {}): Promise<void> {
  const rootDir = path.resolve(options.dir ?? process.cwd());
  const strict = Boolean(options.strict);
  const jsonOutput = Boolean(options.json);
  const securityEnabled = Boolean(options.security);

  try {
    const workspace = await loadWorkspace(rootDir);
    const { validation, drift } = await validateWorkspace(workspace);
    const tokens = analyzeWorkspaceTokens({
      config: workspace.config,
      rules: workspace.rules,
      skills: workspace.skills,
    });
    const security = securityEnabled ? await auditWorkspaceSecurity(workspace) : undefined;
    const driftIssues = drift.items.filter((item) => item.status !== "synced");
    const securitySafe = security ? security.safe : true;
    const ok =
      validation.errors.length === 0 &&
      drift.inSync &&
      (!strict || validation.warnings.length === 0) &&
      securitySafe;

    if (jsonOutput) {
      const report: DoctorJsonReport = {
        ok,
        rootDir: workspace.rootDir,
        valid: validation.valid,
        inSync: drift.inSync,
        strict,
        errors: validation.errors,
        warnings: validation.warnings,
        infos: validation.infos,
        drift: drift.items,
        tokens,
        ...(security ? { security } : {}),
        summary: {
          errorCount: validation.errors.length,
          warningCount: validation.warnings.length,
          infoCount: validation.infos.length,
          driftCount: driftIssues.length,
        },
      };
      console.log(JSON.stringify(report, null, 2));
      process.exitCode = ok ? 0 : 1;
      return;
    }

    console.log(pc.bold(pc.cyan("swarm-forge doctor")));
    console.log(
      formatKeyValueList([
        { label: "Workspace:", value: workspace.rootDir },
        {
          label: "Project:",
          value: `${workspace.config.project.name} (${workspace.config.project.language})`,
        },
        { label: "Targets:", value: workspace.config.targets.join(", ") },
        {
          label: "Skills:",
          value: workspace.config.skills.length > 0 ? workspace.config.skills.join(", ") : "none",
        },
        { label: "Agents:", value: String(workspace.config.agents.length) },
      ]),
    );
    console.log("");

    const allDiagnostics = [...validation.errors, ...validation.warnings, ...validation.infos];
    if (allDiagnostics.length === 0) {
      logSuccess("No configuration, rule, or permission diagnostics found.");
    } else {
      console.log(pc.bold("Diagnostics:"));
      for (const diagnostic of allDiagnostics) {
        console.log(formatDiagnostic(diagnostic));
      }
      console.log("");
    }

    console.log(pc.bold("Sync Status:"));
    if (drift.items.length === 0) {
      logInfo("No generated target files expected for configured targets.");
    } else {
      for (const item of drift.items) {
        console.log(`  ${formatDriftItem(item)}`);
      }
    }
    console.log("");

    console.log(pc.bold("Token Budget:"));
    console.log(
      `  ${pc.dim("Source:")} ${tokens.totalSourceTokens} tokens (${workspace.config.rulesFile} + ${tokens.skills.length} skill(s))`,
    );
    for (const targetReport of tokens.targets) {
      const bar = renderProgressBar(targetReport.usagePercent, 16);
      const pctLabel = `${Math.round(targetReport.usagePercent)}%`;
      const statusSuffix =
        targetReport.status === "exceeded"
          ? ` ${pc.red("[EXCEEDED]")}`
          : targetReport.status === "warning"
            ? ` ${pc.yellow("[WARN]")}`
            : "";
      console.log(
        `  ${bar} ${pc.cyan(targetReport.target.padEnd(11))} ${targetReport.totalTokens}/${targetReport.budgetLimit} tokens (${pctLabel})${statusSuffix}`,
      );
    }
    console.log("");

    if (security) {
      console.log(pc.bold("Security Audit:"));
      if (security.findings.length === 0) {
        logSuccess(`No security findings across ${security.scannedSources.length} source file(s).`);
      } else {
        for (const finding of security.findings) {
          console.log(formatSecurityFinding(finding));
        }
      }
      console.log(
        `  ${pc.dim("Summary:")} Critical: ${security.summary.critical}, High: ${security.summary.high}, Medium: ${security.summary.medium}, Low: ${security.summary.low}, Total: ${security.summary.total}`,
      );
      console.log("");
    }

    const summaryParts = [
      `Errors: ${validation.errors.length}`,
      `Warnings: ${validation.warnings.length}`,
      `Infos: ${validation.infos.length}`,
      `Drift: ${driftIssues.length}`,
    ];
    if (security) {
      summaryParts.push(`Security Findings: ${security.summary.total}`);
    }
    const summaryText = summaryParts.join(", ");

    if (!ok) {
      if (
        strict &&
        validation.errors.length === 0 &&
        drift.inSync &&
        securitySafe &&
        validation.warnings.length > 0
      ) {
        logError(`Doctor check failed in --strict mode due to warnings (${summaryText}).`);
      } else if (
        security &&
        !security.safe &&
        validation.errors.length === 0 &&
        drift.inSync &&
        (!strict || validation.warnings.length === 0)
      ) {
        logError(`Doctor check failed due to security audit findings (${summaryText}).`);
      } else {
        logError(`Doctor check failed (${summaryText}).`);
      }
      process.exitCode = 1;
      return;
    }

    if (validation.warnings.length > 0 || (security && security.summary.total > 0)) {
      logWarn(`Workspace passed with warnings (${summaryText}).`);
    } else {
      logSuccess(`Workspace is healthy and in sync (${summaryText}).`);
    }
    process.exitCode = 0;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const loadError: ValidationDiagnostic = {
      code: "WORKSPACE_LOAD_ERROR",
      severity: "error",
      message,
      source: rootDir,
      suggestion: "Verify swarm.config.yaml, rules.md, and skills frontmatter syntax.",
    };

    if (jsonOutput) {
      const report: DoctorJsonReport = {
        ok: false,
        rootDir,
        valid: false,
        inSync: false,
        strict,
        errors: [loadError],
        warnings: [],
        infos: [],
        drift: [],
        summary: {
          errorCount: 1,
          warningCount: 0,
          infoCount: 0,
          driftCount: 0,
        },
      };
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(formatDiagnostic(loadError));
    }

    process.exitCode = 1;
  }
}

export function registerDoctorCommand(program: Command): void {
  program
    .command("doctor")
    .description("Validate rules, skill permissions, rule conflicts, and IDE sync drift")
    .option("-d, --dir <path>", "Workspace root directory", process.cwd())
    .option("--json", "Output structured JSON diagnostics", false)
    .option("--strict", "Treat validation warnings as errors", false)
    .option(
      "--security",
      "Run workspace security audit for prompt injection, hidden Unicode, and secret leaks",
      false,
    )
    .action(async (options: DoctorCommandOptions) => {
      await runDoctorCommand(options);
    });
}
