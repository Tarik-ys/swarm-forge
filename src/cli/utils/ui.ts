import * as clack from "@clack/prompts";
import pc from "picocolors";
import type { DriftItem, FileDiffResult, ValidationDiagnostic } from "../../core/index.js";

export type BadgeStatus =
  | "ok"
  | "warn"
  | "error"
  | "info"
  | "created"
  | "updated"
  | "unchanged"
  | "missing"
  | "outdated"
  | "synced"
  | "skipped";

const ANSI_ESCAPE_PATTERN = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

export function stripAnsi(input: string): string {
  return input.replace(ANSI_ESCAPE_PATTERN, "");
}

export function visibleLength(input: string): number {
  return stripAnsi(input).length;
}

export function padRightVisible(input: string, width: number): string {
  const gap = Math.max(0, width - visibleLength(input));
  return `${input}${" ".repeat(gap)}`;
}

export function printBanner(title = "swarm-forge", subtitle?: string): void {
  const header = subtitle
    ? `${pc.bold(pc.cyan(title))} ${pc.dim(`— ${subtitle}`)}`
    : pc.bold(pc.cyan(title));
  clack.intro(header);
}

export function printOutro(message: string): void {
  clack.outro(pc.green(message));
}

export function formatStatusBadge(status: BadgeStatus): string {
  switch (status) {
    case "ok":
      return pc.bold(pc.green("[OK]"));
    case "synced":
      return pc.bold(pc.green("[SYNCED]"));
    case "created":
      return pc.bold(pc.green("[CREATED]"));
    case "updated":
      return pc.bold(pc.yellow("[UPDATED]"));
    case "unchanged":
      return pc.dim("[UNCHANGED]");
    case "warn":
      return pc.bold(pc.yellow("[WARN]"));
    case "outdated":
      return pc.bold(pc.yellow("[OUTDATED]"));
    case "error":
      return pc.bold(pc.red("[ERROR]"));
    case "missing":
      return pc.bold(pc.red("[MISSING]"));
    case "info":
      return pc.bold(pc.blue("[INFO]"));
    case "skipped":
      return pc.dim("[SKIPPED]");
  }
}

export function formatDiagnostic(diagnostic: ValidationDiagnostic): string {
  const badge =
    diagnostic.severity === "error"
      ? formatStatusBadge("error")
      : diagnostic.severity === "warning"
        ? formatStatusBadge("warn")
        : formatStatusBadge("info");

  const lines = [
    `${badge} ${pc.bold(diagnostic.code)} ${diagnostic.message}`,
    `  ${pc.dim(`source: ${diagnostic.source}`)}`,
  ];

  if (diagnostic.suggestion) {
    lines.push(`  ${pc.cyan("suggestion:")} ${diagnostic.suggestion}`);
  }

  return lines.join("\n");
}

export function formatDriftItem(item: DriftItem): string {
  const badge = formatStatusBadge(item.status);
  return `${badge} ${pc.cyan(item.target.padEnd(11))} ${item.relativePath}`;
}

export function formatTable(headers: string[], rows: string[][]): string {
  const columnCount = headers.length;
  const widths = Array.from({ length: columnCount }, (_, index) =>
    visibleLength(headers[index] ?? ""),
  );

  for (const row of rows) {
    for (let i = 0; i < columnCount; i += 1) {
      const cell = row[i] ?? "";
      const width = visibleLength(cell);
      if (width > widths[i]) {
        widths[i] = width;
      }
    }
  }

  const headerLine = headers
    .map((header, index) => pc.bold(padRightVisible(header, widths[index])))
    .join("  ");
  const separatorLine = widths.map((width) => pc.dim("-".repeat(width))).join("  ");
  const bodyLines = rows.map((row) =>
    Array.from({ length: columnCount }, (_, index) =>
      padRightVisible(row[index] ?? "", widths[index]),
    ).join("  "),
  );

  return [headerLine, separatorLine, ...bodyLines].join("\n");
}

export function formatKeyValueList(items: Array<{ label: string; value: string }>): string {
  const maxLabel = items.reduce((max, item) => Math.max(max, item.label.length), 0);
  return items
    .map((item) => `  ${pc.dim(item.label.padEnd(maxLabel + 1))} ${item.value}`)
    .join("\n");
}

export function logInfo(message: string): void {
  console.log(`${formatStatusBadge("info")} ${message}`);
}

export function logSuccess(message: string): void {
  console.log(`${formatStatusBadge("ok")} ${message}`);
}

export function logWarn(message: string): void {
  console.warn(`${formatStatusBadge("warn")} ${message}`);
}

export function logError(message: string): void {
  console.error(`${formatStatusBadge("error")} ${message}`);
}

export function handlePromptCancel(value: unknown, message = "Operation cancelled."): never {
  if (clack.isCancel(value)) {
    clack.cancel(message);
    process.exit(0);
  }
  throw new Error(message);
}

export function renderProgressBar(percent: number, width = 20): string {
  const safeWidth = Math.max(4, Math.floor(width));
  const safePercent = Number.isFinite(percent) ? Math.max(0, percent) : 0;
  const clamped = Math.min(100, safePercent);
  const filledCount = Math.round((clamped / 100) * safeWidth);
  const emptyCount = Math.max(0, safeWidth - filledCount);
  const bar = `[${"#".repeat(filledCount)}${"-".repeat(emptyCount)}]`;

  if (safePercent >= 100) {
    return pc.red(bar);
  }
  if (safePercent >= 80) {
    return pc.yellow(bar);
  }
  return pc.green(bar);
}

export function formatUnifiedDiff(diff: FileDiffResult): string {
  const statusLabel =
    diff.status === "created"
      ? pc.green("(created)")
      : diff.status === "modified"
        ? pc.yellow(`(modified: +${diff.additions} -${diff.deletions})`)
        : pc.dim("(unchanged)");

  const headerLine = `${pc.bold(pc.cyan(`[${diff.target}]`))} ${pc.bold(diff.relativePath)} ${statusLabel}`;

  if (diff.status === "unchanged" && diff.hunks.length === 0) {
    return headerLine;
  }

  const lines: string[] = [
    headerLine,
    pc.bold(diff.status === "created" ? "--- /dev/null" : `--- a/${diff.relativePath}`),
    pc.bold(`+++ b/${diff.relativePath}`),
  ];

  for (const hunk of diff.hunks) {
    lines.push(pc.cyan(hunk.header));
    for (const line of hunk.lines) {
      switch (line.type) {
        case "add":
          lines.push(pc.green(`+${line.content}`));
          break;
        case "remove":
          lines.push(pc.red(`-${line.content}`));
          break;
        case "context":
          lines.push(pc.dim(` ${line.content}`));
          break;
      }
    }
  }

  return lines.join("\n");
}
