import { readFile } from "node:fs/promises";
import path from "node:path";
import { generateForTargets } from "../adapters/index.js";
import type { LoadedWorkspace } from "./parser.js";
import type { IdeTarget, RuleDocument, SkillDocument, SwarmConfig } from "./schema.js";
import { analyzeWorkspaceTokens } from "./tokens.js";

export type DiagnosticSeverity = "error" | "warning" | "info";

export interface ValidationDiagnostic {
  code: string;
  severity: DiagnosticSeverity;
  message: string;
  source: string;
  suggestion?: string;
}

export interface ValidationResult {
  valid: boolean;
  diagnostics: ValidationDiagnostic[];
  errors: ValidationDiagnostic[];
  warnings: ValidationDiagnostic[];
  infos: ValidationDiagnostic[];
}

export interface DriftItem {
  target: IdeTarget;
  relativePath: string;
  status: "missing" | "outdated" | "synced";
}

export interface DriftReport {
  inSync: boolean;
  items: DriftItem[];
}

interface DirectiveHit {
  category: string;
  stance: string;
  source: string;
  line: number;
  excerpt: string;
}

interface DirectivePattern {
  category: string;
  stance: string | ((match: RegExpExecArray) => string);
  pattern: RegExp;
  respectNegation: boolean;
}

const NEGATION_PREFIX_PATTERN =
  /(?:^|[\s;,(])(?:never|not|don't|do\s+not|avoid|stop|forbid|ban|prohibit|disallow)\s+$/i;

const DIRECTIVE_PATTERNS: DirectivePattern[] = [
  // Indentation: tabs vs spaces
  {
    category: "indentation",
    stance: "tabs",
    pattern: /\b(?:use|prefer|indent\s+with|always\s+use|enforce|require)\s+tabs\b/gi,
    respectNegation: true,
  },
  {
    category: "indentation",
    stance: "tabs",
    pattern: /\b(?:indent\s+with\s+tab|tab[\s-]based\s+indentation|tab\s+indentation)\b/gi,
    respectNegation: true,
  },
  {
    category: "indentation",
    stance: "tabs",
    pattern: /\bindent(?:ation)?\s*[:=]\s*tabs?\b/gi,
    respectNegation: false,
  },
  {
    category: "indentation",
    stance: "spaces",
    pattern:
      /\b(?:never|do\s+not|don't|avoid|forbid|ban|prohibit|disallow)\s+(?:use|using|indent\s+with|indenting\s+with)\s+tabs\b/gi,
    respectNegation: false,
  },
  {
    category: "indentation",
    stance: "spaces",
    pattern: /\b(?:use|prefer|indent\s+with|always\s+use|enforce|require)\s+(?:\d+\s+)?spaces\b/gi,
    respectNegation: true,
  },
  {
    category: "indentation",
    stance: "spaces",
    pattern: /\b(?:space[\s-]based\s+indentation|space\s+indentation)\b/gi,
    respectNegation: true,
  },
  {
    category: "indentation",
    stance: "spaces",
    pattern: /\bindent(?:ation)?\s*[:=]\s*(?:\d+\s+)?spaces?\b/gi,
    respectNegation: false,
  },
  {
    category: "indentation",
    stance: "tabs",
    pattern:
      /\b(?:never|do\s+not|don't|avoid|forbid|ban|prohibit|disallow)\s+(?:use|using|indent\s+with|indenting\s+with)\s+(?:\d+\s+)?spaces\b/gi,
    respectNegation: false,
  },

  // Quote style: single vs double
  {
    category: "quotes",
    stance: "single-quotes",
    pattern: /\b(?:use|prefer|always\s+use|enforce|require)\s+single[\s-]quotes?\b/gi,
    respectNegation: true,
  },
  {
    category: "quotes",
    stance: "single-quotes",
    pattern: /\bsingle[\s-]quotes?\s+(?:only|always|required)\b/gi,
    respectNegation: true,
  },
  {
    category: "quotes",
    stance: "single-quotes",
    pattern: /\bquotes?\s*[:=]\s*single\b/gi,
    respectNegation: false,
  },
  {
    category: "quotes",
    stance: "double-quotes",
    pattern: /\b(?:use|prefer|always\s+use|enforce|require)\s+double[\s-]quotes?\b/gi,
    respectNegation: true,
  },
  {
    category: "quotes",
    stance: "double-quotes",
    pattern: /\bdouble[\s-]quotes?\s+(?:only|always|required)\b/gi,
    respectNegation: true,
  },
  {
    category: "quotes",
    stance: "double-quotes",
    pattern: /\bquotes?\s*[:=]\s*double\b/gi,
    respectNegation: false,
  },

  // Semicolons: required vs omitted
  {
    category: "semicolons",
    stance: "require-semicolons",
    pattern: /\b(?:use|prefer|always\s+use|enforce|require|include)\s+semicolons?\b/gi,
    respectNegation: true,
  },
  {
    category: "semicolons",
    stance: "require-semicolons",
    pattern: /\bsemicolons?\s+(?:always|required|enabled|mandatory)\b/gi,
    respectNegation: true,
  },
  {
    category: "semicolons",
    stance: "require-semicolons",
    pattern: /\bsemicolons?\s*[:=]\s*(?:true|always|required)\b/gi,
    respectNegation: false,
  },
  {
    category: "semicolons",
    stance: "no-semicolons",
    pattern:
      /\b(?:no|omit|avoid|never\s+use|do\s+not\s+use|don't\s+use|disallow|forbid|ban|prohibit|without)\s+semicolons?\b/gi,
    respectNegation: false,
  },
  {
    category: "semicolons",
    stance: "no-semicolons",
    pattern: /\bsemicolons?\s+(?:omitted|forbidden|prohibited|disallowed|disabled|off)\b/gi,
    respectNegation: false,
  },
  {
    category: "semicolons",
    stance: "no-semicolons",
    pattern: /\bsemicolons?\s*[:=]\s*(?:false|never|none|off)\b/gi,
    respectNegation: false,
  },
  {
    category: "semicolons",
    stance: "no-semicolons",
    pattern: /\bsemicolon-free\b/gi,
    respectNegation: false,
  },

  // Module system: ESM vs CommonJS
  {
    category: "module-system",
    stance: "esm",
    pattern:
      /\b(?:use|prefer|always\s+use|enforce|require|target)\s+(?:esm|es\s+modules?|ecmascript\s+modules?)\b/gi,
    respectNegation: true,
  },
  {
    category: "module-system",
    stance: "esm",
    pattern: /\b(?:esm|es\s+modules?)\s+(?:only|exclusively)\b/gi,
    respectNegation: true,
  },
  {
    category: "module-system",
    stance: "esm",
    pattern: /\bmodule(?:\s+system)?\s*[:=]\s*(?:esm|esnext|nodenext)\b/gi,
    respectNegation: false,
  },
  {
    category: "module-system",
    stance: "commonjs",
    pattern: /\b(?:use|prefer|always\s+use|enforce|require|target)\s+(?:cjs|commonjs)\b/gi,
    respectNegation: true,
  },
  {
    category: "module-system",
    stance: "commonjs",
    pattern: /\b(?:cjs|commonjs)\s+(?:only|exclusively)\b/gi,
    respectNegation: true,
  },
  {
    category: "module-system",
    stance: "commonjs",
    pattern: /\bmodule(?:\s+system)?\s*[:=]\s*(?:cjs|commonjs)\b/gi,
    respectNegation: false,
  },

  // Package managers: npm vs pnpm vs yarn vs bun
  {
    category: "package-manager",
    stance: (m) => m[1].toLowerCase(),
    pattern:
      /\b(?:always\s+use|must\s+use|only\s+use|use\s+only|exclusively\s+use|prefer|mandate|require|standardize\s+on)\s+(npm|pnpm|yarn|bun)\b/gi,
    respectNegation: true,
  },
  {
    category: "package-manager",
    stance: (m) => m[1].toLowerCase(),
    pattern:
      /\buse\s+(npm|pnpm|yarn|bun)(?!\s+(?:run|test|exec|ci|install|i|add|remove|uninstall|update|audit|publish|pack|link|scripts?|commands?|x)\b)\b/gi,
    respectNegation: true,
  },
  {
    category: "package-manager",
    stance: (m) => m[1].toLowerCase(),
    pattern: /\b(npm|pnpm|yarn|bun)\s+(?:only|exclusively|is\s+required|must\s+be\s+used)\b/gi,
    respectNegation: true,
  },
  {
    category: "package-manager",
    stance: (m) => m[1].toLowerCase(),
    pattern: /\bpackage\s+manager\s*[:=]\s*(npm|pnpm|yarn|bun)\b/gi,
    respectNegation: false,
  },

  // TypeScript `any` policy: forbid vs allow
  {
    category: "typescript-any",
    stance: "forbid-any",
    pattern:
      /\b(?:forbid|ban|prohibit|disallow|never\s+use|do\s+not\s+use|don't\s+use|avoid|never\s+allow|do\s+not\s+allow|don't\s+allow|no)\s+(?:explicit\s+|the\s+)?(?:`any`|\bany\b(?:\s+(?:type|types|annotation|annotations))?(?=\s*(?:in\s+(?:typescript|ts|code)\b|[,.;:!?)]|$)))/gi,
    respectNegation: false,
  },
  {
    category: "typescript-any",
    stance: "forbid-any",
    pattern: /\bno-explicit-any\b/gi,
    respectNegation: false,
  },
  {
    category: "typescript-any",
    stance: "forbid-any",
    pattern:
      /\b(?:`any`|\bany\s+types?)\s+(?:is|are)\s+(?:forbidden|prohibited|banned|disallowed)\b/gi,
    respectNegation: false,
  },
  {
    category: "typescript-any",
    stance: "allow-any",
    pattern:
      /\b(?:allow|permit|enable|use)\s+(?:explicit\s+|the\s+)?(?:`any`|\bany\b(?:\s+(?:type|types|annotation|annotations))?(?=\s*(?:in\s+(?:typescript|ts|code)\b|[,.;:!?)]|$)))/gi,
    respectNegation: true,
  },
  {
    category: "typescript-any",
    stance: "allow-any",
    pattern: /\b(?:`any`|\bany\s+types?)\s+(?:is|are)\s+(?:allowed|permitted|acceptable)\b/gi,
    respectNegation: true,
  },

  // Git force push policy: forbid vs allow
  {
    category: "git-force-push",
    stance: "forbid-force-push",
    pattern:
      /\b(?:never|do\s+not|don't|forbid|ban|prohibit|disallow|avoid|never\s+allow|do\s+not\s+allow|don't\s+allow|no)\s+(?:git\s+)?(?:push\s+--force|force[\s-]push(?:ing)?)\b/gi,
    respectNegation: false,
  },
  {
    category: "git-force-push",
    stance: "forbid-force-push",
    pattern:
      /\b(?:git\s+)?(?:push\s+--force|force[\s-]push(?:ing)?)\s+(?:is|are)\s+(?:forbidden|prohibited|banned|disallowed)\b/gi,
    respectNegation: false,
  },
  {
    category: "git-force-push",
    stance: "allow-force-push",
    pattern:
      /\b(?:allow|permit|enable|encourage|use)\s+(?:git\s+)?(?:push\s+--force|force[\s-]push(?:ing)?)\b/gi,
    respectNegation: true,
  },
  {
    category: "git-force-push",
    stance: "allow-force-push",
    pattern:
      /\b(?:git\s+)?(?:push\s+--force|force[\s-]push(?:ing)?)\s+(?:is|are)\s+(?:allowed|permitted|encouraged|fine|ok|okay)\b/gi,
    respectNegation: true,
  },
];

const CATEGORY_LABELS: Record<string, string> = {
  indentation: "Indentation style",
  quotes: "Quote style",
  semicolons: "Semicolon usage",
  "module-system": "Module system",
  "package-manager": "Package manager",
  "typescript-any": "TypeScript `any` policy",
  "git-force-push": "Git force-push policy",
};

function stripFencedCodeLines(markdown: string): Array<{ lineNumber: number; text: string }> {
  const normalized = markdown.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const rawLines = normalized.split("\n");
  const result: Array<{ lineNumber: number; text: string }> = [];

  let activeFence: { char: "`" | "~"; length: number } | null = null;

  for (let idx = 0; idx < rawLines.length; idx += 1) {
    const line = rawLines[idx] ?? "";
    if (activeFence !== null) {
      const closePattern = new RegExp(`^ {0,3}${activeFence.char}{${activeFence.length},}[ \\t]*$`);
      if (closePattern.test(line)) {
        activeFence = null;
      }
      continue;
    }

    const backtickFence = /^ {0,3}(`{3,})([^`]*)$/.exec(line);
    if (backtickFence !== null) {
      activeFence = { char: "`", length: backtickFence[1].length };
      continue;
    }

    const tildeFence = /^ {0,3}(~{3,})(.*)$/.exec(line);
    if (tildeFence !== null) {
      activeFence = { char: "~", length: tildeFence[1].length };
      continue;
    }

    result.push({ lineNumber: idx + 1, text: line });
  }

  return result;
}

function scanDirectives(markdown: string, source: string): DirectiveHit[] {
  const hits: DirectiveHit[] = [];
  const lines = stripFencedCodeLines(markdown);

  for (const { lineNumber, text } of lines) {
    for (const rule of DIRECTIVE_PATTERNS) {
      rule.pattern.lastIndex = 0;
      let match = rule.pattern.exec(text);
      while (match !== null) {
        if (rule.respectNegation) {
          const prefixWindow = text.slice(Math.max(0, match.index - 24), match.index);
          if (NEGATION_PREFIX_PATTERN.test(prefixWindow)) {
            match = rule.pattern.exec(text);
            continue;
          }
        }

        const stance = typeof rule.stance === "function" ? rule.stance(match) : rule.stance;
        hits.push({
          category: rule.category,
          stance,
          source,
          line: lineNumber,
          excerpt: text.trim(),
        });
        match = rule.pattern.exec(text);
      }
    }
  }

  return hits;
}

function detectRuleConflicts(
  rules: RuleDocument,
  skills: SkillDocument[],
  rulesLabel: string,
): ValidationDiagnostic[] {
  const diagnostics: ValidationDiagnostic[] = [];
  const allHits: DirectiveHit[] = [
    ...scanDirectives(rules.content, rules.sourcePath ?? rulesLabel),
  ];

  for (const skill of skills) {
    allHits.push(
      ...scanDirectives(skill.content, skill.sourcePath ?? `skill:${skill.frontmatter.name}`),
    );
  }

  const hitsByCategory = new Map<string, Map<string, DirectiveHit>>();
  for (const hit of allHits) {
    let stanceMap = hitsByCategory.get(hit.category);
    if (!stanceMap) {
      stanceMap = new Map<string, DirectiveHit>();
      hitsByCategory.set(hit.category, stanceMap);
    }
    if (!stanceMap.has(hit.stance)) {
      stanceMap.set(hit.stance, hit);
    }
  }

  for (const [category, stanceMap] of hitsByCategory.entries()) {
    if (stanceMap.size > 1) {
      const entries = Array.from(stanceMap.values());
      const label = CATEGORY_LABELS[category] ?? category;
      const summary = entries
        .map((entry) => `'${entry.stance}' (${entry.source}:${entry.line})`)
        .join(" vs ");
      const uniqueSources = Array.from(new Set(entries.map((entry) => entry.source)));

      diagnostics.push({
        code: "RULE_CONFLICT",
        severity: "error",
        source: uniqueSources.join(", "),
        message: `${label} conflict detected: ${summary}.`,
        suggestion: `Align ${label.toLowerCase()} directives across rules and skills so only one convention is mandated.`,
      });
    }
  }

  return diagnostics;
}

function isReviewerOrAuditor(agentId: string, agentName: string): boolean {
  return /(?:^|[^a-z0-9])(?:review(?:er)?|audit(?:or)?|inspector)(?:[^a-z0-9]|$)/i.test(
    `${agentId} ${agentName}`,
  );
}

export function validateRulesAndConfig(input: {
  config: SwarmConfig;
  rules: RuleDocument;
  skills: SkillDocument[];
  missingSkills?: string[];
}): ValidationResult {
  const { config, rules, skills } = input;
  const loadedSkillNames = new Set(skills.map((skill) => skill.frontmatter.name));
  const effectiveMissingSkills =
    input.missingSkills !== undefined
      ? input.missingSkills
      : Array.from(new Set(config.skills)).filter((name) => !loadedSkillNames.has(name));
  const diagnostics: ValidationDiagnostic[] = [];

  diagnostics.push(...detectRuleConflicts(rules, skills, config.rulesFile));

  for (const missingSkill of effectiveMissingSkills) {
    diagnostics.push({
      code: "MISSING_SKILL_FILE",
      severity: "error",
      source: config.skillsDir,
      message: `Skill '${missingSkill}' is configured in swarm.config.yaml, but neither '${config.skillsDir}/${missingSkill}.md' nor '${config.skillsDir}/${missingSkill}/SKILL.md' exists.`,
      suggestion: `Run 'swarm-forge add ${missingSkill}' or create '${config.skillsDir}/${missingSkill}.md'.`,
    });
  }

  const seenSkillEntries = new Set<string>();
  for (const skillName of config.skills) {
    if (seenSkillEntries.has(skillName)) {
      diagnostics.push({
        code: "DUPLICATE_SKILL_ENTRY",
        severity: "warning",
        source: "swarm.config.yaml",
        message: `Duplicate skill entry '${skillName}' found in swarm.config.yaml.`,
        suggestion: `Remove the duplicate '${skillName}' entry from the skills list.`,
      });
    } else {
      seenSkillEntries.add(skillName);
    }
  }

  if (config.agents.length === 0) {
    diagnostics.push({
      code: "NO_AGENTS_DEFINED",
      severity: "warning",
      source: "swarm.config.yaml",
      message: "No swarm agent roles are defined in swarm.config.yaml.",
      suggestion: "Add agent roles under 'agents' to define clear permissions and ownership.",
    });
  }

  const seenAgentIds = new Set<string>();
  const configuredAndLoadedSkills = new Set<string>([...config.skills, ...loadedSkillNames]);
  const skillByName = new Map<string, SkillDocument>(
    skills.map((skill) => [skill.frontmatter.name, skill]),
  );

  for (const agent of config.agents) {
    if (seenAgentIds.has(agent.id)) {
      diagnostics.push({
        code: "DUPLICATE_AGENT_ID",
        severity: "error",
        source: "swarm.config.yaml",
        message: `Duplicate agent id '${agent.id}' in swarm.config.yaml.`,
        suggestion: "Ensure every agent role has a unique id.",
      });
    } else {
      seenAgentIds.add(agent.id);
    }

    if (isReviewerOrAuditor(agent.id, agent.name)) {
      const elevatedPermissions = agent.permissions.filter(
        (permission) => permission === "write" || permission === "git",
      );
      if (elevatedPermissions.length > 0) {
        diagnostics.push({
          code: "OVERPRIVILEGED_AGENT",
          severity: "warning",
          source: `agent:${agent.id}`,
          message: `Reviewer/auditor agent '${agent.id}' has elevated permissions (${elevatedPermissions.join(", ")}).`,
          suggestion: `Restrict '${agent.id}' to read-only or non-mutating permissions unless mutation is strictly intended.`,
        });
      }
    }

    for (const assignedSkill of agent.skills) {
      if (!configuredAndLoadedSkills.has(assignedSkill)) {
        diagnostics.push({
          code: "UNKNOWN_AGENT_SKILL",
          severity: "warning",
          source: `agent:${agent.id}`,
          message: `Agent '${agent.id}' references unknown or inactive skill '${assignedSkill}'.`,
          suggestion: `Add '${assignedSkill}' to swarm.config.yaml skills or remove it from agent '${agent.id}'.`,
        });
        continue;
      }

      const skillDoc = skillByName.get(assignedSkill);
      if (skillDoc) {
        const missingPermissions = skillDoc.frontmatter.permissions.filter(
          (required) => !agent.permissions.includes(required),
        );
        if (missingPermissions.length > 0) {
          diagnostics.push({
            code: "SKILL_PERMISSION_MISMATCH",
            severity: "warning",
            source: `agent:${agent.id}`,
            message: `Agent '${agent.id}' is assigned skill '${assignedSkill}' but lacks required permissions: ${missingPermissions.join(", ")}.`,
            suggestion: `Grant [${missingPermissions.join(", ")}] to '${agent.id}' or unassign skill '${assignedSkill}'.`,
          });
        }
      }
    }
  }

  if (!rules.frontmatter.permissions || rules.frontmatter.permissions.length === 0) {
    diagnostics.push({
      code: "MISSING_PERMISSIONS_METADATA",
      severity: "info",
      source: rules.sourcePath ?? config.rulesFile,
      message: "Rules frontmatter does not declare a 'permissions' list.",
      suggestion:
        "Add an explicit 'permissions' array to rules.md frontmatter for clearer governance.",
    });
  }

  if (config.budget !== undefined) {
    const tokenReport = analyzeWorkspaceTokens({ config, rules, skills });
    for (const targetReport of tokenReport.targets) {
      if (targetReport.status === "exceeded") {
        diagnostics.push({
          code: "TOKEN_BUDGET_EXCEEDED",
          severity: "warning",
          source: targetReport.target,
          message: `Target '${targetReport.target}' uses ~${targetReport.totalTokens} tokens, exceeding its budget of ${targetReport.budgetLimit} tokens (${targetReport.usagePercent}%).`,
          suggestion: `Trim rules or skill instructions, or increase 'budget.targetLimits.${targetReport.target}' / 'budget.maxTokensPerTarget' in swarm.config.yaml.`,
        });
      } else if (targetReport.status === "warning") {
        diagnostics.push({
          code: "TOKEN_BUDGET_WARNING",
          severity: "info",
          source: targetReport.target,
          message: `Target '${targetReport.target}' uses ~${targetReport.totalTokens} tokens (${targetReport.usagePercent}% of its ${targetReport.budgetLimit} token budget).`,
          suggestion: `Monitor context growth or adjust 'budget.warnThresholdPercent' / 'budget.targetLimits.${targetReport.target}' in swarm.config.yaml.`,
        });
      }
    }
  }

  const errors = diagnostics.filter((item) => item.severity === "error");
  const warnings = diagnostics.filter((item) => item.severity === "warning");
  const infos = diagnostics.filter((item) => item.severity === "info");

  return {
    valid: errors.length === 0,
    diagnostics,
    errors,
    warnings,
    infos,
  };
}

function isEnoentError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: string }).code === "ENOENT"
  );
}

export async function detectSyncDrift(workspace: LoadedWorkspace): Promise<DriftReport> {
  const expectedFiles = generateForTargets({
    config: workspace.config,
    rules: workspace.rules,
    skills: workspace.skills,
  });

  const items: DriftItem[] = [];

  for (const expected of expectedFiles) {
    const fullPath = path.join(workspace.rootDir, expected.relativePath);
    try {
      const existing = await readFile(fullPath, "utf8");
      items.push({
        target: expected.target,
        relativePath: expected.relativePath,
        status: existing === expected.content ? "synced" : "outdated",
      });
    } catch (err) {
      if (isEnoentError(err)) {
        items.push({
          target: expected.target,
          relativePath: expected.relativePath,
          status: "missing",
        });
      } else {
        throw err;
      }
    }
  }

  return {
    inSync: items.every((item) => item.status === "synced"),
    items,
  };
}

export async function validateWorkspace(workspace: LoadedWorkspace): Promise<{
  validation: ValidationResult;
  drift: DriftReport;
}> {
  const validation = validateRulesAndConfig({
    config: workspace.config,
    rules: workspace.rules,
    skills: workspace.skills,
    missingSkills: workspace.missingSkills,
  });
  const drift = await detectSyncDrift(workspace);

  return { validation, drift };
}
