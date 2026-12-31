"""Tests for HTML report generator, registry loader, and cross-platform hook manager."""

from __future__ import annotations

import os
from pathlib import Path

import pytest

from swarm_forge.hook import (
    HOOK_END_MARKER,
    HOOK_START_MARKER,
    get_pre_commit_hook_status,
    install_pre_commit_hook,
    uninstall_pre_commit_hook,
)
from swarm_forge.parser import LoadedWorkspace
from swarm_forge.registry import (
    find_registry_dir,
    list_local_presets,
    load_local_preset,
    load_local_registry_index,
    load_local_skill,
    search_local_skills,
)
from swarm_forge.report import escape_html, render_governance_report_html
from swarm_forge.security import audit_workspace_security
from swarm_forge.tokens import analyze_workspace_tokens
from swarm_forge.validator import validate_workspace


def test_escape_html_and_render_report(sample_workspace: LoadedWorkspace) -> None:
    assert escape_html('<script>"&\'') == "&lt;script&gt;&quot;&amp;&#x27;"
    validation, drift = validate_workspace(sample_workspace)
    tokens = analyze_workspace_tokens(
        sample_workspace.config, sample_workspace.rules, sample_workspace.skills
    )
    security = audit_workspace_security(sample_workspace)
    html_out = render_governance_report_html(
        sample_workspace.config, validation, drift, tokens, security, generated_at="2026-12-31"
    )
    assert "<!DOCTYPE html>" in html_out
    assert "demo-app" in html_out
    assert "https://" not in html_out  # strictly offline
    assert "swarm-forge v1.0.0" in html_out


def test_registry_contains_10_skills_and_4_presets() -> None:
    reg_dir = find_registry_dir()
    assert (reg_dir / "index.json").is_file()

    idx = load_local_registry_index().index
    assert len(idx.skills) == 10
    assert len(idx.presets) == 4

    for entry in idx.skills:
        loaded = load_local_skill(entry.name)
        assert loaded.skill.frontmatter.name == entry.name

    presets = list_local_presets()
    assert len(presets) == 4
    for p in presets:
        loaded_p = load_local_preset(p.id)
        assert loaded_p.preset.id == p.id


def test_registry_search_filters() -> None:
    sec = search_local_skills("security")
    assert any(s.name == "security-auditor" for s in sec)

    ro = search_local_skills(permission="read")
    assert len(ro) == 10

    exec_skills = search_local_skills(permission="execute")
    assert len(exec_skills) >= 2

    by_tag = search_local_skills(tag="owasp")
    assert [s.name for s in by_tag] == ["security-auditor"]

    with pytest.raises(KeyError):
        load_local_skill("does-not-exist")
    with pytest.raises(ValueError):
        load_local_preset("../escape")


def test_hook_install_status_update_uninstall(tmp_path: Path) -> None:
    hooks_dir = tmp_path / ".git" / "hooks"
    hooks_dir.mkdir(parents=True)

    st0 = get_pre_commit_hook_status(tmp_path)
    assert st0.hooks_dir_exists is True
    assert st0.installed is False

    res1 = install_pre_commit_hook(tmp_path, strict=False)
    assert res1.installed is True
    assert res1.updated is False
    if os.name != "nt":
        assert (Path(res1.hook_path).stat().st_mode & 0o111) != 0

    st1 = get_pre_commit_hook_status(tmp_path)
    assert st1.installed is True
    assert st1.strict is False
    assert st1.executable is True

    with pytest.raises(ValueError, match="--force"):
        install_pre_commit_hook(tmp_path, strict=True, force=False)

    res2 = install_pre_commit_hook(tmp_path, strict=True, force=True)
    assert res2.updated is True
    assert get_pre_commit_hook_status(tmp_path).strict is True

    un = uninstall_pre_commit_hook(tmp_path)
    assert un.removed is True
    assert un.file_deleted is True


def test_hook_preserves_existing_user_lines(tmp_path: Path) -> None:
    hooks_dir = tmp_path / ".git" / "hooks"
    hooks_dir.mkdir(parents=True)
    hook_path = hooks_dir / "pre-commit"
    hook_path.write_text("#!/bin/sh\necho user-check\n", encoding="utf-8")

    res = install_pre_commit_hook(tmp_path)
    assert res.preserved_user_lines is True
    content = hook_path.read_text(encoding="utf-8")
    assert "echo user-check" in content
    assert HOOK_START_MARKER in content
    assert HOOK_END_MARKER in content

    un = uninstall_pre_commit_hook(tmp_path)
    assert un.removed is True
    assert un.file_deleted is False
    assert un.preserved_user_lines is True
    assert "echo user-check" in hook_path.read_text(encoding="utf-8")
