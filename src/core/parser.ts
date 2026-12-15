import { readFile } from "node:fs/promises";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import {
  type RuleDocument,
  RuleDocumentSchema,
  RuleFrontmatterSchema,
  type RuleSection,
  type SkillDocument,
  SkillDocumentSchema,
  SkillFrontmatterSchema,
  type SwarmConfig,
  formatZodError,
  parseSwarmConfig,
} from "./schema.js";

export class ParseError extends Error {
  public readonly sourcePath?: string;

  constructor(message: string, sourcePath?: string) {
    super(sourcePath ? `${sourcePath}: ${message}` : message);
    this.name = "ParseError";
    this.sourcePath = sourcePath;
    Object.setPrototypeOf(this, ParseError.prototype);
  }
}

export interface LoadedWorkspace {
  rootDir: string;
  configPath: string;
  config: SwarmConfig;
  rules: RuleDocument;
  skills: SkillDocument[];
  missingSkills: string[];
}

function normalizeLineEndings(raw: string): string {
  return raw
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");
}

export function extractFrontmatter(raw: string): {
  data: Record<string, unknown>;
  content: string;
} {
  const normalized = normalizeLineEndings(raw);
  const lines = normalized.split("\n");

  if (lines.length === 0 || !/^---[ \t]*$/.test(lines[0] ?? "")) {
    throw new ParseError("Missing YAML frontmatter opening '---' delimiter on line 1.");
  }

  let endIndex = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (/^---[ \t]*$/.test(lines[i] ?? "")) {
      endIndex = i;
      break;
    }
  }

  if (endIndex === -1) {
    throw new ParseError("Missing YAML frontmatter closing '---' delimiter.");
  }

  const yamlSource = lines.slice(1, endIndex).join("\n");
  const content = lines
    .slice(endIndex + 1)
    .join("\n")
    .trim();

  let parsed: unknown = {};
  if (yamlSource.trim().length > 0) {
    try {
      parsed = parseYaml(yamlSource);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new ParseError(`Invalid YAML frontmatter syntax: ${message}`);
    }
  }

  if (parsed === null || parsed === undefined) {
    return { data: {}, content };
  }

  if (typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ParseError("YAML frontmatter must parse to a key-value object.");
  }

  return {
    data: parsed as Record<string, unknown>,
    content,
  };
}

export function extractMarkdownSections(markdown: string): RuleSection[] {
  const normalized = normalizeLineEndings(markdown);
  const lines = normalized.split("\n");
  const sections: RuleSection[] = [];

  let activeFence: { char: "`" | "~"; length: number } | null = null;
  let currentHeading: { heading: string; level: number; lines: string[] } | null = null;

  for (const line of lines) {
    if (activeFence !== null) {
      const closePattern = new RegExp(`^ {0,3}${activeFence.char}{${activeFence.length},}[ \\t]*$`);
      if (closePattern.test(line)) {
        activeFence = null;
      }
      if (currentHeading !== null) {
        currentHeading.lines.push(line);
      }
      continue;
    }

    const backtickFence = /^ {0,3}(`{3,})([^`]*)$/.exec(line);
    if (backtickFence !== null) {
      activeFence = { char: "`", length: backtickFence[1].length };
      if (currentHeading !== null) {
        currentHeading.lines.push(line);
      }
      continue;
    }

    const tildeFence = /^ {0,3}(~{3,})(.*)$/.exec(line);
    if (tildeFence !== null) {
      activeFence = { char: "~", length: tildeFence[1].length };
      if (currentHeading !== null) {
        currentHeading.lines.push(line);
      }
      continue;
    }

    const headingMatch = /^ {0,3}(#{1,6})[ \t]+(.+?)(?:[ \t]+#+[ \t]*)?$/.exec(line);
    if (headingMatch !== null) {
      const level = headingMatch[1].length;
      const heading = headingMatch[2].trim();
      if (heading.length > 0) {
        if (currentHeading !== null) {
          sections.push({
            heading: currentHeading.heading,
            level: currentHeading.level,
            body: currentHeading.lines.join("\n").trim(),
          });
        }
        currentHeading = {
          heading,
          level,
          lines: [],
        };
        continue;
      }
    }

    if (currentHeading !== null) {
      currentHeading.lines.push(line);
    }
  }

  if (currentHeading !== null) {
    sections.push({
      heading: currentHeading.heading,
      level: currentHeading.level,
      body: currentHeading.lines.join("\n").trim(),
    });
  }

  return sections;
}

export function parseRulesFile(raw: string, sourcePath?: string): RuleDocument {
  let extracted: { data: Record<string, unknown>; content: string };
  try {
    extracted = extractFrontmatter(raw);
  } catch (err) {
    if (err instanceof ParseError) {
      throw new ParseError(err.message, sourcePath);
    }
    throw new ParseError(err instanceof Error ? err.message : String(err), sourcePath);
  }

  const frontmatterResult = RuleFrontmatterSchema.safeParse(extracted.data);
  if (!frontmatterResult.success) {
    throw new ParseError(
      `Invalid rule frontmatter:\n${formatZodError(frontmatterResult.error)}`,
      sourcePath,
    );
  }

  const sections = extractMarkdownSections(extracted.content);
  const docResult = RuleDocumentSchema.safeParse({
    frontmatter: frontmatterResult.data,
    content: extracted.content,
    sections,
    sourcePath,
  });

  if (!docResult.success) {
    throw new ParseError(`Invalid rule document:\n${formatZodError(docResult.error)}`, sourcePath);
  }

  return docResult.data;
}

export function parseSkillFile(raw: string, sourcePath?: string): SkillDocument {
  let extracted: { data: Record<string, unknown>; content: string };
  try {
    extracted = extractFrontmatter(raw);
  } catch (err) {
    if (err instanceof ParseError) {
      throw new ParseError(err.message, sourcePath);
    }
    throw new ParseError(err instanceof Error ? err.message : String(err), sourcePath);
  }

  const frontmatterResult = SkillFrontmatterSchema.safeParse(extracted.data);
  if (!frontmatterResult.success) {
    throw new ParseError(
      `Invalid skill frontmatter:\n${formatZodError(frontmatterResult.error)}`,
      sourcePath,
    );
  }

  const docResult = SkillDocumentSchema.safeParse({
    frontmatter: frontmatterResult.data,
    content: extracted.content,
    sourcePath,
  });

  if (!docResult.success) {
    throw new ParseError(`Invalid skill document:\n${formatZodError(docResult.error)}`, sourcePath);
  }

  return docResult.data;
}

function isEnoentError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: string }).code === "ENOENT"
  );
}

async function readSkillCandidate(
  skillsDir: string,
  skillName: string,
): Promise<{ raw: string; filePath: string } | null> {
  const candidates = [
    path.join(skillsDir, `${skillName}.md`),
    path.join(skillsDir, skillName, "SKILL.md"),
  ];

  for (const candidate of candidates) {
    try {
      const raw = await readFile(candidate, "utf8");
      return { raw, filePath: candidate };
    } catch (err) {
      if (isEnoentError(err)) {
        continue;
      }
      throw err;
    }
  }

  return null;
}

export async function loadWorkspace(rootDir: string): Promise<LoadedWorkspace> {
  const resolvedRoot = path.resolve(rootDir);
  const configPath = path.join(resolvedRoot, "swarm.config.yaml");

  let rawConfig: string;
  try {
    rawConfig = await readFile(configPath, "utf8");
  } catch (err) {
    if (isEnoentError(err)) {
      throw new ParseError("Configuration file 'swarm.config.yaml' not found.", configPath);
    }
    throw err;
  }

  let config: SwarmConfig;
  try {
    config = parseSwarmConfig(rawConfig);
  } catch (err) {
    throw new ParseError(err instanceof Error ? err.message : String(err), configPath);
  }

  const rulesPath = path.resolve(resolvedRoot, config.rulesFile);
  let rawRules: string;
  try {
    rawRules = await readFile(rulesPath, "utf8");
  } catch (err) {
    if (isEnoentError(err)) {
      throw new ParseError(`Rules file '${config.rulesFile}' not found.`, rulesPath);
    }
    throw err;
  }

  const rules = parseRulesFile(rawRules, rulesPath);

  const skillsDir = path.resolve(resolvedRoot, config.skillsDir);
  const skills: SkillDocument[] = [];
  const missingSkills: string[] = [];
  const seenSkills = new Set<string>();

  for (const skillName of config.skills) {
    if (seenSkills.has(skillName)) {
      continue;
    }
    seenSkills.add(skillName);

    const loaded = await readSkillCandidate(skillsDir, skillName);
    if (loaded === null) {
      missingSkills.push(skillName);
      continue;
    }

    const parsedSkill = parseSkillFile(loaded.raw, loaded.filePath);
    skills.push(parsedSkill);
  }

  return {
    rootDir: resolvedRoot,
    configPath,
    config,
    rules,
    skills,
    missingSkills,
  };
}
