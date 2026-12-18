import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";

const currentFile = fileURLToPath(import.meta.url);
const repoRoot = path.resolve(path.dirname(currentFile), "..");
const actionPath = path.join(repoRoot, "action.yml");
const readmePath = path.join(repoRoot, "README.md");

interface ActionInput {
  description?: string;
  required?: boolean;
  default?: string;
}

interface ActionOutput {
  description?: string;
  value?: string;
}

interface ActionStep {
  name?: string;
  id?: string;
  uses?: string;
  shell?: string;
  with?: Record<string, unknown>;
  env?: Record<string, unknown>;
  run?: string;
}

interface ActionManifest {
  name?: string;
  description?: string;
  branding?: {
    icon?: string;
    color?: string;
  };
  inputs?: Record<string, ActionInput>;
  outputs?: Record<string, ActionOutput>;
  runs?: {
    using?: string;
    steps?: ActionStep[];
  };
}

function loadActionManifest(): ActionManifest {
  expect(existsSync(actionPath)).toBe(true);
  const raw = readFileSync(actionPath, "utf8");
  return parseYaml(raw) as ActionManifest;
}

describe("GitHub Action (action.yml)", () => {
  it("parses cleanly as a composite action with required branding", () => {
    const manifest = loadActionManifest();

    expect(manifest.name).toBe("swarm-forge");
    expect(manifest.description).toBeTruthy();
    expect(manifest.branding).toEqual({
      icon: "shield",
      color: "purple",
    });
    expect(manifest.runs?.using).toBe("composite");
    expect(Array.isArray(manifest.runs?.steps)).toBe(true);
    expect(manifest.runs?.steps?.length).toBeGreaterThanOrEqual(3);
  });

  it("declares all required inputs with expected defaults", () => {
    const manifest = loadActionManifest();
    const inputs = manifest.inputs ?? {};

    expect(inputs["working-directory"]?.default).toBe(".");
    expect(inputs.strict?.default).toBe("false");
    expect(inputs.security?.default).toBe("true");
    expect(inputs["sync-check"]?.default).toBe("true");
    expect(inputs["fail-on"]?.default).toBe("high");
    expect(inputs["node-version"]?.default).toBe("22");

    for (const [key, input] of Object.entries(inputs)) {
      expect(input.description, `input '${key}' must have a description`).toBeTruthy();
      expect(input.required, `input '${key}' must be optional`).toBe(false);
    }
  });

  it("declares all required outputs mapped to step outputs", () => {
    const manifest = loadActionManifest();
    const outputs = manifest.outputs ?? {};

    const expectedOutputs = [
      "ok",
      "error-count",
      "warning-count",
      "security-safe",
      "report-json",
    ] as const;

    for (const outputName of expectedOutputs) {
      const output = outputs[outputName];
      expect(output, `missing output '${outputName}'`).toBeDefined();
      expect(output?.description).toBeTruthy();
      expect(output?.value).toMatch(
        /^\$\{\{\s*steps\.[a-zA-Z0-9_-]+\.outputs\.[a-zA-Z0-9_-]+\s*\}\}$/,
      );
    }
  });

  it("avoids raw ${{ inputs.* }} interpolation inside run scripts and passes inputs via env", () => {
    const manifest = loadActionManifest();
    const steps = manifest.runs?.steps ?? [];

    const setupNodeStep = steps.find((step) => step.uses === "actions/setup-node@v4");
    expect(setupNodeStep).toBeDefined();
    expect(setupNodeStep?.with?.["node-version"]).toBe("${{ inputs.node-version }}");

    const buildStep = steps.find(
      (step) => step.run?.includes("npm run build") || step.run?.includes("run build"),
    );
    expect(buildStep).toBeDefined();
    expect(buildStep?.env?.ACTION_PATH).toBe("${{ github.action_path }}");
    expect(buildStep?.run).toContain("ci --no-audit --no-fund");

    const checkStep = steps.find((step) => step.id === "check");
    expect(checkStep).toBeDefined();
    expect(checkStep?.env).toMatchObject({
      ACTION_PATH: "${{ github.action_path }}",
      WORK_DIR: "${{ inputs.working-directory }}",
      INPUT_STRICT: "${{ inputs.strict }}",
      INPUT_SECURITY: "${{ inputs.security }}",
      INPUT_SYNC_CHECK: "${{ inputs.sync-check }}",
      INPUT_FAIL_ON: "${{ inputs.fail-on }}",
    });

    for (const step of steps) {
      if (typeof step.run === "string") {
        expect(step.run, `step '${step.name}' must not interpolate inputs in run`).not.toContain(
          "${{ inputs.",
        );
        expect(step.run, `step '${step.name}' must not interpolate github.* in run`).not.toContain(
          "${{ github.",
        );
      }
    }
  });

  it("runs doctor, security audit, and sync check with GITHUB_OUTPUT and GITHUB_STEP_SUMMARY", () => {
    const manifest = loadActionManifest();
    const checkStep = manifest.runs?.steps?.find((step) => step.id === "check");
    const runScript = checkStep?.run ?? "";

    expect(runScript).toContain("doctor --dir");
    expect(runScript).toContain("--security");
    expect(runScript).toContain("--strict");
    expect(runScript).toContain("audit --dir");
    expect(runScript).toContain("--fail-on");
    expect(runScript).toContain("sync --dir");
    expect(runScript).toContain("--check");
    expect(runScript).toContain("GITHUB_OUTPUT");
    expect(runScript).toContain("GITHUB_STEP_SUMMARY");
    expect(runScript).toContain("process.exit(1)");
  });

  it("contains no placeholder markers and is documented in README.md with a usage example", () => {
    const rawAction = readFileSync(actionPath, "utf8");
    expect(rawAction).not.toMatch(/\b(TODO|FIXME|PLACEHOLDER)\b/);

    const readme = readFileSync(readmePath, "utf8");
    expect(readme).toContain("## GitHub Action");
    expect(readme).toContain("uses: Tarik-ys/swarm-forge@main");
  });
});
