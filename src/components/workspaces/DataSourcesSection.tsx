"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { motion } from "framer-motion";
import Link from "next/link";
import { ArrowRight, KeyRound, Activity, CreditCard, ShoppingBag, Store, Megaphone, Search } from "lucide-react";
import { sourceStatus, type SourceStatus } from "@/libs/integration-words";

/*
 * Áreas monitoradas — Fontes de dados.
 *
 * Cada card é uma integração que /app/settings/data-sources gerencia
 * em detalhes. O propósito desta seção é o sumário com STATUS REAL:
 * quem está conectado, quem ainda precisa de config, e o que cada
 * conexão desbloqueia. Sem placeholders e sem listar coisas que não
 * existem ainda — espelha exatamente a lista canônica.
 */

interface Props {
	envId: string;
}

interface SourceCard {
	id: string;
	/** Brand names are the same everywhere; the rest comes from the dictionary. */
	brand?: string;
	icon: React.ComponentType<{ className?: string }>;
}

// Same list as /app/settings/data-sources.
const SOURCES: SourceCard[] = [
	{ id: "surface_audit", icon: Search },
	{ id: "saas_access", icon: KeyRound },
	{ id: "pixel", icon: Activity },
	{ id: "stripe", brand: "Stripe", icon: CreditCard },
	{ id: "shopify", brand: "Shopify", icon: ShoppingBag },
	{ id: "nuvemshop", brand: "Nuvemshop", icon: Store },
	{ id: "meta_ads", brand: "Meta Ads", icon: Megaphone },
	{ id: "google_ads", brand: "Google Ads", icon: Megaphone },
];

const GOOD = "border-emerald-500/30 bg-emerald-500/10 text-emerald-300";
const WAITING = "border-amber-500/30 bg-amber-500/10 text-amber-300";
const BAD = "border-rose-500/30 bg-rose-500/10 text-rose-300";
const QUIET = "border-edge bg-surface-inset/40 text-content-muted";

const STATUS_CLASS: Record<SourceStatus, string> = {
	verified: GOOD,
	always_on: GOOD,
	configured: WAITING,
	awaiting_manual_mfa: WAITING,
	expired: WAITING,
	failed: BAD,
	disconnected: BAD,
	not_configured: QUIET,
	coming_soon: QUIET,
};

const isOn = (status: SourceStatus) =>
	status === "verified" || status === "configured" || status === "always_on";

export default function DataSourcesSection({ envId }: Props) {
	const t = useTranslations("console.data_sources_extra");
	const [statuses, setStatuses] = useState<Record<string, SourceStatus>>({});

	useEffect(() => {
		// Best-effort: fetch the canonical statuses from the same endpoints
		// /app/settings/data-sources reads. Each integration has its own
		// status route; we only call the ones that matter for the summary
		// to keep the page responsive. Failures are silent — the default
		// "A configurar" label still reads as honest.
		let cancelled = false;

		const updates: Record<string, SourceStatus> = {};
		function commit() {
			if (!cancelled) setStatuses((prev) => ({ ...prev, ...updates }));
		}

		Promise.allSettled([
			fetch(`/api/data-sources/saas?environment_id=${encodeURIComponent(envId)}`)
				.then((r) => (r.ok ? r.json() : null))
				.then((d) => {
					if (d?.data?.status) updates.saas_access = sourceStatus(d.data.status);
				}),
			fetch(`/api/integrations?environment_id=${encodeURIComponent(envId)}`)
				.then((r) => (r.ok ? r.json() : null))
				.then((d) => {
					if (!d?.integrations) return;
					const list = d.integrations as Array<{ provider: string; status: string }>;
					for (const { provider, status } of list) updates[provider] = sourceStatus(status);
				}),
		]).then(() => commit());

		return () => {
			cancelled = true;
		};
	}, [envId]);

	const statusOf = (id: string): SourceStatus =>
		id === "surface_audit" ? "always_on" : (statuses[id] ?? "not_configured");
	const onCount = SOURCES.filter((s) => isOn(statusOf(s.id))).length;

	return (
		<motion.section
			initial={{ opacity: 0, y: 16 }}
			whileInView={{ opacity: 1, y: 0 }}
			viewport={{ once: true, margin: "-10%" }}
			transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1], delay: 0.12 }}
			className="mb-12"
		>
			<div className="mb-4 flex flex-col items-start gap-1 sm:flex-row sm:items-baseline sm:justify-between sm:gap-3">
				<h2 className="font-serif text-[20px] font-medium tracking-tight text-content">
					{t("title")}
				</h2>
				<div className="text-[11px] text-content-faint">
					{t("section.count", { on: onCount, off: SOURCES.length - onCount })}
				</div>
			</div>

			<div data-vsgp-card className="rounded-2xl border border-edge bg-surface-card p-5 sm:p-6">
				<p className="mb-5 border-b border-edge/40 pb-5 text-[13px] leading-snug text-content-secondary">
					{t("section.intro")}
				</p>

				<ul className="space-y-2">
					{SOURCES.map((s) => {
						const Icon = s.icon;
						const status = statusOf(s.id);
						return (
							<li
								key={s.id}
								className="flex flex-col gap-2 rounded-xl border border-edge/40 bg-surface-inset/20 p-3 sm:flex-row sm:items-center sm:gap-4"
							>
								<div className="flex flex-1 items-start gap-3">
									<Icon
										className="mt-0.5 h-4 w-4 shrink-0 text-content-faint"
										aria-hidden
									/>
									<div className="min-w-0">
										<div className="text-[13px] font-semibold text-content">
											{s.brand ?? t(`sources.${s.id}.title`)}
										</div>
										<div className="mt-0.5 text-[11.5px] leading-snug text-content-muted">
											{t(`sources.${s.id}.description`)}
										</div>
									</div>
								</div>
								<div className="flex items-center gap-2 sm:justify-end">
									<span
										className={`rounded-md border px-2 py-0.5 text-[10px] font-medium uppercase tracking-[0.08em] ${STATUS_CLASS[status]}`}
									>
										{t(`status.${status}`)}
									</span>
									{status !== "always_on" && (
										<Link
											href={`/app/settings/data-sources?expand=${encodeURIComponent(s.id)}`}
											className="inline-flex items-center gap-1 rounded-md border border-edge bg-surface-inset/60 px-2.5 py-1 text-[11px] font-medium text-content-secondary transition-colors hover:border-edge-focus hover:text-content"
										>
											{isOn(status) ? t("section.manage") : t("section.connect")}
											<ArrowRight className="h-3 w-3" />
										</Link>
									)}
								</div>
							</li>
						);
					})}
				</ul>

				{/* "Ver todas" — tester feedback: clicar num card específico
				    e cair na pág geral (sem destaque pro card escolhido) era
				    confuso. Agora cada card deep-linka direto pro próprio
				    card expandido, e este botão é o caminho genérico para
				    quem só quer abrir a tela inteira de fontes. */}
				<div className="mt-4 border-t border-edge/40 pt-4 text-center">
					<Link
						href="/app/settings/data-sources"
						className="inline-flex items-center gap-1.5 text-[12px] font-medium text-content-secondary transition-colors hover:text-content"
					>
						{t("section.all")}
						<ArrowRight className="h-3 w-3" />
					</Link>
				</div>
			</div>
		</motion.section>
	);
}
