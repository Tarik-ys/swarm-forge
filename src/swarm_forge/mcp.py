"""Zero-dependency JSON-RPC 2.0 stdio MCP server (protocol 2024-11-05)."""

from __future__ import annotations

import copy
import json
import sys
from pathlib import Path
from typing import Any, TextIO

from .explain import explain_file_context
from .graph import build_dependency_graph
from .parser import LoadedWorkspace, load_workspace
from .planner import format_swarm_plan_markdown, generate_swarm_plan
from .registry import load_local_skill, search_local_skills
from .schema import IDE_TARGETS, SwarmConfig, parse_swarm_config
from .security import (
    SECURITY_SEVERITIES,
    audit_workspace_security,
    scan_content_security,
    summarize_security_findings,
)
from .tokens import analyze_workspace_tokens, estimate_tokens
from .validator import validate_workspace

MCP_PROTOCOL_VERSION = "2024-11-05"

JSON_RPC_PARSE_ERROR = -32700
JSON_RPC_INVALID_REQUEST = -32600
JSON_RPC_METHOD_NOT_FOUND = -32601
JSON_RPC_INVALID_PARAMS = -32602
JSON_RPC_INTERNAL_ERROR = -32603
MCP_RESOURCE_NOT_FOUND = -32002

_MCP_TOOLS: list[dict[str, Any]] = [
    {
        "name": "list_skills",
        "description": "List active workspace skills and built-in registry skills with lightweight metadata only (use load_skill to fetch full content on demand).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "Optional space-separated search terms to filter skills."},
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "load_skill",
        "description": "Load the full Markdown content and metadata of a single skill on demand to avoid injecting every skill into every prompt.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "name": {"type": "string", "minLength": 1, "description": "Skill identifier (lowercase kebab-case name)."},
            },
            "required": ["name"],
            "additionalProperties": False,
        },
    },
    {
        "name": "audit_security",
        "description": "Scan a rule/skill snippet or the entire workspace for prompt injection, hidden Unicode, command exfiltration, and leaked secrets. Secrets are always redacted.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "content": {"type": "string", "description": "Optional raw Markdown/YAML content to scan directly instead of the workspace."},
                "source": {"type": "string", "description": "Optional label for the scanned content snippet."},
                "failOn": {"type": "string", "enum": list(SECURITY_SEVERITIES), "description": "Minimum severity threshold that marks the audit unsafe (default: high)."},
                "includeGenerated": {"type": "boolean", "description": "When auditing the workspace, also scan generated IDE target files."},
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "check_conflicts",
        "description": "Validate the workspace for rule conflicts, permission mismatches, token budget warnings, and IDE target sync drift.",
        "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False},
    },
    {
        "name": "get_token_budget",
        "description": "Estimate token usage across rules, skills, and generated IDE targets and compare against configured budget limits.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "budgetOverride": {"type": "integer", "minimum": 1, "description": "Optional token budget limit override applied to all inspected targets."},
                "targets": {"type": "array", "items": {"type": "string", "enum": list(IDE_TARGETS)}, "description": "Optional subset of IDE targets to analyze."},
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "plan_swarm_task",
        "description": "Generate a wave-based multi-agent swarm execution plan with disjoint file ownership and verification gates for an engineering task.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "task": {"type": "string", "minLength": 1, "description": "Feature or engineering task description to decompose."},
                "format": {"type": "string", "enum": ["json", "markdown"], "description": "Output format for the generated plan (default: markdown)."},
            },
            "required": ["task"],
            "additionalProperties": False,
        },
    },
    {
        "name": "explain_file",
        "description": "Explain which rule, skills, agents, permissions, and tokens apply to a specific file path in the workspace.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "filePath": {"type": "string", "minLength": 1, "description": "File path (relative to the workspace root) to explain."},
            },
            "required": ["filePath"],
            "additionalProperties": False,
        },
    },
    {
        "name": "analyze_graph",
        "description": "Summarize the rule/skill/agent/IDE-target dependency graph, including orphan skills and overloaded agents.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "includeGraph": {"type": "boolean", "description": "Also return full nodes and edges (default: false)."},
            },
            "additionalProperties": False,
        },
    },
]


def get_mcp_tools() -> list[dict[str, Any]]:
    """Return a deep copy of all 8 MCP tool definitions."""
    return copy.deepcopy(_MCP_TOOLS)


class _RpcError(Exception):
    def __init__(self, code: int, message: str, data: Any = None) -> None:
        self.code = code
        self.message = message
        self.data = data
        super().__init__(message)


def _ok(req_id: Any, result: Any) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": req_id, "result": result}


def _err(req_id: Any, code: int, message: str, data: Any = None) -> dict[str, Any]:
    error: dict[str, Any] = {"code": code, "message": message}
    if data is not None:
        error["data"] = data
    return {"jsonrpc": "2.0", "id": req_id, "error": error}


def _tool_text(text: str, is_error: bool = False) -> dict[str, Any]:
    res: dict[str, Any] = {"content": [{"type": "text", "text": text}]}
    if is_error:
        res["isError"] = True
    return res


def _tool_json(payload: Any, is_error: bool = False) -> dict[str, Any]:
    return _tool_text(json.dumps(payload, indent=2), is_error=is_error)


def _is_safe_skill_name(name: str) -> bool:
    return bool(name) and "/" not in name and "\\" not in name and ".." not in name and not Path(name).is_absolute()


def _resolve_inside_root(root_dir: Path, relative_path: str) -> Path:
    resolved = (root_dir / relative_path).resolve()
    try:
        resolved.relative_to(root_dir.resolve())
    except ValueError as exc:
        raise _RpcError(JSON_RPC_INVALID_PARAMS, f"Path escapes workspace root: {relative_path}") from exc
    return resolved


class SwarmMcpServer:
    """In-process and stdio JSON-RPC 2.0 MCP server for swarm-forge."""

    def __init__(
        self,
        root_dir: str | Path = ".",
        *,
        server_name: str = "swarm-forge",
        server_version: str = "1.0.0",
    ) -> None:
        self.root_dir = Path(root_dir).resolve()
        self.server_name = server_name
        self.server_version = server_version

    def handle_message(self, raw: Any) -> dict[str, Any] | None:
        """Process a single parsed JSON-RPC 2.0 message and return a response or None."""
        if not isinstance(raw, dict):
            return _err(None, JSON_RPC_INVALID_REQUEST, "Invalid Request: expected JSON object.")

        if raw.get("jsonrpc") != "2.0":
            req_id = raw.get("id") if isinstance(raw.get("id"), (str, int, type(None))) else None
            return _err(req_id, JSON_RPC_INVALID_REQUEST, "Invalid Request: 'jsonrpc' must be '2.0'.")

        method = raw.get("method")
        if not isinstance(method, str) or not method:
            req_id = raw.get("id") if isinstance(raw.get("id"), (str, int, type(None))) else None
            return _err(req_id, JSON_RPC_INVALID_REQUEST, "Invalid Request: 'method' must be a non-empty string.")

        is_notification = "id" not in raw
        req_id = raw.get("id")
        if not is_notification and not (req_id is None or isinstance(req_id, (str, int)) and not isinstance(req_id, bool)):
            return _err(None, JSON_RPC_INVALID_REQUEST, "Invalid Request: 'id' must be string, number, or null.")

        if is_notification:
            return None

        params = raw.get("params", {})
        if params is None:
            params = {}
        if not isinstance(params, dict):
            return _err(req_id, JSON_RPC_INVALID_PARAMS, "Invalid params: expected object.")

        try:
            result = self._dispatch(method, params)
            return _ok(req_id, result)
        except _RpcError as exc:
            return _err(req_id, exc.code, exc.message, exc.data)
        except Exception as exc:
            return _err(req_id, JSON_RPC_INTERNAL_ERROR, str(exc))

    def _dispatch(self, method: str, params: dict[str, Any]) -> Any:
        if method == "initialize":
            return {
                "protocolVersion": MCP_PROTOCOL_VERSION,
                "capabilities": {
                    "tools": {"listChanged": False},
                    "resources": {"subscribe": False, "listChanged": False},
                },
                "serverInfo": {"name": self.server_name, "version": self.server_version},
            }
        if method == "ping":
            return {}
        if method == "tools/list":
            return {"tools": get_mcp_tools()}
        if method == "tools/call":
            return self._handle_tool_call(params)
        if method == "resources/list":
            return self._handle_resources_list()
        if method == "resources/read":
            return self._handle_resources_read(params)
        raise _RpcError(JSON_RPC_METHOD_NOT_FOUND, f"Method not found: {method}")

    def _try_load_workspace(self) -> LoadedWorkspace | None:
        if not (self.root_dir / "swarm.config.yaml").is_file():
            return None
        return load_workspace(self.root_dir)

    def _try_load_config(self) -> SwarmConfig | None:
        cfg_path = self.root_dir / "swarm.config.yaml"
        if not cfg_path.is_file():
            return None
        return parse_swarm_config(cfg_path.read_text(encoding="utf-8"))

    def _handle_tool_call(self, params: dict[str, Any]) -> dict[str, Any]:
        name = params.get("name")
        if not isinstance(name, str) or not name.strip():
            raise _RpcError(JSON_RPC_INVALID_PARAMS, "Invalid params: 'name' must be a non-empty string.")
        args = params.get("arguments", {})
        if args is None:
            args = {}
        if not isinstance(args, dict):
            raise _RpcError(JSON_RPC_INVALID_PARAMS, "Invalid params: 'arguments' must be an object.")

        handlers = {
            "list_skills": self._call_list_skills,
            "load_skill": self._call_load_skill,
            "audit_security": self._call_audit_security,
            "check_conflicts": lambda _a: self._call_check_conflicts(),
            "get_token_budget": self._call_get_token_budget,
            "plan_swarm_task": self._call_plan_swarm_task,
            "explain_file": self._call_explain_file,
            "analyze_graph": self._call_analyze_graph,
        }
        handler = handlers.get(name)
        if handler is None:
            raise _RpcError(JSON_RPC_INVALID_PARAMS, f"Unknown tool: {name}")
        try:
            return handler(args)
        except _RpcError:
            raise
        except Exception as exc:
            return _tool_text(str(exc), is_error=True)

    def _call_list_skills(self, args: dict[str, Any]) -> dict[str, Any]:
        query = args.get("query")
        if query is not None and not isinstance(query, str):
            return _tool_text("Parameter 'query' must be a string.", is_error=True)
        terms = [t for t in (query or "").strip().lower().split() if t]
        ws = self._try_load_workspace()
        ws_skills = []
        for skill in (ws.skills if ws else []):
            fm = skill.frontmatter
            if terms:
                searchable = " ".join([fm.name, fm.description, fm.author, *fm.tags, *fm.permissions]).lower()
                if not all(t in searchable for t in terms):
                    continue
            ws_skills.append(
                {
                    "name": fm.name,
                    "version": fm.version,
                    "description": fm.description,
                    "tags": fm.tags,
                    "permissions": fm.permissions,
                    "tokens": estimate_tokens(skill.content),
                    "source": "workspace",
                }
            )
        reg_skills = [
            {
                "name": entry.name,
                "version": entry.version,
                "description": entry.description,
                "tags": entry.tags,
                "permissions": entry.permissions,
                "source": "registry",
            }
            for entry in search_local_skills(query)
        ]
        return _tool_json(
            {
                "query": query,
                "workspaceSkills": ws_skills,
                "registrySkills": reg_skills,
                "totalWorkspace": len(ws_skills),
                "totalRegistry": len(reg_skills),
            }
        )

    def _call_load_skill(self, args: dict[str, Any]) -> dict[str, Any]:
        raw_name = args.get("name")
        if not isinstance(raw_name, str) or not raw_name.strip():
            return _tool_text("Parameter 'name' must be a non-empty string.", is_error=True)
        name = raw_name.strip()
        if not _is_safe_skill_name(name):
            return _tool_text(f"Invalid skill name '{name}'.", is_error=True)

        ws = self._try_load_workspace()
        if ws is not None:
            ws_skill = next((s for s in ws.skills if s.frontmatter.name == name), None)
            if ws_skill is not None:
                return _tool_json(
                    {
                        "name": ws_skill.frontmatter.name,
                        "source": "workspace",
                        "sourcePath": ws_skill.source_path,
                        "metadata": ws_skill.frontmatter.to_dict(),
                        "tokens": estimate_tokens(ws_skill.content),
                        "content": ws_skill.content,
                    }
                )
        loaded = load_local_skill(name)
        return _tool_json(
            {
                "name": loaded.skill.frontmatter.name,
                "source": "registry",
                "sourcePath": loaded.source_path,
                "metadata": loaded.skill.frontmatter.to_dict(),
                "tokens": estimate_tokens(loaded.skill.content),
                "content": loaded.skill.content,
            }
        )

    def _call_audit_security(self, args: dict[str, Any]) -> dict[str, Any]:
        fail_on = args.get("failOn", "high")
        if fail_on not in SECURITY_SEVERITIES:
            return _tool_text(f"Parameter 'failOn' must be one of {list(SECURITY_SEVERITIES)}.", is_error=True)

        if "content" in args and args["content"] is not None:
            content = args["content"]
            if not isinstance(content, str):
                return _tool_text("Parameter 'content' must be a string.", is_error=True)
            source = args.get("source") or "inline-input"
            if not isinstance(source, str):
                return _tool_text("Parameter 'source' must be a string.", is_error=True)
            findings = scan_content_security(content, source)
            return _tool_json(summarize_security_findings([source], findings, fail_on=fail_on).to_dict())

        include_gen = args.get("includeGenerated", False)
        if not isinstance(include_gen, bool):
            return _tool_text("Parameter 'includeGenerated' must be a boolean.", is_error=True)
        ws = load_workspace(self.root_dir)
        report = audit_workspace_security(ws, fail_on=fail_on, include_generated=include_gen)
        return _tool_json(report.to_dict())

    def _call_check_conflicts(self) -> dict[str, Any]:
        ws = load_workspace(self.root_dir)
        validation, drift = validate_workspace(ws)
        return _tool_json(
            {
                "project": ws.config.project.name,
                "valid": validation.valid,
                "inSync": drift.in_sync,
                "validation": {
                    "valid": validation.valid,
                    "diagnostics": [d.to_dict() for d in validation.diagnostics],
                    "errors": [d.to_dict() for d in validation.errors],
                    "warnings": [d.to_dict() for d in validation.warnings],
                    "infos": [d.to_dict() for d in validation.infos],
                },
                "drift": {
                    "inSync": drift.in_sync,
                    "items": [i.to_dict() for i in drift.items],
                },
            }
        )

    def _call_get_token_budget(self, args: dict[str, Any]) -> dict[str, Any]:
        override = args.get("budgetOverride")
        if override is not None and (not isinstance(override, int) or isinstance(override, bool) or override <= 0):
            return _tool_text("Parameter 'budgetOverride' must be a positive integer.", is_error=True)
        targets = args.get("targets")
        if targets is not None and (not isinstance(targets, list) or any(t not in IDE_TARGETS for t in targets)):
            return _tool_text(f"Parameter 'targets' must be a list of valid IDE targets: {list(IDE_TARGETS)}.", is_error=True)
        ws = load_workspace(self.root_dir)
        report = analyze_workspace_tokens(
            ws.config, ws.rules, ws.skills, targets=targets, budget_override=override
        )
        return _tool_json(report.to_dict())

    def _call_explain_file(self, args: dict[str, Any]) -> dict[str, Any]:
        file_path = args.get("filePath")
        if not isinstance(file_path, str) or not file_path.strip():
            return _tool_text("Parameter 'filePath' must be a non-empty string.", is_error=True)
        ws = self._try_load_workspace()
        if ws is None:
            return _tool_text("No swarm.config.yaml found in the workspace root.", is_error=True)
        return _tool_json(explain_file_context(ws, file_path).to_dict())

    def _call_analyze_graph(self, args: dict[str, Any]) -> dict[str, Any]:
        include_graph = args.get("includeGraph", False)
        if not isinstance(include_graph, bool):
            return _tool_text("Parameter 'includeGraph' must be a boolean.", is_error=True)
        ws = self._try_load_workspace()
        if ws is None:
            return _tool_text("No swarm.config.yaml found in the workspace root.", is_error=True)
        graph = build_dependency_graph(ws)
        payload: dict[str, Any] = {
            "summary": graph.summary,
            "orphanSkills": graph.orphan_skills,
            "missingSkills": graph.missing_skills,
            "overloadedAgents": [a.to_dict() for a in graph.overloaded_agents],
        }
        if include_graph:
            payload["nodes"] = [n.to_dict() for n in graph.nodes]
            payload["edges"] = [e.to_dict() for e in graph.edges]
        return _tool_json(payload)

    def _call_plan_swarm_task(self, args: dict[str, Any]) -> dict[str, Any]:
        task = args.get("task")
        if not isinstance(task, str) or not task.strip():
            return _tool_text("Parameter 'task' must be a non-empty string.", is_error=True)
        fmt = args.get("format", "markdown")
        if fmt not in ("json", "markdown"):
            return _tool_text("Parameter 'format' must be 'json' or 'markdown'.", is_error=True)
        config = self._try_load_config()
        plan = generate_swarm_plan(task, config)
        return _tool_json(plan.to_dict()) if fmt == "json" else _tool_text(format_swarm_plan_markdown(plan))

    def _handle_resources_list(self) -> dict[str, Any]:
        resources: list[dict[str, str]] = []
        ws = self._try_load_workspace()
        if ws is not None:
            resources.append(
                {
                    "uri": "swarm://config",
                    "name": "swarm.config.yaml",
                    "description": f"Swarm configuration for {ws.config.project.name}",
                    "mimeType": "application/x-yaml",
                }
            )
            resources.append(
                {
                    "uri": "swarm://rules",
                    "name": ws.config.rules_file,
                    "description": ws.rules.frontmatter.description,
                    "mimeType": "text/markdown",
                }
            )
            for skill in ws.skills:
                resources.append(
                    {
                        "uri": f"swarm://skills/{skill.frontmatter.name}",
                        "name": skill.frontmatter.name,
                        "description": skill.frontmatter.description,
                        "mimeType": "text/markdown",
                    }
                )
            return {"resources": resources}

        for entry in search_local_skills():
            resources.append(
                {
                    "uri": f"swarm://skills/{entry.name}",
                    "name": entry.name,
                    "description": entry.description,
                    "mimeType": "text/markdown",
                }
            )
        return {"resources": resources}

    def _handle_resources_read(self, params: dict[str, Any]) -> dict[str, Any]:
        uri = params.get("uri")
        if not isinstance(uri, str) or not uri.strip():
            raise _RpcError(JSON_RPC_INVALID_PARAMS, "Invalid params: 'uri' must be a non-empty string.")

        if uri == "swarm://config":
            cfg_path = self.root_dir / "swarm.config.yaml"
            if not cfg_path.is_file():
                raise _RpcError(MCP_RESOURCE_NOT_FOUND, f"Resource not found: {uri}")
            return {"contents": [{"uri": uri, "mimeType": "application/x-yaml", "text": cfg_path.read_text(encoding="utf-8")}]}

        if uri == "swarm://rules":
            cfg = self._try_load_config()
            if cfg is None:
                raise _RpcError(MCP_RESOURCE_NOT_FOUND, f"Resource not found: {uri}")
            rules_path = _resolve_inside_root(self.root_dir, cfg.rules_file)
            if not rules_path.is_file():
                raise _RpcError(MCP_RESOURCE_NOT_FOUND, f"Resource not found: {uri}")
            return {"contents": [{"uri": uri, "mimeType": "text/markdown", "text": rules_path.read_text(encoding="utf-8")}]}

        prefix = "swarm://skills/"
        if uri.startswith(prefix):
            skill_name = uri[len(prefix) :].strip()
            if not _is_safe_skill_name(skill_name):
                raise _RpcError(JSON_RPC_INVALID_PARAMS, f"Invalid skill URI: {uri}")
            ws = self._try_load_workspace()
            if ws is not None:
                ws_skill = next((s for s in ws.skills if s.frontmatter.name == skill_name), None)
                if ws_skill and ws_skill.source_path and Path(ws_skill.source_path).is_file():
                    return {
                        "contents": [
                            {"uri": uri, "mimeType": "text/markdown", "text": Path(ws_skill.source_path).read_text(encoding="utf-8")}
                        ]
                    }
            try:
                loaded = load_local_skill(skill_name)
                return {"contents": [{"uri": uri, "mimeType": "text/markdown", "text": loaded.raw}]}
            except Exception as exc:
                raise _RpcError(MCP_RESOURCE_NOT_FOUND, f"Resource not found: {uri}") from exc

        raise _RpcError(MCP_RESOURCE_NOT_FOUND, f"Resource not found: {uri}")


def start_mcp_stdio_server(
    root_dir: str | Path = ".",
    *,
    input_stream: TextIO | None = None,
    output_stream: TextIO | None = None,
) -> None:
    """Run the JSON-RPC 2.0 MCP server over newline-delimited stdio."""
    server = SwarmMcpServer(root_dir)
    inp = input_stream if input_stream is not None else sys.stdin
    out = output_stream if output_stream is not None else sys.stdout

    for line in inp:
        stripped = line.strip()
        if not stripped:
            continue
        try:
            payload = json.loads(stripped)
        except json.JSONDecodeError as exc:
            resp = _err(None, JSON_RPC_PARSE_ERROR, f"Parse error: {exc}")
            out.write(json.dumps(resp) + "\n")
            out.flush()
            continue
        resp = server.handle_message(payload)
        if resp is not None:
            out.write(json.dumps(resp) + "\n")
            out.flush()
