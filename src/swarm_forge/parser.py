"""YAML frontmatter, Markdown section, and workspace parser for swarm-forge."""

from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import yaml

from .schema import (
    RuleDocument,
    RuleSection,
    SchemaError,
    SkillDocument,
    SwarmConfig,
    parse_swarm_config,
    validate_rule_frontmatter,
    validate_skill_frontmatter,
)

_FM_DELIM_RE = re.compile(r"^---[ \t]*$")
_BACKTICK_FENCE_RE = re.compile(r"^ {0,3}(`{3,})([^`]*)$")
_TILDE_FENCE_RE = re.compile(r"^ {0,3}(~{3,})(.*)$")
_HEADING_RE = re.compile(r"^ {0,3}(#{1,6})[ \t]+(.+?)(?:[ \t]+#+[ \t]*)?$")


class ParseError(Exception):
    """Raised when a workspace config, rule file, or skill file cannot be parsed."""

    def __init__(self, message: str, source_path: str | None = None) -> None:
        self.source_path = source_path
        full = f"{source_path}: {message}" if source_path else message
        super().__init__(full)


@dataclass(slots=True)
class LoadedWorkspace:
    root_dir: str
    config_path: str
    config: SwarmConfig
    rules: RuleDocument
    skills: list[SkillDocument]
    missing_skills: list[str]


def normalize_line_endings(raw: str) -> str:
    return raw.lstrip("\ufeff").replace("\r\n", "\n").replace("\r", "\n")


def extract_frontmatter(raw: str) -> tuple[dict[str, Any], str]:
    """Extract YAML frontmatter dictionary and body content from Markdown."""
    normalized = normalize_line_endings(raw)
    lines = normalized.split("\n")

    if not lines or not _FM_DELIM_RE.match(lines[0]):
        raise ParseError("Missing YAML frontmatter opening '---' delimiter on line 1.")

    end_index = -1
    for i in range(1, len(lines)):
        if _FM_DELIM_RE.match(lines[i]):
            end_index = i
            break

    if end_index == -1:
        raise ParseError("Missing YAML frontmatter closing '---' delimiter.")

    yaml_source = "\n".join(lines[1:end_index])
    content = "\n".join(lines[end_index + 1 :]).strip()

    parsed: Any = {}
    if yaml_source.strip():
        try:
            parsed = yaml.safe_load(yaml_source)
        except yaml.YAMLError as exc:
            raise ParseError(f"Invalid YAML frontmatter syntax: {exc}") from exc

    if parsed is None:
        return {}, content

    if not isinstance(parsed, dict):
        raise ParseError("YAML frontmatter must parse to a key-value object.")

    return parsed, content


def extract_markdown_sections(markdown: str) -> list[RuleSection]:
    """Split Markdown content into heading sections while ignoring fenced code blocks."""
    normalized = normalize_line_endings(markdown)
    lines = normalized.split("\n")
    sections: list[RuleSection] = []

    active_fence: tuple[str, int] | None = None
    current: tuple[str, int, list[str]] | None = None

    for line in lines:
        if active_fence is not None:
            fence_char, fence_len = active_fence
            if re.match(rf"^ {{0,3}}{re.escape(fence_char)}{{{fence_len},}}[ \t]*$", line):
                active_fence = None
            if current is not None:
                current[2].append(line)
            continue

        bt_match = _BACKTICK_FENCE_RE.match(line)
        if bt_match:
            active_fence = ("`", len(bt_match.group(1)))
            if current is not None:
                current[2].append(line)
            continue

        tilde_match = _TILDE_FENCE_RE.match(line)
        if tilde_match:
            active_fence = ("~", len(tilde_match.group(1)))
            if current is not None:
                current[2].append(line)
            continue

        h_match = _HEADING_RE.match(line)
        if h_match:
            level = len(h_match.group(1))
            heading = h_match.group(2).strip()
            if heading:
                if current is not None:
                    sections.append(
                        RuleSection(
                            heading=current[0],
                            level=current[1],
                            body="\n".join(current[2]).strip(),
                        )
                    )
                current = (heading, level, [])
                continue

        if current is not None:
            current[2].append(line)

    if current is not None:
        sections.append(
            RuleSection(
                heading=current[0],
                level=current[1],
                body="\n".join(current[2]).strip(),
            )
        )

    return sections


def parse_rules_file(raw: str, source_path: str | None = None) -> RuleDocument:
    """Parse and validate a canonical `rules.md` document."""
    try:
        data, content = extract_frontmatter(raw)
        frontmatter = validate_rule_frontmatter(data)
    except (ParseError, SchemaError) as exc:
        raise ParseError(str(exc), source_path) from exc

    if not content:
        raise ParseError("Invalid rule document:\n- content: Rules content cannot be empty", source_path)

    return RuleDocument(
        frontmatter=frontmatter,
        content=content,
        sections=extract_markdown_sections(content),
        source_path=source_path,
    )


def parse_skill_file(raw: str, source_path: str | None = None) -> SkillDocument:
    """Parse and validate a skill Markdown document."""
    try:
        data, content = extract_frontmatter(raw)
        frontmatter = validate_skill_frontmatter(data)
    except (ParseError, SchemaError) as exc:
        raise ParseError(str(exc), source_path) from exc

    if len(content) < 50:
        raise ParseError(
            "Invalid skill document:\n- content: Skill content must be at least 50 characters",
            source_path,
        )

    return SkillDocument(
        frontmatter=frontmatter,
        content=content,
        source_path=source_path,
    )


def _read_skill_candidate(skills_dir: Path, skill_name: str) -> tuple[str, Path] | None:
    candidates = [
        skills_dir / f"{skill_name}.md",
        skills_dir / skill_name / "SKILL.md",
    ]
    for candidate in candidates:
        if candidate.is_file():
            return candidate.read_text(encoding="utf-8"), candidate
    return None


def load_workspace(root_dir: str | Path) -> LoadedWorkspace:
    """Load `swarm.config.yaml`, `rules.md`, and configured skill files from a workspace."""
    resolved_root = Path(root_dir).resolve()
    config_path = resolved_root / "swarm.config.yaml"

    if not config_path.is_file():
        raise ParseError("Configuration file 'swarm.config.yaml' not found.", str(config_path))

    try:
        config = parse_swarm_config(config_path.read_text(encoding="utf-8"))
    except SchemaError as exc:
        raise ParseError(str(exc), str(config_path)) from exc

    rules_path = (resolved_root / config.rules_file).resolve()
    if not rules_path.is_file():
        raise ParseError(f"Rules file '{config.rules_file}' not found.", str(rules_path))

    rules = parse_rules_file(rules_path.read_text(encoding="utf-8"), str(rules_path))

    skills_dir = (resolved_root / config.skills_dir).resolve()
    skills: list[SkillDocument] = []
    missing_skills: list[str] = []
    seen: set[str] = set()

    for skill_name in config.skills:
        if skill_name in seen:
            continue
        seen.add(skill_name)
        loaded = _read_skill_candidate(skills_dir, skill_name)
        if loaded is None:
            missing_skills.append(skill_name)
            continue
        raw_skill, skill_path = loaded
        skills.append(parse_skill_file(raw_skill, str(skill_path)))

    return LoadedWorkspace(
        root_dir=str(resolved_root),
        config_path=str(config_path),
        config=config,
        rules=rules,
        skills=skills,
        missing_skills=missing_skills,
    )
