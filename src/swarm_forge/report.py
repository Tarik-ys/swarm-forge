"""Offline flat-dark self-contained HTML governance report generator."""

from __future__ import annotations

import html
from datetime import UTC, datetime

from .schema import AGENT_PERMISSIONS, SwarmConfig
from .security import SecurityScanReport
from .tokens import WorkspaceTokenReport
from .validator import DriftReport, ValidationResult, is_reviewer_or_auditor


def escape_html(raw: str) -> str:
    """Escape HTML special characters safely."""
    return html.escape(raw, quote=True)


def render_governance_report_html(
    config: SwarmConfig,
    validation: ValidationResult,
    drift: DriftReport,
    tokens: WorkspaceTokenReport,
    security: SecurityScanReport,
    *,
    generated_at: str | None = None,
) -> str:
    """Render an offline, zero-external-dependency flat-dark HTML governance report."""
    ts = generated_at or datetime.now(UTC).strftime("%Y-%m-%d %H:%M UTC")
    drift_count = sum(1 for item in drift.items if item.status != "synced")
    ok = validation.valid and drift.in_sync and security.safe
    status_label = "HEALTHY" if ok else "ACTION REQUIRED"
    status_color = "#22c55e" if ok else "#ef4444"

    # Token budget rows
    token_rows = []
    for tr in tokens.targets:
        pct = min(100.0, max(0.0, tr.usage_percent))
        bar_color = "#ef4444" if tr.status == "exceeded" else "#f59e0b" if tr.status == "warning" else "#8b5cf6"
        token_rows.append(
            f"<tr>"
            f"<td><code>{escape_html(tr.target)}</code></td>"
            f"<td>{tr.total_tokens:,} / {tr.budget_limit:,}</td>"
            f"<td><div class='bar'><span style='width:{pct:.1f}%;background:{bar_color}'></span></div></td>"
            f"<td>{tr.usage_percent:.1f}%</td>"
            f"<td><span class='badge badge-{tr.status}'>{escape_html(tr.status.upper())}</span></td>"
            f"</tr>"
        )

    # Agent permission matrix
    perm_headers = "".join(f"<th>{escape_html(p)}</th>" for p in AGENT_PERMISSIONS)
    agent_rows = []
    for agent in config.agents:
        overpriv = is_reviewer_or_auditor(agent.id, agent.name) and any(
            p in ("write", "git") for p in agent.permissions
        )
        cells = []
        for perm in AGENT_PERMISSIONS:
            has_perm = perm in agent.permissions
            cls = "perm-warn" if (overpriv and perm in ("write", "git") and has_perm) else ("perm-yes" if has_perm else "perm-no")
            sym = "✓" if has_perm else "·"
            cells.append(f"<td class='{cls}'>{sym}</td>")
        skills_text = ", ".join(agent.skills) if agent.skills else "—"
        agent_rows.append(
            f"<tr><td><strong>{escape_html(agent.name)}</strong><br><small>{escape_html(agent.id)}</small></td>"
            f"{''.join(cells)}"
            f"<td>{escape_html(skills_text)}</td></tr>"
        )

    # Unified findings
    findings_rows = []
    for diag in validation.diagnostics:
        findings_rows.append(
            f"<tr><td><span class='badge badge-{escape_html(diag.severity)}'>{escape_html(diag.severity.upper())}</span></td>"
            f"<td><code>{escape_html(diag.code)}</code></td>"
            f"<td>{escape_html(diag.source)}</td>"
            f"<td>{escape_html(diag.message)}</td></tr>"
        )
    for sf in security.findings:
        findings_rows.append(
            f"<tr><td><span class='badge badge-{escape_html(sf.severity)}'>{escape_html(sf.severity.upper())}</span></td>"
            f"<td><code>{escape_html(sf.id)}</code></td>"
            f"<td>{escape_html(sf.source)}:{sf.line}</td>"
            f"<td>{escape_html(sf.message)}</td></tr>"
        )
    findings_html = (
        "\n".join(findings_rows)
        if findings_rows
        else "<tr><td colspan='4' class='empty'>No diagnostics or security findings detected.</td></tr>"
    )

    # Sync drift rows
    drift_rows = [
        f"<tr><td><code>{escape_html(item.target)}</code></td>"
        f"<td><code>{escape_html(item.relative_path)}</code></td>"
        f"<td><span class='badge badge-{escape_html(item.status)}'>{escape_html(item.status.upper())}</span></td></tr>"
        for item in drift.items
    ]

    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{escape_html(config.project.name)} — swarm-forge Governance Report</title>
<style>
  :root {{
    --bg: #0f1117; --surface: #171a23; --border: #272b38;
    --text: #e5e7eb; --muted: #9ca3af; --accent: #8b5cf6;
  }}
  * {{ box-sizing: border-box; }}
  body {{ margin: 0; font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--text); line-height: 1.5; }}
  .wrap {{ max-width: 1120px; margin: 0 auto; padding: 32px 24px 64px; }}
  header {{ display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 1px solid var(--border); padding-bottom: 20px; margin-bottom: 24px; gap: 16px; }}
  h1 {{ margin: 0 0 6px; font-size: 24px; letter-spacing: -0.02em; }}
  h2 {{ margin: 28px 0 12px; font-size: 16px; color: #f3f4f6; }}
  .meta {{ color: var(--muted); font-size: 13px; }}
  .pill {{ padding: 6px 12px; border-radius: 999px; font-size: 12px; font-weight: 700; color: #0b0d12; background: {status_color}; }}
  .grid {{ display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 12px; margin-bottom: 24px; }}
  .card {{ background: var(--surface); border: 1px solid var(--border); border-radius: 10px; padding: 14px 16px; }}
  .card .k {{ color: var(--muted); font-size: 12px; }}
  .card .v {{ font-size: 22px; font-weight: 700; margin-top: 4px; }}
  .panel {{ background: var(--surface); border: 1px solid var(--border); border-radius: 10px; overflow-x: auto; }}
  table {{ width: 100%; border-collapse: collapse; font-size: 13px; }}
  th, td {{ padding: 10px 14px; text-align: left; border-bottom: 1px solid var(--border); }}
  th {{ color: var(--muted); font-weight: 600; font-size: 12px; text-transform: uppercase; letter-spacing: 0.04em; }}
  tr:last-child td {{ border-bottom: none; }}
  code {{ font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; background: #1f2430; padding: 2px 6px; border-radius: 4px; }}
  .bar {{ width: 140px; height: 8px; background: #262b3a; border-radius: 99px; overflow: hidden; }}
  .bar span {{ display: block; height: 100%; }}
  .badge {{ display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 600; }}
  .badge-ok, .badge-synced {{ background: #14532d; color: #86efac; }}
  .badge-warning, .badge-high, .badge-outdated {{ background: #78350f; color: #fde68a; }}
  .badge-exceeded, .badge-error, .badge-critical, .badge-missing {{ background: #7f1d1d; color: #fca5a5; }}
  .badge-info, .badge-low, .badge-medium {{ background: #1e3a8a; color: #bfdbfe; }}
  .perm-yes {{ color: #86efac; text-align: center; font-weight: 700; }}
  .perm-no {{ color: #4b5563; text-align: center; }}
  .perm-warn {{ color: #fca5a5; text-align: center; font-weight: 700; }}
  .empty {{ color: var(--muted); text-align: center; padding: 20px; }}
  footer {{ margin-top: 32px; color: var(--muted); font-size: 12px; text-align: center; }}
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <h1>{escape_html(config.project.name)} — Governance Report</h1>
      <div class="meta">Language: {escape_html(config.project.language)} &middot; Targets: {escape_html(", ".join(config.targets))} &middot; Generated: {escape_html(ts)}</div>
    </div>
    <span class="pill">{status_label}</span>
  </header>

  <section class="grid">
    <div class="card"><div class="k">Errors</div><div class="v">{len(validation.errors)}</div></div>
    <div class="card"><div class="k">Warnings</div><div class="v">{len(validation.warnings)}</div></div>
    <div class="card"><div class="k">Security Findings</div><div class="v">{security.summary.total}</div></div>
    <div class="card"><div class="k">Sync Drift</div><div class="v">{drift_count}</div></div>
    <div class="card"><div class="k">Source Tokens</div><div class="v">{tokens.total_source_tokens:,}</div></div>
  </section>

  <h2>Token Budget by IDE Target</h2>
  <div class="panel"><table>
    <thead><tr><th>Target</th><th>Tokens / Limit</th><th>Usage</th><th>%</th><th>Status</th></tr></thead>
    <tbody>{"".join(token_rows)}</tbody>
  </table></div>

  <h2>Agent Permissions Matrix</h2>
  <div class="panel"><table>
    <thead><tr><th>Agent</th>{perm_headers}<th>Skills</th></tr></thead>
    <tbody>{"".join(agent_rows) or "<tr><td colspan='7' class='empty'>No agents defined.</td></tr>"}</tbody>
  </table></div>

  <h2>Diagnostics &amp; Security Findings</h2>
  <div class="panel"><table>
    <thead><tr><th>Severity</th><th>Code</th><th>Source</th><th>Message</th></tr></thead>
    <tbody>{findings_html}</tbody>
  </table></div>

  <h2>IDE Sync Drift</h2>
  <div class="panel"><table>
    <thead><tr><th>Target</th><th>File</th><th>Status</th></tr></thead>
    <tbody>{"".join(drift_rows) or "<tr><td colspan='3' class='empty'>No target files generated.</td></tr>"}</tbody>
  </table></div>

  <footer>Generated offline by <code>swarm-forge v1.0.0</code> &middot; Zero external requests</footer>
</div>
</body>
</html>
"""
