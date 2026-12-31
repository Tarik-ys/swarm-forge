"""Idempotent rules Markdown optimizer preserving YAML frontmatter and fenced code blocks."""

from __future__ import annotations

import re
from dataclasses import dataclass

from .diff import DiffHunk, compute_line_diff
from .tokens import estimate_tokens

_FILLER_RULES: tuple[tuple[re.Pattern[str], str, bool], ...] = (
    (re.compile(r"^please make sure to always\s+", re.I), "Always ", False),
    (re.compile(r"^please make sure that you always\s+", re.I), "Always ", False),
    (re.compile(r"^please ensure that you always\s+", re.I), "Always ", False),
    (re.compile(r"^please ensure to always\s+", re.I), "Always ", False),
    (re.compile(r"^it is very important that you always\s+", re.I), "Always ", False),
    (re.compile(r"^it is important that you always\s+", re.I), "Always ", False),
    (re.compile(r"^it is crucial that you always\s+", re.I), "Always ", False),
    (re.compile(r"^it is essential that you always\s+", re.I), "Always ", False),
    (re.compile(r"^you should always make sure to\s+", re.I), "Always ", False),
    (re.compile(r"^make sure that you always\s+", re.I), "Always ", False),
    (re.compile(r"^make sure to always\s+", re.I), "Always ", False),
    (re.compile(r"^always make sure to\s+", re.I), "Always ", False),
    (re.compile(r"^remember to always\s+", re.I), "Always ", False),
    (re.compile(r"^be sure to always\s+", re.I), "Always ", False),
    (re.compile(r"^please always\s+", re.I), "Always ", False),
    (re.compile(r"^please never\s+", re.I), "Never ", False),
    (re.compile(r"^please ensure that you\s+", re.I), "Ensure ", False),
    (re.compile(r"^please ensure to\s+", re.I), "Ensure ", False),
    (re.compile(r"^it is very important that you\s+", re.I), "", True),
    (re.compile(r"^it is important that you\s+", re.I), "", True),
    (re.compile(r"^it is crucial that you\s+", re.I), "", True),
    (re.compile(r"^it is essential that you\s+", re.I), "", True),
    (re.compile(r"^please make sure that you\s+", re.I), "", True),
    (re.compile(r"^please make sure to\s+", re.I), "", True),
    (re.compile(r"^please be sure to\s+", re.I), "", True),
    (re.compile(r"^please note that\s+", re.I), "", True),
)

_LIST_PREFIX_RE = re.compile(
    r"^([ \t]*(?:>[ \t]*)*(?:(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)?)(.*)$"
)
_BULLET_LINE_RE = re.compile(r"^([ \t]*)(?:[-*+]|\d+[.)])[ \t]+\S")
_HEADING_RE = re.compile(r"^ {0,3}#{1,6}[ \t]+")
_HR_RE = re.compile(r"^ {0,3}(?:(?:-[ \t]*){3,}|(?:_[ \t]*){3,}|(?:\*[ \t]*){3,})$")
_TABLE_ROW_RE = re.compile(r"^ {0,3}\|")
_HTML_LINE_RE = re.compile(r"^ {0,3}(?:<!--|</?[a-zA-Z])")
_EMPTY_BQ_RE = re.compile(r"^ {0,3}>[ \t]*$")
_FM_DELIM_RE = re.compile(r"^---[ \t]*$")
_BACKTICK_FENCE_RE = re.compile(r"^ {0,3}(`{3,})([^`]*)$")
_TILDE_FENCE_RE = re.compile(r"^ {0,3}(~{3,})(.*)$")


@dataclass(slots=True)
class OptimizationStats:
    original_bytes: int
    optimized_bytes: int
    original_lines: int
    optimized_lines: int
    original_tokens: int
    optimized_tokens: int
    saved_tokens: int
    saved_percent: float
    duplicate_lines_removed: int
    blank_lines_collapsed: int
    trailing_whitespace_trimmed: int
    filler_phrases_trimmed: int

    def to_dict(self) -> dict[str, int | float]:
        return {
            "originalBytes": self.original_bytes,
            "optimizedBytes": self.optimized_bytes,
            "originalLines": self.original_lines,
            "optimizedLines": self.optimized_lines,
            "originalTokens": self.original_tokens,
            "optimizedTokens": self.optimized_tokens,
            "savedTokens": self.saved_tokens,
            "savedPercent": self.saved_percent,
            "duplicateLinesRemoved": self.duplicate_lines_removed,
            "blankLinesCollapsed": self.blank_lines_collapsed,
            "trailingWhitespaceTrimmed": self.trailing_whitespace_trimmed,
            "fillerPhrasesTrimmed": self.filler_phrases_trimmed,
        }


@dataclass(slots=True)
class OptimizationResult:
    original: str
    optimized: str
    changed: bool
    stats: OptimizationStats
    additions: int
    deletions: int
    hunks: list[DiffHunk]


def _count_lines(text: str) -> int:
    if not text:
        return 0
    normalized = text.replace("\r\n", "\n").replace("\r", "\n")
    if normalized.endswith("\n"):
        normalized = normalized[:-1]
    return len(normalized.split("\n"))


def _cap_first(text: str) -> str:
    if text and "a" <= text[0] <= "z":
        return text[0].upper() + text[1:]
    return text


def _is_structural(line: str) -> bool:
    return bool(
        _HEADING_RE.match(line)
        or _HR_RE.match(line)
        or _TABLE_ROW_RE.match(line)
        or _HTML_LINE_RE.match(line)
        or _EMPTY_BQ_RE.match(line)
    )


def _trim_filler_prefixes(line: str) -> tuple[str, int]:
    if _HEADING_RE.match(line) or _HR_RE.match(line) or _TABLE_ROW_RE.match(line) or _HTML_LINE_RE.match(line):
        return line, 0
    prefix_match = _LIST_PREFIX_RE.match(line)
    if not prefix_match:
        return line, 0
    prefix = prefix_match.group(1)
    body = prefix_match.group(2)
    trimmed_count = 0

    for _ in range(8):
        matched_any = False
        for pattern, replacement, cap_next in _FILLER_RULES:
            m = pattern.match(body)
            if m:
                remainder = body[m.end() :]
                if not remainder:
                    continue
                body = replacement + (_cap_first(remainder) if cap_next else remainder)
                trimmed_count += 1
                matched_any = True
                break
        if not matched_any:
            break

    return (f"{prefix}{body}" if trimmed_count > 0 else line), trimmed_count


def _detect_frontmatter_end(lines: list[str]) -> int:
    if not lines or not _FM_DELIM_RE.match(lines[0]):
        return -1
    for i in range(1, len(lines)):
        if _FM_DELIM_RE.match(lines[i]):
            return i
    return -1


def optimize_rules_markdown(raw_markdown: str) -> OptimizationResult:
    """Trim filler phrases, collapse blank lines, and deduplicate directives idempotently."""
    if not raw_markdown:
        return OptimizationResult(
            original=raw_markdown,
            optimized="",
            changed=False,
            stats=OptimizationStats(0, 0, 0, 0, 0, 0, 0, 0.0, 0, 0, 0, 0),
            additions=0,
            deletions=0,
            hunks=[],
        )

    normalized = raw_markdown.replace("\r\n", "\n").replace("\r", "\n")
    has_trailing_nl = normalized.endswith("\n")
    raw_lines = (normalized[:-1] if has_trailing_nl else normalized).split("\n")
    fm_end = _detect_frontmatter_end(raw_lines)

    dup_removed = 0
    blanks_collapsed = 0
    trailing_trimmed = 0
    filler_trimmed = 0

    active_fence: tuple[str, int] | None = None
    seen_bullets: dict[int, set[str]] = {}
    seen_directives: set[str] = set()
    first_pass: list[tuple[str, bool]] = []

    for idx, raw_line in enumerate(raw_lines):
        if fm_end != -1 and idx <= fm_end:
            trimmed = raw_line.rstrip(" \t")
            if len(trimmed) != len(raw_line):
                trailing_trimmed += 1
            first_pass.append((trimmed, True))
            continue

        if active_fence is not None:
            first_pass.append((raw_line, True))
            fc, fl = active_fence
            if re.match(rf"^ {{0,3}}{re.escape(fc)}{{{fl},}}[ \t]*$", raw_line):
                active_fence = None
            continue

        bt = _BACKTICK_FENCE_RE.match(raw_line)
        if bt:
            active_fence = ("`", len(bt.group(1)))
            first_pass.append((raw_line, True))
            continue

        tl = _TILDE_FENCE_RE.match(raw_line)
        if tl:
            active_fence = ("~", len(tl.group(1)))
            first_pass.append((raw_line, True))
            continue

        line = raw_line.rstrip(" \t")
        if len(line) != len(raw_line):
            trailing_trimmed += 1

        if not line:
            first_pass.append(("", False))
            continue

        if _HEADING_RE.match(line):
            seen_bullets = {}
            seen_directives = set()
            first_pass.append((line, False))
            continue

        if _is_structural(line):
            first_pass.append((line, False))
            continue

        line, t_count = _trim_filler_prefixes(line)
        filler_trimmed += t_count

        b_match = _BULLET_LINE_RE.match(line)
        if b_match:
            indent = len(b_match.group(1))
            for existing_indent in list(seen_bullets.keys()):
                if existing_indent > indent:
                    del seen_bullets[existing_indent]
            bucket = seen_bullets.setdefault(indent, set())
            if line in bucket:
                dup_removed += 1
                continue
            bucket.add(line)
            first_pass.append((line, False))
            continue

        if line in seen_directives:
            dup_removed += 1
            continue
        seen_directives.add(line)
        first_pass.append((line, False))

    collapsed: list[tuple[str, bool]] = []
    consec_blanks = 0
    for text, protected in first_pass:
        if protected:
            consec_blanks = 0
            collapsed.append((text, protected))
            continue
        if not text:
            consec_blanks += 1
            if consec_blanks > 1:
                blanks_collapsed += 1
                continue
            collapsed.append(("", False))
            continue
        consec_blanks = 0
        collapsed.append((text, False))

    while collapsed and not collapsed[-1][1] and collapsed[-1][0] == "":
        collapsed.pop()
        blanks_collapsed += 1

    optimized = "" if not collapsed else "\n".join(text for text, _ in collapsed) + "\n"
    orig_bytes = len(raw_markdown.encode("utf-8"))
    opt_bytes = len(optimized.encode("utf-8"))
    orig_tokens = estimate_tokens(raw_markdown)
    opt_tokens = estimate_tokens(optimized)
    saved_tokens = orig_tokens - opt_tokens
    saved_pct = round((saved_tokens / orig_tokens) * 100, 1) if orig_tokens > 0 else 0.0
    adds, dels, hunks = compute_line_diff(raw_markdown, optimized)

    return OptimizationResult(
        original=raw_markdown,
        optimized=optimized,
        changed=optimized != raw_markdown,
        stats=OptimizationStats(
            original_bytes=orig_bytes,
            optimized_bytes=opt_bytes,
            original_lines=_count_lines(raw_markdown),
            optimized_lines=_count_lines(optimized),
            original_tokens=orig_tokens,
            optimized_tokens=opt_tokens,
            saved_tokens=saved_tokens,
            saved_percent=saved_pct,
            duplicate_lines_removed=dup_removed,
            blank_lines_collapsed=blanks_collapsed,
            trailing_whitespace_trimmed=trailing_trimmed,
            filler_phrases_trimmed=filler_trimmed,
        ),
        additions=adds,
        deletions=dels,
        hunks=hunks,
    )
