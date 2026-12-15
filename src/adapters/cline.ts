import type { IdeTarget } from "../core/schema.js";
import {
  type AdapterContext,
  type GeneratedFile,
  type IdeAdapter,
  assembleStandardDocument,
} from "./base.js";

export class ClineAdapter implements IdeAdapter {
  public readonly target: IdeTarget = "cline";
  public readonly displayName = "Cline / Roo Code";

  public generate(ctx: AdapterContext): GeneratedFile[] {
    return [
      {
        target: this.target,
        relativePath: ".clinerules",
        content: assembleStandardDocument(
          ctx,
          `${ctx.config.project.name} — Cline / Roo Code Rules`,
        ),
      },
    ];
  }
}
