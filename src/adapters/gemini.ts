import type { IdeTarget } from "../core/schema.js";
import {
  type AdapterContext,
  type GeneratedFile,
  type IdeAdapter,
  assembleStandardDocument,
} from "./base.js";

export class GeminiAdapter implements IdeAdapter {
  public readonly target: IdeTarget = "gemini";
  public readonly displayName = "Gemini CLI";

  public generate(ctx: AdapterContext): GeneratedFile[] {
    return [
      {
        target: this.target,
        relativePath: "GEMINI.md",
        content: assembleStandardDocument(
          ctx,
          `${ctx.config.project.name} — Gemini CLI Instructions`,
        ),
      },
    ];
  }
}
