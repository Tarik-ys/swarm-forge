import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export const FIXTURE_SKILLS = ["s-one", "s-two", "s-three", "s-four", "s-orphan"];

export function createFixtureWorkspace(prefix: string): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  mkdirSync(path.join(dir, "skills"), { recursive: true });
  const config = [
    'version: "1.0"',
    "project:",
    '  name: "fixture"',
    '  language: "TypeScript"',
    'rulesFile: "rules.md"',
    'skillsDir: "skills"',
    "targets:",
    '  - "cursor"',
    '  - "claude"',
    "skills:",
    ...FIXTURE_SKILLS.map((s) => `  - "${s}"`),
    "agents:",
    '  - id: "builder"',
    '    name: "Builder"',
    '    description: "Builds everything."',
    "    permissions: [read, write, execute, network, git]",
    "    skills: [s-one, s-two, s-three, s-four, ghost-skill]",
    '  - id: "reviewer"',
    '    name: "Reviewer"',
    '    description: "Reviews read-only."',
    "    permissions: [read]",
    "    skills: [s-one]",
    '    focus: ["src/**/*.ts"]',
    "",
  ].join("\n");
  writeFileSync(path.join(dir, "swarm.config.yaml"), config, "utf8");
  writeFileSync(
    path.join(dir, "rules.md"),
    [
      "---",
      'id: "fixture-rules"',
      'title: "Fixture Rules"',
      'description: "Rules for fixtures."',
      "---",
      "",
      "# Rules",
      "",
      "Always write strictly typed code and run the full test suite before every commit.",
      "",
    ].join("\n"),
    "utf8",
  );
  for (const name of FIXTURE_SKILLS) {
    writeFileSync(
      path.join(dir, "skills", `${name}.md`),
      [
        "---",
        `name: "${name}"`,
        'version: "1.0.0"',
        `description: "Skill ${name} for fixture tests."`,
        'author: "tests"',
        "tags: [test]",
        'appliesTo: ["src/**/*.ts"]',
        "permissions: [read]",
        "---",
        "",
        `# ${name}\n\nFollow the ${name} checklist carefully and report any deviations found during review.`,
        "",
      ].join("\n"),
      "utf8",
    );
  }
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
