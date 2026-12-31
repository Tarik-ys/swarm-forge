import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { type GeneratedFile, getAdapter } from "../adapters/index.js";
import type { LoadedWorkspace } from "./parser.js";
import { IDE_TARGETS, type IdeTarget } from "./schema.js";
import { estimateTokens } from "./tokens.js";

export type GlobScoping = "per-file" | "rule-level" | "none";

export interface IdeProfile {
  target: IdeTarget;
  multiFile: boolean;
  frontmatter: boolean;
  globScoping: GlobScoping;
  skillsAsSeparateFiles: boolean;
}

export const IDE_PROFILES: Record<IdeTarget, IdeProfile> = {
  antigravity: {
    target: "antigravity",
    multiFile: true,
    frontmatter: true,
    globScoping: "rule-level",
    skillsAsSeparateFiles: true,
  },
  cursor: {
    target: "cursor",
    multiFile: true,
    frontmatter: true,
    globScoping: "per-file",
    skillsAsSeparateFiles: true,
  },
  windsurf: single("windsurf"),
  copilot: single("copilot"),
  claude: single("claude"),
  "agents-md": single("agents-md"),
  gemini: single("gemini"),
  cline: single("cline"),
};

function single(target: IdeTarget): IdeProfile {
  return {
    target,
    multiFile: false,
    frontmatter: false,
    globScoping: "none",
    skillsAsSeparateFiles: false,
  };
}

export interface LossyConversion {
  feature: "glob-scoping" | "frontmatter" | "file-layout" | "skill-isolation";
  severity: "high" | "medium" | "low";
  detail: string;
}

export interface SideMetrics {
  ide: IdeTarget;
  files: number;
  chars: number;
  tokens: number;
}

export interface MigrationPlan {
  from: IdeTarget;
  to: IdeTarget;
  fidelityScore: number;
  identical: boolean;
  lossy: LossyConversion[];
  source: SideMetrics;
  target: SideMetrics;
  delta: { files: number; chars: number; tokens: number; tokensPercent: number };
  steps: string[];
  files: Array<{ relativePath: string; chars: number; tokens: number }>;
}

export type MigrateWriteStatus = "created" | "updated" | "unchanged" | "skipped";

export interface MigrateWriteResult {
  relativePath: string;
  status: MigrateWriteStatus;
  reason?: string;
}

export function isIdeTarget(value: string): value is IdeTarget {
  return (IDE_TARGETS as readonly string[]).includes(value);
}

function metrics(ide: IdeTarget, files: GeneratedFile[]): SideMetrics {
  return {
    ide,
    files: files.length,
    chars: files.reduce((n, f) => n + f.content.length, 0),
    tokens: files.reduce((n, f) => n + estimateTokens(f.content), 0),
  };
}

function generate(workspace: LoadedWorkspace, ide: IdeTarget): GeneratedFile[] {
  return getAdapter(ide).generate({
    config: workspace.config,
    rules: workspace.rules,
    skills: workspace.skills,
  });
}

export function planMigration(
  workspace: LoadedWorkspace,
  from: IdeTarget,
  to: IdeTarget,
): MigrationPlan {
  const a = IDE_PROFILES[from];
  const b = IDE_PROFILES[to];
  const srcFiles = generate(workspace, from);
  const dstFiles = generate(workspace, to);
  const source = metrics(from, srcFiles);
  const target = metrics(to, dstFiles);
  const hasSkills = workspace.skills.length > 0;
  const lossy: LossyConversion[] = [];
  let penalty = 0;

  if (from !== to) {
    const rank: Record<GlobScoping, number> = { "per-file": 2, "rule-level": 1, none: 0 };
    if (rank[b.globScoping] < rank[a.globScoping]) {
      const high = b.globScoping === "none";
      lossy.push({
        feature: "glob-scoping",
        severity: high ? "high" : "medium",
        detail: `${from} scopes by ${a.globScoping} globs; ${to} supports ${b.globScoping === "none" ? "no native glob scoping (rules apply globally)" : "only rule-level globs (per-skill appliesTo is dropped)"}.`,
      });
      penalty += high ? 30 : 12;
    }
    if (a.frontmatter && !b.frontmatter) {
      lossy.push({
        feature: "frontmatter",
        severity: "medium",
        detail: `${to} has no YAML frontmatter; description/globs/alwaysApply metadata is not machine-readable.`,
      });
      penalty += 10;
    }
    if (a.multiFile && !b.multiFile) {
      lossy.push({
        feature: "file-layout",
        severity: "medium",
        detail: `${from} uses ${source.files} files; ${to} collapses everything into a single file (${target.files}).`,
      });
      penalty += 12;
    }
    if (a.skillsAsSeparateFiles && !b.skillsAsSeparateFiles && hasSkills) {
      lossy.push({
        feature: "skill-isolation",
        severity: "high",
        detail: `${workspace.skills.length} skill(s) are inlined into one document; they can no longer be loaded on demand.`,
      });
      penalty += 15;
    }
    if (!a.multiFile && b.multiFile) {
      lossy.push({
        feature: "file-layout",
        severity: "low",
        detail: `${to} splits output into ${target.files} files; layout is gained, no content is lost.`,
      });
    }
    const pct = source.tokens > 0 ? ((target.tokens - source.tokens) / source.tokens) * 100 : 0;
    if (Math.abs(pct) > 20) {
      penalty += 5;
    }
  }

  const tokensDelta = target.tokens - source.tokens;
  const tokensPercent =
    source.tokens > 0 ? Math.round((tokensDelta / source.tokens) * 1000) / 10 : 0;
  const steps: string[] = [];
  if (!workspace.config.targets.includes(to)) {
    steps.push(
      `Add "${to}" to targets in swarm.config.yaml so \`swarm-forge sync\` keeps it updated.`,
    );
  }
  steps.push(
    `Run \`swarm-forge migrate --from ${from} --to ${to} --apply\` to write ${target.files} file(s).`,
  );
  for (const item of lossy.filter((l) => l.severity !== "low")) {
    steps.push(`Review ${item.feature}: ${item.detail}`);
  }
  if (workspace.config.targets.includes(from)) {
    steps.push(`Remove "${from}" from targets once ${to} is verified to stop generating both.`);
  }

  return {
    from,
    to,
    fidelityScore: Math.max(0, 100 - penalty),
    identical: from === to,
    lossy,
    source,
    target,
    delta: {
      files: target.files - source.files,
      chars: target.chars - source.chars,
      tokens: tokensDelta,
      tokensPercent,
    },
    steps,
    files: dstFiles.map((f) => ({
      relativePath: f.relativePath,
      chars: f.content.length,
      tokens: estimateTokens(f.content),
    })),
  };
}

const GENERATED_MARKER = "Generated by swarm-forge";

export async function applyMigration(
  workspace: LoadedWorkspace,
  to: IdeTarget,
): Promise<MigrateWriteResult[]> {
  const results: MigrateWriteResult[] = [];
  const root = path.resolve(workspace.rootDir);
  for (const file of generate(workspace, to)) {
    const abs = path.resolve(root, file.relativePath);
    if (abs !== root && !abs.startsWith(root + path.sep)) {
      results.push({
        relativePath: file.relativePath,
        status: "skipped",
        reason: "outside workspace",
      });
      continue;
    }
    if (existsSync(abs)) {
      const existing = await readFile(abs, "utf8");
      if (existing === file.content) {
        results.push({ relativePath: file.relativePath, status: "unchanged" });
        continue;
      }
      if (!existing.includes(GENERATED_MARKER)) {
        results.push({
          relativePath: file.relativePath,
          status: "skipped",
          reason: "hand-written file (no swarm-forge header); not overwritten",
        });
        continue;
      }
      await writeFile(abs, file.content, "utf8");
      results.push({ relativePath: file.relativePath, status: "updated" });
      continue;
    }
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, file.content, "utf8");
    results.push({ relativePath: file.relativePath, status: "created" });
  }
  return results;
}
