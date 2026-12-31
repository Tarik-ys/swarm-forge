"""Command-line interface for swarm-forge (all 18 commands)."""

from __future__ import annotations

import argparse
import json
import sys
from collections.abc import Sequence
from pathlib import Path

from . import __version__
from .adapters import AdapterContext, generate_for_targets
from .diff import diff_workspace_targets
from .explain import explain_file_context
from .graph import GRAPH_FORMATS, build_dependency_graph, render_graph
from .hook import get_pre_commit_hook_status, install_pre_commit_hook, uninstall_pre_commit_hook
from .importer import import_from_existing_rules
from .mcp import start_mcp_stdio_server
from .migrate import apply_migration, is_ide_target, plan_migration
from .optimizer import optimize_rules_markdown
from .parser import extract_frontmatter, load_workspace
from .planner import format_swarm_plan_markdown, generate_swarm_plan
from .registry import (
    fetch_remote_skill_by_name,
    fetch_skill_from_url,
    list_local_presets,
    load_local_preset,
    load_local_skill,
    search_local_skills,
)
from .report import render_governance_report_html
from .schema import (
    AGENT_PERMISSIONS,
    IDE_TARGETS,
    AgentRole,
    ProjectInfo,
    SwarmConfig,
    dump_yaml,
    parse_swarm_config,
    serialize_swarm_config,
)
from .security import SECURITY_SEVERITIES, audit_workspace_security
from .tokens import analyze_workspace_tokens
from .validator import validate_workspace

_DEFAULT_RULE_PERMISSIONS = ["read", "write", "execute"]


def _parse_targets_csv(raw: str | None) -> list[str] | None:
    if not raw:
        return None
    items = [t.strip() for t in raw.split(",") if t.strip()]
    for item in items:
        if item not in IDE_TARGETS:
            raise ValueError(f"Unsupported IDE target '{item}'. Expected one of: {', '.join(IDE_TARGETS)}.")
    return items


def _default_agents(skills: Sequence[str] = ()) -> list[AgentRole]:
    return [
        AgentRole(
            id="architect",
            name="System Architect",
            description="Defines module boundaries, interfaces, and architectural contracts.",
            permissions=["read", "write"],
            skills=[s for s in skills if s in ("api-designer", "db-migration-guardian", "devops-ci-architect")],
            focus=["architecture", "contracts"],
        ),
        AgentRole(
            id="coder",
            name="Feature Engineer",
            description="Implements features and bug fixes following canonical project rules.",
            permissions=["read", "write", "execute"],
            skills=[s for s in skills if s in ("test-architect", "perf-optimizer", "refactoring-surgeon", "docs-maintainer")],
            focus=["src/**"],
        ),
        AgentRole(
            id="reviewer",
            name="Code Reviewer",
            description="Performs read-only reviews for code quality, security, and rule compliance.",
            permissions=["read"],
            skills=[s for s in skills if s in ("security-auditor", "pr-reviewer", "a11y-auditor")],
            focus=["**/*"],
        ),
    ]


def _execute_sync(root_dir: Path, targets: Sequence[str] | None = None, check: bool = False) -> dict[str, object]:
    ws = load_workspace(root_dir)
    ctx = AdapterContext(config=ws.config, rules=ws.rules, skills=ws.skills)
    files = generate_for_targets(ctx, targets)
    created = updated = unchanged = drift_count = 0
    details: list[dict[str, str]] = []

    for gen in files:
        dest = (root_dir / gen.relative_path).resolve()
        try:
            dest.relative_to(root_dir.resolve())
        except ValueError as exc:
            raise ValueError(f"Refusing to write outside workspace: {gen.relative_path}") from exc
        if check:
            if not dest.is_file():
                drift_count += 1
                details.append({"target": gen.target, "relativePath": gen.relative_path, "status": "missing"})
            elif dest.read_text(encoding="utf-8") != gen.content:
                drift_count += 1
                details.append({"target": gen.target, "relativePath": gen.relative_path, "status": "outdated"})
            else:
                unchanged += 1
                details.append({"target": gen.target, "relativePath": gen.relative_path, "status": "synced"})
            continue

        if dest.is_file():
            if dest.read_text(encoding="utf-8") == gen.content:
                unchanged += 1
                details.append({"target": gen.target, "relativePath": gen.relative_path, "status": "unchanged"})
            else:
                dest.write_text(gen.content, encoding="utf-8", newline="\n")
                updated += 1
                details.append({"target": gen.target, "relativePath": gen.relative_path, "status": "updated"})
        else:
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_text(gen.content, encoding="utf-8", newline="\n")
            created += 1
            details.append({"target": gen.target, "relativePath": gen.relative_path, "status": "created"})

    return {
        "inSync": drift_count == 0,
        "createdCount": created,
        "updatedCount": updated,
        "unchangedCount": unchanged,
        "driftCount": drift_count,
        "files": details,
    }


def _cmd_init(args: argparse.Namespace) -> int:
    root = Path(args.dir).resolve()
    root.mkdir(parents=True, exist_ok=True)
    cfg_path = root / "swarm.config.yaml"
    if cfg_path.is_file() and not args.force:
        print("Error: swarm.config.yaml already exists. Pass --force to overwrite.", file=sys.stderr)
        return 1

    targets = _parse_targets_csv(args.targets)
    if args.preset:
        loaded_preset = load_local_preset(args.preset)
        preset = loaded_preset.preset
        name = args.name or root.name or preset.id
        lang = args.language or preset.language
        fw = args.framework or preset.framework
        final_targets = targets or list(preset.targets)
        skills = list(preset.skills)
        rules_body = preset.rules_body
        tags = list(preset.tags)
        budget = preset.budget
    else:
        name = args.name or root.name or "my-project"
        lang = args.language or "Python"
        fw = args.framework
        final_targets = targets or ["antigravity", "cursor", "claude"]
        skills = []
        rules_body = (
            f"# {name} Engineering Rules\n\n"
            "- Write clean, typed, maintainable code with explicit error handling.\n"
            "- Keep functions focused and verify changes with automated tests before finishing.\n"
            "- Never commit secrets, tokens, or credentials to version control.\n"
        )
        tags = [lang.lower(), "project"]
        budget = None

    config = SwarmConfig(
        version="1.0",
        project=ProjectInfo(name=name, language=lang, framework=fw),
        targets=final_targets,
        skills=skills,
        agents=_default_agents(skills),
        budget=budget,
    )
    cfg_path.write_text(serialize_swarm_config(config), encoding="utf-8", newline="\n")

    rules_fm = dump_yaml(
        {
            "id": "project-rules",
            "title": f"{name} Engineering Rules",
            "version": "1.0.0",
            "description": f"Canonical engineering rules for {name}.",
            "globs": ["**/*"],
            "alwaysApply": True,
            "tags": tags,
            "permissions": list(_DEFAULT_RULE_PERMISSIONS),
        }
    )
    (root / "rules.md").write_text(f"---\n{rules_fm}\n---\n\n{rules_body.strip()}\n", encoding="utf-8", newline="\n")

    skills_dir = root / "skills"
    skills_dir.mkdir(exist_ok=True)
    for s_name in skills:
        local_skill = load_local_skill(s_name)
        (skills_dir / f"{s_name}.md").write_text(local_skill.raw, encoding="utf-8", newline="\n")

    print(f"Initialized swarm-forge workspace in {root}")
    print(f"  Config: {cfg_path.name}")
    print(f"  Targets: {', '.join(final_targets)}")
    if skills:
        print(f"  Skills: {', '.join(skills)}")
    return 0


def _cmd_sync(args: argparse.Namespace) -> int:
    root = Path(args.dir).resolve()
    targets = _parse_targets_csv(args.targets)
    res = _execute_sync(root, targets=targets, check=args.check)
    if args.json:
        print(json.dumps(res, indent=2))
    elif args.check:
        if res["inSync"]:
            print("All generated IDE target files are in sync.")
        else:
            print(f"Sync drift detected ({res['driftCount']} file(s) out of date).", file=sys.stderr)
    else:
        print(
            f"Synced targets: {res['createdCount']} created, "
            f"{res['updatedCount']} updated, {res['unchangedCount']} unchanged."
        )
    return 0 if (not args.check or res["inSync"]) else 1


def _add_default_permissions_to_rules(raw: str) -> str | None:
    norm = raw.replace("\r\n", "\n").replace("\r", "\n")
    lines = norm.split("\n")
    if not lines or lines[0].strip() != "---":
        return None
    end_idx = next((i for i in range(1, len(lines)) if lines[i].strip() == "---"), -1)
    if end_idx == -1:
        return None
    fm_lines = lines[1:end_idx]
    body_lines = lines[end_idx + 1 :]
    if not any(ln.lstrip().startswith("permissions:") for ln in fm_lines):
        block = ["permissions:", *[f"  - {p}" for p in _DEFAULT_RULE_PERMISSIONS]]
        return "\n".join(["---", *fm_lines, *block, "---", *body_lines])
    data, _ = extract_frontmatter(norm)
    data["permissions"] = list(_DEFAULT_RULE_PERMISSIONS)
    return "\n".join(["---", dump_yaml(data), "---", *body_lines])


def _cmd_doctor(args: argparse.Namespace) -> int:
    root = Path(args.dir).resolve()
    fixes_applied: list[str] = []
    ws = load_workspace(root)
    validation, drift = validate_workspace(ws)

    if args.fix:
        config_changed = False
        rules_changed = False
        unique_skills = list(dict.fromkeys(ws.config.skills))
        if len(unique_skills) != len(ws.config.skills):
            fixes_applied.append(f"Deduplicated {len(ws.config.skills) - len(unique_skills)} duplicate skill(s) in swarm.config.yaml.")
            ws.config.skills = unique_skills
            config_changed = True
        for agent in ws.config.agents:
            ua = list(dict.fromkeys(agent.skills))
            if len(ua) != len(agent.skills):
                fixes_applied.append(f"Deduplicated {len(agent.skills) - len(ua)} duplicate skill(s) in agent '{agent.id}'.")
                agent.skills = ua
                config_changed = True
        if config_changed:
            Path(ws.config_path).write_text(serialize_swarm_config(ws.config), encoding="utf-8", newline="\n")
        if any(d.code == "MISSING_PERMISSIONS_METADATA" for d in validation.diagnostics):
            rp = root / ws.config.rules_file
            updated_rules = _add_default_permissions_to_rules(rp.read_text(encoding="utf-8"))
            if updated_rules is not None:
                rp.write_text(updated_rules, encoding="utf-8", newline="\n")
                rules_changed = True
                fixes_applied.append(f"Added default permissions to {ws.config.rules_file} frontmatter.")
        if not drift.in_sync or config_changed or rules_changed:
            sync_res = _execute_sync(root)
            changed = int(sync_res["createdCount"]) + int(sync_res["updatedCount"])  # type: ignore[arg-type]
            if changed:
                fixes_applied.append(f"Re-synced {changed} IDE target file(s).")
        if fixes_applied or config_changed or rules_changed:
            ws = load_workspace(root)
            validation, drift = validate_workspace(ws)

    tokens = analyze_workspace_tokens(ws.config, ws.rules, ws.skills)
    security = audit_workspace_security(ws) if args.security else None
    drift_count = sum(1 for item in drift.items if item.status != "synced")
    ok = (
        len(validation.errors) == 0
        and drift.in_sync
        and (not args.strict or len(validation.warnings) == 0)
        and (security.safe if security else True)
    )

    if args.json:
        payload: dict[str, object] = {
            "ok": ok,
            "rootDir": ws.root_dir,
            "valid": validation.valid,
            "inSync": drift.in_sync,
            "strict": args.strict,
            "errors": [d.to_dict() for d in validation.errors],
            "warnings": [d.to_dict() for d in validation.warnings],
            "infos": [d.to_dict() for d in validation.infos],
            "drift": [i.to_dict() for i in drift.items],
            "tokens": tokens.to_dict(),
            "summary": {
                "errorCount": len(validation.errors),
                "warningCount": len(validation.warnings),
                "infoCount": len(validation.infos),
                "driftCount": drift_count,
            },
        }
        if security is not None:
            payload["security"] = security.to_dict()
        if args.fix:
            payload["fixesApplied"] = fixes_applied
        print(json.dumps(payload, indent=2))
    else:
        print(f"swarm-forge doctor — {ws.config.project.name} ({ws.config.project.language})")
        if fixes_applied:
            for fix in fixes_applied:
                print(f"  [fix] {fix}")
        for diag in validation.diagnostics:
            print(f"  [{diag.severity.upper()}] {diag.code}: {diag.message}")
        print(
            f"Summary: Errors={len(validation.errors)}, Warnings={len(validation.warnings)}, "
            f"Infos={len(validation.infos)}, Drift={drift_count}"
        )
    return 0 if ok else 1


def _cmd_audit(args: argparse.Namespace) -> int:
    root = Path(args.dir).resolve()
    ws = load_workspace(root)
    report = audit_workspace_security(ws, fail_on=args.fail_on, include_generated=args.include_generated)
    if args.json:
        print(json.dumps(report.to_dict(), indent=2))
    else:
        print(f"swarm-forge audit — scanned {len(report.scanned_sources)} file(s)")
        for f in report.findings:
            print(f"  [{f.severity.upper()}] {f.id} ({f.source}:{f.line}): {f.message}")
        s = report.summary
        print(f"Summary: Critical={s.critical}, High={s.high}, Medium={s.medium}, Low={s.low}, Total={s.total}")
    return 0 if report.safe else 1


def _cmd_stats(args: argparse.Namespace) -> int:
    root = Path(args.dir).resolve()
    ws = load_workspace(root)
    targets = _parse_targets_csv(args.targets)
    report = analyze_workspace_tokens(ws.config, ws.rules, ws.skills, targets=targets, budget_override=args.budget)
    if args.json:
        print(json.dumps(report.to_dict(), indent=2))
    else:
        print(f"swarm-forge stats — Source: {report.total_source_tokens} tokens")
        for tr in report.targets:
            print(f"  {tr.target:<12} {tr.total_tokens:>5}/{tr.budget_limit:<5} ({tr.usage_percent:>5.1f}%) [{tr.status.upper()}]")
    return 1 if (args.fail_on_budget and report.exceeded_targets) else 0


def _cmd_diff(args: argparse.Namespace) -> int:
    root = Path(args.dir).resolve()
    ws = load_workspace(root)
    targets = _parse_targets_csv(args.targets)
    diffs = diff_workspace_targets(ws, targets=targets)
    if args.json:
        print(json.dumps([d.to_dict() for d in diffs], indent=2))
    else:
        changed = [d for d in diffs if d.status != "unchanged"]
        if not changed:
            print("All generated IDE target files are up to date (no diff).")
        for d in changed:
            print(f"--- {d.relative_path} ({d.status}, +{d.additions}/-{d.deletions})")
            for h in d.hunks:
                print(h.header)
                for ln in h.lines:
                    prefix = "+" if ln.type == "add" else "-" if ln.type == "remove" else " "
                    print(f"{prefix}{ln.content}")
    return 0


def _cmd_explain(args: argparse.Namespace) -> int:
    root = Path(args.dir).resolve()
    ws = load_workspace(root)
    result = explain_file_context(ws, args.file)
    if args.json:
        print(json.dumps(result.to_dict(), indent=2))
    else:
        print(f"swarm-forge explain — {result.file_path}")
        print(f"  Rule: {result.rule.title} ({'MATCH' if result.rule.matched else 'SKIP'}) — {result.rule.reason}")
        print(f"  Skills: {result.matched_skill_count}/{result.total_skill_count} matched")
        print(f"  Tokens: {result.matched_tokens}/{result.total_workspace_tokens} (saved {result.saved_tokens}, {result.savings_percent}%)")
    return 0


def _cmd_graph(args: argparse.Namespace) -> int:
    root = Path(args.dir).resolve()
    ws = load_workspace(root)
    graph = build_dependency_graph(ws)
    output = render_graph(graph, args.format)
    if args.out:
        out_path = Path(args.out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(output, encoding="utf-8", newline="\n")
        print(f"Wrote {args.format} dependency graph to {out_path}")
    else:
        sys.stdout.write(output)
    return 0


def _cmd_migrate(args: argparse.Namespace) -> int:
    root = Path(args.dir).resolve()
    ws = load_workspace(root)
    if not is_ide_target(args.from_ide):
        raise ValueError(f"Unsupported source IDE '{args.from_ide}'.")
    if not is_ide_target(args.to_ide):
        raise ValueError(f"Unsupported target IDE '{args.to_ide}'.")
    plan = plan_migration(ws, args.from_ide, args.to_ide)
    write_results = apply_migration(ws, args.to_ide) if args.apply else None
    if args.json:
        payload = plan.to_dict()
        if write_results is not None:
            payload["applied"] = [r.to_dict() for r in write_results]
        print(json.dumps(payload, indent=2))
    else:
        print(f"Migration: {plan.source_ide} -> {plan.target_ide} (fidelity: {plan.fidelity_score}/100)")
        print(f"  Tokens: {plan.source.tokens} -> {plan.target.tokens} ({plan.delta['tokens']:+d}, {plan.delta['tokensPercent']:+.1f}%)")
        for loss in plan.lossy:
            print(f"  [{loss.severity.upper()}] {loss.feature}: {loss.detail}")
        if write_results is not None:
            for wr in write_results:
                print(f"  [{wr.status}] {wr.relative_path}" + (f" ({wr.reason})" if wr.reason else ""))
    return 0


def _cmd_optimize(args: argparse.Namespace) -> int:
    root = Path(args.dir).resolve()
    ws = load_workspace(root)
    rules_path = root / ws.config.rules_file
    raw = rules_path.read_text(encoding="utf-8")
    res = optimize_rules_markdown(raw)
    if args.write and res.changed:
        rules_path.write_text(res.optimized, encoding="utf-8", newline="\n")
    if args.json:
        print(json.dumps({"changed": res.changed, "stats": res.stats.to_dict()}, indent=2))
    else:
        s = res.stats
        print(f"Optimization: {s.original_tokens} -> {s.optimized_tokens} tokens (saved {s.saved_tokens}, {s.saved_percent}%)")
        if args.write and res.changed:
            print(f"Updated {rules_path}")
    return 0


def _cmd_report(args: argparse.Namespace) -> int:
    root = Path(args.dir).resolve()
    ws = load_workspace(root)
    validation, drift = validate_workspace(ws)
    tokens = analyze_workspace_tokens(ws.config, ws.rules, ws.skills)
    security = audit_workspace_security(ws)
    html_doc = render_governance_report_html(ws.config, validation, drift, tokens, security)
    out_path = Path(args.out) if args.out else root / "swarm-forge-report.html"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(html_doc, encoding="utf-8", newline="\n")
    print(f"Generated governance report at {out_path}")
    return 0


def _cmd_mcp(args: argparse.Namespace) -> int:
    start_mcp_stdio_server(args.dir)
    return 0


def _cmd_import(args: argparse.Namespace) -> int:
    root = Path(args.dir).resolve()
    res = import_from_existing_rules(
        root,
        project_name=args.name,
        language=args.language,
        framework=args.framework,
        include_generated=args.include_generated,
    )
    if args.json:
        print(
            json.dumps(
                {
                    "discovered": [s.relative_path for s in res.discovered_sources],
                    "detectedTargets": res.detected_targets,
                    "detectedLanguage": res.detected_language,
                    "detectedFramework": res.detected_framework,
                    "deduplicatedLinesCount": res.deduplicated_lines_count,
                },
                indent=2,
            )
        )
    if not args.dry_run:
        (root / "swarm.config.yaml").write_text(serialize_swarm_config(res.config), encoding="utf-8", newline="\n")
        (root / "rules.md").write_text(res.rules_markdown, encoding="utf-8", newline="\n")
        if not args.json:
            print(f"Imported {len(res.discovered_sources)} rule file(s) into {root}")
    return 0


def _cmd_add(args: argparse.Namespace) -> int:
    root = Path(args.dir).resolve()
    cfg_path = root / "swarm.config.yaml"
    config = parse_swarm_config(cfg_path.read_text(encoding="utf-8"))
    raw_ref = args.skill.strip()
    if raw_ref.startswith(("http://", "https://")):
        fetched = fetch_skill_from_url(raw_ref)
        skill_name = fetched.skill.frontmatter.name
        raw_content = fetched.raw
    else:
        try:
            local = load_local_skill(raw_ref)
            skill_name = local.skill.frontmatter.name
            raw_content = local.raw
        except KeyError:
            if config.registry and config.registry.remote_base_url:
                fetched = fetch_remote_skill_by_name(raw_ref, config.registry.remote_base_url)
                skill_name = fetched.skill.frontmatter.name
                raw_content = fetched.raw
            else:
                raise
    skills_dir = root / config.skills_dir
    skills_dir.mkdir(parents=True, exist_ok=True)
    dest = skills_dir / f"{skill_name}.md"
    dest.write_text(raw_content, encoding="utf-8", newline="\n")
    if skill_name not in config.skills:
        config.skills.append(skill_name)
        cfg_path.write_text(serialize_swarm_config(config), encoding="utf-8", newline="\n")
    if args.sync:
        _execute_sync(root)
    print(f"Added skill '{skill_name}' to {dest}")
    return 0


def _cmd_remove(args: argparse.Namespace) -> int:
    root = Path(args.dir).resolve()
    cfg_path = root / "swarm.config.yaml"
    config = parse_swarm_config(cfg_path.read_text(encoding="utf-8"))
    name = args.skill.strip()
    config.skills = [s for s in config.skills if s != name]
    for agent in config.agents:
        agent.skills = [s for s in agent.skills if s != name]
    cfg_path.write_text(serialize_swarm_config(config), encoding="utf-8", newline="\n")
    if args.delete_file:
        for cand in (root / config.skills_dir / f"{name}.md", root / config.skills_dir / name / "SKILL.md"):
            if cand.is_file():
                cand.unlink()
    if args.sync:
        _execute_sync(root)
    print(f"Removed skill '{name}' from swarm.config.yaml")
    return 0


def _cmd_search(args: argparse.Namespace) -> int:
    if args.presets:
        presets = list_local_presets()
        if args.json:
            print(json.dumps([p.to_dict() for p in presets], indent=2))
        else:
            for p in presets:
                print(f"  {p.id:<20} {p.language:<12} {p.description}")
        return 0
    results = search_local_skills(args.query, tag=args.tag, permission=args.permission)
    if args.json:
        print(json.dumps([r.to_dict() for r in results], indent=2))
    else:
        for r in results:
            print(f"  {r.name:<24} v{r.version:<6} {r.description}")
    return 0


def _cmd_hook(args: argparse.Namespace) -> int:
    action = args.action.strip().lower()
    if action == "install":
        res = install_pre_commit_hook(args.dir, strict=args.strict, force=args.force)
        print(f"Installed swarm-forge pre-commit hook at {res.hook_path}")
        return 0
    if action == "uninstall":
        res = uninstall_pre_commit_hook(args.dir)
        print(f"Hook removed={res.removed}, file_deleted={res.file_deleted} ({res.hook_path})")
        return 0
    if action == "status":
        st = get_pre_commit_hook_status(args.dir)
        print(f"Hook path: {st.hook_path}")
        print(f"Installed: {'yes' if st.installed else 'no'}")
        print(f"Strict: {'yes' if st.strict else 'no'}")
        print(f"Executable: {'yes' if st.executable else 'no'}")
        return 0
    print(f"Error: Unsupported hook action '{args.action}'. Expected install, uninstall, or status.", file=sys.stderr)
    return 1


def _cmd_plan(args: argparse.Namespace) -> int:
    root = Path(args.dir).resolve()
    cfg_path = root / "swarm.config.yaml"
    cfg = parse_swarm_config(cfg_path.read_text(encoding="utf-8")) if cfg_path.is_file() else None
    plan = generate_swarm_plan(args.task, cfg)
    output = json.dumps(plan.to_dict(), indent=2) + "\n" if args.json else format_swarm_plan_markdown(plan)
    if args.out:
        out_path = Path(args.out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(output, encoding="utf-8", newline="\n")
        print(f"Wrote swarm plan to {out_path}")
    else:
        sys.stdout.write(output)
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="swarm-forge",
        description="Single source of truth for AI agent rules, skills, security audits, IDE sync, MCP server, and multi-agent swarm plans.",
    )
    parser.add_argument("-v", "--version", action="version", version=f"swarm-forge {__version__}")
    sub = parser.add_subparsers(dest="command", required=True)

    p = sub.add_parser("init", help="Initialize a swarm-forge workspace")
    p.add_argument("-d", "--dir", default=".")
    p.add_argument("-p", "--preset")
    p.add_argument("-n", "--name")
    p.add_argument("-l", "--language")
    p.add_argument("-f", "--framework")
    p.add_argument("-t", "--targets")
    p.add_argument("--force", action="store_true")
    p.set_defaults(func=_cmd_init)

    p = sub.add_parser("sync", help="Generate or check IDE target rule files")
    p.add_argument("-d", "--dir", default=".")
    p.add_argument("-t", "--targets")
    p.add_argument("--check", action="store_true")
    p.add_argument("--json", action="store_true")
    p.set_defaults(func=_cmd_sync)

    p = sub.add_parser("doctor", help="Validate rules, permissions, conflicts, and sync drift")
    p.add_argument("-d", "--dir", default=".")
    p.add_argument("--json", action="store_true")
    p.add_argument("--strict", action="store_true")
    p.add_argument("--security", action="store_true")
    p.add_argument("--fix", action="store_true")
    p.set_defaults(func=_cmd_doctor)

    p = sub.add_parser("audit", help="Scan workspace for security threats and leaked secrets")
    p.add_argument("-d", "--dir", default=".")
    p.add_argument("--fail-on", choices=SECURITY_SEVERITIES, default="high")
    p.add_argument("--include-generated", action="store_true")
    p.add_argument("--json", action="store_true")
    p.set_defaults(func=_cmd_audit)

    p = sub.add_parser("stats", help="Estimate token usage and check per-IDE budgets")
    p.add_argument("-d", "--dir", default=".")
    p.add_argument("-t", "--targets")
    p.add_argument("--budget", type=int)
    p.add_argument("--fail-on-budget", action="store_true")
    p.add_argument("--json", action="store_true")
    p.set_defaults(func=_cmd_stats)

    p = sub.add_parser("diff", help="Show unified diff for out-of-date IDE targets")
    p.add_argument("-d", "--dir", default=".")
    p.add_argument("-t", "--targets")
    p.add_argument("--json", action="store_true")
    p.set_defaults(func=_cmd_diff)

    p = sub.add_parser("explain", help="Explain rules, skills, agents, and token savings for a file")
    p.add_argument("file")
    p.add_argument("-d", "--dir", default=".")
    p.add_argument("--json", action="store_true")
    p.set_defaults(func=_cmd_explain)

    p = sub.add_parser("graph", help="Generate rule/skill/agent/target dependency graph")
    p.add_argument("-d", "--dir", default=".")
    p.add_argument("--format", choices=GRAPH_FORMATS, default="mermaid")
    p.add_argument("-o", "--out")
    p.set_defaults(func=_cmd_graph)

    p = sub.add_parser("migrate", help="Plan or apply IDE-to-IDE rule migration")
    p.add_argument("--from", dest="from_ide", required=True)
    p.add_argument("--to", dest="to_ide", required=True)
    p.add_argument("-d", "--dir", default=".")
    p.add_argument("--apply", action="store_true")
    p.add_argument("--json", action="store_true")
    p.set_defaults(func=_cmd_migrate)

    p = sub.add_parser("optimize", help="Optimize rules.md idempotently")
    p.add_argument("-d", "--dir", default=".")
    p.add_argument("--write", action="store_true")
    p.add_argument("--json", action="store_true")
    p.set_defaults(func=_cmd_optimize)

    p = sub.add_parser("report", help="Generate offline flat-dark HTML governance report")
    p.add_argument("-d", "--dir", default=".")
    p.add_argument("-o", "--out")
    p.set_defaults(func=_cmd_report)

    p = sub.add_parser("mcp", help="Start zero-dependency stdio MCP server (2024-11-05)")
    p.add_argument("-d", "--dir", default=".")
    p.set_defaults(func=_cmd_mcp)

    p = sub.add_parser("import", help="Import existing IDE rule files into swarm-forge")
    p.add_argument("-d", "--dir", default=".")
    p.add_argument("-n", "--name")
    p.add_argument("-l", "--language")
    p.add_argument("-f", "--framework")
    p.add_argument("--include-generated", action="store_true")
    p.add_argument("--dry-run", action="store_true")
    p.add_argument("--json", action="store_true")
    p.set_defaults(func=_cmd_import)

    p = sub.add_parser("add", help="Add a skill from registry or URL")
    p.add_argument("skill")
    p.add_argument("-d", "--dir", default=".")
    p.add_argument("--sync", action="store_true")
    p.set_defaults(func=_cmd_add)

    p = sub.add_parser("remove", help="Remove a skill from the workspace")
    p.add_argument("skill")
    p.add_argument("-d", "--dir", default=".")
    p.add_argument("--delete-file", action="store_true")
    p.add_argument("--sync", action="store_true")
    p.set_defaults(func=_cmd_remove)

    p = sub.add_parser("search", help="Search built-in skills or presets")
    p.add_argument("query", nargs="?")
    p.add_argument("--tag")
    p.add_argument("--permission", choices=AGENT_PERMISSIONS)
    p.add_argument("--presets", action="store_true")
    p.add_argument("--json", action="store_true")
    p.set_defaults(func=_cmd_search)

    p = sub.add_parser("hook", help="Manage Git pre-commit hook")
    p.add_argument("action", choices=("install", "uninstall", "status"))
    p.add_argument("-d", "--dir", default=".")
    p.add_argument("--strict", action="store_true")
    p.add_argument("--force", action="store_true")
    p.set_defaults(func=_cmd_hook)

    p = sub.add_parser("plan", help="Generate a wave-based multi-agent swarm plan")
    p.add_argument("task")
    p.add_argument("-d", "--dir", default=".")
    p.add_argument("--json", action="store_true")
    p.add_argument("-o", "--out")
    p.set_defaults(func=_cmd_plan)

    return parser


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return int(args.func(args))
    except Exception as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1
