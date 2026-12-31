"""End-to-end CLI tests covering all 18 swarm-forge commands."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from swarm_forge.cli import main


def test_cli_init_sync_doctor_fix_cycle(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    rc = main(["init", "-d", str(tmp_path), "-p", "nextjs-fullstack", "--targets", "cursor,claude,antigravity"])
    assert rc == 0
    assert (tmp_path / "swarm.config.yaml").is_file()
    assert (tmp_path / "rules.md").is_file()

    # Before sync, check fails
    assert main(["sync", "-d", str(tmp_path), "--check"]) == 1
    assert main(["sync", "-d", str(tmp_path)]) == 0
    assert main(["sync", "-d", str(tmp_path), "--check"]) == 0

    capsys.readouterr()
    assert main(["doctor", "-d", str(tmp_path), "--json", "--security"]) == 0
    doc = json.loads(capsys.readouterr().out)
    assert doc["ok"] is True
    assert doc["inSync"] is True
    assert doc["security"]["safe"] is True


def test_cli_audit_stats_diff_explain_graph_migrate(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    assert main(["init", "-d", str(tmp_path), "-p", "nextjs-fullstack", "--targets", "cursor,claude,antigravity"]) == 0
    assert main(["sync", "-d", str(tmp_path)]) == 0

    capsys.readouterr()
    assert main(["audit", "-d", str(tmp_path), "--json"]) == 0
    audit = json.loads(capsys.readouterr().out)
    assert audit["safe"] is True

    assert main(["stats", "-d", str(tmp_path), "--json"]) == 0
    stats = json.loads(capsys.readouterr().out)
    assert stats["totalSourceTokens"] > 0

    assert main(["diff", "-d", str(tmp_path), "--json"]) == 0
    diffs = json.loads(capsys.readouterr().out)
    assert all(d["status"] == "unchanged" for d in diffs)

    assert main(["explain", "src/app.ts", "-d", str(tmp_path), "--json"]) == 0
    expl = json.loads(capsys.readouterr().out)
    assert "matchedTokens" in expl

    assert main(["graph", "-d", str(tmp_path), "--format", "json"]) == 0
    graph = json.loads(capsys.readouterr().out)
    assert graph["summary"]["rules"] == 1

    assert main(["migrate", "-d", str(tmp_path), "--from", "cursor", "--to", "claude", "--json"]) == 0
    mig = json.loads(capsys.readouterr().out)
    assert mig["from"] == "cursor"
    assert mig["to"] == "claude"


def test_cli_optimize_report_plan_add_remove_search_hook_import(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    assert main(["init", "-d", str(tmp_path), "--name", "cli-demo", "--language", "Python"]) == 0

    capsys.readouterr()
    assert main(["search", "security", "--json"]) == 0
    assert any(s["name"] == "security-auditor" for s in json.loads(capsys.readouterr().out))

    assert main(["search", "--presets", "--json"]) == 0
    assert len(json.loads(capsys.readouterr().out)) == 4

    assert main(["add", "security-auditor", "-d", str(tmp_path), "--sync"]) == 0
    assert (tmp_path / "skills" / "security-auditor.md").is_file()

    assert main(["remove", "security-auditor", "-d", str(tmp_path), "--delete-file"]) == 0
    assert not (tmp_path / "skills" / "security-auditor.md").is_file()

    capsys.readouterr()
    assert main(["optimize", "-d", str(tmp_path), "--write", "--json"]) == 0
    assert "stats" in json.loads(capsys.readouterr().out)

    report_out = tmp_path / "report.html"
    assert main(["report", "-d", str(tmp_path), "-o", str(report_out)]) == 0
    assert report_out.is_file()

    plan_out = tmp_path / "plan.md"
    assert main(["plan", "Build auth API", "-d", str(tmp_path), "-o", str(plan_out)]) == 0
    assert "flowchart TD" in plan_out.read_text(encoding="utf-8")

    # hook lifecycle
    (tmp_path / ".git" / "hooks").mkdir(parents=True)
    assert main(["hook", "install", "-d", str(tmp_path)]) == 0
    assert main(["hook", "status", "-d", str(tmp_path)]) == 0
    assert main(["hook", "uninstall", "-d", str(tmp_path)]) == 0

    # import dry-run
    imp_dir = tmp_path / "legacy"
    imp_dir.mkdir()
    (imp_dir / "CLAUDE.md").write_text("# Legacy\n\n- Use pytest.\n", encoding="utf-8")
    capsys.readouterr()
    assert main(["import", "-d", str(imp_dir), "--dry-run", "--json"]) == 0
    imp_json = json.loads(capsys.readouterr().out)
    assert imp_json["detectedTargets"] == ["claude"]
