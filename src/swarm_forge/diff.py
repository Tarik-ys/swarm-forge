"""Unified line diffing for generated IDE targets."""

from __future__ import annotations

import difflib
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path

from .adapters import AdapterContext, generate_for_targets
from .parser import LoadedWorkspace


@dataclass(slots=True)
class DiffLine:
    type: str  # "context" | "add" | "remove"
    content: str
    old_line_number: int | None = None
    new_line_number: int | None = None

    def to_dict(self) -> dict[str, object]:
        out: dict[str, object] = {"type": self.type, "content": self.content}
        if self.old_line_number is not None:
            out["oldLineNumber"] = self.old_line_number
        if self.new_line_number is not None:
            out["newLineNumber"] = self.new_line_number
        return out


@dataclass(slots=True)
class DiffHunk:
    header: str
    lines: list[DiffLine]

    def to_dict(self) -> dict[str, object]:
        return {
            "header": self.header,
            "lines": [line.to_dict() for line in self.lines],
        }


@dataclass(slots=True)
class FileDiffResult:
    target: str
    relative_path: str
    status: str  # "created" | "modified" | "unchanged"
    additions: int
    deletions: int
    hunks: list[DiffHunk]

    def to_dict(self) -> dict[str, object]:
        return {
            "target": self.target,
            "relativePath": self.relative_path,
            "status": self.status,
            "additions": self.additions,
            "deletions": self.deletions,
            "hunks": [h.to_dict() for h in self.hunks],
        }


def _split_lines(text: str) -> list[str]:
    if not text:
        return []
    normalized = text.replace("\r\n", "\n").replace("\r", "\n")
    if normalized.endswith("\n"):
        normalized = normalized[:-1]
    return normalized.split("\n")


def compute_line_diff(
    old_content: str, new_content: str, context_lines: int = 3
) -> tuple[int, int, list[DiffHunk]]:
    """Compute unified diff hunks and add/delete counts between two strings."""
    if old_content == new_content:
        return 0, 0, []

    old_lines = _split_lines(old_content)
    new_lines = _split_lines(new_content)
    n = max(0, context_lines)
    matcher = difflib.SequenceMatcher(a=old_lines, b=new_lines, autojunk=False)

    additions = 0
    deletions = 0
    hunks: list[DiffHunk] = []

    for group in matcher.get_grouped_opcodes(n):
        first, last = group[0], group[-1]
        old_start = first[1] + 1 if first[2] > first[1] else first[1]
        old_count = last[2] - first[1]
        new_start = first[3] + 1 if first[4] > first[3] else first[3]
        new_count = last[4] - first[3]
        header = f"@@ -{old_start},{old_count} +{new_start},{new_count} @@"
        hunk_lines: list[DiffLine] = []

        for tag, i1, i2, j1, j2 in group:
            if tag == "equal":
                for offset in range(i2 - i1):
                    hunk_lines.append(
                        DiffLine(
                            type="context",
                            content=old_lines[i1 + offset],
                            old_line_number=i1 + offset + 1,
                            new_line_number=j1 + offset + 1,
                        )
                    )
            else:
                if tag in ("replace", "delete"):
                    for idx in range(i1, i2):
                        deletions += 1
                        hunk_lines.append(
                            DiffLine(
                                type="remove",
                                content=old_lines[idx],
                                old_line_number=idx + 1,
                            )
                        )
                if tag in ("replace", "insert"):
                    for idx in range(j1, j2):
                        additions += 1
                        hunk_lines.append(
                            DiffLine(
                                type="add",
                                content=new_lines[idx],
                                new_line_number=idx + 1,
                            )
                        )
        hunks.append(DiffHunk(header=header, lines=hunk_lines))

    return additions, deletions, hunks


def diff_workspace_targets(
    workspace: LoadedWorkspace, targets: Sequence[str] | None = None
) -> list[FileDiffResult]:
    """Diff expected generated target files against files currently on disk."""
    root = Path(workspace.root_dir).resolve()
    ctx = AdapterContext(config=workspace.config, rules=workspace.rules, skills=workspace.skills)
    expected_files = generate_for_targets(ctx, targets)
    results: list[FileDiffResult] = []

    for gen in expected_files:
        full_path = (root / gen.relative_path).resolve()
        try:
            full_path.relative_to(root)
        except ValueError as exc:
            raise ValueError(
                f"Refusing to read outside workspace directory: '{gen.relative_path}'."
            ) from exc

        if not full_path.is_file():
            adds, dels, hunks = compute_line_diff("", gen.content)
            results.append(
                FileDiffResult(
                    target=gen.target,
                    relative_path=gen.relative_path,
                    status="created",
                    additions=adds,
                    deletions=dels,
                    hunks=hunks,
                )
            )
            continue

        existing = full_path.read_text(encoding="utf-8")
        if existing == gen.content:
            results.append(
                FileDiffResult(
                    target=gen.target,
                    relative_path=gen.relative_path,
                    status="unchanged",
                    additions=0,
                    deletions=0,
                    hunks=[],
                )
            )
        else:
            adds, dels, hunks = compute_line_diff(existing, gen.content)
            results.append(
                FileDiffResult(
                    target=gen.target,
                    relative_path=gen.relative_path,
                    status="modified",
                    additions=adds,
                    deletions=dels,
                    hunks=hunks,
                )
            )

    return results
