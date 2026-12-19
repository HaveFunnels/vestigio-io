"use client";

/**
 * ConversationSidebar — Left panel with conversation history.
 * Features: server-side search by title OR message content, date
 * grouping, inline rename, hover delete.
 *
 * **Search behaviour:** the search input used to filter the
 * already-loaded conversation list by title only. That meant
 * searching for content like "chargeback" found nothing unless one
 * of the titles literally contained that word — even when half the
 * messages in a conversation were about chargebacks. Now the input
 * debounces, hits `/api/conversations?q=...` (which the server
 * resolves via Postgres ILIKE on titles AND message bodies) and
 * replaces the displayed list with the matched conversations.
 * Empty query falls back to the locally-loaded list.
 */

import { useState, useRef, useEffect } from "react";
import { useTranslations } from "next-intl";
import type { Conversation } from "@/lib/chat-types";

interface ConversationSidebarProps {
  conversations: Conversation[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onNew: () => void;
  onDelete: (id: string) => void;
  onRename: (id: string, title: string) => void;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
}

type DateLabel = "today" | "yesterday" | "this_week" | "older";

function groupByDate(conversations: Conversation[]): Map<DateLabel, Conversation[]> {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const yesterday = new Date(today.getTime() - 86_400_000);
  const weekAgo = new Date(today.getTime() - 7 * 86_400_000);

  const groups = new Map<DateLabel, Conversation[]>();
  for (const conv of conversations) {
    const d = new Date(conv.updatedAt);
    let label: DateLabel;
    if (d >= today) label = "today";
    else if (d >= yesterday) label = "yesterday";
    else if (d >= weekAgo) label = "this_week";
    else label = "older";

    if (!groups.has(label)) groups.set(label, []);
    groups.get(label)!.push(conv);
  }
  return groups;
}

export function ConversationSidebar({
  conversations,
  activeId,
  onSelect,
  onNew,
  onDelete,
  onRename,
  collapsed = false,
  onToggleCollapse,
}: ConversationSidebarProps) {
  const [search, setSearch] = useState("");
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState("");
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [searchResults, setSearchResults] = useState<Conversation[] | null>(null);
  const [searching, setSearching] = useState(false);
  const renameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (renamingId && renameRef.current) renameRef.current.focus();
  }, [renamingId]);

  // Debounced server-side search. The query hits the
  // `/api/conversations?q=...` endpoint which matches titles AND
  // message contents on the server. 250ms debounce keeps the
  // request rate low while keeping the UI feeling responsive on
  // every keystroke. Empty query clears the override so the
  // sidebar falls back to the parent-supplied conversation list.
  useEffect(() => {
    const q = search.trim();
    if (!q) {
      setSearchResults(null);
      setSearching(false);
      return;
    }
    setSearching(true);
    const handle = setTimeout(async () => {
      try {
        const res = await fetch(`/api/conversations?q=${encodeURIComponent(q)}`);
        if (res.ok) {
          const data = await res.json();
          setSearchResults(Array.isArray(data.conversations) ? data.conversations : []);
        }
      } catch { /* network failures fall through to empty results */ }
      setSearching(false);
    }, 250);
    return () => clearTimeout(handle);
  }, [search]);

  // When search is active, prefer the server results; otherwise use
  // the locally-loaded list passed in via props.
  const displayConversations = searchResults ?? conversations;
  const groups = groupByDate(displayConversations);

  function startRename(conv: Conversation) {
    setRenamingId(conv.id);
    setRenameText(conv.title || "");
  }

  function submitRename() {
    if (renamingId && renameText.trim()) {
      onRename(renamingId, renameText.trim());
    }
    setRenamingId(null);
  }

  const t = useTranslations("console.conversation_sidebar");

  if (collapsed) {
    return null;
  }

  return (
    <div className="flex w-[min(16rem,85vw)] flex-col border-r border-edge bg-surface-inset">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-edge px-3 py-2.5">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-content-muted">{t("title")}</span>
        <div className="flex items-center gap-1">
          <button onClick={onToggleCollapse} className="rounded-sm p-1 text-content-muted hover:bg-surface-card-hover hover:text-content-secondary" title={t("collapse")}>
            <svg className="h-3.5 w-3.5" viewBox="0 0 16 16" fill="none"><path d="M10 4L6 8l4 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
          </button>
        </div>
      </div>

      {/* Search */}
      <div className="px-2 py-2">
        <div className="relative">
          <svg className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-content-faint" viewBox="0 0 16 16" fill="none">
            <circle cx="7" cy="7" r="4.5" stroke="currentColor" strokeWidth="1.25" />
            <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
          </svg>
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t("search_placeholder")}
            className="w-full rounded-md border border-edge bg-surface-card py-1.5 pl-8 pr-2 text-xs text-content-secondary placeholder-content-faint outline-hidden focus:border-edge-focus"
          />
          {search && (
            <button onClick={() => setSearch("")} className="absolute right-2 top-1/2 -translate-y-1/2 text-content-faint hover:text-content-tertiary">
              <svg className="h-3 w-3" viewBox="0 0 16 16" fill="none"><path d="M4.75 4.75l6.5 6.5M11.25 4.75l-6.5 6.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
            </button>
          )}
        </div>
      </div>

      {/* List */}
      <div className="flex-1 overflow-y-auto px-2 pb-2">
        {displayConversations.length === 0 && (
          <div className="px-2 py-6 text-center text-xs text-content-faint">
            {searching ? t("searching") : search ? t("no_matches") : t("no_conversations")}
          </div>
        )}

        {Array.from(groups.entries()).map(([label, convs]) => (
          <div key={label} className="mb-2">
            <div className="px-2 py-1.5">
              <span className="text-[10px] font-medium text-content-faint">{t(label)}</span>
            </div>
            {convs.map((conv) => (
              <div
                key={conv.id}
                onMouseEnter={() => setHoveredId(conv.id)}
                onMouseLeave={() => setHoveredId(null)}
                className={`group flex w-full items-center gap-1 rounded-md px-2.5 py-2.5 transition-colors ${
                  activeId === conv.id ? "bg-surface-card text-content" : "text-content-tertiary hover:bg-surface-card/50 hover:text-content-secondary"
                }`}
              >
                {renamingId === conv.id ? (
                  <input
                    ref={renameRef}
                    value={renameText}
                    onChange={(e) => setRenameText(e.target.value)}
                    onBlur={submitRename}
                    onKeyDown={(e) => { if (e.key === "Enter") submitRename(); if (e.key === "Escape") setRenamingId(null); }}
                    className="min-w-0 flex-1 rounded-sm bg-surface-card px-1 py-0.5 text-xs text-content outline-hidden ring-1 ring-emerald-600"
                  />
                ) : (
                  <button onClick={() => onSelect(conv.id)} className="min-w-0 flex-1 truncate text-left text-[13px]">
                    {conv.title || t("untitled")}
                  </button>
                )}

                {hoveredId === conv.id && renamingId !== conv.id && (
                  <div className="flex shrink-0 items-center gap-0.5">
                    <button onClick={() => startRename(conv)} className="rounded-sm p-0.5 text-content-faint hover:bg-surface-card-hover hover:text-content-tertiary" title={t("rename")}>
                      <svg className="h-3 w-3" viewBox="0 0 16 16" fill="none"><path d="M11.5 1.5l3 3-9 9H2.5v-3l9-9z" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" /></svg>
                    </button>
                    <button onClick={(e) => { e.stopPropagation(); onDelete(conv.id); }} className="rounded-sm p-0.5 text-content-faint hover:bg-surface-card-hover hover:text-red-400" title={t("delete")}>
                      <svg className="h-3 w-3" viewBox="0 0 16 16" fill="none"><path d="M4.75 4.75l6.5 6.5M11.25 4.75l-6.5 6.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
