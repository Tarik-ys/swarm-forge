import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Command } from "commander";
import pc from "picocolors";
import { importFromExistingRules, serializeSwarmConfig } from "../../core/index.js";
import {
  formatDiagnostic,
  formatKeyValueList,
  logError,
  logInfo,
  logSuccess,
  logWarn,
} from "../utils/ui.js";
import { executeSync, printSyncSummary } from "./sync.js";

export interface ImportCommandOptions {
  dir?: string;
  dryRun?: boolean;
  force?: boolean;
  sync?: boolean;
  includeGenerated?: boolean;
  name?: string;
  language?: string;
  framework?: string;
}

export async function runImportCommand(options: ImportCommandOptions = {}): Promise<void> {
  const rootDir = path.resolve(options.dir ?? process.cwd());
  const configPath = path.join(rootDir, "swarm.config.yaml");
  const rulesPath = path.join(rootDir, "rules.md");

  if (!options.dryRun && !options.force) {
    const existingFiles: string[] = [];
    if (existsSync(configPath)) {
      existingFiles.push("swarm.config.yaml");
    }
    if (existsSync(rulesPath)) {
      existingFiles.push("rules.md");
    }
    if (existingFiles.length > 0) {
      logError(
        `Refusing to overwrite existing ${existingFiles.join(" and ")} in '${rootDir}'. Pass --force to overwrite or --dry-run to preview.`,
      );
      process.exitCode = 1;
      return;
    }
  }

  try {
    const result = await importFromExistingRules(rootDir, {
      projectName: options.name,
      language: options.language,
      framework: options.framework,
      includeGenerated: Boolean(options.includeGenerated),
    });

    if (result.discoveredSources.length === 0) {
      logError(
        `No existing IDE rule files found in '${rootDir}'. Supported sources include CLAUDE.md, .cursor/rules/*.mdc, .windsurfrules, AGENTS.md, GEMINI.md, .clinerules, and .github/copilot-instructions.md.`,
      );
      process.exitCode = 1;
      return;
    }

    console.log(pc.bold(pc.cyan("swarm-forge import")));
    console.log(
      formatKeyValueList([
        { label: "Workspace:", value: rootDir },
        { label: "Project:", value: result.config.project.name },
        {
          label: "Detected Stack:",
          value: result.detectedFramework
            ? `${result.detectedLanguage} (${result.detectedFramework})`
            : result.detectedLanguage,
        },
        { label: "Detected Targets:", value: result.detectedTargets.join(", ") },
        { label: "Deduplicated Lines:", value: String(result.deduplicatedLinesCount) },
      ]),
    );
    console.log("");

    console.log(pc.bold("Discovered Rule Sources:"));
    for (const source of result.discoveredSources) {
      const generatedBadge = source.isGenerated ? pc.dim(" (generated)") : "";
      console.log(
        `  - ${pc.cyan(source.target.padEnd(11))} ${source.relativePath}${generatedBadge}`,
      );
    }
    console.log("");

    if (result.validation.diagnostics.length > 0) {
      console.log(pc.bold("Validation Diagnostics:"));
      for (const diagnostic of result.validation.diagnostics) {
        console.log(formatDiagnostic(diagnostic));
      }
      console.log("");

      if (result.validation.errors.length > 0) {
        logWarn(
          `Detected ${result.validation.errors.length} rule conflict/validation error(s) in imported rules. Review rules.md and run 'swarm-forge doctor'.`,
        );
      }
    } else {
      logSuccess("Imported rules passed validation with zero conflicts.");
    }

    if (options.dryRun) {
      logInfo("Dry run complete. No files were written.");
      process.exitCode = 0;
      return;
    }

    await mkdir(rootDir, { recursive: true });
    await mkdir(path.resolve(rootDir, result.config.skillsDir), { recursive: true });

    const serializedConfig = serializeSwarmConfig(result.config);
    await writeFile(configPath, serializedConfig, "utf8");
    logSuccess(`Created ${pc.bold("swarm.config.yaml")}`);

    const targetRulesPath = path.resolve(rootDir, result.config.rulesFile);
    await writeFile(targetRulesPath, result.rulesMarkdown, "utf8");
    logSuccess(`Created ${pc.bold(result.config.rulesFile)}`);

    if (options.sync) {
      const summary = await executeSync({ dir: rootDir });
      printSyncSummary(summary);
    }

    process.exitCode = 0;
  } catch (err) {
    logError(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}

export function registerImportCommand(program: Command): void {
  program
    .command("import")
    .description(
      "Reverse-import existing IDE rule files into canonical swarm.config.yaml and rules.md",
    )
    .option("-d, --dir <path>", "Workspace root directory", process.cwd())
    .option("--dry-run", "Preview discovered rules and diagnostics without writing files", false)
    .option("--force", "Overwrite existing swarm.config.yaml and rules.md files", false)
    .option("--sync", "Synchronize all detected IDE targets immediately after import", false)
    .option(
      "--include-generated",
      "Include files previously generated by swarm-forge when scanning sources",
      false,
    )
    .option("-n, --name <name>", "Override detected project name")
    .option("-l, --language <language>", "Override detected primary programming language")
    .option("-f, --framework <framework>", "Override detected framework or runtime")
    .action(async (options: ImportCommandOptions) => {
      await runImportCommand(options);
    });
}
