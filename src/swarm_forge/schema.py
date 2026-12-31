"""Typed schema models and YAML validation for swarm-forge."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Literal
from urllib.parse import urlparse

import yaml

IDE_TARGETS: tuple[str, ...] = (
    "antigravity",
    "cursor",
    "windsurf",
    "copilot",
    "claude",
    "agents-md",
    "gemini",
    "cline",
)
IdeTarget = Literal[
    "antigravity",
    "cursor",
    "windsurf",
    "copilot",
    "claude",
    "agents-md",
    "gemini",
    "cline",
]

AGENT_PERMISSIONS: tuple[str, ...] = ("read", "write", "execute", "network", "git")
AgentPermission = Literal["read", "write", "execute", "network", "git"]

_KEBAB_RE = re.compile(r"^[a-z0-9-]+$")
_SEMVER_RE = re.compile(r"^\d+\.\d+\.\d+$")


class SchemaError(ValueError):
    """Raised when configuration, frontmatter, or registry data fails validation."""

    def __init__(self, message: str, issues: list[str] | None = None) -> None:
        self.issues = issues or []
        super().__init__(message)


def _format_issues(issues: list[str]) -> str:
    return "\n".join(f"- {issue}" for issue in issues)


def _require_str(
    data: dict[str, Any],
    key: str,
    prefix: str,
    issues: list[str],
    *,
    min_len: int = 1,
    pattern: re.Pattern[str] | None = None,
    pattern_msg: str | None = None,
    default: str | None = None,
) -> str:
    if key not in data or data[key] is None:
        if default is not None:
            return default
        issues.append(f"{prefix}{key}: Field is required")
        return ""
    val = data[key]
    if not isinstance(val, str):
        issues.append(f"{prefix}{key}: Expected string")
        return ""
    if len(val) < min_len:
        issues.append(f"{prefix}{key}: Must be at least {min_len} character(s)")
        return val
    if pattern is not None and not pattern.match(val):
        issues.append(f"{prefix}{key}: {pattern_msg or 'Invalid format'}")
    return val


def _optional_str(data: dict[str, Any], key: str, prefix: str, issues: list[str]) -> str | None:
    if key not in data or data[key] is None:
        return None
    val = data[key]
    if not isinstance(val, str):
        issues.append(f"{prefix}{key}: Expected string")
        return None
    return val


def _require_str_list(
    data: dict[str, Any],
    key: str,
    prefix: str,
    issues: list[str],
    *,
    default: list[str] | None = None,
    min_items: int = 0,
    allowed: tuple[str, ...] | None = None,
) -> list[str]:
    if key not in data or data[key] is None:
        if default is not None and min_items == 0:
            return list(default)
        if min_items > 0:
            issues.append(f"{prefix}{key}: At least {min_items} item(s) required")
        return list(default) if default is not None else []
    val = data[key]
    if not isinstance(val, list):
        issues.append(f"{prefix}{key}: Expected list")
        return []
    result: list[str] = []
    for idx, item in enumerate(val):
        if not isinstance(item, str) or len(item) == 0:
            issues.append(f"{prefix}{key}.{idx}: Expected non-empty string")
            continue
        if allowed is not None and item not in allowed:
            issues.append(f"{prefix}{key}.{idx}: Invalid value '{item}'; expected one of {list(allowed)}")
            continue
        result.append(item)
    if len(result) < min_items:
        issues.append(f"{prefix}{key}: At least {min_items} item(s) required")
    return result


def _is_positive_int(val: Any) -> bool:
    return isinstance(val, int) and not isinstance(val, bool) and val > 0


@dataclass(slots=True)
class TokenBudgetConfig:
    max_tokens_per_target: int = 4000
    warn_threshold_percent: float = 80.0
    target_limits: dict[str, int] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {
            "maxTokensPerTarget": self.max_tokens_per_target,
            "warnThresholdPercent": self.warn_threshold_percent,
        }
        if self.target_limits:
            out["targetLimits"] = dict(self.target_limits)
        return out


@dataclass(slots=True)
class AgentRole:
    id: str
    name: str
    description: str
    permissions: list[str]
    skills: list[str] = field(default_factory=list)
    focus: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "name": self.name,
            "description": self.description,
            "permissions": list(self.permissions),
            "skills": list(self.skills),
            "focus": list(self.focus),
        }


@dataclass(slots=True)
class ProjectInfo:
    name: str
    language: str
    framework: str | None = None
    description: str | None = None

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {"name": self.name, "language": self.language}
        if self.framework is not None:
            out["framework"] = self.framework
        if self.description is not None:
            out["description"] = self.description
        return out


@dataclass(slots=True)
class RegistryConfig:
    remote_base_url: str | None = None

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {}
        if self.remote_base_url is not None:
            out["remoteBaseUrl"] = self.remote_base_url
        return out


@dataclass(slots=True)
class SwarmConfig:
    project: ProjectInfo
    targets: list[str]
    version: str = "1.0"
    rules_file: str = "rules.md"
    skills_dir: str = "skills"
    skills: list[str] = field(default_factory=list)
    agents: list[AgentRole] = field(default_factory=list)
    registry: RegistryConfig | None = None
    budget: TokenBudgetConfig | None = None

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {
            "version": self.version,
            "project": self.project.to_dict(),
            "rulesFile": self.rules_file,
            "skillsDir": self.skills_dir,
            "targets": list(self.targets),
            "skills": list(self.skills),
            "agents": [a.to_dict() for a in self.agents],
        }
        if self.registry is not None and self.registry.to_dict():
            out["registry"] = self.registry.to_dict()
        if self.budget is not None:
            out["budget"] = self.budget.to_dict()
        return out


@dataclass(slots=True)
class RuleFrontmatter:
    title: str
    description: str
    id: str = "project-rules"
    version: str = "1.0.0"
    globs: list[str] = field(default_factory=lambda: ["**/*"])
    always_apply: bool = True
    tags: list[str] = field(default_factory=list)
    permissions: list[str] | None = None

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {
            "id": self.id,
            "title": self.title,
            "version": self.version,
            "description": self.description,
            "globs": list(self.globs),
            "alwaysApply": self.always_apply,
            "tags": list(self.tags),
        }
        if self.permissions is not None:
            out["permissions"] = list(self.permissions)
        return out


@dataclass(slots=True)
class RuleSection:
    heading: str
    level: int
    body: str


@dataclass(slots=True)
class RuleDocument:
    frontmatter: RuleFrontmatter
    content: str
    sections: list[RuleSection]
    source_path: str | None = None


@dataclass(slots=True)
class SkillFrontmatter:
    name: str
    version: str
    description: str
    author: str
    tags: list[str]
    permissions: list[str]
    applies_to: list[str] = field(default_factory=lambda: ["**/*"])
    triggers: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "name": self.name,
            "version": self.version,
            "description": self.description,
            "author": self.author,
            "tags": list(self.tags),
            "appliesTo": list(self.applies_to),
            "permissions": list(self.permissions),
            "triggers": list(self.triggers),
        }


@dataclass(slots=True)
class SkillDocument:
    frontmatter: SkillFrontmatter
    content: str
    source_path: str | None = None


@dataclass(slots=True)
class Preset:
    id: str
    name: str
    description: str
    language: str
    targets: list[str]
    rules_body: str
    tags: list[str]
    framework: str | None = None
    skills: list[str] = field(default_factory=list)
    budget: TokenBudgetConfig | None = None


@dataclass(slots=True)
class RegistrySkillEntry:
    name: str
    version: str
    description: str
    author: str
    tags: list[str]
    file: str
    permissions: list[str]

    def to_dict(self) -> dict[str, Any]:
        return {
            "name": self.name,
            "version": self.version,
            "description": self.description,
            "author": self.author,
            "tags": list(self.tags),
            "file": self.file,
            "permissions": list(self.permissions),
        }


@dataclass(slots=True)
class RegistryPresetEntry:
    id: str
    name: str
    description: str
    language: str
    file: str
    framework: str | None = None
    skills: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {
            "id": self.id,
            "name": self.name,
            "description": self.description,
            "language": self.language,
            "file": self.file,
            "skills": list(self.skills),
        }
        if self.framework is not None:
            out["framework"] = self.framework
        return out


@dataclass(slots=True)
class RegistryIndex:
    updated_at: str
    skills: list[RegistrySkillEntry]
    schema_version: str = "1.0"
    presets: list[RegistryPresetEntry] = field(default_factory=list)


def _parse_budget(raw: Any, prefix: str, issues: list[str]) -> TokenBudgetConfig | None:
    if raw is None:
        return None
    if not isinstance(raw, dict):
        issues.append(f"{prefix}: Expected mapping/object")
        return None
    max_tokens = raw.get("maxTokensPerTarget", 4000)
    if not _is_positive_int(max_tokens):
        issues.append(f"{prefix}.maxTokensPerTarget: Expected positive integer")
        max_tokens = 4000
    warn_pct = raw.get("warnThresholdPercent", 80)
    if isinstance(warn_pct, bool) or not isinstance(warn_pct, (int, float)) or not (1 <= warn_pct <= 100):
        issues.append(f"{prefix}.warnThresholdPercent: Expected number between 1 and 100")
        warn_pct = 80
    target_limits: dict[str, int] = {}
    raw_limits = raw.get("targetLimits")
    if raw_limits is not None:
        if not isinstance(raw_limits, dict):
            issues.append(f"{prefix}.targetLimits: Expected mapping/object")
        else:
            for k, v in raw_limits.items():
                if k not in IDE_TARGETS:
                    issues.append(f"{prefix}.targetLimits.{k}: Unknown IDE target")
                elif v is not None:
                    if not _is_positive_int(v):
                        issues.append(f"{prefix}.targetLimits.{k}: Expected positive integer")
                    else:
                        target_limits[k] = v
    return TokenBudgetConfig(
        max_tokens_per_target=int(max_tokens),
        warn_threshold_percent=float(warn_pct),
        target_limits=target_limits,
    )


def validate_swarm_config_dict(raw: Any) -> SwarmConfig:
    if not isinstance(raw, dict):
        raise SchemaError("Invalid swarm.config.yaml: root value must be a YAML mapping/object.")
    issues: list[str] = []

    version = _require_str(raw, "version", "", issues, default="1.0")
    raw_project = raw.get("project")
    if not isinstance(raw_project, dict):
        issues.append("project: Field is required and must be a mapping")
        project = ProjectInfo(name="", language="")
    else:
        p_name = _require_str(raw_project, "name", "project.", issues)
        p_lang = _require_str(raw_project, "language", "project.", issues)
        p_fw = _optional_str(raw_project, "framework", "project.", issues)
        p_desc = _optional_str(raw_project, "description", "project.", issues)
        project = ProjectInfo(name=p_name, language=p_lang, framework=p_fw, description=p_desc)

    rules_file = _require_str(raw, "rulesFile", "", issues, default="rules.md")
    skills_dir = _require_str(raw, "skillsDir", "", issues, default="skills")
    targets = _require_str_list(raw, "targets", "", issues, min_items=1, allowed=IDE_TARGETS)
    skills = _require_str_list(raw, "skills", "", issues, default=[])

    agents: list[AgentRole] = []
    raw_agents = raw.get("agents", [])
    if raw_agents is None:
        raw_agents = []
    if not isinstance(raw_agents, list):
        issues.append("agents: Expected list")
    else:
        for idx, item in enumerate(raw_agents):
            if not isinstance(item, dict):
                issues.append(f"agents.{idx}: Expected mapping/object")
                continue
            prefix = f"agents.{idx}."
            a_id = _require_str(
                item, "id", prefix, issues, pattern=_KEBAB_RE, pattern_msg="Agent id must be lowercase kebab-case"
            )
            a_name = _require_str(item, "name", prefix, issues)
            a_desc = _require_str(item, "description", prefix, issues)
            a_perms = _require_str_list(item, "permissions", prefix, issues, min_items=1, allowed=AGENT_PERMISSIONS)
            a_skills = _require_str_list(item, "skills", prefix, issues, default=[])
            a_focus = _require_str_list(item, "focus", prefix, issues, default=[])
            agents.append(
                AgentRole(
                    id=a_id,
                    name=a_name,
                    description=a_desc,
                    permissions=a_perms,
                    skills=a_skills,
                    focus=a_focus,
                )
            )

    registry_cfg: RegistryConfig | None = None
    raw_registry = raw.get("registry")
    if raw_registry is not None:
        if not isinstance(raw_registry, dict):
            issues.append("registry: Expected mapping/object")
        else:
            url = _optional_str(raw_registry, "remoteBaseUrl", "registry.", issues)
            if url is not None:
                parsed_url = urlparse(url)
                if parsed_url.scheme not in ("http", "https") or not parsed_url.netloc:
                    issues.append("registry.remoteBaseUrl: Must be a valid URL")
            registry_cfg = RegistryConfig(remote_base_url=url)

    budget_cfg = _parse_budget(raw.get("budget"), "budget", issues)

    if issues:
        raise SchemaError(f"Invalid swarm.config.yaml configuration:\n{_format_issues(issues)}", issues)

    return SwarmConfig(
        version=version,
        project=project,
        rules_file=rules_file,
        skills_dir=skills_dir,
        targets=targets,
        skills=skills,
        agents=agents,
        registry=registry_cfg,
        budget=budget_cfg,
    )


def validate_rule_frontmatter(data: dict[str, Any]) -> RuleFrontmatter:
    issues: list[str] = []
    r_id = _require_str(data, "id", "", issues, default="project-rules")
    title = _require_str(data, "title", "", issues)
    version = _require_str(data, "version", "", issues, default="1.0.0")
    description = _require_str(data, "description", "", issues)
    globs = _require_str_list(data, "globs", "", issues, default=["**/*"])
    always_raw = data.get("alwaysApply", True)
    if not isinstance(always_raw, bool):
        issues.append("alwaysApply: Expected boolean")
        always_raw = True
    tags = _require_str_list(data, "tags", "", issues, default=[])
    permissions: list[str] | None = None
    if "permissions" in data and data["permissions"] is not None:
        permissions = _require_str_list(data, "permissions", "", issues, allowed=AGENT_PERMISSIONS)
    if issues:
        raise SchemaError(f"Invalid rule frontmatter:\n{_format_issues(issues)}", issues)
    return RuleFrontmatter(
        id=r_id,
        title=title,
        version=version,
        description=description,
        globs=globs,
        always_apply=always_raw,
        tags=tags,
        permissions=permissions,
    )


def validate_skill_frontmatter(data: dict[str, Any]) -> SkillFrontmatter:
    issues: list[str] = []
    name = _require_str(
        data, "name", "", issues, pattern=_KEBAB_RE, pattern_msg="Skill name must be lowercase kebab-case"
    )
    version = _require_str(
        data, "version", "", issues, pattern=_SEMVER_RE, pattern_msg="Skill version must follow semver (x.y.z)"
    )
    description = _require_str(data, "description", "", issues, min_len=10)
    author = _require_str(data, "author", "", issues)
    tags = _require_str_list(data, "tags", "", issues, min_items=1)
    applies_to = _require_str_list(data, "appliesTo", "", issues, default=["**/*"])
    permissions = _require_str_list(data, "permissions", "", issues, min_items=1, allowed=AGENT_PERMISSIONS)
    triggers = _require_str_list(data, "triggers", "", issues, default=[])
    if issues:
        raise SchemaError(f"Invalid skill frontmatter:\n{_format_issues(issues)}", issues)
    return SkillFrontmatter(
        name=name,
        version=version,
        description=description,
        author=author,
        tags=tags,
        applies_to=applies_to,
        permissions=permissions,
        triggers=triggers,
    )


def validate_preset_dict(data: Any) -> Preset:
    if not isinstance(data, dict):
        raise SchemaError("Preset definition must be a JSON object.")
    issues: list[str] = []
    p_id = _require_str(
        data, "id", "", issues, pattern=_KEBAB_RE, pattern_msg="Preset id must be lowercase kebab-case"
    )
    name = _require_str(data, "name", "", issues)
    description = _require_str(data, "description", "", issues, min_len=10)
    language = _require_str(data, "language", "", issues)
    framework = _optional_str(data, "framework", "", issues)
    targets = _require_str_list(data, "targets", "", issues, min_items=1, allowed=IDE_TARGETS)
    skills = _require_str_list(data, "skills", "", issues, default=[])
    rules_body = _require_str(data, "rulesBody", "", issues, min_len=50)
    tags = _require_str_list(data, "tags", "", issues, min_items=1)
    budget = _parse_budget(data.get("budget"), "budget", issues)
    if issues:
        raise SchemaError(f"Invalid preset definition:\n{_format_issues(issues)}", issues)
    return Preset(
        id=p_id,
        name=name,
        description=description,
        language=language,
        framework=framework,
        targets=targets,
        skills=skills,
        rules_body=rules_body,
        tags=tags,
        budget=budget,
    )


def validate_registry_index_dict(data: Any) -> RegistryIndex:
    if not isinstance(data, dict):
        raise SchemaError("Registry index must be a JSON object.")
    issues: list[str] = []
    schema_version = _require_str(data, "schemaVersion", "", issues, default="1.0")
    updated_at = _require_str(data, "updatedAt", "", issues)
    raw_skills = data.get("skills")
    skills: list[RegistrySkillEntry] = []
    if not isinstance(raw_skills, list) or len(raw_skills) == 0:
        issues.append("skills: Registry must contain at least one skill")
    else:
        for idx, item in enumerate(raw_skills):
            if not isinstance(item, dict):
                issues.append(f"skills.{idx}: Expected object")
                continue
            prefix = f"skills.{idx}."
            skills.append(
                RegistrySkillEntry(
                    name=_require_str(
                        item, "name", prefix, issues, pattern=_KEBAB_RE, pattern_msg="Skill name must be lowercase kebab-case"
                    ),
                    version=_require_str(
                        item, "version", prefix, issues, pattern=_SEMVER_RE, pattern_msg="Skill version must follow semver (x.y.z)"
                    ),
                    description=_require_str(item, "description", prefix, issues, min_len=10),
                    author=_require_str(item, "author", prefix, issues),
                    tags=_require_str_list(item, "tags", prefix, issues, min_items=1),
                    file=_require_str(item, "file", prefix, issues),
                    permissions=_require_str_list(
                        item, "permissions", prefix, issues, min_items=1, allowed=AGENT_PERMISSIONS
                    ),
                )
            )
    presets: list[RegistryPresetEntry] = []
    raw_presets = data.get("presets", [])
    if raw_presets is not None:
        if not isinstance(raw_presets, list):
            issues.append("presets: Expected list")
        else:
            for idx, item in enumerate(raw_presets):
                if not isinstance(item, dict):
                    issues.append(f"presets.{idx}: Expected object")
                    continue
                prefix = f"presets.{idx}."
                presets.append(
                    RegistryPresetEntry(
                        id=_require_str(
                            item, "id", prefix, issues, pattern=_KEBAB_RE, pattern_msg="Preset id must be lowercase kebab-case"
                        ),
                        name=_require_str(item, "name", prefix, issues),
                        description=_require_str(item, "description", prefix, issues, min_len=10),
                        language=_require_str(item, "language", prefix, issues),
                        framework=_optional_str(item, "framework", prefix, issues),
                        file=_require_str(item, "file", prefix, issues),
                        skills=_require_str_list(item, "skills", prefix, issues, default=[]),
                    )
                )
    if issues:
        raise SchemaError(f"Invalid registry index:\n{_format_issues(issues)}", issues)
    return RegistryIndex(
        schema_version=schema_version,
        updated_at=updated_at,
        skills=skills,
        presets=presets,
    )


def parse_swarm_config(raw_yaml: str) -> SwarmConfig:
    """Parse and validate a `swarm.config.yaml` string."""
    try:
        parsed = yaml.safe_load(raw_yaml)
    except yaml.YAMLError as exc:
        raise SchemaError(f"Invalid YAML syntax in swarm.config.yaml: {exc}") from exc
    if not isinstance(parsed, dict):
        raise SchemaError("Invalid swarm.config.yaml: root value must be a YAML mapping/object.")
    return validate_swarm_config_dict(parsed)


def serialize_swarm_config(config: SwarmConfig) -> str:
    """Serialize a validated SwarmConfig back to YAML."""
    data = config.to_dict()
    validate_swarm_config_dict(data)
    return yaml.safe_dump(data, sort_keys=False, allow_unicode=True, width=100)


def dump_yaml(data: dict[str, Any]) -> str:
    """Dump a mapping to clean YAML without trailing newline."""
    return yaml.safe_dump(data, sort_keys=False, allow_unicode=True, width=100).rstrip()
