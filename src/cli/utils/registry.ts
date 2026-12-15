import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  type AgentPermission,
  type Preset,
  PresetSchema,
  type RegistryIndex,
  RegistryIndexSchema,
  type RegistryPresetEntry,
  type RegistrySkillEntry,
  type SkillDocument,
  formatZodError,
  parseSkillFile,
} from "../../core/index.js";

export interface LoadedRegistryIndex {
  registryDir: string;
  index: RegistryIndex;
}

export interface LoadedLocalSkill {
  entry: RegistrySkillEntry;
  raw: string;
  skill: SkillDocument;
  sourcePath: string;
}

export interface FetchedRemoteSkill {
  raw: string;
  skill: SkillDocument;
  sourceUrl: string;
}

function walkUpForRegistry(startDir: string): string | null {
  let current = path.resolve(startDir);
  while (true) {
    const candidateIndex = path.join(current, "registry", "index.json");
    if (existsSync(candidateIndex)) {
      return path.join(current, "registry");
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

export function findRegistryDir(): string {
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const fromModule = walkUpForRegistry(moduleDir);
  if (fromModule !== null) {
    return fromModule;
  }

  const fromCwd = walkUpForRegistry(process.cwd());
  if (fromCwd !== null) {
    return fromCwd;
  }

  throw new Error(
    "Unable to locate local skill registry ('registry/index.json') from package or workspace paths.",
  );
}

export async function loadLocalRegistryIndex(): Promise<LoadedRegistryIndex> {
  const registryDir = findRegistryDir();
  const indexPath = path.join(registryDir, "index.json");
  const raw = await readFile(indexPath, "utf8");

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid JSON in '${indexPath}': ${message}`);
  }

  const validated = RegistryIndexSchema.safeParse(parsed);
  if (!validated.success) {
    throw new Error(
      `Invalid registry index at '${indexPath}':\n${formatZodError(validated.error)}`,
    );
  }

  return {
    registryDir,
    index: validated.data,
  };
}

export async function loadLocalSkill(skillName: string): Promise<LoadedLocalSkill> {
  const { registryDir, index } = await loadLocalRegistryIndex();
  const entry = index.skills.find((item) => item.name === skillName);

  if (!entry) {
    const available = index.skills.map((item) => item.name).join(", ");
    throw new Error(
      `Skill '${skillName}' was not found in local registry. Available skills: ${available}`,
    );
  }

  const resolvedSkillPath = path.resolve(registryDir, entry.file);
  const relative = path.relative(registryDir, resolvedSkillPath);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(
      `Registry entry '${entry.name}' points outside the registry directory: '${entry.file}'.`,
    );
  }

  const raw = await readFile(resolvedSkillPath, "utf8");
  const skill = parseSkillFile(raw, resolvedSkillPath);

  return {
    entry,
    raw,
    skill,
    sourcePath: resolvedSkillPath,
  };
}

function buildRemoteCandidateUrls(skillName: string, remoteBaseUrl: string): string[] {
  const normalizedBase = remoteBaseUrl.replace(/\/+$/, "");
  return [`${normalizedBase}/skills/${skillName}.md`, `${normalizedBase}/${skillName}.md`];
}

export async function fetchSkillFromUrl(url: string): Promise<FetchedRemoteSkill> {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    throw new Error(`Invalid skill URL: '${url}'.`);
  }

  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new Error(`Unsupported URL protocol '${parsedUrl.protocol}'. Use http:// or https://.`);
  }

  let response: Response;
  try {
    response = await fetch(parsedUrl.toString(), {
      headers: {
        Accept: "text/markdown, text/plain;q=0.9, */*;q=0.8",
      },
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Failed to fetch remote skill from '${parsedUrl.toString()}': ${message}`);
  }

  if (!response.ok) {
    throw new Error(
      `Failed to fetch remote skill from '${parsedUrl.toString()}': HTTP ${response.status} ${response.statusText}`,
    );
  }

  const raw = await response.text();
  const skill = parseSkillFile(raw, parsedUrl.toString());

  return {
    raw,
    skill,
    sourceUrl: parsedUrl.toString(),
  };
}

export async function fetchRemoteSkillByName(
  skillName: string,
  remoteBaseUrl: string,
): Promise<FetchedRemoteSkill> {
  const candidates = buildRemoteCandidateUrls(skillName, remoteBaseUrl);
  const errors: string[] = [];

  for (const candidateUrl of candidates) {
    try {
      return await fetchSkillFromUrl(candidateUrl);
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  throw new Error(
    `Could not fetch skill '${skillName}' from remote registry '${remoteBaseUrl}':\n${errors.join("\n")}`,
  );
}

export interface LoadedLocalPreset {
  entry: RegistryPresetEntry;
  preset: Preset;
  sourcePath: string;
}

export async function listLocalPresets(): Promise<RegistryPresetEntry[]> {
  const { index } = await loadLocalRegistryIndex();
  return [...index.presets];
}

export async function loadLocalPreset(presetId: string): Promise<LoadedLocalPreset> {
  const trimmedId = presetId.trim();
  if (trimmedId.length === 0 || /[\\/]/.test(trimmedId) || trimmedId.includes("..")) {
    throw new Error(`Invalid preset id '${presetId}'.`);
  }

  const { registryDir, index } = await loadLocalRegistryIndex();
  const entry = index.presets.find((item) => item.id === trimmedId);

  if (!entry) {
    const available = index.presets.map((item) => item.id).join(", ");
    const suffix =
      available.length > 0
        ? `Available presets: ${available}`
        : "No presets are registered in the local registry.";
    throw new Error(`Preset '${trimmedId}' was not found in local registry. ${suffix}`);
  }

  const resolvedPresetPath = path.resolve(registryDir, entry.file);
  const relative = path.relative(registryDir, resolvedPresetPath);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(
      `Registry preset '${entry.id}' points outside the registry directory: '${entry.file}'.`,
    );
  }

  const raw = await readFile(resolvedPresetPath, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid JSON in preset '${resolvedPresetPath}': ${message}`);
  }

  const validated = PresetSchema.safeParse(parsed);
  if (!validated.success) {
    throw new Error(
      `Invalid preset definition at '${resolvedPresetPath}':\n${formatZodError(validated.error)}`,
    );
  }

  return {
    entry,
    preset: validated.data,
    sourcePath: resolvedPresetPath,
  };
}

export async function searchLocalSkills(
  query?: string,
  options: { tag?: string; permission?: AgentPermission } = {},
): Promise<RegistrySkillEntry[]> {
  const { index } = await loadLocalRegistryIndex();
  const normalizedTag = options.tag?.trim().toLowerCase();
  const requestedPermission = options.permission;
  const terms = (query ?? "")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((term) => term.length > 0);

  return index.skills.filter((entry) => {
    if (normalizedTag && !entry.tags.some((tag) => tag.toLowerCase() === normalizedTag)) {
      return false;
    }

    if (requestedPermission && !entry.permissions.includes(requestedPermission)) {
      return false;
    }

    if (terms.length > 0) {
      const searchable = [
        entry.name,
        entry.description,
        entry.author,
        ...entry.tags,
        ...entry.permissions,
      ]
        .join(" ")
        .toLowerCase();

      if (!terms.every((term) => searchable.includes(term))) {
        return false;
      }
    }

    return true;
  });
}
