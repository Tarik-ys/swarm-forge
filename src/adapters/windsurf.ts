import type { IdeTarget } from "../core/schema.js";
import {
  type AdapterContext,
  type GeneratedFile,
  type IdeAdapter,
  assembleStandardDocument,
} from "./base.js";

export class WindsurfAdapter implements IdeAdapter {
  public readonly target: IdeTarget = "windsurf";
  public readonly displayName = "Windsurf";

  public generate(ctx: AdapterContext): GeneratedFile[] {
    return [
      {
        target: this.target,
        relativePath: ".windsurfrules",
        content: assembleStandardDocument(ctx, `${ctx.config.project.name} — Windsurf Rules`),
      },
    ];
  }
}
