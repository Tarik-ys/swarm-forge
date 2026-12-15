import { existsSync } from "node:fs";
import { chmod, readFile, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Command } from "commander";
import pc from "picocolors";
import { formatKeyValueList, logError, logInfo, logSuccess, logWarn } from "../utils/ui.js";

export const HOOK_START_MARKER = "# BEGIN swarm-forge hook";
export const HOOK_END_MARKER = "# END swarm-forge hook";

export type HookAction = "install" | "uninstall" | "status";

export interface HookCommandOptions {
  dir?: string;
  strict?: boolean;
  force?: boolean;
}

export interface HookInstallResult {
  hookPath: string;
  installed: boolean;
  updated: boolean;
  strict: boolean;
  preservedUserLines: boolean;
}

export interface HookUninstallResult {
  hookPath: string;
  removed: boolean;
  fileDeleted: boolean;
  preservedUserLines: boolean;
}

export interface HookStatusResult {
  rootDir: string;
  hooksDirExists: boolean;
  hookPath: string;
  hookFileExists: boolean;
  installed: boolean;
  strict: boolean;
  executable: boolean;
  hasCustomLines: boolean;
}

async function assertGitHooksDir(rootDir: string): Promise<string> {
  const hooksDir = path.join(rootDir, ".git", "hooks");
  if (!existsSync(hooksDir)) {
    throw new Error(
      `No '.git/hooks' directory found in '${rootDir}'. Run 'git init' before managing hooks.`,
    );
  }

  const info = await stat(hooksDir);
  if (!info.isDirectory()) {
    throw new Error(`Expected '${hooksDir}' to be a directory.`);
  }

  return hooksDir;
}

function buildHookBlock(strict: boolean): string {
  const doctorArgs = strict ? "doctor --strict" : "doctor";
  return [
    HOOK_START_MARKER,
    "if command -v swarm-forge >/dev/null 2>&1; then",
    `  swarm-forge ${doctorArgs} || exit $?`,
    'elif [ -f "./dist/cli.js" ]; then',
    `  node "./dist/cli.js" ${doctorArgs} || exit $?`,
    "else",
    `  npx --no-install swarm-forge ${doctorArgs} || exit $?`,
    "fi",
    HOOK_END_MARKER,
  ].join("\n");
}

function normalizeNewlines(raw: string): string {
  return raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

function findMarkerBounds(lines: string[]): { startIndex: number; endIndex: number } | null {
  const startIndex = lines.findIndex((line) => line.trim() === HOOK_START_MARKER);
  const endIndex = lines.findIndex((line) => line.trim() === HOOK_END_MARKER);

  if (startIndex === -1 && endIndex === -1) {
    return null;
  }

  if (startIndex === -1 || endIndex === -1 || endIndex < startIndex) {
    throw new Error(
      "Found malformed swarm-forge hook markers in '.git/hooks/pre-commit'. Repair manually or pass --force.",
    );
  }

  return { startIndex, endIndex };
}

function hasNonEmptyUserLines(content: string): boolean {
  const withoutShebang = normalizeNewlines(content).replace(/^#![^\n]*(?:\n|$)/, "");
  return withoutShebang.trim().length > 0;
}

function stripMarkerBlock(raw: string): {
  remaining: string;
  removed: boolean;
} {
  const lines = normalizeNewlines(raw).split("\n");
  const bounds = findMarkerBounds(lines);
  if (bounds === null) {
    return { remaining: normalizeNewlines(raw), removed: false };
  }

  const before = lines.slice(0, bounds.startIndex);
  const after = lines.slice(bounds.endIndex + 1);

  while (before.length > 0 && before[before.length - 1] === "" && after[0] === "") {
    after.shift();
  }

  const combined = [...before, ...after].join("\n").replace(/\n+$/, "");
  return {
    remaining: combined.length > 0 ? `${combined}\n` : "",
    removed: true,
  };
}

export async function installPreCommitHook(
  options: HookCommandOptions = {},
): Promise<HookInstallResult> {
  const rootDir = path.resolve(options.dir ?? process.cwd());
  const strict = Boolean(options.strict);
  const force = Boolean(options.force);
  const hooksDir = await assertGitHooksDir(rootDir);
  const hookPath = path.join(hooksDir, "pre-commit");
  const block = buildHookBlock(strict);

  if (!existsSync(hookPath)) {
    const content = `#!/bin/sh\n\n${block}\n`;
    await writeFile(hookPath, content, "utf8");
    await chmod(hookPath, 0o755);
    return {
      hookPath,
      installed: true,
      updated: false,
      strict,
      preservedUserLines: false,
    };
  }

  const existingRaw = normalizeNewlines(await readFile(hookPath, "utf8"));
  const lines = existingRaw.split("\n");

  let bounds: { startIndex: number; endIndex: number } | null = null;
  try {
    bounds = findMarkerBounds(lines);
  } catch (err) {
    if (!force) {
      throw err;
    }
    const cleanedLines = lines.filter(
      (line) => line.trim() !== HOOK_START_MARKER && line.trim() !== HOOK_END_MARKER,
    );
    const base = cleanedLines.join("\n").trimEnd();
    const withShebang = base.startsWith("#!") ? base : `#!/bin/sh\n${base}`;
    const finalContent = `${withShebang.trimEnd()}\n\n${block}\n`;
    await writeFile(hookPath, finalContent, "utf8");
    await chmod(hookPath, 0o755);
    return {
      hookPath,
      installed: true,
      updated: true,
      strict,
      preservedUserLines: hasNonEmptyUserLines(withShebang),
    };
  }

  if (bounds !== null) {
    const existingBlock = lines.slice(bounds.startIndex, bounds.endIndex + 1).join("\n");
    const outsideContent = [
      ...lines.slice(0, bounds.startIndex),
      ...lines.slice(bounds.endIndex + 1),
    ].join("\n");
    const preservedUserLines = hasNonEmptyUserLines(outsideContent);

    if (existingBlock === block && !force) {
      await chmod(hookPath, 0o755);
      return {
        hookPath,
        installed: true,
        updated: false,
        strict,
        preservedUserLines,
      };
    }

    if (!force) {
      throw new Error(
        "swarm-forge pre-commit hook is already installed with different configuration. Pass --force to replace it.",
      );
    }

    const updatedLines = [
      ...lines.slice(0, bounds.startIndex),
      ...block.split("\n"),
      ...lines.slice(bounds.endIndex + 1),
    ];
    const finalContent = `${updatedLines.join("\n").replace(/\n+$/, "")}\n`;
    await writeFile(hookPath, finalContent, "utf8");
    await chmod(hookPath, 0o755);
    return {
      hookPath,
      installed: true,
      updated: true,
      strict,
      preservedUserLines,
    };
  }

  const trimmedExisting = existingRaw.trimEnd();
  const preservedUserLines = hasNonEmptyUserLines(trimmedExisting);
  let nextContent: string;
  if (trimmedExisting.length === 0) {
    nextContent = `#!/bin/sh\n\n${block}\n`;
  } else if (trimmedExisting.startsWith("#!")) {
    nextContent = `${trimmedExisting}\n\n${block}\n`;
  } else {
    nextContent = `#!/bin/sh\n${trimmedExisting}\n\n${block}\n`;
  }

  await writeFile(hookPath, nextContent, "utf8");
  await chmod(hookPath, 0o755);

  return {
    hookPath,
    installed: true,
    updated: true,
    strict,
    preservedUserLines,
  };
}

export async function uninstallPreCommitHook(
  options: Pick<HookCommandOptions, "dir"> = {},
): Promise<HookUninstallResult> {
  const rootDir = path.resolve(options.dir ?? process.cwd());
  const hooksDir = await assertGitHooksDir(rootDir);
  const hookPath = path.join(hooksDir, "pre-commit");

  if (!existsSync(hookPath)) {
    return {
      hookPath,
      removed: false,
      fileDeleted: false,
      preservedUserLines: false,
    };
  }

  const existingRaw = await readFile(hookPath, "utf8");
  const { remaining, removed } = stripMarkerBlock(existingRaw);

  if (!removed) {
    return {
      hookPath,
      removed: false,
      fileDeleted: false,
      preservedUserLines: hasNonEmptyUserLines(existingRaw),
    };
  }

  if (!hasNonEmptyUserLines(remaining)) {
    await unlink(hookPath);
    return {
      hookPath,
      removed: true,
      fileDeleted: true,
      preservedUserLines: false,
    };
  }

  await writeFile(hookPath, remaining, "utf8");
  await chmod(hookPath, 0o755);
  return {
    hookPath,
    removed: true,
    fileDeleted: false,
    preservedUserLines: true,
  };
}

export async function getPreCommitHookStatus(
  options: Pick<HookCommandOptions, "dir"> = {},
): Promise<HookStatusResult> {
  const rootDir = path.resolve(options.dir ?? process.cwd());
  const hooksDir = path.join(rootDir, ".git", "hooks");
  const hookPath = path.join(hooksDir, "pre-commit");
  const hooksDirExists = existsSync(hooksDir) && (await stat(hooksDir)).isDirectory();
  const hookFileExists = hooksDirExists && existsSync(hookPath);

  if (!hookFileExists) {
    return {
      rootDir,
      hooksDirExists,
      hookPath,
      hookFileExists: false,
      installed: false,
      strict: false,
      executable: false,
      hasCustomLines: false,
    };
  }

  const [rawContent, fileStat] = await Promise.all([readFile(hookPath, "utf8"), stat(hookPath)]);
  const executable = (fileStat.mode & 0o111) !== 0;
  const lines = normalizeNewlines(rawContent).split("\n");

  let bounds: { startIndex: number; endIndex: number } | null = null;
  try {
    bounds = findMarkerBounds(lines);
  } catch {
    bounds = null;
  }

  if (bounds === null) {
    return {
      rootDir,
      hooksDirExists,
      hookPath,
      hookFileExists: true,
      installed: false,
      strict: false,
      executable,
      hasCustomLines: hasNonEmptyUserLines(rawContent),
    };
  }

  const blockContent = lines.slice(bounds.startIndex, bounds.endIndex + 1).join("\n");
  const outsideContent = [
    ...lines.slice(0, bounds.startIndex),
    ...lines.slice(bounds.endIndex + 1),
  ].join("\n");

  return {
    rootDir,
    hooksDirExists,
    hookPath,
    hookFileExists: true,
    installed: true,
    strict: blockContent.includes("doctor --strict"),
    executable,
    hasCustomLines: hasNonEmptyUserLines(outsideContent),
  };
}

export async function runHookCommand(
  actionArg: string,
  options: HookCommandOptions = {},
): Promise<void> {
  const action = actionArg.trim().toLowerCase();
  if (action !== "install" && action !== "uninstall" && action !== "status") {
    logError(
      `Unsupported hook action '${actionArg}'. Expected 'install', 'uninstall', or 'status'.`,
    );
    process.exitCode = 1;
    return;
  }

  try {
    if (action === "install") {
      const result = await installPreCommitHook(options);
      const modeLabel = result.strict ? " (strict)" : "";
      if (result.updated) {
        logSuccess(`Installed swarm-forge pre-commit hook${modeLabel} at ${result.hookPath}`);
      } else {
        logSuccess(`swarm-forge pre-commit hook${modeLabel} is ready at ${result.hookPath}`);
      }
      if (result.preservedUserLines) {
        logInfo("Preserved existing custom pre-commit script lines.");
      }
      process.exitCode = 0;
      return;
    }

    if (action === "uninstall") {
      const result = await uninstallPreCommitHook(options);
      if (!result.removed) {
        logInfo(`No swarm-forge pre-commit hook block found at ${result.hookPath}.`);
      } else if (result.fileDeleted) {
        logSuccess(`Removed swarm-forge pre-commit hook and deleted ${result.hookPath}.`);
      } else {
        logSuccess(
          `Removed swarm-forge hook block from ${result.hookPath} while preserving custom lines.`,
        );
      }
      process.exitCode = 0;
      return;
    }

    const status = await getPreCommitHookStatus(options);
    console.log(pc.bold(pc.cyan("swarm-forge hook status")));
    console.log(
      formatKeyValueList([
        { label: "Workspace:", value: status.rootDir },
        { label: "Git Hooks Dir:", value: status.hooksDirExists ? "present" : "missing" },
        { label: "Hook Path:", value: status.hookPath },
        { label: "Installed:", value: status.installed ? pc.green("yes") : pc.yellow("no") },
        { label: "Mode:", value: status.strict ? "strict (doctor --strict)" : "standard (doctor)" },
        { label: "Executable:", value: status.executable ? pc.green("yes (0755)") : pc.red("no") },
        { label: "Custom Lines:", value: status.hasCustomLines ? "present" : "none" },
      ]),
    );
    if (!status.hooksDirExists) {
      logWarn("No '.git/hooks' directory found in this workspace.");
    }
    process.exitCode = 0;
  } catch (err) {
    logError(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}

export function registerHookCommand(program: Command): void {
  program
    .command("hook")
    .description("Manage a Git pre-commit hook running swarm-forge doctor")
    .argument("<action>", "Hook action: install, uninstall, or status")
    .option("-d, --dir <path>", "Workspace root directory", process.cwd())
    .option("--strict", "Run 'swarm-forge doctor --strict' in the pre-commit hook", false)
    .option("--force", "Replace an existing swarm-forge hook block", false)
    .action(async (action: string, options: HookCommandOptions) => {
      await runHookCommand(action, options);
    });
}
