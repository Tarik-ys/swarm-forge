import { afterEach, describe, expect, it, vi } from "vitest";
import { runGraphCommand } from "../src/cli/commands/graph.js";
import {
  OVERLOADED_AGENT_SKILL_LIMIT,
  buildDependencyGraph,
  renderGraph,
  renderGraphDot,
  renderGraphMermaid,
} from "../src/core/graph.js";
import { loadWorkspace } from "../src/core/parser.js";
import { createFixtureWorkspace } from "./fixture.js";

const cleanups: Array<() => void> = [];
async function setup() {
  const fx = createFixtureWorkspace("swarm-forge-graph-");
  cleanups.push(fx.cleanup);
  return { dir: fx.dir, graph: buildDependencyGraph(await loadWorkspace(fx.dir)) };
}

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = 0;
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

describe("buildDependencyGraph", () => {
  it("counts nodes by kind", async () => {
    const { graph } = await setup();
    expect(graph.summary.rules).toBe(1);
    expect(graph.summary.agents).toBe(2);
    expect(graph.summary.targets).toBe(2);
    expect(graph.summary.skills).toBe(6);
  });

  it("detects orphan skills", async () => {
    const { graph } = await setup();
    expect(graph.orphanSkills).toEqual(["s-orphan"]);
    expect(graph.summary.orphanSkillCount).toBe(1);
  });

  it("detects overloaded agents", async () => {
    const { graph } = await setup();
    expect(graph.overloadedAgents.map((a) => a.id)).toEqual(["builder"]);
    expect(graph.overloadedAgents[0]?.skillCount).toBeGreaterThan(OVERLOADED_AGENT_SKILL_LIMIT);
    expect(graph.overloadedAgents[0]?.reasons).toHaveLength(2);
  });

  it("reports skills referenced by agents but missing on disk", async () => {
    const { graph } = await setup();
    expect(graph.missingSkills).toEqual(["ghost-skill"]);
    expect(graph.nodes.find((n) => n.id === "skill:ghost-skill")?.missing).toBe(true);
  });

  it("creates uses-skill and compiles-to edges", async () => {
    const { graph } = await setup();
    expect(graph.edges.filter((e) => e.kind === "uses-skill")).toHaveLength(6);
    expect(graph.edges.filter((e) => e.kind === "compiles-to")).toHaveLength(2 * 6);
    expect(graph.summary.edgeCount).toBe(graph.edges.length);
    expect(graph.summary.nodeCount).toBe(graph.nodes.length);
  });

  it("only references existing node ids in edges", async () => {
    const { graph } = await setup();
    const ids = new Set(graph.nodes.map((n) => n.id));
    for (const edge of graph.edges) {
      expect(ids.has(edge.from)).toBe(true);
      expect(ids.has(edge.to)).toBe(true);
    }
  });
});

describe("graph renderers", () => {
  it("renders Mermaid flowchart", async () => {
    const { graph } = await setup();
    const out = renderGraphMermaid(graph);
    expect(out.startsWith("flowchart LR")).toBe(true);
    expect(out).toContain("skill_s_one");
    expect(out).toContain("-.->");
    expect(out).toContain("stroke-dasharray");
  });

  it("renders valid DOT", async () => {
    const { graph } = await setup();
    const out = renderGraphDot(graph);
    expect(out.startsWith("digraph swarm_forge {")).toBe(true);
    expect(out.trimEnd().endsWith("}")).toBe(true);
    expect(out).toContain('"agent:builder" -> "skill:s-one" [style=dashed];');
  });

  it("renders parseable JSON", async () => {
    const { graph } = await setup();
    const parsed = JSON.parse(renderGraph(graph, "json"));
    expect(parsed.summary.nodeCount).toBe(graph.nodes.length);
  });

  it("dispatches formats", async () => {
    const { graph } = await setup();
    expect(renderGraph(graph, "mermaid")).toBe(renderGraphMermaid(graph));
    expect(renderGraph(graph, "dot")).toBe(renderGraphDot(graph));
  });
});

describe("runGraphCommand", () => {
  it("prints JSON for --format json", async () => {
    const { dir } = await setup();
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    await runGraphCommand({ dir, format: "json" });
    const parsed = JSON.parse(String(write.mock.calls[0]?.[0]));
    expect(parsed.orphanSkills).toEqual(["s-orphan"]);
    expect(process.exitCode).toBe(0);
  });

  it("defaults to mermaid", async () => {
    const { dir } = await setup();
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    await runGraphCommand({ dir });
    expect(String(write.mock.calls[0]?.[0])).toContain("flowchart LR");
  });

  it("fails on unknown format", async () => {
    const { dir } = await setup();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    await runGraphCommand({ dir, format: "svg" });
    expect(process.exitCode).toBe(1);
  });
});
