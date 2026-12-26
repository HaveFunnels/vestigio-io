"use client";

import type { MouseEvent, ReactNode } from "react";
import type { CapturedPage } from "@/components/app/VerdictFix";
import { IconPage } from "@/components/app/traffic-icons";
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

const n = (v: number) => v.toLocaleString("pt-BR");
const dec = (v: number) => v.toLocaleString("pt-BR", { maximumFractionDigits: 1 });

/** What to do about a product, in one line. */
export function nextStepText(step: ProductNextStep, kind: ProductRow["kind"], isStore: boolean): string {
	switch (step.kind) {
		case "pagina":
			return step.paths.length === 1
				? "Corrija a página, que perde gente demais."
				: `Corrija ${step.paths.length} páginas que perdem gente demais.`;
		case "anuncios":
			return "A página funciona. Troque os anúncios que mais perdem gente.";
		case "campanhas":
			return step.count === 1
				? "Reveja 1 campanha."
				: `Reveja ${step.count} campanhas.`;
		case "tudo":
			return "Todas as campanhas perdem gente demais. Reveja para quem os anúncios aparecem e o que eles prometem.";
		case "sem_resultado":
			if (kind === "vitrine") {
				return isStore
					? "Leve esses anúncios direto para a página de um produto."
					: "Leve esses anúncios direto para a página de um serviço.";
			}
			return isStore
				? "Confira o preço, o estoque e se dá para terminar a compra."
				: "Confira se o botão de contato funciona.";
		case "lugar":
			return `Reveja os anúncios em ${step.names.map(placementName).join(" e ")}.`;
		case "sem_comparacao":
			return "Muita gente sai sem fazer nada. Com tão poucas campanhas, ainda não dá para dizer se é a página ou o anúncio.";
		case "pouca_visita":
			return "Ainda são poucas visitas para dizer.";
		case "nada":
			return "Nada para mudar agora.";
	}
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
	const rows = products.filter((p) => p.kind !== "fora");
	const rest = products.find((p) => p.kind === "fora");
	// A rate that could halve tomorrow gets no bar, and does not set the
	// scale: one lucky sale in 90 visits would draw the longest of all.
	const isThin = (p: ProductRow) => p.resultsMargin >= p.resultsPer100 / 2;
	const best = Math.max(0, ...rows.filter((p) => !isThin(p)).map((p) => p.resultsPer100));
	const unit = isStore ? "compras" : "contatos";
	const one = unit.slice(0, -1);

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
					{isStore ? "Seus produtos" : "Seus serviços"}
				</h2>
				<p className="mt-1 text-[13px] leading-relaxed text-content-muted">
					Abra um para ver as campanhas, os lugares e as páginas dele.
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
											{p.name}
										</span>
										<span className="mt-0.5 block text-[12.5px] tabular-nums text-content-muted">
											{n(p.sessions)} visitas dos anúncios
										</span>
										{step && (
											<span
												className={`mt-1.5 block text-[13.5px] leading-snug ${
													QUIET.has(step.kind)
														? "text-content-secondary"
														: "font-medium text-attention"
												}`}
											>
												{nextStepText(step, p.kind, isStore)}
											</span>
										)}
									</span>
									{measured && (
										<span className="min-w-0 self-center">
											<span className="block text-[13.5px] tabular-nums text-content">
												{p.results === 0 ? (
													isStore ? "Nenhuma compra" : "Nenhum contato"
												) : (
													<>
														<strong className="text-[17px]">{dec(p.resultsPer100)}</strong>{" "}
														{p.resultsPer100 === 1 ? one : unit} a cada 100 visitas
													</>
												)}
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
													{cash(p.cost.perResult)} por {one}
												</span>
											)}
											{p.results > 0 && thin && (
												<span className="mt-1.5 block text-[12px] leading-snug text-content-muted">
													{isStore ? "Poucas compras" : "Poucos contatos"} até aqui: ainda pode mudar.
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
							Outras páginas: {n(rest.sessions)} {rest.sessions === 1 ? "visita" : "visitas"}
						</a>
					)}
					{children}
				</div>
			)}
		</section>
	);
}
