"use client";

import type { MouseEvent, ReactNode } from "react";
import type { CapturedPage } from "@/components/app/VerdictFix";
import { IconPage } from "@/components/app/traffic-icons";
import { useTrafficWords, type TrafficWords } from "@/components/app/traffic-words";
import { placementName } from "../../../packages/strategy-plan/sections/traffic-fix-steps";
import type { ProductNextStep } from "../../../packages/strategy-plan/sections/traffic-product-view";
import type { ProductRow, TrafficStatement } from "../../../packages/strategy-plan/sections/traffic-statement";

// ──────────────────────────────────────────────
// The products side by side, compared by what they sell.
//
// Not by lost visits: that rate says as much about how each page is laid
// out as about the ads, so it only means something against the same
// product's own past.
// ──────────────────────────────────────────────

/** What to do about a product, in one line. */
export function nextStepText(
	step: ProductNextStep,
	kind: ProductRow["kind"],
	isStore: boolean,
	words: TrafficWords,
): string {
	const { t } = words;
	const store = isStore ? "yes" : "no";
	switch (step.kind) {
		case "pagina":
			return t("step.pagina", { n: step.paths.length });
		case "campanhas":
			return t("step.campanhas", { n: step.count });
		case "sem_resultado":
			return kind === "vitrine"
				? t("step.sem_resultado_vitrine", { store })
				: t("step.sem_resultado", { store });
		case "lugar":
			return t("step.lugar", {
				names: words.list(step.names.map((name) => placementName(name, words))),
			});
		default:
			return t(`step.${step.kind}`);
	}
}

/** The two groups we name ourselves. The rest is the customer's word. */
export function productName(
	row: Pick<ProductRow, "kind" | "name">,
	{ t }: TrafficWords,
): string {
	if (row.kind === "vitrine") return t("showcase_name");
	if (row.kind === "fora") return t("elsewhere_name");
	return row.name;
}

const QUIET: ReadonlySet<ProductNextStep["kind"]> = new Set([
	"sem_comparacao",
	"pouca_visita",
	"nada",
]);

/** Everything about the product is already on this page, so changing the
 *  address is enough. A router navigation would wait for the server. */
export function openHere(e: MouseEvent<HTMLAnchorElement>, opened?: () => void) {
	opened?.();
	if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
	e.preventDefault();
	window.history.pushState(null, "", e.currentTarget.href);
}

function Face({ page }: { page: CapturedPage | null }) {
	return (
		<span className="relative block h-[88px] w-[60px] shrink-0 overflow-hidden rounded-mid border border-edge bg-surface-inset">
			{page?.shot ? (
				// A signed link that expires, so next/image has nothing
				// stable to cache or optimise. The name is beside it.
				// eslint-disable-next-line @next/next/no-img-element
				<img
					src={page.shot.url}
					alt=""
					loading="lazy"
					className="absolute inset-x-0 top-0 w-full"
				/>
			) : (
				<span className="grid h-full place-items-center text-content-faint">
					<IconPage size={20} />
				</span>
			)}
		</span>
	);
}

export default function ProductList({
	products,
	pages,
	captured,
	steps,
	isStore,
	measured,
	cash,
	hrefOf,
	onOpen,
	reloading,
	children,
}: {
	products: ProductRow[];
	pages: TrafficStatement["productPages"];
	captured: CapturedPage[];
	steps: ReadonlyMap<string, ProductNextStep>;
	isStore: boolean;
	/** False when this account's purchases or contacts are not measured. */
	measured: boolean;
	cash: (v: number) => string;
	hrefOf: (key: string) => string;
	onOpen: (row: ProductRow) => void;
	/** The groups were just changed and the numbers are on their way. */
	reloading: boolean;
	children?: ReactNode;
}) {
	const words = useTrafficWords();
	const { t, pct, rich } = words;
	const store = isStore ? "yes" : "no";
	const rows = products.filter((p) => p.kind !== "fora");
	const rest = products.find((p) => p.kind === "fora");
	// A rate that could halve tomorrow gets no bar, and does not set the
	// scale: one lucky sale in 90 visits would draw the longest of all.
	const isThin = (p: ProductRow) => p.resultsMargin >= p.resultsPer100 / 2;
	const best = Math.max(0, ...rows.filter((p) => !isThin(p)).map((p) => p.resultsPer100));
	const unit = isStore ? "compras" : "contatos";

	const faceOf = (p: ProductRow): CapturedPage | null => {
		const own = [p.mainPath, ...pages.filter((g) => g.key === p.key).map((g) => g.path)];
		for (const path of own) {
			const page = captured.find((c) => c.path === path && c.shot);
			if (page) return page;
		}
		return null;
	};

	return (
		<section className="mb-6 overflow-hidden rounded-card border border-edge bg-surface-card">
			<div className="px-5 pb-3 pt-4">
				<h2 className="text-[16px] font-semibold text-content">
					{t("products.title", { store })}
				</h2>
				<p className="mt-1 text-[13px] leading-relaxed text-content-muted">
					{t("products.subtitle")}
				</p>
			</div>
			<ul
				aria-busy={reloading}
				className={`divide-y divide-edge border-t border-edge ${reloading ? "animate-pulse" : ""}`}
			>
				{rows.map((p) => {
					const step = steps.get(p.key);
					const thin = isThin(p);
					return (
						<li key={p.key}>
							<a
								href={hrefOf(p.key)}
								onClick={(e) => openHere(e, () => onOpen(p))}
								className="flex items-start gap-4 px-5 py-4 transition-colors hover:bg-surface-card-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-current"
							>
								<Face page={faceOf(p)} />
								<span className="grid min-w-0 flex-1 gap-x-8 gap-y-2.5 md:grid-cols-[minmax(0,1fr)_minmax(0,17rem)]">
									<span className="min-w-0">
										<span className="block break-words text-[15px] font-semibold text-content">
											{productName(p, words)}
										</span>
										<span className="mt-0.5 block text-[12.5px] tabular-nums text-content-muted">
											{t("products.visits", { n: p.sessions })}
										</span>
										{step && (
											<span
												className={`mt-1.5 block text-[13.5px] leading-snug ${
													QUIET.has(step.kind)
														? "text-content-secondary"
														: "font-medium text-attention"
												}`}
											>
												{nextStepText(step, p.kind, isStore, words)}
											</span>
										)}
									</span>
									{measured && (
										<span className="min-w-0 self-center">
											<span className="block text-[13.5px] tabular-nums text-content">
												{p.results === 0
													? t("products.none", { unit })
													: rich("products.rate", {
															unit,
															rate: pct(p.resultsPer100),
															single: p.resultsPer100 === 1 ? "yes" : "no",
															b: (c) => <strong className="text-[17px]">{c}</strong>,
														})}
											</span>
											{!thin && (
												<span className="mt-1.5 block h-1.5 overflow-hidden rounded-full bg-surface-inset">
													<span
														className="block h-full rounded-full bg-accent"
														style={{ width: `${(100 * p.resultsPer100) / best}%` }}
													/>
												</span>
											)}
											{p.cost?.perResult != null && (
												<span className="mt-1.5 block text-[12.5px] tabular-nums text-content-secondary">
													{t("table.per_result", { amount: cash(p.cost.perResult), unit })}
												</span>
											)}
											{p.results > 0 && thin && (
												<span className="mt-1.5 block text-[12px] leading-snug text-content-muted">
													{t("products.thin", { unit })}
												</span>
											)}
										</span>
									)}
								</span>
								<span aria-hidden="true" className="self-center text-[18px] text-content-faint">
									›
								</span>
							</a>
						</li>
					);
				})}
			</ul>
			{(rest || children) && (
				<div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-t border-edge px-5 py-3 text-[12.5px] text-content-muted">
					{rest && (
						<a
							href={hrefOf(rest.key)}
							onClick={(e) => openHere(e, () => onOpen(rest))}
							className="underline decoration-dotted underline-offset-2 hover:text-content"
						>
							{t("products.rest", { n: rest.sessions })}
						</a>
					)}
					{children}
				</div>
			)}
		</section>
	);
}
