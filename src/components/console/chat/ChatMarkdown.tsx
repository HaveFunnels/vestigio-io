"use client";

/**
 * ChatMarkdown — Full markdown renderer for chat messages (v2).
 *
 * Supports: headings, bold, italic, inline code, code blocks, links,
 * unordered/ordered/nested lists, blockquotes, horizontal rules, tables.
 *
 * Security: React elements only — no innerHTML, no raw HTML injection.
 * ReDoS-safe: all regexes are length-bounded.
 */

import React from "react";
import { useTranslations } from "next-intl";
import { useMcpData } from "@/components/app/McpDataProvider";
import { fmtCurrency } from "@/lib/format-currency";

interface ChatMarkdownProps {
  content: string;
  className?: string;
}

export function ChatMarkdown({ content, className = "" }: ChatMarkdownProps) {
  const t = useTranslations("console.common");
  const { currency } = useMcpData();
  const lines = content.split("\n");
  const elements: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // ── Code block (```) ─────────────────────
    if (line.trimStart().startsWith("```")) {
      const lang = line.trimStart().slice(3).trim();
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trimStart().startsWith("```")) {
        codeLines.push(lines[i]);
        i++;
      }
      i++;
      elements.push(
        <div key={elements.length} className="my-2">
          {lang && (
            <div className="rounded-t-md border border-b-0 border-edge bg-surface-card px-3 py-1">
              <span className="font-mono text-[10px] text-content-muted">{lang}</span>
            </div>
          )}
          <pre className={`overflow-x-auto ${lang ? "rounded-b-md border border-t-0" : "rounded-md border"} border-edge bg-surface px-3 py-2 font-mono text-[13px] leading-relaxed text-content-secondary sm:text-xs`}>
            {codeLines.join("\n")}
          </pre>
        </div>,
      );
      continue;
    }

    // ── Horizontal rule (---/***) ─────────────
    if (/^(\s*[-*_]){3,}\s*$/.test(line)) {
      elements.push(<hr key={elements.length} className="my-3 border-edge" />);
      i++;
      continue;
    }

    // ── Empty line ───────────────────────────
    if (!line.trim()) {
      elements.push(<div key={elements.length} className="h-2" />);
      i++;
      continue;
    }

    // ── Table ────────────────────────────────
    if (line.includes("|") && i + 1 < lines.length && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1])) {
      const tableLines: string[] = [];
      while (i < lines.length && lines[i].includes("|")) {
        tableLines.push(lines[i]);
        i++;
      }
      elements.push(<MarkdownTable key={elements.length} lines={tableLines} />);
      continue;
    }

    // ── Blockquote (>) ───────────────────────
    if (line.trimStart().startsWith("> ")) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trimStart().startsWith("> ")) {
        quoteLines.push(lines[i].trimStart().slice(2));
        i++;
      }
      elements.push(
        <blockquote key={elements.length} className="my-2 border-l-2 border-edge pl-3">
          {quoteLines.map((ql, idx) => (
            <p key={idx} className="text-sm italic text-content-muted">
              {renderInline(ql, t, currency)}
            </p>
          ))}
        </blockquote>,
      );
      continue;
    }

    // ── Heading ──────────────────────────────
    if (line.startsWith("#### ")) {
      elements.push(<h5 key={elements.length} className="mb-1 mt-2 text-xs font-medium text-content-muted">{renderInline(line.slice(5), t, currency)}</h5>);
      i++; continue;
    }
    if (line.startsWith("### ")) {
      elements.push(<h4 key={elements.length} className="mb-1 mt-3 text-xs font-semibold uppercase tracking-wider text-content-muted">{renderInline(line.slice(4), t, currency)}</h4>);
      i++; continue;
    }
    if (line.startsWith("## ")) {
      elements.push(<h3 key={elements.length} className="mb-1.5 mt-3 text-sm font-semibold text-content-secondary">{renderInline(line.slice(3), t, currency)}</h3>);
      i++; continue;
    }
    if (line.startsWith("# ")) {
      elements.push(<h2 key={elements.length} className="mb-2 mt-4 text-base font-bold text-content">{renderInline(line.slice(2), t, currency)}</h2>);
      i++; continue;
    }

    // ── Unordered list ───────────────────────
    if (/^\s*[-*]\s/.test(line)) {
      const { node, endIndex } = parseList(lines, i, "ul", t, currency);
      elements.push(<React.Fragment key={elements.length}>{node}</React.Fragment>);
      i = endIndex;
      continue;
    }

    // ── Ordered list ─────────────────────────
    if (/^\s*\d+\.\s/.test(line)) {
      const { node, endIndex } = parseList(lines, i, "ol", t, currency);
      elements.push(<React.Fragment key={elements.length}>{node}</React.Fragment>);
      i = endIndex;
      continue;
    }

    // ── Paragraph ────────────────────────────
    elements.push(
      <p key={elements.length} className="text-sm leading-relaxed text-content-secondary">
        {renderInline(line, t, currency)}
      </p>,
    );
    i++;
  }

  return <div className={`space-y-1 ${className}`}>{elements}</div>;
}

// ── Nested List Parser ───────────────────────

function getIndent(line: string): number {
  const match = line.match(/^(\s*)/);
  return match ? match[1].length : 0;
}

function parseList(
  lines: string[],
  startIndex: number,
  type: "ul" | "ol",
  t: ReturnType<typeof useTranslations<"console.common">>,
  currency: string,
): { node: React.ReactNode; endIndex: number } {
  const items: React.ReactNode[] = [];
  let i = startIndex;
  const baseIndent = getIndent(lines[i]);

  while (i < lines.length) {
    const line = lines[i];
    const indent = getIndent(line);
    const trimmed = line.trimStart();

    const isUl = /^[-*]\s/.test(trimmed);
    const isOl = /^\d+\.\s/.test(trimmed);

    if (!isUl && !isOl) break;
    if (indent < baseIndent) break;

    if (indent > baseIndent) {
      // Nested list
      const nestedType = isOl ? "ol" : "ul";
      const nested = parseList(lines, i, nestedType, t, currency);
      // Append to last item
      items.push(nested.node);
      i = nested.endIndex;
      continue;
    }

    // Same level item
    const text = isOl ? trimmed.replace(/^\d+\.\s/, "") : trimmed.slice(2);
    items.push(
      <li key={items.length} className="text-sm leading-relaxed text-content-secondary">
        {renderInline(text, t, currency)}
      </li>,
    );
    i++;
  }

  const listClass = type === "ul"
    ? "my-1 list-disc space-y-0.5 pl-5 marker:text-content-faint"
    : "my-1 list-decimal space-y-0.5 pl-5 marker:text-content-muted marker:font-mono marker:text-xs";

  const node = type === "ul"
    ? <ul className={listClass}>{items}</ul>
    : <ol className={listClass}>{items}</ol>;

  return { node, endIndex: i };
}

// ── Table Renderer ───────────────────────────

function MarkdownTable({ lines }: { lines: string[] }) {
  const t = useTranslations("console.common");
  const { currency } = useMcpData();
  if (lines.length < 2) return null;

  const parseRow = (line: string) =>
    line.split("|").map((c) => c.trim()).filter(Boolean);

  const headers = parseRow(lines[0]);
  // Skip separator line (index 1)
  const rows = lines.slice(2).map(parseRow);

  return (
    <div className="my-2 overflow-x-auto rounded-md border border-edge">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-edge bg-surface-card">
            {headers.map((h, idx) => (
              <th key={idx} className="px-3 py-1.5 text-left text-[10px] font-semibold uppercase tracking-wider text-content-muted">
                {renderInline(h, t, currency)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-edge/50">
          {rows.map((row, rIdx) => (
            <tr key={rIdx}>
              {row.map((cell, cIdx) => (
                <td key={cIdx} className="px-3 py-1.5 text-content-secondary">
                  {renderInline(cell, t, currency)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ── Inline Formatting ────────────────────────
// Supports: **bold**, *italic*, `code`, [link](url), ~~strikethrough~~
// All length-bounded to prevent ReDoS.

function renderInline(text: string, t: ReturnType<typeof useTranslations<"console.common">>, currency: string): React.ReactNode {
  const capped = text.length > 5000 ? text.slice(0, 5000) + "..." : text;
  const parts: React.ReactNode[] = [];
  let remaining = capped;
  let key = 0;

  while (remaining.length > 0 && key < 500) {
    // Find earliest match among all patterns
    const candidates: Array<{ type: string; match: RegExpMatchArray }> = [];

    const bold = remaining.match(/\*\*(.{1,300}?)\*\*/);
    if (bold) candidates.push({ type: "bold", match: bold });

    const italic = remaining.match(/(?<!\*)\*([^*]{1,200}?)\*(?!\*)/);
    if (italic) candidates.push({ type: "italic", match: italic });

    const code = remaining.match(/`([^`]{1,300})`/);
    if (code) candidates.push({ type: "code", match: code });

    const strike = remaining.match(/~~(.{1,200}?)~~/);
    if (strike) candidates.push({ type: "strike", match: strike });

    const link = remaining.match(/\[([^\]]{1,200})\]\(([^)]{1,500})\)/);
    if (link) candidates.push({ type: "link", match: link });

    const impact = remaining.match(/\$\$IMPACT(\{[^}]{1,500}\})\$\$/);
    if (impact) candidates.push({ type: "impact", match: impact });

    if (candidates.length === 0) {
      parts.push(remaining);
      break;
    }

    // Pick the earliest match
    candidates.sort((a, b) => (a.match.index ?? 0) - (b.match.index ?? 0));
    const first = candidates[0];
    const idx = first.match.index ?? 0;

    if (idx > 0) parts.push(remaining.slice(0, idx));

    switch (first.type) {
      case "bold":
        parts.push(<strong key={key++} className="font-semibold text-content">{first.match[1]}</strong>);
        break;
      case "italic":
        parts.push(<em key={key++} className="text-content-secondary">{first.match[1]}</em>);
        break;
      case "code":
        parts.push(<code key={key++} className="rounded-sm bg-surface-inset px-1 py-0.5 font-mono text-xs text-emerald-400">{first.match[1]}</code>);
        break;
      case "strike":
        parts.push(<s key={key++} className="text-content-muted">{first.match[1]}</s>);
        break;
      case "link":
        parts.push(
          <a key={key++} href={first.match[2]} target="_blank" rel="noopener noreferrer" className="text-emerald-400 underline decoration-emerald-400/30 hover:decoration-emerald-400">
            {first.match[1]}
          </a>,
        );
        break;
      case "impact": {
        try {
          const data = JSON.parse(first.match[1]);
          parts.push(
            <span key={key++} className="inline-flex items-center gap-1.5 rounded-md border border-red-500/20 bg-red-500/5 px-2.5 py-1 text-sm font-semibold text-red-600 dark:text-red-400">
              <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 18L9 11.25l4.306 4.307a11.95 11.95 0 015.814-5.519l2.74-1.22m0 0l-5.94-2.28m5.94 2.28l-2.28 5.941" />
              </svg>
              {fmtCurrency(data.min, currency)} – {fmtCurrency(data.max, currency)}
              {t("per_month_short")}
            </span>,
          );
        } catch {
          parts.push(first.match[0]);
        }
        break;
      }
    }

    remaining = remaining.slice(idx + first.match[0].length);
  }

  return parts.length === 1 ? parts[0] : <>{parts}</>;
}
