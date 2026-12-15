import type { IdeTarget } from "../core/schema.js";
import {
  type AdapterContext,
  type GeneratedFile,
  type IdeAdapter,
  assembleStandardDocument,
} from "./base.js";

export class ClaudeAdapter implements IdeAdapter {
  public readonly target: IdeTarget = "claude";
  public readonly displayName = "Claude Code";

  public generate(ctx: AdapterContext): GeneratedFile[] {
    return [
      {
        target: this.target,
        relativePath: "CLAUDE.md",
        content: assembleStandardDocument(
          ctx,
          `${ctx.config.project.name} — Claude Code Instructions`,
        ),
      },
    ];
  }
}
