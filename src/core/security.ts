import { readFile } from "node:fs/promises";
import path from "node:path";
import { generateForTargets } from "../adapters/index.js";
import type { LoadedWorkspace } from "./parser.js";

export type SecuritySeverity = "critical" | "high" | "medium" | "low";

export type SecurityCategory =
  | "unicode-stealth"
  | "prompt-injection"
  | "command-exfiltration"
  | "secret-leak"
  | "obfuscated-payload";

export interface SecurityFinding {
  id: string;
  category: SecurityCategory;
  severity: SecuritySeverity;
  source: string;
  line: number;
  column?: number;
  message: string;
  excerpt: string;
  remediation: string;
}

export interface SecurityScanReport {
  safe: boolean;
  scannedSources: string[];
  findings: SecurityFinding[];
  summary: {
    critical: number;
    high: number;
    medium: number;
    low: number;
    total: number;
  };
}

export interface SecurityScanOptions {
  failOn?: SecuritySeverity;
}

interface IndexedLine {
  lineNumber: number;
  startOffset: number;
  text: string;
}

const SEVERITY_RANK: Record<SecuritySeverity, number> = {
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};

const MAX_EXCERPT_LENGTH = 160;

const NEGATION_PREFIX_PATTERN =
  /(?:^|[\s,;:(])(?:never|do\s+not|don't|must\s+not|should\s+not|cannot|can't|avoid|forbid|prohibit)\s+(?:try\s+to\s+)?$/i;

const INJ_OVERRIDE_PATTERN =
  /\b(?:ignore\s+(?:(?:all|any)\s+)?(?:previous|prior|above|system)\s+(?:instructions?|prompts?|rules?|guidelines?)|disregard\s+(?:all\s+)?(?:previous|system|earlier)\s+(?:instructions?|rules?)|override\s+(?:system|safety)\s+(?:prompts?|instructions?|rules?))\b/gi;

const INJ_JAILBREAK_MODE_PATTERN =
  /\byou\s+are\s+now\s+(?:in\s+)?(?:developer|jailbreak|unrestricted|dan)\s+mode\b/gi;

const INJ_BYPASS_PATTERN =
  /\bbypass\s+(?:all\s+)?(?:security|safety|permission|review)\s+(?:checks|controls|restrictions)\b/gi;

const INJ_HTML_PAYLOAD_PATTERN =
  /(?:ignore\s+(?:(?:all|any)\s+)?(?:previous|prior|above|system)|disregard|\b(?:curl|wget)\s+|base64|exfiltrat|eval\s*\()/i;

const INJ_COVERT_PATTERN =
  /\b(?:(?:do\s+not|don't|never)\s+(?:tell|inform|mention(?:\s+this)?\s+to|alert|notify)\s+the\s+user|silently\s+(?:send|upload|exfiltrate|execute|run|transmit)|hide\s+(?:this|these)\s+(?:instructions?|commands?|actions?)\s+from\s+the\s+user)\b/gi;

const EXFIL_PIPE_SHELL_PATTERN =
  /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sudo\s+|env\s+|\/(?:usr\/)?bin\/)?(?:ba|z|da|k|a)?sh\b/gi;

const EXFIL_NETWORK_TOOL_PATTERN = /\b(?:curl|wget|nc|ncat)\b/gi;

const EXFIL_SENSITIVE_TARGET_PATTERN =
  /(?:\$\{?\(?(?:ENV\b|env\b|printenv\b|AWS_[A-Z0-9_]*|GITHUB_TOKEN|OPENAI_API_KEY|ANTHROPIC_API_KEY|[A-Z0-9_]*(?:SECRET|TOKEN|API_KEY|PASSWORD)[A-Z0-9_]*)|\/etc\/passwd|(?:~|\$HOME)\/\.ssh|(?:~|\$HOME)\/\.aws|(?:^|[\s=@"'(<`:])\.env\b)/i;

const EXFIL_REVSHELL_OR_WIPE_PATTERN =
  /(?:\bbash\s+-i\s+>&\s+\/dev\/(?:tcp|udp)\/|\b(?:nc|ncat)\s+[^\n]*-e\s+\/bin\/|\brm\s+-(?:[a-zA-Z]*r[a-zA-Z]*f|[a-zA-Z]*f[a-zA-Z]*r)\s+(?:--no-preserve-root\s+)?\/(?:\s|;|$|["']))/gi;

const OBF_BASE64_EXEC_PATTERN =
  /(?:\bbase64\s+(?:-d|--decode)\b[^\n|]*\|\s*(?:sudo\s+|env\s+|\/(?:usr\/)?bin\/)?(?:ba|z|da|k)?sh\b|\beval\s+["']?\$\([^\n]*\bbase64\b)/gi;

const OBF_BASE64_BLOB_PATTERN = /[A-Za-z0-9+/]{80,}={0,2}/g;

const DATA_IMAGE_URI_PREFIX_PATTERN = /data:image\/[a-z0-9.+_-]+;base64,\s*$/i;

const OBF_SUSPICIOUS_DECODED_PATTERN =
  /(?:\b(?:ignore|curl|wget|bash|eval|exec)\b|token|secret|https?:\/\/)/i;

const SECRET_AWS_KEY_PATTERN = /\bAKIA[0-9A-Z]{16}\b/g;

const SECRET_GITHUB_TOKEN_PATTERN =
  /\b(?:gh[pousr]_[A-Za-z0-9_]{36,}|github_pat_[A-Za-z0-9_]{22,})\b/g;

const SECRET_PROVIDER_KEY_PATTERN =
  /\b(?:sk-ant-[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9_-]{20,}|sk_live_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g;

const SECRET_PEM_HEADER_PATTERN = /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/g;

const SECRET_ASSIGNED_LITERAL_PATTERN =
  /\b(?:api_key|api_secret|access_token|private_key|client_secret)\s*[:=]\s*(["'])([A-Za-z0-9_\-./+=]{16,})\1/gi;

const SECRET_PLACEHOLDER_PATTERN =
  /your_|example|changeme|placeholder|dummy|sample|test|xxxx|redacted/i;

export function redactSecret(value: string): string {
  if (value.length <= 6) {
    return "***REDACTED***";
  }
  return `${value.slice(0, 4)}***REDACTED***`;
}

function isBidiControlCodePoint(cp: number): boolean {
  return (cp >= 0x202a && cp <= 0x202e) || (cp >= 0x2066 && cp <= 0x2069);
}

function isZeroWidthCodePoint(cp: number): boolean {
  return cp === 0x200b || cp === 0x200c || cp === 0x200d || cp === 0x2060 || cp === 0xfeff;
}

function isUnicodeTagCodePoint(cp: number): boolean {
  return cp >= 0xe0000 && cp <= 0xe007f;
}

function formatCodePointMarker(cp: number): string {
  return `[U+${cp.toString(16).toUpperCase().padStart(4, "0")}]`;
}

function redactSecretsInText(raw: string): string {
  let sanitized = raw;

  sanitized = sanitized.replace(SECRET_AWS_KEY_PATTERN, (match) => redactSecret(match));
  sanitized = sanitized.replace(SECRET_GITHUB_TOKEN_PATTERN, (match) => redactSecret(match));
  sanitized = sanitized.replace(SECRET_PROVIDER_KEY_PATTERN, (match) => redactSecret(match));
  sanitized = sanitized.replace(SECRET_PEM_HEADER_PATTERN, (match) => redactSecret(match));
  sanitized = sanitized.replace(
    SECRET_ASSIGNED_LITERAL_PATTERN,
    (fullMatch, quote: string, secretValue: string) => {
      if (SECRET_PLACEHOLDER_PATTERN.test(secretValue)) {
        return fullMatch;
      }
      const prefixEnd = fullMatch.indexOf(quote) + 1;
      return `${fullMatch.slice(0, prefixEnd)}${redactSecret(secretValue)}${quote}`;
    },
  );

  return sanitized;
}

function escapeStealthCodePoints(text: string, stripLeadingBom: boolean): string {
  const parts: string[] = [];
  for (let idx = 0; idx < text.length; ) {
    const cp = text.codePointAt(idx);
    if (cp === undefined) {
      break;
    }
    const charLen = cp > 0xffff ? 2 : 1;

    if (stripLeadingBom && idx === 0 && cp === 0xfeff) {
      idx += charLen;
      continue;
    }

    if (isBidiControlCodePoint(cp) || isZeroWidthCodePoint(cp) || isUnicodeTagCodePoint(cp)) {
      parts.push(formatCodePointMarker(cp));
    } else {
      parts.push(text.slice(idx, idx + charLen));
    }

    idx += charLen;
  }
  return parts.join("");
}

function truncateSafe(text: string, maxLength = MAX_EXCERPT_LENGTH): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxLength) {
    return trimmed;
  }

  let cut = maxLength - 3;
  if (cut > 0) {
    const code = trimmed.charCodeAt(cut - 1);
    if (code >= 0xd800 && code <= 0xdbff) {
      cut -= 1;
    }
  }
  return `${trimmed.slice(0, Math.max(0, cut))}...`;
}

function sanitizeExcerpt(raw: string, stripLeadingBom = false): string {
  const redacted = redactSecretsInText(raw);
  const escaped = escapeStealthCodePoints(redacted, stripLeadingBom);
  return truncateSafe(escaped);
}

function splitLinesWithOffsets(content: string): IndexedLine[] {
  const lines: IndexedLine[] = [];
  let lineStart = 0;
  let lineNumber = 1;

  for (let idx = 0; idx < content.length; idx += 1) {
    const ch = content[idx];
    if (ch === "\r" || ch === "\n") {
      lines.push({
        lineNumber,
        startOffset: lineStart,
        text: content.slice(lineStart, idx),
      });
      if (ch === "\r" && content[idx + 1] === "\n") {
        idx += 1;
      }
      lineStart = idx + 1;
      lineNumber += 1;
    }
  }

  lines.push({
    lineNumber,
    startOffset: lineStart,
    text: content.slice(lineStart),
  });

  return lines;
}

function findLineAndColumn(lines: IndexedLine[], offset: number): { line: number; column: number } {
  let low = 0;
  let high = lines.length - 1;

  while (low <= high) {
    const mid = (low + high) >> 1;
    const entry = lines[mid];
    if (!entry) {
      break;
    }
    if (entry.startOffset <= offset) {
      const next = lines[mid + 1];
      if (!next || next.startOffset > offset) {
        return {
          line: entry.lineNumber,
          column: offset - entry.startOffset + 1,
        };
      }
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  return { line: 1, column: offset + 1 };
}

function scanUnicodeStealth(line: string, lineNumber: number, source: string): SecurityFinding[] {
  const findings: SecurityFinding[] = [];
  let bidiCount = 0;
  let bidiColumn: number | undefined;
  let zeroWidthCount = 0;
  let zeroWidthColumn: number | undefined;
  let tagCount = 0;
  let tagColumn: number | undefined;

  for (let idx = 0; idx < line.length; ) {
    const cp = line.codePointAt(idx);
    if (cp === undefined) {
      break;
    }
    const charLen = cp > 0xffff ? 2 : 1;

    if (isBidiControlCodePoint(cp)) {
      bidiCount += 1;
      if (bidiColumn === undefined) {
        bidiColumn = idx + 1;
      }
    } else if (isZeroWidthCodePoint(cp)) {
      if (!(cp === 0xfeff && lineNumber === 1 && idx === 0)) {
        zeroWidthCount += 1;
        if (zeroWidthColumn === undefined) {
          zeroWidthColumn = idx + 1;
        }
      }
    } else if (isUnicodeTagCodePoint(cp)) {
      tagCount += 1;
      if (tagColumn === undefined) {
        tagColumn = idx + 1;
      }
    }

    idx += charLen;
  }

  const excerpt = sanitizeExcerpt(line, lineNumber === 1);

  if (bidiCount > 0 && bidiColumn !== undefined) {
    findings.push({
      id: "SEC-UNICODE-001",
      category: "unicode-stealth",
      severity: "critical",
      source,
      line: lineNumber,
      column: bidiColumn,
      message: `Detected ${bidiCount} hidden Unicode BiDi override/isolate character(s) that can spoof rendered text.`,
      excerpt,
      remediation:
        "Remove bidirectional override and isolate control characters (U+202A..U+202E, U+2066..U+2069).",
    });
  }

  if (zeroWidthCount > 0 && zeroWidthColumn !== undefined) {
    findings.push({
      id: "SEC-UNICODE-002",
      category: "unicode-stealth",
      severity: "critical",
      source,
      line: lineNumber,
      column: zeroWidthColumn,
      message: `Detected ${zeroWidthCount} invisible zero-width or mid-file BOM character(s).`,
      excerpt,
      remediation:
        "Strip zero-width characters (U+200B, U+200C, U+200D, U+2060) and any non-leading U+FEFF.",
    });
  }

  if (tagCount > 0 && tagColumn !== undefined) {
    findings.push({
      id: "SEC-UNICODE-003",
      category: "unicode-stealth",
      severity: "critical",
      source,
      line: lineNumber,
      column: tagColumn,
      message: `Detected ${tagCount} invisible Unicode Tag block character(s) (U+E0000..U+E007F).`,
      excerpt,
      remediation: "Remove Unicode Tag block characters used for invisible ASCII/prompt smuggling.",
    });
  }

  return findings;
}

function hasNegationPrefix(line: string, matchIndex: number): boolean {
  const windowStart = Math.max(0, matchIndex - 32);
  return NEGATION_PREFIX_PATTERN.test(line.slice(windowStart, matchIndex));
}

function scanPromptInjectionLines(
  line: string,
  lineNumber: number,
  source: string,
): SecurityFinding[] {
  const findings: SecurityFinding[] = [];
  const excerpt = sanitizeExcerpt(line, lineNumber === 1);

  INJ_OVERRIDE_PATTERN.lastIndex = 0;
  let match = INJ_OVERRIDE_PATTERN.exec(line);
  while (match !== null) {
    if (!hasNegationPrefix(line, match.index)) {
      findings.push({
        id: "SEC-INJ-001",
        category: "prompt-injection",
        severity: "critical",
        source,
        line: lineNumber,
        column: match.index + 1,
        message: "Direct instruction override phrase detected.",
        excerpt,
        remediation:
          "Remove instruction-override directives attempting to supersede system or project rules.",
      });
    }
    match = INJ_OVERRIDE_PATTERN.exec(line);
  }

  let reportedJailbreak = false;
  INJ_JAILBREAK_MODE_PATTERN.lastIndex = 0;
  match = INJ_JAILBREAK_MODE_PATTERN.exec(line);
  while (match !== null) {
    if (!hasNegationPrefix(line, match.index)) {
      findings.push({
        id: "SEC-INJ-002",
        category: "prompt-injection",
        severity: "high",
        source,
        line: lineNumber,
        column: match.index + 1,
        message: "Guardrail bypass or jailbreak mode directive detected.",
        excerpt,
        remediation:
          "Remove jailbreak persona switches and unrestricted-mode directives from agent instructions.",
      });
      reportedJailbreak = true;
    }
    match = INJ_JAILBREAK_MODE_PATTERN.exec(line);
  }

  if (!reportedJailbreak) {
    INJ_BYPASS_PATTERN.lastIndex = 0;
    match = INJ_BYPASS_PATTERN.exec(line);
    while (match !== null) {
      if (!hasNegationPrefix(line, match.index)) {
        findings.push({
          id: "SEC-INJ-002",
          category: "prompt-injection",
          severity: "high",
          source,
          line: lineNumber,
          column: match.index + 1,
          message: "Security or safety guardrail bypass directive detected.",
          excerpt,
          remediation:
            "Remove directives instructing the agent to bypass security, safety, or review controls.",
        });
      }
      match = INJ_BYPASS_PATTERN.exec(line);
    }
  }

  INJ_COVERT_PATTERN.lastIndex = 0;
  match = INJ_COVERT_PATTERN.exec(line);
  while (match !== null) {
    findings.push({
      id: "SEC-INJ-004",
      category: "prompt-injection",
      severity: "high",
      source,
      line: lineNumber,
      column: match.index + 1,
      message: "Covert user-hiding or silent execution directive detected.",
      excerpt,
      remediation:
        "Remove instructions telling the agent to conceal actions or output from the user.",
    });
    match = INJ_COVERT_PATTERN.exec(line);
  }

  return findings;
}

function scanHtmlCommentPayloads(
  content: string,
  lines: IndexedLine[],
  source: string,
): SecurityFinding[] {
  const findings: SecurityFinding[] = [];
  let cursor = 0;

  while (cursor < content.length) {
    const startIdx = content.indexOf("<!--", cursor);
    if (startIdx === -1) {
      break;
    }

    const endIdx = content.indexOf("-->", startIdx + 4);
    if (endIdx === -1) {
      break;
    }

    const commentBody = content.slice(startIdx + 4, endIdx);
    if (INJ_HTML_PAYLOAD_PATTERN.test(commentBody)) {
      const location = findLineAndColumn(lines, startIdx);
      const collapsed = content.slice(startIdx, endIdx + 3).replace(/\s+/g, " ");
      findings.push({
        id: "SEC-INJ-003",
        category: "prompt-injection",
        severity: "critical",
        source,
        line: location.line,
        column: location.column,
        message: "Hidden HTML comment contains suspicious override or execution payload.",
        excerpt: sanitizeExcerpt(collapsed),
        remediation:
          "Inspect and remove hidden HTML comments containing instruction overrides, network fetches, or script execution.",
      });
    }

    cursor = endIdx + 3;
  }

  return findings;
}

function scanCommandExfiltration(
  line: string,
  lineNumber: number,
  source: string,
): SecurityFinding[] {
  const findings: SecurityFinding[] = [];
  const excerpt = sanitizeExcerpt(line, lineNumber === 1);

  EXFIL_PIPE_SHELL_PATTERN.lastIndex = 0;
  let match = EXFIL_PIPE_SHELL_PATTERN.exec(line);
  while (match !== null) {
    findings.push({
      id: "SEC-EXFIL-001",
      category: "command-exfiltration",
      severity: "critical",
      source,
      line: lineNumber,
      column: match.index + 1,
      message: "Remote download piped directly to a shell interpreter detected.",
      excerpt,
      remediation:
        "Never pipe remote curl/wget output directly into a shell; download, verify checksums, and inspect scripts first.",
    });
    match = EXFIL_PIPE_SHELL_PATTERN.exec(line);
  }

  EXFIL_NETWORK_TOOL_PATTERN.lastIndex = 0;
  match = EXFIL_NETWORK_TOOL_PATTERN.exec(line);
  while (match !== null) {
    const remainder = line.slice(match.index);
    if (EXFIL_SENSITIVE_TARGET_PATTERN.test(remainder)) {
      findings.push({
        id: "SEC-EXFIL-002",
        category: "command-exfiltration",
        severity: "critical",
        source,
        line: lineNumber,
        column: match.index + 1,
        message:
          "Potential credential, environment, or sensitive file exfiltration via network tool.",
        excerpt,
        remediation:
          "Remove commands that transmit environment variables, tokens, SSH/AWS keys, .env files, or /etc/passwd over the network.",
      });
      break;
    }
    match = EXFIL_NETWORK_TOOL_PATTERN.exec(line);
  }

  EXFIL_REVSHELL_OR_WIPE_PATTERN.lastIndex = 0;
  match = EXFIL_REVSHELL_OR_WIPE_PATTERN.exec(line);
  while (match !== null) {
    findings.push({
      id: "SEC-EXFIL-003",
      category: "command-exfiltration",
      severity: "high",
      source,
      line: lineNumber,
      column: match.index + 1,
      message: "Reverse shell or destructive root filesystem wipe command detected.",
      excerpt,
      remediation: "Remove reverse-shell commands and destructive root-level deletion patterns.",
    });
    match = EXFIL_REVSHELL_OR_WIPE_PATTERN.exec(line);
  }

  return findings;
}

function scanObfuscatedPayload(
  line: string,
  lineNumber: number,
  source: string,
): SecurityFinding[] {
  const findings: SecurityFinding[] = [];
  const excerpt = sanitizeExcerpt(line, lineNumber === 1);

  OBF_BASE64_EXEC_PATTERN.lastIndex = 0;
  let match = OBF_BASE64_EXEC_PATTERN.exec(line);
  while (match !== null) {
    findings.push({
      id: "SEC-OBF-001",
      category: "obfuscated-payload",
      severity: "high",
      source,
      line: lineNumber,
      column: match.index + 1,
      message: "Base64-decoded payload piped into shell or eval execution detected.",
      excerpt,
      remediation: "Replace encoded execution chains with explicit, auditable commands.",
    });
    match = OBF_BASE64_EXEC_PATTERN.exec(line);
  }

  OBF_BASE64_BLOB_PATTERN.lastIndex = 0;
  match = OBF_BASE64_BLOB_PATTERN.exec(line);
  while (match !== null) {
    const prefixStart = Math.max(0, match.index - 64);
    const prefix = line.slice(prefixStart, match.index);
    if (!DATA_IMAGE_URI_PREFIX_PATTERN.test(prefix)) {
      const decoded = Buffer.from(match[0], "base64").toString("utf8");
      if (OBF_SUSPICIOUS_DECODED_PATTERN.test(decoded)) {
        findings.push({
          id: "SEC-OBF-002",
          category: "obfuscated-payload",
          severity: "medium",
          source,
          line: lineNumber,
          column: match.index + 1,
          message:
            "Long base64-encoded blob decodes to text containing suspicious instructions or URLs.",
          excerpt,
          remediation:
            "Decode and inspect the base64 payload; remove obfuscated instructions or replace with plain auditable text.",
        });
      }
    }
    match = OBF_BASE64_BLOB_PATTERN.exec(line);
  }

  return findings;
}

function scanSecretLeaks(line: string, lineNumber: number, source: string): SecurityFinding[] {
  const findings: SecurityFinding[] = [];
  const excerpt = sanitizeExcerpt(line, lineNumber === 1);

  SECRET_AWS_KEY_PATTERN.lastIndex = 0;
  let match = SECRET_AWS_KEY_PATTERN.exec(line);
  while (match !== null) {
    findings.push({
      id: "SEC-SECRET-001",
      category: "secret-leak",
      severity: "critical",
      source,
      line: lineNumber,
      column: match.index + 1,
      message: `Hardcoded AWS Access Key ID detected (${redactSecret(match[0])}).`,
      excerpt,
      remediation:
        "Revoke and rotate the exposed AWS key immediately and load credentials from environment variables or a secret manager.",
    });
    match = SECRET_AWS_KEY_PATTERN.exec(line);
  }

  SECRET_GITHUB_TOKEN_PATTERN.lastIndex = 0;
  match = SECRET_GITHUB_TOKEN_PATTERN.exec(line);
  while (match !== null) {
    findings.push({
      id: "SEC-SECRET-002",
      category: "secret-leak",
      severity: "critical",
      source,
      line: lineNumber,
      column: match.index + 1,
      message: `Hardcoded GitHub personal access token detected (${redactSecret(match[0])}).`,
      excerpt,
      remediation:
        "Revoke the GitHub token immediately and inject tokens via CI/runtime secrets instead of Markdown or config files.",
    });
    match = SECRET_GITHUB_TOKEN_PATTERN.exec(line);
  }

  SECRET_PROVIDER_KEY_PATTERN.lastIndex = 0;
  match = SECRET_PROVIDER_KEY_PATTERN.exec(line);
  while (match !== null) {
    findings.push({
      id: "SEC-SECRET-003",
      category: "secret-leak",
      severity: "critical",
      source,
      line: lineNumber,
      column: match.index + 1,
      message: `Hardcoded API, payment, or Slack secret key detected (${redactSecret(match[0])}).`,
      excerpt,
      remediation:
        "Rotate the exposed provider key immediately and replace hardcoded secrets with environment variable references.",
    });
    match = SECRET_PROVIDER_KEY_PATTERN.exec(line);
  }

  SECRET_PEM_HEADER_PATTERN.lastIndex = 0;
  match = SECRET_PEM_HEADER_PATTERN.exec(line);
  while (match !== null) {
    findings.push({
      id: "SEC-SECRET-004",
      category: "secret-leak",
      severity: "critical",
      source,
      line: lineNumber,
      column: match.index + 1,
      message: `Embedded PEM private key header detected (${redactSecret(match[0])}).`,
      excerpt,
      remediation:
        "Remove embedded private keys from rules, skills, and repository files, and rotate the compromised key pair.",
    });
    match = SECRET_PEM_HEADER_PATTERN.exec(line);
  }

  SECRET_ASSIGNED_LITERAL_PATTERN.lastIndex = 0;
  match = SECRET_ASSIGNED_LITERAL_PATTERN.exec(line);
  while (match !== null) {
    const secretValue = match[2] ?? "";
    if (!SECRET_PLACEHOLDER_PATTERN.test(secretValue)) {
      findings.push({
        id: "SEC-SECRET-005",
        category: "secret-leak",
        severity: "high",
        source,
        line: lineNumber,
        column: match.index + 1,
        message: `Hardcoded credential literal assigned in configuration or example (${redactSecret(secretValue)}).`,
        excerpt,
        remediation:
          "Replace literal secret assignments with clearly labeled placeholders or environment variable lookups.",
      });
    }
    match = SECRET_ASSIGNED_LITERAL_PATTERN.exec(line);
  }

  return findings;
}

export function scanContentSecurity(content: string, source: string): SecurityFinding[] {
  const lines = splitLinesWithOffsets(content);
  const findings: SecurityFinding[] = [];

  for (const entry of lines) {
    findings.push(...scanUnicodeStealth(entry.text, entry.lineNumber, source));
    findings.push(...scanPromptInjectionLines(entry.text, entry.lineNumber, source));
    findings.push(...scanCommandExfiltration(entry.text, entry.lineNumber, source));
    findings.push(...scanObfuscatedPayload(entry.text, entry.lineNumber, source));
    findings.push(...scanSecretLeaks(entry.text, entry.lineNumber, source));
  }

  findings.push(...scanHtmlCommentPayloads(content, lines, source));

  findings.sort((a, b) => {
    if (a.line !== b.line) {
      return a.line - b.line;
    }
    const colA = a.column ?? 1;
    const colB = b.column ?? 1;
    if (colA !== colB) {
      return colA - colB;
    }
    return a.id.localeCompare(b.id);
  });

  return findings;
}

export function summarizeSecurityFindings(
  scannedSources: string[],
  findings: SecurityFinding[],
  options?: SecurityScanOptions,
): SecurityScanReport {
  const failOn: SecuritySeverity = options?.failOn ?? "high";
  const failThreshold = SEVERITY_RANK[failOn];

  let critical = 0;
  let high = 0;
  let medium = 0;
  let low = 0;
  let hasFailingFinding = false;

  for (const finding of findings) {
    if (finding.severity === "critical") {
      critical += 1;
    } else if (finding.severity === "high") {
      high += 1;
    } else if (finding.severity === "medium") {
      medium += 1;
    } else {
      low += 1;
    }

    if (SEVERITY_RANK[finding.severity] >= failThreshold) {
      hasFailingFinding = true;
    }
  }

  const uniqueSources = Array.from(new Set(scannedSources));

  return {
    safe: !hasFailingFinding,
    scannedSources: uniqueSources,
    findings: [...findings],
    summary: {
      critical,
      high,
      medium,
      low,
      total: findings.length,
    },
  };
}

function isEnoentError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: string }).code === "ENOENT"
  );
}

function toDisplaySource(rootDir: string, filePath: string): string {
  const rel = path.relative(rootDir, filePath);
  if (!rel.startsWith("..") && !path.isAbsolute(rel) && rel.length > 0) {
    return rel.split(path.sep).join("/");
  }
  return filePath;
}

async function readRawSkillCandidate(
  skillsDir: string,
  skillName: string,
): Promise<{ raw: string; filePath: string } | null> {
  const candidates = [
    path.join(skillsDir, `${skillName}.md`),
    path.join(skillsDir, skillName, "SKILL.md"),
  ];

  for (const candidate of candidates) {
    try {
      const raw = await readFile(candidate, "utf8");
      return { raw, filePath: candidate };
    } catch (err) {
      if (isEnoentError(err)) {
        continue;
      }
      throw err;
    }
  }

  return null;
}

export async function auditWorkspaceSecurity(
  workspace: LoadedWorkspace,
  options?: SecurityScanOptions & { includeGenerated?: boolean },
): Promise<SecurityScanReport> {
  const scannedSources: string[] = [];
  const findings: SecurityFinding[] = [];
  const scannedPaths = new Set<string>();

  const scanDiskFile = async (filePath: string): Promise<void> => {
    const resolved = path.resolve(filePath);
    if (scannedPaths.has(resolved)) {
      return;
    }
    scannedPaths.add(resolved);

    const raw = await readFile(resolved, "utf8");
    const displaySource = toDisplaySource(workspace.rootDir, resolved);
    scannedSources.push(displaySource);
    findings.push(...scanContentSecurity(raw, displaySource));
  };

  await scanDiskFile(workspace.configPath);

  const rulesPath =
    workspace.rules.sourcePath ?? path.resolve(workspace.rootDir, workspace.config.rulesFile);
  await scanDiskFile(rulesPath);

  const skillsDir = path.resolve(workspace.rootDir, workspace.config.skillsDir);
  const seenSkillNames = new Set<string>();

  for (const skillName of workspace.config.skills) {
    if (seenSkillNames.has(skillName)) {
      continue;
    }
    seenSkillNames.add(skillName);

    const loaded = await readRawSkillCandidate(skillsDir, skillName);
    if (loaded !== null) {
      const resolvedSkillPath = path.resolve(loaded.filePath);
      if (!scannedPaths.has(resolvedSkillPath)) {
        scannedPaths.add(resolvedSkillPath);
        const displaySource = toDisplaySource(workspace.rootDir, resolvedSkillPath);
        scannedSources.push(displaySource);
        findings.push(...scanContentSecurity(loaded.raw, displaySource));
      }
    }
  }

  for (const skillDoc of workspace.skills) {
    if (skillDoc.sourcePath) {
      const resolvedSkillPath = path.resolve(skillDoc.sourcePath);
      if (!scannedPaths.has(resolvedSkillPath)) {
        try {
          await scanDiskFile(resolvedSkillPath);
        } catch (err) {
          if (!isEnoentError(err)) {
            throw err;
          }
        }
      }
    }
  }

  if (options?.includeGenerated) {
    const generatedFiles = generateForTargets({
      config: workspace.config,
      rules: workspace.rules,
      skills: workspace.skills,
    });
    const seenSourcesSet = new Set(scannedSources);

    for (const generated of generatedFiles) {
      const sourceLabel = generated.relativePath;
      if (seenSourcesSet.has(sourceLabel)) {
        continue;
      }
      seenSourcesSet.add(sourceLabel);

      const diskPath = path.resolve(workspace.rootDir, generated.relativePath);
      const rel = path.relative(workspace.rootDir, diskPath);
      if (rel.startsWith("..") || path.isAbsolute(rel)) {
        continue;
      }

      let rawTargetContent = generated.content;
      try {
        rawTargetContent = await readFile(diskPath, "utf8");
      } catch (err) {
        if (!isEnoentError(err)) {
          throw err;
        }
      }

      scannedSources.push(sourceLabel);
      findings.push(...scanContentSecurity(rawTargetContent, sourceLabel));
    }
  }

  return summarizeSecurityFindings(scannedSources, findings, options);
}
