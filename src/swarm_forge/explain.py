"""POSIX glob matching and per-file context explanation with token savings calculation."""

from __future__ import annotations

import re
from dataclasses import dataclass

from .parser import LoadedWorkspace
from .tokens import estimate_tokens

_REGEX_META_RE = re.compile(r"[.+^$()|\[\]{}\\]")


@dataclass(slots=True)
class ExplainedRule:
    id: str
    title: str
    matched: bool
    always_apply: bool
    matched_globs: list[str]
    all_globs: list[str]
    tokens: int
    reason: str

    def to_dict(self) -> dict[str, object]:
        return {
            "id": self.id,
            "title": self.title,
            "matched": self.matched,
            "alwaysApply": self.always_apply,
            "matchedGlobs": list(self.matched_globs),
            "allGlobs": list(self.all_globs),
            "tokens": self.tokens,
            "reason": self.reason,
        }


@dataclass(slots=True)
class ExplainedSkill:
    name: str
    version: str
    matched: bool
    matched_patterns: list[str]
    applies_to: list[str]
    permissions: list[str]
    triggers: list[str]
    tokens: int
    reason: str

    def to_dict(self) -> dict[str, object]:
        return {
            "name": self.name,
            "version": self.version,
            "matched": self.matched,
            "matchedPatterns": list(self.matched_patterns),
            "appliesTo": list(self.applies_to),
            "permissions": list(self.permissions),
            "triggers": list(self.triggers),
            "tokens": self.tokens,
            "reason": self.reason,
        }


@dataclass(slots=True)
class ExplainedAgent:
    id: str
    name: str
    matched: bool
    matched_focus: list[str]
    focus: list[str]
    permissions: list[str]
    skills: list[str]
    is_read_only: bool

    def to_dict(self) -> dict[str, object]:
        return {
            "id": self.id,
            "name": self.name,
            "matched": self.matched,
            "matchedFocus": list(self.matched_focus),
            "focus": list(self.focus),
            "permissions": list(self.permissions),
            "skills": list(self.skills),
            "isReadOnly": self.is_read_only,
        }


@dataclass(slots=True)
class ExplainResult:
    file_path: str
    rule: ExplainedRule
    skills: list[ExplainedSkill]
    agents: list[ExplainedAgent]
    matched_skill_count: int
    total_skill_count: int
    matched_agent_count: int
    total_agent_count: int
    matched_tokens: int
    total_workspace_tokens: int
    saved_tokens: int
    savings_percent: float

    def to_dict(self) -> dict[str, object]:
        return {
            "filePath": self.file_path,
            "rule": self.rule.to_dict(),
            "skills": [s.to_dict() for s in self.skills],
            "agents": [a.to_dict() for a in self.agents],
            "matchedSkillCount": self.matched_skill_count,
            "totalSkillCount": self.total_skill_count,
            "matchedAgentCount": self.matched_agent_count,
            "totalAgentCount": self.total_agent_count,
            "matchedTokens": self.matched_tokens,
            "totalWorkspaceTokens": self.total_workspace_tokens,
            "savedTokens": self.saved_tokens,
            "savingsPercent": self.savings_percent,
        }


def normalize_posix_path(file_path: str) -> str:
    """Normalize a file path to forward slashes without leading `./` or trailing `/`."""
    normalized = re.sub(r"/+", "/", file_path.strip().replace("\\", "/"))
    while normalized.startswith("./"):
        normalized = normalized[2:]
    if normalized.endswith("/"):
        normalized = normalized.rstrip("/")
    return normalized


def _escape_char(ch: str) -> str:
    return f"\\{ch}" if _REGEX_META_RE.match(ch) else ch


def _find_matching_brace(text: str, open_idx: int) -> int:
    depth = 0
    i = open_idx
    while i < len(text):
        ch = text[i]
        if ch == "\\":
            i += 2
            continue
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return i
        i += 1
    return -1


def _split_brace_alts(content: str) -> list[str]:
    parts: list[str] = []
    cur: list[str] = []
    depth = 0
    i = 0
    while i < len(content):
        ch = content[i]
        if ch == "\\" and i + 1 < len(content):
            cur.append(ch + content[i + 1])
            i += 2
            continue
        if ch == "{":
            depth += 1
            cur.append(ch)
        elif ch == "}":
            depth = max(0, depth - 1)
            cur.append(ch)
        elif ch == "," and depth == 0:
            parts.append("".join(cur))
            cur = []
        else:
            cur.append(ch)
        i += 1
    parts.append("".join(cur))
    return parts


def _parse_char_class(pattern: str, open_idx: int) -> tuple[str, int] | None:
    i = open_idx + 1
    if i >= len(pattern):
        return None
    negated = pattern[i] in ("!", "^")
    if negated:
        i += 1
    content_start = i
    if i < len(pattern) and pattern[i] == "]":
        i += 1
    while i < len(pattern):
        ch = pattern[i]
        if ch == "\\" and i + 1 < len(pattern):
            i += 2
            continue
        if ch == "]":
            raw_content = pattern[content_start:i].replace("/", r"\/")
            regex = f"[^/{raw_content}]" if negated else f"(?!\\/)[{raw_content}]"
            return regex, i + 1
        i += 1
    return None


def _glob_to_regex(pattern: str) -> str:
    result: list[str] = []
    i = 0
    length = len(pattern)
    while i < length:
        ch = pattern[i]
        if ch == "\\":
            if i + 1 < length:
                result.append(_escape_char(pattern[i + 1]))
                i += 2
            else:
                result.append("\\\\")
                i += 1
            continue
        if ch == "*":
            end = i
            while end < length and pattern[end] == "*":
                end += 1
            if end - i >= 2:
                at_start = i == 0 or pattern[i - 1] == "/"
                followed_slash = end < length and pattern[end] == "/"
                if at_start and followed_slash:
                    result.append("(?:.*/)?")
                    i = end + 1
                else:
                    result.append(".*")
                    i = end
            else:
                result.append("[^/]*")
                i = end
            continue
        if ch == "?":
            result.append("[^/]")
            i += 1
            continue
        if ch == "{":
            close_idx = _find_matching_brace(pattern, i)
            if close_idx != -1:
                inner = pattern[i + 1 : close_idx]
                alts = [_glob_to_regex(p) for p in _split_brace_alts(inner)]
                result.append(f"(?:{'|'.join(alts)})")
                i = close_idx + 1
                continue
        if ch == "[":
            parsed = _parse_char_class(pattern, i)
            if parsed is not None:
                result.append(parsed[0])
                i = parsed[1]
                continue
        result.append(_escape_char(ch))
        i += 1
    return "".join(result)


def matches_glob(file_path: str, pattern: str) -> bool:
    """Strict case-sensitive POSIX glob matcher supporting **, *, ?, {a,b}, [a-z]."""
    target = normalize_posix_path(file_path).lstrip("/")
    if not target:
        return False

    pat = re.sub(r"/+", "/", pattern.strip().replace("\\", "/"))
    while pat.startswith("./"):
        pat = pat[2:]
    pat = pat.lstrip("/")
    if not pat:
        return False
    if pat.endswith("/"):
        pat += "**"

    return bool(re.match(rf"^{_glob_to_regex(pat)}$", target))


def _matches_agent_focus(
    norm_path: str, segments_lower: list[str], focus_item: str, matched_tags: set[str]
) -> bool:
    trimmed = focus_item.strip()
    if not trimmed:
        return False
    if matches_glob(norm_path, trimmed):
        return True
    if "/" not in trimmed and "*" not in trimmed:
        kw = trimmed.lower()
        return kw in segments_lower or kw in matched_tags
    return False


def explain_file_context(workspace: LoadedWorkspace, file_path: str) -> ExplainResult:
    """Explain which rule, skills, agents, and estimated tokens apply to `file_path`."""
    norm_path = normalize_posix_path(file_path)
    segments_lower = [seg.lower() for seg in norm_path.lstrip("/").split("/") if seg]

    fm = workspace.rules.frontmatter
    all_globs = list(fm.globs)
    matched_globs = [g for g in all_globs if matches_glob(norm_path, g)]
    rule_matched = fm.always_apply or bool(matched_globs)
    rule_tokens = estimate_tokens(workspace.rules.content)

    if fm.always_apply and matched_globs:
        reason = f"alwaysApply is true (also matched {', '.join(matched_globs)})"
    elif fm.always_apply:
        reason = "alwaysApply is true"
    elif matched_globs:
        reason = f"Matched glob(s): {', '.join(matched_globs)}"
    else:
        reason = "alwaysApply is false and no globs matched"

    rule = ExplainedRule(
        id=fm.id,
        title=fm.title,
        matched=rule_matched,
        always_apply=fm.always_apply,
        matched_globs=matched_globs,
        all_globs=all_globs,
        tokens=rule_tokens,
        reason=reason,
    )

    matched_tags: set[str] = set()
    skills: list[ExplainedSkill] = []
    for skill in workspace.skills:
        sfm = skill.frontmatter
        applies_to = list(sfm.applies_to)
        matched_pats = [p for p in applies_to if matches_glob(norm_path, p)]
        matched = bool(matched_pats)
        tokens = estimate_tokens(skill.content)
        if matched:
            for tag in sfm.tags:
                matched_tags.add(tag.lower())
        skills.append(
            ExplainedSkill(
                name=sfm.name,
                version=sfm.version,
                matched=matched,
                matched_patterns=matched_pats,
                applies_to=applies_to,
                permissions=list(sfm.permissions),
                triggers=list(sfm.triggers),
                tokens=tokens,
                reason=(
                    f"Matched pattern(s): {', '.join(matched_pats)}"
                    if matched
                    else "No appliesTo patterns matched"
                ),
            )
        )

    agents: list[ExplainedAgent] = []
    for agent in workspace.config.agents:
        matched_focus = [
            item
            for item in agent.focus
            if _matches_agent_focus(norm_path, segments_lower, item, matched_tags)
        ]
        is_ro = not any(p in ("write", "execute", "git") for p in agent.permissions)
        agents.append(
            ExplainedAgent(
                id=agent.id,
                name=agent.name,
                matched=bool(matched_focus),
                matched_focus=matched_focus,
                focus=list(agent.focus),
                permissions=list(agent.permissions),
                skills=list(agent.skills),
                is_read_only=is_ro,
            )
        )

    matched_tokens = (rule.tokens if rule.matched else 0) + sum(
        s.tokens for s in skills if s.matched
    )
    total_tokens = rule.tokens + sum(s.tokens for s in skills)
    saved_tokens = max(0, total_tokens - matched_tokens)
    savings_pct = round((saved_tokens / total_tokens) * 100, 1) if total_tokens > 0 else 0.0

    return ExplainResult(
        file_path=norm_path,
        rule=rule,
        skills=skills,
        agents=agents,
        matched_skill_count=sum(1 for s in skills if s.matched),
        total_skill_count=len(skills),
        matched_agent_count=sum(1 for a in agents if a.matched),
        total_agent_count=len(agents),
        matched_tokens=matched_tokens,
        total_workspace_tokens=total_tokens,
        saved_tokens=saved_tokens,
        savings_percent=savings_pct,
    )
