"""Cross-platform Git pre-commit hook manager (Windows & POSIX)."""

from __future__ import annotations

import os
import stat
from dataclasses import dataclass
from pathlib import Path

HOOK_START_MARKER = "# BEGIN swarm-forge hook"
HOOK_END_MARKER = "# END swarm-forge hook"


@dataclass(slots=True)
class HookInstallResult:
    hook_path: str
    installed: bool
    updated: bool
    strict: bool
    preserved_user_lines: bool


@dataclass(slots=True)
class HookUninstallResult:
    hook_path: str
    removed: bool
    file_deleted: bool
    preserved_user_lines: bool


@dataclass(slots=True)
class HookStatusResult:
    root_dir: str
    hooks_dir_exists: bool
    hook_path: str
    hook_file_exists: bool
    installed: bool
    strict: bool
    executable: bool
    has_custom_lines: bool


def _assert_hooks_dir(root_dir: Path) -> Path:
    hooks_dir = root_dir / ".git" / "hooks"
    if not hooks_dir.is_dir():
        raise FileNotFoundError(
            f"No '.git/hooks' directory found in '{root_dir}'. Run 'git init' before managing hooks."
        )
    return hooks_dir


def _build_hook_block(strict: bool) -> str:
    args = "doctor --strict" if strict else "doctor"
    return "\n".join(
        [
            HOOK_START_MARKER,
            "if command -v swarm-forge >/dev/null 2>&1; then",
            f"  swarm-forge {args} || exit $?",
            "else",
            f"  python -m swarm_forge {args} || exit $?",
            "fi",
            HOOK_END_MARKER,
        ]
    )


def _normalize_nl(raw: str) -> str:
    return raw.replace("\r\n", "\n").replace("\r", "\n")


def _find_marker_bounds(lines: list[str]) -> tuple[int, int] | None:
    starts = [i for i, line in enumerate(lines) if line.strip() == HOOK_START_MARKER]
    ends = [i for i, line in enumerate(lines) if line.strip() == HOOK_END_MARKER]
    if not starts and not ends:
        return None
    if len(starts) != 1 or len(ends) != 1 or ends[0] < starts[0]:
        raise ValueError(
            "Found malformed swarm-forge hook markers in '.git/hooks/pre-commit'. Repair manually or pass --force."
        )
    return starts[0], ends[0]


def _has_user_lines(content: str) -> bool:
    lines = _normalize_nl(content).split("\n")
    if lines and lines[0].startswith("#!"):
        lines = lines[1:]
    return bool("\n".join(lines).strip())


def _chmod_executable(path: Path) -> None:
    if os.name != "nt":
        current = path.stat().st_mode
        path.chmod(current | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH | 0o644)


def _is_executable(path: Path) -> bool:
    if os.name == "nt":
        return path.is_file()
    return bool(path.stat().st_mode & 0o111)


def install_pre_commit_hook(
    root_dir: str | Path, *, strict: bool = False, force: bool = False
) -> HookInstallResult:
    """Install or update the swarm-forge block inside `.git/hooks/pre-commit`."""
    root = Path(root_dir).resolve()
    hooks_dir = _assert_hooks_dir(root)
    hook_path = hooks_dir / "pre-commit"
    block = _build_hook_block(strict)

    if not hook_path.is_file():
        hook_path.write_text(f"#!/bin/sh\n\n{block}\n", encoding="utf-8", newline="\n")
        _chmod_executable(hook_path)
        return HookInstallResult(str(hook_path), True, False, strict, False)

    existing_raw = _normalize_nl(hook_path.read_text(encoding="utf-8"))
    lines = existing_raw.split("\n")
    try:
        bounds = _find_marker_bounds(lines)
    except ValueError:
        if not force:
            raise
        cleaned = [ln for ln in lines if ln.strip() not in (HOOK_START_MARKER, HOOK_END_MARKER)]
        base = "\n".join(cleaned).rstrip()
        with_shebang = base if base.startswith("#!") else f"#!/bin/sh\n{base}"
        hook_path.write_text(f"{with_shebang.rstrip()}\n\n{block}\n", encoding="utf-8", newline="\n")
        _chmod_executable(hook_path)
        return HookInstallResult(str(hook_path), True, True, strict, _has_user_lines(with_shebang))

    if bounds is not None:
        start_idx, end_idx = bounds
        existing_block = "\n".join(lines[start_idx : end_idx + 1])
        outside = "\n".join(lines[:start_idx] + lines[end_idx + 1 :])
        preserved = _has_user_lines(outside)
        if existing_block == block and not force:
            _chmod_executable(hook_path)
            return HookInstallResult(str(hook_path), True, False, strict, preserved)
        if not force:
            raise ValueError(
                "swarm-forge pre-commit hook is already installed with different configuration. Pass --force to replace it."
            )
        updated = lines[:start_idx] + block.split("\n") + lines[end_idx + 1 :]
        hook_path.write_text("\n".join(updated).rstrip("\n") + "\n", encoding="utf-8", newline="\n")
        _chmod_executable(hook_path)
        return HookInstallResult(str(hook_path), True, True, strict, preserved)

    trimmed = existing_raw.rstrip()
    preserved = _has_user_lines(trimmed)
    if not trimmed:
        content = f"#!/bin/sh\n\n{block}\n"
    elif trimmed.startswith("#!"):
        content = f"{trimmed}\n\n{block}\n"
    else:
        content = f"#!/bin/sh\n{trimmed}\n\n{block}\n"
    hook_path.write_text(content, encoding="utf-8", newline="\n")
    _chmod_executable(hook_path)
    return HookInstallResult(str(hook_path), True, True, strict, preserved)


def uninstall_pre_commit_hook(root_dir: str | Path) -> HookUninstallResult:
    """Remove the swarm-forge block from `.git/hooks/pre-commit`, preserving user lines."""
    root = Path(root_dir).resolve()
    hooks_dir = _assert_hooks_dir(root)
    hook_path = hooks_dir / "pre-commit"
    if not hook_path.is_file():
        return HookUninstallResult(str(hook_path), False, False, False)

    existing_raw = _normalize_nl(hook_path.read_text(encoding="utf-8"))
    lines = existing_raw.split("\n")
    bounds = _find_marker_bounds(lines)
    if bounds is None:
        return HookUninstallResult(str(hook_path), False, False, _has_user_lines(existing_raw))

    start_idx, end_idx = bounds
    before = lines[:start_idx]
    after = lines[end_idx + 1 :]
    while before and before[-1] == "" and after and after[0] == "":
        after.pop(0)
    remaining = "\n".join(before + after).rstrip("\n")
    if not _has_user_lines(remaining):
        hook_path.unlink()
        return HookUninstallResult(str(hook_path), True, True, False)

    hook_path.write_text(f"{remaining}\n", encoding="utf-8", newline="\n")
    _chmod_executable(hook_path)
    return HookUninstallResult(str(hook_path), True, False, True)


def get_pre_commit_hook_status(root_dir: str | Path) -> HookStatusResult:
    """Inspect `.git/hooks/pre-commit` status for swarm-forge."""
    root = Path(root_dir).resolve()
    hooks_dir = root / ".git" / "hooks"
    hook_path = hooks_dir / "pre-commit"
    hooks_exists = hooks_dir.is_dir()
    file_exists = hooks_exists and hook_path.is_file()

    if not file_exists:
        return HookStatusResult(
            root_dir=str(root),
            hooks_dir_exists=hooks_exists,
            hook_path=str(hook_path),
            hook_file_exists=False,
            installed=False,
            strict=False,
            executable=False,
            has_custom_lines=False,
        )

    raw = _normalize_nl(hook_path.read_text(encoding="utf-8"))
    lines = raw.split("\n")
    try:
        bounds = _find_marker_bounds(lines)
    except ValueError:
        bounds = None

    if bounds is None:
        return HookStatusResult(
            root_dir=str(root),
            hooks_dir_exists=hooks_exists,
            hook_path=str(hook_path),
            hook_file_exists=True,
            installed=False,
            strict=False,
            executable=_is_executable(hook_path),
            has_custom_lines=_has_user_lines(raw),
        )

    start_idx, end_idx = bounds
    block = "\n".join(lines[start_idx : end_idx + 1])
    outside = "\n".join(lines[:start_idx] + lines[end_idx + 1 :])
    return HookStatusResult(
        root_dir=str(root),
        hooks_dir_exists=hooks_exists,
        hook_path=str(hook_path),
        hook_file_exists=True,
        installed=True,
        strict=("doctor --strict" in block),
        executable=_is_executable(hook_path),
        has_custom_lines=_has_user_lines(outside),
    )
