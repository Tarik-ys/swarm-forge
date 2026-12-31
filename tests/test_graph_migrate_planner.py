"""Tests for dependency graph, IDE migration planner, and swarm task planner."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from swarm_forge.graph import (
    OVERLOADED_AGENT_SKILL_LIMIT,
    build_dependency_graph,
    render_graph,
    render_graph_dot,
    render_graph_mermaid,
)
from swarm_forge.migrate import apply_migration, is_ide_target, plan_migration
from swarm_forge.parser import LoadedWorkspace
from swarm_forge.planner import detect_domain_tags, format_swarm_plan_markdown, generate_swarm_plan
from swarm_forge.schema import IDE_TARGETS, AgentRole


def test_build_dependency_graph_orphans_missing_overloaded(
    sample_workspace: LoadedWorkspace,
) -> None:
    sample_workspace.missing_skills.append("ghost-skill")
    sample_workspace.config.agents.append(
        AgentRole(
            id="super-agent",
            name="Super Agent",
            description="Too many perms",
            permissions=["read", "write", "execute", "network", "git"],
            skills=["a", "b", "c", "d", "e"][: OVERLOADED_AGENT_SKILL_LIMIT + 1],
        )
    )
    graph = build_dependency_graph(sample_workspace)
    assert "ghost-skill" in graph.missing_skills
    assert any(a.id == "super-agent" for a in graph.overloaded_agents)
    assert graph.summary["rules"] == 1
    assert graph.summary["targets"] == 8

    mermaid = render_graph_mermaid(graph)
    assert mermaid.startswith("flowchart LR")
    dot = render_graph_dot(graph)
    assert "digraph swarm_forge" in dot
    parsed = json.loads(render_graph(graph, "json"))
    assert parsed["summary"]["nodeCount"] == graph.summary["nodeCount"]


def test_graph_invalid_format_raises(sample_workspace: LoadedWorkspace) -> None:
    graph = build_dependency_graph(sample_workspace)
    with pytest.raises(ValueError, match="Unsupported"):
        render_graph(graph, "xml")


def test_migration_parity_matrix_all_8_ides(sample_workspace: LoadedWorkspace) -> None:
    assert all(is_ide_target(t) for t in IDE_TARGETS)
    assert is_ide_target("unknown") is False

    same = plan_migration(sample_workspace, "cursor", "cursor")
    assert same.identical is True
    assert same.fidelity_score == 100
    assert same.lossy == []

    lossy = plan_migration(sample_workspace, "cursor", "claude")
    assert lossy.identical is False
    assert lossy.fidelity_score < 100
    features = {item.feature for item in lossy.lossy}
    assert "glob-scoping" in features
    assert "frontmatter" in features
    assert "skill-isolation" in features

    gain = plan_migration(sample_workspace, "claude", "cursor")
    assert any(item.severity == "low" for item in gain.lossy)


def test_apply_migration_protects_handwritten_files(sample_workspace: LoadedWorkspace) -> None:
    claude_path = Path(sample_workspace.root_dir) / "CLAUDE.md"
    claude_path.write_text("# My hand-written notes\n", encoding="utf-8")

    results = apply_migration(sample_workspace, "claude")
    assert results[0].status == "skipped"
    assert "hand-written" in (results[0].reason or "")

    gemini_results = apply_migration(sample_workspace, "gemini")
    assert gemini_results[0].status == "created"
    gemini_again = apply_migration(sample_workspace, "gemini")
    assert gemini_again[0].status == "unchanged"


@pytest.mark.parametrize(
    ("task", "expected_tag"),
    [
        ("Add JWT RBAC authentication with rate limiting", "auth"),
        ("Design REST API endpoint for orders", "api"),
        ("Optimize Postgres query latency and caching", "database"),
        ("Build accessible React dashboard form", "frontend"),
        ("Add pytest unit tests for parser", "testing"),
        ("Write something completely generic", "general"),
    ],
)
def test_detect_domain_tags(task: str, expected_tag: str) -> None:
    assert expected_tag in detect_domain_tags(task)


def test_generate_swarm_plan_and_markdown(sample_workspace: LoadedWorkspace) -> None:
    plan = generate_swarm_plan(
        "Build OAuth2 API with frontend login dashboard", sample_workspace.config
    )
    assert len(plan.waves) == 3
    assert plan.waves[1].parallel is True
    assert len(plan.subtasks) == 5
    md = format_swarm_plan_markdown(plan)
    assert "```mermaid" in md
    assert "flowchart TD" in md
    assert "## Verification Gates" in md

    with pytest.raises(ValueError, match="empty"):
        generate_swarm_plan("   ")
