import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { formatSwarmPlanMarkdown, generateSwarmPlan } from "../cli/planner.js";
import { loadLocalSkill, searchLocalSkills } from "../cli/utils/registry.js";
import { explainFileContext } from "./explain.js";
import { buildDependencyGraph } from "./graph.js";
import { type LoadedWorkspace, loadWorkspace } from "./parser.js";
import { IDE_TARGETS, type IdeTarget, type SwarmConfig, parseSwarmConfig } from "./schema.js";
import {
  type SecuritySeverity,
  auditWorkspaceSecurity,
  scanContentSecurity,
  summarizeSecurityFindings,
} from "./security.js";
import { analyzeWorkspaceTokens, estimateTokens } from "./tokens.js";
import { validateWorkspace } from "./validator.js";

export const MCP_PROTOCOL_VERSION = "2024-11-05";

const JSON_RPC_PARSE_ERROR = -32700;
const JSON_RPC_INVALID_REQUEST = -32600;
const JSON_RPC_METHOD_NOT_FOUND = -32601;
const JSON_RPC_INVALID_PARAMS = -32602;
const JSON_RPC_INTERNAL_ERROR = -32603;
const MCP_RESOURCE_NOT_FOUND = -32002;

const SECURITY_SEVERITIES: readonly SecuritySeverity[] = ["critical", "high", "medium", "low"];

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: JsonRpcError;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
    additionalProperties?: boolean;
  };
}

export interface McpResourceDefinition {
  uri: string;
  name: string;
  description?: string;
  mimeType?: string;
}

export interface McpServerOptions {
  rootDir: string;
  serverName?: string;
  serverVersion?: string;
}

interface McpToolCallResult {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

const MCP_TOOLS: McpToolDefinition[] = [
  {
    name: "list_skills",
    description:
      "List active workspace skills and built-in registry skills with lightweight metadata only (use load_skill to fetch full content on demand).",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Optional space-separated search terms to filter skills.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "load_skill",
    description:
      "Load the full Markdown content and metadata of a single skill on demand to avoid injecting every skill into every prompt.",
    inputSchema: {
      type: "object",
      properties: {
        name: {
          type: "string",
          minLength: 1,
          description: "Skill identifier (lowercase kebab-case name).",
        },
      },
      required: ["name"],
      additionalProperties: false,
    },
  },
  {
    name: "audit_security",
    description:
      "Scan a rule/skill snippet or the entire workspace for prompt injection, hidden Unicode, command exfiltration, and leaked secrets. Secrets are always redacted.",
    inputSchema: {
      type: "object",
      properties: {
        content: {
          type: "string",
          description:
            "Optional raw Markdown/YAML content to scan directly instead of the workspace.",
        },
        source: {
          type: "string",
          description: "Optional label for the scanned content snippet.",
        },
        failOn: {
          type: "string",
          enum: [...SECURITY_SEVERITIES],
          description: "Minimum severity threshold that marks the audit unsafe (default: high).",
        },
        includeGenerated: {
          type: "boolean",
          description: "When auditing the workspace, also scan generated IDE target files.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "check_conflicts",
    description:
      "Validate the workspace for rule conflicts, permission mismatches, token budget warnings, and IDE target sync drift.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "get_token_budget",
    description:
      "Estimate token usage across rules, skills, and generated IDE targets and compare against configured budget limits.",
    inputSchema: {
      type: "object",
      properties: {
        budgetOverride: {
          type: "integer",
          minimum: 1,
          description: "Optional token budget limit override applied to all inspected targets.",
        },
        targets: {
          type: "array",
          items: {
            type: "string",
            enum: [...IDE_TARGETS],
          },
          description: "Optional subset of IDE targets to analyze.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "plan_swarm_task",
    description:
      "Generate a wave-based multi-agent swarm execution plan with disjoint file ownership and verification gates for an engineering task.",
    inputSchema: {
      type: "object",
      properties: {
        task: {
          type: "string",
          minLength: 1,
          description: "Feature or engineering task description to decompose.",
        },
        format: {
          type: "string",
          enum: ["json", "markdown"],
          description: "Output format for the generated plan (default: markdown).",
        },
      },
      required: ["task"],
      additionalProperties: false,
    },
  },
  {
    name: "explain_file",
    description:
      "Explain which rule, skills, agents, permissions, and tokens apply to a specific file path in the workspace.",
    inputSchema: {
      type: "object",
      properties: {
        filePath: {
          type: "string",
          minLength: 1,
          description: "File path (relative to the workspace root) to explain.",
        },
      },
      required: ["filePath"],
      additionalProperties: false,
    },
  },
  {
    name: "analyze_graph",
    description:
      "Summarize the rule/skill/agent/IDE-target dependency graph, including orphan skills and overloaded agents.",
    inputSchema: {
      type: "object",
      properties: {
        includeGraph: {
          type: "boolean",
          description: "Also return full nodes and edges (default: false).",
        },
      },
      additionalProperties: false,
    },
  },
];

export function getMcpTools(): McpToolDefinition[] {
  return MCP_TOOLS.map((tool) => ({
    ...tool,
    inputSchema: {
      ...tool.inputSchema,
      properties: { ...tool.inputSchema.properties },
      ...(tool.inputSchema.required ? { required: [...tool.inputSchema.required] } : {}),
    },
  }));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidRequestId(value: unknown): value is string | number | null {
  if (value === null || typeof value === "string") {
    return true;
  }
  return typeof value === "number" && Number.isFinite(value);
}

function makeSuccessResponse(id: string | number | null, result: unknown): JsonRpcResponse {
  return { jsonrpc: "2.0", id, result };
}

function makeErrorResponse(
  id: string | number | null,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcResponse {
  const error: JsonRpcError = data !== undefined ? { code, message, data } : { code, message };
  return { jsonrpc: "2.0", id, error };
}

function toolTextResult(text: string, isError = false): McpToolCallResult {
  const result: McpToolCallResult = {
    content: [{ type: "text", text }],
  };
  if (isError) {
    result.isError = true;
  }
  return result;
}

function toolJsonResult(payload: unknown, isError = false): McpToolCallResult {
  return toolTextResult(JSON.stringify(payload, null, 2), isError);
}

function isEnoentError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: string }).code === "ENOENT"
  );
}

function isSafeSkillName(name: string): boolean {
  return (
    name.length > 0 &&
    !name.includes("/") &&
    !name.includes("\\") &&
    !name.includes("..") &&
    !path.isAbsolute(name)
  );
}

function resolveInsideRoot(rootDir: string, relativePath: string): string {
  const resolved = path.resolve(rootDir, relativePath);
  const rel = path.relative(rootDir, resolved);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Path '${relativePath}' resolves outside workspace root.`);
  }
  return resolved;
}

function parseFailOn(raw: unknown): SecuritySeverity {
  if (raw === undefined) {
    return "high";
  }
  if (typeof raw !== "string") {
    throw new Error("Parameter 'failOn' must be a string.");
  }
  const normalized = raw.trim().toLowerCase();
  if (!SECURITY_SEVERITIES.includes(normalized as SecuritySeverity)) {
    throw new Error(
      `Invalid failOn severity '${raw}'. Supported severities: ${SECURITY_SEVERITIES.join(", ")}.`,
    );
  }
  return normalized as SecuritySeverity;
}

function parseTargets(raw: unknown): IdeTarget[] | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!Array.isArray(raw)) {
    throw new Error("Parameter 'targets' must be an array of IDE target names.");
  }
  const targets: IdeTarget[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || !IDE_TARGETS.includes(item as IdeTarget)) {
      throw new Error(
        `Invalid target '${String(item)}'. Supported targets: ${IDE_TARGETS.join(", ")}.`,
      );
    }
    targets.push(item as IdeTarget);
  }
  return targets;
}

class RpcRequestError extends Error {
  constructor(
    public readonly code: number,
    message: string,
    public readonly data?: unknown,
  ) {
    super(message);
    this.name = "RpcRequestError";
    Object.setPrototypeOf(this, RpcRequestError.prototype);
  }
}

export class SwarmMcpServer {
  private readonly rootDir: string;
  private readonly serverName: string;
  private readonly serverVersion: string;

  constructor(options: McpServerOptions) {
    this.rootDir = path.resolve(options.rootDir);
    this.serverName = options.serverName ?? "swarm-forge";
    this.serverVersion = options.serverVersion ?? "0.4.0";
  }

  public async handleMessage(raw: unknown): Promise<JsonRpcResponse | null> {
    if (!isPlainObject(raw)) {
      return makeErrorResponse(null, JSON_RPC_INVALID_REQUEST, "Invalid Request: expected object.");
    }

    const rawId = "id" in raw ? raw.id : undefined;
    const responseId = isValidRequestId(rawId) ? rawId : null;

    if (raw.jsonrpc !== "2.0") {
      return makeErrorResponse(
        responseId,
        JSON_RPC_INVALID_REQUEST,
        "Invalid Request: 'jsonrpc' must be '2.0'.",
      );
    }

    if (typeof raw.method !== "string" || raw.method.trim().length === 0) {
      return makeErrorResponse(
        responseId,
        JSON_RPC_INVALID_REQUEST,
        "Invalid Request: 'method' must be a non-empty string.",
      );
    }

    if (rawId !== undefined && !isValidRequestId(rawId)) {
      return makeErrorResponse(
        null,
        JSON_RPC_INVALID_REQUEST,
        "Invalid Request: 'id' must be a string, finite number, or null.",
      );
    }

    const method = raw.method;
    const isNotification = rawId === undefined;

    // Notifications produce no JSON-RPC response.
    if (method === "notifications/initialized" || method.startsWith("notifications/")) {
      return null;
    }

    let params: Record<string, unknown> = {};
    if (raw.params !== undefined) {
      if (!isPlainObject(raw.params)) {
        if (isNotification) {
          return null;
        }
        return makeErrorResponse(
          responseId,
          JSON_RPC_INVALID_PARAMS,
          "Invalid params: expected an object.",
        );
      }
      params = raw.params;
    }

    try {
      const result = await this.dispatchMethod(method, params);
      if (isNotification) {
        return null;
      }
      return makeSuccessResponse(responseId, result);
    } catch (err) {
      if (isNotification) {
        return null;
      }
      if (err instanceof RpcRequestError) {
        return makeErrorResponse(responseId, err.code, err.message, err.data);
      }
      const message = err instanceof Error ? err.message : String(err);
      return makeErrorResponse(responseId, JSON_RPC_INTERNAL_ERROR, message);
    }
  }

  private async dispatchMethod(method: string, params: Record<string, unknown>): Promise<unknown> {
    switch (method) {
      case "initialize":
        return {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false },
          },
          serverInfo: {
            name: this.serverName,
            version: this.serverVersion,
          },
        };

      case "ping":
        return {};

      case "tools/list":
        return { tools: getMcpTools() };

      case "tools/call":
        return await this.handleToolCall(params);

      case "resources/list":
        return await this.handleResourcesList();

      case "resources/read":
        return await this.handleResourcesRead(params);

      default:
        throw new RpcRequestError(JSON_RPC_METHOD_NOT_FOUND, `Method not found: ${method}`);
    }
  }

  private async tryLoadWorkspace(): Promise<LoadedWorkspace | null> {
    const configPath = path.join(this.rootDir, "swarm.config.yaml");
    if (!existsSync(configPath)) {
      return null;
    }
    return await loadWorkspace(this.rootDir);
  }

  private async tryLoadOptionalConfig(): Promise<SwarmConfig | undefined> {
    const configPath = path.join(this.rootDir, "swarm.config.yaml");
    if (!existsSync(configPath)) {
      return undefined;
    }
    const rawConfig = await readFile(configPath, "utf8");
    return parseSwarmConfig(rawConfig);
  }

  private async handleToolCall(params: Record<string, unknown>): Promise<McpToolCallResult> {
    const name = params.name;
    if (typeof name !== "string" || name.trim().length === 0) {
      throw new RpcRequestError(
        JSON_RPC_INVALID_PARAMS,
        "Invalid params: 'name' must be a non-empty string.",
      );
    }

    let args: Record<string, unknown> = {};
    if (params.arguments !== undefined) {
      if (!isPlainObject(params.arguments)) {
        throw new RpcRequestError(
          JSON_RPC_INVALID_PARAMS,
          "Invalid params: 'arguments' must be an object.",
        );
      }
      args = params.arguments;
    }

    try {
      switch (name) {
        case "list_skills":
          return await this.callListSkills(args);
        case "load_skill":
          return await this.callLoadSkill(args);
        case "audit_security":
          return await this.callAuditSecurity(args);
        case "check_conflicts":
          return await this.callCheckConflicts();
        case "get_token_budget":
          return await this.callGetTokenBudget(args);
        case "plan_swarm_task":
          return await this.callPlanSwarmTask(args);
        case "explain_file":
          return await this.callExplainFile(args);
        case "analyze_graph":
          return await this.callAnalyzeGraph(args);
        default:
          throw new RpcRequestError(JSON_RPC_INVALID_PARAMS, `Unknown tool: ${name}`);
      }
    } catch (err) {
      if (err instanceof RpcRequestError) {
        throw err;
      }
      const message = err instanceof Error ? err.message : String(err);
      return toolTextResult(message, true);
    }
  }

  private async callListSkills(args: Record<string, unknown>): Promise<McpToolCallResult> {
    if (args.query !== undefined && typeof args.query !== "string") {
      return toolTextResult("Parameter 'query' must be a string.", true);
    }
    const query = typeof args.query === "string" ? args.query : undefined;
    const terms = (query ?? "")
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter((term) => term.length > 0);

    const workspace = await this.tryLoadWorkspace();
    const workspaceSkills = (workspace?.skills ?? [])
      .filter((skill) => {
        if (terms.length === 0) {
          return true;
        }
        const searchable = [
          skill.frontmatter.name,
          skill.frontmatter.description,
          skill.frontmatter.author,
          ...skill.frontmatter.tags,
          ...skill.frontmatter.permissions,
        ]
          .join(" ")
          .toLowerCase();
        return terms.every((term) => searchable.includes(term));
      })
      .map((skill) => ({
        name: skill.frontmatter.name,
        version: skill.frontmatter.version,
        description: skill.frontmatter.description,
        tags: skill.frontmatter.tags,
        permissions: skill.frontmatter.permissions,
        tokens: estimateTokens(skill.content),
        source: "workspace" as const,
      }));

    const registryEntries = await searchLocalSkills(query);
    const registrySkills = registryEntries.map((entry) => ({
      name: entry.name,
      version: entry.version,
      description: entry.description,
      tags: entry.tags,
      permissions: entry.permissions,
      source: "registry" as const,
    }));

    return toolJsonResult({
      query: query ?? null,
      workspaceSkills,
      registrySkills,
      totalWorkspace: workspaceSkills.length,
      totalRegistry: registrySkills.length,
    });
  }

  private async callLoadSkill(args: Record<string, unknown>): Promise<McpToolCallResult> {
    const rawName = args.name;
    if (typeof rawName !== "string" || rawName.trim().length === 0) {
      return toolTextResult("Parameter 'name' must be a non-empty string.", true);
    }
    const skillName = rawName.trim();
    if (!isSafeSkillName(skillName)) {
      return toolTextResult(`Invalid skill name '${skillName}'.`, true);
    }

    const workspace = await this.tryLoadWorkspace();
    const workspaceSkill = workspace?.skills.find((item) => item.frontmatter.name === skillName);

    if (workspaceSkill) {
      return toolJsonResult({
        name: workspaceSkill.frontmatter.name,
        source: "workspace",
        sourcePath: workspaceSkill.sourcePath ?? null,
        metadata: workspaceSkill.frontmatter,
        tokens: estimateTokens(workspaceSkill.content),
        content: workspaceSkill.content,
      });
    }

    const localSkill = await loadLocalSkill(skillName);
    return toolJsonResult({
      name: localSkill.skill.frontmatter.name,
      source: "registry",
      sourcePath: localSkill.sourcePath,
      metadata: localSkill.skill.frontmatter,
      tokens: estimateTokens(localSkill.skill.content),
      content: localSkill.skill.content,
    });
  }

  private async callAuditSecurity(args: Record<string, unknown>): Promise<McpToolCallResult> {
    const failOn = parseFailOn(args.failOn);

    if (args.content !== undefined) {
      if (typeof args.content !== "string") {
        return toolTextResult("Parameter 'content' must be a string.", true);
      }
      if (args.source !== undefined && typeof args.source !== "string") {
        return toolTextResult("Parameter 'source' must be a string.", true);
      }
      const sourceLabel =
        typeof args.source === "string" && args.source.trim().length > 0
          ? args.source.trim()
          : "inline-input";
      const findings = scanContentSecurity(args.content, sourceLabel);
      const report = summarizeSecurityFindings([sourceLabel], findings, { failOn });
      return toolJsonResult(report);
    }

    if (args.includeGenerated !== undefined && typeof args.includeGenerated !== "boolean") {
      return toolTextResult("Parameter 'includeGenerated' must be a boolean.", true);
    }

    const workspace = await loadWorkspace(this.rootDir);
    const report = await auditWorkspaceSecurity(workspace, {
      failOn,
      includeGenerated: Boolean(args.includeGenerated),
    });
    return toolJsonResult(report);
  }

  private async callCheckConflicts(): Promise<McpToolCallResult> {
    const workspace = await loadWorkspace(this.rootDir);
    const { validation, drift } = await validateWorkspace(workspace);
    return toolJsonResult({
      project: workspace.config.project.name,
      valid: validation.valid,
      inSync: drift.inSync,
      validation,
      drift,
    });
  }

  private async callGetTokenBudget(args: Record<string, unknown>): Promise<McpToolCallResult> {
    let budgetOverride: number | undefined;
    if (args.budgetOverride !== undefined) {
      if (
        typeof args.budgetOverride !== "number" ||
        !Number.isInteger(args.budgetOverride) ||
        args.budgetOverride <= 0
      ) {
        return toolTextResult("Parameter 'budgetOverride' must be a positive integer.", true);
      }
      budgetOverride = args.budgetOverride;
    }

    const targets = parseTargets(args.targets);
    const workspace = await loadWorkspace(this.rootDir);
    const report = analyzeWorkspaceTokens(
      {
        config: workspace.config,
        rules: workspace.rules,
        skills: workspace.skills,
      },
      { budgetOverride, targets },
    );

    return toolJsonResult(report);
  }

  private async callExplainFile(args: Record<string, unknown>): Promise<McpToolCallResult> {
    if (typeof args.filePath !== "string" || args.filePath.trim().length === 0) {
      return toolTextResult("Parameter 'filePath' must be a non-empty string.", true);
    }
    const workspace = await this.tryLoadWorkspace();
    if (!workspace) {
      return toolTextResult("No swarm.config.yaml found in the workspace root.", true);
    }
    return toolJsonResult(explainFileContext(workspace, args.filePath));
  }

  private async callAnalyzeGraph(args: Record<string, unknown>): Promise<McpToolCallResult> {
    if (args.includeGraph !== undefined && typeof args.includeGraph !== "boolean") {
      return toolTextResult("Parameter 'includeGraph' must be a boolean.", true);
    }
    const workspace = await this.tryLoadWorkspace();
    if (!workspace) {
      return toolTextResult("No swarm.config.yaml found in the workspace root.", true);
    }
    const graph = buildDependencyGraph(workspace);
    return toolJsonResult({
      summary: graph.summary,
      orphanSkills: graph.orphanSkills,
      missingSkills: graph.missingSkills,
      overloadedAgents: graph.overloadedAgents,
      ...(args.includeGraph === true ? { nodes: graph.nodes, edges: graph.edges } : {}),
    });
  }

  private async callPlanSwarmTask(args: Record<string, unknown>): Promise<McpToolCallResult> {
    if (typeof args.task !== "string" || args.task.trim().length === 0) {
      return toolTextResult("Parameter 'task' must be a non-empty string.", true);
    }

    let format: "json" | "markdown" = "markdown";
    if (args.format !== undefined) {
      if (args.format !== "json" && args.format !== "markdown") {
        return toolTextResult("Parameter 'format' must be 'json' or 'markdown'.", true);
      }
      format = args.format;
    }

    const config = await this.tryLoadOptionalConfig();
    const plan = generateSwarmPlan(args.task, config);
    if (format === "json") {
      return toolJsonResult(plan);
    }
    return toolTextResult(formatSwarmPlanMarkdown(plan));
  }

  private async handleResourcesList(): Promise<{ resources: McpResourceDefinition[] }> {
    const resources: McpResourceDefinition[] = [];
    const workspace = await this.tryLoadWorkspace();

    if (workspace) {
      resources.push({
        uri: "swarm://config",
        name: "swarm.config.yaml",
        description: `Swarm configuration for ${workspace.config.project.name}`,
        mimeType: "application/x-yaml",
      });
      resources.push({
        uri: "swarm://rules",
        name: workspace.config.rulesFile,
        description: workspace.rules.frontmatter.description,
        mimeType: "text/markdown",
      });
      for (const skill of workspace.skills) {
        resources.push({
          uri: `swarm://skills/${skill.frontmatter.name}`,
          name: skill.frontmatter.name,
          description: skill.frontmatter.description,
          mimeType: "text/markdown",
        });
      }
      return { resources };
    }

    const registrySkills = await searchLocalSkills();
    for (const entry of registrySkills) {
      resources.push({
        uri: `swarm://skills/${entry.name}`,
        name: entry.name,
        description: entry.description,
        mimeType: "text/markdown",
      });
    }
    return { resources };
  }

  private async handleResourcesRead(params: Record<string, unknown>): Promise<{
    contents: Array<{ uri: string; mimeType: string; text: string }>;
  }> {
    const uri = params.uri;
    if (typeof uri !== "string" || uri.trim().length === 0) {
      throw new RpcRequestError(
        JSON_RPC_INVALID_PARAMS,
        "Invalid params: 'uri' must be a non-empty string.",
      );
    }

    if (uri === "swarm://config") {
      const configPath = path.join(this.rootDir, "swarm.config.yaml");
      try {
        const text = await readFile(configPath, "utf8");
        return {
          contents: [{ uri, mimeType: "application/x-yaml", text }],
        };
      } catch (err) {
        if (isEnoentError(err)) {
          throw new RpcRequestError(MCP_RESOURCE_NOT_FOUND, `Resource not found: ${uri}`);
        }
        throw err;
      }
    }

    if (uri === "swarm://rules") {
      const config = await this.tryLoadOptionalConfig();
      if (!config) {
        throw new RpcRequestError(MCP_RESOURCE_NOT_FOUND, `Resource not found: ${uri}`);
      }
      const rulesPath = resolveInsideRoot(this.rootDir, config.rulesFile);
      try {
        const text = await readFile(rulesPath, "utf8");
        return {
          contents: [{ uri, mimeType: "text/markdown", text }],
        };
      } catch (err) {
        if (isEnoentError(err)) {
          throw new RpcRequestError(MCP_RESOURCE_NOT_FOUND, `Resource not found: ${uri}`);
        }
        throw err;
      }
    }

    const skillPrefix = "swarm://skills/";
    if (uri.startsWith(skillPrefix)) {
      const skillName = uri.slice(skillPrefix.length).trim();
      if (!isSafeSkillName(skillName)) {
        throw new RpcRequestError(JSON_RPC_INVALID_PARAMS, `Invalid skill URI: ${uri}`);
      }

      const workspace = await this.tryLoadWorkspace();
      if (workspace) {
        const workspaceSkill = workspace.skills.find((item) => item.frontmatter.name === skillName);
        if (workspaceSkill?.sourcePath) {
          const text = await readFile(workspaceSkill.sourcePath, "utf8");
          return {
            contents: [{ uri, mimeType: "text/markdown", text }],
          };
        }
      }

      try {
        const localSkill = await loadLocalSkill(skillName);
        return {
          contents: [{ uri, mimeType: "text/markdown", text: localSkill.raw }],
        };
      } catch {
        throw new RpcRequestError(MCP_RESOURCE_NOT_FOUND, `Resource not found: ${uri}`);
      }
    }

    throw new RpcRequestError(MCP_RESOURCE_NOT_FOUND, `Resource not found: ${uri}`);
  }
}

export function startMcpStdioServer(
  options: McpServerOptions & {
    input?: NodeJS.ReadableStream;
    output?: NodeJS.WritableStream;
  },
): { close(): void } {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const server = new SwarmMcpServer(options);

  let buffer = "";
  let closed = false;
  let queue: Promise<void> = Promise.resolve();

  const writeResponse = (response: JsonRpcResponse): void => {
    const writable = output as NodeJS.WritableStream & {
      destroyed?: boolean;
      writableEnded?: boolean;
    };
    if (writable.destroyed || writable.writableEnded) {
      return;
    }
    output.write(`${JSON.stringify(response)}\n`);
  };

  const processLine = async (rawLine: string): Promise<void> => {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) {
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      writeResponse(makeErrorResponse(null, JSON_RPC_PARSE_ERROR, `Parse error: ${message}`));
      return;
    }

    const response = await server.handleMessage(parsed);
    if (response !== null) {
      writeResponse(response);
    }
  };

  const enqueueLine = (line: string): void => {
    queue = queue
      .then(() => processLine(line))
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        process.stderr.write(`swarm-forge mcp internal error: ${message}\n`);
      });
  };

  const onData = (chunk: Buffer | string): void => {
    if (closed) {
      return;
    }
    buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");

    while (true) {
      const newlineIndex = buffer.indexOf("\n");
      if (newlineIndex === -1) {
        break;
      }
      const line = buffer.slice(0, newlineIndex);
      buffer = buffer.slice(newlineIndex + 1);
      enqueueLine(line);
    }
  };

  const onEnd = (): void => {
    if (closed) {
      return;
    }
    if (buffer.trim().length > 0) {
      const remainder = buffer;
      buffer = "";
      enqueueLine(remainder);
    }
  };

  const onError = (err: Error): void => {
    process.stderr.write(`swarm-forge mcp stream error: ${err.message}\n`);
  };

  input.on("data", onData);
  input.on("end", onEnd);
  input.on("error", onError);

  return {
    close(): void {
      if (closed) {
        return;
      }
      closed = true;
      input.off("data", onData);
      input.off("end", onEnd);
      input.off("error", onError);
    },
  };
}
