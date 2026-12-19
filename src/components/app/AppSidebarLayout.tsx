"use client";

import { signIn, signOut, useSession } from "next-auth/react";
import { Fragment, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { useTheme } from "next-themes";
import { useTranslations } from "next-intl";
import Link from "next/link";
import AppSidebar from "./AppSidebar";
import { AuditStatusBadge } from "./AuditStatusBadge";
import CommandPalette from "./CommandPalette";
import CycleProgressBanner from "./CycleProgressBanner";
import CopilotPanel from "./CopilotPanel";
import CopilotFab from "./CopilotFab";
import NotificationBell from "./NotificationBell";
import { PlanProvider } from "@/hooks/usePlan";
import NpsPulse from "./NpsPulse";
import { orgDropdownNav } from "./sidebar-nav-data";

// Routes where the in-flight audit banner should appear. Keep this list
// tight — the banner takes vertical space above the page content, so
// showing it on e.g. Settings would be distracting.
function shouldShowCycleBanner(pathname: string | null): boolean {
	if (!pathname) return false;
	// Show on all console pages — the user should always know when an
	// audit is running, regardless of which page they're viewing.
	return pathname.startsWith("/app/");
}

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
				className="h-full bg-linear-to-r from-emerald-400 via-white to-emerald-400 shadow-[0_0_8px_rgba(255,255,255,0.4)] transition-all duration-300 ease-out"
				style={{
					width: `${progress}%`,
					opacity: visible ? 1 : 0,
				}}
			/>
		</div>
	);
}

// ── Theme toggle ──
function ThemeToggle() {
	const { theme, setTheme } = useTheme();
	const [mounted, setMounted] = useState(false);
	useEffect(() => setMounted(true), []);

	if (!mounted) return <div className="h-7 w-7" />;

	const isDark = theme === "dark";

	return (
		<button
			onClick={() => setTheme(isDark ? "light" : "dark")}
			className="flex h-7 w-7 items-center justify-center rounded-lg text-content-faint transition-colors hover:bg-surface-card-hover hover:text-content-muted"
			aria-label={isDark ? "Light mode" : "Dark mode"}
		>
			{isDark ? (
				<svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
					<path strokeLinecap="round" strokeLinejoin="round" d="M12 3v2.25m6.364.386l-1.591 1.591M21 12h-2.25m-.386 6.364l-1.591-1.591M12 18.75V21m-4.773-4.227l-1.591 1.591M5.25 12H3m4.227-4.773L5.636 5.636M15.75 12a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0z" />
				</svg>
			) : (
				<svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
					<path strokeLinecap="round" strokeLinejoin="round" d="M21.752 15.002A9.718 9.718 0 0118 15.75c-5.385 0-9.75-4.365-9.75-9.75 0-1.33.266-2.597.748-3.752A9.753 9.753 0 003 11.25C3 16.635 7.365 21 12.75 21a9.753 9.753 0 009.002-5.998z" />
				</svg>
			)}
		</button>
	);
}

// ── Env switch skeleton ──
// Layout-true placeholder that replaces the current page content while
// the router is re-fetching data for a different environment. Renders
// a generic shape (page header + card row) that matches the majority
// of /app/* console surfaces (actions, findings, workspaces, library
// entry, inventory), so the swap-to-real feels like the content is
// materializing in place instead of the prior env's cards flashing
// through. Named lifecycle: EnvironmentSwitcher.handleSwitch flips
// switchingTo on, the RSC re-render completes with the target envId,
// the layout's useEffect clears switchingTo, and the real children
// re-mount.
function EnvSwitchSkeleton({ targetDomain }: { targetDomain: string }) {
	return (
		<div className="p-4 sm:p-6" aria-busy="true" aria-live="polite">
			{/* Status banner — narrates what's happening so the empty
			    skeleton doesn't read as "site broken". */}
			<div className="mb-6 flex items-center gap-2.5 rounded-lg border border-edge bg-surface-card/40 px-3 py-2 text-[12px]">
				<span className="relative inline-flex h-1.5 w-1.5">
					<span className="absolute inset-0 animate-ping rounded-full bg-emerald-400/60" />
					<span className="relative block h-1.5 w-1.5 rounded-full bg-emerald-400" />
				</span>
				<span className="font-medium text-content-secondary">
					Carregando <span className="font-semibold text-content">{targetDomain}</span>
				</span>
			</div>
			{/* Page-header block */}
			<div className="mb-6 space-y-2">
				<div className="h-6 w-56 animate-pulse rounded-md bg-surface-card" />
				<div className="h-3 w-96 max-w-full animate-pulse rounded-md bg-surface-card" />
			</div>
			{/* Filter strip */}
			<div className="mb-4 flex flex-wrap gap-2">
				<div className="h-8 w-32 animate-pulse rounded-md bg-surface-card" />
				<div className="h-8 w-28 animate-pulse rounded-md bg-surface-card" />
				<div className="h-8 w-24 animate-pulse rounded-md bg-surface-card" />
				<div className="ml-auto h-8 w-20 animate-pulse rounded-md bg-surface-card" />
			</div>
			{/* Card stack */}
			<div className="space-y-3">
				{Array.from({ length: 6 }).map((_, i) => (
					<div
						key={i}
						className="h-24 w-full animate-pulse rounded-2xl bg-surface-card"
					/>
				))}
			</div>
		</div>
	);
}

// ── Page fade wrapper ──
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
			className="relative min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden transition-opacity duration-200 ease-out"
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

// Single-select language picker inside the user menu. Renders a compact
// trigger row showing the current locale; clicking it expands a list of
// options. Click-outside collapses. Kept inline (no portal) so it stays
// scoped to the parent menu's stacking context.
function LanguageDropdown({
	currentCode,
	onSelect,
}: {
	currentCode: string;
	onSelect: (code: string) => Promise<void> | void;
}) {
	const [expanded, setExpanded] = useState(false);
	const current =
		LOCALE_OPTIONS.find((o) => o.code === currentCode) ?? LOCALE_OPTIONS[0];

	return (
		<div>
			<p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-content-faint">
				Language
			</p>
			<button
				type="button"
				onClick={() => setExpanded((v) => !v)}
				className="flex w-full items-center justify-between rounded-md border border-edge bg-surface-inset px-2.5 py-1.5 text-xs font-medium text-content-secondary transition-colors hover:border-content-faint hover:text-content"
				aria-haspopup="listbox"
				aria-expanded={expanded}
			>
				<span>{current.label}</span>
				<svg
					className={`h-3 w-3 transition-transform ${expanded ? "rotate-180" : ""}`}
					fill="none"
					viewBox="0 0 24 24"
					strokeWidth={2}
					stroke="currentColor"
				>
					<path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
				</svg>
			</button>
			{expanded && (
				<div
					role="listbox"
					className="mt-1 overflow-hidden rounded-md border border-edge bg-surface-card"
				>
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
									active
										? "bg-accent/10 text-accent-text"
										: "text-content-muted hover:bg-surface-card-hover hover:text-content"
								}`}
							>
								<span>{opt.label}</span>
								{active && (
									<svg
										className="h-3 w-3"
										fill="none"
										viewBox="0 0 24 24"
										strokeWidth={2.5}
										stroke="currentColor"
									>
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
			<button
				onClick={() => setOpen(!open)}
				className="flex h-9 w-9 items-center justify-center rounded-lg bg-accent/20 text-[11px] font-bold text-accent-text transition-colors hover:bg-accent/30"
				title={email}
				suppressHydrationWarning
			>
				{status === "loading" ? "" : initials}
			</button>
			{open && (
				<div className="absolute right-0 top-full z-50 mt-1.5 w-56 rounded-lg border border-edge bg-surface-card p-1 shadow-xl">
					<div className="border-b border-edge px-3 py-2">
						<p className="truncate text-xs font-medium text-content">{session?.user?.name || t("account_settings")}</p>
						<p className="truncate text-[10px] text-content-faint">{email}</p>
					</div>
					<div className="py-1">
						{orgDropdownNav.map((item) => (
							<Link
								key={item.id}
								href={item.href!}
								onClick={() => setOpen(false)}
								className="flex w-full items-center gap-2 rounded-md px-3 py-2.5 text-xs text-content-muted transition-colors hover:bg-surface-card-hover hover:text-content"
							>
								<svg className="h-3.5 w-3.5 shrink-0" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
									<path strokeLinecap="round" strokeLinejoin="round" d={item.icon} />
								</svg>
								{t(item.labelKey)}
							</Link>
						))}
					</div>
					{/* Admin-only language selector — proper single-select.
					    Lives inside the user menu but renders its own
					    expandable dropdown so it doesn't visually mix with
					    the rest of the org-level nav items. */}
					{(session?.user as any)?.role === "ADMIN" && (
						<div className="border-t border-edge px-3 py-2">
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
					<div className="border-t border-edge pt-1">
						{(session?.user as any)?.isImpersonating && (
							<button
								onClick={async () => {
									// Restore the admin session in place — don't
									// signOut, which would log the admin out too.
									// Mint a short-lived signed restore token via
									// the server (it reads the impersonation JWT
									// directly, so the admin email can't be forged
									// from the client), then signIn against the
									// "restore-admin" credentials provider.
									try {
										const res = await fetch("/api/admin/exit-impersonation", {
											method: "POST",
										});
										if (!res.ok) {
											// Fall back to signOut only when the
											// restore flow is unavailable (e.g.,
											// the impersonation JWT was wiped).
											signOut({ callbackUrl: "/app/admin/organizations" });
											return;
										}
										const { adminEmail, token } = await res.json();
										await signIn("restore-admin", {
											adminEmail,
											token,
											callbackUrl: "/app/admin/organizations",
										});
									} catch {
										signOut({ callbackUrl: "/app/admin/organizations" });
									}
								}}
								className="flex w-full items-center gap-2 rounded-md px-3 py-2.5 text-xs text-amber-400 transition-colors hover:bg-amber-500/10"
							>
								<svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
									<path strokeLinecap="round" strokeLinejoin="round" d="M9 15L3 9m0 0l6-6M3 9h12a6 6 0 010 12h-3" />
								</svg>
								Exit impersonation
							</button>
						)}
						<button
							onClick={() => signOut({ callbackUrl: "/" })}
							className="flex w-full items-center gap-2 rounded-md px-3 py-2.5 text-xs text-content-muted transition-colors hover:bg-surface-card-hover hover:text-content"
						>
							<svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
								<path strokeLinecap="round" strokeLinejoin="round" d="M15.75 9V5.25A2.25 2.25 0 0013.5 3h-6a2.25 2.25 0 00-2.25 2.25v13.5A2.25 2.25 0 007.5 21h6a2.25 2.25 0 002.25-2.25V15m3 0l3-3m0 0l-3-3m3 3H9" />
							</svg>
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
	plan,
	onSwitchStart,
}: {
	orgCtx: OrgCtx;
	plan: string;
	onSwitchStart?: (targetEnvId: string) => void;
}) {
	const router = useRouter();
	const [open, setOpen] = useState(false);
	const ref = useRef<HTMLDivElement>(null);
	const t = useTranslations("console.navigation");

	const currentEnv = orgCtx.environments.find(e => e.id === orgCtx.envId);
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
		// Signal to the shell that a switch is in flight — the main
		// content area swaps the current env's cards for a layout-true
		// skeleton until the RSC re-render lands on the target env.
		onSwitchStart?.(envId);
		// Soft switch — cookie + router.refresh() re-bootstraps the org
		// context (MCP, dashboard, sidebar) through Next's server-component
		// re-fetch without a full page reload. The previous
		// `window.location.reload()` blanked the screen and reset every
		// in-page state (open menus, draft inputs, scroll position).
		document.cookie = `active_env=${envId};path=/;max-age=${60 * 60 * 24 * 365}`;

		// Bug fix 2026-07-13 — some client pages (notably the Plano
		// viewer at /app/library/strategy/[month]) read env from the URL
		// query first, then fall back to the cookie. The sidebar links
		// this page with `?env=<id>` so the API call doesn't 403 on
		// stale cookies. But after a switch, that captured query kept
		// serving the previous env's plan even though the cookie had
		// moved on — customer switched from havefunnels to casamontelle
		// and still saw the havefunnels plan. Rewrite the query in place
		// so the fetch effect (deps: [month, envId]) re-fires against
		// the new env.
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
			// Wave 22 — explicit `action=add-env` query param so the
			// Organization page opens the Add Environment panel directly.
			// Previously the user landed on /app/organization with no
			// indication of what to do and had to hunt for the "+ Adicionar"
			// button — a critical friction point in the new-env flow.
			router.push("/app/organization?action=add-env");
		}
	}

	return (
		<div ref={ref} className="relative">
			<button
				onClick={() => setOpen(!open)}
				className="flex items-center gap-2 rounded-md px-2.5 py-2 text-sm transition-colors hover:bg-surface-card-hover"
			>
				<span className="h-2 w-2 shrink-0 rounded-full bg-emerald-500" />
				<span className="max-w-[150px] truncate font-medium text-content-secondary sm:max-w-none">{currentEnv?.domain || orgCtx.domain}</span>
				<svg className={`h-3 w-3 text-content-faint transition-transform ${open ? "rotate-180" : ""}`} fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
					<path strokeLinecap="round" strokeLinejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5" />
				</svg>
			</button>

			{open && (
				<div className="absolute left-0 top-full z-50 mt-1 w-[min(288px,calc(100vw-2rem))] rounded-lg border border-edge bg-surface-card py-1 shadow-xl">
					{/* Org name header */}
					<div className="px-3 py-2 border-b border-edge">
						<span className="text-[10px] font-semibold uppercase tracking-wider text-content-faint">{orgCtx.orgName}</span>
					</div>

					{/* Environment list */}
					<div className="py-1">
						{orgCtx.environments.map((env) => (
							<button
								key={env.id}
								onClick={() => handleSwitch(env.id)}
								className={`flex w-full items-center gap-2.5 px-3 py-3 text-sm transition-colors hover:bg-surface-card-hover ${
									env.id === orgCtx.envId ? "text-accent-text" : "text-content-muted"
								}`}
							>
								<span className={`h-1.5 w-1.5 shrink-0 rounded-full ${env.id === orgCtx.envId ? "bg-emerald-500" : "bg-content-faint"}`} />
								<span className="flex-1 text-left truncate">{env.domain}</span>
								{env.id === orgCtx.envId && (
									<svg className="h-3.5 w-3.5 shrink-0 text-accent" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
										<path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" />
									</svg>
								)}
							</button>
						))}
					</div>

					{/* Add new domain */}
					<div className="border-t border-edge pt-1 pb-1">
						<button
							onClick={handleAddNew}
							className="group flex w-full items-center gap-2.5 px-3 py-3 text-sm text-content-muted transition-colors hover:bg-surface-card-hover hover:text-content"
							title={atLimit ? t("upgrade_to_add_domains") : undefined}
						>
							<svg className="h-4 w-4 shrink-0 text-content-faint group-hover:text-accent" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
								<path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
							</svg>
							<span>{t("add_new_domain")}</span>
							{atLimit && (
								<span className="ml-auto rounded-sm bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-400">upgrade</span>
							)}
						</button>
					</div>
				</div>
			)}
		</div>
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
	const pathnameForBanner = usePathname();
	const isOnboarding = pathnameForBanner?.startsWith("/app/onboarding");
	const showCycleBanner =
		!isAdmin && !isOnboarding && shouldShowCycleBanner(pathnameForBanner);

	// Impersonation banner dismiss — sessionStorage so closing it once
	// hides it across navigations for the same tab/session but the next
	// fresh tab/login re-surfaces it (still a safety net against
	// forgetting you are inside another org).
	const [impersonationDismissed, setImpersonationDismissed] = useState(false);
	useEffect(() => {
		if (!isImpersonating) return;
		try {
			const flag = sessionStorage.getItem("impersonation_banner_dismissed");
			if (flag === "1") setImpersonationDismissed(true);
		} catch { /* ignore */ }
	}, [isImpersonating]);
	const dismissImpersonationBanner = () => {
		setImpersonationDismissed(true);
		try { sessionStorage.setItem("impersonation_banner_dismissed", "1"); } catch { /* ignore */ }
	};

	// Keep the active_env cookie in lockstep with the server-resolved
	// envId on every layout mount. Previously this only WROTE the
	// cookie when missing, which left stale values surviving across
	// session switches: if the user visited the demo (cookie=demo_env)
	// before logging in as a real customer, every page that fell back
	// to cookie-based env resolution kept sending demo_env and the
	// strategy API returned 403 (logged as [strategy-deny] reason=
	// membership-failed). Always overwriting is safe — orgCtx.envId
	// comes from resolveOrgContext on the server, which is the
	// authoritative source.
	useEffect(() => {
		if (!orgCtx.envId || orgCtx.envId === "default") return;
		const current = document.cookie
			.match(/(?:^|;\s*)active_env=([^;]*)/)?.[1];
		if (current !== orgCtx.envId) {
			document.cookie = `active_env=${orgCtx.envId};path=/;max-age=${60 * 60 * 24 * 365}`;
		}
	}, [orgCtx.envId]);
	const pausedBannerT = useTranslations("console.paused_banner");

	// Env-switch skeleton. When the user picks a different env from the
	// EnvironmentSwitcher, we need to hide the current env's data until
	// the new env's server-side context (MCP + inventory + plan) has
	// streamed down through the RSC re-render. Without this, /app/actions
	// / /app/findings / /app/library etc keep rendering the prior env's
	// cards for ~1-2s while router.refresh() finishes — visually reads
	// as cross-env data leaking into the new tenant view even though it's
	// just the intermediate paint. switchingTo holds the target envId
	// while in-flight; the useEffect below clears it once orgCtx.envId
	// prop actually flips to the target (server rendered the new env).
	const [switchingTo, setSwitchingTo] = useState<string | null>(null);
	useEffect(() => {
		if (switchingTo && switchingTo === orgCtx.envId) {
			setSwitchingTo(null);
		}
	}, [switchingTo, orgCtx.envId]);

	// ── Onboarding: full-screen focused experience, no shell chrome ──
	if (isOnboarding) {
		return (
			<PlanProvider plan={plan}>
				<div className="flex h-screen bg-surface-shell text-content">
					<TopProgressBar />
					<div className="flex flex-1 flex-col overflow-hidden">
						<div className="relative mx-2 mb-2 mt-2 flex min-h-0 flex-1 flex-col rounded-xl bg-surface shadow-lg ring-1 ring-edge/50">
							{children}
						</div>
					</div>
				</div>
			</PlanProvider>
		);
	}

	return (
		<PlanProvider plan={plan}>
		<div className="flex h-screen bg-surface-shell text-content">
			<TopProgressBar />
			<CommandPalette enabled={isAdmin} />

			{/* ── Shell layer: sidebar + topbar sit behind the content ── */}
			<AppSidebar
				isAdmin={isAdmin}
				mobileOpen={mobileOpen}
				setMobileOpen={setMobileOpen}
				envId={orgCtx.envId}
			/>

			<div className="flex min-w-0 flex-1 flex-col overflow-hidden">
				{/* ── Impersonation indicator ── */}
				{isImpersonating && !impersonationDismissed && (
					<div className="relative flex h-7 shrink-0 items-center justify-center gap-2 bg-amber-500/10 border-b border-amber-500/20 text-[11px] font-medium text-amber-400">
						<span className="h-1.5 w-1.5 rounded-full bg-amber-500 animate-pulse" />
						<span>Impersonating <strong>{impersonatingEmail}</strong></span>
						<button
							type="button"
							onClick={dismissImpersonationBanner}
							aria-label="Dismiss impersonation banner"
							className="absolute right-2 top-1/2 -translate-y-1/2 flex h-5 w-5 items-center justify-center rounded-sm text-amber-400/70 transition-colors hover:bg-amber-500/15 hover:text-amber-300"
						>
							<svg className="h-3 w-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round">
								<path d="M18 6L6 18M6 6l12 12" />
							</svg>
						</button>
					</div>
				)}
				{/* ── Top bar (part of the shell) ── */}
				{/* iOS safe-area: extend background into the notch / Dynamic
				    Island area on mobile so the top bar looks intentional,
				    not chopped. Uses min-h instead of h so the bar grows
				    with the safe-area inset instead of clipping content. */}
				<header
					className="flex min-h-12 shrink-0 items-center justify-between px-4"
					style={{ paddingTop: "env(safe-area-inset-top, 0px)" }}
				>
					<div className="flex items-center gap-3">
						{/* Mobile hamburger */}
						<button
							onClick={() => setMobileOpen(true)}
							className="rounded-lg p-2.5 text-content-faint hover:bg-surface-card-hover hover:text-content-muted md:hidden"
							aria-label="Open menu"
						>
							<svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
								<path strokeLinecap="round" strokeLinejoin="round" d="M3.75 6.75h16.5M3.75 12h16.5m-16.5 5.25h16.5" />
							</svg>
						</button>
						{/* Org name + environment switcher */}
						{!isAdmin && (
							<>
								<EnvironmentSwitcher
									orgCtx={orgCtx}
									plan={plan}
									onSwitchStart={(targetEnvId) => setSwitchingTo(targetEnvId)}
								/>
								<AuditStatusBadge />
							</>
						)}
						{isAdmin && (
							<span className="text-sm font-medium text-content-secondary">
								Platform Admin
							</span>
						)}
					</div>
					<div className="flex items-center gap-2.5">
						{/* Cmd+K search — admin only (CommandPalette routes are admin pages) */}
						{isAdmin && (
							<button
								onClick={() => {
									window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true }));
								}}
								className="flex items-center justify-center rounded-lg p-2 text-content-faint transition-colors hover:bg-surface-card-hover hover:text-content-muted sm:gap-2 sm:border sm:border-edge-subtle sm:bg-surface-card/50 sm:px-3 sm:py-1 sm:text-xs"
							>
								<svg className="h-4 w-4 sm:h-3.5 sm:w-3.5" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
									<path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-5.197-5.197m0 0A7.5 7.5 0 105.196 5.196a7.5 7.5 0 0010.607 10.607z" />
								</svg>
								<span className="hidden sm:inline">Search...</span>
								<kbd className="hidden rounded-sm border border-edge px-1 py-0.5 text-[10px] font-medium sm:inline">
									&#8984;K
								</kbd>
							</button>
						)}
						<ThemeToggle />
						{!isAdmin && <NotificationBell />}
						<Link
							href="/app/billing"
							className="rounded-sm border border-edge px-2 py-0.5 text-[10px] font-medium uppercase text-content-faint transition-colors hover:border-emerald-600/50 hover:text-emerald-400"
						>
							{plan}
						</Link>
						<UserMenu />
					</div>
				</header>

				{/* ── Content area: floats on top of the shell ── */}
				<div className="relative mx-2 mb-2 flex min-h-0 min-w-0 flex-1 flex-col rounded-xl bg-surface shadow-lg ring-1 ring-edge/50">
					{/* Wave 5 Fase 2 — paused banner. The resume-on-access hook
					    in the layout server component already dispatched a
					    catch-up cycle for the CURRENT env, so we just
					    communicate what happened rather than offer a
					    "Resume audits" button.
					    Fix #13: scope to the active env only — without this,
					    a user with multiple envs where only one is paused
					    sees the banner on every env, and the copy
					    "Resuming now" was misleading because resumeIfPaused
					    only fires for orgCtx.envId. */}
					{!isAdmin && orgCtx.environments.some(
						(e) => e.id === orgCtx.envId && e.continuousPaused,
					) && (
						<div className="mx-6 mt-4 rounded-lg border border-amber-500/30 bg-amber-500/5 px-4 py-3 text-sm text-amber-600 dark:text-amber-400">
							<p className="font-medium">{pausedBannerT("title")}</p>
							<p className="mt-0.5 text-xs text-amber-700/80 dark:text-amber-400/80">
								{pausedBannerT("body")}
							</p>
						</div>
					)}
					{showCycleBanner && (
						<div className="px-6 pt-4">
							<CycleProgressBanner />
						</div>
					)}
					<PageFade>
						{switchingTo ? (
							<EnvSwitchSkeleton
								targetDomain={
									orgCtx.environments.find((e) => e.id === switchingTo)?.domain ??
									"…"
								}
							/>
						) : (
							// Keyed on the environment so React REMOUNTS the page
							// instead of reconciling it.
							//
							// The server side already worked: the cookie flips,
							// router.refresh() re-renders the layout, and the
							// skeleton above hides the old data until orgCtx.envId
							// lands on the target. But when the skeleton cleared,
							// React saw the same component in the same position and
							// kept its state, so any client page fetching in a
							// useEffect with an env-independent dependency list
							// never re-fetched. Measured across the app: 50 such
							// effects in 42 files, which is why switching from
							// havefunnels to casamontelle appeared to do nothing
							// until a manual reload.
							//
							// A Fragment rather than a div: forces the remount
							// without inserting a DOM node that would break the
							// flex and height chain around it. Resetting page state
							// on an environment switch is also the correct
							// behaviour, not a side effect: carrying the previous
							// store's filters into another tenant is the bug this
							// replaces, in a quieter form.
							<Fragment key={orgCtx.envId ?? "no-env"}>{children}</Fragment>
						)}
					</PageFade>
				</div>
			</div>
			{/* 3.14: Vestigio AI Copilot — floating panel + FAB */}
			{!isAdmin && (
				<>
					<CopilotPanel />
					<CopilotFab />
					<NpsPulse />
				</>
			)}
		</div>
		</PlanProvider>
	);
}
