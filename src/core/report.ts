import type { LoadedWorkspace } from "./parser.js";
import type { AgentPermission, AgentRole } from "./schema.js";
import type { SecurityFinding, SecurityScanReport, SecuritySeverity } from "./security.js";
import type { TargetTokenReport, WorkspaceTokenReport } from "./tokens.js";
import type {
  DriftItem,
  DriftReport,
  ValidationDiagnostic,
  ValidationResult,
} from "./validator.js";

export interface GovernanceReportInput {
  workspace: LoadedWorkspace;
  validation: ValidationResult;
  drift: DriftReport;
  tokens: WorkspaceTokenReport;
  security: SecurityScanReport;
}

export interface GovernanceReportOptions {
  title?: string;
  generatedAt?: string;
}

type FilterGroup = "critical-error" | "high-warning" | "info-low";

interface UnifiedFindingRow {
  kind: "diagnostic" | "security";
  severityLabel: string;
  tone: "error" | "warning" | "info";
  filterGroup: FilterGroup;
  code: string;
  category?: string;
  source: string;
  message: string;
  excerpt?: string;
  guidance?: string;
}

const PERMISSION_COLUMNS: ReadonlyArray<{ key: AgentPermission; label: string }> = [
  { key: "read", label: "Read" },
  { key: "write", label: "Write" },
  { key: "execute", label: "Exec" },
  { key: "network", label: "Net" },
  { key: "git", label: "Git" },
];

const REVIEWER_NAME_PATTERN =
  /(?:^|[^a-z0-9])(?:review(?:er)?|audit(?:or)?|inspector)(?:[^a-z0-9]|$)/i;

const NUMBER_FORMATTER = new Intl.NumberFormat("en-US");

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatNumber(value: number): string {
  return NUMBER_FORMATTER.format(Number.isFinite(value) ? value : 0);
}

function isReviewerRole(agent: AgentRole): boolean {
  return REVIEWER_NAME_PATTERN.test(`${agent.id} ${agent.name}`);
}

function getElevatedReviewerPermissions(agent: AgentRole): AgentPermission[] {
  if (!isReviewerRole(agent)) {
    return [];
  }
  return agent.permissions.filter((perm) => perm === "write" || perm === "git");
}

function mapDiagnosticToRow(diagnostic: ValidationDiagnostic): UnifiedFindingRow {
  const tone =
    diagnostic.severity === "error"
      ? "error"
      : diagnostic.severity === "warning"
        ? "warning"
        : "info";
  const filterGroup: FilterGroup =
    diagnostic.severity === "error"
      ? "critical-error"
      : diagnostic.severity === "warning"
        ? "high-warning"
        : "info-low";

  return {
    kind: "diagnostic",
    severityLabel: diagnostic.severity,
    tone,
    filterGroup,
    code: diagnostic.code,
    source: diagnostic.source,
    message: diagnostic.message,
    guidance: diagnostic.suggestion,
  };
}

function securitySeverityRank(severity: SecuritySeverity): number {
  switch (severity) {
    case "critical":
      return 4;
    case "high":
      return 3;
    case "medium":
      return 2;
    case "low":
      return 1;
  }
}

function mapSecurityFindingToRow(finding: SecurityFinding): UnifiedFindingRow {
  const filterGroup: FilterGroup =
    finding.severity === "critical"
      ? "critical-error"
      : finding.severity === "high" || finding.severity === "medium"
        ? "high-warning"
        : "info-low";
  const tone =
    finding.severity === "critical"
      ? "error"
      : finding.severity === "high" || finding.severity === "medium"
        ? "warning"
        : "info";
  const location =
    finding.column !== undefined
      ? `${finding.source}:${finding.line}:${finding.column}`
      : `${finding.source}:${finding.line}`;

  return {
    kind: "security",
    severityLabel: finding.severity,
    tone,
    filterGroup,
    code: finding.id,
    category: finding.category,
    source: location,
    message: finding.message,
    excerpt: finding.excerpt,
    guidance: finding.remediation,
  };
}

function buildUnifiedFindings(
  validation: ValidationResult,
  security: SecurityScanReport,
): UnifiedFindingRow[] {
  const diagnosticRows = [...validation.errors, ...validation.warnings, ...validation.infos].map(
    mapDiagnosticToRow,
  );

  const sortedSecurity = [...security.findings].sort((a, b) => {
    const rankDiff = securitySeverityRank(b.severity) - securitySeverityRank(a.severity);
    if (rankDiff !== 0) {
      return rankDiff;
    }
    const srcDiff = a.source.localeCompare(b.source);
    if (srcDiff !== 0) {
      return srcDiff;
    }
    return a.line - b.line;
  });

  const securityRows = sortedSecurity.map(mapSecurityFindingToRow);

  const groupOrder: Record<FilterGroup, number> = {
    "critical-error": 0,
    "high-warning": 1,
    "info-low": 2,
  };

  return [...securityRows, ...diagnosticRows].sort((a, b) => {
    const gDiff = groupOrder[a.filterGroup] - groupOrder[b.filterGroup];
    if (gDiff !== 0) {
      return gDiff;
    }
    if (a.kind !== b.kind) {
      return a.kind === "security" ? -1 : 1;
    }
    return a.code.localeCompare(b.code);
  });
}

function renderTokenBudgetSection(tokens: WorkspaceTokenReport, rulesFile: string): string {
  const skillTokensTotal = tokens.skills.reduce((sum, item) => sum + item.tokens, 0);
  const rowsHtml =
    tokens.targets.length === 0
      ? `<tr><td colspan="6" class="empty-cell">No IDE targets configured.</td></tr>`
      : tokens.targets
          .map((targetReport: TargetTokenReport) => {
            const isHeaviest =
              tokens.heaviestTarget !== null && targetReport.target === tokens.heaviestTarget;
            const barWidth = Math.min(100, Math.max(0, targetReport.usagePercent));
            const barClass =
              targetReport.status === "exceeded"
                ? "bar-fill bar-fill-error"
                : targetReport.status === "warning"
                  ? "bar-fill bar-fill-warning"
                  : "bar-fill";
            const statusClass =
              targetReport.status === "exceeded"
                ? "status-tag status-error"
                : targetReport.status === "warning"
                  ? "status-tag status-warning"
                  : "status-tag status-ok";
            const rowClass = isHeaviest ? "row-highlight" : "";
            const heaviestBadge = isHeaviest ? `<span class="tag-mono">heaviest</span>` : "";
            const fileCount = targetReport.files.length;

            return `<tr class="${rowClass}">
              <td class="cell-primary">
                <div class="target-cell">
                  <span class="mono">${escapeHtml(targetReport.target)}</span>
                  ${heaviestBadge}
                </div>
              </td>
              <td class="cell-bar">
                <div class="bar-track" role="progressbar" aria-valuenow="${targetReport.usagePercent}" aria-valuemin="0" aria-valuemax="100" aria-label="${escapeHtml(targetReport.target)} token budget usage">
                  <div class="${barClass}" style="width: ${barWidth.toFixed(1)}%"></div>
                </div>
              </td>
              <td class="num mono">${formatNumber(targetReport.totalTokens)} <span class="muted">/ ${formatNumber(targetReport.budgetLimit)}</span></td>
              <td class="num mono">${targetReport.usagePercent.toFixed(1)}%</td>
              <td class="num mono muted">${fileCount}</td>
              <td><span class="${statusClass}">${escapeHtml(targetReport.status)}</span></td>
            </tr>`;
          })
          .join("\n");

  return `<section class="panel" aria-labelledby="section-tokens">
      <div class="panel-head">
        <div>
          <h2 id="section-tokens">Token Budget</h2>
          <p class="panel-sub">Estimated context footprint per configured IDE target. Source: <span class="mono">${escapeHtml(rulesFile)}</span> (${formatNumber(tokens.rules.tokens)} tokens) + ${tokens.skills.length} active skill(s) (${formatNumber(skillTokensTotal)} tokens).</p>
        </div>
        <span class="panel-meta mono">${tokens.targets.length} target(s)</span>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Target</th>
              <th>Utilization</th>
              <th class="num">Tokens / Limit</th>
              <th class="num">Usage</th>
              <th class="num">Files</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            ${rowsHtml}
          </tbody>
        </table>
      </div>
    </section>`;
}

function renderAgentMatrixSection(agents: AgentRole[], validation: ValidationResult): string {
  const flaggedAgentIds = new Set<string>();
  for (const diag of validation.diagnostics) {
    if (diag.code === "OVERPRIVILEGED_AGENT" && diag.source.startsWith("agent:")) {
      flaggedAgentIds.add(diag.source.slice("agent:".length));
    }
  }

  const headerPermCells = PERMISSION_COLUMNS.map(
    (col) => `<th class="center">${escapeHtml(col.label)}</th>`,
  ).join("");

  const rowsHtml =
    agents.length === 0
      ? `<tr><td colspan="7" class="empty-cell">No agent roles defined in swarm.config.yaml.</td></tr>`
      : agents
          .map((agent) => {
            const elevated = getElevatedReviewerPermissions(agent);
            const isOverPrivileged = elevated.length > 0 || flaggedAgentIds.has(agent.id);
            const rowClass = isOverPrivileged ? "row-warning" : "";
            const permCells = PERMISSION_COLUMNS.map((col) => {
              const hasPerm = agent.permissions.includes(col.key);
              if (!hasPerm) {
                return `<td class="center perm-cell perm-off" aria-label="${escapeHtml(col.label)}: denied">&mdash;</td>`;
              }
              const isElevatedCell = elevated.includes(col.key);
              const cls = isElevatedCell
                ? "center perm-cell perm-warn"
                : "center perm-cell perm-on";
              return `<td class="${cls}" aria-label="${escapeHtml(col.label)}: granted">&#9679;</td>`;
            }).join("");

            const skillsHtml =
              agent.skills.length === 0
                ? `<span class="muted">&mdash;</span>`
                : `<div class="chip-list">${agent.skills
                    .map((skill) => `<span class="tag-mono">${escapeHtml(skill)}</span>`)
                    .join("")}</div>`;

            const reviewerBadge = isOverPrivileged
              ? `<span class="status-tag status-warning">over-privileged</span>`
              : isReviewerRole(agent)
                ? `<span class="tag-mono">reviewer</span>`
                : "";

            return `<tr class="${rowClass}">
              <td class="cell-agent">
                <div class="agent-title">
                  <span class="mono agent-id">${escapeHtml(agent.id)}</span>
                  <span class="agent-name">${escapeHtml(agent.name)}</span>
                  ${reviewerBadge}
                </div>
                <div class="agent-desc">${escapeHtml(agent.description)}</div>
              </td>
              ${permCells}
              <td>${skillsHtml}</td>
            </tr>`;
          })
          .join("\n");

  const overPrivilegedCount = agents.filter(
    (agent) => getElevatedReviewerPermissions(agent).length > 0 || flaggedAgentIds.has(agent.id),
  ).length;

  return `<section class="panel" aria-labelledby="section-agents">
      <div class="panel-head">
        <div>
          <h2 id="section-agents">Agent Permissions &amp; Skills</h2>
          <p class="panel-sub">Declared access matrix across roles. Filled dot (&#9679;) indicates granted permission; dash (&mdash;) indicates not granted.${overPrivilegedCount > 0 ? ` ${overPrivilegedCount} reviewer role(s) carry elevated write/git permissions.` : ""}</p>
        </div>
        <span class="panel-meta mono">${agents.length} agent(s)</span>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Agent Role</th>
              ${headerPermCells}
              <th>Assigned Skills</th>
            </tr>
          </thead>
          <tbody>
            ${rowsHtml}
          </tbody>
        </table>
      </div>
    </section>`;
}

function renderFindingsSection(validation: ValidationResult, security: SecurityScanReport): string {
  const rows = buildUnifiedFindings(validation, security);
  const criticalErrorCount = rows.filter((row) => row.filterGroup === "critical-error").length;
  const highWarningCount = rows.filter((row) => row.filterGroup === "high-warning").length;
  const infoLowCount = rows.filter((row) => row.filterGroup === "info-low").length;

  const rowsHtml = rows
    .map((row) => {
      const searchParts = [
        row.kind,
        row.severityLabel,
        row.code,
        row.category ?? "",
        row.source,
        row.message,
        row.excerpt ?? "",
        row.guidance ?? "",
      ];
      const searchIndex = searchParts.join(" ").toLowerCase();
      const severityClass =
        row.tone === "error"
          ? "status-tag status-error"
          : row.tone === "warning"
            ? "status-tag status-warning"
            : "status-tag status-neutral";

      const categoryHtml = row.category
        ? `<span class="tag-mono">${escapeHtml(row.category)}</span>`
        : "";
      const excerptHtml =
        row.excerpt && row.excerpt.length > 0
          ? `<div class="finding-excerpt"><code>${escapeHtml(row.excerpt)}</code></div>`
          : "";
      const guidanceHtml =
        row.guidance && row.guidance.length > 0
          ? `<div class="finding-guidance">${escapeHtml(row.guidance)}</div>`
          : "";

      return `<article class="finding-row" data-finding-row data-severity-group="${row.filterGroup}" data-search="${escapeHtml(searchIndex)}">
          <div class="finding-meta">
            <span class="${severityClass}">${escapeHtml(row.severityLabel)}</span>
            <span class="mono finding-code">${escapeHtml(row.code)}</span>
            <span class="tag-mono">${escapeHtml(row.kind)}</span>
            ${categoryHtml}
            <span class="finding-source mono">${escapeHtml(row.source)}</span>
          </div>
          <p class="finding-message">${escapeHtml(row.message)}</p>
          ${excerptHtml}
          ${guidanceHtml}
        </article>`;
    })
    .join("\n");

  const emptyMessage =
    rows.length === 0
      ? "No diagnostics or security findings detected."
      : "No findings match the current search and severity filter.";

  const emptyInitialAttr = rows.length === 0 ? "" : " hidden";

  return `<section class="panel" aria-labelledby="section-findings">
      <div class="panel-head">
        <div>
          <h2 id="section-findings">Diagnostics &amp; Security Findings</h2>
          <p class="panel-sub">Validation diagnostics and security audit results. Secret values in excerpts are redacted prior to rendering.</p>
        </div>
        <span class="panel-meta mono" id="findings-count">Showing ${rows.length} of ${rows.length}</span>
      </div>
      <div class="controls">
        <div class="search-wrap">
          <input
            type="search"
            id="findings-search"
            class="search-input"
            placeholder="Search by code, source, message, or excerpt..."
            aria-label="Search diagnostics and security findings"
            autocomplete="off"
          >
        </div>
        <div class="filter-group" role="group" aria-label="Filter findings by severity">
          <button type="button" class="filter-btn is-active" data-filter="all" aria-pressed="true">All <span class="count">${rows.length}</span></button>
          <button type="button" class="filter-btn" data-filter="critical-error" aria-pressed="false">Error/Critical <span class="count">${criticalErrorCount}</span></button>
          <button type="button" class="filter-btn" data-filter="high-warning" aria-pressed="false">Warning/High <span class="count">${highWarningCount}</span></button>
          <button type="button" class="filter-btn" data-filter="info-low" aria-pressed="false">Info/Low <span class="count">${infoLowCount}</span></button>
        </div>
      </div>
      <div class="findings-list" id="findings-list">
        ${rowsHtml}
        <div class="empty-state" id="findings-empty"${emptyInitialAttr}>${escapeHtml(emptyMessage)}</div>
      </div>
    </section>`;
}

function renderDriftSection(drift: DriftReport): string {
  const driftIssueCount = drift.items.filter((item) => item.status !== "synced").length;

  const rowsHtml =
    drift.items.length === 0
      ? `<tr><td colspan="3" class="empty-cell">No generated target files expected.</td></tr>`
      : drift.items
          .map((item: DriftItem) => {
            const statusClass =
              item.status === "synced"
                ? "status-tag status-ok"
                : item.status === "outdated"
                  ? "status-tag status-warning"
                  : "status-tag status-error";
            return `<tr>
              <td class="mono">${escapeHtml(item.target)}</td>
              <td class="mono path-cell">${escapeHtml(item.relativePath)}</td>
              <td><span class="${statusClass}">${escapeHtml(item.status)}</span></td>
            </tr>`;
          })
          .join("\n");

  return `<section class="panel" aria-labelledby="section-drift">
      <div class="panel-head">
        <div>
          <h2 id="section-drift">Sync Drift</h2>
          <p class="panel-sub">Comparison between generated IDE target files on disk and the current rules and skills source.</p>
        </div>
        <span class="panel-meta mono">${driftIssueCount} drifted of ${drift.items.length}</span>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Target</th>
              <th>Output File</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            ${rowsHtml}
          </tbody>
        </table>
      </div>
    </section>`;
}

export function renderGovernanceReportHtml(
  input: GovernanceReportInput,
  options: GovernanceReportOptions = {},
): string {
  const { workspace, validation, drift, tokens, security } = input;
  const { config } = workspace;

  const projectName = config.project.name;
  const languageLabel = config.project.framework
    ? `${config.project.language} / ${config.project.framework}`
    : config.project.language;
  const reportTitle = options.title?.trim() || `${projectName} — Governance Report`;
  const generatedAt = options.generatedAt?.trim() || undefined;

  const driftIssueCount = drift.items.filter((item) => item.status !== "synced").length;
  const isHealthy = validation.errors.length === 0 && security.safe && drift.inSync;
  const overallLabel = isHealthy ? "Healthy" : "Issues Detected";
  const overallBadgeClass = isHealthy ? "overall-badge overall-ok" : "overall-badge overall-issue";
  const skillTokensTotal = tokens.skills.reduce((sum, item) => sum + item.tokens, 0);

  const securityMetricClass = !security.safe
    ? "metric-value tone-error"
    : security.summary.total > 0
      ? "metric-value tone-warning"
      : "metric-value tone-ok";

  const driftMetricClass =
    driftIssueCount > 0 ? "metric-value tone-warning" : "metric-value tone-ok";

  const timestampHtml = generatedAt
    ? `<span class="meta-sep" aria-hidden="true">/</span><span class="mono">${escapeHtml(generatedAt)}</span>`
    : "";

  const footerTimestampHtml = generatedAt
    ? ` &middot; <span class="mono">${escapeHtml(generatedAt)}</span>`
    : "";

  const descriptionHtml = config.project.description
    ? `<p class="project-desc">${escapeHtml(config.project.description)}</p>`
    : "";

  const skillsSubtext =
    workspace.missingSkills.length > 0
      ? `${workspace.missingSkills.length} missing`
      : `${config.skills.length} configured`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(reportTitle)}</title>
  <style>
    :root {
      --bg: #09090b;
      --surface: #111114;
      --surface-subtle: #18181b;
      --border: #27272a;
      --text: #f4f4f5;
      --text-secondary: #a1a1aa;
      --text-muted: #71717a;
      --ok: #3fb950;
      --warn: #d29922;
      --err: #f85149;
      --font-sans: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      --font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace;
    }

    *,
    *::before,
    *::after {
      box-sizing: border-box;
    }

    html,
    body {
      margin: 0;
      padding: 0;
      max-width: 100%;
      overflow-x: hidden;
      background-color: var(--bg);
      color: var(--text);
      font-family: var(--font-sans);
      font-size: 14px;
      line-height: 1.5;
      -webkit-font-smoothing: antialiased;
    }

    .container {
      width: 100%;
      max-width: 1120px;
      margin: 0 auto;
      padding: 36px 24px 64px;
    }

    .mono {
      font-family: var(--font-mono);
    }

    .muted {
      color: var(--text-muted);
    }

    .header {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 20px;
      padding-bottom: 24px;
      border-bottom: 1px solid var(--border);
    }

    .header-main {
      min-width: 0;
    }

    .eyebrow {
      font-family: var(--font-mono);
      font-size: 11px;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: var(--text-muted);
      margin-bottom: 6px;
    }

    h1 {
      margin: 0;
      font-size: 24px;
      font-weight: 600;
      letter-spacing: -0.02em;
      line-height: 1.25;
      color: var(--text);
      overflow-wrap: anywhere;
    }

    .meta-row {
      margin-top: 8px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      font-size: 13px;
      color: var(--text-secondary);
    }

    .meta-sep {
      color: var(--text-muted);
    }

    .project-desc {
      margin: 10px 0 0;
      font-size: 13px;
      color: var(--text-secondary);
      max-width: 72ch;
    }

    .overall-badge {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 6px 12px;
      font-family: var(--font-mono);
      font-size: 12px;
      font-weight: 500;
      border: 1px solid var(--border);
      background-color: var(--surface);
      white-space: nowrap;
      flex-shrink: 0;
    }

    .overall-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background-color: currentColor;
      flex-shrink: 0;
    }

    .overall-ok {
      color: var(--ok);
    }

    .overall-issue {
      color: var(--err);
    }

    .metrics {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      margin-top: 24px;
      background-color: var(--surface);
      border: 1px solid var(--border);
    }

    .metric {
      padding: 18px 20px;
      border-right: 1px solid var(--border);
      min-width: 0;
    }

    .metric:last-child {
      border-right: none;
    }

    .metric-label {
      font-size: 11px;
      font-family: var(--font-mono);
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--text-muted);
    }

    .metric-value {
      margin-top: 8px;
      font-size: 26px;
      font-weight: 600;
      font-family: var(--font-mono);
      font-variant-numeric: tabular-nums;
      line-height: 1.15;
      color: var(--text);
    }

    .metric-sub {
      margin-top: 6px;
      font-size: 12px;
      color: var(--text-secondary);
      overflow-wrap: anywhere;
    }

    .tone-ok {
      color: var(--ok);
    }

    .tone-warning {
      color: var(--warn);
    }

    .tone-error {
      color: var(--err);
    }

    .panel {
      margin-top: 28px;
      background-color: var(--surface);
      border: 1px solid var(--border);
    }

    .panel-head {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 16px;
      padding: 18px 20px;
      border-bottom: 1px solid var(--border);
    }

    h2 {
      margin: 0;
      font-size: 15px;
      font-weight: 600;
      letter-spacing: -0.01em;
      color: var(--text);
    }

    .panel-sub {
      margin: 4px 0 0;
      font-size: 12.5px;
      color: var(--text-secondary);
    }

    .panel-meta {
      font-size: 12px;
      color: var(--text-muted);
      white-space: nowrap;
      flex-shrink: 0;
      padding-top: 2px;
    }

    .table-wrap {
      width: 100%;
      overflow-x: auto;
    }

    .data-table {
      width: 100%;
      border-collapse: collapse;
      text-align: left;
    }

    .data-table thead th {
      padding: 10px 16px;
      font-family: var(--font-mono);
      font-size: 11px;
      font-weight: 500;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--text-muted);
      border-bottom: 1px solid var(--border);
      white-space: nowrap;
      background-color: var(--bg);
    }

    .data-table tbody td {
      padding: 12px 16px;
      border-bottom: 1px solid var(--border);
      color: var(--text-secondary);
      vertical-align: middle;
    }

    .data-table tbody tr:last-child td {
      border-bottom: none;
    }

    .data-table .num {
      text-align: right;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }

    .data-table .center {
      text-align: center;
      white-space: nowrap;
    }

    .cell-primary {
      color: var(--text);
      font-weight: 500;
    }

    .row-highlight {
      background-color: var(--surface-subtle);
    }

    .row-warning td:first-child {
      border-left: 2px solid var(--warn);
    }

    .target-cell {
      display: flex;
      align-items: center;
      gap: 8px;
      white-space: nowrap;
    }

    .cell-bar {
      width: 240px;
      min-width: 140px;
    }

    .bar-track {
      width: 100%;
      height: 6px;
      background-color: var(--border);
      overflow: hidden;
    }

    .bar-fill {
      height: 100%;
      background-color: var(--text);
    }

    .bar-fill-warning {
      background-color: var(--warn);
    }

    .bar-fill-error {
      background-color: var(--err);
    }

    .status-tag {
      display: inline-block;
      padding: 2px 7px;
      font-family: var(--font-mono);
      font-size: 11px;
      font-weight: 500;
      text-transform: lowercase;
      border: 1px solid var(--border);
      background-color: var(--bg);
      white-space: nowrap;
    }

    .status-ok {
      color: var(--ok);
    }

    .status-warning {
      color: var(--warn);
    }

    .status-error {
      color: var(--err);
    }

    .status-neutral {
      color: var(--text-secondary);
    }

    .tag-mono {
      display: inline-block;
      padding: 1px 6px;
      font-family: var(--font-mono);
      font-size: 11px;
      color: var(--text-secondary);
      border: 1px solid var(--border);
      background-color: var(--bg);
      white-space: nowrap;
    }

    .cell-agent {
      min-width: 220px;
    }

    .agent-title {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
    }

    .agent-id {
      color: var(--text);
      font-weight: 600;
      font-size: 13px;
    }

    .agent-name {
      color: var(--text-secondary);
      font-size: 12.5px;
    }

    .agent-desc {
      margin-top: 3px;
      font-size: 12px;
      color: var(--text-muted);
    }

    .perm-cell {
      font-size: 13px;
      width: 56px;
    }

    .perm-on {
      color: var(--text);
    }

    .perm-warn {
      color: var(--warn);
    }

    .perm-off {
      color: var(--text-muted);
    }

    .chip-list {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
      min-width: 140px;
    }

    .path-cell {
      color: var(--text);
      overflow-wrap: anywhere;
    }

    .empty-cell {
      text-align: center;
      color: var(--text-muted);
      padding: 24px 16px;
    }

    .controls {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 14px 20px;
      border-bottom: 1px solid var(--border);
      background-color: var(--bg);
    }

    .search-wrap {
      flex: 1 1 260px;
      min-width: 0;
    }

    .search-input {
      width: 100%;
      height: 34px;
      padding: 0 12px;
      font-family: var(--font-sans);
      font-size: 13px;
      color: var(--text);
      background-color: var(--surface);
      border: 1px solid var(--border);
      border-radius: 0;
      outline: none;
    }

    .search-input::placeholder {
      color: var(--text-muted);
    }

    .search-input:focus {
      border-color: var(--text-secondary);
    }

    .filter-group {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }

    .filter-btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      height: 34px;
      padding: 0 10px;
      font-family: var(--font-mono);
      font-size: 11.5px;
      color: var(--text-secondary);
      background-color: var(--surface);
      border: 1px solid var(--border);
      border-radius: 0;
      cursor: pointer;
      white-space: nowrap;
    }

    .filter-btn:hover {
      color: var(--text);
      border-color: var(--text-muted);
    }

    .filter-btn.is-active {
      color: var(--bg);
      background-color: var(--text);
      border-color: var(--text);
    }

    .filter-btn .count {
      font-variant-numeric: tabular-nums;
      opacity: 0.75;
    }

    .findings-list {
      display: block;
    }

    .finding-row {
      padding: 16px 20px;
      border-bottom: 1px solid var(--border);
    }

    .finding-row:last-of-type {
      border-bottom: none;
    }

    .finding-row[hidden] {
      display: none;
    }

    .finding-meta {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
    }

    .finding-code {
      font-size: 12.5px;
      font-weight: 600;
      color: var(--text);
    }

    .finding-source {
      font-size: 12px;
      color: var(--text-muted);
      overflow-wrap: anywhere;
    }

    .finding-message {
      margin: 8px 0 0;
      font-size: 13.5px;
      color: var(--text);
      overflow-wrap: anywhere;
    }

    .finding-excerpt {
      margin-top: 8px;
      padding: 8px 10px;
      background-color: var(--bg);
      border: 1px solid var(--border);
      overflow-x: auto;
    }

    .finding-excerpt code {
      font-family: var(--font-mono);
      font-size: 12px;
      color: var(--text-secondary);
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }

    .finding-guidance {
      margin-top: 8px;
      font-size: 12px;
      color: var(--text-muted);
      overflow-wrap: anywhere;
    }

    .empty-state {
      padding: 28px 20px;
      text-align: center;
      font-size: 13px;
      color: var(--text-muted);
    }

    .empty-state[hidden] {
      display: none;
    }

    .footer {
      margin-top: 32px;
      padding-top: 18px;
      border-top: 1px solid var(--border);
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      font-size: 12px;
      color: var(--text-muted);
    }

    @media (max-width: 820px) {
      .metrics {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }

      .metric:nth-child(2) {
        border-right: none;
      }

      .metric:nth-child(1),
      .metric:nth-child(2) {
        border-bottom: 1px solid var(--border);
      }
    }

    @media (max-width: 640px) {
      .container {
        padding: 20px 16px 48px;
      }

      .header {
        flex-direction: column;
        align-items: flex-start;
      }

      .panel-head {
        flex-direction: column;
        gap: 6px;
      }

      .controls {
        flex-direction: column;
        align-items: stretch;
      }

      .search-wrap {
        flex: none;
        width: 100%;
      }
    }

    @media (max-width: 390px) {
      .metrics {
        grid-template-columns: 1fr;
      }

      .metric {
        border-right: none;
        border-bottom: 1px solid var(--border);
      }

      .metric:last-child {
        border-bottom: none;
      }
    }
  </style>
</head>
<body>
  <main class="container">
    <header class="header">
      <div class="header-main">
        <div class="eyebrow">swarm-forge governance report</div>
        <h1>${escapeHtml(reportTitle)}</h1>
        <div class="meta-row">
          <span>Project: <strong style="color: var(--text); font-weight: 500;">${escapeHtml(projectName)}</strong></span>
          <span class="meta-sep" aria-hidden="true">/</span>
          <span>${escapeHtml(languageLabel)}</span>
          <span class="meta-sep" aria-hidden="true">/</span>
          <span>${config.targets.length} IDE target(s)</span>
          ${timestampHtml}
        </div>
        ${descriptionHtml}
      </div>
      <div class="${overallBadgeClass}" role="status">
        <span class="overall-dot" aria-hidden="true"></span>
        <span>${escapeHtml(overallLabel)}</span>
      </div>
    </header>

    <section class="metrics" aria-label="Governance summary metrics">
      <div class="metric">
        <div class="metric-label">Active Skills</div>
        <div class="metric-value">${formatNumber(workspace.skills.length)}</div>
        <div class="metric-sub">${escapeHtml(skillsSubtext)}</div>
      </div>
      <div class="metric">
        <div class="metric-label">Total Source Tokens</div>
        <div class="metric-value">${formatNumber(tokens.totalSourceTokens)}</div>
        <div class="metric-sub">rules ${formatNumber(tokens.rules.tokens)} &middot; skills ${formatNumber(skillTokensTotal)}</div>
      </div>
      <div class="metric">
        <div class="metric-label">Security Findings</div>
        <div class="${securityMetricClass}">${formatNumber(security.summary.total)}</div>
        <div class="metric-sub">${security.summary.critical} critical &middot; ${security.summary.high} high &middot; ${security.summary.medium} medium</div>
      </div>
      <div class="metric">
        <div class="metric-label">Sync Drift</div>
        <div class="${driftMetricClass}">${formatNumber(driftIssueCount)}</div>
        <div class="metric-sub">of ${drift.items.length} output file(s)</div>
      </div>
    </section>

    ${renderTokenBudgetSection(tokens, config.rulesFile)}
    ${renderAgentMatrixSection(config.agents, validation)}
    ${renderFindingsSection(validation, security)}
    ${renderDriftSection(drift)}

    <footer class="footer">
      <span>swarm-forge governance report &middot; ${security.scannedSources.length} source file(s) scanned${footerTimestampHtml}</span>
      <span class="mono">errors: ${validation.errors.length} &middot; warnings: ${validation.warnings.length} &middot; infos: ${validation.infos.length}</span>
    </footer>
  </main>
  <script>
    (function () {
      var searchInput = document.getElementById("findings-search");
      var countEl = document.getElementById("findings-count");
      var emptyEl = document.getElementById("findings-empty");
      var buttons = Array.prototype.slice.call(document.querySelectorAll("[data-filter]"));
      var rows = Array.prototype.slice.call(document.querySelectorAll("[data-finding-row]"));
      var activeFilter = "all";

      function applyFilters() {
        var query = searchInput ? searchInput.value.trim().toLowerCase() : "";
        var visible = 0;

        for (var i = 0; i < rows.length; i += 1) {
          var row = rows[i];
          var group = row.getAttribute("data-severity-group") || "";
          var haystack = row.getAttribute("data-search") || "";
          var matchesGroup = activeFilter === "all" || group === activeFilter;
          var matchesQuery = query.length === 0 || haystack.indexOf(query) !== -1;
          var show = matchesGroup && matchesQuery;
          row.hidden = !show;
          if (show) {
            visible += 1;
          }
        }

        if (countEl) {
          countEl.textContent = "Showing " + visible + " of " + rows.length;
        }
        if (emptyEl) {
          emptyEl.hidden = visible > 0;
        }
      }

      if (searchInput) {
        searchInput.addEventListener("input", applyFilters);
      }

      for (var j = 0; j < buttons.length; j += 1) {
        (function (btn) {
          btn.addEventListener("click", function () {
            activeFilter = btn.getAttribute("data-filter") || "all";
            for (var k = 0; k < buttons.length; k += 1) {
              var isSelected = buttons[k] === btn;
              buttons[k].classList.toggle("is-active", isSelected);
              buttons[k].setAttribute("aria-pressed", isSelected ? "true" : "false");
            }
            applyFilters();
          });
        })(buttons[j]);
      }
    })();
  </script>
</body>
</html>
`;
}
