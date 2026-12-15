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

export class CursorAdapter implements IdeAdapter {
  public readonly target: IdeTarget = "cursor";
  public readonly displayName = "Cursor";

  public generate(ctx: AdapterContext): GeneratedFile[] {
    const files: GeneratedFile[] = [];

    const mainFrontmatter = stringifyYaml({
      description: ctx.rules.frontmatter.description,
      globs: ctx.rules.frontmatter.globs,
      alwaysApply: ctx.rules.frontmatter.alwaysApply,
    }).trimEnd();

    const mainParts: string[] = [
      "---",
      mainFrontmatter,
      "---",
      "",
      GENERATED_HEADER,
      "",
      `# ${ctx.config.project.name} — Cursor Project Rules`,
      "",
      renderProjectMetadataSection(ctx.config),
      "",
      `## ${ctx.rules.frontmatter.title}`,
      "",
      ctx.rules.content.trim(),
    ];

    const agentsSection = renderAgentsSection(ctx.config);
    if (agentsSection.length > 0) {
      mainParts.push("", agentsSection);
    }

    if (ctx.skills.length > 0) {
      mainParts.push("", "## Active Skills", "");
      for (const skill of ctx.skills) {
        mainParts.push(
          `${renderSkillSummaryLine(skill)} -> \`.cursor/rules/skill-${skill.frontmatter.name}.mdc\``,
        );
      }
    }

    files.push({
      target: this.target,
      relativePath: ".cursor/rules/project-rules.mdc",
      content: `${mainParts.join("\n").trimEnd()}\n`,
    });

    for (const skill of ctx.skills) {
      const fm = skill.frontmatter;
      const skillFrontmatter = stringifyYaml({
        description: fm.description,
        globs: fm.appliesTo,
        alwaysApply: false,
      }).trimEnd();

      const skillParts: string[] = [
        "---",
        skillFrontmatter,
        "---",
        "",
        GENERATED_HEADER,
        "",
        `# Skill: ${fm.name} (v${fm.version})`,
        "",
        `- **Author**: ${fm.author}`,
        `- **Permissions**: ${fm.permissions.join(", ")}`,
      ];

      if (fm.triggers.length > 0) {
        skillParts.push(`- **Triggers**: ${fm.triggers.join(", ")}`);
      }

      skillParts.push("", skill.content.trim());

      files.push({
        target: this.target,
        relativePath: `.cursor/rules/skill-${fm.name}.mdc`,
        content: `${skillParts.join("\n").trimEnd()}\n`,
      });
    }

    return files;
  }
}
