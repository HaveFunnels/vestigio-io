"use client";

import { useBranding, useFeatureFlags } from "@/components/BrandingProvider";
import { useTranslations } from "next-intl";
import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, useEffect, type ReactNode } from "react";
import { cn } from "@/libs/utils";
import {
	productNav,
	bottomNav,
	adminNav,
	type NavItem,
} from "./sidebar-nav-data";
import { usePinnedViews } from "@/hooks/usePinnedViews";

// ──────────────────────────────────────────────
// AppSidebar — sistema visual do console (REPLICAR-UI.md, 2026-12-19)
//
// Computador: barra lateral de vidro de 232px, sempre aberta, com as
// salas como pílulas (`.side-link`); a ativa é uma pílula branca com
// sombra, sem cor. Celular: a folha "Mais", que sobe de baixo com todas
// as salas em grade, aberta pela quinta aba da base.
// ──────────────────────────────────────────────

interface AppSidebarProps {
	isAdmin?: boolean;
	mobileOpen: boolean;
	setMobileOpen: (open: boolean) => void;
	/**
	 * Server-resolved env id from resolveOrgContext (passed through
	 * AppSidebarLayout). Appended to the "Plano" link as ?env=<id> so the
	 * click bypasses the active_env cookie.
	 */
	envId?: string;
	/** Rodapé da barra lateral no computador (tema, conta). */
	footer?: ReactNode;
	/** Topo da folha "Mais" do celular (seletor de ambiente). */
	mobileTop?: ReactNode;
}

export function Glyph({ d, size = 20 }: { d: string; size?: number }) {
	return (
		<svg
			viewBox="0 0 24 24"
			width={size}
			height={size}
			fill="none"
			stroke="currentColor"
			strokeWidth={1.6}
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<path d={d} />
		</svg>
	);
}

// Phase 1 UX overhaul — the "Plano" nav item links to the current
// month's strategy plan. productNav carries a "/current" sentinel so the
// data file stays declarative; we rewrite it at render time.
export function resolveNavHref(href: string | undefined, envId?: string): string | undefined {
	if (!href) return href;
	if (href === "/app/library/strategy/current") {
		const now = new Date();
		const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
		const base = `/app/library/strategy/${month}`;
		if (envId && envId !== "default" && envId !== "default_env") {
			return `${base}?env=${encodeURIComponent(envId)}`;
		}
		return base;
	}
	return href;
}

export function isNavItemActive(item: NavItem, pathname: string): boolean {
	if (item.id === "plan") {
		return pathname.startsWith("/app/library/strategy/");
	}
	if (item.id === "library") {
		return (
			pathname === "/app/library" ||
			(pathname.startsWith("/app/library/") && !pathname.startsWith("/app/library/strategy/"))
		);
	}
	if (item.href) {
		return pathname === item.href || pathname.startsWith(item.href + "/");
	}
	if (item.children) {
		return item.children.some(
			(c) => c.href && (pathname === c.href || pathname.startsWith(c.href + "/")),
		);
	}
	return false;
}

export function Logo({ className = "" }: { className?: string }) {
	const branding = useBranding();
	if (branding.logo_light?.dataUrl || branding.logo_dark?.dataUrl) {
		return (
			<span className={cn("inline-flex h-6 items-center", className)}>
				{branding.logo_light?.dataUrl && (
					<img src={branding.logo_light.dataUrl} alt="Vestigio" className="h-6 w-auto object-contain dark:hidden" />
				)}
				{branding.logo_dark?.dataUrl && (
					<img
						src={branding.logo_dark.dataUrl}
						alt="Vestigio"
						className={cn("h-6 w-auto object-contain", branding.logo_light?.dataUrl ? "hidden dark:block" : "")}
					/>
				)}
			</span>
		);
	}
	return (
		<span className={cn("inline-flex h-6 items-center", className)}>
			<Image src="/images/logo/logo.png" alt="Vestigio" width={120} height={24} className="block h-6 w-auto dark:hidden" />
			<Image src="/images/logo/logo-light.png" alt="Vestigio" width={120} height={24} className="hidden h-6 w-auto dark:block" />
		</span>
	);
}

export default function AppSidebar({
	isAdmin = false,
	mobileOpen,
	setMobileOpen,
	envId,
	footer,
	mobileTop,
}: AppSidebarProps) {
	const pathname = usePathname();
	const flags = useFeatureFlags();
	const t = useTranslations("console.navigation");
	const { pinnedViews } = usePinnedViews();

	// Grupos abertos (admin). O grupo da rota ativa está sempre aberto.
	const [expandedMenus, setExpandedMenus] = useState<Set<string>>(() => {
		const initial = new Set<string>();
		for (const item of [...productNav, ...adminNav]) {
			if (item.children?.some((c) => c.href && (pathname === c.href || pathname.startsWith(c.href + "/")))) {
				initial.add(item.id);
			}
		}
		return initial;
	});
	const toggleMenu = (id: string) =>
		setExpandedMenus((prev) => {
			const next = new Set(prev);
			if (next.has(id)) next.delete(id);
			else next.add(id);
			return next;
		});

	// Fecha a folha do celular ao navegar.
	useEffect(() => {
		setMobileOpen(false);
	}, [pathname, setMobileOpen]);

	const visibleProductNav = productNav.filter((item) => !(item.id === "chat" && !flags.ai_chat_enabled));

	// ── Item da barra lateral ──
	const renderNavItem = (item: NavItem) => {
		const active = isNavItemActive(item, pathname);
		if (item.children) {
			const open = expandedMenus.has(item.id) || active;
			return (
				<div key={item.id}>
					<button
						type="button"
						onClick={() => toggleMenu(item.id)}
						className="side-link"
						aria-expanded={open}
						aria-current={active && !open ? "page" : undefined}
					>
						<span className="tab-icon"><Glyph d={item.icon} /></span>
						<span className="flex-1 truncate">{t(item.labelKey)}</span>
						<svg
							className={cn("h-3.5 w-3.5 shrink-0 opacity-60 transition-transform duration-200", open && "rotate-90")}
							fill="none"
							viewBox="0 0 24 24"
							stroke="currentColor"
							strokeWidth={2}
						>
							<path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
						</svg>
					</button>
					{open && (
						<div className="flex flex-col gap-0.5">
							{item.children.map((child) => {
								const childActive = child.href
									? pathname === child.href || pathname.startsWith(child.href + "/")
									: false;
								return (
									<Link
										key={child.id}
										href={child.href!}
										className="side-link side-sub"
										aria-current={childActive ? "page" : undefined}
									>
										<span className="flex-1 truncate">{t(child.labelKey)}</span>
									</Link>
								);
							})}
						</div>
					)}
				</div>
			);
		}
		return (
			<Link
				key={item.id}
				href={resolveNavHref(item.href, envId)!}
				className="side-link"
				aria-current={active ? "page" : undefined}
			>
				<span className="tab-icon"><Glyph d={item.icon} /></span>
				<span className="flex-1 truncate">{t(item.labelKey)}</span>
			</Link>
		);
	};

	const renderPinnedViews = () =>
		pinnedViews.map((pv) => {
			const href = `/app/findings?view=${pv.id}`;
			const active =
				pathname === "/app/findings" &&
				typeof window !== "undefined" &&
				window.location.search.includes(pv.id);
			return (
				<Link key={`pinned-${pv.id}`} href={href} className="side-link side-sub" aria-current={active ? "page" : undefined}>
					<span className="dot" style={{ background: pv.color || "#047857" }} />
					<span className="flex-1 truncate">{pv.name}</span>
				</Link>
			);
		});

	const renderSection = (items: NavItem[]) => (
		<div className="flex flex-col gap-0.5">
			{items.flatMap((item) => {
				const nodes: ReactNode[] = [renderNavItem(item)];
				if (item.id === "findings" && pinnedViews.length > 0) {
					nodes.push(<div key="pinned-views" className="flex flex-col gap-0.5">{renderPinnedViews()}</div>);
				}
				if (item.dividerAfter) {
					nodes.push(<div key={`${item.id}-divider`} role="separator" aria-hidden="true" className="mx-3 my-2 h-px" style={{ background: "var(--neutral-line)" }} />);
				}
				return nodes;
			})}
		</div>
	);

	// ── Folha "Mais" do celular ──
	const mobileItems = isAdmin ? adminNav : visibleProductNav;
	const tileClass = (active: boolean) =>
		cn(
			"flex flex-col items-center gap-2.5 rounded-[18px] px-2 py-4 text-center transition-transform duration-200 active:scale-95",
			active ? "text-content" : "text-content-muted",
		);
	const iconPillClass = (active: boolean) =>
		cn(
			"flex h-11 w-11 items-center justify-center rounded-[14px] transition-colors",
			active ? "bg-surface-card text-accent-text shadow-[var(--shadow-lift)]" : "bg-surface-inset",
		);
	const renderTile = (item: NavItem, href: string, active: boolean) => (
		<Link key={item.id} href={href} onClick={() => setMobileOpen(false)} className={tileClass(active)}>
			<div className={iconPillClass(active)}>
				<Glyph d={item.icon} size={22} />
			</div>
			<span className="text-[11px] font-medium leading-tight">{t(item.labelKey)}</span>
		</Link>
	);

	return (
		<>
			{/* ── Computador: barra lateral de vidro ── */}
			<aside className="sidebar max-lg:!hidden" aria-label={t("menu")}>
				<div className="px-2 pb-1">
					<Link href="/app" aria-label="Vestigio"><Logo /></Link>
				</div>
				<nav className="mt-5 flex flex-col gap-0.5" aria-label={t("menu")}>
					{!isAdmin && renderSection(visibleProductNav)}
					{isAdmin && renderSection(adminNav)}
				</nav>
				<div className="mt-auto flex flex-col gap-3 pt-4">
					{!isAdmin && <div className="flex flex-col gap-0.5">{bottomNav.map((item) => renderNavItem(item))}</div>}
					{footer}
				</div>
			</aside>

			{/* ── Celular: folha "Mais" ── */}
			<div
				className={cn("fixed inset-0 z-50 lg:hidden", mobileOpen ? "visible" : "pointer-events-none invisible")}
				aria-hidden={!mobileOpen}
			>
				<div
					className={cn(
						"absolute inset-0 bg-[rgba(14,24,19,0.28)] backdrop-blur-[3px] transition-opacity duration-300",
						mobileOpen ? "opacity-100" : "opacity-0",
					)}
					onClick={() => setMobileOpen(false)}
				/>
				<div
					role="dialog"
					aria-label={t("menu")}
					className={cn(
						"absolute inset-x-0 bottom-0 flex max-h-[85vh] flex-col rounded-t-[28px] bg-surface-card shadow-[0_-20px_60px_rgba(20,20,35,0.25)]",
						"transition-transform duration-300 ease-[cubic-bezier(0.32,0.72,0,1)]",
						mobileOpen ? "translate-y-0" : "translate-y-full",
					)}
				>
					<div className="flex items-center justify-between px-5 pb-2 pt-4">
						<h2 className="font-cal text-2xl leading-none">{t("menu")}</h2>
						<button type="button" className="sheet-x" onClick={() => setMobileOpen(false)} aria-label="Fechar">×</button>
					</div>
					<nav
						className="flex-1 overflow-y-auto px-4 pt-1"
						style={{ paddingBottom: "max(1.5rem, env(safe-area-inset-bottom, 1.5rem))" }}
					>
						{mobileTop}
						<div className="grid grid-cols-3 gap-1">
							{mobileItems.flatMap((item) => {
								if (item.children) {
									return item.children.map((child) => {
										const childActive = child.href
											? pathname === child.href || pathname.startsWith(child.href + "/")
											: false;
										return renderTile(child, child.href!, childActive);
									});
								}
								return [renderTile(item, resolveNavHref(item.href, envId)!, isNavItemActive(item, pathname))];
							})}
							{!isAdmin && bottomNav.map((item) => renderTile(item, item.href!, isNavItemActive(item, pathname)))}
						</div>
						{footer && <div className="mt-4 border-t px-1 pt-4" style={{ borderColor: "var(--neutral-line)" }}>{footer}</div>}
					</nav>
				</div>
			</div>
		</>
	);
}
