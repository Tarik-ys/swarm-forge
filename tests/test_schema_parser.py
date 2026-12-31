"""Tests for schema validation and Markdown/YAML parsing."""

from __future__ import annotations

from pathlib import Path

import pytest

from swarm_forge.parser import (
    ParseError,
    extract_frontmatter,
    extract_markdown_sections,
    load_workspace,
    parse_rules_file,
    parse_skill_file,
)
from swarm_forge.schema import (
    AGENT_PERMISSIONS,
    IDE_TARGETS,
    AgentRole,
    ProjectInfo,
    SchemaError,
    SwarmConfig,
    parse_swarm_config,
    serialize_swarm_config,
)


def test_ide_targets_and_permissions_constants() -> None:
    assert len(IDE_TARGETS) == 8
    assert "antigravity" in IDE_TARGETS
    assert "cursor" in IDE_TARGETS
    assert "claude" in IDE_TARGETS
    assert "agents-md" in IDE_TARGETS
    assert len(AGENT_PERMISSIONS) == 5


def test_parse_valid_swarm_config() -> None:
    cfg = parse_swarm_config(
        "project:\n  name: app\n  language: Python\ntargets: [cursor, claude]\n"
    )
    assert cfg.project.name == "app"
    assert cfg.project.language == "Python"
    assert cfg.targets == ["cursor", "claude"]
    assert cfg.rules_file == "rules.md"
    assert cfg.skills_dir == "skills"


@pytest.mark.parametrize(
    "raw_yaml",
    [
        "",
        "- list-item",
        "project:\n  name: app\ntargets: [cursor]",  # missing language
        "project:\n  name: app\n  language: Go\ntargets: []",
        "project:\n  name: app\n  language: Go\ntargets: [unknown-ide]",
        "project:\n  name: app\n  language: Go\ntargets: [cursor]\nagents:\n  - id: Bad_ID\n    name: A\n    description: d\n    permissions: [read]",
        "project:\n  name: app\n  language: Go\ntargets: [cursor]\nagents:\n  - id: a\n    name: A\n    description: d\n    permissions: [sudo]",
        "project:\n  name: app\n  language: Go\ntargets: [cursor]\nregistry:\n  remoteBaseUrl: not-a-url",
        "project:\n  name: app\n  language: Go\ntargets: [cursor]\nbudget:\n  maxTokensPerTarget: -5",
        "project:\n  name: app\n  language: Go\ntargets: [cursor]\nbudget:\n  warnThresholdPercent: 150",
        "project:\n  name: app\n  language: Go\ntargets: [cursor]\nbudget:\n  targetLimits:\n    invalid: 100",
        "invalid: [unclosed",
    ],
)
def test_parse_invalid_swarm_config(raw_yaml: str) -> None:
    with pytest.raises(SchemaError):
        parse_swarm_config(raw_yaml)


def test_serialize_roundtrip_swarm_config() -> None:
    cfg = SwarmConfig(
        project=ProjectInfo(name="svc", language="Python", framework="FastAPI"),
        targets=["cursor", "claude"],
        skills=["api-designer"],
        agents=[
            AgentRole(
                id="coder",
                name="Coder",
                description="Writes code",
                permissions=["read", "write"],
                skills=["api-designer"],
                focus=["src/**"],
            )
        ],
    )
    yaml_text = serialize_swarm_config(cfg)
    reparsed = parse_swarm_config(yaml_text)
    assert reparsed.project.name == "svc"
    assert reparsed.project.framework == "FastAPI"
    assert reparsed.agents[0].id == "coder"


def test_extract_frontmatter_handles_bom_and_crlf() -> None:
    raw = "\ufeff---\r\ntitle: Hello\r\n---\r\nBody text\r\n"
    data, body = extract_frontmatter(raw)
    assert data == {"title": "Hello"}
    assert body == "Body text"


def test_extract_frontmatter_errors() -> None:
    with pytest.raises(ParseError, match="opening"):
        extract_frontmatter("# No frontmatter")
    with pytest.raises(ParseError, match="closing"):
        extract_frontmatter("---\ntitle: Unclosed\n")
    with pytest.raises(ParseError, match="key-value"):
        extract_frontmatter("---\n- a\n- b\n---\nbody")
    with pytest.raises(ParseError, match="syntax"):
        extract_frontmatter("---\nfoo: [bar\n---\nbody")


def test_extract_markdown_sections_ignores_fenced_headings() -> None:
    md = (
        "# Title\n\nIntro\n\n```bash\n# Not a heading\necho hi\n```\n\n"
        "## Sub\n\n~~~markdown\n# Also ignored\n~~~\n\nTail\n"
    )
    sections = extract_markdown_sections(md)
    assert [s.heading for s in sections] == ["Title", "Sub"]
    assert "# Not a heading" in sections[0].body
    assert "# Also ignored" in sections[1].body


def test_parse_rules_file_valid_and_invalid() -> None:
    raw = "---\ntitle: My Rules\ndescription: Desc\n---\n\n# Rule 1\n\nBe clear.\n"
    doc = parse_rules_file(raw, "rules.md")
    assert doc.frontmatter.title == "My Rules"
    assert doc.frontmatter.always_apply is True
    assert len(doc.sections) == 1

    with pytest.raises(ParseError, match="empty"):
        parse_rules_file("---\ntitle: R\ndescription: D\n---\n   \n")


def test_parse_skill_file_valid_and_invalid() -> None:
    body = "Detailed guidance line. " * 4
    raw = (
        "---\nname: good-skill\nversion: 1.2.3\n"
        "description: A valid skill description.\nauthor: me\n"
        "tags: [qa]\npermissions: [read]\n---\n\n" + body
    )
    doc = parse_skill_file(raw)
    assert doc.frontmatter.name == "good-skill"

    with pytest.raises(ParseError, match="50 characters"):
        parse_skill_file(
            "---\nname: short\nversion: 1.0.0\ndescription: Long enough desc\n"
            "author: me\ntags: [qa]\npermissions: [read]\n---\n\ntoo short"
        )


def test_load_workspace_missing_and_nested_skill(tmp_path: Path) -> None:
    with pytest.raises(ParseError, match="not found"):
        load_workspace(tmp_path)

    (tmp_path / "swarm.config.yaml").write_text(
        "project:\n  name: p\n  language: Python\ntargets: [claude]\nskills: [nested, missing]\n",
        encoding="utf-8",
    )
    (tmp_path / "rules.md").write_text(
        "---\ntitle: T\ndescription: D\n---\n\nRule body text here.\n", encoding="utf-8"
    )
    nested_dir = tmp_path / "skills" / "nested"
    nested_dir.mkdir(parents=True)
    (nested_dir / "SKILL.md").write_text(
        "---\nname: nested\nversion: 1.0.0\ndescription: Nested skill description\n"
        "author: team\ntags: [test]\npermissions: [read]\n---\n\n" + ("x" * 60),
        encoding="utf-8",
    )
    ws = load_workspace(tmp_path)
    assert [s.frontmatter.name for s in ws.skills] == ["nested"]
    assert ws.missing_skills == ["missing"]
