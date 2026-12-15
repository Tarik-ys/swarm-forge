import type { IdeTarget } from "../core/schema.js";
import {
  type AdapterContext,
  type GeneratedFile,
  type IdeAdapter,
  assembleStandardDocument,
} from "./base.js";

export class AgentsMdAdapter implements IdeAdapter {
  public readonly target: IdeTarget = "agents-md";
  public readonly displayName = "AGENTS.md";

  public generate(ctx: AdapterContext): GeneratedFile[] {
    return [
      {
        target: this.target,
        relativePath: "AGENTS.md",
        content: assembleStandardDocument(ctx, `${ctx.config.project.name} — Agent Instructions`),
      },
    ];
  }
}
