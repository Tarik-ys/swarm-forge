"""Tests for validator (conflicts, permissions, drift) and diff engine."""

from __future__ import annotations

from pathlib import Path

from swarm_forge.diff import compute_line_diff, diff_workspace_targets
from swarm_forge.parser import LoadedWorkspace, parse_rules_file
from swarm_forge.schema import AgentRole, ProjectInfo, SwarmConfig, TokenBudgetConfig
from swarm_forge.validator import (
    detect_sync_drift,
    validate_rules_and_config,
    validate_workspace,
)


def test_detects_indentation_and_quote_conflicts() -> None:
    rules = parse_rules_file(
        "---\ntitle: R\ndescription: D\npermissions: [read]\n---\n"
        "- Use tabs for code.\n"
        "- Use 2 spaces for indentation.\n"
        "- Prefer single quotes.\n"
        "- Always use double quotes.\n"
        "- Use npm only.\n"
        "- Always use pnpm.\n"
        "- Never force push.\n"
        "- Allow git force push.\n"
    )
    cfg = SwarmConfig(
        project=ProjectInfo(name="p", language="TypeScript"),
        targets=["claude"],
        agents=[AgentRole(id="c", name="Coder", description="d", permissions=["read", "write"])],
    )
    res = validate_rules_and_config(cfg, rules, [])
    assert not res.valid
    assert len(res.errors) >= 4
    assert all(e.code == "RULE_CONFLICT" for e in res.errors)


def test_ignores_conflicts_inside_code_fences() -> None:
    rules = parse_rules_file(
        "---\ntitle: R\ndescription: D\npermissions: [read]\n---\n"
        "- Use single quotes.\n\n```\nAlways use double quotes.\n```\n"
    )
    cfg = SwarmConfig(
        project=ProjectInfo(name="p", language="TypeScript"),
        targets=["claude"],
        agents=[AgentRole(id="c", name="Coder", description="d", permissions=["read"])],
    )
    res = validate_rules_and_config(cfg, rules, [])
    assert res.valid


def test_detects_overprivileged_reviewer_and_skill_mismatch(
    sample_workspace: LoadedWorkspace,
) -> None:
    sample_workspace.config.agents.append(
        AgentRole(
            id="audit-bot",
            name="Code Auditor",
            description="Reviews code",
            permissions=["read", "write"],
            skills=["api-designer"],
        )
    )
    sample_workspace.config.agents.append(
        AgentRole(
            id="ro-dev",
            name="RO Dev",
            description="Read only dev",
            permissions=["read"],
            skills=["api-designer", "unknown-skill"],
        )
    )
    sample_workspace.config.budget = TokenBudgetConfig(max_tokens_per_target=5)
    res = validate_rules_and_config(
        sample_workspace.config, sample_workspace.rules, sample_workspace.skills
    )
    codes = {d.code for d in res.diagnostics}
    assert "OVERPRIVILEGED_AGENT" in codes
    assert "SKILL_PERMISSION_MISMATCH" in codes
    assert "UNKNOWN_AGENT_SKILL" in codes
    assert "TOKEN_BUDGET_EXCEEDED" in codes


def test_detects_sync_drift_and_workspace_validation(sample_workspace: LoadedWorkspace) -> None:
    val, drift = validate_workspace(sample_workspace)
    assert val.valid is True
    assert drift.in_sync is False
    assert all(item.status == "missing" for item in drift.items)

    claude_path = Path(sample_workspace.root_dir) / "CLAUDE.md"
    claude_path.write_text("stale content", encoding="utf-8")
    drift2 = detect_sync_drift(sample_workspace)
    by_path = {i.relative_path: i.status for i in drift2.items}
    assert by_path["CLAUDE.md"] == "outdated"


def test_compute_line_diff_and_workspace_diff(sample_workspace: LoadedWorkspace) -> None:
    adds, dels, hunks = compute_line_diff("a\nb\nc\n", "a\nB\nc\nd\n")
    assert adds == 2
    assert dels == 1
    assert len(hunks) == 1

    assert compute_line_diff("same\n", "same\n") == (0, 0, [])

    diffs = diff_workspace_targets(sample_workspace, targets=["claude"])
    assert len(diffs) == 1
    assert diffs[0].status == "created"
    assert diffs[0].additions > 0
