"""Rule conflict detection, permission validation, budget checks, and IDE drift detection."""

from __future__ import annotations

import re
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path

from .adapters import AdapterContext, generate_for_targets
from .parser import LoadedWorkspace
from .schema import RuleDocument, SkillDocument, SwarmConfig
from .tokens import analyze_workspace_tokens

_NEGATION_PREFIX_RE = re.compile(
    r"(?:^|[\s;,(])(?:never|not|don't|do\s+not|avoid|stop|forbid|ban|prohibit|disallow)\s+$",
    re.IGNORECASE,
)

_CATEGORY_LABELS: dict[str, str] = {
    "indentation": "Indentation style",
    "quotes": "Quote style",
    "semicolons": "Semicolon usage",
    "module-system": "Module system",
    "package-manager": "Package manager",
    "typescript-any": "TypeScript `any` policy",
    "git-force-push": "Git force-push policy",
}


@dataclass(slots=True)
class _DirectivePattern:
    category: str
    stance: str | Callable[[re.Match[str]], str]
    pattern: re.Pattern[str]
    respect_negation: bool


_DIRECTIVE_PATTERNS: tuple[_DirectivePattern, ...] = (
    # Indentation
    _DirectivePattern("indentation", "tabs", re.compile(r"\b(?:use|prefer|indent\s+with|always\s+use|enforce|require)\s+tabs\b", re.I), True),
    _DirectivePattern("indentation", "tabs", re.compile(r"\b(?:indent\s+with\s+tab|tab[\s-]based\s+indentation|tab\s+indentation)\b", re.I), True),
    _DirectivePattern("indentation", "tabs", re.compile(r"\bindent(?:ation)?\s*[:=]\s*tabs?\b", re.I), False),
    _DirectivePattern("indentation", "spaces", re.compile(r"\b(?:never|do\s+not|don't|avoid|forbid|ban|prohibit|disallow)\s+(?:use|using|indent\s+with|indenting\s+with)\s+tabs\b", re.I), False),
    _DirectivePattern("indentation", "spaces", re.compile(r"\b(?:use|prefer|indent\s+with|always\s+use|enforce|require)\s+(?:\d+\s+)?spaces\b", re.I), True),
    _DirectivePattern("indentation", "spaces", re.compile(r"\b(?:space[\s-]based\s+indentation|space\s+indentation)\b", re.I), True),
    _DirectivePattern("indentation", "spaces", re.compile(r"\bindent(?:ation)?\s*[:=]\s*(?:\d+\s+)?spaces?\b", re.I), False),
    _DirectivePattern("indentation", "tabs", re.compile(r"\b(?:never|do\s+not|don't|avoid|forbid|ban|prohibit|disallow)\s+(?:use|using|indent\s+with|indenting\s+with)\s+(?:\d+\s+)?spaces\b", re.I), False),
    # Quotes
    _DirectivePattern("quotes", "single-quotes", re.compile(r"\b(?:use|prefer|always\s+use|enforce|require)\s+single[\s-]quotes?\b", re.I), True),
    _DirectivePattern("quotes", "single-quotes", re.compile(r"\bsingle[\s-]quotes?\s+(?:only|always|required)\b", re.I), True),
    _DirectivePattern("quotes", "single-quotes", re.compile(r"\bquotes?\s*[:=]\s*single\b", re.I), False),
    _DirectivePattern("quotes", "double-quotes", re.compile(r"\b(?:use|prefer|always\s+use|enforce|require)\s+double[\s-]quotes?\b", re.I), True),
    _DirectivePattern("quotes", "double-quotes", re.compile(r"\bdouble[\s-]quotes?\s+(?:only|always|required)\b", re.I), True),
    _DirectivePattern("quotes", "double-quotes", re.compile(r"\bquotes?\s*[:=]\s*double\b", re.I), False),
    # Semicolons
    _DirectivePattern("semicolons", "require-semicolons", re.compile(r"\b(?:use|prefer|always\s+use|enforce|require|include)\s+semicolons?\b", re.I), True),
    _DirectivePattern("semicolons", "require-semicolons", re.compile(r"\bsemicolons?\s+(?:always|required|enabled|mandatory)\b", re.I), True),
    _DirectivePattern("semicolons", "require-semicolons", re.compile(r"\bsemicolons?\s*[:=]\s*(?:true|always|required)\b", re.I), False),
    _DirectivePattern("semicolons", "no-semicolons", re.compile(r"\b(?:no|omit|avoid|never\s+use|do\s+not\s+use|don't\s+use|disallow|forbid|ban|prohibit|without)\s+semicolons?\b", re.I), False),
    _DirectivePattern("semicolons", "no-semicolons", re.compile(r"\bsemicolons?\s+(?:omitted|forbidden|prohibited|disallowed|disabled|off)\b", re.I), False),
    _DirectivePattern("semicolons", "no-semicolons", re.compile(r"\bsemicolons?\s*[:=]\s*(?:false|never|none|off)\b", re.I), False),
    _DirectivePattern("semicolons", "no-semicolons", re.compile(r"\bsemicolon-free\b", re.I), False),
    # Module system
    _DirectivePattern("module-system", "esm", re.compile(r"\b(?:use|prefer|always\s+use|enforce|require|target)\s+(?:esm|es\s+modules?|ecmascript\s+modules?)\b", re.I), True),
    _DirectivePattern("module-system", "esm", re.compile(r"\b(?:esm|es\s+modules?)\s+(?:only|exclusively)\b", re.I), True),
    _DirectivePattern("module-system", "esm", re.compile(r"\bmodule(?:\s+system)?\s*[:=]\s*(?:esm|esnext|nodenext)\b", re.I), False),
    _DirectivePattern("module-system", "commonjs", re.compile(r"\b(?:use|prefer|always\s+use|enforce|require|target)\s+(?:cjs|commonjs)\b", re.I), True),
    _DirectivePattern("module-system", "commonjs", re.compile(r"\b(?:cjs|commonjs)\s+(?:only|exclusively)\b", re.I), True),
    _DirectivePattern("module-system", "commonjs", re.compile(r"\bmodule(?:\s+system)?\s*[:=]\s*(?:cjs|commonjs)\b", re.I), False),
    # Package manager
    _DirectivePattern("package-manager", lambda m: m.group(1).lower(), re.compile(r"\b(?:always\s+use|must\s+use|only\s+use|use\s+only|exclusively\s+use|prefer|mandate|require|standardize\s+on)\s+(npm|pnpm|yarn|bun)\b", re.I), True),
    _DirectivePattern("package-manager", lambda m: m.group(1).lower(), re.compile(r"\buse\s+(npm|pnpm|yarn|bun)(?!\s+(?:run|test|exec|ci|install|i|add|remove|uninstall|update|audit|publish|pack|link|scripts?|commands?|x)\b)\b", re.I), True),
    _DirectivePattern("package-manager", lambda m: m.group(1).lower(), re.compile(r"\b(npm|pnpm|yarn|bun)\s+(?:only|exclusively|is\s+required|must\s+be\s+used)\b", re.I), True),
    _DirectivePattern("package-manager", lambda m: m.group(1).lower(), re.compile(r"\bpackage\s+manager\s*[:=]\s*(npm|pnpm|yarn|bun)\b", re.I), False),
    # TypeScript `any`
    _DirectivePattern("typescript-any", "forbid-any", re.compile(r"\b(?:forbid|ban|prohibit|disallow|never\s+use|do\s+not\s+use|don't\s+use|avoid|never\s+allow|do\s+not\s+allow|don't\s+allow|no)\s+(?:explicit\s+|the\s+)?(?:`any`|\bany\b(?:\s+(?:type|types|annotation|annotations))?(?=\s*(?:in\s+(?:typescript|ts|code)\b|[,.;:!?)]|$)))", re.I), False),
    _DirectivePattern("typescript-any", "forbid-any", re.compile(r"\bno-explicit-any\b", re.I), False),
    _DirectivePattern("typescript-any", "forbid-any", re.compile(r"\b(?:`any`|\bany\s+types?)\s+(?:is|are)\s+(?:forbidden|prohibited|banned|disallowed)\b", re.I), False),
    _DirectivePattern("typescript-any", "allow-any", re.compile(r"\b(?:allow|permit|enable|use)\s+(?:explicit\s+|the\s+)?(?:`any`|\bany\b(?:\s+(?:type|types|annotation|annotations))?(?=\s*(?:in\s+(?:typescript|ts|code)\b|[,.;:!?)]|$)))", re.I), True),
    _DirectivePattern("typescript-any", "allow-any", re.compile(r"\b(?:`any`|\bany\s+types?)\s+(?:is|are)\s+(?:allowed|permitted|acceptable)\b", re.I), True),
    # Git force push
    _DirectivePattern("git-force-push", "forbid-force-push", re.compile(r"\b(?:never|do\s+not|don't|forbid|ban|prohibit|disallow|avoid|never\s+allow|do\s+not\s+allow|don't\s+allow|no)\s+(?:git\s+)?(?:push\s+--force|force[\s-]push(?:ing)?)\b", re.I), False),
    _DirectivePattern("git-force-push", "forbid-force-push", re.compile(r"\b(?:git\s+)?(?:push\s+--force|force[\s-]push(?:ing)?)\s+(?:is|are)\s+(?:forbidden|prohibited|banned|disallowed)\b", re.I), False),
    _DirectivePattern("git-force-push", "allow-force-push", re.compile(r"\b(?:allow|permit|enable|encourage|use)\s+(?:git\s+)?(?:push\s+--force|force[\s-]push(?:ing)?)\b", re.I), True),
    _DirectivePattern("git-force-push", "allow-force-push", re.compile(r"\b(?:git\s+)?(?:push\s+--force|force[\s-]push(?:ing)?)\s+(?:is|are)\s+(?:allowed|permitted|encouraged|fine|ok|okay)\b", re.I), True),
)

_REVIEWER_ROLE_RE = re.compile(
    r"(?:^|[^a-z0-9])(?:review(?:er)?|audit(?:or)?|inspector)(?:[^a-z0-9]|$)", re.IGNORECASE
)
_BACKTICK_FENCE_RE = re.compile(r"^ {0,3}(`{3,})([^`]*)$")
_TILDE_FENCE_RE = re.compile(r"^ {0,3}(~{3,})(.*)$")


@dataclass(slots=True)
class ValidationDiagnostic:
    code: str
    severity: str  # "error" | "warning" | "info"
    message: str
    source: str
    suggestion: str | None = None

    def to_dict(self) -> dict[str, str]:
        out = {
            "code": self.code,
            "severity": self.severity,
            "message": self.message,
            "source": self.source,
        }
        if self.suggestion is not None:
            out["suggestion"] = self.suggestion
        return out


@dataclass(slots=True)
class ValidationResult:
    valid: bool
    diagnostics: list[ValidationDiagnostic]
    errors: list[ValidationDiagnostic]
    warnings: list[ValidationDiagnostic]
    infos: list[ValidationDiagnostic]


@dataclass(slots=True)
class DriftItem:
    target: str
    relative_path: str
    status: str  # "missing" | "outdated" | "synced"

    def to_dict(self) -> dict[str, str]:
        return {
            "target": self.target,
            "relativePath": self.relative_path,
            "status": self.status,
        }


@dataclass(slots=True)
class DriftReport:
    in_sync: bool
    items: list[DriftItem]


def _strip_fenced_code_lines(markdown: str) -> list[tuple[int, str]]:
    normalized = markdown.replace("\r\n", "\n").replace("\r", "\n")
    result: list[tuple[int, str]] = []
    active_fence: tuple[str, int] | None = None

    for idx, line in enumerate(normalized.split("\n"), start=1):
        if active_fence is not None:
            fc, fl = active_fence
            if re.match(rf"^ {{0,3}}{re.escape(fc)}{{{fl},}}[ \t]*$", line):
                active_fence = None
            continue
        bt = _BACKTICK_FENCE_RE.match(line)
        if bt:
            active_fence = ("`", len(bt.group(1)))
            continue
        tl = _TILDE_FENCE_RE.match(line)
        if tl:
            active_fence = ("~", len(tl.group(1)))
            continue
        result.append((idx, line))
    return result


def _scan_directives(markdown: str, source: str) -> list[tuple[str, str, str, int]]:
    hits: list[tuple[str, str, str, int]] = []
    for line_num, text in _strip_fenced_code_lines(markdown):
        for rule in _DIRECTIVE_PATTERNS:
            for match in rule.pattern.finditer(text):
                if rule.respect_negation:
                    prefix = text[max(0, match.start() - 24) : match.start()]
                    if _NEGATION_PREFIX_RE.search(prefix):
                        continue
                stance = rule.stance(match) if callable(rule.stance) else rule.stance
                hits.append((rule.category, stance, source, line_num))
    return hits


def _detect_conflicts(
    rules: RuleDocument, skills: Sequence[SkillDocument], rules_label: str
) -> list[ValidationDiagnostic]:
    all_hits = _scan_directives(rules.content, rules.source_path or rules_label)
    for skill in skills:
        all_hits.extend(_scan_directives(skill.content, skill.source_path or f"skill:{skill.frontmatter.name}"))

    by_category: dict[str, dict[str, tuple[str, int]]] = {}
    for category, stance, source, line_num in all_hits:
        stance_map = by_category.setdefault(category, {})
        if stance not in stance_map:
            stance_map[stance] = (source, line_num)

    diagnostics: list[ValidationDiagnostic] = []
    for category, stance_map in by_category.items():
        if len(stance_map) > 1:
            label = _CATEGORY_LABELS.get(category, category)
            summary = " vs ".join(f"'{st}' ({src}:{ln})" for st, (src, ln) in stance_map.items())
            unique_sources = list(dict.fromkeys(src for src, _ in stance_map.values()))
            diagnostics.append(
                ValidationDiagnostic(
                    code="RULE_CONFLICT",
                    severity="error",
                    source=", ".join(unique_sources),
                    message=f"{label} conflict detected: {summary}.",
                    suggestion=f"Align {label.lower()} directives across rules and skills so only one convention is mandated.",
                )
            )
    return diagnostics


def is_reviewer_or_auditor(agent_id: str, agent_name: str) -> bool:
    return bool(_REVIEWER_ROLE_RE.search(f"{agent_id} {agent_name}"))


def validate_rules_and_config(
    config: SwarmConfig,
    rules: RuleDocument,
    skills: Sequence[SkillDocument],
    *,
    missing_skills: Sequence[str] | None = None,
) -> ValidationResult:
    """Validate rules, skills, agent permissions, and optional token budgets."""
    loaded_names = {s.frontmatter.name for s in skills}
    effective_missing = (
        list(missing_skills)
        if missing_skills is not None
        else [name for name in dict.fromkeys(config.skills) if name not in loaded_names]
    )
    diagnostics: list[ValidationDiagnostic] = []
    diagnostics.extend(_detect_conflicts(rules, skills, config.rules_file))

    for missing in effective_missing:
        diagnostics.append(
            ValidationDiagnostic(
                code="MISSING_SKILL_FILE",
                severity="error",
                source=config.skills_dir,
                message=f"Skill '{missing}' is configured in swarm.config.yaml, but neither '{config.skills_dir}/{missing}.md' nor '{config.skills_dir}/{missing}/SKILL.md' exists.",
                suggestion=f"Run 'swarm-forge add {missing}' or create '{config.skills_dir}/{missing}.md'.",
            )
        )

    seen_skills: set[str] = set()
    for skill_name in config.skills:
        if skill_name in seen_skills:
            diagnostics.append(
                ValidationDiagnostic(
                    code="DUPLICATE_SKILL_ENTRY",
                    severity="warning",
                    source="swarm.config.yaml",
                    message=f"Duplicate skill entry '{skill_name}' found in swarm.config.yaml.",
                    suggestion=f"Remove the duplicate '{skill_name}' entry from the skills list.",
                )
            )
        else:
            seen_skills.add(skill_name)

    if not config.agents:
        diagnostics.append(
            ValidationDiagnostic(
                code="NO_AGENTS_DEFINED",
                severity="warning",
                source="swarm.config.yaml",
                message="No swarm agent roles are defined in swarm.config.yaml.",
                suggestion="Add agent roles under 'agents' to define clear permissions and ownership.",
            )
        )

    seen_agents: set[str] = set()
    known_skills = set(config.skills) | loaded_names
    skill_by_name = {s.frontmatter.name: s for s in skills}

    for agent in config.agents:
        if agent.id in seen_agents:
            diagnostics.append(
                ValidationDiagnostic(
                    code="DUPLICATE_AGENT_ID",
                    severity="error",
                    source="swarm.config.yaml",
                    message=f"Duplicate agent id '{agent.id}' in swarm.config.yaml.",
                    suggestion="Ensure every agent role has a unique id.",
                )
            )
        else:
            seen_agents.add(agent.id)

        if is_reviewer_or_auditor(agent.id, agent.name):
            elevated = [p for p in agent.permissions if p in ("write", "git")]
            if elevated:
                diagnostics.append(
                    ValidationDiagnostic(
                        code="OVERPRIVILEGED_AGENT",
                        severity="warning",
                        source=f"agent:{agent.id}",
                        message=f"Reviewer/auditor agent '{agent.id}' has elevated permissions ({', '.join(elevated)}).",
                        suggestion=f"Restrict '{agent.id}' to read-only or non-mutating permissions unless mutation is strictly intended.",
                    )
                )

        for assigned in agent.skills:
            if assigned not in known_skills:
                diagnostics.append(
                    ValidationDiagnostic(
                        code="UNKNOWN_AGENT_SKILL",
                        severity="warning",
                        source=f"agent:{agent.id}",
                        message=f"Agent '{agent.id}' references unknown or inactive skill '{assigned}'.",
                        suggestion=f"Add '{assigned}' to swarm.config.yaml skills or remove it from agent '{agent.id}'.",
                    )
                )
                continue
            skill_doc = skill_by_name.get(assigned)
            if skill_doc is not None:
                missing_perms = [p for p in skill_doc.frontmatter.permissions if p not in agent.permissions]
                if missing_perms:
                    diagnostics.append(
                        ValidationDiagnostic(
                            code="SKILL_PERMISSION_MISMATCH",
                            severity="warning",
                            source=f"agent:{agent.id}",
                            message=f"Agent '{agent.id}' is assigned skill '{assigned}' but lacks required permissions: {', '.join(missing_perms)}.",
                            suggestion=f"Grant [{', '.join(missing_perms)}] to '{agent.id}' or unassign skill '{assigned}'.",
                        )
                    )

    if not rules.frontmatter.permissions:
        diagnostics.append(
            ValidationDiagnostic(
                code="MISSING_PERMISSIONS_METADATA",
                severity="info",
                source=rules.source_path or config.rules_file,
                message="Rules frontmatter does not declare a 'permissions' list.",
                suggestion="Add an explicit 'permissions' array to rules.md frontmatter for clearer governance.",
            )
        )

    if config.budget is not None:
        token_report = analyze_workspace_tokens(config, rules, skills)
        for tr in token_report.targets:
            if tr.status == "exceeded":
                diagnostics.append(
                    ValidationDiagnostic(
                        code="TOKEN_BUDGET_EXCEEDED",
                        severity="warning",
                        source=tr.target,
                        message=f"Target '{tr.target}' uses ~{tr.total_tokens} tokens, exceeding its budget of {tr.budget_limit} tokens ({tr.usage_percent}%).",
                        suggestion=f"Trim rules or skill instructions, or increase 'budget.targetLimits.{tr.target}' / 'budget.maxTokensPerTarget' in swarm.config.yaml.",
                    )
                )
            elif tr.status == "warning":
                diagnostics.append(
                    ValidationDiagnostic(
                        code="TOKEN_BUDGET_WARNING",
                        severity="info",
                        source=tr.target,
                        message=f"Target '{tr.target}' uses ~{tr.total_tokens} tokens ({tr.usage_percent}% of its {tr.budget_limit} token budget).",
                        suggestion=f"Monitor context growth or adjust 'budget.warnThresholdPercent' / 'budget.targetLimits.{tr.target}' in swarm.config.yaml.",
                    )
                )

    errors = [d for d in diagnostics if d.severity == "error"]
    warnings = [d for d in diagnostics if d.severity == "warning"]
    infos = [d for d in diagnostics if d.severity == "info"]
    return ValidationResult(
        valid=len(errors) == 0,
        diagnostics=diagnostics,
        errors=errors,
        warnings=warnings,
        infos=infos,
    )


def detect_sync_drift(workspace: LoadedWorkspace) -> DriftReport:
    """Compare generated IDE target files against files currently on disk."""
    ctx = AdapterContext(config=workspace.config, rules=workspace.rules, skills=workspace.skills)
    expected = generate_for_targets(ctx)
    root = Path(workspace.root_dir)
    items: list[DriftItem] = []

    for gen in expected:
        full_path = root / gen.relative_path
        if not full_path.is_file():
            items.append(DriftItem(target=gen.target, relative_path=gen.relative_path, status="missing"))
            continue
        existing = full_path.read_text(encoding="utf-8")
        status = "synced" if existing == gen.content else "outdated"
        items.append(DriftItem(target=gen.target, relative_path=gen.relative_path, status=status))

    return DriftReport(in_sync=all(item.status == "synced" for item in items), items=items)


def validate_workspace(workspace: LoadedWorkspace) -> tuple[ValidationResult, DriftReport]:
    """Run both configuration/rule validation and IDE sync drift detection."""
    validation = validate_rules_and_config(
        workspace.config,
        workspace.rules,
        workspace.skills,
        missing_skills=workspace.missing_skills,
    )
    drift = detect_sync_drift(workspace)
    return validation, drift
