import path from "node:path";
import { stringify as stringifyYaml } from "yaml";
import type { IdeTarget } from "../core/schema.js";
import {
  type AdapterContext,
  GENERATED_HEADER,
  type GeneratedFile,
  type IdeAdapter,
  renderAgentsSection,
  renderProjectMetadataSection,
  renderSkillSummaryLine,
} from "./base.js";

function normalizeRelativePath(filePath: string): string {
  return path.posix.normalize(filePath.replace(/\\/g, "/")).replace(/^\.\//, "");
}

export class AntigravityAdapter implements IdeAdapter {
  public readonly target: IdeTarget = "antigravity";
  public readonly displayName = "Google Antigravity";

  public generate(ctx: AdapterContext): GeneratedFile[] {
    const files: GeneratedFile[] = [];

    const rulesParts: string[] = [
      GENERATED_HEADER,
      "",
      `# ${ctx.config.project.name} — Antigravity Workspace Rules`,
      "",
      renderProjectMetadataSection(ctx.config),
      "",
      `## ${ctx.rules.frontmatter.title}`,
      "",
      ctx.rules.content.trim(),
    ];

    const agentsSection = renderAgentsSection(ctx.config);
    if (agentsSection.length > 0) {
      rulesParts.push("", agentsSection);
    }

    if (ctx.skills.length > 0) {
      rulesParts.push("", "## Active Skills", "");
      for (const skill of ctx.skills) {
        rulesParts.push(
          `${renderSkillSummaryLine(skill)} -> \`.antigravity/skills/${skill.frontmatter.name}/SKILL.md\``,
        );
      }
    }

    files.push({
      target: this.target,
      relativePath: ".antigravity/rules.md",
      content: `${rulesParts.join("\n").trimEnd()}\n`,
    });

    for (const skill of ctx.skills) {
      const fm = skill.frontmatter;
      const frontmatterYaml = stringifyYaml({
        name: fm.name,
        version: fm.version,
        description: fm.description,
        author: fm.author,
        tags: fm.tags,
        appliesTo: fm.appliesTo,
        permissions: fm.permissions,
        triggers: fm.triggers,
      }).trimEnd();

      const skillParts: string[] = [
        "---",
        frontmatterYaml,
        "---",
        "",
        GENERATED_HEADER,
        "",
        `# Skill: ${fm.name}`,
        "",
        `- **Version**: ${fm.version}`,
        `- **Author**: ${fm.author}`,
        `- **Applies To**: ${fm.appliesTo.join(", ")}`,
        `- **Permissions**: ${fm.permissions.join(", ")}`,
      ];

      if (fm.triggers.length > 0) {
        skillParts.push(`- **Triggers**: ${fm.triggers.join(", ")}`);
      }

      skillParts.push("", skill.content.trim());

      files.push({
        target: this.target,
        relativePath: `.antigravity/skills/${fm.name}/SKILL.md`,
        content: `${skillParts.join("\n").trimEnd()}\n`,
      });
    }

    if (normalizeRelativePath(ctx.config.rulesFile) !== "rules.md") {
      const rootFm = stringifyYaml({
        id: ctx.rules.frontmatter.id,
        title: ctx.rules.frontmatter.title,
        version: ctx.rules.frontmatter.version,
        description: ctx.rules.frontmatter.description,
        globs: ctx.rules.frontmatter.globs,
        alwaysApply: ctx.rules.frontmatter.alwaysApply,
        tags: ctx.rules.frontmatter.tags,
        ...(ctx.rules.frontmatter.permissions
          ? { permissions: ctx.rules.frontmatter.permissions }
          : {}),
      }).trimEnd();

      const rootParts: string[] = [
        "---",
        rootFm,
        "---",
        "",
        GENERATED_HEADER,
        "",
        renderProjectMetadataSection(ctx.config),
        "",
        ctx.rules.content.trim(),
      ];

      if (agentsSection.length > 0) {
        rootParts.push("", agentsSection);
      }

      files.push({
        target: this.target,
        relativePath: "rules.md",
        content: `${rootParts.join("\n").trimEnd()}\n`,
      });
    }

    return files;
  }
}
