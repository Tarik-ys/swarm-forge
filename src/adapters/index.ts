import type { IdeTarget } from "../core/schema.js";
import { AgentsMdAdapter } from "./agents-md.js";
import { AntigravityAdapter } from "./antigravity.js";
import type { AdapterContext, GeneratedFile, IdeAdapter } from "./base.js";
import { ClaudeAdapter } from "./claude.js";
import { ClineAdapter } from "./cline.js";
import { CopilotAdapter } from "./copilot.js";
import { CursorAdapter } from "./cursor.js";
import { GeminiAdapter } from "./gemini.js";
import { WindsurfAdapter } from "./windsurf.js";

export {
  GENERATED_HEADER,
  type AdapterContext,
  type GeneratedFile,
  type IdeAdapter,
} from "./base.js";
export { AntigravityAdapter } from "./antigravity.js";
export { CursorAdapter } from "./cursor.js";
export { WindsurfAdapter } from "./windsurf.js";
export { CopilotAdapter } from "./copilot.js";
export { ClaudeAdapter } from "./claude.js";
export { AgentsMdAdapter } from "./agents-md.js";
export { GeminiAdapter } from "./gemini.js";
export { ClineAdapter } from "./cline.js";

const ADAPTER_REGISTRY: Record<IdeTarget, IdeAdapter> = {
  antigravity: new AntigravityAdapter(),
  cursor: new CursorAdapter(),
  windsurf: new WindsurfAdapter(),
  copilot: new CopilotAdapter(),
  claude: new ClaudeAdapter(),
  "agents-md": new AgentsMdAdapter(),
  gemini: new GeminiAdapter(),
  cline: new ClineAdapter(),
};

export function getAdapter(target: IdeTarget): IdeAdapter {
  const adapter = ADAPTER_REGISTRY[target];
  if (!adapter) {
    throw new Error(`Unsupported IDE target: ${String(target)}`);
  }
  return adapter;
}

export function getAllAdapters(): IdeAdapter[] {
  return Object.values(ADAPTER_REGISTRY);
}

export function generateForTargets(ctx: AdapterContext, targets?: IdeTarget[]): GeneratedFile[] {
  const requestedTargets = targets ?? ctx.config.targets;
  const uniqueTargets: IdeTarget[] = [];
  const seen = new Set<IdeTarget>();

  for (const target of requestedTargets) {
    if (!seen.has(target)) {
      seen.add(target);
      uniqueTargets.push(target);
    }
  }

  const generated: GeneratedFile[] = [];
  for (const target of uniqueTargets) {
    const adapter = getAdapter(target);
    generated.push(...adapter.generate(ctx));
  }

  return generated;
}
