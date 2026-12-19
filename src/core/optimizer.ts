import { computeLineDiff } from "./diff.js";
import { estimateTokens } from "./tokens.js";

export interface OptimizationStats {
  originalBytes: number;
  optimizedBytes: number;
  originalLines: number;
  optimizedLines: number;
  originalTokens: number;
  optimizedTokens: number;
  savedTokens: number;
  savedPercent: number;
  duplicateLinesRemoved: number;
  blankLinesCollapsed: number;
  trailingWhitespaceTrimmed: number;
  fillerPhrasesTrimmed: number;
}

export interface OptimizationResult {
  original: string;
  optimized: string;
  changed: boolean;
  stats: OptimizationStats;
  diff: ReturnType<typeof computeLineDiff>;
}

interface FillerRule {
  pattern: RegExp;
  replacement: string;
  capitalizeNext: boolean;
}

// Ordered from most specific to least specific so replacements are deterministic and idempotent.
const FILLER_PREFIX_RULES: FillerRule[] = [
  { pattern: /^please make sure to always\s+/i, replacement: "Always ", capitalizeNext: false },
  {
    pattern: /^please make sure that you always\s+/i,
    replacement: "Always ",
    capitalizeNext: false,
  },
  { pattern: /^please ensure that you always\s+/i, replacement: "Always ", capitalizeNext: false },
  { pattern: /^please ensure to always\s+/i, replacement: "Always ", capitalizeNext: false },
  {
    pattern: /^it is very important that you always\s+/i,
    replacement: "Always ",
    capitalizeNext: false,
  },
  {
    pattern: /^it is important that you always\s+/i,
    replacement: "Always ",
    capitalizeNext: false,
  },
  {
    pattern: /^it is crucial that you always\s+/i,
    replacement: "Always ",
    capitalizeNext: false,
  },
  {
    pattern: /^it is essential that you always\s+/i,
    replacement: "Always ",
    capitalizeNext: false,
  },
  { pattern: /^you should always make sure to\s+/i, replacement: "Always ", capitalizeNext: false },
  { pattern: /^make sure that you always\s+/i, replacement: "Always ", capitalizeNext: false },
  { pattern: /^make sure to always\s+/i, replacement: "Always ", capitalizeNext: false },
  { pattern: /^always make sure to\s+/i, replacement: "Always ", capitalizeNext: false },
  { pattern: /^remember to always\s+/i, replacement: "Always ", capitalizeNext: false },
  { pattern: /^be sure to always\s+/i, replacement: "Always ", capitalizeNext: false },
  { pattern: /^please always\s+/i, replacement: "Always ", capitalizeNext: false },
  { pattern: /^please never\s+/i, replacement: "Never ", capitalizeNext: false },
  { pattern: /^please ensure that you\s+/i, replacement: "Ensure ", capitalizeNext: false },
  { pattern: /^please ensure to\s+/i, replacement: "Ensure ", capitalizeNext: false },
  { pattern: /^it is very important that you\s+/i, replacement: "", capitalizeNext: true },
  { pattern: /^it is important that you\s+/i, replacement: "", capitalizeNext: true },
  { pattern: /^it is crucial that you\s+/i, replacement: "", capitalizeNext: true },
  { pattern: /^it is essential that you\s+/i, replacement: "", capitalizeNext: true },
  { pattern: /^please make sure that you\s+/i, replacement: "", capitalizeNext: true },
  { pattern: /^please make sure to\s+/i, replacement: "", capitalizeNext: true },
  { pattern: /^please be sure to\s+/i, replacement: "", capitalizeNext: true },
  { pattern: /^please note that\s+/i, replacement: "", capitalizeNext: true },
];

const LIST_PREFIX_PATTERN =
  /^([ \t]*(?:>[ \t]*)*(?:(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)?)(.*)$/;
const BULLET_LINE_PATTERN = /^([ \t]*)(?:[-*+]|\d+[.)])[ \t]+\S/;
const HEADING_PATTERN = /^ {0,3}#{1,6}[ \t]+/;
const HORIZONTAL_RULE_PATTERN = /^ {0,3}(?:(?:-[ \t]*){3,}|(?:_[ \t]*){3,}|(?:\*[ \t]*){3,})$/;
const TABLE_ROW_PATTERN = /^ {0,3}\|/;
const HTML_LINE_PATTERN = /^ {0,3}(?:<!--|<\/?[a-zA-Z])/;
const EMPTY_BLOCKQUOTE_PATTERN = /^ {0,3}>[ \t]*$/;

interface TaggedLine {
  text: string;
  protected: boolean;
}

function countLines(text: string): number {
  if (text.length === 0) {
    return 0;
  }
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const stripped = normalized.endsWith("\n") ? normalized.slice(0, -1) : normalized;
  return stripped.split("\n").length;
}

function capitalizeLeadingLetter(text: string): string {
  const first = text.charAt(0);
  if (first >= "a" && first <= "z") {
    return first.toUpperCase() + text.slice(1);
  }
  return text;
}

function trimFillerPrefixes(line: string): { text: string; trimmedCount: number } {
  if (
    HEADING_PATTERN.test(line) ||
    HORIZONTAL_RULE_PATTERN.test(line) ||
    TABLE_ROW_PATTERN.test(line) ||
    HTML_LINE_PATTERN.test(line)
  ) {
    return { text: line, trimmedCount: 0 };
  }

  const prefixMatch = LIST_PREFIX_PATTERN.exec(line);
  if (prefixMatch === null) {
    return { text: line, trimmedCount: 0 };
  }

  const prefix = prefixMatch[1] ?? "";
  let body = prefixMatch[2] ?? "";
  let trimmedCount = 0;

  for (let pass = 0; pass < 8; pass += 1) {
    let matchedAny = false;
    for (const rule of FILLER_PREFIX_RULES) {
      const match = rule.pattern.exec(body);
      if (match !== null) {
        const remainder = body.slice(match[0].length);
        if (remainder.length === 0) {
          continue;
        }
        body =
          rule.replacement + (rule.capitalizeNext ? capitalizeLeadingLetter(remainder) : remainder);
        trimmedCount += 1;
        matchedAny = true;
        break;
      }
    }
    if (!matchedAny) {
      break;
    }
  }

  return {
    text: trimmedCount > 0 ? `${prefix}${body}` : line,
    trimmedCount,
  };
}

function isStructuralLine(line: string): boolean {
  return (
    HEADING_PATTERN.test(line) ||
    HORIZONTAL_RULE_PATTERN.test(line) ||
    TABLE_ROW_PATTERN.test(line) ||
    HTML_LINE_PATTERN.test(line) ||
    EMPTY_BLOCKQUOTE_PATTERN.test(line)
  );
}

function detectFrontmatterEndIndex(lines: string[]): number {
  if (lines.length === 0 || !/^---[ \t]*$/.test(lines[0] ?? "")) {
    return -1;
  }
  for (let i = 1; i < lines.length; i += 1) {
    if (/^---[ \t]*$/.test(lines[i] ?? "")) {
      return i;
    }
  }
  return -1;
}

export function optimizeRulesMarkdown(rawMarkdown: string): OptimizationResult {
  if (rawMarkdown.length === 0) {
    return {
      original: rawMarkdown,
      optimized: "",
      changed: false,
      stats: {
        originalBytes: 0,
        optimizedBytes: 0,
        originalLines: 0,
        optimizedLines: 0,
        originalTokens: 0,
        optimizedTokens: 0,
        savedTokens: 0,
        savedPercent: 0,
        duplicateLinesRemoved: 0,
        blankLinesCollapsed: 0,
        trailingWhitespaceTrimmed: 0,
        fillerPhrasesTrimmed: 0,
      },
      diff: computeLineDiff("", ""),
    };
  }

  const normalized = rawMarkdown.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const hasTrailingNewline = normalized.endsWith("\n");
  const rawLines = (hasTrailingNewline ? normalized.slice(0, -1) : normalized).split("\n");
  const frontmatterEndIndex = detectFrontmatterEndIndex(rawLines);

  let duplicateLinesRemoved = 0;
  let blankLinesCollapsed = 0;
  let trailingWhitespaceTrimmed = 0;
  let fillerPhrasesTrimmed = 0;

  let activeFence: { char: "`" | "~"; length: number } | null = null;
  let seenBulletsByIndent = new Map<number, Set<string>>();
  let seenDirectives = new Set<string>();

  const firstPassLines: TaggedLine[] = [];

  for (let i = 0; i < rawLines.length; i += 1) {
    const rawLine = rawLines[i] ?? "";

    // Preserve YAML frontmatter verbatim except trailing whitespace cleanup.
    if (frontmatterEndIndex !== -1 && i <= frontmatterEndIndex) {
      const trimmed = rawLine.replace(/[ \t]+$/, "");
      if (trimmed.length !== rawLine.length) {
        trailingWhitespaceTrimmed += 1;
      }
      firstPassLines.push({ text: trimmed, protected: true });
      continue;
    }

    // Preserve fenced code blocks completely verbatim.
    if (activeFence !== null) {
      firstPassLines.push({ text: rawLine, protected: true });
      const closePattern = new RegExp(`^ {0,3}${activeFence.char}{${activeFence.length},}[ \\t]*$`);
      if (closePattern.test(rawLine)) {
        activeFence = null;
      }
      continue;
    }

    const backtickFence = /^ {0,3}(`{3,})([^`]*)$/.exec(rawLine);
    if (backtickFence !== null) {
      activeFence = { char: "`", length: backtickFence[1].length };
      firstPassLines.push({ text: rawLine, protected: true });
      continue;
    }

    const tildeFence = /^ {0,3}(~{3,})(.*)$/.exec(rawLine);
    if (tildeFence !== null) {
      activeFence = { char: "~", length: tildeFence[1].length };
      firstPassLines.push({ text: rawLine, protected: true });
      continue;
    }

    let line = rawLine.replace(/[ \t]+$/, "");
    if (line.length !== rawLine.length) {
      trailingWhitespaceTrimmed += 1;
    }

    if (line.length === 0) {
      firstPassLines.push({ text: "", protected: false });
      continue;
    }

    if (HEADING_PATTERN.test(line)) {
      seenBulletsByIndent = new Map<number, Set<string>>();
      seenDirectives = new Set<string>();
      firstPassLines.push({ text: line, protected: false });
      continue;
    }

    if (isStructuralLine(line)) {
      firstPassLines.push({ text: line, protected: false });
      continue;
    }

    const fillerResult = trimFillerPrefixes(line);
    line = fillerResult.text;
    fillerPhrasesTrimmed += fillerResult.trimmedCount;

    const bulletMatch = BULLET_LINE_PATTERN.exec(line);
    if (bulletMatch !== null) {
      const indent = (bulletMatch[1] ?? "").length;
      for (const existingIndent of Array.from(seenBulletsByIndent.keys())) {
        if (existingIndent > indent) {
          seenBulletsByIndent.delete(existingIndent);
        }
      }

      let seenAtIndent = seenBulletsByIndent.get(indent);
      if (seenAtIndent === undefined) {
        seenAtIndent = new Set<string>();
        seenBulletsByIndent.set(indent, seenAtIndent);
      }

      if (seenAtIndent.has(line)) {
        duplicateLinesRemoved += 1;
        continue;
      }

      seenAtIndent.add(line);
      firstPassLines.push({ text: line, protected: false });
      continue;
    }

    // Deduplicate exact non-empty directive lines within the same section.
    if (seenDirectives.has(line)) {
      duplicateLinesRemoved += 1;
      continue;
    }
    seenDirectives.add(line);
    firstPassLines.push({ text: line, protected: false });
  }

  // Collapse runs of 2+ consecutive blank lines outside frontmatter/code blocks to 1 blank line.
  const collapsedLines: TaggedLine[] = [];
  let consecutiveBlanks = 0;

  for (const entry of firstPassLines) {
    if (entry.protected) {
      consecutiveBlanks = 0;
      collapsedLines.push(entry);
      continue;
    }

    if (entry.text.length === 0) {
      consecutiveBlanks += 1;
      if (consecutiveBlanks > 1) {
        blankLinesCollapsed += 1;
        continue;
      }
      collapsedLines.push(entry);
      continue;
    }

    consecutiveBlanks = 0;
    collapsedLines.push(entry);
  }

  // Remove trailing unprotected blank lines before adding a single trailing newline.
  while (collapsedLines.length > 0) {
    const last = collapsedLines[collapsedLines.length - 1];
    if (last !== undefined && !last.protected && last.text.length === 0) {
      collapsedLines.pop();
      blankLinesCollapsed += 1;
    } else {
      break;
    }
  }

  const optimized =
    collapsedLines.length === 0 ? "" : `${collapsedLines.map((entry) => entry.text).join("\n")}\n`;

  const originalBytes = Buffer.byteLength(rawMarkdown, "utf8");
  const optimizedBytes = Buffer.byteLength(optimized, "utf8");
  const originalLines = countLines(rawMarkdown);
  const optimizedLines = countLines(optimized);
  const originalTokens = estimateTokens(rawMarkdown);
  const optimizedTokens = estimateTokens(optimized);
  const savedTokens = originalTokens - optimizedTokens;
  const savedPercent =
    originalTokens > 0 ? Math.round((savedTokens / originalTokens) * 1000) / 10 : 0;

  return {
    original: rawMarkdown,
    optimized,
    changed: optimized !== rawMarkdown,
    stats: {
      originalBytes,
      optimizedBytes,
      originalLines,
      optimizedLines,
      originalTokens,
      optimizedTokens,
      savedTokens,
      savedPercent,
      duplicateLinesRemoved,
      blankLinesCollapsed,
      trailingWhitespaceTrimmed,
      fillerPhrasesTrimmed,
    },
    diff: computeLineDiff(rawMarkdown, optimized),
  };
}
