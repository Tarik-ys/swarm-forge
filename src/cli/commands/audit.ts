import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Command } from "commander";
import pc from "picocolors";
import {
  type SecurityFinding,
  type SecurityScanReport,
  type SecuritySeverity,
  auditWorkspaceSecurity,
  loadWorkspace,
  scanContentSecurity,
  summarizeSecurityFindings,
} from "../../core/index.js";
import { formatKeyValueList, logError, logSuccess, logWarn } from "../utils/ui.js";

const SECURITY_SEVERITIES: readonly SecuritySeverity[] = ["critical", "high", "medium", "low"];

export interface AuditCommandOptions {
  dir?: string;
  file?: string[];
  includeGenerated?: boolean;
  failOn?: string;
  json?: boolean;
}

export function parseFailOnSeverity(rawFailOn?: string): SecuritySeverity {
  if (rawFailOn === undefined) {
    return "high";
  }

  const normalized = rawFailOn.trim().toLowerCase();
  if (!SECURITY_SEVERITIES.includes(normalized as SecuritySeverity)) {
    throw new Error(
      `Invalid --fail-on severity '${rawFailOn}'. Supported severities: ${SECURITY_SEVERITIES.join(", ")}.`,
    );
  }

  return normalized as SecuritySeverity;
}

export function formatSeverityBadge(severity: SecuritySeverity): string {
  switch (severity) {
    case "critical":
      return pc.bold(pc.red("[CRITICAL]"));
    case "high":
      return pc.red("[HIGH]");
    case "medium":
      return pc.yellow("[MEDIUM]");
    case "low":
      return pc.cyan("[LOW]");
  }
}

export function formatSecurityFinding(finding: SecurityFinding): string {
  const badge = formatSeverityBadge(finding.severity);
  const location =
    finding.column !== undefined
      ? `${finding.source}:${finding.line}:${finding.column}`
      : `${finding.source}:${finding.line}`;

  const lines = [
    `${badge} ${pc.bold(finding.id)} ${pc.dim(`[${finding.category}]`)} ${finding.message}`,
    `  ${pc.dim("source:")}      ${location}`,
    `  ${pc.dim("excerpt:")}     ${finding.excerpt.length > 0 ? finding.excerpt : "(none)"}`,
    `  ${pc.cyan("remediation:")} ${finding.remediation}`,
  ];

  return lines.join("\n");
}

export async function runAuditCommand(options: AuditCommandOptions = {}): Promise<void> {
  const rootDir = path.resolve(options.dir ?? process.cwd());

  try {
    const failOn = parseFailOnSeverity(options.failOn);
    const fileTargets = (options.file ?? []).map((entry) => entry.trim()).filter(Boolean);

    let report: SecurityScanReport;
    let projectLabel: string | undefined;

    if (fileTargets.length > 0) {
      const resolvedTargets: Array<{ fullPath: string; sourceLabel: string }> = [];
      const seenPaths = new Set<string>();

      for (const rawTarget of fileTargets) {
        const resolvedPath = path.resolve(rootDir, rawTarget);
        if (seenPaths.has(resolvedPath)) {
          continue;
        }
        seenPaths.add(resolvedPath);

        const rel = path.relative(rootDir, resolvedPath);
        const sourceLabel =
          path.isAbsolute(rawTarget) || rel.startsWith("..") || path.isAbsolute(rel)
            ? resolvedPath
            : rel.replace(/\\/g, "/");

        resolvedTargets.push({ fullPath: resolvedPath, sourceLabel });
      }

      const scannedSources: string[] = [];
      const findings: SecurityFinding[] = [];

      for (const target of resolvedTargets) {
        let content: string;
        try {
          content = await readFile(target.fullPath, "utf8");
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          throw new Error(`Unable to read file '${target.fullPath}': ${message}`);
        }
        scannedSources.push(target.sourceLabel);
        findings.push(...scanContentSecurity(content, target.sourceLabel));
      }

      report = summarizeSecurityFindings(scannedSources, findings, { failOn });
    } else {
      const workspace = await loadWorkspace(rootDir);
      projectLabel = `${workspace.config.project.name} (${workspace.config.project.language})`;
      report = await auditWorkspaceSecurity(workspace, {
        failOn,
        includeGenerated: Boolean(options.includeGenerated),
      });
    }

    if (options.json) {
      console.log(JSON.stringify(report, null, 2));
      process.exitCode = report.safe ? 0 : 1;
      return;
    }

    console.log(pc.bold(pc.cyan("swarm-forge audit")));
    const headerItems =
      fileTargets.length > 0
        ? [
            { label: "Mode:", value: "direct file scan" },
            { label: "Fail Threshold:", value: failOn },
            { label: "Scanned Files:", value: String(report.scannedSources.length) },
          ]
        : [
            { label: "Workspace:", value: rootDir },
            ...(projectLabel ? [{ label: "Project:", value: projectLabel }] : []),
            {
              label: "Include Generated:",
              value: options.includeGenerated ? "yes" : "no",
            },
            { label: "Fail Threshold:", value: failOn },
            { label: "Scanned Sources:", value: String(report.scannedSources.length) },
          ];
    console.log(formatKeyValueList(headerItems));
    console.log("");

    if (report.scannedSources.length > 0) {
      console.log(pc.bold("Scanned Sources:"));
      for (const source of report.scannedSources) {
        console.log(`  - ${source}`);
      }
      console.log("");
    }

    if (report.findings.length === 0) {
      logSuccess(
        `No security issues found across ${report.scannedSources.length} scanned source(s).`,
      );
    } else {
      console.log(pc.bold(`Security Findings (${report.findings.length}):`));
      for (const finding of report.findings) {
        console.log(formatSecurityFinding(finding));
      }
      console.log("");
    }

    const { critical, high, medium, low, total } = report.summary;
    const summaryText = `Critical: ${critical}, High: ${high}, Medium: ${medium}, Low: ${low}, Total: ${total} (fail-on: ${failOn})`;

    if (!report.safe) {
      logError(`Security audit failed (${summaryText}).`);
    } else if (total > 0) {
      logWarn(`Security audit passed with non-blocking findings (${summaryText}).`);
    } else {
      logSuccess(`Security audit passed (${summaryText}).`);
    }

    process.exitCode = report.safe ? 0 : 1;
  } catch (err) {
    logError(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}

export function registerAuditCommand(program: Command): void {
  program
    .command("audit")
    .description(
      "Scan rules, skills, and configs for prompt injection, hidden Unicode, command exfiltration, and leaked secrets",
    )
    .option("-d, --dir <path>", "Workspace root directory", process.cwd())
    .option(
      "-f, --file <paths...>",
      "Scan specific local Markdown, YAML, or rule files directly without requiring swarm.config.yaml",
    )
    .option(
      "--include-generated",
      "Also scan generated IDE target files when auditing a workspace",
      false,
    )
    .option(
      "--fail-on <severity>",
      `Minimum severity threshold to fail (${SECURITY_SEVERITIES.join(", ")})`,
      "high",
    )
    .option("--json", "Output structured SecurityScanReport JSON", false)
    .action(async (options: AuditCommandOptions) => {
      await runAuditCommand(options);
    });
}
