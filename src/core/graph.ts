import type { LoadedWorkspace } from "./parser.js";
import type { IdeTarget } from "./schema.js";

export const OVERLOADED_AGENT_SKILL_LIMIT = 4;
export const GRAPH_FORMATS = ["mermaid", "dot", "json"] as const;
export type GraphFormat = (typeof GRAPH_FORMATS)[number];

export type GraphNodeKind = "rule" | "skill" | "agent" | "target";
export type GraphEdgeKind = "compiles-to" | "uses-skill";

export interface GraphNode {
  id: string;
  kind: GraphNodeKind;
  label: string;
  missing?: boolean;
}

export interface GraphEdge {
  from: string;
  to: string;
  kind: GraphEdgeKind;
}

export interface OverloadedAgent {
  id: string;
  skillCount: number;
  permissionCount: number;
  reasons: string[];
}

export interface DependencyGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  orphanSkills: string[];
  missingSkills: string[];
  overloadedAgents: OverloadedAgent[];
  summary: {
    nodeCount: number;
    edgeCount: number;
    rules: number;
    skills: number;
    agents: number;
    targets: number;
    orphanSkillCount: number;
    overloadedAgentCount: number;
  };
}

export function buildDependencyGraph(workspace: LoadedWorkspace): DependencyGraph {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const ruleId = `rule:${workspace.rules.frontmatter.id}`;
  nodes.push({ id: ruleId, kind: "rule", label: workspace.rules.frontmatter.title });

  const skillNames = new Set<string>(workspace.skills.map((s) => s.frontmatter.name));
  const missing = new Set<string>(workspace.missingSkills);
  for (const agent of workspace.config.agents) {
    for (const skill of agent.skills) {
      if (!skillNames.has(skill)) {
        missing.add(skill);
      }
    }
  }
  for (const name of [...skillNames].sort()) {
    nodes.push({ id: `skill:${name}`, kind: "skill", label: name });
  }
  for (const name of [...missing].sort()) {
    nodes.push({ id: `skill:${name}`, kind: "skill", label: name, missing: true });
  }
  for (const agent of workspace.config.agents) {
    nodes.push({ id: `agent:${agent.id}`, kind: "agent", label: agent.name });
  }
  const targets: IdeTarget[] = [...new Set(workspace.config.targets)];
  for (const target of targets) {
    nodes.push({ id: `target:${target}`, kind: "target", label: target });
    edges.push({ from: ruleId, to: `target:${target}`, kind: "compiles-to" });
    for (const name of [...skillNames].sort()) {
      edges.push({ from: `skill:${name}`, to: `target:${target}`, kind: "compiles-to" });
    }
  }

  const usedSkills = new Set<string>();
  const overloadedAgents: OverloadedAgent[] = [];
  for (const agent of workspace.config.agents) {
    for (const skill of [...new Set(agent.skills)]) {
      usedSkills.add(skill);
      edges.push({ from: `agent:${agent.id}`, to: `skill:${skill}`, kind: "uses-skill" });
    }
    const reasons: string[] = [];
    if (agent.skills.length > OVERLOADED_AGENT_SKILL_LIMIT) {
      reasons.push(`${agent.skills.length} skills (limit ${OVERLOADED_AGENT_SKILL_LIMIT})`);
    }
    if (agent.permissions.length >= 5) {
      reasons.push("holds all 5 permissions");
    }
    if (reasons.length > 0) {
      overloadedAgents.push({
        id: agent.id,
        skillCount: agent.skills.length,
        permissionCount: agent.permissions.length,
        reasons,
      });
    }
  }

  const orphanSkills = [...skillNames].filter((n) => !usedSkills.has(n)).sort();
  const count = (kind: GraphNodeKind): number => nodes.filter((n) => n.kind === kind).length;
  return {
    nodes,
    edges,
    orphanSkills,
    missingSkills: [...missing].sort(),
    overloadedAgents,
    summary: {
      nodeCount: nodes.length,
      edgeCount: edges.length,
      rules: count("rule"),
      skills: count("skill"),
      agents: count("agent"),
      targets: count("target"),
      orphanSkillCount: orphanSkills.length,
      overloadedAgentCount: overloadedAgents.length,
    },
  };
}

function safeId(id: string): string {
  return id.replace(/[^A-Za-z0-9_]/g, "_");
}

function escapeLabel(label: string): string {
  return label.replace(/["\\]/g, "'").replace(/[\r\n]+/g, " ");
}

export function renderGraphMermaid(graph: DependencyGraph): string {
  const orphans = new Set(graph.orphanSkills.map((n) => `skill:${n}`));
  const lines = ["flowchart LR"];
  for (const node of graph.nodes) {
    const id = safeId(node.id);
    const label = escapeLabel(node.label);
    const shape =
      node.kind === "rule"
        ? `${id}[["${label}"]]`
        : node.kind === "skill"
          ? `${id}("${label}")`
          : node.kind === "agent"
            ? `${id}{{"${label}"}}`
            : `${id}["${label}"]`;
    lines.push(`  ${shape}`);
  }
  for (const edge of graph.edges) {
    const arrow = edge.kind === "uses-skill" ? "-.->" : "-->";
    lines.push(`  ${safeId(edge.from)} ${arrow} ${safeId(edge.to)}`);
  }
  for (const node of graph.nodes) {
    if (node.missing) {
      lines.push(`  style ${safeId(node.id)} stroke-dasharray: 4 4,stroke:#f55`);
    } else if (orphans.has(node.id)) {
      lines.push(`  style ${safeId(node.id)} stroke-dasharray: 2 2`);
    }
  }
  return `${lines.join("\n")}\n`;
}

export function renderGraphDot(graph: DependencyGraph): string {
  const shapes: Record<GraphNodeKind, string> = {
    rule: "box",
    skill: "ellipse",
    agent: "hexagon",
    target: "component",
  };
  const lines = ["digraph swarm_forge {", "  rankdir=LR;"];
  for (const node of graph.nodes) {
    const style = node.missing ? ", style=dashed" : "";
    lines.push(
      `  "${escapeLabel(node.id)}" [label="${escapeLabel(node.label)}", shape=${shapes[node.kind]}${style}];`,
    );
  }
  for (const edge of graph.edges) {
    const style = edge.kind === "uses-skill" ? " [style=dashed]" : "";
    lines.push(`  "${escapeLabel(edge.from)}" -> "${escapeLabel(edge.to)}"${style};`);
  }
  lines.push("}");
  return `${lines.join("\n")}\n`;
}

export function renderGraph(graph: DependencyGraph, format: GraphFormat): string {
  if (format === "mermaid") {
    return renderGraphMermaid(graph);
  }
  if (format === "dot") {
    return renderGraphDot(graph);
  }
  return `${JSON.stringify(graph, null, 2)}\n`;
}
