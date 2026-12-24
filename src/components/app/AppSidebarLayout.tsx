"use client";

import { signIn, signOut, useSession } from "next-auth/react";
import { Fragment, useState, useEffect, useRef, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import { useTranslations } from "next-intl";
import Link from "next/link";
import AppSidebar, { Glyph, Logo, isNavItemActive, resolveNavHref } from "./AppSidebar";
import { AuditStatusBadge } from "./AuditStatusBadge";
import CommandPalette from "./CommandPalette";
import ConsoleChrome from "./ConsoleChrome";
import CycleProgressBanner from "./CycleProgressBanner";
import CopilotPanel from "./CopilotPanel";
import { useCopilot } from "./CopilotProvider";
import NotificationBell from "./NotificationBell";
import { PlanProvider } from "@/hooks/usePlan";
import NpsPulse from "./NpsPulse";
import { adminNav, orgDropdownNav, productNav, type NavItem } from "./sidebar-nav-data";
import { useFeatureFlags } from "@/components/BrandingProvider";
import { GlassTabs } from "@/components/liquid-glass/glass-tabs";
import { GlassButton } from "@/components/liquid-glass/glass-button";
import { cn } from "@/libs/utils";

// ──────────────────────────────────────────────
// AppSidebarLayout — a casca do console no sistema visual de 2026-12-19
// (REPLICAR-UI.md).
//
// Computador (a partir de 1024px): barra lateral de vidro de 232px,
// conteúdo fluido e, à direita, o assistente (Vestigio AI) numa coluna de
// 360px que recolhe para um trilho de 56px e lembra a escolha. Entre 1024
// e 1359px o assistente aberto abre por cima do conteúdo. Celular:
// cabeçalho com a marca e os ícones, conteúdo, e uma base fixa com a
// barra de comando (abre o assistente) e as abas de vidro das salas.
// ──────────────────────────────────────────────

// Routes where the in-flight audit banner should appear.
function shouldShowCycleBanner(pathname: string | null): boolean {
	if (!pathname) return false;
	return pathname.startsWith("/app/");
}

const ASSISTANT_FOLDED_KEY = "vestigio.console.assistant.folded";

interface OrgEnv {
	id: string;
	domain: string;
	isProduction: boolean;
	continuousPaused?: boolean;
	activated?: boolean;
}

interface OrgCtx {
	orgId: string;
	orgName: string;
	envId: string;
	domain: string;
	environments: OrgEnv[];
	maxEnvironments: number;
}

interface AppSidebarLayoutProps {
	isAdmin: boolean;
	orgCtx: OrgCtx;
	plan: string;
	isImpersonating?: boolean;
	impersonatingEmail?: string;
	children: React.ReactNode;
}

// ── Top progress bar ──
function TopProgressBar() {
	const pathname = usePathname();
	const [progress, setProgress] = useState(0);
	const [visible, setVisible] = useState(false);

	useEffect(() => {
		setVisible(true);
		setProgress(30);
		const t1 = setTimeout(() => setProgress(60), 100);
		const t2 = setTimeout(() => setProgress(85), 300);
		const t3 = setTimeout(() => setProgress(100), 500);
		const t4 = setTimeout(() => {
			setVisible(false);
			setProgress(0);
		}, 700);
		return () => {
			clearTimeout(t1);
			clearTimeout(t2);
			clearTimeout(t3);
			clearTimeout(t4);
		};
	}, [pathname]);

	if (!visible && progress === 0) return null;

	return (
		<div className="fixed left-0 top-0 z-50 h-[2px] w-full">
			<div
				className="h-full bg-accent transition-all duration-300 ease-out"
				style={{ width: `${progress}%`, opacity: visible ? 1 : 0 }}
			/>
		</div>
	);
}

// ── Theme toggle ──
function ThemeToggle() {
	const { theme, setTheme } = useTheme();
	const [mounted, setMounted] = useState(false);
	const t = useTranslations("console.navigation");
	useEffect(() => setMounted(true), []);

	if (!mounted) return <div className="h-10 w-10" />;

	const isDark = theme === "dark";

	return (
		<GlassButton size="md" className="!w-10 !px-0" onClick={() => setTheme(isDark ? "light" : "dark")}
			aria-label={t("theme_toggle")}
			title={t("theme_toggle")}
		>
			{isDark ? (
				<Glyph size={18} d="M12 3v2.25m6.364.386l-1.591 1.591M21 12h-2.25m-.386 6.364l-1.591-1.591M12 18.75V21m-4.773-4.227l-1.591 1.591M5.25 12H3m4.227-4.773L5.636 5.636M15.75 12a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0z" />
			) : (
				<Glyph size={18} d="M21.752 15.002A9.718 9.718 0 0118 15.75c-5.385 0-9.75-4.365-9.75-9.75 0-1.33.266-2.597.748-3.752A9.753 9.753 0 003 11.25C3 16.635 7.365 21 12.75 21a9.753 9.753 0 009.002-5.998z" />
			)}
		</GlassButton>
	);
}

// ── Env switch skeleton ──
// Layout-true placeholder that replaces the current page content while
// the router is re-fetching data for a different environment.
function EnvSwitchSkeleton({ targetDomain }: { targetDomain: string }) {
	return (
		<div className="p-4 sm:p-6" aria-busy="true" aria-live="polite">
			<div className="mb-6 flex items-center gap-2.5 rounded-[14px] border border-edge bg-surface-card/40 px-3 py-2 text-[12px]">
				<span className="relative inline-flex h-1.5 w-1.5">
					<span className="absolute inset-0 animate-ping rounded-full bg-accent/60" />
					<span className="relative block h-1.5 w-1.5 rounded-full bg-accent" />
				</span>
				<span className="font-medium text-content-secondary">
					Carregando <span className="font-semibold text-content">{targetDomain}</span>
				</span>
			</div>
			<div className="mb-6 space-y-2">
				<div className="skeleton-shimmer h-6 w-56 rounded-md" />
				<div className="skeleton-shimmer h-3 w-96 max-w-full rounded-md" />
			</div>
			<div className="mb-4 flex flex-wrap gap-2">
				<div className="skeleton-shimmer h-8 w-32 rounded-full" />
				<div className="skeleton-shimmer h-8 w-28 rounded-full" />
				<div className="skeleton-shimmer h-8 w-24 rounded-full" />
				<div className="skeleton-shimmer ml-auto h-8 w-20 rounded-full" />
			</div>
			<div className="space-y-3">
				{Array.from({ length: 6 }).map((_, i) => (
					<div key={i} className="skeleton-shimmer h-24 w-full rounded-[18px]" />
				))}
			</div>
		</div>
	);
}

// ── Page fade wrapper ──
// É também o contêiner de rolagem do conteúdo. No celular deixa espaço
// embaixo para a base fixa (barra de comando + abas).
function PageFade({ children }: { children: React.ReactNode }) {
	const pathname = usePathname();
	const [fade, setFade] = useState(false);
	const [content, setContent] = useState(children);

	useEffect(() => {
		setFade(true);
		const t = setTimeout(() => {
			setContent(children);
			setFade(false);
		}, 150);
		return () => clearTimeout(t);
	}, [pathname]);

	useEffect(() => {
		setContent(children);
	}, [children]);

	return (
		<div
			className="relative min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden pb-[150px] transition-opacity duration-200 ease-out lg:pb-0"
			style={{ opacity: fade ? 0.6 : 1 }}
		>
			{content}
		</div>
	);
}

// ── User menu with logout ──
const LOCALE_OPTIONS = [
	{ code: "en", label: "English" },
	{ code: "pt-BR", label: "Português" },
	{ code: "es", label: "Español" },
	{ code: "de", label: "Deutsch" },
] as const;

function LanguageDropdown({
	currentCode,
	onSelect,
}: {
	currentCode: string;
	onSelect: (code: string) => Promise<void> | void;
}) {
	const [expanded, setExpanded] = useState(false);
	const current = LOCALE_OPTIONS.find((o) => o.code === currentCode) ?? LOCALE_OPTIONS[0];

	return (
		<div>
			<p className="label mb-1.5">Language</p>
			<button
				type="button"
				onClick={() => setExpanded((v) => !v)}
				className="flex w-full items-center justify-between rounded-[10px] border border-edge bg-surface-inset px-2.5 py-1.5 text-xs font-medium text-content-secondary transition-colors hover:border-content-faint hover:text-content"
				aria-haspopup="listbox"
				aria-expanded={expanded}
			>
				<span>{current.label}</span>
				<svg className={`h-3 w-3 transition-transform ${expanded ? "rotate-180" : ""}`} fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
					<path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
				</svg>
			</button>
			{expanded && (
				<div role="listbox" className="mt-1 overflow-hidden rounded-[10px] border border-edge bg-surface-card">
					{LOCALE_OPTIONS.map((opt) => {
						const active = opt.code === current.code;
						return (
							<button
								key={opt.code}
								role="option"
								aria-selected={active}
								onClick={async () => {
									setExpanded(false);
									await onSelect(opt.code);
								}}
								className={`flex w-full items-center justify-between px-2.5 py-1.5 text-left text-xs transition-colors ${
									active ? "bg-accent/10 text-accent-text" : "text-content-muted hover:bg-surface-card-hover hover:text-content"
								}`}
							>
								<span>{opt.label}</span>
								{active && (
									<svg className="h-3 w-3" fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor">
										<path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" />
									</svg>
								)}
							</button>
						);
					})}
				</div>
			)}
		</div>
	);
}

function UserMenu() {
	const { data: session, status, update: updateSession } = useSession();
	const [open, setOpen] = useState(false);
	const ref = useRef<HTMLDivElement>(null);
	const t = useTranslations("console.navigation");
	const router = useRouter();

	useEffect(() => {
		function handleClick(e: MouseEvent) {
			if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
		}
		document.addEventListener("mousedown", handleClick);
		return () => document.removeEventListener("mousedown", handleClick);
	}, []);

	const email = session?.user?.email || "";
	const initials = (session?.user?.name || email || "U").slice(0, 2).toUpperCase();

	return (
		<div className="relative" ref={ref}>
			<GlassButton size="md" className="!w-10 !px-0 text-xs font-bold" onClick={() => setOpen(!open)}
				title={email}
				aria-label={t("account_settings")}
				suppressHydrationWarning
			>
				{status === "loading" ? "" : initials}
			</GlassButton>
			{open && (
				<div className="panel absolute right-0 top-full z-50 mt-1.5 w-60 p-1.5">
					<div className="px-3 py-2">
						<p className="truncate text-xs font-semibold text-content">{session?.user?.name || t("account_settings")}</p>
						<p className="truncate text-[11px] text-content-faint">{email}</p>
					</div>
					<div className="py-1" style={{ borderTop: "1px solid var(--neutral-line)" }}>
						{orgDropdownNav.map((item) => (
							<Link
								key={item.id}
								href={item.href!}
								onClick={() => setOpen(false)}
								className="flex w-full items-center gap-2.5 rounded-[10px] px-3 py-2.5 text-xs font-medium text-content-muted transition-colors hover:bg-surface-card-hover hover:text-content"
							>
								<Glyph size={16} d={item.icon} />
								{t(item.labelKey)}
							</Link>
						))}
					</div>
					{(session?.user as any)?.role === "ADMIN" && (
						<div className="px-3 py-2" style={{ borderTop: "1px solid var(--neutral-line)" }}>
							<LanguageDropdown
								currentCode={(session?.user as any)?.locale ?? "en"}
								onSelect={async (code) => {
									const { switchLanguage } = await import("@/components/Header/action");
									await switchLanguage(code);
									await fetch("/api/user/update", {
										method: "POST",
										headers: { "Content-Type": "application/json" },
										body: JSON.stringify({ locale: code }),
									});
									await updateSession({ user: { locale: code } });
									setOpen(false);
									router.refresh();
								}}
							/>
						</div>
					)}
					<div className="pt-1" style={{ borderTop: "1px solid var(--neutral-line)" }}>
						{(session?.user as any)?.isImpersonating && (
							<button
								type="button"
								onClick={async () => {
									// Restore the admin session in place — don't signOut,
									// which would log the admin out too.
									try {
										const res = await fetch("/api/admin/exit-impersonation", { method: "POST" });
										if (!res.ok) {
											signOut({ callbackUrl: "/app/admin/organizations" });
											return;
										}
										const { adminEmail, token } = await res.json();
										await signIn("restore-admin", { adminEmail, token, callbackUrl: "/app/admin/organizations" });
									} catch {
										signOut({ callbackUrl: "/app/admin/organizations" });
									}
								}}
								className="flex w-full items-center gap-2.5 rounded-[10px] px-3 py-2.5 text-xs font-medium text-amber-700 transition-colors hover:bg-amber-500/10 dark:text-amber-400"
							>
								<Glyph size={16} d="M9 15L3 9m0 0l6-6M3 9h12a6 6 0 010 12h-3" />
								Exit impersonation
							</button>
						)}
						<button
							type="button"
							onClick={() => signOut({ callbackUrl: "/" })}
							className="flex w-full items-center gap-2.5 rounded-[10px] px-3 py-2.5 text-xs font-medium text-content-muted transition-colors hover:bg-surface-card-hover hover:text-content"
						>
							<Glyph size={16} d="M15.75 9V5.25A2.25 2.25 0 0013.5 3h-6a2.25 2.25 0 00-2.25 2.25v13.5A2.25 2.25 0 007.5 21h6a2.25 2.25 0 002.25-2.25V15m3 0l3-3m0 0l-3-3m3 3H9" />
							Sign out
						</button>
					</div>
				</div>
			)}
		</div>
	);
}

// ── Environment Switcher ──
function EnvironmentSwitcher({
	orgCtx,
	onSwitchStart,
}: {
	orgCtx: OrgCtx;
	onSwitchStart?: (targetEnvId: string) => void;
}) {
	const router = useRouter();
	const [open, setOpen] = useState(false);
	const ref = useRef<HTMLDivElement>(null);
	const t = useTranslations("console.navigation");

	const currentEnv = orgCtx.environments.find((e) => e.id === orgCtx.envId);
	const atLimit = orgCtx.environments.length >= orgCtx.maxEnvironments;

	useEffect(() => {
		function handleClick(e: MouseEvent) {
			if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
		}
		document.addEventListener("mousedown", handleClick);
		return () => document.removeEventListener("mousedown", handleClick);
	}, []);

	function handleSwitch(envId: string) {
		setOpen(false);
		if (envId === orgCtx.envId) return;
		onSwitchStart?.(envId);
		// Soft switch — cookie + router.refresh() re-bootstraps the org
		// context without a full page reload.
		document.cookie = `active_env=${envId};path=/;max-age=${60 * 60 * 24 * 365}`;
		// Pages that read env from the URL query (the Plano viewer) get the
		// query rewritten in place so their fetch effect re-fires.
		if (typeof window !== "undefined") {
			const url = new URL(window.location.href);
			if (url.searchParams.get("env")) {
				url.searchParams.set("env", envId);
				router.replace(url.pathname + url.search + url.hash, { scroll: false });
				return;
			}
		}
		router.refresh();
	}

	function handleAddNew() {
		setOpen(false);
		if (atLimit) {
			router.push("/app/billing");
		} else {
			router.push("/app/organization?action=add-env");
		}
	}

	return (
		<div ref={ref} className="relative min-w-0">
			<GlassButton size="md" className="max-w-full !gap-2 !px-3.5 !text-[13px]" onClick={() => setOpen(!open)}
				aria-haspopup="listbox"
				aria-expanded={open}
			>
				<span className="dot tone-green shrink-0" />
				<span className="min-w-0 truncate font-semibold text-content">{currentEnv?.domain || orgCtx.domain}</span>
				<svg className={`h-3 w-3 shrink-0 text-content-faint transition-transform ${open ? "rotate-180" : ""}`} fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
					<path strokeLinecap="round" strokeLinejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5" />
				</svg>
			</GlassButton>

			{open && (
				<div className="panel absolute left-0 top-full z-50 mt-1 w-[min(300px,calc(100vw-2rem))] p-1.5">
					<div className="px-3 py-2">
						<span className="label">{orgCtx.orgName}</span>
					</div>
					<div className="py-1" style={{ borderTop: "1px solid var(--neutral-line)" }}>
						{orgCtx.environments.map((env) => {
							const active = env.id === orgCtx.envId;
							return (
								<button
									key={env.id}
									type="button"
									onClick={() => handleSwitch(env.id)}
									className={`flex w-full items-center gap-2.5 rounded-[10px] px-3 py-2.5 text-sm transition-colors hover:bg-surface-card-hover ${
										active ? "font-semibold text-content" : "text-content-muted"
									}`}
									aria-current={active ? "true" : undefined}
								>
									<span className={`dot ${active ? "tone-green" : "tone-gray"} shrink-0`} />
									<span className="flex-1 truncate text-left">{env.domain}</span>
									{active && (
										<svg className="h-3.5 w-3.5 shrink-0 text-accent-text" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
											<path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" />
										</svg>
									)}
								</button>
							);
						})}
					</div>
					<div className="pt-1" style={{ borderTop: "1px solid var(--neutral-line)" }}>
						<button
							type="button"
							onClick={handleAddNew}
							className="group flex w-full items-center gap-2.5 rounded-[10px] px-3 py-2.5 text-sm text-content-muted transition-colors hover:bg-surface-card-hover hover:text-content"
							title={atLimit ? t("upgrade_to_add_domains") : undefined}
						>
							<Glyph size={16} d="M12 4.5v15m7.5-7.5h-15" />
							<span>{t("add_new_domain")}</span>
							{atLimit && <span className="pill tone-amber ml-auto">upgrade</span>}
						</button>
					</div>
				</div>
			)}
		</div>
	);
}

// ── Base fixa do celular: barra de comando + abas de vidro ──
function MobileDock({
	isAdmin,
	envId,
	onMore,
}: {
	isAdmin: boolean;
	envId?: string;
	onMore: () => void;
}) {
	const pathname = usePathname();
	const router = useRouter();
	const t = useTranslations("console.navigation");
	const flags = useFeatureFlags();
	const { open: openAssistant } = useCopilot();

	const rooms: NavItem[] = isAdmin
		? [adminNav[0]]
		: productNav.filter((i) => i.href && !(i.id === "chat" && !flags.ai_chat_enabled)).slice(0, 4);
	const current = rooms.find((r) => isNavItemActive(r, pathname))?.id ?? "";

	const MORE = "M5 12h.01M12 12h.01M19 12h.01";
	const options = [
		...rooms.map((r) => ({
			value: r.id,
			label: (
				<span className="tab-label">
					<span className="tab-icon"><Glyph size={22} d={r.icon} /></span>
					<span>{t(r.shortLabelKey ?? r.labelKey)}</span>
				</span>
			),
		})),
		{
			value: "__more",
			label: (
				<span className="tab-label">
					<span className="tab-icon"><Glyph size={22} d={MORE} /></span>
					<span>{t("more")}</span>
				</span>
			),
		},
	];

	return (
		<div data-glass-skip="" className="dock lg:!hidden">
			{!isAdmin && (
				<button type="button" className="composer composer-mini max-w-[28rem]" onClick={() => openAssistant()} aria-label={t("open_assistant")}>
					<span className="orb">
						<Glyph size={18} d="M11 3.5l1.9 5.6 5.6 1.9-5.6 1.9-1.9 5.6-1.9-5.6L3.5 11l5.6-1.9zM18.5 15.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z" />
					</span>
					<span>{t("ask_assistant")}</span>
				</button>
			)}
			<nav className="flex w-full justify-center" aria-label={t("menu")}>
				<GlassTabs<string>
					aria-label={t("menu")}
					size="lg"
					value={current}
					onValueChange={(id) => {
						if (id === "__more") {
							onMore();
							return;
						}
						const room = rooms.find((r) => r.id === id);
						const href = resolveNavHref(room?.href, envId);
						if (href) router.push(href);
					}}
					className="tabbar !bg-[#e9ecea]/95 shadow-lg dark:!bg-[#161d1a]"
					options={options}
				/>
			</nav>
		</div>
	);
}

// ── Trilho do assistente recolhido (computador) ──
function AssistantRail({ onOpen }: { onOpen: () => void }) {
	const t = useTranslations("console.navigation");
	return (
		<button type="button" className="chat-rail max-lg:!hidden" onClick={onOpen} aria-label={t("open_assistant")}>
			<span className="orb">
				<Glyph size={18} d="M11 3.5l1.9 5.6 5.6 1.9-5.6 1.9-1.9 5.6-1.9-5.6L3.5 11l5.6-1.9zM18.5 15.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z" />
			</span>
			<span className="chat-rail-text">{t("assistant")}</span>
		</button>
	);
}

export default function AppSidebarLayout({
	isAdmin,
	orgCtx,
	plan,
	isImpersonating,
	impersonatingEmail,
	children,
}: AppSidebarLayoutProps) {
	const [mobileOpen, setMobileOpen] = useState(false);
	const pathname = usePathname();
	const isOnboarding = pathname?.startsWith("/app/onboarding");
	const showCycleBanner = !isAdmin && !isOnboarding && shouldShowCycleBanner(pathname);
	const t = useTranslations("console.navigation");

	// Impersonation banner dismiss — sessionStorage so closing it once
	// hides it across navigations for the same tab/session.
	const [impersonationDismissed, setImpersonationDismissed] = useState(false);
	useEffect(() => {
		if (!isImpersonating) return;
		try {
			if (sessionStorage.getItem("impersonation_banner_dismissed") === "1") setImpersonationDismissed(true);
		} catch { /* ignore */ }
	}, [isImpersonating]);
	const dismissImpersonationBanner = () => {
		setImpersonationDismissed(true);
		try { sessionStorage.setItem("impersonation_banner_dismissed", "1"); } catch { /* ignore */ }
	};

	// Keep the active_env cookie in lockstep with the server-resolved
	// envId on every layout mount (stale cookies caused 403s).
	useEffect(() => {
		if (!orgCtx.envId || orgCtx.envId === "default") return;
		const current = document.cookie.match(/(?:^|;\s*)active_env=([^;]*)/)?.[1];
		if (current !== orgCtx.envId) {
			document.cookie = `active_env=${orgCtx.envId};path=/;max-age=${60 * 60 * 24 * 365}`;
		}
	}, [orgCtx.envId]);
	const pausedBannerT = useTranslations("console.paused_banner");

	// Env-switch skeleton: hides the current env's data until the new
	// env's server-side context has streamed down.
	const [switchingTo, setSwitchingTo] = useState<string | null>(null);
	useEffect(() => {
		if (switchingTo && switchingTo === orgCtx.envId) setSwitchingTo(null);
	}, [switchingTo, orgCtx.envId]);

	// O assistente à direita: aberto por padrão, a escolha fica guardada.
	// Abaixo de 1360px ele abre por cima do conteúdo (ver console.css) e
	// tapava o lado direito da tela, então ali começa recolhido.
	const [assistantFolded, setAssistantFolded] = useState(false);
	useEffect(() => {
		try {
			const saved = localStorage.getItem(ASSISTANT_FOLDED_KEY);
			setAssistantFolded(saved === null ? window.innerWidth < 1360 : saved === "1");
		} catch { /* sem armazenamento, vale só nesta visita */ }
	}, []);
	const foldAssistant = (folded: boolean) => {
		setAssistantFolded(folded);
		try { localStorage.setItem(ASSISTANT_FOLDED_KEY, folded ? "1" : "0"); } catch { /* ignore */ }
	};
	const showAssistant = !isAdmin && pathname !== "/app/chat";

	const sidebarFooter: ReactNode = (
		<div className="flex items-center justify-between gap-2 px-1">
			<UserMenu />
			<div className="flex items-center gap-1.5">
				{!isAdmin && <NotificationBell />}
				<ThemeToggle />
			</div>
		</div>
	);

	// ── Onboarding: full-screen focused experience, no shell chrome ──
	if (isOnboarding) {
		return (
			<PlanProvider plan={plan}>
				<ConsoleChrome />
				<div className="flex h-dvh flex-col text-content">
					<TopProgressBar />
					<div className="panel relative m-2 flex min-h-0 flex-1 flex-col overflow-hidden !rounded-[28px]">
						{children}
					</div>
				</div>
			</PlanProvider>
		);
	}

	return (
		<PlanProvider plan={plan}>
			<ConsoleChrome />
			<div
				className={cn(
					"shell text-content",
					showAssistant && (assistantFolded ? "with-rail" : "with-chat"),
				)}
			>
				<TopProgressBar />
				<CommandPalette enabled={isAdmin} />

				<AppSidebar
					isAdmin={isAdmin}
					mobileOpen={mobileOpen}
					setMobileOpen={setMobileOpen}
					envId={orgCtx.envId}
					footer={sidebarFooter}
					mobileTop={
						!isAdmin ? (
							<div className="mb-3 flex flex-col gap-1.5 px-1">
								<span className="label">{t("environment")}</span>
								<EnvironmentSwitcher orgCtx={orgCtx} onSwitchStart={(id) => setSwitchingTo(id)} />
							</div>
						) : null
					}
				/>

				<div className="shell-main">
					{/* ── Impersonation indicator ── */}
					{isImpersonating && !impersonationDismissed && (
						<div className="callout relative mb-2 !flex-row items-center justify-center gap-2 !py-2 text-[12px] font-medium text-amber-800 dark:text-amber-300">
							<span className="dot tone-amber" />
							<span>Impersonating <strong>{impersonatingEmail}</strong></span>
							<button
								type="button"
								onClick={dismissImpersonationBanner}
								aria-label="Dismiss impersonation banner"
								className="absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full transition-colors hover:bg-amber-500/15"
							>
								<Glyph size={14} d="M18 6L6 18M6 6l12 12" />
							</button>
						</div>
					)}

					{/* ── Cabeçalho ── */}
					<header
						className="mb-3 flex min-h-12 shrink-0 items-center justify-between gap-3 px-1"
						style={{ paddingTop: "env(safe-area-inset-top, 0px)" }}
					>
						<div className="flex min-w-0 items-center gap-3">
							<Link href="/app" aria-label="Vestigio" className="lg:hidden"><Logo /></Link>
							{!isAdmin && (
								<>
									<div className="min-w-0 max-lg:hidden sm:block">
										<EnvironmentSwitcher orgCtx={orgCtx} onSwitchStart={(id) => setSwitchingTo(id)} />
									</div>
									<div className="hidden sm:block"><AuditStatusBadge /></div>
								</>
							)}
							{isAdmin && <span className="text-sm font-semibold text-content-secondary">Platform Admin</span>}
						</div>
						<div className="flex items-center gap-2">
							{isAdmin && (
								<GlassButton size="sm" onClick={() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true }))}>
									<Glyph size={16} d="M21 21l-5.197-5.197m0 0A7.5 7.5 0 105.196 5.196a7.5 7.5 0 0010.607 10.607z" />
									<span className="hidden sm:inline">Search...</span>
									<kbd className="hidden font-geist-mono text-[10px] sm:inline">&#8984;K</kbd>
								</GlassButton>
							)}
							<GlassButton size="sm" asChild className="uppercase tracking-wider max-sm:!hidden">
								<Link href="/app/billing">{plan}</Link>
							</GlassButton>
							<div className="flex items-center gap-1.5 lg:hidden">
								{!isAdmin && <NotificationBell />}
								<UserMenu />
							</div>
						</div>
					</header>

					{/* ── Conteúdo ── */}
					<div className="shell-page">
						{!isAdmin &&
							orgCtx.environments.some((e) => e.id === orgCtx.envId && e.continuousPaused) && (
							<div className="callout mx-1 mb-3 text-sm text-amber-900 dark:text-amber-200">
								<p className="font-semibold">{pausedBannerT("title")}</p>
								<p className="text-xs opacity-80">{pausedBannerT("body")}</p>
							</div>
						)}
						{showCycleBanner && (
							<div className="px-1 pb-3">
								<CycleProgressBanner />
							</div>
						)}
						<PageFade>
							{switchingTo ? (
								<EnvSwitchSkeleton
									targetDomain={orgCtx.environments.find((e) => e.id === switchingTo)?.domain ?? "…"}
								/>
							) : (
								// Keyed on the environment so React REMOUNTS the page
								// instead of reconciling it (50 env-dependent effects
								// across 42 files never re-fetched otherwise).
								<Fragment key={orgCtx.envId ?? "no-env"}>{children}</Fragment>
							)}
						</PageFade>
					</div>
				</div>

				{/* ── Assistente: coluna no computador, trilho quando recolhido ── */}
				{showAssistant &&
					(assistantFolded ? (
						<AssistantRail onOpen={() => foldAssistant(false)} />
					) : (
						<aside className="side-chat is-peek max-lg:!hidden" aria-label={t("assistant")}>
							<CopilotPanel docked onFold={() => foldAssistant(true)} />
						</aside>
					))}

				{/* ── Celular: base fixa e assistente flutuante ── */}
				<MobileDock isAdmin={isAdmin} envId={orgCtx.envId} onMore={() => setMobileOpen(true)} />
			</div>
			{!isAdmin && (
				<>
					<div className="lg:hidden">
						<CopilotPanel />
					</div>
					<NpsPulse />
				</>
			)}
		</PlanProvider>
	);
}
