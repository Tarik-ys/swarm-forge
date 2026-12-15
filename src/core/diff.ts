import { readFile } from "node:fs/promises";
import path from "node:path";
import { generateForTargets } from "../adapters/index.js";
import type { LoadedWorkspace } from "./parser.js";
import type { IdeTarget } from "./schema.js";

export interface DiffLine {
  type: "context" | "add" | "remove";
  content: string;
  oldLineNumber?: number;
  newLineNumber?: number;
}

export interface DiffHunk {
  header: string;
  lines: DiffLine[];
}

export interface FileDiffResult {
  target: IdeTarget;
  relativePath: string;
  status: "created" | "modified" | "unchanged";
  additions: number;
  deletions: number;
  hunks: DiffHunk[];
}

function splitLines(text: string): string[] {
  if (text.length === 0) {
    return [];
  }
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const stripped = normalized.endsWith("\n") ? normalized.slice(0, -1) : normalized;
  return stripped.split("\n");
}

function buildEditOperations(oldLines: string[], newLines: string[]): DiffLine[] {
  const totalOld = oldLines.length;
  const totalNew = newLines.length;

  let prefixLen = 0;
  while (
    prefixLen < totalOld &&
    prefixLen < totalNew &&
    oldLines[prefixLen] === newLines[prefixLen]
  ) {
    prefixLen += 1;
  }

  let oldEnd = totalOld;
  let newEnd = totalNew;
  while (
    oldEnd > prefixLen &&
    newEnd > prefixLen &&
    oldLines[oldEnd - 1] === newLines[newEnd - 1]
  ) {
    oldEnd -= 1;
    newEnd -= 1;
  }

  const ops: DiffLine[] = [];

  for (let i = 0; i < prefixLen; i += 1) {
    ops.push({
      type: "context",
      content: oldLines[i] ?? "",
      oldLineNumber: i + 1,
      newLineNumber: i + 1,
    });
  }

  const oldMid = oldLines.slice(prefixLen, oldEnd);
  const newMid = newLines.slice(prefixLen, newEnd);
  const m = oldMid.length;
  const n = newMid.length;

  if (m === 0 && n > 0) {
    for (let j = 0; j < n; j += 1) {
      ops.push({
        type: "add",
        content: newMid[j] ?? "",
        newLineNumber: prefixLen + j + 1,
      });
    }
  } else if (n === 0 && m > 0) {
    for (let i = 0; i < m; i += 1) {
      ops.push({
        type: "remove",
        content: oldMid[i] ?? "",
        oldLineNumber: prefixLen + i + 1,
      });
    }
  } else if (m > 0 && n > 0) {
    const cellCount = (m + 1) * (n + 1);
    // Use flat Int32Array DP matrix when within safe memory bounds; otherwise emit clean block diff
    if (cellCount <= 16_000_000) {
      const stride = n + 1;
      const dp = new Int32Array(cellCount);

      for (let i = m - 1; i >= 0; i -= 1) {
        for (let j = n - 1; j >= 0; j -= 1) {
          if (oldMid[i] === newMid[j]) {
            dp[i * stride + j] = 1 + dp[(i + 1) * stride + (j + 1)];
          } else {
            const down = dp[(i + 1) * stride + j];
            const right = dp[i * stride + (j + 1)];
            dp[i * stride + j] = down >= right ? down : right;
          }
        }
      }

      let i = 0;
      let j = 0;
      while (i < m && j < n) {
        if (oldMid[i] === newMid[j]) {
          ops.push({
            type: "context",
            content: oldMid[i] ?? "",
            oldLineNumber: prefixLen + i + 1,
            newLineNumber: prefixLen + j + 1,
          });
          i += 1;
          j += 1;
        } else if (dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)]) {
          ops.push({
            type: "remove",
            content: oldMid[i] ?? "",
            oldLineNumber: prefixLen + i + 1,
          });
          i += 1;
        } else {
          ops.push({
            type: "add",
            content: newMid[j] ?? "",
            newLineNumber: prefixLen + j + 1,
          });
          j += 1;
        }
      }

      while (i < m) {
        ops.push({
          type: "remove",
          content: oldMid[i] ?? "",
          oldLineNumber: prefixLen + i + 1,
        });
        i += 1;
      }
      while (j < n) {
        ops.push({
          type: "add",
          content: newMid[j] ?? "",
          newLineNumber: prefixLen + j + 1,
        });
        j += 1;
      }
    } else {
      for (let i = 0; i < m; i += 1) {
        ops.push({
          type: "remove",
          content: oldMid[i] ?? "",
          oldLineNumber: prefixLen + i + 1,
        });
      }
      for (let j = 0; j < n; j += 1) {
        ops.push({
          type: "add",
          content: newMid[j] ?? "",
          newLineNumber: prefixLen + j + 1,
        });
      }
    }
  }

  for (let idx = 0; idx < totalOld - oldEnd; idx += 1) {
    ops.push({
      type: "context",
      content: oldLines[oldEnd + idx] ?? "",
      oldLineNumber: oldEnd + idx + 1,
      newLineNumber: newEnd + idx + 1,
    });
  }

  return ops;
}

function findPrecedingOldLineNumber(ops: DiffLine[], beforeIndex: number): number {
  for (let idx = beforeIndex; idx >= 0; idx -= 1) {
    const lineNum = ops[idx]?.oldLineNumber;
    if (lineNum !== undefined) {
      return lineNum;
    }
  }
  return 0;
}

function findPrecedingNewLineNumber(ops: DiffLine[], beforeIndex: number): number {
  for (let idx = beforeIndex; idx >= 0; idx -= 1) {
    const lineNum = ops[idx]?.newLineNumber;
    if (lineNum !== undefined) {
      return lineNum;
    }
  }
  return 0;
}

export function computeLineDiff(
  oldContent: string,
  newContent: string,
  contextLines = 3,
): { additions: number; deletions: number; hunks: DiffHunk[] } {
  if (oldContent === newContent) {
    return { additions: 0, deletions: 0, hunks: [] };
  }

  const oldLines = splitLines(oldContent);
  const newLines = splitLines(newContent);
  const ops = buildEditOperations(oldLines, newLines);

  let additions = 0;
  let deletions = 0;
  const changedIndices: number[] = [];

  for (let idx = 0; idx < ops.length; idx += 1) {
    const op = ops[idx];
    if (op?.type === "add") {
      additions += 1;
      changedIndices.push(idx);
    } else if (op?.type === "remove") {
      deletions += 1;
      changedIndices.push(idx);
    }
  }

  if (changedIndices.length === 0) {
    return { additions: 0, deletions: 0, hunks: [] };
  }

  const ctx = Math.max(0, Math.floor(contextLines));
  const ranges: Array<{ start: number; end: number }> = [];

  for (const idx of changedIndices) {
    const start = Math.max(0, idx - ctx);
    const end = Math.min(ops.length - 1, idx + ctx);
    const prev = ranges[ranges.length - 1];
    if (prev && start <= prev.end + 1) {
      prev.end = Math.max(prev.end, end);
    } else {
      ranges.push({ start, end });
    }
  }

  const hunks: DiffHunk[] = ranges.map(({ start, end }) => {
    const lines = ops.slice(start, end + 1);
    let oldCount = 0;
    let newCount = 0;
    let firstOld: number | undefined;
    let firstNew: number | undefined;

    for (const line of lines) {
      if (line.type === "context" || line.type === "remove") {
        oldCount += 1;
        if (firstOld === undefined && line.oldLineNumber !== undefined) {
          firstOld = line.oldLineNumber;
        }
      }
      if (line.type === "context" || line.type === "add") {
        newCount += 1;
        if (firstNew === undefined && line.newLineNumber !== undefined) {
          firstNew = line.newLineNumber;
        }
      }
    }

    const oldStart = firstOld ?? (oldCount === 0 ? findPrecedingOldLineNumber(ops, start - 1) : 1);
    const newStart = firstNew ?? (newCount === 0 ? findPrecedingNewLineNumber(ops, start - 1) : 1);

    return {
      header: `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`,
      lines,
    };
  });

  return { additions, deletions, hunks };
}

function isEnoentError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: string }).code === "ENOENT"
  );
}

function resolveSafeWorkspacePath(rootDir: string, relativePath: string): string {
  const fullPath = path.resolve(rootDir, relativePath);
  const rel = path.relative(rootDir, fullPath);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Refusing to read outside workspace directory: '${relativePath}'.`);
  }
  return fullPath;
}

export async function diffWorkspaceTargets(
  workspace: LoadedWorkspace,
  targets?: IdeTarget[],
): Promise<FileDiffResult[]> {
  const expectedFiles = generateForTargets(
    {
      config: workspace.config,
      rules: workspace.rules,
      skills: workspace.skills,
    },
    targets,
  );

  const results: FileDiffResult[] = [];

  for (const expected of expectedFiles) {
    const fullPath = resolveSafeWorkspacePath(workspace.rootDir, expected.relativePath);
    let existingContent: string | null = null;

    try {
      existingContent = await readFile(fullPath, "utf8");
    } catch (err) {
      if (!isEnoentError(err)) {
        throw err;
      }
    }

    if (existingContent === null) {
      const diff = computeLineDiff("", expected.content);
      results.push({
        target: expected.target,
        relativePath: expected.relativePath,
        status: "created",
        additions: diff.additions,
        deletions: diff.deletions,
        hunks: diff.hunks,
      });
    } else if (existingContent === expected.content) {
      results.push({
        target: expected.target,
        relativePath: expected.relativePath,
        status: "unchanged",
        additions: 0,
        deletions: 0,
        hunks: [],
      });
    } else {
      const diff = computeLineDiff(existingContent, expected.content);
      results.push({
        target: expected.target,
        relativePath: expected.relativePath,
        status: "modified",
        additions: diff.additions,
        deletions: diff.deletions,
        hunks: diff.hunks,
      });
    }
  }

  return results;
}
