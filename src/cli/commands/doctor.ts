import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Command } from "commander";
import pc from "picocolors";
import { stringify as stringifyYaml } from "yaml";
import {
  type DriftItem,
  type LoadedWorkspace,
  type SecurityScanReport,
  type ValidationDiagnostic,
  type ValidationResult,
  type WorkspaceTokenReport,
  analyzeWorkspaceTokens,
  auditWorkspaceSecurity,
  extractFrontmatter,
  loadWorkspace,
  serializeSwarmConfig,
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
import { executeSync } from "./sync.js";

export interface DoctorCommandOptions {
  dir?: string;
  json?: boolean;
  strict?: boolean;
  security?: boolean;
  fix?: boolean;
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
  fixesApplied?: string[];
  summary: {
    errorCount: number;
    warningCount: number;
    infoCount: number;
    driftCount: number;
  };
}

const DEFAULT_RULE_PERMISSIONS = ["read", "write", "execute"] as const;

function deduplicateStrings(items: string[]): { unique: string[]; removed: number } {
  const seen = new Set<string>();
  const unique: string[] = [];
  let removed = 0;

  for (const item of items) {
    if (seen.has(item)) {
      removed += 1;
    } else {
      seen.add(item);
      unique.push(item);
    }
  }

  return { unique, removed };
}

function addDefaultPermissionsToRulesFrontmatter(rawRules: string): string | null {
  const normalized = rawRules.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");

  if (lines.length === 0 || !/^---[ \t]*$/.test(lines[0] ?? "")) {
    return null;
  }

  let endIndex = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (/^---[ \t]*$/.test(lines[i] ?? "")) {
      endIndex = i;
      break;
    }
  }

  if (endIndex === -1) {
    return null;
  }

  const frontmatterLines = lines.slice(1, endIndex);
  const bodyLines = lines.slice(endIndex + 1);
  const hasPermissionsKey = frontmatterLines.some((line) => /^permissions[ \t]*:/.test(line));

  if (!hasPermissionsKey) {
    const permissionsBlock = [
      "permissions:",
      ...DEFAULT_RULE_PERMISSIONS.map((perm) => `  - ${perm}`),
    ];
    return ["---", ...frontmatterLines, ...permissionsBlock, "---", ...bodyLines].join("\n");
  }

  const { data } = extractFrontmatter(normalized);
  data.permissions = [...DEFAULT_RULE_PERMISSIONS];
  const updatedYaml = stringifyYaml(data, { lineWidth: 100 }).trimEnd();
  return ["---", updatedYaml, "---", ...bodyLines].join("\n");
}

async function applySafeAutoFixes(
  rootDir: string,
  initialWorkspace: LoadedWorkspace,
  initialValidation: ValidationResult,
  initialInSync: boolean,
): Promise<{ fixesApplied: string[]; modified: boolean }> {
  const fixesApplied: string[] = [];
  let configChanged = false;
  let rulesChanged = false;

  // 1. Deduplicate duplicate entries in config.skills and each agent's skills list.
  const configSkillsDedup = deduplicateStrings(initialWorkspace.config.skills);
  const updatedAgents = initialWorkspace.config.agents.map((agent) => {
    const agentSkillsDedup = deduplicateStrings(agent.skills);
    if (agentSkillsDedup.removed > 0) {
      configChanged = true;
      fixesApplied.push(
        `Deduplicated ${agentSkillsDedup.removed} duplicate skill assignment(s) in agent '${agent.id}'.`,
      );
      return { ...agent, skills: agentSkillsDedup.unique };
    }
    return agent;
  });

  if (configSkillsDedup.removed > 0) {
    configChanged = true;
    fixesApplied.unshift(
      `Deduplicated ${configSkillsDedup.removed} duplicate skill entry(ies) in swarm.config.yaml.`,
    );
  }

  if (configChanged) {
    const updatedConfig = {
      ...initialWorkspace.config,
      skills: configSkillsDedup.unique,
      agents: updatedAgents,
    };
    await writeFile(initialWorkspace.configPath, serializeSwarmConfig(updatedConfig), "utf8");
  }

  // 2. Add default permissions to rules.md frontmatter if MISSING_PERMISSIONS_METADATA was reported.
  const missingPermissions = initialValidation.diagnostics.some(
    (diagnostic) => diagnostic.code === "MISSING_PERMISSIONS_METADATA",
  );
  if (missingPermissions) {
    const rulesPath = path.resolve(initialWorkspace.rootDir, initialWorkspace.config.rulesFile);
    const rawRules = await readFile(rulesPath, "utf8");
    const updatedRules = addDefaultPermissionsToRulesFrontmatter(rawRules);
    if (updatedRules !== null && updatedRules !== rawRules) {
      await writeFile(rulesPath, updatedRules, "utf8");
      rulesChanged = true;
      fixesApplied.push(
        `Added default permissions [${DEFAULT_RULE_PERMISSIONS.join(", ")}] to ${initialWorkspace.config.rulesFile} frontmatter.`,
      );
    }
  }

  // 3. Re-sync drifted IDE target files (or after config/rules edits).
  if (!initialInSync || configChanged || rulesChanged) {
    const syncSummary = await executeSync({ dir: rootDir });
    const changedFiles = syncSummary.createdCount + syncSummary.updatedCount;
    if (changedFiles > 0) {
      fixesApplied.push(
        `Re-synced ${changedFiles} IDE target file(s) (${syncSummary.createdCount} created, ${syncSummary.updatedCount} updated).`,
      );
    }
  }

  return {
    fixesApplied,
    modified: fixesApplied.length > 0 || configChanged || rulesChanged,
  };
}

export async function runDoctorCommand(options: DoctorCommandOptions = {}): Promise<void> {
  const rootDir = path.resolve(options.dir ?? process.cwd());
  const strict = Boolean(options.strict);
  const jsonOutput = Boolean(options.json);
  const securityEnabled = Boolean(options.security);
  const fixEnabled = Boolean(options.fix);

  try {
    let workspace = await loadWorkspace(rootDir);
    let { validation, drift } = await validateWorkspace(workspace);
    let fixesApplied: string[] | undefined;

    if (fixEnabled) {
      const fixResult = await applySafeAutoFixes(rootDir, workspace, validation, drift.inSync);
      fixesApplied = fixResult.fixesApplied;
      if (fixResult.modified) {
        workspace = await loadWorkspace(rootDir);
        const revalidated = await validateWorkspace(workspace);
        validation = revalidated.validation;
        drift = revalidated.drift;
      }
    }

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
        ...(fixesApplied !== undefined ? { fixesApplied } : {}),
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

    if (fixesApplied !== undefined) {
      console.log(pc.bold("Auto-Fix:"));
      if (fixesApplied.length === 0) {
        logInfo("No safe auto-fixes needed.");
      } else {
        for (const fix of fixesApplied) {
          logSuccess(fix);
        }
      }
      console.log("");
    }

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
    .option("--fix", "Apply safe deterministic auto-fixes before validating", false)
    .action(async (options: DoctorCommandOptions) => {
      await runDoctorCommand(options);
    });
}
