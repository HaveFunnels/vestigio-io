"use client";

// ──────────────────────────────────────────────
// CopilotPanel — Full-height floating panel for Vestigio AI (3.14)
//
// Right-side panel, z-[45]. Full browser interior height minus paddings.
// Reuses ChatMessageRenderer + ChatInputBar (compact/island mode).
// Auto-minimizes when SideDrawer opens.
// Header: playbooks grid menu, expand, minimize.
// ──────────────────────────────────────────────

import { useEffect, useRef, useState, useCallback } from "react";
import { useRouter, usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { useCopilot } from "./CopilotProvider";
import { usePlan } from "@/hooks/usePlan";
import FeedbackMoment from "@/components/console/FeedbackMoment";
import { ChatMessageRenderer } from "@/components/console/chat/ChatMessageRenderer";
import { ChatInputBar } from "@/components/console/chat/ChatInputBar";
import CopilotQuickActions from "./CopilotQuickActions";

// ── Playbooks data (visual metadata — text from translations) ──

interface FeaturedPlaybook {
	id: string;
	color: string;
	queries: number;
}

const FEATURED_PLAYBOOKS: FeaturedPlaybook[] = [
	{ id: "revenue_leak_full_audit", color: "red", queries: 2 },
	{ id: "conversion_bottleneck", color: "emerald", queries: 3 },
	{ id: "trust_signal_audit", color: "violet", queries: 2 },
	{ id: "executive_summary", color: "amber", queries: 3 },
	{ id: "cross_pack_correlation", color: "cyan", queries: 3 },
];

const PB_COLORS: Record<string, { border: string; bg: string; badge: string }> = {
	red:     { border: "border-red-500/30 hover:border-red-500/50 hover:bg-red-500/5",         bg: "bg-red-500/10",     badge: "bg-red-500/10 text-red-400 border-red-500/30" },
	emerald: { border: "border-emerald-500/30 hover:border-emerald-500/50 hover:bg-emerald-500/5", bg: "bg-emerald-500/10", badge: "bg-emerald-500/10 text-emerald-400 border-emerald-500/30" },
	violet:  { border: "border-violet-500/30 hover:border-violet-500/50 hover:bg-violet-500/5",   bg: "bg-violet-500/10",  badge: "bg-violet-500/10 text-violet-400 border-violet-500/30" },
	amber:   { border: "border-amber-500/30 hover:border-amber-500/50 hover:bg-amber-500/5",     bg: "bg-amber-500/10",   badge: "bg-amber-500/10 text-amber-400 border-amber-500/30" },
	cyan:    { border: "border-cyan-500/30 hover:border-cyan-500/50 hover:bg-cyan-500/5",       bg: "bg-cyan-500/10",    badge: "bg-cyan-500/10 text-cyan-400 border-cyan-500/30" },
};

// ── Budget exhausted card ──

function BudgetExhaustedCard({
	onUpgrade,
	onDismiss,
	t,
}: {
	onUpgrade: () => void;
	onDismiss: () => void;
	t: (key: string) => string;
}) {
	return (
		<div className="flex flex-col items-center rounded-xl border border-amber-800/30 bg-amber-500/5 px-4 py-5 text-center">
			<div className="mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-amber-500/10">
				<svg
					className="h-5 w-5 text-amber-400"
					fill="none"
					viewBox="0 0 24 24"
					strokeWidth={1.5}
					stroke="currentColor"
				>
					<path
						strokeLinecap="round"
						strokeLinejoin="round"
						d="M12 9v3.75m9-.75a9 9 0 11-18 0 9 9 0 0118 0zm-9 3.75h.008v.008H12v-.008z"
					/>
				</svg>
			</div>
			<p className="text-sm font-medium text-content-secondary">
				{t("budget_exhausted_title")}
			</p>
			<p className="mt-1 text-xs text-content-muted">
				{t("budget_exhausted_description")}
			</p>
			<div className="mt-4 flex w-full gap-2">
				<button
					onClick={onUpgrade}
					className="flex-1 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-medium text-white transition-colors hover:bg-emerald-500"
				>
					{t("budget_upgrade")}
				</button>
				<button
					onClick={onDismiss}
					className="flex-1 rounded-lg border border-edge px-3 py-2 text-xs font-medium text-content-muted transition-colors hover:bg-surface-card-hover hover:text-content-secondary"
				>
					{t("budget_later")}
				</button>
			</div>
		</div>
	);
}

// ── Sparkle icon (template-inspired, emerald-tinted) ──

function SparkleIcon({ className }: { className?: string }) {
	return (
		<svg
			className={className}
			fill="none"
			viewBox="0 0 48 48"
			xmlns="http://www.w3.org/2000/svg"
		>
			<defs>
				<linearGradient id="copilot-star" x1="24" y1="6" x2="24" y2="42" gradientUnits="userSpaceOnUse">
					<stop offset="0" stopColor="#34d399" stopOpacity="0.9" />
					<stop offset="1" stopColor="#10b981" stopOpacity="0.5" />
				</linearGradient>
				<linearGradient id="copilot-border" x1="24" y1="0" x2="24" y2="48" gradientUnits="userSpaceOnUse">
					<stop offset="0" stopColor="#34d399" stopOpacity="0.2" />
					<stop offset="1" stopColor="#10b981" stopOpacity="0" />
				</linearGradient>
			</defs>
			<rect width="48" height="48" rx="12" fill="#0A0D12" />
			<path
				d="M6 24c11.441 0 18-6.559 18-18 0 11.441 6.559 18 18 18-11.441 0-18 6.559-18 18 0-11.441-6.559-18-18-18z"
				fill="url(#copilot-star)"
				fillRule="evenodd"
				clipRule="evenodd"
			/>
			<rect
				x="1"
				y="1"
				width="46"
				height="46"
				rx="11"
				stroke="url(#copilot-border)"
				strokeWidth="2"
				fill="none"
			/>
		</svg>
	);
}

// ── 3x3 dots grid icon (from template) ──

function GridDotsIcon({ className }: { className?: string }) {
	return (
		<svg
			xmlns="http://www.w3.org/2000/svg"
			width="1em"
			height="1em"
			viewBox="0 0 24 24"
			className={className}
		>
			<path
				fill="none"
				stroke="currentColor"
				strokeLinecap="round"
				strokeLinejoin="round"
				strokeWidth="2"
				d="M4 5a1 1 0 1 0 2 0a1 1 0 1 0-2 0m7 0a1 1 0 1 0 2 0a1 1 0 1 0-2 0m7 0a1 1 0 1 0 2 0a1 1 0 1 0-2 0M4 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0m7 0a1 1 0 1 0 2 0a1 1 0 1 0-2 0m7 0a1 1 0 1 0 2 0a1 1 0 1 0-2 0M4 19a1 1 0 1 0 2 0a1 1 0 1 0-2 0m7 0a1 1 0 1 0 2 0a1 1 0 1 0-2 0m7 0a1 1 0 1 0 2 0a1 1 0 1 0-2 0"
			/>
		</svg>
	);
}

// ── Playbooks overlay (renders inside the panel) ──

function PlaybooksOverlay({
	onUsePrompt,
	onClose,
	mcpRemaining,
}: {
	onUsePrompt: (prompt: string) => void;
	onClose: () => void;
	mcpRemaining: number;
}) {
	const t = useTranslations("console.copilot");
	const tChat = useTranslations("console.chat");

	return (
		<div className="absolute inset-y-0 right-0 z-10 flex w-full max-w-md flex-col bg-card border-l border-edge">
			{/* Header */}
			<div className="flex items-center justify-between border-b border-edge px-4 py-2.5">
				<span className="text-[11px] font-semibold uppercase tracking-wider text-content-muted">
					{t("playbooks_header")}
				</span>
				<button
					onClick={onClose}
					className="flex h-7 w-7 items-center justify-center rounded-md text-content-faint transition-colors hover:bg-surface-card-hover hover:text-content-secondary"
					title={t("close")}
				>
					<svg className="h-3.5 w-3.5" viewBox="0 0 16 16" fill="none">
						<path d="M4.75 4.75l6.5 6.5M11.25 4.75l-6.5 6.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
					</svg>
				</button>
			</div>

			{/* Divider label */}
			<div className="px-4 pb-1.5 pt-3">
				<span className="text-[10px] font-semibold uppercase tracking-wider text-content-faint">
					{t("playbooks_expert")}
				</span>
			</div>

			{/* Playbook list */}
			<div className="flex-1 space-y-2 overflow-y-auto px-3 pb-3">
				{FEATURED_PLAYBOOKS.map((pb) => {
					const colors = PB_COLORS[pb.color] || PB_COLORS.emerald;
					const canAfford = mcpRemaining >= pb.queries;

					return (
						<button
							key={pb.id}
							onClick={() => {
								if (canAfford) {
									onUsePrompt(tChat(`playbook_prompts.${pb.id}`));
									onClose();
								}
							}}
							disabled={!canAfford}
							className={`group flex w-full flex-col rounded-lg border bg-surface-card/30 p-3 text-left transition-all ${
								canAfford ? colors.border : "cursor-not-allowed border-edge opacity-50"
							}`}
						>
							<div className="flex items-center gap-2">
								<span className={`rounded-sm border px-1.5 py-0.5 text-[9px] font-semibold ${colors.badge}`}>
									{tChat(`featured_playbooks.${pb.id}.category`)}
								</span>
								<span className="text-[10px] text-content-faint">
									{t("playbooks_queries", { count: pb.queries })}
								</span>
							</div>
							<h3 className="mt-1.5 text-sm font-medium text-content-secondary group-hover:text-content">
								{tChat(`featured_playbooks.${pb.id}.title`)}
							</h3>
							<p className="mt-0.5 line-clamp-2 text-xs leading-relaxed text-content-muted">
								{tChat(`featured_playbooks.${pb.id}.description`)}
							</p>
						</button>
					);
				})}
			</div>
		</div>
	);
}

// ── Export dropdown ──

function ExportDropdown({
	conversationId,
	onClose,
}: {
	conversationId: string;
	onClose: () => void;
}) {
	const t = useTranslations("console.copilot");
	const dropdownRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		function handleClickOutside(e: MouseEvent) {
			if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
				onClose();
			}
		}
		document.addEventListener("mousedown", handleClickOutside);
		return () => document.removeEventListener("mousedown", handleClickOutside);
	}, [onClose]);

	const handleExport = useCallback(
		async (format: "json" | "markdown" | "csv") => {
			try {
				const res = await fetch(
					`/api/conversations/${conversationId}/export?format=${format}`,
				);
				if (!res.ok) {
					console.error("Export failed:", res.status);
					return;
				}
				const blob = await res.blob();
				const disposition = res.headers.get("Content-Disposition") || "";
				const filenameMatch = disposition.match(/filename="([^"]+)"/);
				const filename = filenameMatch?.[1] || `conversation.${format === "markdown" ? "md" : format}`;

				const url = URL.createObjectURL(blob);
				const a = document.createElement("a");
				a.href = url;
				a.download = filename;
				document.body.appendChild(a);
				a.click();
				document.body.removeChild(a);
				URL.revokeObjectURL(url);
			} catch (err) {
				console.error("Export error:", err);
			} finally {
				onClose();
			}
		},
		[conversationId, onClose],
	);

	return (
		<div
			ref={dropdownRef}
			className="absolute right-0 top-full z-50 mt-1 w-44 rounded-lg border border-edge bg-card py-1 shadow-xl shadow-black/20"
		>
			<button
				onClick={() => handleExport("json")}
				className="flex w-full items-center gap-2 px-3 py-1.5 text-xs text-content-secondary transition-colors hover:bg-surface-card-hover"
			>
				{t("export_json")}
			</button>
			<button
				onClick={() => handleExport("markdown")}
				className="flex w-full items-center gap-2 px-3 py-1.5 text-xs text-content-secondary transition-colors hover:bg-surface-card-hover"
			>
				{t("export_markdown")}
			</button>
			<button
				onClick={() => handleExport("csv")}
				className="flex w-full items-center gap-2 px-3 py-1.5 text-xs text-content-secondary transition-colors hover:bg-surface-card-hover"
			>
				{t("export_csv")}
			</button>
		</div>
	);
}

// ── Budget radial ring ──

function BudgetRadial({ remaining, limit, usedPct }: { remaining: number; limit: number; usedPct: number }) {
	const remainPct = 100 - usedPct;
	const r = 8;
	const circ = 2 * Math.PI * r;
	const offset = circ * (1 - remainPct / 100);
	const color = usedPct >= 90 ? "stroke-red-500" : usedPct >= 75 ? "stroke-amber-400" : "stroke-emerald-500";
	return (
		<div className="mr-auto flex items-center gap-1.5" title={`${remaining}/${limit}`}>
			<svg width={20} height={20} className="-rotate-90">
				<circle cx={10} cy={10} r={r} fill="none" strokeWidth={2} className="stroke-surface-inset" />
				<circle
					cx={10} cy={10} r={r} fill="none" strokeWidth={2}
					className={color}
					strokeDasharray={circ}
					strokeDashoffset={offset}
					strokeLinecap="round"
				/>
			</svg>
			<span className="text-[10px] font-mono text-content-faint">{remaining}</span>
		</div>
	);
}

// ── Main panel ──

// `docked`: no computador o painel vive na terceira coluna da casca
// (sistema visual de 2026-12-19) e fica sempre visível; `onFold` recolhe a
// coluna para o trilho de 56px. Sem `docked` (celular) continua a folha
// flutuante que abre pela barra de comando da base.
export default function CopilotPanel({ docked = false, onFold }: { docked?: boolean; onFold?: () => void } = {}) {
	const router = useRouter();
	const pathname = usePathname();
	const t = useTranslations("console.copilot");
	const tu = useTranslations("console.upgrade_moments");
	const { isStarter } = usePlan();
	const {
		isOpen,
		isMinimized,
		isExpanded,
		messages,
		streamingMessage,
		isStreaming,
		stillWorking,
		conversationId,
		contextItems,
		removeContextItem,
		clearContextItems,
		pageContext,
		usage,
		selectedModel,
		send,
		close,
		minimize,
		expand,
		collapse,
		newConversation,
		setModel,
		abort,
	} = useCopilot();

	const scrollRef = useRef<HTMLDivElement>(null);
	const [playbooksOpen, setPlaybooksOpen] = useState(false);
	const [exportOpen, setExportOpen] = useState(false);

	// Auto-scroll on new messages
	useEffect(() => {
		if (scrollRef.current) {
			scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
		}
	}, [messages.length, streamingMessage]);

	// Feedback moment: show after 3+ user messages in session
	const userMsgCountRef = useRef(0);
	const [showCopilotFeedback, setShowCopilotFeedback] = useState(false);
	useEffect(() => {
		const userMsgs = messages.filter((m) => m.role === "user").length;
		if (userMsgs > userMsgCountRef.current) {
			userMsgCountRef.current = userMsgs;
			if (userMsgs >= 3 && !showCopilotFeedback) setShowCopilotFeedback(true);
		}
	}, [messages, showCopilotFeedback]);

	// Listen for SideDrawer open → auto-minimize
	useEffect(() => {
		const handler = (e: Event) => {
			const detail = (e as CustomEvent).detail;
			if (detail?.open && isOpen && !docked) {
				minimize();
			}
		};
		window.addEventListener("vestigio:sidedrawer", handler);
		return () =>
			window.removeEventListener("vestigio:sidedrawer", handler);
	}, [isOpen, minimize, docked]);

	// Don't render on the full-screen chat page; floating mode also hides
	// when closed or minimized (docked mode is always visible).
	if (pathname === "/app/chat") return null;
	if (!docked && (!isOpen || isMinimized)) return null;

	const hasMessages = messages.length > 0 || streamingMessage;
	const budgetUsedPct = usage && usage.limit > 0
		? ((usage.limit - usage.remaining) / usage.limit) * 100
		: 0;

	return (
		<div
			className={
				docked
					? "flex h-full min-h-0 flex-col overflow-hidden"
					: `fixed z-45 flex flex-col overflow-hidden border border-edge bg-surface-card shadow-2xl shadow-black/20 animate-panel-in transition-all duration-300 ease-out max-lg:inset-x-0 max-lg:bottom-0 max-lg:top-12 max-lg:rounded-t-[28px] lg:rounded-[28px] ${
						isExpanded
							? "lg:inset-3 lg:top-14 lg:w-auto"
							: "lg:top-14 lg:right-3 lg:bottom-3 lg:w-[420px]"
					}`
			}
			role="dialog"
			aria-label={t("fab_label")}
		>
			{/* ── Header ── */}
			<div className="flex items-center justify-end gap-1 px-3 py-2">
				{usage && budgetUsedPct > 50 && (
					<BudgetRadial remaining={usage.remaining} limit={usage.limit} usedPct={budgetUsedPct} />
				)}
				{/* New conversation — hide when conversation is already empty */}
				{hasMessages && (
					<button
						onClick={newConversation}
						className="flex h-8 w-8 items-center justify-center rounded-md text-content-faint transition-colors hover:bg-surface-card-hover hover:text-content-secondary"
						title={t("new_conversation")}
					>
						<svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
							<path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
						</svg>
					</button>
				)}
				{/* Export — only when there's an active conversation with messages */}
				{hasMessages && conversationId && (
					<div className="relative">
						<button
							onClick={() => setExportOpen(!exportOpen)}
							className={`flex h-8 w-8 items-center justify-center rounded-md transition-colors ${
								exportOpen
									? "bg-surface-inset text-content-secondary"
									: "text-content-faint hover:bg-surface-card-hover hover:text-content-secondary"
							}`}
							title={t("export")}
						>
							<svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
								<path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5M16.5 12L12 16.5m0 0L7.5 12m4.5 4.5V3" />
							</svg>
						</button>
						{exportOpen && (
							<ExportDropdown
								conversationId={conversationId}
								onClose={() => setExportOpen(false)}
							/>
						)}
					</div>
				)}
				{/* Playbooks menu (3x3 dots grid) */}
				<button
					onClick={() => setPlaybooksOpen(!playbooksOpen)}
					className={`flex h-8 w-8 items-center justify-center rounded-md transition-colors ${
						playbooksOpen
							? "bg-surface-inset text-content-secondary"
							: "text-content-faint hover:bg-surface-card-hover hover:text-content-secondary"
					}`}
					title={t("playbooks")}
				>
					<GridDotsIcon className="h-4 w-4" />
				</button>
				{/* Docked: fold the column to the 56px rail */}
				{docked && onFold && (
					<button
						type="button"
						onClick={onFold}
						className="chat-fold ml-1"
						title={t("minimize")}
						aria-label={t("minimize")}
					>
						<svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
							<path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
						</svg>
					</button>
				)}
				{/* Expand / Collapse toggle (floating mode) */}
				{!docked && <button
					onClick={() => (isExpanded ? collapse() : expand())}
					className="flex h-8 w-8 items-center justify-center rounded-md text-content-faint transition-colors hover:bg-surface-card-hover hover:text-content-secondary"
					title={isExpanded ? t("minimize") : t("open_full_chat")}
				>
					{isExpanded ? (
						/* Collapse icon (arrows inward) */
						<svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
							<path strokeLinecap="round" strokeLinejoin="round" d="M9 9V4.5M9 9H4.5M9 9L3.75 3.75M9 15v4.5M9 15H4.5M9 15l-5.25 5.25M15 9h4.5M15 9V4.5M15 9l5.25-5.25M15 15h4.5M15 15v4.5m0-4.5l5.25 5.25" />
						</svg>
					) : (
						/* Expand icon (arrows outward) */
						<svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
							<path strokeLinecap="round" strokeLinejoin="round" d="M3.75 3.75v4.5m0-4.5h4.5m-4.5 0L9 9M3.75 20.25v-4.5m0 4.5h4.5m-4.5 0L9 15M20.25 3.75h-4.5m4.5 0v4.5m0-4.5L15 9m5.25 11.25h-4.5m4.5 0v-4.5m0 4.5L15 15" />
						</svg>
					)}
				</button>}
				{/* Minimize (floating mode) */}
				{!docked && <button
					onClick={minimize}
					className="flex h-8 w-8 items-center justify-center rounded-md text-content-faint transition-colors hover:bg-surface-card-hover hover:text-content-secondary"
					title={t("minimize")}
				>
					<svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
						<path strokeLinecap="round" strokeLinejoin="round" d="M19.5 12h-15" />
					</svg>
				</button>}
			</div>

			{/* ── Playbooks overlay (inside the panel) ── */}
			{playbooksOpen && (
				<PlaybooksOverlay
					onUsePrompt={(prompt) => send(prompt)}
					onClose={() => setPlaybooksOpen(false)}
					mcpRemaining={usage?.remaining ?? 0}
				/>
			)}

			{/* ── Messages or Empty State ── */}
			<div
				ref={scrollRef}
				className="flex-1 overflow-y-auto"
			>
				{hasMessages ? (
					<div className="space-y-3 p-3">
						{messages.map((msg) =>
							msg.id.startsWith("budget_exhausted_") ? (
								<BudgetExhaustedCard
									key={msg.id}
									onUpgrade={() => router.push("/app/billing")}
									onDismiss={close}
									t={t}
								/>
							) : (
								<ChatMessageRenderer
									key={msg.id}
									message={msg}
									onSuggestedPrompt={(prompt) => send(prompt)}
									onNavigate={(href) => router.push(href)}
								/>
							),
						)}
						{streamingMessage && (
							<ChatMessageRenderer
								key="streaming"
								message={streamingMessage}
							/>
						)}
						{stillWorking && (
							<div className="my-2 flex items-center gap-2 rounded-md border border-amber-500/20 bg-amber-500/5 px-3 py-2 text-xs text-amber-300/90">
								<div className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-400" />
								<span>
									Ainda processando (round {stillWorking.round}, {Math.round(stillWorking.elapsedMs / 1000)}s) — perguntas complexas levam mais alguns segundos.
								</span>
							</div>
						)}
					</div>
				) : (
					/* ── Empty state ── */
					<div className="flex h-full flex-col items-center px-6 text-center">
						{/* Icon + brand — pushed toward the top */}
						<div className="mt-12 mb-8">
							<SparkleIcon className="mx-auto mb-3 h-10 w-10" />
							<h2 className="text-sm font-medium tracking-tight text-content-faint">
								{t("greeting_title")}
							</h2>
						</div>

						{/* CTA + description — centered in remaining space */}
						<div className="flex flex-1 flex-col items-center justify-center">
							<h3 className="text-base font-semibold tracking-tight text-content">
								{t("greeting_subtitle")}
							</h3>
							<p className="mt-1.5 text-sm text-content-muted">
								{t("greeting_description")}
							</p>

							{isStarter && (
								<p className="mt-3 rounded-md bg-emerald-500/5 border border-emerald-500/10 px-3 py-2 text-[11px] text-emerald-400/80">
									{tu("ai_pro")}{" "}
									<a href="/app/billing" className="font-medium text-emerald-400 hover:underline">{tu("upgrade_cta")}</a>
								</p>
							)}

							<div className="mt-6 w-full">
								<CopilotQuickActions
									pageContext={pageContext}
									onAction={(prompt) => send(prompt)}
								/>
							</div>
						</div>
					</div>
				)}
			</div>

			{/* ── Quick actions strip (compact, when in conversation) ── */}
			{hasMessages && (
				<div className="border-t border-edge/50 px-3 py-2">
					<CopilotQuickActions
						pageContext={pageContext}
						onAction={(prompt) => send(prompt)}
						compact
					/>
				</div>
			)}

			{/* ── Input island (compact/mobile mode) ── */}
			{/* Feedback moment after 3+ messages */}
			{showCopilotFeedback && (
				<div className="px-3 pb-1">
					<FeedbackMoment trigger="copilot_3msg" questionKey="copilot_question" />
				</div>
			)}

			{/* ── Context chips (above input so user sees what they're discussing) ── */}
			{contextItems.length > 0 && (
				<div className="flex flex-wrap items-center gap-1.5 border-t border-edge/50 px-4 py-2">
					{contextItems.map((item) => (
						<span
							key={`${item.kind}:${item.id}`}
							className="inline-flex items-center gap-1.5 rounded-full border border-edge bg-surface-inset py-1 pl-2.5 pr-1 text-[11px] text-content-secondary"
						>
							<span
								className={`h-2 w-2 rounded-full ${
									item.kind === "finding"
										? "bg-red-500"
										: item.kind === "action"
											? "bg-emerald-500"
											: item.kind === "map"
												? "bg-indigo-500"
												: item.kind === "surface"
													? "bg-sky-500"
													: "bg-amber-500"
								}`}
							/>
							<span>
								{item.title.length > 50
									? item.title.slice(0, 50) + "..."
									: item.title}
							</span>
							<button
								type="button"
								onClick={() => removeContextItem(item.id)}
								aria-label={`Remover ${item.title}`}
								className="ml-0.5 inline-flex h-4 w-4 items-center justify-center rounded-full text-content-faint hover:bg-surface-card-hover hover:text-content"
							>
								<svg
									className="h-2.5 w-2.5"
									viewBox="0 0 16 16"
									fill="none"
								>
									<path
										d="M4 4l8 8M12 4l-8 8"
										stroke="currentColor"
										strokeWidth="1.5"
										strokeLinecap="round"
									/>
								</svg>
							</button>
						</span>
					))}
					{contextItems.length > 1 && (
						<button
							type="button"
							onClick={() => clearContextItems()}
							className="ml-1 text-[10px] uppercase tracking-wide text-content-faint hover:text-content-muted"
						>
							limpar tudo
						</button>
					)}
				</div>
			)}
			<div className="border-t border-edge">
				<ChatInputBar
					onSend={(text) => send(text)}
					disabled={isStreaming}
					plan={usage?.plan || "vestigio"}
					selectedModel={selectedModel}
					onModelChange={setModel}
					isStreaming={isStreaming}
					onStop={abort}
					compact
				/>
			</div>
		</div>
	);
}
