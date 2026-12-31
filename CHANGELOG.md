# Changelog

All notable changes to this project will be documented in this file.

## [1.0.0] - 2026-12-31

### Changed
- **Pure Python 3.11+ Rewrite:** Rewrote the entire `swarm-forge` codebase from TypeScript/Node.js to clean, typed Python 3.11+ with a single runtime dependency (`PyYAML>=6.0`).
- **100% Feature Parity:** Preserved all **18 CLI commands**, **8 IDE adapters**, **8 MCP tools**, **3 MCP resources**, **10 built-in skills**, and **4 presets**.
- **Cross-Platform Pre-Commit Hook:** Updated `swarm-forge hook` to work cleanly on both Windows and Linux/macOS.
- **GitHub Action & CI:** Migrated `action.yml` to Python 3.12 composite action and `.github/workflows/ci.yml` to Python `3.11` / `3.12` / `3.13` matrix running `ruff check` and `pytest`.
- **Self-Contained Package:** Bundled `registry/` inside `src/swarm_forge/registry/` while keeping root `registry/` intact.

### Verified
- `ruff check src tests`: 0 errors.
- `pytest -q`: 208 tests passing (100%).
