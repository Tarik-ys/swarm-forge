import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { generateForTargets } from "../src/adapters/index.js";
import { computeLineDiff, diffWorkspaceTargets, loadWorkspace } from "../src/core/index.js";

const tempDirs: string[] = [];

function createTempDir(prefix = "swarm-forge-diff-"): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("computeLineDiff", () => {
  it("returns zero additions, deletions, and hunks for identical content", () => {
    const diff = computeLineDiff("alpha\nbeta\ngamma\n", "alpha\nbeta\ngamma\n");
    expect(diff.additions).toBe(0);
    expect(diff.deletions).toBe(0);
    expect(diff.hunks).toEqual([]);
  });

  it("computes created-file diffs cleanly from empty content", () => {
    const diff = computeLineDiff("", "# Header\n\nLine two\n");
    expect(diff.additions).toBe(3);
    expect(diff.deletions).toBe(0);
    expect(diff.hunks).toHaveLength(1);
    expect(diff.hunks[0]?.header).toBe("@@ -0,0 +1,3 @@");
    expect(diff.hunks[0]?.lines.every((line) => line.type === "add")).toBe(true);
    expect(diff.hunks[0]?.lines.map((line) => line.newLineNumber)).toEqual([1, 2, 3]);
  });

  it("computes modified hunks with context lines, line numbers, and hunk headers", () => {
    const oldText = ["line 1", "line 2", "line 3", "old line 4", "line 5", "line 6", ""].join("\n");
    const newText = [
      "line 1",
      "line 2",
      "line 3",
      "new line 4",
      "inserted line",
      "line 5",
      "line 6",
      "",
    ].join("\n");

    const diff = computeLineDiff(oldText, newText, 2);
    expect(diff.additions).toBe(2);
    expect(diff.deletions).toBe(1);
    expect(diff.hunks).toHaveLength(1);

    const hunk = diff.hunks[0];
    expect(hunk?.header).toBe("@@ -2,5 +2,6 @@");
    expect(hunk?.lines.filter((line) => line.type === "context")).toHaveLength(4);
    expect(
      hunk?.lines.some((line) => line.type === "remove" && line.content === "old line 4"),
    ).toBe(true);
    expect(hunk?.lines.some((line) => line.type === "add" && line.content === "new line 4")).toBe(
      true,
    );
    expect(
      hunk?.lines.some((line) => line.type === "add" && line.content === "inserted line"),
    ).toBe(true);
  });

  it("splits distant changes into separate hunks when outside contextLines", () => {
    const baseLines = Array.from({ length: 14 }, (_, idx) => `row ${idx + 1}`);
    const updatedLines = [...baseLines];
    updatedLines[1] = "row 2 modified";
    updatedLines[12] = "row 13 modified";

    const diff = computeLineDiff(`${baseLines.join("\n")}\n`, `${updatedLines.join("\n")}\n`, 1);
    expect(diff.additions).toBe(2);
    expect(diff.deletions).toBe(2);
    expect(diff.hunks).toHaveLength(2);
    expect(diff.hunks[0]?.header).toMatch(/^@@ -\d+,\d+ \+\d+,\d+ @@$/);
    expect(diff.hunks[1]?.header).toMatch(/^@@ -\d+,\d+ \+\d+,\d+ @@$/);
  });

  it("normalizes CRLF vs LF differences consistently when generating diff lines", () => {
    const diff = computeLineDiff("first\r\nsecond\r\n", "first\nsecond updated\n", 1);
    expect(diff.additions).toBe(1);
    expect(diff.deletions).toBe(1);
    expect(diff.hunks[0]?.header).toBe("@@ -1,2 +1,2 @@");
  });
});

describe("diffWorkspaceTargets", () => {
  it("reports created, unchanged, and modified target files accurately", async () => {
    const root = createTempDir();

    writeFileSync(
      path.join(root, "swarm.config.yaml"),
      [
        'version: "1.0"',
        "project:",
        "  name: diff-demo",
        "  language: TypeScript",
        "targets:",
        "  - claude",
        "  - agents-md",
        "  - cline",
        "agents:",
        "  - id: coder",
        "    name: Coder",
        "    description: Implements features",
        "    permissions: [read, write]",
      ].join("\n"),
      "utf8",
    );

    writeFileSync(
      path.join(root, "rules.md"),
      [
        "---",
        "title: Diff Demo Rules",
        "description: Rules for diff engine integration test.",
        "permissions: [read, write]",
        "---",
        "# Standards",
        "",
        "Keep every target file deterministic.",
      ].join("\n"),
      "utf8",
    );

    const workspace = await loadWorkspace(root);

    // 1. Before initial sync: all files are created
    const initialDiffs = await diffWorkspaceTargets(workspace);
    expect(initialDiffs).toHaveLength(3);
    expect(initialDiffs.every((item) => item.status === "created")).toBe(true);
    expect(initialDiffs.every((item) => item.additions > 0 && item.hunks.length > 0)).toBe(true);

    // 2. Write generated outputs to disk: all files are unchanged
    const expectedFiles = generateForTargets({
      config: workspace.config,
      rules: workspace.rules,
      skills: workspace.skills,
    });
    for (const file of expectedFiles) {
      const dest = path.join(root, file.relativePath);
      mkdirSync(path.dirname(dest), { recursive: true });
      writeFileSync(dest, file.content, "utf8");
    }

    const syncedDiffs = await diffWorkspaceTargets(workspace);
    expect(syncedDiffs.every((item) => item.status === "unchanged")).toBe(true);
    expect(syncedDiffs.every((item) => item.additions === 0 && item.deletions === 0)).toBe(true);

    // 3. Modify AGENTS.md on disk and verify targeted filtering
    writeFileSync(path.join(root, "AGENTS.md"), "# Outdated Agents File\n", "utf8");
    const modifiedDiffs = await diffWorkspaceTargets(workspace);
    const agentsItem = modifiedDiffs.find((item) => item.relativePath === "AGENTS.md");
    const claudeItem = modifiedDiffs.find((item) => item.relativePath === "CLAUDE.md");
    expect(agentsItem?.status).toBe("modified");
    expect(agentsItem?.additions).toBeGreaterThan(0);
    expect(agentsItem?.deletions).toBe(1);
    expect(agentsItem?.hunks.length).toBeGreaterThan(0);
    expect(claudeItem?.status).toBe("unchanged");

    const filteredDiffs = await diffWorkspaceTargets(workspace, ["cline"]);
    expect(filteredDiffs).toHaveLength(1);
    expect(filteredDiffs[0]?.target).toBe("cline");
    expect(filteredDiffs[0]?.status).toBe("unchanged");
  });
});
