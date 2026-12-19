"use client";

/**
 * ActionCard — Inline action preview in chat messages.
 * Shows priority, title, impact, cross-pack indicator.
 */

import type { ActionCardBlock } from "@/lib/chat-types";
import { useTranslations } from "next-intl";
import { useMcpData } from "@/components/app/McpDataProvider";

interface ActionCardProps {
  block: ActionCardBlock;
  onNavigate?: (href: string) => void;
}

const CURRENCY_SYMBOLS: Record<string, string> = { USD: "$", BRL: "R$", EUR: "€" };

function formatCurrency(value: number, sym: string): string {
  if (value >= 1_000_000) return `${sym}${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${sym}${(value / 1_000).toFixed(1)}k`;
  return `${sym}${value.toFixed(0)}`;
}

export function ActionCard({ block, onNavigate }: ActionCardProps) {
  const tc = useTranslations("console.common");
  const ta = useTranslations("console.actions");
  const { currency } = useMcpData();
  const currSym = CURRENCY_SYMBOLS[currency] || "$";
  const { action } = block;

  return (
    <button
      onClick={() => onNavigate?.(`/app/actions?action=${action.id}`)}
      className="my-1.5 flex w-full items-center gap-3 rounded-lg border border-emerald-800/20 bg-emerald-500/5 px-3.5 py-2.5 text-left transition-colors hover:border-emerald-700/30 hover:bg-emerald-500/10"
    >
      {/* Priority icon */}
      <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-emerald-700/30 bg-emerald-500/10">
        <svg className="h-3.5 w-3.5 text-emerald-400" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 13.5l10.5-11.25L12 10.5h8.25L9.75 21.75 12 13.5H3.75z" />
        </svg>
      </div>

      {/* Content */}
      <div className="min-w-0 flex-1">
        <p className="text-sm text-emerald-300">{action.title}</p>
        <div className="mt-1 flex items-center gap-2">
          {action.cross_pack && (
            <span className="rounded-sm border border-emerald-700/30 bg-emerald-500/10 px-1.5 py-0 text-[10px] font-medium text-emerald-500">
              {ta("cards.cross_pack")}
            </span>
          )}
          <span className="text-[10px] text-content-muted">
            {ta("columns.impact")}: {formatCurrency(action.impact_mid, currSym)}
            {tc("per_month_short")}
          </span>
        </div>
      </div>

      {/* Arrow */}
      <svg className="h-3.5 w-3.5 shrink-0 text-emerald-700" viewBox="0 0 16 16" fill="none">
        <path d="M6 4l4 4-4 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </button>
  );
}
