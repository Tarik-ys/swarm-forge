"""Tests for zero-dependency JSON-RPC 2.0 MCP server (8 tools + 3 resources)."""

from __future__ import annotations

import io
import json
from pathlib import Path

import pytest

from swarm_forge.mcp import (
    JSON_RPC_INVALID_PARAMS,
    JSON_RPC_INVALID_REQUEST,
    JSON_RPC_METHOD_NOT_FOUND,
    MCP_PROTOCOL_VERSION,
    MCP_RESOURCE_NOT_FOUND,
    SwarmMcpServer,
    get_mcp_tools,
    start_mcp_stdio_server,
)


def _rpc(method: str, params: dict | None = None, req_id: int = 1) -> dict:
    msg: dict = {"jsonrpc": "2.0", "id": req_id, "method": method}
    if params is not None:
        msg["params"] = params
    return msg


def test_mcp_exposes_all_8_tools() -> None:
    tools = get_mcp_tools()
    names = {t["name"] for t in tools}
    assert names == {
        "list_skills",
        "load_skill",
        "audit_security",
        "check_conflicts",
        "get_token_budget",
        "plan_swarm_task",
        "explain_file",
        "analyze_graph",
    }


def test_mcp_initialize_ping_notifications_and_errors(sample_workspace_dir: Path) -> None:
    srv = SwarmMcpServer(sample_workspace_dir)

    init = srv.handle_message(_rpc("initialize"))
    assert init is not None
    assert init["result"]["protocolVersion"] == MCP_PROTOCOL_VERSION

    assert srv.handle_message(_rpc("ping"))["result"] == {}  # type: ignore[index]
    assert srv.handle_message({"jsonrpc": "2.0", "method": "notifications/initialized"}) is None

    bad_ver = srv.handle_message({"jsonrpc": "1.0", "id": 1, "method": "ping"})
    assert bad_ver["error"]["code"] == JSON_RPC_INVALID_REQUEST  # type: ignore[index]

    bad_method = srv.handle_message(_rpc("nonexistent/method"))
    assert bad_method["error"]["code"] == JSON_RPC_METHOD_NOT_FOUND  # type: ignore[index]

    bad_tool = srv.handle_message(_rpc("tools/call", {"name": "unknown_tool"}))
    assert bad_tool["error"]["code"] == JSON_RPC_INVALID_PARAMS  # type: ignore[index]


@pytest.mark.parametrize(
    ("tool_name", "args"),
    [
        ("list_skills", {"query": "security"}),
        ("load_skill", {"name": "security-auditor"}),
        ("audit_security", {"content": "clean text", "source": "inline.md"}),
        ("check_conflicts", {}),
        ("get_token_budget", {"targets": ["claude"], "budgetOverride": 5000}),
        ("plan_swarm_task", {"task": "Add JWT auth API", "format": "json"}),
        ("explain_file", {"filePath": "src/api/orders.ts"}),
        ("analyze_graph", {"includeGraph": True}),
    ],
)
def test_mcp_all_8_tool_calls(
    sample_workspace_dir: Path, tool_name: str, args: dict
) -> None:
    srv = SwarmMcpServer(sample_workspace_dir)
    resp = srv.handle_message(_rpc("tools/call", {"name": tool_name, "arguments": args}))
    assert resp is not None
    result = resp["result"]
    assert result.get("isError") is not True
    payload = json.loads(result["content"][0]["text"])
    assert isinstance(payload, dict)


def test_mcp_resources_list_and_read(sample_workspace_dir: Path) -> None:
    srv = SwarmMcpServer(sample_workspace_dir)
    listed = srv.handle_message(_rpc("resources/list"))
    uris = {r["uri"] for r in listed["result"]["resources"]}  # type: ignore[index]
    assert "swarm://config" in uris
    assert "swarm://rules" in uris
    assert "swarm://skills/security-auditor" in uris

    for uri in ("swarm://config", "swarm://rules", "swarm://skills/security-auditor"):
        read_resp = srv.handle_message(_rpc("resources/read", {"uri": uri}))
        assert read_resp["result"]["contents"][0]["text"]  # type: ignore[index]

    missing = srv.handle_message(_rpc("resources/read", {"uri": "swarm://unknown"}))
    assert missing["error"]["code"] == MCP_RESOURCE_NOT_FOUND  # type: ignore[index]


def test_mcp_stdio_roundtrip_and_parse_error(sample_workspace_dir: Path) -> None:
    inp = io.StringIO(
        "not-json\n"
        + json.dumps(_rpc("ping", req_id=7))
        + "\n"
        + json.dumps(_rpc("tools/list", req_id=8))
        + "\n"
    )
    out = io.StringIO()
    start_mcp_stdio_server(sample_workspace_dir, input_stream=inp, output_stream=out)
    lines = [json.loads(line) for line in out.getvalue().strip().splitlines()]
    assert len(lines) == 3
    assert lines[0]["error"]["code"] == -32700
    assert lines[1]["id"] == 7
    assert len(lines[2]["result"]["tools"]) == 8
