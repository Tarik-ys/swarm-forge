import { type FSWatcher, existsSync, watch } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Command } from "commander";
import pc from "picocolors";
import { type GeneratedFile, generateForTargets } from "../../adapters/index.js";
import { IDE_TARGETS, type IdeTarget, loadWorkspace } from "../../core/index.js";
import { formatStatusBadge, logError, logInfo, logSuccess, logWarn } from "../utils/ui.js";

export interface SyncCommandOptions {
  dir?: string;
  target?: string;
  dryRun?: boolean;
  check?: boolean;
  watch?: boolean;
}

export interface SyncWatchOptions extends SyncCommandOptions {
  debounceMs?: number;
  onSync?: (summary: SyncSummary) => void;
}

export interface SyncWatchHandle {
  close(): void;
}

export interface SyncFileChange {
  target: IdeTarget;
  relativePath: string;
  status: "created" | "updated" | "unchanged";
}

export interface SyncSummary {
  rootDir: string;
  targets: IdeTarget[];
  files: SyncFileChange[];
  createdCount: number;
  updatedCount: number;
  unchangedCount: number;
  inSync: boolean;
  missingSkills: string[];
}

function isEnoent(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: string }).code === "ENOENT"
  );
}

export function parseTargetsOption(rawTargets?: string): IdeTarget[] | undefined {
  if (rawTargets === undefined) {
    return undefined;
  }

  const parsed = rawTargets
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter((item) => item.length > 0);

  if (parsed.length === 0) {
    throw new Error(`At least one IDE target is required. Supported: ${IDE_TARGETS.join(", ")}`);
  }

  const unique: IdeTarget[] = [];
  for (const item of parsed) {
    if (!IDE_TARGETS.includes(item as IdeTarget)) {
      throw new Error(`Unknown IDE target '${item}'. Supported targets: ${IDE_TARGETS.join(", ")}`);
    }
    const target = item as IdeTarget;
    if (!unique.includes(target)) {
      unique.push(target);
    }
  }

  return unique;
}

async function readExistingFile(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, "utf8");
  } catch (err) {
    if (isEnoent(err)) {
      return null;
    }
    throw err;
  }
}

function resolveSafePath(rootDir: string, relativePath: string): string {
  const fullPath = path.resolve(rootDir, relativePath);
  const rel = path.relative(rootDir, fullPath);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Refusing to write outside workspace directory: '${relativePath}'.`);
  }
  return fullPath;
}

export async function executeSync(options: SyncCommandOptions = {}): Promise<SyncSummary> {
  const rootDir = path.resolve(options.dir ?? process.cwd());
  const workspace = await loadWorkspace(rootDir);
  const targets = parseTargetsOption(options.target) ?? workspace.config.targets;

  const generatedFiles: GeneratedFile[] = generateForTargets(
    {
      config: workspace.config,
      rules: workspace.rules,
      skills: workspace.skills,
    },
    targets,
  );

  const files: SyncFileChange[] = [];
  let createdCount = 0;
  let updatedCount = 0;
  let unchangedCount = 0;

  const shouldWrite = !options.dryRun && !options.check;

  for (const file of generatedFiles) {
    const fullPath = resolveSafePath(workspace.rootDir, file.relativePath);
    const existing = await readExistingFile(fullPath);

    let status: SyncFileChange["status"];
    if (existing === null) {
      status = "created";
      createdCount += 1;
    } else if (existing !== file.content) {
      status = "updated";
      updatedCount += 1;
    } else {
      status = "unchanged";
      unchangedCount += 1;
    }

    if (shouldWrite && status !== "unchanged") {
      await mkdir(path.dirname(fullPath), { recursive: true });
      await writeFile(fullPath, file.content, "utf8");
    }

    files.push({
      target: file.target,
      relativePath: file.relativePath,
      status,
    });
  }

  return {
    rootDir: workspace.rootDir,
    targets,
    files,
    createdCount,
    updatedCount,
    unchangedCount,
    inSync: createdCount === 0 && updatedCount === 0,
    missingSkills: workspace.missingSkills,
  };
}

export function printSyncSummary(summary: SyncSummary, options: SyncCommandOptions = {}): void {
  const modeLabel = options.check
    ? pc.dim(" (check mode)")
    : options.dryRun
      ? pc.dim(" (dry run)")
      : "";

  logInfo(`Synchronizing targets [${summary.targets.join(", ")}]${modeLabel}`);

  for (const missingSkill of summary.missingSkills) {
    logWarn(
      `Configured skill '${missingSkill}' is missing from the skills directory and was skipped.`,
    );
  }

  for (const file of summary.files) {
    const badgeStatus = options.check
      ? file.status === "created"
        ? "missing"
        : file.status === "updated"
          ? "outdated"
          : "synced"
      : file.status;

    console.log(
      `  ${formatStatusBadge(badgeStatus)} ${pc.cyan(file.target.padEnd(11))} ${file.relativePath}`,
    );
  }

  const summaryLine = `Created: ${summary.createdCount}, Updated: ${summary.updatedCount}, Unchanged: ${summary.unchangedCount}`;
  if (options.check && !summary.inSync) {
    logError(`Sync drift detected (${summaryLine}). Run 'swarm-forge sync' to update.`);
  } else if (options.dryRun) {
    logInfo(`Dry run complete (${summaryLine}). No files were modified.`);
  } else {
    logSuccess(`Sync complete (${summaryLine}).`);
  }
}

function normalizeRelPosix(rootDir: string, targetPath: string): string {
  return path.relative(rootDir, targetPath).replace(/\\/g, "/").replace(/^\.\//, "");
}

function isPathInside(candidatePath: string, parentDir: string): boolean {
  const rel = path.relative(parentDir, candidatePath);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

export async function startSyncWatch(options: SyncWatchOptions = {}): Promise<SyncWatchHandle> {
  const rootDir = path.resolve(options.dir ?? process.cwd());
  const debounceMs = Math.max(10, options.debounceMs ?? 150);

  let workspace = await loadWorkspace(rootDir);
  const initialSummary = await executeSync({
    dir: rootDir,
    target: options.target,
    dryRun: options.dryRun,
    check: false,
  });
  printSyncSummary(initialSummary, options);
  options.onSync?.(initialSummary);

  let generatedRelPaths = new Set(
    initialSummary.files.map((file) => file.relativePath.replace(/\\/g, "/").replace(/^\.\//, "")),
  );
  let configPath = workspace.configPath;
  let rulesPath = path.resolve(rootDir, workspace.config.rulesFile);
  let skillsDirPath = path.resolve(rootDir, workspace.config.skillsDir);
  let watchingSkillsDir = false;

  const watchers: FSWatcher[] = [];
  let closed = false;
  let syncInFlight = false;
  let pendingResync = false;
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;

  const closeAllWatchers = (): void => {
    for (const watcher of watchers.splice(0, watchers.length)) {
      try {
        watcher.close();
      } catch {
        // Ignore close errors during teardown.
      }
    }
  };

  const scheduleSync = (): void => {
    if (closed) {
      return;
    }
    if (debounceTimer !== undefined) {
      clearTimeout(debounceTimer);
    }
    debounceTimer = setTimeout(() => {
      debounceTimer = undefined;
      void runTriggeredSync();
    }, debounceMs);
  };

  const handleWatchEvent = (baseDir: string, filename: string | Buffer | null): void => {
    if (closed) {
      return;
    }

    if (filename === null) {
      if (baseDir === skillsDirPath && baseDir !== rootDir) {
        scheduleSync();
      }
      return;
    }

    const nameStr = filename.toString();
    const resolved = path.resolve(baseDir, nameStr);
    const relPosix = normalizeRelPosix(rootDir, resolved);

    if (generatedRelPaths.has(relPosix)) {
      return;
    }

    if (
      resolved === configPath ||
      resolved === rulesPath ||
      isPathInside(resolved, skillsDirPath) ||
      resolved === skillsDirPath
    ) {
      scheduleSync();
    }
  };

  const attachDirWatcher = (dirPath: string, recursive: boolean): boolean => {
    if (!existsSync(dirPath)) {
      return false;
    }

    try {
      const watcher = watch(dirPath, { recursive }, (_eventType, filename) => {
        handleWatchEvent(dirPath, filename);
      });
      watcher.on("error", (err: Error) => {
        if (!closed) {
          logWarn(`Watch error on '${dirPath}': ${err.message}`);
        }
      });
      watchers.push(watcher);
      return true;
    } catch {
      if (recursive) {
        return attachDirWatcher(dirPath, false);
      }
      return false;
    }
  };

  const setupWatchers = (): void => {
    closeAllWatchers();
    const watchedDirs = new Set<string>();

    attachDirWatcher(rootDir, false);
    watchedDirs.add(rootDir);

    const rulesParent = path.dirname(rulesPath);
    if (!watchedDirs.has(rulesParent)) {
      attachDirWatcher(rulesParent, false);
      watchedDirs.add(rulesParent);
    }

    if (!watchedDirs.has(skillsDirPath)) {
      watchingSkillsDir = attachDirWatcher(skillsDirPath, true);
      watchedDirs.add(skillsDirPath);
    } else {
      watchingSkillsDir = true;
    }
  };

  const runTriggeredSync = async (): Promise<void> => {
    if (closed) {
      return;
    }
    if (syncInFlight) {
      pendingResync = true;
      return;
    }

    syncInFlight = true;
    try {
      const nextWorkspace = await loadWorkspace(rootDir);
      const nextRulesPath = path.resolve(rootDir, nextWorkspace.config.rulesFile);
      const nextSkillsDirPath = path.resolve(rootDir, nextWorkspace.config.skillsDir);
      const pathsChanged =
        nextRulesPath !== rulesPath ||
        nextSkillsDirPath !== skillsDirPath ||
        (!watchingSkillsDir && existsSync(nextSkillsDirPath));

      workspace = nextWorkspace;
      configPath = workspace.configPath;
      rulesPath = nextRulesPath;
      skillsDirPath = nextSkillsDirPath;

      if (pathsChanged) {
        setupWatchers();
      }

      const summary = await executeSync({
        dir: rootDir,
        target: options.target,
        dryRun: options.dryRun,
        check: false,
      });

      generatedRelPaths = new Set(
        summary.files.map((file) => file.relativePath.replace(/\\/g, "/").replace(/^\.\//, "")),
      );

      const timestamp = new Date().toLocaleTimeString("en-US", { hour12: false });
      console.log("");
      logInfo(`Change detected at ${timestamp} — re-syncing workspace...`);
      printSyncSummary(summary, options);
      options.onSync?.(summary);
    } catch (err) {
      logError(`Watch sync failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      syncInFlight = false;
      if (pendingResync && !closed) {
        pendingResync = false;
        scheduleSync();
      }
    }
  };

  setupWatchers();

  return {
    close(): void {
      if (closed) {
        return;
      }
      closed = true;
      if (debounceTimer !== undefined) {
        clearTimeout(debounceTimer);
        debounceTimer = undefined;
      }
      closeAllWatchers();
    },
  };
}

function waitForShutdownSignal(onShutdown: () => void): Promise<void> {
  return new Promise((resolve) => {
    const cleanupAndResolve = (): void => {
      process.off("SIGINT", onSigint);
      process.off("SIGTERM", onSigterm);
      onShutdown();
      logInfo("Stopped sync watch mode.");
      resolve();
    };

    const onSigint = (): void => {
      cleanupAndResolve();
    };
    const onSigterm = (): void => {
      cleanupAndResolve();
    };

    process.once("SIGINT", onSigint);
    process.once("SIGTERM", onSigterm);
  });
}

export async function runSyncCommand(options: SyncCommandOptions = {}): Promise<void> {
  try {
    if (options.watch) {
      if (options.check) {
        logError("Cannot combine --watch with --check.");
        process.exitCode = 1;
        return;
      }

      const handle = await startSyncWatch(options);
      logInfo("Watching swarm.config.yaml, rules, and skills for changes. Press Ctrl+C to stop.");
      await waitForShutdownSignal(() => {
        handle.close();
      });
      process.exitCode = 0;
      return;
    }

    const summary = await executeSync(options);
    printSyncSummary(summary, options);

    if (options.check && !summary.inSync) {
      process.exitCode = 1;
      return;
    }
    process.exitCode = 0;
  } catch (err) {
    logError(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}

export function registerSyncCommand(program: Command): void {
  program
    .command("sync")
    .description("Generate and synchronize AI IDE configuration files from rules and skills")
    .option("-d, --dir <path>", "Workspace root directory", process.cwd())
    .option("-t, --target <targets>", `Comma-separated IDE targets (${IDE_TARGETS.join(", ")})`)
    .option("--dry-run", "Preview generated changes without writing files", false)
    .option("--check", "Exit non-zero if any generated target file is missing or outdated", false)
    .option("-w, --watch", "Watch rules, skills, and config for changes and re-sync", false)
    .action(async (options: SyncCommandOptions) => {
      await runSyncCommand(options);
    });
}
