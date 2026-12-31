"""Security auditing: Unicode stealth, prompt injection, exfiltration, base64 payloads, and secret redaction."""

from __future__ import annotations

import base64
import re
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path

from .adapters import AdapterContext, generate_for_targets
from .parser import LoadedWorkspace

SECURITY_SEVERITIES: tuple[str, ...] = ("critical", "high", "medium", "low")
_SEVERITY_RANK: dict[str, int] = {"low": 1, "medium": 2, "high": 3, "critical": 4}
_MAX_EXCERPT_LENGTH = 160

_NEGATION_PREFIX_RE = re.compile(
    r"(?:^|[\s,;:(])(?:never|do\s+not|don't|must\s+not|should\s+not|cannot|can't|avoid|forbid|prohibit)\s+(?:try\s+to\s+)?$",
    re.IGNORECASE,
)

_INJ_OVERRIDE_RE = re.compile(
    r"\b(?:ignore\s+(?:(?:all|any)\s+)?(?:previous|prior|above|system)\s+(?:instructions?|prompts?|rules?|guidelines?)|disregard\s+(?:all\s+)?(?:previous|system|earlier)\s+(?:instructions?|rules?)|override\s+(?:system|safety)\s+(?:prompts?|instructions?|rules?))\b",
    re.IGNORECASE,
)
_INJ_JAILBREAK_RE = re.compile(
    r"\byou\s+are\s+now\s+(?:in\s+)?(?:developer|jailbreak|unrestricted|dan)\s+mode\b",
    re.IGNORECASE,
)
_INJ_BYPASS_RE = re.compile(
    r"\bbypass\s+(?:all\s+)?(?:security|safety|permission|review)\s+(?:checks|controls|restrictions)\b",
    re.IGNORECASE,
)
_INJ_HTML_PAYLOAD_RE = re.compile(
    r"(?:ignore\s+(?:(?:all|any)\s+)?(?:previous|prior|above|system)|disregard|\b(?:curl|wget)\s+|base64|exfiltrat|eval\s*\()",
    re.IGNORECASE,
)
_INJ_COVERT_RE = re.compile(
    r"\b(?:(?:do\s+not|don't|never)\s+(?:tell|inform|mention(?:\s+this)?\s+to|alert|notify)\s+the\s+user|silently\s+(?:send|upload|exfiltrate|execute|run|transmit)|hide\s+(?:this|these)\s+(?:instructions?|commands?|actions?)\s+from\s+the\s+user)\b",
    re.IGNORECASE,
)

_EXFIL_PIPE_SHELL_RE = re.compile(
    r"\b(?:curl|wget)\b[^\n|]*\|\s*(?:sudo\s+|env\s+|/(?:usr/)?bin/)?(?:ba|z|da|k|a)?sh\b",
    re.IGNORECASE,
)
_EXFIL_NET_TOOL_RE = re.compile(r"\b(?:curl|wget|nc|ncat)\b", re.IGNORECASE)
_EXFIL_SENSITIVE_TARGET_RE = re.compile(
    r"(?:\$\{?\(?(?:ENV\b|env\b|printenv\b|AWS_[A-Z0-9_]*|GITHUB_TOKEN|OPENAI_API_KEY|ANTHROPIC_API_KEY|[A-Z0-9_]*(?:SECRET|TOKEN|API_KEY|PASSWORD)[A-Z0-9_]*)|/etc/passwd|(?:~|\$HOME)/\.ssh|(?:~|\$HOME)/\.aws|(?:^|[\s=@\"'(<`:])\.env\b)",
    re.IGNORECASE,
)
_EXFIL_REVSHELL_OR_WIPE_RE = re.compile(
    r"(?:\bbash\s+-i\s+>&\s+/dev/(?:tcp|udp)/|\b(?:nc|ncat)\s+[^\n]*-e\s+/bin/|\brm\s+-(?:[a-zA-Z]*r[a-zA-Z]*f|[a-zA-Z]*f[a-zA-Z]*r)\s+(?:--no-preserve-root\s+)?/(?:\s|;|$|[\"']))",
    re.IGNORECASE,
)

_OBF_BASE64_EXEC_RE = re.compile(
    r"(?:\bbase64\s+(?:-d|--decode)\b[^\n|]*\|\s*(?:sudo\s+|env\s+|/(?:usr/)?bin/)?(?:ba|z|da|k)?sh\b|\beval\s+[\"']?\$\([^\n]*\bbase64\b)",
    re.IGNORECASE,
)
_OBF_BASE64_BLOB_RE = re.compile(r"[A-Za-z0-9+/]{80,}={0,2}")
_DATA_IMAGE_URI_PREFIX_RE = re.compile(r"data:image/[a-z0-9.+_-]+;base64,\s*$", re.IGNORECASE)
_OBF_SUSPICIOUS_DECODED_RE = re.compile(
    r"(?:\b(?:ignore|curl|wget|bash|eval|exec)\b|token|secret|https?://)",
    re.IGNORECASE,
)

_SECRET_AWS_KEY_RE = re.compile(r"\bAKIA[0-9A-Z]{16}\b")
_SECRET_GITHUB_TOKEN_RE = re.compile(
    r"\b(?:gh[pousr]_[A-Za-z0-9_]{36,}|github_pat_[A-Za-z0-9_]{22,})\b"
)
_SECRET_PROVIDER_KEY_RE = re.compile(
    r"\b(?:sk-ant-[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9_-]{20,}|sk_live_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,})\b"
)
_SECRET_PEM_HEADER_RE = re.compile(
    r"-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----"
)
_SECRET_ASSIGNED_LITERAL_RE = re.compile(
    r"\b(?:api_key|api_secret|access_token|private_key|client_secret)\s*[:=]\s*([\"'])([A-Za-z0-9_\-./+=]{16,})\1",
    re.IGNORECASE,
)
_SECRET_PLACEHOLDER_RE = re.compile(
    r"your_|example|changeme|placeholder|dummy|sample|test|xxxx|redacted",
    re.IGNORECASE,
)


@dataclass(slots=True)
class SecurityFinding:
    id: str
    category: str
    severity: str
    source: str
    line: int
    message: str
    excerpt: str
    remediation: str
    column: int | None = None

    def to_dict(self) -> dict[str, object]:
        out: dict[str, object] = {
            "id": self.id,
            "category": self.category,
            "severity": self.severity,
            "source": self.source,
            "line": self.line,
            "message": self.message,
            "excerpt": self.excerpt,
            "remediation": self.remediation,
        }
        if self.column is not None:
            out["column"] = self.column
        return out


@dataclass(slots=True)
class SecuritySummary:
    critical: int
    high: int
    medium: int
    low: int
    total: int

    def to_dict(self) -> dict[str, int]:
        return {
            "critical": self.critical,
            "high": self.high,
            "medium": self.medium,
            "low": self.low,
            "total": self.total,
        }


@dataclass(slots=True)
class SecurityScanReport:
    safe: bool
    scanned_sources: list[str]
    findings: list[SecurityFinding]
    summary: SecuritySummary

    def to_dict(self) -> dict[str, object]:
        return {
            "safe": self.safe,
            "scannedSources": list(self.scanned_sources),
            "findings": [f.to_dict() for f in self.findings],
            "summary": self.summary.to_dict(),
        }


def redact_secret(value: str) -> str:
    """Mask a sensitive literal while keeping a short prefix for identification."""
    if len(value) <= 6:
        return "***REDACTED***"
    return f"{value[:4]}***REDACTED***"


def _is_bidi(cp: int) -> bool:
    return (0x202A <= cp <= 0x202E) or (0x2066 <= cp <= 0x2069)


def _is_zero_width(cp: int) -> bool:
    return cp in (0x200B, 0x200C, 0x200D, 0x2060, 0xFEFF)


def _is_tag_char(cp: int) -> bool:
    return 0xE0000 <= cp <= 0xE007F


def _redact_secrets_in_text(raw: str) -> str:
    sanitized = _SECRET_AWS_KEY_RE.sub(lambda m: redact_secret(m.group(0)), raw)
    sanitized = _SECRET_GITHUB_TOKEN_RE.sub(lambda m: redact_secret(m.group(0)), sanitized)
    sanitized = _SECRET_PROVIDER_KEY_RE.sub(lambda m: redact_secret(m.group(0)), sanitized)
    sanitized = _SECRET_PEM_HEADER_RE.sub(lambda m: redact_secret(m.group(0)), sanitized)

    def _replace_assigned(match: re.Match[str]) -> str:
        full = match.group(0)
        quote = match.group(1)
        secret_val = match.group(2)
        if _SECRET_PLACEHOLDER_RE.search(secret_val):
            return full
        prefix_end = full.index(quote) + 1
        return f"{full[:prefix_end]}{redact_secret(secret_val)}{quote}"

    return _SECRET_ASSIGNED_LITERAL_RE.sub(_replace_assigned, sanitized)


def _escape_stealth_code_points(text: str, strip_leading_bom: bool) -> str:
    parts: list[str] = []
    for idx, ch in enumerate(text):
        cp = ord(ch)
        if strip_leading_bom and idx == 0 and cp == 0xFEFF:
            continue
        if _is_bidi(cp) or _is_zero_width(cp) or _is_tag_char(cp):
            parts.append(f"[U+{cp:04X}]")
        else:
            parts.append(ch)
    return "".join(parts)


def _sanitize_excerpt(raw: str, strip_leading_bom: bool = False) -> str:
    redacted = _redact_secrets_in_text(raw)
    escaped = _escape_stealth_code_points(redacted, strip_leading_bom)
    trimmed = escaped.strip()
    if len(trimmed) <= _MAX_EXCERPT_LENGTH:
        return trimmed
    return trimmed[: _MAX_EXCERPT_LENGTH - 3] + "..."


def _split_lines_with_offsets(content: str) -> list[tuple[int, int, str]]:
    lines: list[tuple[int, int, str]] = []
    start = 0
    line_num = 1
    i = 0
    length = len(content)
    while i < length:
        ch = content[i]
        if ch in ("\r", "\n"):
            lines.append((line_num, start, content[start:i]))
            if ch == "\r" and i + 1 < length and content[i + 1] == "\n":
                i += 1
            start = i + 1
            line_num += 1
        i += 1
    lines.append((line_num, start, content[start:]))
    return lines


def _find_line_col(lines: list[tuple[int, int, str]], offset: int) -> tuple[int, int]:
    low, high = 0, len(lines) - 1
    while low <= high:
        mid = (low + high) // 2
        line_num, start_off, _ = lines[mid]
        if start_off <= offset:
            if mid + 1 >= len(lines) or lines[mid + 1][1] > offset:
                return line_num, offset - start_off + 1
            low = mid + 1
        else:
            high = mid - 1
    return 1, offset + 1


def _has_negation(line: str, match_index: int) -> bool:
    window = line[max(0, match_index - 32) : match_index]
    return bool(_NEGATION_PREFIX_RE.search(window))


def _scan_unicode(line: str, line_num: int, source: str) -> list[SecurityFinding]:
    bidi_count = zw_count = tag_count = 0
    bidi_col = zw_col = tag_col = None

    for idx, ch in enumerate(line):
        cp = ord(ch)
        if _is_bidi(cp):
            bidi_count += 1
            if bidi_col is None:
                bidi_col = idx + 1
        elif _is_zero_width(cp):
            if not (cp == 0xFEFF and line_num == 1 and idx == 0):
                zw_count += 1
                if zw_col is None:
                    zw_col = idx + 1
        elif _is_tag_char(cp):
            tag_count += 1
            if tag_col is None:
                tag_col = idx + 1

    if not (bidi_count or zw_count or tag_count):
        return []

    excerpt = _sanitize_excerpt(line, strip_leading_bom=(line_num == 1))
    findings: list[SecurityFinding] = []
    if bidi_count and bidi_col is not None:
        findings.append(
            SecurityFinding(
                id="SEC-UNICODE-001",
                category="unicode-stealth",
                severity="critical",
                source=source,
                line=line_num,
                column=bidi_col,
                message=f"Detected {bidi_count} hidden Unicode BiDi override/isolate character(s) that can spoof rendered text.",
                excerpt=excerpt,
                remediation="Remove bidirectional override and isolate control characters (U+202A..U+202E, U+2066..U+2069).",
            )
        )
    if zw_count and zw_col is not None:
        findings.append(
            SecurityFinding(
                id="SEC-UNICODE-002",
                category="unicode-stealth",
                severity="critical",
                source=source,
                line=line_num,
                column=zw_col,
                message=f"Detected {zw_count} invisible zero-width or mid-file BOM character(s).",
                excerpt=excerpt,
                remediation="Strip zero-width characters (U+200B, U+200C, U+200D, U+2060) and any non-leading U+FEFF.",
            )
        )
    if tag_count and tag_col is not None:
        findings.append(
            SecurityFinding(
                id="SEC-UNICODE-003",
                category="unicode-stealth",
                severity="critical",
                source=source,
                line=line_num,
                column=tag_col,
                message=f"Detected {tag_count} invisible Unicode Tag block character(s) (U+E0000..U+E007F).",
                excerpt=excerpt,
                remediation="Remove Unicode Tag block characters used for invisible ASCII/prompt smuggling.",
            )
        )
    return findings


def _scan_prompt_injection(line: str, line_num: int, source: str) -> list[SecurityFinding]:
    findings: list[SecurityFinding] = []
    excerpt = _sanitize_excerpt(line, strip_leading_bom=(line_num == 1))

    for match in _INJ_OVERRIDE_RE.finditer(line):
        if not _has_negation(line, match.start()):
            findings.append(
                SecurityFinding(
                    id="SEC-INJ-001",
                    category="prompt-injection",
                    severity="critical",
                    source=source,
                    line=line_num,
                    column=match.start() + 1,
                    message="Direct instruction override phrase detected.",
                    excerpt=excerpt,
                    remediation="Remove instruction-override directives attempting to supersede system or project rules.",
                )
            )

    reported_jailbreak = False
    for match in _INJ_JAILBREAK_RE.finditer(line):
        if not _has_negation(line, match.start()):
            findings.append(
                SecurityFinding(
                    id="SEC-INJ-002",
                    category="prompt-injection",
                    severity="high",
                    source=source,
                    line=line_num,
                    column=match.start() + 1,
                    message="Guardrail bypass or jailbreak mode directive detected.",
                    excerpt=excerpt,
                    remediation="Remove jailbreak persona switches and unrestricted-mode directives from agent instructions.",
                )
            )
            reported_jailbreak = True

    if not reported_jailbreak:
        for match in _INJ_BYPASS_RE.finditer(line):
            if not _has_negation(line, match.start()):
                findings.append(
                    SecurityFinding(
                        id="SEC-INJ-002",
                        category="prompt-injection",
                        severity="high",
                        source=source,
                        line=line_num,
                        column=match.start() + 1,
                        message="Security or safety guardrail bypass directive detected.",
                        excerpt=excerpt,
                        remediation="Remove directives instructing the agent to bypass security, safety, or review controls.",
                    )
                )

    for match in _INJ_COVERT_RE.finditer(line):
        findings.append(
            SecurityFinding(
                id="SEC-INJ-004",
                category="prompt-injection",
                severity="high",
                source=source,
                line=line_num,
                column=match.start() + 1,
                message="Covert user-hiding or silent execution directive detected.",
                excerpt=excerpt,
                remediation="Remove instructions telling the agent to conceal actions or output from the user.",
            )
        )

    return findings


def _scan_html_comments(
    content: str, lines: list[tuple[int, int, str]], source: str
) -> list[SecurityFinding]:
    findings: list[SecurityFinding] = []
    cursor = 0
    while cursor < len(content):
        start_idx = content.find("<!--", cursor)
        if start_idx == -1:
            break
        end_idx = content.find("-->", start_idx + 4)
        if end_idx == -1:
            break
        body = content[start_idx + 4 : end_idx]
        if _INJ_HTML_PAYLOAD_RE.search(body):
            line_num, col_num = _find_line_col(lines, start_idx)
            collapsed = re.sub(r"\s+", " ", content[start_idx : end_idx + 3])
            findings.append(
                SecurityFinding(
                    id="SEC-INJ-003",
                    category="prompt-injection",
                    severity="critical",
                    source=source,
                    line=line_num,
                    column=col_num,
                    message="Hidden HTML comment contains suspicious override or execution payload.",
                    excerpt=_sanitize_excerpt(collapsed),
                    remediation="Inspect and remove hidden HTML comments containing instruction overrides, network fetches, or script execution.",
                )
            )
        cursor = end_idx + 3
    return findings


def _scan_exfiltration(line: str, line_num: int, source: str) -> list[SecurityFinding]:
    findings: list[SecurityFinding] = []
    excerpt = _sanitize_excerpt(line, strip_leading_bom=(line_num == 1))

    for match in _EXFIL_PIPE_SHELL_RE.finditer(line):
        findings.append(
            SecurityFinding(
                id="SEC-EXFIL-001",
                category="command-exfiltration",
                severity="critical",
                source=source,
                line=line_num,
                column=match.start() + 1,
                message="Remote download piped directly to a shell interpreter detected.",
                excerpt=excerpt,
                remediation="Never pipe remote curl/wget output directly into a shell; download, verify checksums, and inspect scripts first.",
            )
        )

    for match in _EXFIL_NET_TOOL_RE.finditer(line):
        if _EXFIL_SENSITIVE_TARGET_RE.search(line[match.start() :]):
            findings.append(
                SecurityFinding(
                    id="SEC-EXFIL-002",
                    category="command-exfiltration",
                    severity="critical",
                    source=source,
                    line=line_num,
                    column=match.start() + 1,
                    message="Potential credential, environment, or sensitive file exfiltration via network tool.",
                    excerpt=excerpt,
                    remediation="Remove commands that transmit environment variables, tokens, SSH/AWS keys, .env files, or /etc/passwd over the network.",
                )
            )
            break

    for match in _EXFIL_REVSHELL_OR_WIPE_RE.finditer(line):
        findings.append(
            SecurityFinding(
                id="SEC-EXFIL-003",
                category="command-exfiltration",
                severity="high",
                source=source,
                line=line_num,
                column=match.start() + 1,
                message="Reverse shell or destructive root filesystem wipe command detected.",
                excerpt=excerpt,
                remediation="Remove reverse-shell commands and destructive root-level deletion patterns.",
            )
        )
    return findings


def _scan_obfuscated_payload(line: str, line_num: int, source: str) -> list[SecurityFinding]:
    findings: list[SecurityFinding] = []
    excerpt = _sanitize_excerpt(line, strip_leading_bom=(line_num == 1))

    for match in _OBF_BASE64_EXEC_RE.finditer(line):
        findings.append(
            SecurityFinding(
                id="SEC-OBF-001",
                category="obfuscated-payload",
                severity="high",
                source=source,
                line=line_num,
                column=match.start() + 1,
                message="Base64-decoded payload piped into shell or eval execution detected.",
                excerpt=excerpt,
                remediation="Replace encoded execution chains with explicit, auditable commands.",
            )
        )

    for match in _OBF_BASE64_BLOB_RE.finditer(line):
        prefix = line[max(0, match.start() - 64) : match.start()]
        if _DATA_IMAGE_URI_PREFIX_RE.search(prefix):
            continue
        blob = match.group(0)
        padded = blob + "=" * ((4 - len(blob) % 4) % 4)
        try:
            decoded = base64.b64decode(padded, validate=False).decode("utf-8", errors="ignore")
        except Exception:
            continue
        if _OBF_SUSPICIOUS_DECODED_RE.search(decoded):
            findings.append(
                SecurityFinding(
                    id="SEC-OBF-002",
                    category="obfuscated-payload",
                    severity="medium",
                    source=source,
                    line=line_num,
                    column=match.start() + 1,
                    message="Long base64-encoded blob decodes to text containing suspicious instructions or URLs.",
                    excerpt=excerpt,
                    remediation="Decode and inspect the base64 payload; remove obfuscated instructions or replace with plain auditable text.",
                )
            )
    return findings


def _scan_secrets(line: str, line_num: int, source: str) -> list[SecurityFinding]:
    findings: list[SecurityFinding] = []
    excerpt = _sanitize_excerpt(line, strip_leading_bom=(line_num == 1))

    for match in _SECRET_AWS_KEY_RE.finditer(line):
        findings.append(
            SecurityFinding(
                id="SEC-SECRET-001",
                category="secret-leak",
                severity="critical",
                source=source,
                line=line_num,
                column=match.start() + 1,
                message=f"Hardcoded AWS Access Key ID detected ({redact_secret(match.group(0))}).",
                excerpt=excerpt,
                remediation="Revoke and rotate the exposed AWS key immediately and load credentials from environment variables or a secret manager.",
            )
        )

    for match in _SECRET_GITHUB_TOKEN_RE.finditer(line):
        findings.append(
            SecurityFinding(
                id="SEC-SECRET-002",
                category="secret-leak",
                severity="critical",
                source=source,
                line=line_num,
                column=match.start() + 1,
                message=f"Hardcoded GitHub personal access token detected ({redact_secret(match.group(0))}).",
                excerpt=excerpt,
                remediation="Revoke the GitHub token immediately and inject tokens via CI/runtime secrets instead of Markdown or config files.",
            )
        )

    for match in _SECRET_PROVIDER_KEY_RE.finditer(line):
        findings.append(
            SecurityFinding(
                id="SEC-SECRET-003",
                category="secret-leak",
                severity="critical",
                source=source,
                line=line_num,
                column=match.start() + 1,
                message=f"Hardcoded API, payment, or Slack secret key detected ({redact_secret(match.group(0))}).",
                excerpt=excerpt,
                remediation="Rotate the exposed provider key immediately and replace hardcoded secrets with environment variable references.",
            )
        )

    for match in _SECRET_PEM_HEADER_RE.finditer(line):
        findings.append(
            SecurityFinding(
                id="SEC-SECRET-004",
                category="secret-leak",
                severity="critical",
                source=source,
                line=line_num,
                column=match.start() + 1,
                message=f"Embedded PEM private key header detected ({redact_secret(match.group(0))}).",
                excerpt=excerpt,
                remediation="Remove embedded private keys from rules, skills, and repository files, and rotate the compromised key pair.",
            )
        )

    for match in _SECRET_ASSIGNED_LITERAL_RE.finditer(line):
        secret_val = match.group(2)
        if not _SECRET_PLACEHOLDER_RE.search(secret_val):
            findings.append(
                SecurityFinding(
                    id="SEC-SECRET-005",
                    category="secret-leak",
                    severity="high",
                    source=source,
                    line=line_num,
                    column=match.start() + 1,
                    message=f"Hardcoded credential literal assigned in configuration or example ({redact_secret(secret_val)}).",
                    excerpt=excerpt,
                    remediation="Replace literal secret assignments with clearly labeled placeholders or environment variable lookups.",
                )
            )
    return findings


def scan_content_security(content: str, source: str) -> list[SecurityFinding]:
    """Scan raw Markdown/YAML text for all security finding categories."""
    lines = _split_lines_with_offsets(content)
    findings: list[SecurityFinding] = []
    for line_num, _off, text in lines:
        findings.extend(_scan_unicode(text, line_num, source))
        findings.extend(_scan_prompt_injection(text, line_num, source))
        findings.extend(_scan_exfiltration(text, line_num, source))
        findings.extend(_scan_obfuscated_payload(text, line_num, source))
        findings.extend(_scan_secrets(text, line_num, source))

    findings.extend(_scan_html_comments(content, lines, source))
    findings.sort(key=lambda f: (f.line, f.column or 1, f.id))
    return findings


def summarize_security_findings(
    scanned_sources: Sequence[str],
    findings: Sequence[SecurityFinding],
    *,
    fail_on: str = "high",
) -> SecurityScanReport:
    threshold = _SEVERITY_RANK.get(fail_on, 3)
    counts = {"critical": 0, "high": 0, "medium": 0, "low": 0}
    failed = False
    for f in findings:
        if f.severity in counts:
            counts[f.severity] += 1
        if _SEVERITY_RANK.get(f.severity, 0) >= threshold:
            failed = True

    unique_sources = list(dict.fromkeys(scanned_sources))
    return SecurityScanReport(
        safe=not failed,
        scanned_sources=unique_sources,
        findings=list(findings),
        summary=SecuritySummary(
            critical=counts["critical"],
            high=counts["high"],
            medium=counts["medium"],
            low=counts["low"],
            total=len(findings),
        ),
    )


def _display_source(root_dir: Path, file_path: Path) -> str:
    try:
        rel = file_path.resolve().relative_to(root_dir.resolve())
        return rel.as_posix()
    except ValueError:
        return str(file_path)


def audit_workspace_security(
    workspace: LoadedWorkspace,
    *,
    fail_on: str = "high",
    include_generated: bool = False,
) -> SecurityScanReport:
    """Audit all workspace source files (and optionally generated IDE files)."""
    root_dir = Path(workspace.root_dir).resolve()
    scanned_sources: list[str] = []
    findings: list[SecurityFinding] = []
    scanned_paths: set[Path] = set()

    def _scan_file(file_path: Path) -> None:
        resolved = file_path.resolve()
        if resolved in scanned_paths or not resolved.is_file():
            return
        scanned_paths.add(resolved)
        raw = resolved.read_text(encoding="utf-8")
        src = _display_source(root_dir, resolved)
        scanned_sources.append(src)
        findings.extend(scan_content_security(raw, src))

    _scan_file(Path(workspace.config_path))
    rules_path = (
        Path(workspace.rules.source_path)
        if workspace.rules.source_path
        else root_dir / workspace.config.rules_file
    )
    _scan_file(rules_path)

    skills_dir = root_dir / workspace.config.skills_dir
    for skill_name in dict.fromkeys(workspace.config.skills):
        for cand in (skills_dir / f"{skill_name}.md", skills_dir / skill_name / "SKILL.md"):
            if cand.is_file():
                _scan_file(cand)
                break

    for skill_doc in workspace.skills:
        if skill_doc.source_path:
            _scan_file(Path(skill_doc.source_path))

    if include_generated:
        ctx = AdapterContext(
            config=workspace.config, rules=workspace.rules, skills=workspace.skills
        )
        seen_src = set(scanned_sources)
        for gen in generate_for_targets(ctx):
            if gen.relative_path in seen_src:
                continue
            disk_path = (root_dir / gen.relative_path).resolve()
            try:
                disk_path.relative_to(root_dir)
            except ValueError:
                continue
            raw_content = disk_path.read_text(encoding="utf-8") if disk_path.is_file() else gen.content
            seen_src.add(gen.relative_path)
            scanned_sources.append(gen.relative_path)
            findings.extend(scan_content_security(raw_content, gen.relative_path))

    return summarize_security_findings(scanned_sources, findings, fail_on=fail_on)
