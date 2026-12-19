export * from "./adapters/index.js";
export {
  type AuditCommandOptions,
  runAuditCommand,
} from "./cli/commands/audit.js";
export {
  type ExplainCommandOptions,
  runExplainCommand,
} from "./cli/commands/explain.js";
export {
  type HookAction,
  type HookCommandOptions,
  type HookInstallResult,
  type HookStatusResult,
  type HookUninstallResult,
  getPreCommitHookStatus,
  installPreCommitHook,
  uninstallPreCommitHook,
} from "./cli/commands/hook.js";
export {
  type McpCommandOptions,
  runMcpCommand,
} from "./cli/commands/mcp.js";
export {
  type OptimizeCommandOptions,
  runOptimizeCommand,
} from "./cli/commands/optimize.js";
export {
  type ReportCommandOptions,
  runReportCommand,
} from "./cli/commands/report.js";
export {
  type SyncCommandOptions,
  type SyncFileChange,
  type SyncSummary,
  type SyncWatchHandle,
  type SyncWatchOptions,
  startSyncWatch,
} from "./cli/commands/sync.js";
export * from "./cli/planner.js";
export * from "./core/index.js";
