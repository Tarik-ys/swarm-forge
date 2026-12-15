import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { z } from "zod";

export const IDE_TARGETS = [
  "antigravity",
  "cursor",
  "windsurf",
  "copilot",
  "claude",
  "agents-md",
  "gemini",
  "cline",
] as const;
export type IdeTarget = (typeof IDE_TARGETS)[number];

export const AGENT_PERMISSIONS = ["read", "write", "execute", "network", "git"] as const;
export type AgentPermission = (typeof AGENT_PERMISSIONS)[number];

export const IdeTargetSchema = z.enum(IDE_TARGETS);
export const AgentPermissionSchema = z.enum(AGENT_PERMISSIONS);

export const TokenBudgetConfigSchema = z.object({
  maxTokensPerTarget: z.number().int().positive().default(4000),
  warnThresholdPercent: z.number().min(1).max(100).default(80),
  targetLimits: z
    .object({
      antigravity: z.number().int().positive().optional(),
      cursor: z.number().int().positive().optional(),
      windsurf: z.number().int().positive().optional(),
      copilot: z.number().int().positive().optional(),
      claude: z.number().int().positive().optional(),
      "agents-md": z.number().int().positive().optional(),
      gemini: z.number().int().positive().optional(),
      cline: z.number().int().positive().optional(),
    })
    .optional(),
});
export type TokenBudgetConfig = z.infer<typeof TokenBudgetConfigSchema>;

export const AgentRoleSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/, "Agent id must be lowercase kebab-case"),
  name: z.string().min(1, "Agent name is required"),
  description: z.string().min(1, "Agent description is required"),
  permissions: z.array(AgentPermissionSchema).min(1, "At least one permission is required"),
  skills: z.array(z.string().min(1)).default([]),
  focus: z.array(z.string().min(1)).default([]),
});

export const SwarmConfigSchema = z.object({
  version: z.string().default("1.0"),
  project: z.object({
    name: z.string().min(1, "Project name is required"),
    language: z.string().min(1, "Project language is required"),
    framework: z.string().optional(),
    description: z.string().optional(),
  }),
  rulesFile: z.string().default("rules.md"),
  skillsDir: z.string().default("skills"),
  targets: z.array(IdeTargetSchema).min(1, "At least one IDE target is required"),
  skills: z.array(z.string().min(1)).default([]),
  agents: z.array(AgentRoleSchema).default([]),
  registry: z
    .object({
      remoteBaseUrl: z.string().url("remoteBaseUrl must be a valid URL").optional(),
    })
    .optional(),
  budget: TokenBudgetConfigSchema.optional(),
});

export const RuleFrontmatterSchema = z.object({
  id: z.string().min(1).default("project-rules"),
  title: z.string().min(1, "Rule title is required"),
  version: z.string().default("1.0.0"),
  description: z.string().min(1, "Rule description is required"),
  globs: z.array(z.string().min(1)).default(["**/*"]),
  alwaysApply: z.boolean().default(true),
  tags: z.array(z.string().min(1)).default([]),
  permissions: z.array(AgentPermissionSchema).optional(),
});

export const RuleSectionSchema = z.object({
  heading: z.string().min(1),
  level: z.number().int().min(1).max(6),
  body: z.string(),
});

export const RuleDocumentSchema = z.object({
  frontmatter: RuleFrontmatterSchema,
  content: z.string().min(1, "Rules content cannot be empty"),
  sections: z.array(RuleSectionSchema),
  sourcePath: z.string().optional(),
});

export const SkillFrontmatterSchema = z.object({
  name: z.string().regex(/^[a-z0-9-]+$/, "Skill name must be lowercase kebab-case"),
  version: z.string().regex(/^\d+\.\d+\.\d+$/, "Skill version must follow semver (x.y.z)"),
  description: z.string().min(10, "Skill description must be at least 10 characters"),
  author: z.string().min(1, "Skill author is required"),
  tags: z.array(z.string().min(1)).min(1, "At least one tag is required"),
  appliesTo: z.array(z.string().min(1)).default(["**/*"]),
  permissions: z.array(AgentPermissionSchema).min(1, "At least one permission is required"),
  triggers: z.array(z.string().min(1)).default([]),
});

export const SkillDocumentSchema = z.object({
  frontmatter: SkillFrontmatterSchema,
  content: z.string().min(50, "Skill content must be at least 50 characters"),
  sourcePath: z.string().optional(),
});

export const PresetSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/, "Preset id must be lowercase kebab-case"),
  name: z.string().min(1, "Preset name is required"),
  description: z.string().min(10, "Preset description must be at least 10 characters"),
  language: z.string().min(1, "Preset language is required"),
  framework: z.string().optional(),
  targets: z.array(IdeTargetSchema).min(1, "At least one IDE target is required"),
  skills: z.array(z.string().min(1)).default([]),
  rulesBody: z.string().min(50, "Preset rulesBody must be at least 50 characters"),
  tags: z.array(z.string().min(1)).min(1, "At least one tag is required"),
  budget: TokenBudgetConfigSchema.optional(),
});

export const RegistrySkillEntrySchema = z.object({
  name: z.string().regex(/^[a-z0-9-]+$/, "Skill name must be lowercase kebab-case"),
  version: z.string().regex(/^\d+\.\d+\.\d+$/, "Skill version must follow semver (x.y.z)"),
  description: z.string().min(10, "Skill description must be at least 10 characters"),
  author: z.string().min(1, "Skill author is required"),
  tags: z.array(z.string().min(1)).min(1, "At least one tag is required"),
  file: z.string().min(1, "Skill file path is required"),
  permissions: z.array(AgentPermissionSchema).min(1, "At least one permission is required"),
});

export const RegistryPresetEntrySchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/, "Preset id must be lowercase kebab-case"),
  name: z.string().min(1, "Preset name is required"),
  description: z.string().min(10, "Preset description must be at least 10 characters"),
  language: z.string().min(1, "Preset language is required"),
  framework: z.string().optional(),
  file: z.string().min(1, "Preset file path is required"),
  skills: z.array(z.string().min(1)).default([]),
});

export const RegistryIndexSchema = z.object({
  schemaVersion: z.string().default("1.0"),
  updatedAt: z.string().min(1, "updatedAt is required"),
  skills: z.array(RegistrySkillEntrySchema).min(1, "Registry must contain at least one skill"),
  presets: z.array(RegistryPresetEntrySchema).default([]),
});

export type AgentRole = z.infer<typeof AgentRoleSchema>;
export type SwarmConfig = z.infer<typeof SwarmConfigSchema>;
export type RuleFrontmatter = z.infer<typeof RuleFrontmatterSchema>;
export type RuleSection = z.infer<typeof RuleSectionSchema>;
export type RuleDocument = z.infer<typeof RuleDocumentSchema>;
export type SkillFrontmatter = z.infer<typeof SkillFrontmatterSchema>;
export type SkillDocument = z.infer<typeof SkillDocumentSchema>;
export type Preset = z.infer<typeof PresetSchema>;
export type RegistrySkillEntry = z.infer<typeof RegistrySkillEntrySchema>;
export type RegistryPresetEntry = z.infer<typeof RegistryPresetEntrySchema>;
export type RegistryIndex = z.infer<typeof RegistryIndexSchema>;

export function formatZodError(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join(".") : "<root>";
      return `- ${path}: ${issue.message}`;
    })
    .join("\n");
}

export function parseSwarmConfig(rawYaml: string): SwarmConfig {
  let parsed: unknown;
  try {
    parsed = parseYaml(rawYaml);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid YAML syntax in swarm.config.yaml: ${message}`);
  }

  if (
    parsed === null ||
    parsed === undefined ||
    typeof parsed !== "object" ||
    Array.isArray(parsed)
  ) {
    throw new Error("Invalid swarm.config.yaml: root value must be a YAML mapping/object.");
  }

  const result = SwarmConfigSchema.safeParse(parsed);
  if (!result.success) {
    throw new Error(`Invalid swarm.config.yaml configuration:\n${formatZodError(result.error)}`);
  }

  return result.data;
}

export function serializeSwarmConfig(config: SwarmConfig): string {
  const validated = SwarmConfigSchema.parse(config);
  return stringifyYaml(validated, {
    lineWidth: 100,
  });
}
