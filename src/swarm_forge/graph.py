"""Dependency graph builder and Mermaid / DOT / JSON renderers."""

from __future__ import annotations

import json
import re
from dataclasses import dataclass

from .parser import LoadedWorkspace

OVERLOADED_AGENT_SKILL_LIMIT = 4
GRAPH_FORMATS: tuple[str, ...] = ("mermaid", "dot", "json")


@dataclass(slots=True)
class GraphNode:
    id: str
    kind: str  # "rule" | "skill" | "agent" | "target"
    label: str
    missing: bool = False

    def to_dict(self) -> dict[str, object]:
        out: dict[str, object] = {"id": self.id, "kind": self.kind, "label": self.label}
        if self.missing:
            out["missing"] = True
        return out


@dataclass(slots=True)
class GraphEdge:
    source: str
    target: str
    kind: str  # "compiles-to" | "uses-skill"

    def to_dict(self) -> dict[str, str]:
        return {"from": self.source, "to": self.target, "kind": self.kind}


@dataclass(slots=True)
class OverloadedAgent:
    id: str
    skill_count: int
    permission_count: int
    reasons: list[str]

    def to_dict(self) -> dict[str, object]:
        return {
            "id": self.id,
            "skillCount": self.skill_count,
            "permissionCount": self.permission_count,
            "reasons": list(self.reasons),
        }


@dataclass(slots=True)
class DependencyGraph:
    nodes: list[GraphNode]
    edges: list[GraphEdge]
    orphan_skills: list[str]
    missing_skills: list[str]
    overloaded_agents: list[OverloadedAgent]
    summary: dict[str, int]

    def to_dict(self) -> dict[str, object]:
        return {
            "nodes": [n.to_dict() for n in self.nodes],
            "edges": [e.to_dict() for e in self.edges],
            "orphanSkills": list(self.orphan_skills),
            "missingSkills": list(self.missing_skills),
            "overloadedAgents": [a.to_dict() for a in self.overloaded_agents],
            "summary": dict(self.summary),
        }


def build_dependency_graph(workspace: LoadedWorkspace) -> DependencyGraph:
    """Build the rule/skill/agent/target dependency graph for a workspace."""
    nodes: list[GraphNode] = []
    edges: list[GraphEdge] = []

    rule_id = f"rule:{workspace.rules.frontmatter.id}"
    nodes.append(GraphNode(id=rule_id, kind="rule", label=workspace.rules.frontmatter.title))

    skill_names = {s.frontmatter.name for s in workspace.skills}
    missing = set(workspace.missing_skills)
    for agent in workspace.config.agents:
        for skill in agent.skills:
            if skill not in skill_names:
                missing.add(skill)

    for name in sorted(skill_names):
        nodes.append(GraphNode(id=f"skill:{name}", kind="skill", label=name))
    for name in sorted(missing):
        nodes.append(GraphNode(id=f"skill:{name}", kind="skill", label=name, missing=True))
    for agent in workspace.config.agents:
        nodes.append(GraphNode(id=f"agent:{agent.id}", kind="agent", label=agent.name))

    targets = list(dict.fromkeys(workspace.config.targets))
    for target in targets:
        nodes.append(GraphNode(id=f"target:{target}", kind="target", label=target))
        edges.append(GraphEdge(source=rule_id, target=f"target:{target}", kind="compiles-to"))
        for name in sorted(skill_names):
            edges.append(
                GraphEdge(source=f"skill:{name}", target=f"target:{target}", kind="compiles-to")
            )

    used_skills: set[str] = set()
    overloaded: list[OverloadedAgent] = []
    for agent in workspace.config.agents:
        for skill in dict.fromkeys(agent.skills):
            used_skills.add(skill)
            edges.append(
                GraphEdge(source=f"agent:{agent.id}", target=f"skill:{skill}", kind="uses-skill")
            )
        reasons: list[str] = []
        if len(agent.skills) > OVERLOADED_AGENT_SKILL_LIMIT:
            reasons.append(f"{len(agent.skills)} skills (limit {OVERLOADED_AGENT_SKILL_LIMIT})")
        if len(agent.permissions) >= 5:
            reasons.append("holds all 5 permissions")
        if reasons:
            overloaded.append(
                OverloadedAgent(
                    id=agent.id,
                    skill_count=len(agent.skills),
                    permission_count=len(agent.permissions),
                    reasons=reasons,
                )
            )

    orphan_skills = sorted(skill_names - used_skills)
    missing_sorted = sorted(missing)

    def _count(kind: str) -> int:
        return sum(1 for n in nodes if n.kind == kind)

    summary = {
        "nodeCount": len(nodes),
        "edgeCount": len(edges),
        "rules": _count("rule"),
        "skills": _count("skill"),
        "agents": _count("agent"),
        "targets": _count("target"),
        "orphanSkillCount": len(orphan_skills),
        "overloadedAgentCount": len(overloaded),
    }

    return DependencyGraph(
        nodes=nodes,
        edges=edges,
        orphan_skills=orphan_skills,
        missing_skills=missing_sorted,
        overloaded_agents=overloaded,
        summary=summary,
    )


def _safe_id(raw: str) -> str:
    return re.sub(r"[^A-Za-z0-9_]", "_", raw)


def _escape_label(label: str) -> str:
    return re.sub(r"[\r\n]+", " ", label.replace('"', "'").replace("\\", "'"))


def render_graph_mermaid(graph: DependencyGraph) -> str:
    orphans = {f"skill:{name}" for name in graph.orphan_skills}
    lines = ["flowchart LR"]
    for node in graph.nodes:
        nid = _safe_id(node.id)
        label = _escape_label(node.label)
        if node.kind == "rule":
            lines.append(f'  {nid}[["{label}"]]')
        elif node.kind == "skill":
            lines.append(f'  {nid}("{label}")')
        elif node.kind == "agent":
            lines.append(f'  {nid}{{{{"{label}"}}}}')
        else:
            lines.append(f'  {nid}["{label}"]')
    for edge in graph.edges:
        arrow = "-.->" if edge.kind == "uses-skill" else "-->"
        lines.append(f"  {_safe_id(edge.source)} {arrow} {_safe_id(edge.target)}")
    for node in graph.nodes:
        if node.missing:
            lines.append(f"  style {_safe_id(node.id)} stroke-dasharray: 4 4,stroke:#f55")
        elif node.id in orphans:
            lines.append(f"  style {_safe_id(node.id)} stroke-dasharray: 2 2")
    return "\n".join(lines) + "\n"


def render_graph_dot(graph: DependencyGraph) -> str:
    shapes = {"rule": "box", "skill": "ellipse", "agent": "hexagon", "target": "component"}
    lines = ["digraph swarm_forge {", "  rankdir=LR;"]
    for node in graph.nodes:
        style = ", style=dashed" if node.missing else ""
        lines.append(
            f'  "{_escape_label(node.id)}" [label="{_escape_label(node.label)}", shape={shapes[node.kind]}{style}];'
        )
    for edge in graph.edges:
        style = " [style=dashed]" if edge.kind == "uses-skill" else ""
        lines.append(f'  "{_escape_label(edge.source)}" -> "{_escape_label(edge.target)}"{style};')
    lines.append("}")
    return "\n".join(lines) + "\n"


def render_graph(graph: DependencyGraph, fmt: str) -> str:
    """Render a dependency graph in `mermaid`, `dot`, or `json` format."""
    if fmt == "mermaid":
        return render_graph_mermaid(graph)
    if fmt == "dot":
        return render_graph_dot(graph)
    if fmt == "json":
        return json.dumps(graph.to_dict(), indent=2) + "\n"
    raise ValueError(f"Unsupported graph format '{fmt}'. Expected one of: {', '.join(GRAPH_FORMATS)}.")
