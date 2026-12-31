"""Zero-dependency token estimation and per-IDE budget analysis."""

from __future__ import annotations

import math
import re
from collections.abc import Sequence
from dataclasses import dataclass

from .adapters import AdapterContext, generate_for_targets
from .schema import RuleDocument, SkillDocument, SwarmConfig

DEFAULT_TARGET_TOKEN_LIMITS: dict[str, int] = {
    "antigravity": 6000,
    "cursor": 3500,
    "windsurf": 4000,
    "copilot": 4000,
    "claude": 5000,
    "agents-md": 4500,
    "gemini": 5000,
    "cline": 4000,
}

_UNIT_PATTERN = re.compile(
    r"[A-Z]+(?=[A-Z][a-z])|[A-Z]?[a-z]+|[A-Z]+|[0-9]{1,3}|[^\t\n\r -~]|[^\sA-Za-z0-9]+|\n{2,}"
)


@dataclass(slots=True)
class FileTokenStats:
    relative_path: str
    bytes: int
    lines: int
    words: int
    tokens: int

    def to_dict(self) -> dict[str, str | int]:
        return {
            "relativePath": self.relative_path,
            "bytes": self.bytes,
            "lines": self.lines,
            "words": self.words,
            "tokens": self.tokens,
        }


@dataclass(slots=True)
class TargetTokenReport:
    target: str
    files: list[FileTokenStats]
    total_bytes: int
    total_lines: int
    total_tokens: int
    budget_limit: int
    usage_percent: float
    status: str  # "ok" | "warning" | "exceeded"

    def to_dict(self) -> dict[str, object]:
        return {
            "target": self.target,
            "files": [f.to_dict() for f in self.files],
            "totalBytes": self.total_bytes,
            "totalLines": self.total_lines,
            "totalTokens": self.total_tokens,
            "budgetLimit": self.budget_limit,
            "usagePercent": self.usage_percent,
            "status": self.status,
        }


@dataclass(slots=True)
class SkillTokenStats:
    name: str
    bytes: int
    lines: int
    tokens: int

    def to_dict(self) -> dict[str, str | int]:
        return {
            "name": self.name,
            "bytes": self.bytes,
            "lines": self.lines,
            "tokens": self.tokens,
        }


@dataclass(slots=True)
class WorkspaceTokenReport:
    rules: FileTokenStats
    skills: list[SkillTokenStats]
    targets: list[TargetTokenReport]
    total_source_tokens: int
    heaviest_target: str | None
    exceeded_targets: list[str]
    warning_targets: list[str]

    def to_dict(self) -> dict[str, object]:
        return {
            "rules": self.rules.to_dict(),
            "skills": [s.to_dict() for s in self.skills],
            "targets": [t.to_dict() for t in self.targets],
            "totalSourceTokens": self.total_source_tokens,
            "heaviestTarget": self.heaviest_target,
            "exceededTargets": list(self.exceeded_targets),
            "warningTargets": list(self.warning_targets),
        }


def estimate_tokens(text: str) -> int:
    """Fast heuristic token estimator matching the v0.6.0 tokenization model."""
    if not text or not text.strip():
        return 0
    tokens = 0
    for match in _UNIT_PATTERN.finditer(text):
        chunk = match.group(0)
        code = ord(chunk[0])
        if (65 <= code <= 90) or (97 <= code <= 122):
            tokens += 1 if len(chunk) <= 7 else math.ceil(len(chunk) / 5)
        elif 48 <= code <= 57:
            tokens += 1
        elif code > 127:
            tokens += max(1, math.ceil(len(chunk.encode("utf-8")) / 2))
        elif chunk.startswith("\n"):
            tokens += 1
        else:
            tokens += math.ceil(len(chunk) / 2)
    return max(1, tokens)


def _count_lines(text: str) -> int:
    if not text:
        return 0
    normalized = text.replace("\r\n", "\n").replace("\r", "\n")
    if normalized.endswith("\n"):
        normalized = normalized[:-1]
    return len(normalized.split("\n"))


def _count_words(text: str) -> int:
    stripped = text.strip()
    return len(stripped.split()) if stripped else 0


def _compute_file_stats(relative_path: str, content: str) -> FileTokenStats:
    return FileTokenStats(
        relative_path=relative_path,
        bytes=len(content.encode("utf-8")),
        lines=_count_lines(content),
        words=_count_words(content),
        tokens=estimate_tokens(content),
    )


def _resolve_budget_limit(
    target: str, config: SwarmConfig, budget_override: int | None
) -> int:
    if budget_override is not None:
        return budget_override
    if config.budget is not None:
        per_target = config.budget.target_limits.get(target)
        if per_target is not None:
            return per_target
        return config.budget.max_tokens_per_target
    return DEFAULT_TARGET_TOKEN_LIMITS.get(target, 4000)


def analyze_workspace_tokens(
    config: SwarmConfig,
    rules: RuleDocument,
    skills: Sequence[SkillDocument],
    *,
    targets: Sequence[str] | None = None,
    budget_override: int | None = None,
) -> WorkspaceTokenReport:
    """Analyze token usage for source files and all configured/requested IDE targets."""
    rules_stats = _compute_file_stats(config.rules_file, rules.content)
    skill_stats = [
        SkillTokenStats(
            name=skill.frontmatter.name,
            bytes=len(skill.content.encode("utf-8")),
            lines=_count_lines(skill.content),
            tokens=estimate_tokens(skill.content),
        )
        for skill in skills
    ]
    total_source_tokens = rules_stats.tokens + sum(s.tokens for s in skill_stats)

    requested = targets if targets is not None else config.targets
    unique_targets: list[str] = []
    seen: set[str] = set()
    for target in requested:
        if target not in seen:
            seen.add(target)
            unique_targets.append(target)

    warn_threshold = config.budget.warn_threshold_percent if config.budget else 80.0
    target_reports: list[TargetTokenReport] = []
    exceeded: list[str] = []
    warnings: list[str] = []
    ctx = AdapterContext(config=config, rules=rules, skills=list(skills))

    for target in unique_targets:
        generated_files = generate_for_targets(ctx, [target])
        file_stats = [_compute_file_stats(f.relative_path, f.content) for f in generated_files]
        total_bytes = sum(f.bytes for f in file_stats)
        total_lines = sum(f.lines for f in file_stats)
        total_tokens = sum(f.tokens for f in file_stats)
        budget_limit = _resolve_budget_limit(target, config, budget_override)

        raw_percent = (total_tokens / budget_limit) * 100 if budget_limit > 0 else 0.0
        usage_percent = round(raw_percent, 1)

        status = "ok"
        if budget_limit > 0 and total_tokens > budget_limit:
            status = "exceeded"
            exceeded.append(target)
        elif budget_limit > 0 and raw_percent >= warn_threshold:
            status = "warning"
            warnings.append(target)

        target_reports.append(
            TargetTokenReport(
                target=target,
                files=file_stats,
                total_bytes=total_bytes,
                total_lines=total_lines,
                total_tokens=total_tokens,
                budget_limit=budget_limit,
                usage_percent=usage_percent,
                status=status,
            )
        )

    heaviest_target: str | None = None
    max_tokens = -1
    for rep in target_reports:
        if rep.total_tokens > max_tokens:
            max_tokens = rep.total_tokens
            heaviest_target = rep.target

    return WorkspaceTokenReport(
        rules=rules_stats,
        skills=skill_stats,
        targets=target_reports,
        total_source_tokens=total_source_tokens,
        heaviest_target=heaviest_target,
        exceeded_targets=exceeded,
        warning_targets=warnings,
    )
