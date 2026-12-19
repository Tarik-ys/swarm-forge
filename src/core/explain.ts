import type { LoadedWorkspace } from "./parser.js";
import type { AgentPermission } from "./schema.js";
import { estimateTokens } from "./tokens.js";

export interface ExplainedRule {
  id: string;
  title: string;
  matched: boolean;
  alwaysApply: boolean;
  matchedGlobs: string[];
  allGlobs: string[];
  tokens: number;
  reason: string;
}

export interface ExplainedSkill {
  name: string;
  version: string;
  matched: boolean;
  matchedPatterns: string[];
  appliesTo: string[];
  permissions: AgentPermission[];
  triggers: string[];
  tokens: number;
  reason: string;
}

export interface ExplainedAgent {
  id: string;
  name: string;
  matched: boolean;
  matchedFocus: string[];
  focus: string[];
  permissions: AgentPermission[];
  skills: string[];
  isReadOnly: boolean;
}

export interface ExplainResult {
  filePath: string;
  rule: ExplainedRule;
  skills: ExplainedSkill[];
  agents: ExplainedAgent[];
  matchedSkillCount: number;
  totalSkillCount: number;
  matchedAgentCount: number;
  totalAgentCount: number;
  matchedTokens: number;
  totalWorkspaceTokens: number;
  savedTokens: number;
  savingsPercent: number;
}

const REGEX_META_CHARS = /[.+^$()|[\]{}\\]/;

function escapeRegexChar(char: string): string {
  return REGEX_META_CHARS.test(char) ? `\\${char}` : char;
}

/**
 * Normalizes a file path to POSIX separators, collapsing repeated slashes and
 * removing leading `./` segments and trailing slashes.
 */
export function normalizePosixPath(filePath: string): string {
  let normalized = filePath.trim().replace(/\\/g, "/").replace(/\/+/g, "/");
  while (normalized.startsWith("./")) {
    normalized = normalized.slice(2);
  }
  if (normalized.length > 0 && normalized.endsWith("/")) {
    normalized = normalized.replace(/\/+$/, "");
  }
  return normalized;
}

function findMatchingBrace(input: string, openIndex: number): number {
  let depth = 0;
  for (let i = openIndex; i < input.length; i += 1) {
    const ch = input[i];
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
  }
  return -1;
}

function splitTopLevelBraceAlternatives(content: string): string[] {
  const parts: string[] = [];
  let current = "";
  let depth = 0;

  for (let i = 0; i < content.length; i += 1) {
    const ch = content[i];
    if (ch === "\\" && i + 1 < content.length) {
      current += ch + content[i + 1];
      i += 1;
      continue;
    }
    if (ch === "{") {
      depth += 1;
      current += ch;
    } else if (ch === "}") {
      if (depth > 0) {
        depth -= 1;
      }
      current += ch;
    } else if (ch === "," && depth === 0) {
      parts.push(current);
      current = "";
    } else {
      current += ch;
    }
  }

  parts.push(current);
  return parts;
}

function parseCharacterClass(
  pattern: string,
  openIndex: number,
): { regex: string; nextIndex: number } | null {
  let i = openIndex + 1;
  if (i >= pattern.length) {
    return null;
  }

  const negated = pattern[i] === "!" || pattern[i] === "^";
  if (negated) {
    i += 1;
  }

  const contentStart = i;
  if (i < pattern.length && pattern[i] === "]") {
    i += 1;
  }

  while (i < pattern.length) {
    const ch = pattern[i];
    if (ch === "\\" && i + 1 < pattern.length) {
      i += 2;
      continue;
    }
    if (ch === "]") {
      const rawContent = pattern.slice(contentStart, i);
      const escapedContent = rawContent.replace(/\//g, "\\/");
      const regex = negated ? `[^/${escapedContent}]` : `(?!\\/)[${escapedContent}]`;
      return { regex, nextIndex: i + 1 };
    }
    i += 1;
  }

  return null;
}

function globToRegexSource(pattern: string): string {
  let result = "";
  let i = 0;

  while (i < pattern.length) {
    const ch = pattern[i];

    if (ch === "\\") {
      if (i + 1 < pattern.length) {
        result += escapeRegexChar(pattern[i + 1]);
        i += 2;
      } else {
        result += "\\\\";
        i += 1;
      }
      continue;
    }

    if (ch === "*") {
      let starEnd = i;
      while (starEnd < pattern.length && pattern[starEnd] === "*") {
        starEnd += 1;
      }
      const isGlobstar = starEnd - i >= 2;
      if (isGlobstar) {
        const atSegmentStart = i === 0 || pattern[i - 1] === "/";
        const followedBySlash = pattern[starEnd] === "/";
        if (atSegmentStart && followedBySlash) {
          result += "(?:.*/)?";
          i = starEnd + 1;
        } else {
          result += ".*";
          i = starEnd;
        }
      } else {
        result += "[^/]*";
        i = starEnd;
      }
      continue;
    }

    if (ch === "?") {
      result += "[^/]";
      i += 1;
      continue;
    }

    if (ch === "{") {
      const closeIndex = findMatchingBrace(pattern, i);
      if (closeIndex !== -1) {
        const inner = pattern.slice(i + 1, closeIndex);
        const alternatives = splitTopLevelBraceAlternatives(inner).map((part) =>
          globToRegexSource(part),
        );
        result += `(?:${alternatives.join("|")})`;
        i = closeIndex + 1;
        continue;
      }
    }

    if (ch === "[") {
      const parsedClass = parseCharacterClass(pattern, i);
      if (parsedClass !== null) {
        result += parsedClass.regex;
        i = parsedClass.nextIndex;
        continue;
      }
    }

    result += escapeRegexChar(ch);
    i += 1;
  }

  return result;
}

/**
 * Matches a file path against a strict case-sensitive POSIX glob pattern.
 * Supports `**`, `*`, `?`, `{a,b}` brace lists, and `[a-z]` character classes.
 * A pattern ending with `/` matches all files underneath that directory.
 */
export function matchesGlob(filePath: string, pattern: string): boolean {
  const normalizedTarget = normalizePosixPath(filePath).replace(/^\/+/, "");
  if (normalizedTarget.length === 0) {
    return false;
  }

  let normalizedPattern = pattern.trim().replace(/\\/g, "/").replace(/\/+/g, "/");
  while (normalizedPattern.startsWith("./")) {
    normalizedPattern = normalizedPattern.slice(2);
  }
  normalizedPattern = normalizedPattern.replace(/^\/+/, "");

  if (normalizedPattern.length === 0) {
    return false;
  }

  if (normalizedPattern.endsWith("/")) {
    normalizedPattern = `${normalizedPattern}**`;
  }

  const regex = new RegExp(`^${globToRegexSource(normalizedPattern)}$`);
  return regex.test(normalizedTarget);
}

function matchesAgentFocus(
  normalizedPath: string,
  segmentsLower: string[],
  focusItem: string,
  matchedSkillTags: Set<string>,
): boolean {
  const trimmed = focusItem.trim();
  if (trimmed.length === 0) {
    return false;
  }

  if (matchesGlob(normalizedPath, trimmed)) {
    return true;
  }

  if (!trimmed.includes("/") && !trimmed.includes("*")) {
    const keyword = trimmed.toLowerCase();
    if (segmentsLower.includes(keyword) || matchedSkillTags.has(keyword)) {
      return true;
    }
  }

  return false;
}

function isReadOnlyPermissions(permissions: AgentPermission[]): boolean {
  return !permissions.some(
    (permission) => permission === "write" || permission === "execute" || permission === "git",
  );
}

/**
 * Inspects which rules, skills, agents, and estimated tokens apply when an
 * AI IDE works on the provided file path within a loaded workspace.
 */
export function explainFileContext(workspace: LoadedWorkspace, filePath: string): ExplainResult {
  const normalizedPath = normalizePosixPath(filePath);
  const segmentsLower = normalizedPath
    .replace(/^\/+/, "")
    .split("/")
    .filter((segment) => segment.length > 0)
    .map((segment) => segment.toLowerCase());

  const ruleFrontmatter = workspace.rules.frontmatter;
  const allGlobs = [...ruleFrontmatter.globs];
  const matchedGlobs = allGlobs.filter((glob) => matchesGlob(normalizedPath, glob));
  const ruleMatched = ruleFrontmatter.alwaysApply || matchedGlobs.length > 0;
  const ruleTokens = estimateTokens(workspace.rules.content);

  let ruleReason: string;
  if (ruleFrontmatter.alwaysApply && matchedGlobs.length > 0) {
    ruleReason = `alwaysApply is true (also matched ${matchedGlobs.join(", ")})`;
  } else if (ruleFrontmatter.alwaysApply) {
    ruleReason = "alwaysApply is true";
  } else if (matchedGlobs.length > 0) {
    ruleReason = `Matched glob(s): ${matchedGlobs.join(", ")}`;
  } else {
    ruleReason = "alwaysApply is false and no globs matched";
  }

  const rule: ExplainedRule = {
    id: ruleFrontmatter.id,
    title: ruleFrontmatter.title,
    matched: ruleMatched,
    alwaysApply: ruleFrontmatter.alwaysApply,
    matchedGlobs,
    allGlobs,
    tokens: ruleTokens,
    reason: ruleReason,
  };

  const matchedSkillTags = new Set<string>();
  const skills: ExplainedSkill[] = workspace.skills.map((skill) => {
    const appliesTo = [...skill.frontmatter.appliesTo];
    const matchedPatterns = appliesTo.filter((pattern) => matchesGlob(normalizedPath, pattern));
    const matched = matchedPatterns.length > 0;
    const tokens = estimateTokens(skill.content);

    if (matched) {
      for (const tag of skill.frontmatter.tags) {
        matchedSkillTags.add(tag.toLowerCase());
      }
    }

    return {
      name: skill.frontmatter.name,
      version: skill.frontmatter.version,
      matched,
      matchedPatterns,
      appliesTo,
      permissions: [...skill.frontmatter.permissions],
      triggers: [...skill.frontmatter.triggers],
      tokens,
      reason: matched
        ? `Matched pattern(s): ${matchedPatterns.join(", ")}`
        : "No appliesTo patterns matched",
    };
  });

  const agents: ExplainedAgent[] = workspace.config.agents.map((agent) => {
    const focus = [...agent.focus];
    const matchedFocus = focus.filter((item) =>
      matchesAgentFocus(normalizedPath, segmentsLower, item, matchedSkillTags),
    );
    const permissions = [...agent.permissions];

    return {
      id: agent.id,
      name: agent.name,
      matched: matchedFocus.length > 0,
      matchedFocus,
      focus,
      permissions,
      skills: [...agent.skills],
      isReadOnly: isReadOnlyPermissions(permissions),
    };
  });

  const matchedSkillCount = skills.filter((skill) => skill.matched).length;
  const matchedAgentCount = agents.filter((agent) => agent.matched).length;

  const matchedTokens =
    (rule.matched ? rule.tokens : 0) +
    skills.reduce((sum, skill) => sum + (skill.matched ? skill.tokens : 0), 0);
  const totalWorkspaceTokens = rule.tokens + skills.reduce((sum, skill) => sum + skill.tokens, 0);
  const savedTokens = Math.max(0, totalWorkspaceTokens - matchedTokens);
  const savingsPercent =
    totalWorkspaceTokens > 0 ? Math.round((savedTokens / totalWorkspaceTokens) * 1000) / 10 : 0;

  return {
    filePath: normalizedPath,
    rule,
    skills,
    agents,
    matchedSkillCount,
    totalSkillCount: skills.length,
    matchedAgentCount,
    totalAgentCount: agents.length,
    matchedTokens,
    totalWorkspaceTokens,
    savedTokens,
    savingsPercent,
  };
}
