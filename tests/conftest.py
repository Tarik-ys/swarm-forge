"""Shared pytest fixtures for swarm-forge tests."""

from __future__ import annotations

from pathlib import Path

import pytest

from swarm_forge.parser import LoadedWorkspace, load_workspace

SAMPLE_CONFIG = """\
version: "1.0"
project:
  name: demo-app
  language: TypeScript
  framework: Next.js
  description: Demo workspace for swarm-forge testing
rulesFile: rules.md
skillsDir: skills
targets:
  - antigravity
  - cursor
  - claude
  - windsurf
  - copilot
  - agents-md
  - gemini
  - cline
skills:
  - security-auditor
  - api-designer
agents:
  - id: architect
    name: System Architect
    description: Designs contracts and system boundaries.
    permissions: [read, write]
    skills: [api-designer]
    focus: ["src/api/**", architecture]
  - id: reviewer
    name: Security Reviewer
    description: Performs read-only security and code reviews.
    permissions: [read]
    skills: [security-auditor]
    focus: ["**/*"]
"""

SAMPLE_RULES = """\
---
id: demo-rules
title: Demo Engineering Rules
version: "1.0.0"
description: Canonical rules for demo-app
globs:
  - "src/**/*.{ts,tsx}"
alwaysApply: false
tags:
  - typescript
  - nextjs
permissions:
  - read
  - write
  - execute
---

# Engineering Standards

- Always use strict TypeScript types.
- Use single quotes across source files.
- Never commit secrets or credentials to git.

## Testing

- Write deterministic unit tests for every module.
"""

SKILL_SECURITY = """\
---
name: security-auditor
version: "1.0.0"
description: Performs read-only security audits across application code.
author: swarm-forge-team
tags: [security, audit]
appliesTo: ["src/auth/**", "src/api/**"]
permissions: [read]
triggers: [security review, audit]
---

# Security Auditor Skill

Inspect authentication, authorization, input validation, and secret hygiene.
Report findings with severity and clear remediation steps without modifying source code.
"""

SKILL_API = """\
---
name: api-designer
version: "1.0.0"
description: Designs strict backwards-compatible HTTP and RPC API contracts.
author: swarm-forge-team
tags: [api, contracts]
appliesTo: ["src/api/**"]
permissions: [read, write]
triggers: [api design, endpoint]
---

# API Designer Skill

Define clear request and response schemas, pagination semantics, and consistent error codes.
Keep endpoints backwards compatible and validate every boundary input rigorously.
"""


@pytest.fixture
def sample_workspace_dir(tmp_path: Path) -> Path:
    (tmp_path / "swarm.config.yaml").write_text(SAMPLE_CONFIG, encoding="utf-8")
    (tmp_path / "rules.md").write_text(SAMPLE_RULES, encoding="utf-8")
    skills_dir = tmp_path / "skills"
    skills_dir.mkdir()
    (skills_dir / "security-auditor.md").write_text(SKILL_SECURITY, encoding="utf-8")
    (skills_dir / "api-designer.md").write_text(SKILL_API, encoding="utf-8")
    return tmp_path


@pytest.fixture
def sample_workspace(sample_workspace_dir: Path) -> LoadedWorkspace:
    return load_workspace(sample_workspace_dir)
