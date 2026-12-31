"""Local and remote skill/preset registry loader."""

from __future__ import annotations

import json
import urllib.error
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlparse

from .parser import parse_skill_file
from .schema import (
    Preset,
    RegistryIndex,
    RegistryPresetEntry,
    RegistrySkillEntry,
    SkillDocument,
    validate_preset_dict,
    validate_registry_index_dict,
)


@dataclass(slots=True)
class LoadedRegistryIndex:
    registry_dir: Path
    index: RegistryIndex


@dataclass(slots=True)
class LoadedLocalSkill:
    entry: RegistrySkillEntry
    raw: str
    skill: SkillDocument
    source_path: str


@dataclass(slots=True)
class LoadedLocalPreset:
    entry: RegistryPresetEntry
    preset: Preset
    source_path: str


@dataclass(slots=True)
class FetchedRemoteSkill:
    raw: str
    skill: SkillDocument
    source_url: str


def _walk_up_for_registry(start: Path) -> Path | None:
    current = start.resolve()
    while True:
        candidate = current / "registry" / "index.json"
        if candidate.is_file():
            return current / "registry"
        parent = current.parent
        if parent == current:
            return None
        current = parent


def find_registry_dir() -> Path:
    """Locate `registry/index.json` inside the package, repo root, or cwd."""
    bundled = Path(__file__).resolve().parent / "registry"
    if (bundled / "index.json").is_file():
        return bundled

    from_module = _walk_up_for_registry(Path(__file__).resolve().parent)
    if from_module is not None:
        return from_module

    from_cwd = _walk_up_for_registry(Path.cwd())
    if from_cwd is not None:
        return from_cwd

    raise FileNotFoundError(
        "Unable to locate local skill registry ('registry/index.json') from package or workspace paths."
    )


def load_local_registry_index() -> LoadedRegistryIndex:
    registry_dir = find_registry_dir()
    index_path = registry_dir / "index.json"
    raw = index_path.read_text(encoding="utf-8")
    data = json.loads(raw)
    return LoadedRegistryIndex(registry_dir=registry_dir, index=validate_registry_index_dict(data))


def load_local_skill(skill_name: str) -> LoadedLocalSkill:
    loaded = load_local_registry_index()
    entry = next((s for s in loaded.index.skills if s.name == skill_name), None)
    if entry is None:
        avail = ", ".join(s.name for s in loaded.index.skills)
        raise KeyError(
            f"Skill '{skill_name}' was not found in local registry. Available skills: {avail}"
        )
    skill_path = (loaded.registry_dir / entry.file).resolve()
    try:
        skill_path.relative_to(loaded.registry_dir.resolve())
    except ValueError as exc:
        raise ValueError(
            f"Registry entry '{entry.name}' points outside the registry directory: '{entry.file}'."
        ) from exc
    raw = skill_path.read_text(encoding="utf-8")
    skill = parse_skill_file(raw, str(skill_path))
    return LoadedLocalSkill(entry=entry, raw=raw, skill=skill, source_path=str(skill_path))


def list_local_presets() -> list[RegistryPresetEntry]:
    return list(load_local_registry_index().index.presets)


def load_local_preset(preset_id: str) -> LoadedLocalPreset:
    trimmed = preset_id.strip()
    if not trimmed or "/" in trimmed or "\\" in trimmed or ".." in trimmed:
        raise ValueError(f"Invalid preset id '{preset_id}'.")
    loaded = load_local_registry_index()
    entry = next((p for p in loaded.index.presets if p.id == trimmed), None)
    if entry is None:
        avail = ", ".join(p.id for p in loaded.index.presets)
        raise KeyError(f"Preset '{trimmed}' was not found in local registry. Available presets: {avail}")
    preset_path = (loaded.registry_dir / entry.file).resolve()
    try:
        preset_path.relative_to(loaded.registry_dir.resolve())
    except ValueError as exc:
        raise ValueError(
            f"Registry preset '{entry.id}' points outside the registry directory: '{entry.file}'."
        ) from exc
    data = json.loads(preset_path.read_text(encoding="utf-8"))
    return LoadedLocalPreset(entry=entry, preset=validate_preset_dict(data), source_path=str(preset_path))


def search_local_skills(
    query: str | None = None,
    *,
    tag: str | None = None,
    permission: str | None = None,
) -> list[RegistrySkillEntry]:
    index = load_local_registry_index().index
    norm_tag = tag.strip().lower() if tag else None
    terms = [t for t in (query or "").strip().lower().split() if t]

    results: list[RegistrySkillEntry] = []
    for entry in index.skills:
        if norm_tag and not any(t.lower() == norm_tag for t in entry.tags):
            continue
        if permission and permission not in entry.permissions:
            continue
        if terms:
            searchable = " ".join(
                [entry.name, entry.description, entry.author, *entry.tags, *entry.permissions]
            ).lower()
            if not all(term in searchable for term in terms):
                continue
        results.append(entry)
    return results


def fetch_skill_from_url(url: str) -> FetchedRemoteSkill:
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ValueError(f"Unsupported or invalid skill URL: '{url}'. Use http:// or https://.")
    req = urllib.request.Request(
        url, headers={"Accept": "text/markdown, text/plain;q=0.9, */*;q=0.8"}
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            raw = resp.read().decode("utf-8")
    except urllib.error.URLError as exc:
        raise RuntimeError(f"Failed to fetch remote skill from '{url}': {exc}") from exc
    skill = parse_skill_file(raw, url)
    return FetchedRemoteSkill(raw=raw, skill=skill, source_url=url)


def fetch_remote_skill_by_name(skill_name: str, remote_base_url: str) -> FetchedRemoteSkill:
    base = remote_base_url.rstrip("/")
    errors: list[str] = []
    for candidate in (f"{base}/skills/{skill_name}.md", f"{base}/{skill_name}.md"):
        try:
            return fetch_skill_from_url(candidate)
        except Exception as exc:
            errors.append(str(exc))
    raise RuntimeError(
        f"Could not fetch skill '{skill_name}' from remote registry '{remote_base_url}':\n"
        + "\n".join(errors)
    )
