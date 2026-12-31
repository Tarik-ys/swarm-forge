"""Tests for all 8 IDE adapters and token estimation/budgeting."""

from __future__ import annotations

import pytest

from swarm_forge.adapters import (
    GENERATED_HEADER,
    AdapterContext,
    generate_for_targets,
    get_adapter,
    get_all_adapters,
)
from swarm_forge.parser import LoadedWorkspace
from swarm_forge.schema import IDE_TARGETS
from swarm_forge.tokens import (
    DEFAULT_TARGET_TOKEN_LIMITS,
    analyze_workspace_tokens,
    estimate_tokens,
)


def test_all_8_adapters_registered() -> None:
    adapters = get_all_adapters()
    assert len(adapters) == 8
    assert {a.target for a in adapters} == set(IDE_TARGETS)
    with pytest.raises(ValueError, match="Unsupported"):
        get_adapter("vscode-fake")


@pytest.mark.parametrize(
    ("target", "expected_path"),
    [
        ("antigravity", ".antigravity/rules.md"),
        ("cursor", ".cursor/rules/project-rules.mdc"),
        ("windsurf", ".windsurfrules"),
        ("copilot", ".github/copilot-instructions.md"),
        ("claude", "CLAUDE.md"),
        ("agents-md", "AGENTS.md"),
        ("gemini", "GEMINI.md"),
        ("cline", ".clinerules"),
    ],
)
def test_each_adapter_generates_expected_file(
    sample_workspace: LoadedWorkspace, target: str, expected_path: str
) -> None:
    ctx = AdapterContext(
        config=sample_workspace.config,
        rules=sample_workspace.rules,
        skills=sample_workspace.skills,
    )
    files = get_adapter(target).generate(ctx)
    paths = [f.relative_path for f in files]
    assert expected_path in paths
    for f in files:
        assert GENERATED_HEADER in f.content
        assert f.target == target
        assert f.content.endswith("\n")


def test_antigravity_and_cursor_emit_per_skill_files(sample_workspace: LoadedWorkspace) -> None:
    ctx = AdapterContext(
        config=sample_workspace.config,
        rules=sample_workspace.rules,
        skills=sample_workspace.skills,
    )
    ag_paths = [f.relative_path for f in get_adapter("antigravity").generate(ctx)]
    assert ".antigravity/skills/security-auditor/SKILL.md" in ag_paths
    assert ".antigravity/skills/api-designer/SKILL.md" in ag_paths

    cur_paths = [f.relative_path for f in get_adapter("cursor").generate(ctx)]
    assert ".cursor/rules/skill-security-auditor.mdc" in cur_paths
    assert ".cursor/rules/skill-api-designer.mdc" in cur_paths


def test_generate_for_targets_deduplicates(sample_workspace: LoadedWorkspace) -> None:
    ctx = AdapterContext(
        config=sample_workspace.config,
        rules=sample_workspace.rules,
        skills=sample_workspace.skills,
    )
    files = generate_for_targets(ctx, ["claude", "claude", "gemini"])
    assert [f.relative_path for f in files] == ["CLAUDE.md", "GEMINI.md"]


def test_estimate_tokens_edge_cases() -> None:
    assert estimate_tokens("") == 0
    assert estimate_tokens("   \n\t  ") == 0
    assert estimate_tokens("hello world") >= 2
    assert estimate_tokens("camelCaseIdentifier") >= 2
    assert estimate_tokens("Türkçe karakterler içerir") >= 3


def test_analyze_workspace_tokens_and_budget_statuses(sample_workspace: LoadedWorkspace) -> None:
    report = analyze_workspace_tokens(
        sample_workspace.config, sample_workspace.rules, sample_workspace.skills
    )
    assert len(report.targets) == 8
    assert report.heaviest_target in IDE_TARGETS
    assert report.total_source_tokens > 0
    assert set(DEFAULT_TARGET_TOKEN_LIMITS.keys()) == set(IDE_TARGETS)

    exceeded = analyze_workspace_tokens(
        sample_workspace.config,
        sample_workspace.rules,
        sample_workspace.skills,
        targets=["claude"],
        budget_override=10,
    )
    assert exceeded.targets[0].status == "exceeded"
    assert exceeded.exceeded_targets == ["claude"]
