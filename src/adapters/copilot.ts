import type { IdeTarget } from "../core/schema.js";
import {
  type AdapterContext,
  type GeneratedFile,
  type IdeAdapter,
  assembleStandardDocument,
} from "./base.js";

export class CopilotAdapter implements IdeAdapter {
  public readonly target: IdeTarget = "copilot";
  public readonly displayName = "GitHub Copilot";

  public generate(ctx: AdapterContext): GeneratedFile[] {
    return [
      {
        target: this.target,
        relativePath: ".github/copilot-instructions.md",
        content: assembleStandardDocument(
          ctx,
          `${ctx.config.project.name} — GitHub Copilot Instructions`,
        ),
      },
    ];
  }
}
