import { generateForTargets } from "../adapters/index.js";
import type { IdeTarget, RuleDocument, SkillDocument, SwarmConfig } from "./schema.js";

export const DEFAULT_TARGET_TOKEN_LIMITS: Record<IdeTarget, number> = {
  antigravity: 6000,
  cursor: 3500,
  windsurf: 4000,
  copilot: 4000,
  claude: 5000,
  "agents-md": 4500,
  gemini: 5000,
  cline: 4000,
};

export interface FileTokenStats {
  relativePath: string;
  bytes: number;
  lines: number;
  words: number;
  tokens: number;
}

export interface TargetTokenReport {
  target: IdeTarget;
  files: FileTokenStats[];
  totalBytes: number;
  totalLines: number;
  totalTokens: number;
  budgetLimit: number;
  usagePercent: number;
  status: "ok" | "warning" | "exceeded";
}

export interface SkillTokenStats {
  name: string;
  bytes: number;
  lines: number;
  tokens: number;
}

export interface WorkspaceTokenReport {
  rules: FileTokenStats;
  skills: SkillTokenStats[];
  targets: TargetTokenReport[];
  totalSourceTokens: number;
  heaviestTarget: IdeTarget | null;
  exceededTargets: IdeTarget[];
  warningTargets: IdeTarget[];
}

export function estimateTokens(text: string): number {
  if (text.length === 0 || text.trim().length === 0) {
    return 0;
  }

  let tokens = 0;
  const unitPattern =
    /[A-Z]+(?=[A-Z][a-z])|[A-Z]?[a-z]+|[A-Z]+|[0-9]{1,3}|[^\t\n\r -~]|[^\sA-Za-z0-9]+|\n{2,}/g;

  let match = unitPattern.exec(text);
  while (match !== null) {
    const chunk = match[0];
    const code = chunk.charCodeAt(0);

    if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) {
      tokens += chunk.length <= 7 ? 1 : Math.ceil(chunk.length / 5);
    } else if (code >= 48 && code <= 57) {
      tokens += 1;
    } else if (code > 127) {
      const byteLen = Buffer.byteLength(chunk, "utf8");
      tokens += Math.max(1, Math.ceil(byteLen / 2));
    } else if (chunk.startsWith("\n")) {
      tokens += 1;
    } else {
      tokens += Math.ceil(chunk.length / 2);
    }

    match = unitPattern.exec(text);
  }

  return Math.max(1, tokens);
}

function countLines(text: string): number {
  if (text.length === 0) {
    return 0;
  }
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const stripped = normalized.endsWith("\n") ? normalized.slice(0, -1) : normalized;
  return stripped.split("\n").length;
}

function countWords(text: string): number {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return 0;
  }
  return trimmed.split(/\s+/).length;
}

function computeFileStats(relativePath: string, content: string): FileTokenStats {
  return {
    relativePath,
    bytes: Buffer.byteLength(content, "utf8"),
    lines: countLines(content),
    words: countWords(content),
    tokens: estimateTokens(content),
  };
}

function resolveBudgetLimit(
  target: IdeTarget,
  config: SwarmConfig,
  budgetOverride?: number,
): number {
  if (budgetOverride !== undefined) {
    return budgetOverride;
  }
  const perTarget = config.budget?.targetLimits?.[target];
  if (perTarget !== undefined) {
    return perTarget;
  }
  if (config.budget?.maxTokensPerTarget !== undefined) {
    return config.budget.maxTokensPerTarget;
  }
  return DEFAULT_TARGET_TOKEN_LIMITS[target];
}

export function analyzeWorkspaceTokens(
  input: {
    config: SwarmConfig;
    rules: RuleDocument;
    skills: SkillDocument[];
  },
  options?: {
    targets?: IdeTarget[];
    budgetOverride?: number;
  },
): WorkspaceTokenReport {
  const { config, rules, skills } = input;
  const rulesStats = computeFileStats(config.rulesFile, rules.content);

  const skillStats: SkillTokenStats[] = skills.map((skill) => ({
    name: skill.frontmatter.name,
    bytes: Buffer.byteLength(skill.content, "utf8"),
    lines: countLines(skill.content),
    tokens: estimateTokens(skill.content),
  }));

  const totalSourceTokens =
    rulesStats.tokens + skillStats.reduce((sum, item) => sum + item.tokens, 0);

  const requestedTargets = options?.targets ?? config.targets;
  const uniqueTargets: IdeTarget[] = [];
  const seenTargets = new Set<IdeTarget>();
  for (const target of requestedTargets) {
    if (!seenTargets.has(target)) {
      seenTargets.add(target);
      uniqueTargets.push(target);
    }
  }

  const warnThresholdPercent = config.budget?.warnThresholdPercent ?? 80;
  const targetReports: TargetTokenReport[] = [];
  const exceededTargets: IdeTarget[] = [];
  const warningTargets: IdeTarget[] = [];

  for (const target of uniqueTargets) {
    const generatedFiles = generateForTargets({ config, rules, skills }, [target]);
    const files = generatedFiles.map((file) => computeFileStats(file.relativePath, file.content));
    const totalBytes = files.reduce((sum, file) => sum + file.bytes, 0);
    const totalLines = files.reduce((sum, file) => sum + file.lines, 0);
    const totalTokens = files.reduce((sum, file) => sum + file.tokens, 0);
    const budgetLimit = resolveBudgetLimit(target, config, options?.budgetOverride);

    const rawPercent = budgetLimit > 0 ? (totalTokens / budgetLimit) * 100 : 0;
    const usagePercent = Math.round(rawPercent * 10) / 10;

    let status: TargetTokenReport["status"] = "ok";
    if (budgetLimit > 0 && totalTokens > budgetLimit) {
      status = "exceeded";
      exceededTargets.push(target);
    } else if (budgetLimit > 0 && rawPercent >= warnThresholdPercent) {
      status = "warning";
      warningTargets.push(target);
    }

    targetReports.push({
      target,
      files,
      totalBytes,
      totalLines,
      totalTokens,
      budgetLimit,
      usagePercent,
      status,
    });
  }

  let heaviestTarget: IdeTarget | null = null;
  let maxTargetTokens = -1;
  for (const report of targetReports) {
    if (report.totalTokens > maxTargetTokens) {
      maxTargetTokens = report.totalTokens;
      heaviestTarget = report.target;
    }
  }

  return {
    rules: rulesStats,
    skills: skillStats,
    targets: targetReports,
    totalSourceTokens,
    heaviestTarget,
    exceededTargets,
    warningTargets,
  };
}
