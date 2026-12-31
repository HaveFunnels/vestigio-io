"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import PageHeader from "@/components/console/PageHeader";
import ArrivalsCard from "@/components/app/ArrivalsCard";
import CampaignPill from "@/components/app/CampaignPill";
import MetricInfo from "@/components/app/MetricInfo";
import OpenTheCount from "@/components/app/OpenTheCount";
import OrganiseProducts from "@/components/app/OrganiseProducts";
import ProductList, { nextStepText, openHere } from "@/components/app/ProductList";
import Scoreboard, { type ScoreboardData } from "@/components/app/Scoreboard";
import GroundTruthColumn, { type StitchData } from "@/components/app/GroundTruthColumn";
import Sparkline from "@/components/app/Sparkline";
import {
	MEASUREMENT_CHANGED_ON,
	crossesMeasurementChange,
} from "../../../../packages/strategy-plan/sections/measurement-change";
import WhatWorks from "@/components/app/WhatWorks";
import {
	IconBetter,
	IconChange,
	IconCheck,
	IconCompare,
	IconFix,
	IconMail,
	IconMessage,
	IconPage,
	IconPhone,
	IconSearch,
	IconVerdict,
	IconWhatsapp,
	IconWorse,
} from "@/components/app/traffic-icons";
import VerdictFix, {
	FixResults,
	type CapturedPage,
	type FixActions,
	type MarkedFix,
} from "@/components/app/VerdictFix";
import {
	PAGE_FLOOR_PCT,
	adIsTheTarget,
	campaignFix,
	pageFix,
	placementFix,
	placementName,
	splitDecisions,
	whatWorks,
} from "../../../../packages/strategy-plan/sections/traffic-fix-steps";
import {
	productNextStep,
	scopeToProduct,
} from "../../../../packages/strategy-plan/sections/traffic-product-view";
import type {
	CampaignRow,
	TrafficStatement as Statement,
} from "../../../../packages/strategy-plan/sections/traffic-statement";
import { useActiveEnvId } from "@/components/app/McpDataProvider";
import { useTrack } from "@/hooks/useProductTrack";

// ──────────────────────────────────────────────
// The first v2 surface, called Extrato everywhere in the code.
//
// Reads /api/traffic-statement, which groups months of already
// collected session data by campaign for the first time.
//
// Rendered as a statement, not a dashboard: one page, ordered by how
// many paid arrivals each campaign wasted, with the account's own
// median as the comparison. Twenty reviewers of the previous product
// scored its clarity at 4.8 and one of them, the least technical, gave
// it a 2 and said it made her feel stupid. So: no JSON, no charts, no
// estimates. Counts and one verdict per line.
//
// An account that sells several products opens on the list of them, and
// `?produto=` is this same page about one. With a single product there
// is no list: the account and the product are the same thing.
// ──────────────────────────────────────────────

const VERDICT: Record<CampaignRow["verdict"], { label: string; cls: string }> = {
	// Labels say what to do. "desperdício" was a money word on a page
	// that cannot price anything yet, and it contradicted the purchases
	// column on its own rows.
	// A campaign that has not run for two weeks. It stays in the
	// statement because it spent money inside the window, and it is
	// never an instruction, because there is nothing left to instruct
	// about. Two of six action verdicts on the live account were
	// telling the operator to cut campaigns already off for 18 and 20
	// days.
	// The verdict that did not exist. A product that only knows how to
	// cut is a product the operator cancels the month revenue falls,
	// and the Ads Manager ranks by cost, never by whether the traffic
	// arrived willing. On the live account this fires on 14 campaigns
	// that were previously indistinguishable from a campaign doing
	// nothing.
	escalar: {
		label: "põe mais verba",
		cls: "bg-accent/10 text-accent-text border-accent/25",
	},
	parada: {
		label: "já parou",
		cls: "bg-surface-inset text-content-muted border-edge",
	},
	cortar: {
		label: "desligar",
		cls: "bg-attention-bg text-attention border-attention/25",
	},
	corrigir: {
		label: "corrigir, não desligar",
		cls: "bg-attention-bg text-attention border-attention/25",
	},
	medicao_suspeita: {
		label: "conferir a medição",
		cls: "bg-violet-500/8 text-violet-700 dark:text-violet-300 border-violet-500/20",
	},
	sem_comparacao: {
		label: "ainda não dá para julgar",
		cls: "bg-surface-inset text-content-muted border-edge",
	},
	observar: {
		label: "observar",
		cls: "bg-surface-inset text-content-secondary border-edge",
	},
	entregando: {
		label: "entregando",
		cls: "bg-emerald-500/8 text-emerald-700 dark:text-emerald-400 border-emerald-500/20",
	},
};


function n(v: number): string {
	return v.toLocaleString("pt-BR");
}

/** A percentage in pt-BR, which uses a comma. Every rate on this page
 *  was printing "36.1%", and the reviewer most qualified to judge
 *  presentation said she audits a digital product the way she audits a
 *  drawing, by the consistency of its details. A decimal point in a
 *  Brazilian document is one of those details. */
function pct(v: number): string {
	return v.toLocaleString("pt-BR", { maximumFractionDigits: 1 });
}

/** "2026-11-23" as a person writes it. */
function dayMonth(iso: string): string {
	const [, m, d] = iso.slice(0, 10).split("-");
	return `${d}/${m}`;
}

/** "nenhuma compra", "nenhum contato". */
function noneOf(unit: CampaignRow["pauseCostUnit"]): string {
	return unit === "compras" ? "nenhuma compra" : "nenhum contato";
}

function countOf(v: number, unit: CampaignRow["pauseCostUnit"]): string {
	return `${n(v)} ${v === 1 ? unit.slice(0, -1) : unit}`;
}

/** In the ad account's own currency. Cents only where they matter. */
function money(v: number, currency: string): string {
	return v.toLocaleString("pt-BR", {
		style: "currency",
		currency,
		maximumFractionDigits: v > 0 && v < 10 ? 2 : 0,
		minimumFractionDigits: v > 0 && v < 10 ? 2 : 0,
	});
}

interface SeriesPoint {
	week: string;
	sessions: number;
	blind: number;
	blindPct: number;
}

interface TrafficSeries {
	account: SeriesPoint[];
	trend: SeriesPoint[];
	measurementChangedOn: string | null;
	byPage: Record<string, SeriesPoint[]>;
	since: string | null;
	driftPoints: number | null;
	drift: {
		totalPoints: number;
		behaviourPoints: number;
		mixPoints: number;
		campaigns: number;
		usable: boolean;
	} | null;
}

interface TrafficMove {
	kind: "campaign" | "page" | "term";
	label: string;
	nowPct: number;
	beforePct: number;
	deltaPoints: number;
	nowSessions: number;
	beforeSessions: number;
	direction: "worse" | "better";
	samePage: boolean;
	purchases: number;
	path: string | null;
}

/** Several campaigns moving the same way on one page is one fact. The
 *  same rule the statement already applies to levels, applied to
 *  changes. Mirrors sharedPageMove() in the package; kept local so the
 *  client bundle does not pull the engine. */
function sharedPath(moves: TrafficMove[]): { path: string; count: number } | null {
	const byPath = new Map<string, TrafficMove[]>();
	for (const m of moves) {
		if (m.kind !== "campaign" || !m.path) continue;
		const list = byPath.get(m.path) ?? [];
		list.push(m);
		byPath.set(m.path, list);
	}
	let best: { path: string; count: number } | null = null;
	for (const [path, list] of byPath) {
		const worse = list.filter((m) => m.direction === "worse").length;
		if (list.length < 2 || (worse !== list.length && worse !== 0)) continue;
		if (!best || list.length > best.count) best = { path, count: list.length };
	}
	return best;
}

// ──────────────────────────────────────────────
// The vocabulary, in one place so it is one edit to change.
//
// Market research finding: products name the BEHAVIOUR, not the
// measurement. Microsoft Clarity does not ship "taxa de engajamento
// inverso", it ships Dead clicks, Rage clicks, Quick backs. A short
// noun works as a column header, as a filter, inside an alert
// sentence, and in the conversation between an owner and their media
// buyer. "Acessos que não fizeram nada" is seven words and fits none
// of those.
//
// It shipped first as "visita muda", which passes every one of those
// tests and still failed: a new reader does not know what a mute visit
// is and has to go and learn it. "Visita perdida" says the thing and
// why it matters in the same two words.
// ──────────────────────────────────────────────
const LOST = {
	many: "visitas perdidas",
	Many: "Visitas perdidas",
	/** The definition, shown in a tooltip on the number rather than in
	 *  a section at the end. */
	def:
		"A pessoa entrou pelo anúncio e foi embora sem fazer nada: não rolou a página, " +
		"não tocou na tela, não clicou, não abriu formulário, WhatsApp ou telefone, " +
		"e não visitou outra página.",
} as const;

/** Plain names, because nobody calls it an instagram_dm. */
const CHANNEL_LABEL: Record<string, string> = {
	whatsapp: "WhatsApp",
	phone: "ligação (toque no telefone)",
	phone_copy: "telefone copiado",
	instagram_dm: "Direct do Instagram",
	messenger: "Messenger",
	telegram: "Telegram",
	sms: "SMS",
	email: "e-mail",
};

/** Each channel in its own colour, so the eye finds WhatsApp without
 *  reading. Platform colours where they exist, because recognition is
 *  the point. */
const CHANNEL_TINT: Record<string, string> = {
	whatsapp: "#25D366",
	phone: "#3F5663",
	phone_copy: "#6B7772",
	email: "#A8490D",
	instagram_dm: "#C13584",
	messenger: "#0084FF",
	telegram: "#229ED9",
	sms: "#3F5663",
};

/** The difference against the previous week, as a cell. Nothing when
 *  there is no comparable week: an empty cell is honest, an invented
 *  zero is not. */
function Delta({ move }: { move?: TrafficMove }) {
	if (!move) {
		return <span className="text-[11px] text-content-faint">sem comparação</span>;
	}
	const worse = move.direction === "worse";
	return (
		<span
			className={`inline-flex items-center gap-1 text-[12px] font-semibold tabular-nums ${
				worse ? "text-attention" : "text-accent-text"
			}`}
			title={`Estava em ${move.beforePct.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%`}
		>
			{worse ? <IconWorse size={12} /> : <IconBetter size={12} />}
			{move.deltaPoints > 0 ? "+" : ""}
			{move.deltaPoints.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}
		</span>
	);
}

/** What the screen is, not what we call it. It was "Extrato de tráfego
 *  pago", which needs the reader to know both halves. */
const TITLE = "Onde seus anúncios perdem dinheiro";

export default function TrafficStatementPage() {
	const [whole, setWhole] = useState<Statement | null>(null);
	const [productsCorrected, setProductsCorrected] = useState(false);
	const [regrouping, setRegrouping] = useState(false);
	const [moves, setMoves] = useState<TrafficMove[]>([]);
	const [platformConversations, setPlatformConversations] = useState<number | null>(null);
	const [series, setSeries] = useState<TrafficSeries | null>(null);
	const [periodComparable, setPeriodComparable] = useState(true);
	const [scoreboard, setScoreboard] = useState<ScoreboardData | null>(null);
	const [stitch, setStitch] = useState<StitchData | null>(null);
	const [conversionModel, setConversionModel] = useState<string | null>(null);
	const [adAccount, setAdAccount] = useState<"none" | "connected" | "error">("none");
	const [adCurrency, setAdCurrency] = useState<string | null>(null);
	/** Bumped when the operator saves a week or logs a change, so the
	 *  stitch they just fed comes back stitched. */
	const [nonce, setNonce] = useState(0);
	const [captured, setCaptured] = useState<CapturedPage[]>([]);
	const [fixes, setFixes] = useState<MarkedFix[]>([]);
	const [fixesLoaded, setFixesLoaded] = useState(false);
	const [allCampaigns, setAllCampaigns] = useState(false);
	const [wholeTable, setWholeTable] = useState(false);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);

	// Keyed on the active environment, not on []. Switching environments
	// sets a cookie and calls router.refresh(), which re-renders the
	// server layout and delivers a new envId here; an effect with an
	// empty dependency list would keep showing the previous store's
	// statement until a manual reload.
	const envId = useActiveEnvId();

	// This is the landing screen, so it carries the visit signal the plan
	// page used to: who opened the product, and who has gone quiet.
	const { track } = useTrack();
	const productKey = useSearchParams().get("produto");
	const root = useRef<HTMLDivElement>(null);
	const lastProduct = useRef(productKey);
	useEffect(() => {
		if (lastProduct.current === productKey) return;
		lastProduct.current = productKey;
		setAllCampaigns(false);
		setWholeTable(false);
		root.current?.scrollIntoView({ block: "start" });
	}, [productKey]);

	const visitFired = useRef(false);
	useEffect(() => {
		if (visitFired.current) return;
		visitFired.current = true;
		track("traffic.visit", {});
		fetch("/api/me/plan-visited", { method: "POST" }).catch(() => {});
	}, [track]);

	useEffect(() => {
		let alive = true;
		// The skeleton belongs to an empty screen, not to a refetch. A
		// save that blanks the panel the operator is typing into reads
		// as having lost their work.
		if (whole === null) setLoading(true);
		setError(null);
		fetch("/api/traffic-statement")
			.then((r) => r.json())
			.then((body) => {
				if (!alive) return;
				if (body.statement) {
					setWhole(body.statement);
					setProductsCorrected(body.productsCorrected === true);
					setMoves(Array.isArray(body.moves) ? body.moves : []);
					setPlatformConversations(
						typeof body.platformConversations === "number"
							? body.platformConversations
							: null,
					);
					setSeries(body.series ?? null);
					setPeriodComparable(body.periodComparable !== false);
					setScoreboard(body.scoreboard ?? null);
					setStitch(body.stitch ?? null);
					setConversionModel(body.conversionModel ?? null);
					setAdAccount(body.adAccount ?? "none");
					setAdCurrency(body.adCurrency ?? null);
				} else setError(body.reason ?? "sem dados");
			})
			.catch(() => alive && setError("falha ao carregar"))
			.finally(() => {
				if (!alive) return;
				setLoading(false);
				setRegrouping(false);
			});
		return () => {
			alive = false;
		};
		// `whole` is read above only to decide whether to show the
		// skeleton, and including it here would refetch on every
		// arrival. The nonce is the deliberate reload trigger.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [envId, nonce]);

	// Pictures and marked fixes arrive on their own, after the numbers.
	// Missing ones cost the panel its picture, never the statement.
	const loadFixes = useCallback(async () => {
		const body = await fetch("/api/traffic-fixes")
			.then((r) => (r.ok ? r.json() : null))
			.catch(() => null);
		return body as { pages: CapturedPage[]; fixes: MarkedFix[] } | null;
	}, []);
	useEffect(() => {
		let alive = true;
		setCaptured([]);
		setFixes([]);
		setFixesLoaded(false);
		loadFixes().then((body) => {
			if (!alive) return;
			setFixesLoaded(true);
			if (!body) return;
			setCaptured(body.pages);
			setFixes(body.fixes);
		});
		return () => {
			alive = false;
		};
	}, [envId, loadFixes]);

	const fixActions: FixActions = {
		mark: async (dimension, key, happenedOn) => {
			const res = await fetch("/api/traffic-fixes", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ dimension, key, happenedOn }),
			}).catch(() => null);
			if (!res?.ok) return false;
			track("traffic.fix_marked_done", { dimension });
			const body = await loadFixes();
			if (body) setFixes(body.fixes);
			// It saved either way. Failing to read it back is not "não salvou".
			return true;
		},
		undo: async (id) => {
			const res = await fetch(`/api/traffic-fixes?id=${encodeURIComponent(id)}`, {
				method: "DELETE",
			}).catch(() => null);
			if (!res?.ok) return false;
			track("traffic.fix_undone", {});
			setFixes((list) => list.filter((f) => f.id !== id));
			return true;
		},
		copied: (dimension, label) => track("traffic.fix_text_copied", { dimension, label }),
	};
	/** The page works for the other campaigns, so the ad is what to change. */
	const adAtFaultFor = (path: string | null) =>
		adIsTheTarget(whole?.landingPages.find((p) => p.path === path));
	const pageAt = (path: string | null) => captured.find((p) => p.path === path) ?? null;
	/** Still waiting for its before and after. Once that is out and the
	 *  verdict still stands, the button comes back. */
	const waiting = (dimension: string, key: string) =>
		fixes.find((f) => f.dimension === dimension && f.key === key && f.result === null) ?? null;

	if (loading) {
		// Shimmer, never a spinner. House rule.
		return (
			<div className="p-6">
				<PageHeader title={TITLE} />
				<div className="space-y-2">
					{Array.from({ length: 6 }).map((_, i) => (
						<div key={i} className="h-14 animate-pulse rounded-mid bg-surface-inset" />
					))}
				</div>
			</div>
		);
	}

	if (error || !whole) {
		return (
			<div className="p-6">
				<PageHeader title={TITLE} />
				<div className="rounded-card border border-edge bg-surface-card p-6 text-[13.5px] text-content-secondary">
					<p>
						Ainda não vimos visitas vindas dos seus anúncios. Assim que elas chegarem ao
						site, esta tela mostra quantas foram embora sem fazer nada, em qual página ou
						campanha isso acontece mais, e o que mudar.
					</p>
					<p className="mt-2 text-content-muted">
						Já tem anúncio rodando? Confira se o pixel da Vestigio está instalado na página
						para onde ele leva.
					</p>
				</div>
			</div>
		);
	}

	// One product when the address names one, the account otherwise. A
	// name nobody has any more falls back to the account.
	const scoped = productKey ? scopeToProduct(whole, productKey) : null;
	const product = scoped ? (whole.products.find((p) => p.key === productKey) ?? null) : null;
	const data = scoped ?? whole;
	/** The account, when it sells several things: no average leads. */
	const byProduct = product === null && whole.products.length > 0;
	const nameOfProduct = (key: string | null) =>
		byProduct ? (whole.products.find((p) => p.key === key)?.name ?? null) : null;
	const inView = (dimension: string, key: string) =>
		product === null ||
		(dimension === "page" && data.productPages.some((p) => p.path === key)) ||
		(dimension === "campaign" && data.campaigns.some((c) => (c.platformId ?? c.name) === key));
	const movesInView =
		product === null
			? moves
			: moves.filter(
					(m) =>
						(m.kind === "page" && data.landingPages.some((p) => p.path === m.label)) ||
						(m.kind === "campaign" && data.campaigns.some((c) => c.displayName === m.label)),
				);

	// 27 of 46 campaigns came back "entregando" on the real account and
	// another 14 "observar". Nine reviewers said the same thing about
	// those: "observar não é instrução", and one who reads bank
	// statements for a living put it best, that he tolerates density
	// because every line of a statement is an entry, and observar is
	// not an entry. So the table carries only what asks for a decision.
	// Pages first, and that ordering is the whole point of this release.
	//
	// Measured on the live account before changing anything: the
	// campaign-only card pointed at 9,6% of the waste, because the eight
	// campaigns it flagged are small and the waste is concentrated in one
	// page that no verdict could reach. The same card drawing from both
	// dimensions points at 76,8%, with one line instead of eight.
	//
	// A campaign landing on a flagged page is already inside that page's
	// number. Listing it again would double count the waste and, worse,
	// would invite two investigations of one cause, which is the defect
	// the shared-path grouping was added to prevent in the first place.
	const { pages: pagesNeedingDecision, campaigns: campaignsNeedingDecision } =
		splitDecisions(data);
	// The account itself, when it is bad everywhere and so nothing
	// individual stands out. Both other rulers are relative, which is
	// what keeps them from producing noise and also what made the
	// product go quiet exactly when the customer was worst.
	const accountVerdict = data.accountVerdict;
	const productVerdicts = byProduct ? whole.products.filter((p) => p.verdict !== null) : [];
	const decisionCount =
		pagesNeedingDecision.length +
		campaignsNeedingDecision.length +
		productVerdicts.length +
		(accountVerdict ? 1 : 0);

	// Kept for the sections below that are genuinely about campaigns:
	// the cut trade, the fix explanation, the campaign table.
	const needsDecision = data.campaigns.filter(
		(c) => c.verdict === "cortar" || c.verdict === "corrigir" || c.verdict === "medicao_suspeita",
	);
	// With several products each campaign is listed on its product's own
	// screen, and what is left here are the ones that belong to none.
	const spreadRows = byProduct ? data.campaigns.filter((c) => c.product === null) : [];
	const tableRows = byProduct
		? spreadRows
		: product && wholeTable
			? data.campaigns
			: needsDecision;
	const unjudged = data.campaigns.filter((c) => c.verdict === "sem_comparacao").length;
	const cutRows = data.campaigns.filter((c) => c.verdict === "cortar");
	const fixRows = data.campaigns.filter((c) => c.verdict === "corrigir");
	const fixKept = fixRows.reduce((n, c) => n + c.pauseCost, 0);
	const cutSessions = cutRows.reduce((n, c) => n + c.sessions, 0);
	const cutKept = cutRows.reduce((n, c) => n + c.pauseCost, 0);
	const watchingRows = data.campaigns.filter((c) => c.verdict === "observar");
	const watching = watchingRows.length;
	/** What the watching bucket actually holds. Printed because calling
	 *  it calm while it carries half the waste is the defect. */
	const watchingBlind = watchingRows.reduce((n, c) => n + c.arrivedBlind, 0);

	// The cut, and how much the list depends on it. Computed from the
	// same cautious rate the verdict acts on, so these three numbers
	// cannot drift from the verdict they describe.
	const crossing = (floor: number) =>
		data.campaigns.filter((c) => c.blindPctLow >= floor).length;
	const atFloor = crossing(data.thresholds.absoluteBlindPct);
	const atLower = crossing(data.thresholds.absoluteBlindPct - 5);
	const atHigher = crossing(data.thresholds.absoluteBlindPct + 5);
	const nearFloor = data.campaigns.filter(
		(c) =>
			c.blindPctLow >= data.thresholds.absoluteBlindPct &&
			c.blindPctLow - data.thresholds.absoluteBlindPct < 2,
	).length;
	const hasSpend = data.totals.spendBrl !== null;
	// No campaign has a previous baseline, so this account has not been
	// measured for a full period yet. Used to show the connect-your-ad-
	// account ask prominently once, instead of on every single load.
	// Would a change made today get a before and after? It takes 21 days
	// before it (COMPARE_DAYS) measured the way we measure now.
	const fixComparable = !crossesMeasurementChange(
		new Date(Date.now() - 21 * 86400000),
		new Date(),
	);
	const isFirstWindow =
		periodComparable && data.campaigns.every((c) => c.deltaPoints === null);

	// The page view, promoted from a footnote to the lead. It is the
	// only view that works for an account whose campaigns are each too
	// small to judge, and on the live account it says something the
	// campaign table cannot: one product page runs 36% across 155
	// campaigns while another runs 9%.
	const pages = data.landingPages;

	// Change as a COLUMN, which is the convention every mature dashboard
	// uses and the one we were not using. Search Console puts a Compare
	// toggle on the date picker and every row gains a difference; it has
	// no "what changed" screen. We had the inverse: a chapter narrating
	// three movements above a table that did not know anything had
	// moved. That shape is what reads as a report.
	const moveOf = new Map<string, TrafficMove>();
	for (const m of movesInView) moveOf.set(`${m.kind}:${m.label}`, m);
	const badPlacements = data.placements
		.filter((p) => p.verdict === "desligar" || p.verdict === "conferir")
		.sort(
			(a, b) =>
				Number(b.verdict === "desligar") - Number(a.verdict === "desligar") ||
				b.pointsAboveRest - a.pointsAboveRest,
		);
	const unsurePlacements = data.placements.filter(
		(p) => p.verdict === "observar" && p.cost?.standing === "sem_certeza",
	);
	// A service business has no purchases to count, and "0 compras" on
	// its own rows reads as failure. Same rule as isCommerce in the engine.
	const isStore =
		conversionModel === null ||
		conversionModel === "checkout" ||
		conversionModel === "purchase";
	const unit: CampaignRow["pauseCostUnit"] = isStore ? "compras" : "contatos";
	const noun = isStore ? "produto" : "serviço";
	/** The home page and the collections are a group, not a product. */
	const itself = product && product.kind !== "produto" ? "grupo" : noun;
	const works = whatWorks({
		...data,
		measured: whole.campaigns.some((c) => c.pauseCost > 0),
	});
	/** What a page was held against, in the words of this screen. */
	const pageBar = (elsewhere: number | null) =>
		elsewhere === null
			? `${PAGE_FLOOR_PCT}% das visitas`
			: `o normal nas ${whole.products.length > 0 ? `outras páginas deste ${noun}` : "suas outras páginas"} (${pct(elsewhere)}%)`;
	/** Places that lose people on any page, left out of what judges a page
	 *  or a campaign. The rows they changed say so, with the number that
	 *  produced the verdict. */
	const leftOutNames = data.placesLeftOut.map(placementName).join(" e ");
	const partJudged = (r: { sessions: number; judgedOn: { sessions: number } }) =>
		r.judgedOn.sessions !== r.sessions;
	const leftOutNote = `sem contar as visitas de ${leftOutNames}, que ${
		data.placesLeftOut.length === 1 ? "perde" : "perdem"
	} gente em qualquer página`;
	const anythingWorks =
		works.placements.length + works.campaigns.length + works.pages.length > 0;
	const allResults = data.campaigns.reduce((sum, c) => sum + c.pauseCost, 0);
	const goodResults = works.campaigns.reduce((sum, c) => sum + c.pauseCost, 0);
	const resultOf = (v: number) => (works.measured ? countOf(v, unit) : null);
	const cash = (v: number) => money(v, adCurrency ?? "BRL");
	const each = (v: number | null | undefined) => (v == null ? null : `${cash(v)} cada`);
	const one = unit.slice(0, -1);

	const pricedOut = (p: (typeof badPlacements)[number]) =>
		p.cost?.standing === "caro" || p.cost?.standing === "sem_resultado";
	const fixOfPage = (g: (typeof pagesNeedingDecision)[number]) =>
		pageFix({
			verdict: g.verdict,
			facts: pageAt(g.path)?.facts ?? null,
			copy: pageAt(g.path)?.copy ?? null,
			medianLoadMs: g.medianLoadMs,
			campaigns: data.campaigns.filter((c) => c.topLandingPath === g.path),
			elsewhereMedianPct: g.elsewhereMedianPct,
		});
	const fixOfCampaign = (c: (typeof campaignsNeedingDecision)[number]) =>
		campaignFix({
			verdict: c.verdict,
			displayName: c.displayName,
			topLandingPath: c.topLandingPath,
			pauseCost: c.pauseCost,
			pauseCostUnit: c.pauseCost === 1 ? c.pauseCostUnit.slice(0, -1) : c.pauseCostUnit,
			facts: pageAt(c.topLandingPath)?.facts ?? null,
			copy: pageAt(c.topLandingPath)?.copy ?? null,
			medianLoadMs:
				whole.landingPages.find((g) => g.path === c.topLandingPath)?.medianLoadMs ?? null,
			adAtFault: adAtFaultFor(c.topLandingPath),
			siblings: data.campaigns.filter((o) => o.topLandingPath === c.topLandingPath),
		});
	const fixOfPlacement = (p: (typeof badPlacements)[number]) =>
		placementFix(p.name, p.verdict, one, pricedOut(p));
	/** Whether any row below has a "Fiz isso" to point at. */
	const somethingToChange =
		pagesNeedingDecision.some((g) => fixOfPage(g).change) ||
		campaignsNeedingDecision.some((c) => fixOfCampaign(c).change) ||
		(!product && badPlacements.some((p) => fixOfPlacement(p).change));
	const toDo = somethingToChange ? "mudar" : "rever";

	const step = product && productNextStep(whole, product);
	const organise = (label: string) => (
		<OrganiseProducts
			pages={whole.productPages}
			corrected={productsCorrected}
			isStore={isStore}
			label={label}
			onSaved={(action) => {
				track("traffic.products_organised", { action });
				setRegrouping(true);
				setNonce((k) => k + 1);
			}}
		/>
	);

	return (
		<div ref={root} className="scroll-mt-6 p-6">
			{product && (
				<a
					href="/app/traffic"
					onClick={(e) => openHere(e)}
					className="mb-3 inline-flex min-h-9 items-center gap-1.5 text-[13px] font-medium text-content-secondary hover:text-content"
				>
					<span aria-hidden="true">‹</span> Todos os {noun}s
				</a>
			)}
			<PageHeader
				title={product ? product.name : TITLE}
				subtitle={`O que as pessoas fizeram depois de clicar no anúncio, de ${dayMonth(data.windowStart)} a ${dayMonth(data.windowEnd)}`}
				action={
					// The history is the customer's. A paid tool that locks the
					// series is strictly worse than an open source one on an
					// axis the buyer already checks. It sat as a footnote at the
					// end of the page, where it was taken for removed.
					!product && series && series.account.length > 0 ? (
						<a
							href="/api/traffic-statement/export"
							className="inline-flex min-h-9 items-center rounded-mid border border-edge bg-surface-card px-3 py-1.5 text-[12.5px] font-medium text-content hover:bg-surface-card-hover"
						>
							Baixar planilha
						</a>
					) : undefined
				}
			/>

			{/* What this is and why it is the reader's problem, before any
			    verdict. The screen used to open on recommendations about a
			    metric it had not introduced. */}
			<section className="mb-5 rounded-card border border-edge bg-surface-card px-5 py-5">
				{byProduct ? (
					<>
						<h2 className="text-[18px] font-semibold leading-snug text-content">
							Seus anúncios trouxeram {n(data.attributedSessions)} visitas para{" "}
							{whole.products.filter((p) => p.kind === "produto").length} {noun}s.
						</h2>
						<p className="mt-2 text-[14px] leading-relaxed text-content-secondary">
							Cada campanha é comparada com as outras do mesmo {noun}, porque a média de todos
							juntos não mostra como cada um está indo.
						</p>
						<p className="mt-2 text-[14px] leading-relaxed text-content-secondary">
							De cada 100 visitas, {Math.round(data.accountBlindPct)} foram embora sem fazer
							nada: não rolaram a página, não clicaram, não chamaram. Você pagou para trazer
							essas pessoas, por isso chamamos cada uma de{" "}
							<strong className="text-content">visita perdida</strong>{" "}
							<MetricInfo>{LOST.def}</MetricInfo>.
						</p>
					</>
				) : (
					<>
						<h2 className="text-[18px] font-semibold leading-snug text-content">
							De cada 100 visitas que seus anúncios trouxeram{product && " para cá"},{" "}
							<span className="text-attention">{Math.round(data.accountBlindPct)}</span> foram
							embora sem fazer nada.
						</h2>
						{product ? (
							<>
								<p className="mt-2 text-[14px] leading-relaxed text-content">
									Foram {n(product.sessions)} visitas
									{works.measured &&
										(product.results > 0 ? (
											<>
												{" "}
												e <strong>{countOf(product.results, unit)}</strong>,{" "}
												{pct(product.resultsPer100)} a cada 100 visitas
											</>
										) : (
											<> e {noneOf(unit)}</>
										))}
									.
								</p>
								<p className="mt-2 text-[13px] leading-relaxed text-content-muted">
									As {LOST.many}{" "}
									<MetricInfo>{LOST.def}</MetricInfo> dependem muito de como a página é feita.
									Compare este número com o do próprio {itself} ao longo do tempo, não com o dos
									outros.
								</p>
							</>
						) : (
							<p className="mt-2 text-[14px] leading-relaxed text-content-secondary">
								Não rolaram a página, não clicaram, não chamaram. Você pagou para trazer essas
								pessoas, por isso chamamos cada uma de{" "}
								<strong className="text-content">visita perdida</strong>{" "}
								<MetricInfo>{LOST.def}</MetricInfo>. O gerenciador de anúncios mostra quem
								clicou. Aqui você vê o que aconteceu depois do clique.
							</p>
						)}
					</>
				)}
				{hasSpend && data.totals.spendWastedBrl !== null && (
					<p className="mt-2 text-[14px] leading-relaxed text-content">
						Essas visitas custaram cerca de{" "}
						<strong>{cash(data.totals.spendWastedBrl)}</strong>
						{data.adCost
							? `, de ${dayMonth(data.adCost.since)} a ${dayMonth(data.adCost.until)}.`
							: " no período."}
						{data.adCost?.perResult != null && (
							<>
								{" "}
								Na média, cada {one} custou <strong>{cash(data.adCost.perResult)}</strong>.
							</>
						)}
					</p>
				)}
				{data.control && (
					<p className="mt-2 text-[13px] leading-relaxed text-content-muted">
						Entre quem chega ao site sem anúncio, são {Math.round(data.control.blindPct)} em
						cada 100. Parte da diferença é normal, porque muita gente que chega assim já
						conhece você.
					</p>
				)}
				<p className="mt-3 border-t border-edge pt-3 text-[13px] leading-relaxed text-content-secondary">
					{decisionCount > 0 || badPlacements.length > 0 ? (
						<>
							{byProduct
								? `Abaixo está como vai cada ${noun} e o que ${toDo} primeiro.`
								: product && !anythingWorks
									? `Abaixo está o que ${toDo} primeiro.`
									: `Abaixo está onde continuar e o que ${toDo} primeiro.`}
							{somethingToChange && (
								<>
									{" "}
									Fez a mudança? Clique em{" "}
									<strong className="text-content">Fiz isso</strong>{" "}
									{fixComparable
										? "e, três semanas depois, mostramos se funcionou."
										: "para guardar a data e a foto da página."}
								</>
							)}
						</>
					) : (
						<>
							{step && product
								? nextStepText(step, product.kind, isStore)
								: "Nada pede mudança agora."}{" "}
							Abaixo estão os números de cada{" "}
							{byProduct ? noun : "página"}, para você acompanhar.
						</>
					)}
				</p>
			</section>

			{!product && data.conversionSuspect.blocked && (
				<div className="mb-5 rounded-card border border-attention/25 bg-attention-bg px-5 py-4 text-[13.5px] leading-relaxed text-content">
					<strong>
						{isStore ? "Não estamos vendo as suas compras." : "Não estamos vendo os seus contatos."}
					</strong>{" "}
					{data.conversionSuspect.checkoutReached > 0 && isStore
						? "As pessoas chegam à finalização, mas nenhuma compra aparece para nós. O mais provável é a Vestigio não reconhecer a sua página de confirmação."
						: "Você anotou resultado nas suas semanas e nós não medimos nenhum, então a falha é do nosso lado."}{" "}
					Enquanto isso, não recomendamos desligar nenhuma campanha.
				</div>
			)}

			{/* Spend is the single most requested thing in the review, 19
			    of 20, and its absence used to be a parenthesis in the
			    last line. Three reviewers independently said the same
			    thing: buried there, it does not weaken the verdict, it
			    dismantles it. So it leads, and it asks. */}
			{/* The spend ask, which used to be a banner on every visit.
			    The content model said prominent in the first week and a
			    quiet marker after that, because a request repeated daily
			    becomes invisible and then becomes irritating. An audit
			    found it still leading every load.

			    First window is detectable without a new field: if no
			    campaign has a previous baseline, the account has not
			    been measured for a full period yet. */}
			{/* A currency means spend did arrive, so waiting would not help. */}
			{!product && !hasSpend && adAccount === "connected" && adCurrency !== null && (
				<div className="mb-5 rounded-card border border-attention/25 bg-attention-bg px-5 py-4">
					<p className="text-[13.5px] leading-relaxed text-content">
						<strong>As campanhas da conta conectada não batem com as visitas do seu site.</strong>{" "}
						Confira se é a conta que anuncia este site. Se for, os links dos anúncios precisam
						levar o nome ou o número da campanha.
					</p>
					<a
						href="/app/settings/data-sources"
						className="mt-2 inline-flex rounded-mid border border-edge bg-surface-card px-3 py-1.5 text-[12.5px] font-medium text-content hover:bg-surface-card-hover"
					>
						Ver a conta conectada
					</a>
				</div>
			)}
			{!product && !hasSpend && adAccount === "connected" && adCurrency === null && (
				<p className="mb-5 rounded-card border border-edge bg-surface-card px-5 py-4 text-[13.5px] leading-relaxed text-content">
					<strong>Sua conta de anúncio está conectada.</strong> O custo por {one} aparece aqui
					quando houver 7 dias completos de visitas medidas para comparar com o gasto.
				</p>
			)}
			{!product && !hasSpend && adAccount === "error" && (
				<div className="mb-5 rounded-card border border-attention/25 bg-attention-bg px-5 py-4">
					<p className="text-[13.5px] leading-relaxed text-content">
						<strong>Perdemos o acesso à sua conta de anúncio.</strong> Conecte de novo para
						voltar a ver o custo por {one}.
					</p>
					<a
						href="/app/settings/data-sources"
						className="mt-2 inline-flex rounded-mid border border-edge bg-surface-card px-3 py-1.5 text-[12.5px] font-medium text-content hover:bg-surface-card-hover"
					>
						Conectar de novo
					</a>
				</div>
			)}
			{!product && !hasSpend && adAccount === "none" && isFirstWindow && (
				<div className="mb-5 rounded-card border border-attention/25 bg-attention-bg px-5 py-4">
					<p className="text-[13.5px] leading-relaxed text-content">
						<strong>Quer ver isso em dinheiro?</strong> Conecte sua conta de anúncio e
						mostramos quanto custou cada {one}, por campanha e por lugar onde o anúncio
						aparece.
					</p>
					<a
						href="/app/settings/data-sources"
						className="mt-2 inline-flex rounded-mid border border-edge bg-surface-card px-3 py-1.5 text-[12.5px] font-medium text-content hover:bg-surface-card-hover"
					>
						Conectar conta de anúncio
					</a>
				</div>
			)}

			{byProduct && (
				<ProductList
					products={whole.products}
					pages={whole.productPages}
					captured={captured}
					steps={new Map(whole.products.map((p) => [p.key, productNextStep(whole, p)]))}
					isStore={isStore}
					measured={works.measured && !whole.conversionSuspect.blocked}
					cash={cash}
					hrefOf={(key) => `/app/traffic?produto=${encodeURIComponent(key)}`}
					onOpen={(p) => track("traffic.product_opened", { kind: p.kind })}
					reloading={regrouping}
				>
					{organise(`Organizar ${noun}s`)}
				</ProductList>
			)}

			{!byProduct && (!product || anythingWorks) && (
				<WhatWorks
					lead={
						!anythingWorks ? (
							works.measured ? (
								<>
									Ainda não há um lugar, campanha ou página que traga {unit} sem perder gente
									demais. Comece pelo que mudar, logo abaixo.
								</>
							) : (
								<>
									Ainda não há visitas suficientes para dizer onde seus anúncios vão melhor.
								</>
							)
						) : !works.measured ? (
							<>
								Aqui as pessoas ficam e olham a página. Ainda não medimos {unit}, então não dá
								para dizer se elas também {isStore ? "compram" : "chamam você"}.
							</>
						) : accountVerdict ? (
							<>
								A perda está alta em {product ? "todas as campanhas" : "toda a conta"}, mas é
								daqui que vêm {unit === "compras" ? "as suas compras" : "os seus contatos"}. Não
								desligue enquanto corrige o resto.
							</>
						) : (
							<>
								Trazem {unit} e não perdem mais visitas do que o normal{" "}
								{product ? `deste ${itself}` : "da sua conta"}.{" "}
								{product && pagesNeedingDecision.length > 0
									? "Pode manter, mas corrija a página, logo abaixo, antes de aumentar a verba."
									: "Pode manter."}
							</>
						)
					}
					groups={[
						{
							title: "Lugares onde o anúncio aparece",
							items: works.placements.map((p) => ({
								key: p.name,
								name: placementName(p.name),
								result: resultOf(p.results),
								cost: each(p.cost?.perResult),
								lostPct: p.arrivedBlindPct,
								sessions: p.sessions,
							})),
							note: (
								<>
									{works.placements.length > 3 && (
										<span className="block">
											Também vão bem:{" "}
											{works.placements
												.slice(3)
												.map((p) => placementName(p.name))
												.join(", ")}
											.
										</span>
									)}
									{works.weakPlacements.length > 0 && (
										<span className="mt-1.5 block">
											Não perdem gente demais, mas quase não trazem {unit}:{" "}
											{works.weakPlacements.map((p) => placementName(p.name)).join(", ")}.
										</span>
									)}
									{unsurePlacements.length > 0 && (
										<span className="mt-1.5 block">
											Perdem mais gente, mas ainda há{" "}
											{unit === "compras" ? "poucas compras" : "poucos contatos"} para dizer se
											saem caro:{" "}
											{unsurePlacements.map((p) => placementName(p.name)).join(", ")}.
										</span>
									)}
								</>
							),
						},
						{
							title: "Campanhas",
							items: works.campaigns.map((c) => ({
								key: c.platformId ?? c.name,
								name: <CampaignPill name={c.name} label={c.displayName} />,
								result: resultOf(c.pauseCost),
								cost: each(c.costPerResult),
								lostPct: c.judgedOn.blindPct,
								sessions: c.judgedOn.sessions,
							})),
							note:
								works.campaigns.length > 3 &&
								(works.measured
									? `Ao todo, ${works.campaigns.length} das ${data.campaigns.length} campanhas medidas vão bem. Elas trouxeram ${n(goodResults)} de ${countOf(allResults, unit)}.`
									: `Ao todo, ${works.campaigns.length} das ${data.campaigns.length} campanhas medidas vão bem.`),
						},
						{
							title: "Páginas",
							items: works.pages.map((g) => ({
								key: g.path,
								name: <span className="font-mono text-[12.5px]">{g.path}</span>,
								result: resultOf(g.results),
								lostPct: g.judgedOn.blindPct,
								sessions: g.judgedOn.sessions,
							})),
							note:
								works.pages.length > 3 &&
								`E mais ${works.pages.length - 3} ${works.pages.length === 4 ? "página" : "páginas"}.`,
						},
					]}
				>
					{(works.campaigns.some(partJudged) || works.pages.some(partJudged)) && (
						<p className="mt-4 text-[12.5px] leading-relaxed text-content-muted">
							Campanhas e páginas aparecem aqui {leftOutNote}.
						</p>
					)}
					{works.scale && (
						<p className="mt-4 text-[13.5px] leading-relaxed text-content">
							<strong>Quer pôr mais verba em algum lugar?</strong> Comece por{" "}
							<CampaignPill name={works.scale.name} label={works.scale.displayName} />.{" "}
							Ela trouxe {countOf(works.scale.pauseCost, unit)} em {n(works.scale.sessions)} visitas, mais por
							visita do que a média das {product ? `campanhas deste ${itself}` : "suas campanhas"}
							{works.scale.costPerResult != null && data.adCost?.perResult != null && (
								<>
									. Cada {one} custou {cash(works.scale.costPerResult)}, contra{" "}
									{cash(data.adCost.perResult)} na média
								</>
							)}
							.
						</p>
					)}
					{anythingWorks && data.adCost?.perResult != null && (
						<p className="mt-2 text-[12.5px] leading-relaxed text-content-muted">
							O custo é o que o Meta cobrou de {dayMonth(data.adCost.since)} a{" "}
							{dayMonth(data.adCost.until)}, dividido {isStore ? "pelas compras" : "pelos contatos"} que
							medimos no seu site. O gerenciador de anúncios costuma mostrar outro número, porque
							conta também quem só viu o anúncio. Se esse custo cabe na sua margem, só você sabe.
						</p>
					)}
					{anythingWorks && works.measured && data.adCost?.perResult == null && (
						<p className="mt-2 text-[12.5px] leading-relaxed text-content-muted">
							Esta lista não considera quanto cada um custou. Antes de aumentar a verba, veja o
							custo por {unit.slice(0, -1)} no gerenciador de anúncios.
						</p>
					)}
				</WhatWorks>
			)}

			{/* What moved, above the statement. Sixteen of twenty reviewers
			    scored "would you pay again in month two" lowest, for one
			    reason they all gave in the same words: month two shows
			    the same table. This is the part that is only true this
			    week. */}
			{/* The anchor. One dark card gives the panel a centre of
			    gravity, and it is in our green rather than the black the
			    reference used, so the one loud surface is still the
			    brand. It holds what changed because that is the only
			    part of this screen that is true only this week. */}
			{decisionCount > 0 && (
				<div className="mb-6 overflow-hidden rounded-card bg-linear-to-br from-[#0A5240] to-[#073A2D] text-[#D3EDE2]">
					<div className="flex items-center gap-3 px-5 pb-1 pt-5">
						<span className="grid h-8 w-8 place-items-center rounded-mid bg-white/15 text-white">
							<IconChange />
						</span>
						<span>
							<span className="block text-[14.5px] font-semibold text-white">
								O que mudar primeiro
							</span>
							<span className="block text-[12.5px] text-[#9ECFBC]">
								{/* The subtitle counts what the card holds, which is
								    no longer only campaigns. Saying "8 campanhas de
								    140" while the first line is a page would be the
								    kind of small lie that makes a reader stop
								    trusting the big numbers. */}
								{decisionCount === 1 ? "1 lugar" : `${decisionCount} lugares`} onde você paga
								por visitas que não dão em nada
							</span>
						</span>
					</div>

					{/* The account, when there is no single offender to name.
					    Placed first because it reframes everything below it:
					    reading a campaign table looking for the bad one is
					    the wrong activity when they are all the bad one. */}
					{accountVerdict && (
						<div className="mx-5 mt-4 rounded-mid bg-white/10 px-4 py-3.5">
							<p className="text-[13.5px] leading-relaxed text-[#D3EDE2]">
								O problema não está em uma campanha nem em uma página:{" "}
								<strong className="text-white">
									{pct(data.accountBlindPct)}% de todas as visitas{" "}
									{product ? "que os anúncios trazem para cá" : "dos seus anúncios"}
								</strong>{" "}
								se perdem, e as {accountVerdict.campaignsJudged} campanhas medidas estão no
								mesmo nível.
							</p>
							{accountVerdict.controlPct !== null && (
								<p className="mt-2 text-[12.5px] leading-relaxed text-[#9ECFBC]">
									{/* Reframed after five of nine media-buying
									    specialists independently rejected the old
									    sentence. It read the paid-versus-organic gap as
									    evidence that the paid traffic was bad. It is
									    not: organic and direct are mostly returning
									    customers and brand searches, on a desktop
									    browser with a warm cache, while paid DR is cold
									    interruption on mobile inside an in-app webview.
									    A gap of that size is expected, and a competent
									    media buyer would have used the overclaim to
									    throw out the whole report.

									    What the control legitimately proves is narrow
									    and still worth printing: the site works. If the
									    pages were broken, traffic arriving without an ad
									    would break on them too. */}
									As suas páginas funcionam: entre quem chega sem anúncio, só{" "}
									<strong className="text-white">
										{pct(accountVerdict.controlPct)}%
									</strong>{" "}
									vai embora sem fazer nada. Parte da diferença é esperada, porque quem
									chega assim em geral já conhece você.
								</p>
							)}
							<p className="mt-2 text-[12.5px] leading-relaxed text-[#9ECFBC]">
								Desligar uma campanha não resolve. Reveja para quem os anúncios aparecem e o
								que eles prometem.
							</p>
						</div>
					)}

					{productVerdicts.map((p) => (
						<div key={p.key} className="mx-5 mt-4 rounded-mid bg-white/10 px-4 py-3.5">
							<p className="text-[13.5px] leading-relaxed text-[#D3EDE2]">
								<strong className="text-white">{p.name}</strong>: o problema não está em uma
								campanha nem em uma página.{" "}
								<strong className="text-white">{pct(p.arrivedBlindPct)}% das visitas</strong> se
								perdem, e as {p.verdict!.campaignsJudged} campanhas medidas estão no mesmo nível.
							</p>
							<p className="mt-2 text-[12.5px] leading-relaxed text-[#9ECFBC]">
								Desligar uma campanha não resolve. Reveja para quem os anúncios aparecem e o que
								eles prometem.
							</p>
						</div>
					))}

					{/* The page comes first because that is where the waste
					    is. On the live account this single row covers 71,6%
					    of everything wasted in the month, which no campaign
					    verdict could ever reach: a page pools good and bad
					    campaigns, so its rate never crosses a floor built
					    for campaigns. */}
					{pagesNeedingDecision.length > 0 && (
						<ul className="mt-4 divide-y divide-white/[0.14] border-y border-white/[0.14]">
							{pagesNeedingDecision.map((g, i) => (
								<li key={g.path} className="px-5 py-3.5">
									<div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
										<span className="rounded-pill bg-white/15 px-2 py-0.5 text-[10.5px] font-semibold uppercase tracking-wide text-white">
											{g.verdict === "corrigir" ? "corrigir a página" : "trocar os anúncios"}
										</span>
										{nameOfProduct(g.product) && (
											<span className="text-[13.5px] font-semibold text-white">
												{nameOfProduct(g.product)}
											</span>
										)}
										<span className="break-all font-mono text-[12.5px] text-white">
											{g.path}
										</span>
									</div>
									<p className="mt-1.5 text-[13.5px] leading-relaxed text-[#D3EDE2]">
										<strong className="text-white">{pct(g.judgedOn.blindPct)}%</strong> das
										visitas que seus anúncios trazem para cá vão embora sem fazer nada
										{partJudged(g) && `, ${leftOutNote}`}.{" "}
										{/* A product with a single page: the share says nothing. */}
										{!(product && data.landingPages.length === 1) && (
											<>
												{partJudged(g) ? "Somando todos os lugares, ela tem" : "Isso é"}{" "}
												<strong className="text-white">{pct(g.wasteShare)}%</strong> de todas as{" "}
												{product ? `${LOST.many} deste ${itself}` : `suas ${LOST.many}`}.{" "}
											</>
										)}
										{/* Justified with the number that produced the
										    verdict, which is the comparison against
										    campaigns landing elsewhere on this site, not
										    the account median. Explaining a conclusion
										    with a different statistic than the one that
										    reached it is the defect that arithmetic
										    checking cannot find. */}
										{g.verdict === "corrigir" ? (
											<>
												{g.campaignsDegrading} das {g.campaignsJudged} campanhas que trazem
												gente para cá perdem mais do que {pageBar(g.elsewhereMedianPct)}. Por isso o problema é a página, não os anúncios.
											</>
										) : (
											<>
												Mas só {g.campaignsDegrading} das {g.campaignsJudged} campanhas perdem
												mais do que {pageBar(g.elsewhereMedianPct)}. As outras funcionam nesta mesma página, então o problema são os
												anúncios.
											</>
										)}
									</p>
									<div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-[#9ECFBC]">
										<span>
											{partJudged(g)
												? `${pct(g.arrivedBlindPct)}% em todos os lugares: ${n(g.arrivedBlind)} de ${n(g.sessions)} visitas`
												: `${n(g.arrivedBlind)} de ${n(g.sessions)} visitas`}
											, margem de erro de {pct(g.marginPoints)}{" "}
											{g.marginPoints < 2 ? "ponto" : "pontos"}
										</span>
										{/* The split the product could not make. Without it,
										    "corrigir" sends the operator to rewrite copy
										    when the fix is milliseconds. Null until the
										    new pixel accumulates, and null is never drawn
										    as fast. */}
										{g.medianLoadMs !== null && (
											<span>
												abre em {pct(g.medianLoadMs / 1000)} segundos
												{g.medianLoadMs > 3000
													? ", o que já explica parte da perda"
													: ", então o problema não é lentidão"}
											</span>
										)}
									</div>
									<VerdictFix
										dimension="page"
										itemKey={g.path}
										fix={fixOfPage(g)}
										loading={!fixesLoaded}
										shot={pageAt(g.path)?.shot}
										marked={waiting("page", g.path)}
										actions={fixActions}
										startOpen={i === 0}
									/>
								</li>
							))}
						</ul>
					)}
					{/* The conclusion before its evidence. Three campaigns
					    worsening on one page is what the live account
					    produced, and listing them as three problems invites
					    three investigations of one cause. */}
					{(() => {
						const grouped = sharedPath(movesInView);
						if (!grouped) return null;
						return (
							<p className="mx-5 mt-4 flex gap-2.5 rounded-mid bg-white/10 px-4 py-3 text-[13.5px] leading-relaxed text-[#D3EDE2]">
								<IconVerdict className="mt-0.5 shrink-0" />
								<span>
									<strong className="text-white">{grouped.count} campanhas</strong> que levam
									para{" "}
									<span className="font-mono text-[12px] text-white">{grouped.path}</span>{" "}
									mudaram juntas nesta semana. Quando isso acontece com campanhas
									diferentes, a causa costuma ser a página, não os anúncios.
								</span>
							</p>
						);
					})()}
					{/* Campaigns that are NOT already inside a flagged page.
					    On the live account this list is empty, because all
					    eight campaigns that asked for a decision land on the
					    one page above. That is the correct outcome and the
					    reason the empty state below says so out loud rather
					    than rendering nothing. */}
					<ul className="flex flex-col gap-2.5 px-5 pb-5 pt-3">
						{campaignsNeedingDecision.slice(0, allCampaigns ? undefined : 5).map((c) => {
							const mv = moveOf.get(`campaign:${c.displayName}`);
							const adAtFault = adAtFaultFor(c.topLandingPath);
							return (
								<li
									key={c.platformId ?? c.name}
									className="rounded-mid border border-white/[0.14] bg-white/10 px-4 py-3"
								>
									<div className="flex flex-wrap items-center gap-x-3 gap-y-2">
										<span className="text-[17px] font-semibold tabular-nums text-white">
											{pct(c.judgedOn.blindPct)}% de {LOST.many}
										</span>
										{partJudged(c) && (
											<span className="text-[12px] text-[#9ECFBC]">{leftOutNote}</span>
										)}
										{c.marginPoints >= 5 && (
											<span className="text-[12px] text-[#9ECFBC]">
												em {n(c.sessions)} visitas, margem de erro de {pct(c.marginPoints)}{" "}
												pontos
											</span>
										)}
										{mv && (
											<span
												className={`inline-flex items-center gap-1 text-[12.5px] font-semibold tabular-nums ${
													mv.direction === "worse" ? "text-[#F7C9A4]" : "text-[#8FE3C0]"
												}`}
											>
												{mv.direction === "worse" ? (
													<IconWorse size={12} />
												) : (
													<IconBetter size={12} />
												)}
												{mv.deltaPoints > 0 ? "+" : ""}
												{pct(mv.deltaPoints)} pontos na semana
											</span>
										)}
										<CampaignPill name={c.name} label={c.displayName} tone="deep" />
										{nameOfProduct(c.product) && (
											<span className="text-[13px] font-semibold text-white">
												{nameOfProduct(c.product)}
											</span>
										)}
									</div>
									<p className="mt-2 text-[13px] leading-relaxed text-[#D3EDE2]">
										{c.verdict === "medicao_suspeita" ? (
											<>
												Quase ninguém faz nada, e isso é alto demais para ser verdade. Antes de
												mexer na verba, confira se a página do anúncio abre e se a Vestigio está
												medindo ela.
											</>
										) : c.verdict === "cortar" ? (
											<>
												{c.pauseCost > 0 ? (
													<>
														Se desligar, você perde{" "}
														<strong className="font-semibold text-white">
															{countOf(c.pauseCost, c.pauseCostUnit)}
														</strong>
														.
													</>
												) : (
													<>Não veio {noneOf(c.pauseCostUnit)} dela no período.</>
												)}{" "}
												Das{" "}
												<strong className="font-semibold text-white">
													{n(c.sessions)} visitas
												</strong>{" "}
												que você pagou, {n(c.arrivedBlind)} foram embora sem fazer nada.
											</>
										) : (
											<>
												{c.pauseCost > 0 ? (
													<>
														Não desligue: você perderia{" "}
														<strong className="font-semibold text-white">
															{countOf(c.pauseCost, c.pauseCostUnit)}
														</strong>
														.
													</>
												) : (
													// "corrigir" with a zero means the engine could not
													// trust the zero. Saying "desligar não custa nada"
													// here contradicted the verdict on the same card.
													<>
														Não medimos {noneOf(c.pauseCostUnit)} dela, mas ainda não dá
														para ter certeza. Corrija antes de pensar em desligar.
													</>
												)}{" "}
												{adAtFault
													? "Outras campanhas funcionam na mesma página, então o problema é o anúncio dela."
													: "O que precisa mudar é a página para onde ela leva."}
											</>
										)}
									</p>
									<VerdictFix
										dimension="campaign"
										itemKey={c.platformId ?? c.name}
										fix={fixOfCampaign(c)}
										loading={!fixesLoaded}
										shot={c.verdict === "corrigir" && !adAtFault ? pageAt(c.topLandingPath)?.shot : null}
										marked={waiting("campaign", c.platformId ?? c.name)}
										actions={fixActions}
									/>
								</li>
							);
						})}
					</ul>
					{campaignsNeedingDecision.length > 5 && (
						<div className="border-t border-white/[0.14] px-5 py-2.5 text-[11.5px] text-[#9ECFBC]">
							<button
								type="button"
								onClick={() => setAllCampaigns(!allCampaigns)}
								aria-expanded={allCampaigns}
								className="underline decoration-dotted underline-offset-2"
							>
								{allCampaigns
									? "mostrar só as 5 primeiras"
									: `mostrar mais ${campaignsNeedingDecision.length - 5} campanhas para mudar`}
							</button>
						</div>
					)}
					{campaignsNeedingDecision.length === 0 && pagesNeedingDecision.length > 0 && (
						// Not an empty state, a conclusion. Saying that every
						// flagged campaign lands on the page above is the
						// difference between one investigation and eight.
						<div className="px-5 pb-5 pt-3 text-[12.5px] leading-relaxed text-[#9ECFBC]">
							{needsDecision.length > 0 ? (
								<>
									{needsDecision.length === 1
										? "Outra campanha com problema leva"
										: `Outras ${needsDecision.length} campanhas com problema levam`}{" "}
									para{" "}
									{pagesNeedingDecision.length === 1 ? "essa mesma página" : "essas mesmas páginas"}
									, então já {needsDecision.length === 1 ? "está contada" : "estão contadas"}{" "}
									acima.
								</>
							) : (
								<>
									Fora isso, nenhuma campanha pede mudança.
								</>
							)}
						</div>
					)}
				</div>
			)}

			{/* Our own record, placed here on purpose. The card above
			    tells the operator to cut something, and the next
			    question a person actually has is whether to believe it.
			    The answer belongs next to the claim, not in a footer.

			    It is also the one section whose numbers change every
			    week even when the customer's site does not, because it
			    is measuring us rather than their store. That is the
			    month-two problem solving itself. */}
			<FixResults fixes={fixes.filter((f) => inView(f.dimension, f.key))} />
			{!product && scoreboard && <Scoreboard data={scoreboard} />}

			{/* Where inside Meta the click came from.
			    Placed here, above everything about campaigns and pages,
			    because it is the only recommendation on this screen the
			    operator can act on in under a minute, and because the
			    engine expects it to be the first verdict this product
			    ever settles. It was computed and scored for weeks without
			    ever being rendered, which is why the scoreboard had
			    nothing to show. */}
			{(() => {
				if (badPlacements.length === 0) return null;
				return (
					<div className="mb-6 rounded-card border border-attention/20 bg-attention/5 px-5 py-4">
						<h2 className="text-[14.5px] font-semibold text-content">
							{badPlacements.length === 1 ? "Um lugar para rever" : "Lugares para rever"}
						</h2>
						{product && (
							<p className="mt-0.5 text-[12.5px] leading-relaxed text-content-muted">
								Só nas campanhas deste {itself}. Nos outros, o mesmo lugar pode ir bem.
							</p>
						)}
						<div className="divide-y divide-attention/20">
							{badPlacements.map((p) => {
								const c = p.cost;
								const byCost = pricedOut(p);
								return (
									<div key={p.name} className="py-3 last:pb-0">
										<div className="mb-1 flex flex-wrap items-center gap-x-2.5 gap-y-1">
											<h3 className="text-[15px] font-semibold text-content">
												{placementName(p.name)}
											</h3>
											<span className="rounded-pill border border-attention/25 bg-attention-bg px-2.5 py-0.5 text-[11.5px] font-medium text-attention">
												{p.verdict === "desligar" ? "desligar" : "comparar o custo"}
											</span>
										</div>
										{c && c.restPerResult !== null && byCost && (
											<p className="text-[14px] leading-relaxed text-content">
												{c.perResult !== null ? (
													<>
														Cada {one} que veio de lá custou{" "}
														<strong className="text-attention">{cash(c.perResult)}</strong>. Nas
														mesmas campanhas, os outros lugares custaram{" "}
														{cash(c.restPerResult)} por {one}.
													</>
												) : (
													<>
														Você gastou{" "}
														<strong className="text-attention">{cash(c.spend)}</strong> lá e não
														veio {noneOf(unit)}. Nos outros lugares das mesmas campanhas, esse
														valor traria cerca de{" "}
														{countOf(Math.round(c.spend / c.restPerResult), unit)}.
													</>
												)}
											</p>
										)}
										{!byCost && (
											<p className="text-[14px] leading-relaxed text-content">
												<strong className="text-attention">{pct(p.arrivedBlindPct)}%</strong> das
												visitas de lá vão embora sem fazer nada
												{p.restBlindPct !== null && (
													<>. Nos outros lugares, são {pct(p.restBlindPct)}%</>
												)}
												.{" "}
												{p.results > 0 ? (
													<>
														Mesmo assim vieram{" "}
														<strong>{countOf(p.results, unit)}</strong>, {pct(p.resultsPer100)} a cada
														100 visitas
														{p.restResultsPer100 !== null && (
															<>, contra {pct(p.restResultsPer100)} nos outros lugares</>
														)}
														. Só vale a pena se o clique lá for bem mais barato.
													</>
												) : p.verdict === "desligar" ? (
													<>Não veio {noneOf(unit)} de lá em {n(p.sessions)} visitas.</>
												) : (
													<>
														Não medimos {noneOf(unit)} de lá, mas ainda não dá para ter certeza.
													</>
												)}
											</p>
										)}
										{placementName(p.name) === "Audience Network" && (
											<p className="mt-1.5 text-[12.5px] leading-relaxed text-content-muted">
												São aplicativos e sites de terceiros onde o Meta também exibe seus
												anúncios.
											</p>
										)}
										<VerdictFix
											dimension="placement"
											itemKey={p.name}
											fix={fixOfPlacement(p)}
											loading={!fixesLoaded}
											marked={waiting("placement", p.name)}
											actions={fixActions}
											tone="light"
											canMark={!product}
										/>
									</div>
								);
							})}
						</div>
					</div>
				);
			})()}

			{/* The memory, finally read. A rate that rots in 4 to 6 point
			    steps never trips the weekly alert, which is the failure the
			    dentist on the council described and nobody else saw: "o meu
			    CPL dobrou em seis meses e nunca cruzou nenhum limite. O
			    padrão é que apodreceu." */}
			{!product && series && series.account.length >= 3 && (
				<div className="mb-6 rounded-card border border-edge bg-surface-card px-5 py-4">
					<h2 className="mb-2 text-[14.5px] font-semibold text-content">
						Está melhorando ou piorando?
					</h2>
					<div className="flex flex-wrap items-center gap-x-4 gap-y-2">
						<Sparkline points={series.trend} />
						<p className="min-w-60 flex-1 text-[13.5px] leading-relaxed text-content-secondary">
							{series.driftPoints === null && series.measurementChangedOn ? (
								<>
									Em {dayMonth(series.measurementChangedOn)} passamos a registrar melhor o que
									cada pessoa faz: os toques na tela, em qualquer celular, e quem sai nos
									primeiros segundos. A porcentagem de visitas perdidas pode mudar por causa
									disso, sem nada ter mudado no seu site, então não comparamos as semanas de
									antes com as de depois. A tendência volta quando houver 4 semanas medidas do
									jeito novo.
								</>
							) : series.driftPoints === null ? (
								<>
									Medimos há {series.trend.length} semanas. Com mais algumas já dá para
									dizer.
								</>
							) : Math.abs(series.driftPoints) < 3 ? (
								<>Está igual há {series.trend.length} semanas.</>
							) : (
								<>
									<strong
										className={
											series.driftPoints > 0 ? "text-attention" : "text-accent-text"
										}
									>
										{series.driftPoints > 0 ? "Piorando." : "Melhorando."}
									</strong>{" "}
									De cada 100 visitas pagas, cerca de{" "}
									{Math.round(Math.abs(series.driftPoints))}{" "}
									{series.driftPoints > 0 ? "a mais" : "a menos"} se perdem do que há{" "}
									{series.trend.length} semanas.
									{/* Measured on the live account: of 34,5 points of
									    drift, 23,1 were mix and minus 0,2 behaviour. The
									    campaigns did not get worse, the operator moved
									    budget toward campaigns that were always worse.
									    Without this split the sentence above would send
									    them to fix a page that never changed. */}
									{series.drift?.usable && (
										<>
											{" "}
											{Math.abs(series.drift.mixPoints) >
											Math.abs(series.drift.behaviourPoints)
												? `A maior parte veio da troca de campanhas: mais visitas chegam agora por campanhas que sempre perderam ${series.driftPoints > 0 ? "mais" : "menos"}.`
												: series.driftPoints > 0
													? "E não foi troca de campanha: as mesmas campanhas perdem mais do que perdiam. Isso é coisa para corrigir."
													: "E não foi troca de campanha: as mesmas campanhas perdem menos do que perdiam."}{" "}
											<MetricInfo align="right">
												{`Comparamos as 3 primeiras semanas com as 3 últimas, em ${series.drift.campaigns} campanhas que aparecem nas duas pontas. Troca de campanhas: ${pct(series.drift.mixPoints)} pontos. Mesmas campanhas rendendo diferente: ${pct(series.drift.behaviourPoints)} pontos.`}
											</MetricInfo>
										</>
									)}
								</>
							)}
						</p>
					</div>
				</div>
			)}

			{/* Paid clicks that never became a readable session.
			    Previously these were dropped by a three-event gate with
			    no trace, which six of nine media-buying specialists
			    flagged independently. Measured on this account: 9.790
			    sessions, 93,9% carrying an fbclid against 96,0% in the
			    counted population, so they are clicks the operator paid
			    for. Median 1,9 second, and 9.405 of 9.406 never scrolled.

			    Deliberately NOT folded into the mute rate. Their device
			    profile is inverted against the counted traffic (81%
			    plain browser against 24%, where Meta paid traffic is 75%
			    in-app webview), so averaging them into the rate the
			    verdicts are calibrated on would move every threshold
			    without anyone deciding to. Different finding, different
			    owner: page delivery, not ad targeting.

			    With an ad account connected the card starts one step
			    earlier, at the clicks Meta counted, and every number in
			    it is of the ad account's days. The two versions never
			    show together: the second is the tail of the first. */}
			{data.arrivals ? (
				<ArrivalsCard
					arrivals={data.arrivals}
					labelOf={(name) => data.campaigns.find((c) => c.name === name)?.displayName ?? name}
				/>
			) : (
				data.notLoaded.withPaidMarker > 0 && (
					<div className="mb-6 rounded-card border border-edge bg-surface-card px-5 py-4">
						<div className="mb-1 text-[14.5px] font-semibold text-content">
							Quem clicou e nem chegou a ver a página
						</div>
						<p className="text-[15px] leading-relaxed text-content">
							Em <strong>{n(data.notLoaded.withPaidMarker)}</strong>{" "}
							{data.notLoaded.withPaidMarker === 1 ? "clique" : "cliques"} no anúncio, a página
							não terminou de abrir e a pessoa saiu.
						</p>
						<p className="mt-2 text-[12.5px] leading-relaxed text-content-muted">
							Aqui o problema pode ser a velocidade da página, não o anúncio. Abra o seu site
							pelo celular, sem Wi-Fi, e veja quanto demora. Esses cliques não estão somados às{" "}
							{LOST.many}, porque não dá para saber se a pessoa desistiu ou se a página não
							abriu a tempo.
						</p>
					</div>
				)
			)}

			{/* The human column, placed right after the drift sentence
			    because that paragraph ends on an open question. The
			    account rate climbed 32 points over eleven weeks and the
			    product cannot say why; the person reading it often can,
			    and until now had nowhere to write it down.

			    It is also the half of the trade we owe: "eu preencho
			    duas células por semana SE vocês me devolverem a
			    costura." A form that takes two numbers and returns
			    nothing is data entry, and nobody does data entry for a
			    vendor twice. */}
			{!product && (
				<GroundTruthColumn
					stitch={stitch}
					conversionModel={conversionModel}
					onSaved={() => setNonce((k) => k + 1)}
				/>
			)}

			{/* Contact, for the businesses that close off the site. The
			    esthetician had exactly one question, "quantas mensagens
			    cada anúncio me trouxe", and until the pixel learned to
			    see a WhatsApp tap the statement could say nothing at all
			    about her business. */}
			{data.contactsByChannel.length > 0 && (
				<div className="mb-6 rounded-card border border-edge bg-surface-card px-5 py-4">
					<div className="mb-4 flex items-center gap-3"><span className="grid h-8 w-8 place-items-center rounded-mid bg-surface-inset text-content-secondary"><IconMessage /></span><span className="text-[14.5px] font-semibold text-content">Quem chamou você a partir do site</span></div>
					<ul className="flex flex-wrap gap-x-6 gap-y-2">
						{data.contactsByChannel.map((c) => (
							<li key={c.channel} className="flex items-center gap-2.5 text-[13.5px] text-content">
								<span className="grid h-7 w-7 place-items-center rounded-mid text-white" style={{ background: CHANNEL_TINT[c.channel] ?? "#3F5663" }}>
									{c.channel === "whatsapp" ? (
										<IconWhatsapp size={15} />
									) : c.channel.startsWith("phone") ? (
										<IconPhone size={15} />
									) : c.channel === "email" ? (
										<IconMail size={15} />
									) : (
										<IconMessage size={15} />
									)}
								</span>
								<span>
									<strong className="tabular-nums">{n(c.sessions)}</strong>{" "}
									<span className="text-content-secondary">
										{CHANNEL_LABEL[c.channel] ?? c.channel}
									</span>
								</span>
							</li>
						))}
					</ul>
					<p className="mt-2 text-[12px] leading-relaxed text-content-muted">
						Contamos quem tocou no botão ou no link. Se a mensagem foi enviada ou a ligação foi
						atendida, isso acontece fora do site e nós não vemos.
					</p>
				</div>
			)}

			{/* The one case no pixel reaches. An ad that opens a Direct
			    message never loads the site, so there is nothing to
			    measure and the platform's own count is the only number
			    that exists. Shown with the dependency named, because
			    reducing exactly this dependency is the product's reason
			    to exist. */}
			{!product && platformConversations !== null && (
				<div className="mb-6 rounded-card border border-edge bg-surface-inset/40 px-5 py-4">
					<div className="mb-3 flex items-center gap-3"><span className="grid h-8 w-8 place-items-center rounded-mid bg-surface-inset text-content-secondary"><IconMessage /></span><span className="text-[14px] font-semibold text-content">Conversas que começaram direto no anúncio</span></div>
					<p className="text-[14px] leading-relaxed text-content">
						O Meta diz ter iniciado{" "}
						<strong>{n(platformConversations)}</strong>{" "}
						{platformConversations === 1 ? "conversa" : "conversas"} nos últimos 30 dias
						com anúncios que abrem mensagem.
					</p>
					<p className="mt-2 text-[12px] leading-relaxed text-content-muted">
						Quem clica nesse tipo de anúncio não passa pelo seu site, então não temos como
						conferir. O número é do próprio Meta.
					</p>
				</div>
			)}

			{/* The page view. Promoted because the campaign floor excludes
			    the small advertiser and the fast tester alike, and both
			    ends of the review proposed this same way out. */}
			{!byProduct && pages.length > 0 && (
				<div className="mb-6 overflow-hidden rounded-card border border-edge">
					<div className="flex items-center gap-3 border-b border-edge px-4 py-3"><span className="grid h-8 w-8 place-items-center rounded-mid bg-surface-inset text-content-secondary"><IconPage /></span><div><h2 className="text-[14.5px] font-semibold text-content">Página por página</h2><p className="text-[12.5px] leading-relaxed text-content-muted">Para onde seus anúncios levam. As primeiras são as que mais perdem gente.</p></div></div>
					<table className="w-full border-collapse text-[13px]">
						<thead>
							<tr className="text-left text-[11px] text-content-muted">
								<th className="px-4 pb-2 pt-3 font-medium">Página</th>
								<th className="px-4 pb-2 pt-3 text-right font-medium">mudança na semana</th>
								<th className="px-4 pb-2 pt-3 text-right font-medium">
									<span className="inline-flex items-center gap-1.5">
										{LOST.Many}
										<MetricInfo align="right">{LOST.def}</MetricInfo>
									</span>
								</th>
							</tr>
						</thead>
						<tbody>
							{pages.map((pg) => {
								// Which half is to blame, instead of flatly saying
								// "the page". If every campaign landing here
								// degrades, the page is the common factor; if only
								// some do, the others prove the page converts and
								// the difference is in the ads. The flat version
								// contradicted the control, which shows non-paid
								// traffic doing fine on these same pages.
								const agree =
									pg.campaignsJudged >= 2
										? pg.campaignsAboveMedian / pg.campaignsJudged
										: null;
								return (
								<tr key={pg.path} className="border-t border-edge first:border-t-0">
									<td className="px-4 py-2.5">
										<div className="font-mono text-[12px] text-content">{pg.path}</div>
										<div className="mt-1">
											<OpenTheCount
												dimension="page"
												keyValue={pg.path}
												expected={pg.arrivedBlind}
											/>
										</div>
										<div className="text-[11px] text-content-muted">
											{pg.campaigns === 1 ? "1 campanha" : `${pg.campaigns} campanhas`}
											{isStore && (
												<>
													, {countOf(pg.purchases, "compras")} em {n(pg.sessions)} visitas
												</>
											)}
										</div>
										{pg.verdict === "corrigir" && agree !== null && agree >= 0.7 && (
											<div className="mt-1 text-[11px] text-attention">
												{pg.campaignsAboveMedian} das {pg.campaignsJudged} campanhas perdem
												mais do que o normal aqui. Quando quase todas perdem no mesmo lugar, o
												problema é a página.
											</div>
										)}
										{adIsTheTarget(pg) && (
											<div className="mt-1 text-[11px] text-content-secondary">
												Só {pg.campaignsAboveMedian} das {pg.campaignsJudged} campanhas perdem
												mais do que o normal aqui. As outras funcionam, então o problema é o
												anúncio.
											</div>
										)}
									</td>
									<td className="px-4 py-2.5">
										<div className="flex items-center justify-end gap-3">
											{series?.byPage?.[pg.path] && (
												<Sparkline points={series.byPage[pg.path]} width={64} height={22} />
											)}
											<Delta move={moveOf.get(`page:${pg.path}`)} />
										</div>
									</td>
									<td className="w-[38%] px-4 py-2.5">
										<div className="flex items-center gap-2">
											<div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-inset">
												<div
													className={`h-full rounded-full ${
														pg.judgedOn.blindPct >= data.thresholds.absoluteBlindPct
															? "bg-attention/70"
															: "bg-accent/60"
													}`}
													style={{ width: `${Math.min(100, pg.arrivedBlindPct)}%` }}
												/>
											</div>
											<div className="w-[108px] text-right tabular-nums text-[12.5px] text-content">
												<strong>{pct(pg.arrivedBlindPct)}%</strong>{" "}
												<span className="text-content-muted">
													de {n(pg.sessions)}
												</span>
												{partJudged(pg) && (
													<div className="text-[11px] text-content-muted">
														{pct(pg.judgedOn.blindPct)}% sem {leftOutNames}
													</div>
												)}
											</div>
										</div>
									</td>
								</tr>
								);
							})}
						</tbody>
					</table>
				</div>
			)}

			{/* The term view. Empty for a feed advertiser, which is every
			    account measured so far, so it simply does not render.
			    Two reviewers whose whole budget is search named this as
			    the question they arrived with, and a campaign row
			    averages a buyer and a browser into nothing. */}
			{data.searchTerms.length > 0 && (
				<div className="mb-6 overflow-hidden rounded-card border border-edge">
					<div className="flex items-center gap-3 border-b border-edge px-4 py-3"><span className="grid h-8 w-8 place-items-center rounded-mid bg-surface-inset text-content-secondary"><IconSearch /></span><div><h2 className="text-[14.5px] font-semibold text-content">O que a pessoa pesquisou antes de clicar</h2><p className="text-[12.5px] leading-relaxed text-content-muted">Pesquisas que trazem gente que vai embora são candidatas a sair da sua campanha.</p></div></div>
					<table className="w-full border-collapse text-[13px]">
						<tbody>
							{data.searchTerms.slice(0, 12).map((t) => (
								<tr key={t.term} className="border-t border-edge first:border-t-0">
									<td className="px-4 py-2.5">
										<div className="text-content">{t.term}</div>
										<div className="text-[11px] text-content-muted">
											{n(t.sessions)} visitas
											{isStore && <>, {countOf(t.purchases, "compras")}</>}
										</div>
									</td>
									<td className="w-[30%] px-4 py-2.5 text-right tabular-nums">
										<div className="text-content">
											<strong>{pct(t.arrivedBlindPct)}%</strong> perdidas
										</div>
										<div className="text-[11px] text-content-muted">
											{t.campaigns === 1 ? "1 campanha" : `${t.campaigns} campanhas`}
										</div>
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}

			{tableRows.length > 0 ? (
				<div className="overflow-hidden rounded-card border border-edge">
					<div className="flex items-center gap-3 border-b border-edge px-4 py-3">
						<span className="grid h-8 w-8 place-items-center rounded-mid bg-surface-inset text-content-secondary">
							<IconCompare />
						</span>
						<div>
							<h2 className="text-[14.5px] font-semibold text-content">
								{byProduct ? `Campanhas que não são de um ${noun} só` : "Campanha por campanha"}
							</h2>
							<p className="text-[12.5px] leading-relaxed text-content-muted">
								{byProduct
									? `Levam gente para páginas de ${noun}s diferentes, ou para páginas com poucas visitas.`
									: tableRows === needsDecision
										? "Só as que pedem mudança, com o que você perderia se desligasse cada uma."
										: `Todas as deste ${itself}, com o que você perderia se desligasse cada uma.`}
							</p>
						</div>
					</div>
					<div className="overflow-x-auto">
					{/* Was nine columns, which ten reviewers said is
					    unusable on the phone they all read this on. The
					    secondary numbers moved into the campaign cell. */}
					<table className="w-full min-w-[620px] border-collapse text-[13px]">
						<thead>
							<tr className="bg-surface-inset text-left text-[11px] uppercase tracking-[0.08em] text-content-muted">
								<th className="px-4 py-3 font-semibold">campanha</th>
								<th className="px-3 py-3 text-right font-semibold">
									<span className="inline-flex items-center gap-1.5">
										{LOST.many}
										<MetricInfo align="right">{LOST.def}</MetricInfo>
									</span>
								</th>
								<th className="px-3 py-3 text-right font-semibold">
									<span className="inline-flex items-center gap-1.5">
										mudança na semana
										<MetricInfo align="right">
											Quanto a porcentagem de visitas perdidas subiu ou desceu contra a semana
											anterior. Fica sem comparação quando a campanha não rodou nas duas.
										</MetricInfo>
									</span>
								</th>
								<th className="px-3 py-3 text-right font-semibold">
									<span className="inline-flex items-center gap-1.5">
										além do normal
										<MetricInfo align="right">
											{whole.products.length > 0
												? `Quantas visitas esta campanha perdeu a mais do que as outras do mesmo ${noun} costumam perder.`
												: "Quantas visitas esta campanha perdeu a mais do que uma campanha típica sua perderia com o mesmo movimento."}
										</MetricInfo>
									</span>
								</th>
								<th className="px-3 py-3 text-right font-semibold">se desligar, perde</th>
								<th className="px-3 py-3 text-right font-semibold">
									{hasSpend ? (
										"dinheiro perdido"
									) : (
										<a
											href="/app/settings/data-sources"
											className="font-normal text-content-muted underline decoration-dotted underline-offset-2 hover:text-content"
											title="Conecte a conta de anúncio para ver quanto cada linha custou"
										>
											dinheiro perdido
										</a>
									)}
								</th>
							</tr>
						</thead>
						<tbody>
							{tableRows.map((c) => (
								<tr
									key={c.platformId ?? c.name}
									className="border-t border-edge align-top hover:bg-surface-card-hover"
								>
									<td className="px-4 py-3">
										<CampaignPill name={c.name} label={c.displayName} />
										{/* With the name, not in a last column: with spend
										    connected the table scrolls sideways and the
										    answer was the part that got cut off. */}
										<div className="mt-1.5">
											<span
												className={`inline-flex items-center whitespace-nowrap gap-1.5 rounded-pill border px-2.5 py-1 text-[11.5px] font-medium ${VERDICT[c.verdict].cls}`}
											>
												{c.verdict === "entregando" ? <IconCheck size={12} /> : <IconFix size={12} />}
												{VERDICT[c.verdict].label}
											</span>
										</div>
										<div className="mt-1.5 break-words text-[11px] text-content-muted">
											{c.source}
											{c.topLandingPath ? `, leva para ${c.topLandingPath}` : ""}
										</div>
										{/* The month-over-month move, back in the row after
										    the column was cut for width. The replicability
										    auditor called this the one thing nobody
										    reproduces in a weekend with GA4, because it
										    needs 30 days of the event already existing, so
										    it is the last thing that should disappear. It
										    reads "sem base anterior" rather than "nova":
										    three of these campaigns are dated 29/08 and
										    calling an August campaign new was simply the
										    wrong word. */}
										{c.deltaPoints !== null ? (
											<div
												className={`mt-1 text-[11px] ${
													c.deltaPoints > 2
														? "text-attention"
														: c.deltaPoints < -2
															? "text-emerald-700 dark:text-emerald-400"
															: "text-content-muted"
												}`}
											>
												era {pct(c.previousBlindPct ?? 0)}% no período anterior, agora{" "}
												{pct(c.arrivedBlindPct)}%
												{c.deltaPoints > 2 && ", piorou"}
												{c.deltaPoints < -2 && ", melhorou"}
											</div>
										) : (
											<div className="mt-1 text-[11px] text-content-faint">
												{periodComparable
													? "sem período anterior para comparar"
													: `sem comparação: nossa medição mudou em ${dayMonth(MEASUREMENT_CHANGED_ON)}`}
											</div>
										)}
										<div className="mt-1">
											<OpenTheCount
												dimension="campaign"
												keyValue={c.platformId ?? c.name}
												expected={c.arrivedBlind}
											/>
										</div>
										{c.contactSessions > 0 && (
											<div className="mt-1 text-[11px] text-content-secondary">
												{n(c.contactSessions)}{" "}
												{c.contactSessions === 1 ? "pessoa chamou" : "pessoas chamaram"} você
											</div>
										)}
										<div className="mt-1 text-[11px] text-content-muted">
											{n(c.sessions)} visitas, metade ficou até {c.medianDurationS}s,{" "}
											{/* Device on every row, not one of fifteen. When one
											    side is too thin to state a rate, the traffic mix
											    still says something true. */}
											{c.byDevice.mobile && c.byDevice.desktop ? (
												<>
													perdidas no celular {pct(c.byDevice.mobile.blindPct)}%, no computador{" "}
													{pct(c.byDevice.desktop.blindPct)}%
												</>
											) : (
												<>{pct(c.mobileSharePct)}% pelo celular</>
											)}
										</div>
									</td>
									<td className="px-3 py-3 text-right tabular-nums">
										<div className="text-content">{n(c.arrivedBlind)}</div>
										<div className="text-[11px] text-content-muted">
											{pct(c.arrivedBlindPct)}%
											{/* The margin rides on every row, not only the thin
											    ones: a reader who sees it sometimes learns to
											    distrust its absence. */}
											<span className={c.marginPoints >= 5 ? "text-attention" : ""}>
												{" "}±{pct(c.marginPoints)}
											</span>
										</div>
										{partJudged(c) && c.judgedOn.sessions > 0 && (
											<div className="text-[11px] text-content-muted">
												{pct(c.judgedOn.blindPct)}% sem {leftOutNames}
											</div>
										)}
									</td>
									<td className="px-3 py-3 text-right tabular-nums">
										<Delta move={moveOf.get(`campaign:${c.displayName}`)} />
									</td>
									<td className="px-3 py-3 text-right tabular-nums">
										{c.verdict === "sem_comparacao" ? (
											<span className="text-[11px] text-content-faint">sem comparação</span>
										) : (
											<>
												<div className="text-content">{n(c.excessBlind)}</div>
												<div className="text-[11px] text-content-muted">visitas</div>
											</>
										)}
									</td>
									<td className="px-3 py-3 text-right tabular-nums">
										<div className="text-content">{n(c.pauseCost)}</div>
										<div className="text-[11px] text-content-muted">
											{c.pauseCost === 1 ? c.pauseCostUnit.slice(0, -1) : c.pauseCostUnit}
										</div>
									</td>
									{hasSpend ? (
										<td className="px-3 py-3 text-right tabular-nums">
											<div className="text-content">
												{c.spendWastedBrl === null ? "sem dado" : cash(c.spendWastedBrl)}
											</div>
											<div className="text-[11px] text-content-muted">
												{c.spendBrl === null
													? "gasto não encontrado"
													: `de ${cash(c.spendBrl)}`}
											</div>
											{c.costPerResult !== null && (
												<div className="text-[11px] text-content-muted">
													{cash(c.costPerResult)} por {one}
												</div>
											)}
										</td>
									) : (
										<td className="px-3 py-3 text-right">
											<span className="text-[11px] text-content-faint">sem conexão</span>
										</td>
									)}
								</tr>
							))}
						</tbody>
					</table>
					</div>
				</div>
			) : byProduct || (product && unjudged === data.campaigns.length) ? null : (
				<div className="rounded-card border border-edge bg-surface-card px-5 py-4 text-[13.5px] leading-relaxed text-content">
					Nenhuma campanha pede mudança agora. Uma campanha entra aqui quando perde mais de{" "}
					{pct(data.thresholds.absoluteBlindPct)}% das visitas e bem mais do que as{" "}
					{product ? `outras deste ${itself}` : "suas outras"}.
				</div>
			)}
			{product && data.campaigns.length > needsDecision.length && (
				<button
					type="button"
					onClick={() => setWholeTable(!wholeTable)}
					aria-expanded={wholeTable}
					className="mt-3 inline-flex min-h-9 items-center rounded-mid border border-edge bg-surface-card px-3 py-1.5 text-[12.5px] font-medium text-content hover:bg-surface-card-hover"
				>
					{wholeTable
						? "Mostrar só as que pedem mudança"
						: `Ver ${data.campaigns.length === 1 ? "a campanha" : `as ${data.campaigns.length} campanhas`} deste ${itself}`}
				</button>
			)}
			{product && unjudged > 0 && (
				<p className="mt-3 text-[12.5px] leading-relaxed text-content-secondary">
					{unjudged === 1
						? "Ainda não dá para julgar 1 campanha"
						: `Ainda não dá para julgar ${unjudged} campanhas`}
					:{" "}
					{data.campaigns.every(
						(c) =>
							c.verdict !== "sem_comparacao" ||
							c.judgedOn.sessions < data.thresholds.minSessions,
					) && leftOutNames
						? `quase todas as visitas vieram de ${leftOutNames}, onde se perde gente em qualquer página.`
						: `faltam outras deste ${itself} com visitas suficientes para comparar.`}
				</p>
			)}

			{!byProduct && fixKept > 0 && (
				<div className="mt-6 rounded-card border border-edge bg-surface-card px-5 py-4">
					<div className="mb-3 flex items-center gap-3"><span className="grid h-8 w-8 place-items-center rounded-mid bg-surface-inset text-content-secondary"><IconFix /></span><span className="text-[14px] font-semibold text-content">Por que corrigir em vez de desligar</span></div>
					<p className="text-[14px] leading-relaxed text-content">
						{fixRows.length === 1 ? "Essa campanha" : `Essas ${fixRows.length} campanhas`}{" "}
						{fixRows.length === 1 ? "perde" : "perdem"} muita gente, mas ainda{" "}
						{fixRows.length === 1 ? "trouxe" : "trouxeram"}{" "}
						<strong>{countOf(fixKept, fixRows[0].pauseCostUnit)}</strong>
						{isStore && <> das {n(data.totals.purchases)} medidas no período</>}. Desligar acaba
						com a perda e com esse resultado junto.{" "}
						{fixRows.every((c) => adAtFaultFor(c.topLandingPath))
							? "O que precisa mudar é o anúncio, porque a página funciona para as outras campanhas."
							: fixRows.some((c) => adAtFaultFor(c.topLandingPath))
								? `O que precisa mudar é a página para onde elas levam, menos em ${fixRows
										.filter((c) => adAtFaultFor(c.topLandingPath))
										.map((c) => c.displayName)
										.join(", ")}, onde é o anúncio.`
								: `O que precisa mudar é a página para onde ${fixRows.length === 1 ? "ela leva" : "elas levam"}.`}
					</p>
				</div>
			)}

			{!byProduct && cutRows.length > 0 && (
				<div className="mt-6 rounded-card border border-edge bg-surface-card px-5 py-4">
					<div className="mb-3 flex items-center gap-3"><span className="grid h-8 w-8 place-items-center rounded-mid bg-surface-inset text-content-secondary"><IconVerdict /></span><span className="text-[14px] font-semibold text-content">O que acontece se você desligar {cutRows.length === 1 ? "essa campanha" : `essas ${cutRows.length} campanhas`}</span></div>
					<p className="text-[14px] leading-relaxed text-content">
						Você deixa de pagar por <strong>{n(cutSessions)}</strong> visitas, das quais{" "}
						<strong>{n(cutRows.reduce((x, c) => x + c.arrivedBlind, 0))}</strong> vão embora sem
						fazer nada. Em troca, perde{" "}
						<strong>
							{cutKept === 0 ? noneOf(cutRows[0].pauseCostUnit) : countOf(cutKept, cutRows[0].pauseCostUnit)}
						</strong>
						{isStore && cutKept > 0 && <> das {n(data.totals.purchases)} medidas no período</>}.
					</p>
				</div>
			)}

			{/* Two findings from the second council live in this
			    paragraph, and both were about honesty rather than
			    arithmetic.

			    It used to end on "não pedem decisão agora", which sells
			    the watching bucket as tranquillity. Measured on the live
			    account, those campaigns hold 52,7% of all the waste. A
			    product that finds half the problem and files it under
			    calm is doing the thing it accuses dashboards of doing.

			    And the cut was invisible. The whole headline is a
			    function of one constant nobody chose in front of the
			    customer, so the sensitivity is now printed next to it,
			    computed rather than written down: move the cut five
			    points and the list changes size. */}
			{!byProduct && watching > 0 && (
				<p className="mt-5 text-[12.5px] leading-relaxed text-content-secondary">
					{watching === 1
						? "Outra campanha perde mais do que o normal, mas ainda não"
						: `Outras ${watching} campanhas perdem mais do que o normal, mas ainda não`}{" "}
					o bastante para pedir mudança. {watching === 1 ? "Ela soma" : "Juntas, somam"}{" "}
					<strong className="text-content">{n(watchingBlind)}</strong> {LOST.many}, então vale
					acompanhar.
				</p>
			)}

			{/* Method, for the reader who wants to check us. Folded because
			    it answers a question most people have not asked yet, and
			    unfolded it was the part that made the screen feel like it
			    was written for somebody else. */}
			<details className="mt-5 rounded-card border border-edge bg-surface-card px-5 py-3.5">
				<summary className="cursor-pointer text-[13px] font-medium text-content">
					Como fazemos essa conta
				</summary>
				<ul className="mt-3 list-disc space-y-2 pl-4 text-[12.5px] leading-relaxed text-content-secondary">
					<li>{LOST.def}</li>
					<li>
						Uma campanha pede mudança quando perde mais de{" "}
						{pct(data.thresholds.absoluteBlindPct)}% das visitas, já descontada a margem de
						erro, e pelo menos {pct(data.thresholds.pointsAboveMedian)} pontos a mais do que{" "}
						{whole.products.length > 0
							? `as outras campanhas do mesmo ${noun} costumam perder.`
							: `a sua campanha típica, que hoje perde ${pct(data.accountMedianBlindPct)}%.`}
					</li>
					{whole.products.length > 0 && (
						<li>
							Sabemos o {noun} pela página em que a visita caiu. Uma campanha é de um {noun}{" "}
							quando quase todas as visitas dela caem nas páginas dele.
						</li>
					)}
					{data.placesLeftOut.length > 0 && (
						<li>
							As visitas de {leftOutNames} não entram quando julgamos uma página ou uma
							campanha. Lá {data.placesLeftOut.length === 1 ? "se perde" : "se perdem"} muito
							mais gente do que nos outros lugares, nas mesmas páginas, e a culpa cairia em
							quem não tem. Elas continuam no total e aparecem em separado, na lista de
							lugares.
						</li>
					)}
					<li>
						Esse limite de {pct(data.thresholds.absoluteBlindPct)}% é uma escolha nossa. Hoje{" "}
						{atFloor} {atFloor === 1 ? "campanha passa" : "campanhas passam"} dele. Se fosse 5
						pontos menor, seriam {atLower}. Se fosse 5 pontos maior, {atHigher}.
						{nearFloor > 0 &&
							` ${nearFloor === 1 ? "Uma está" : `${nearFloor} estão`} a menos de 2 pontos do limite.`}
					</li>
					{!product && (
						<li>
							Medimos {n(data.measuredSessions)} visitas ao site no período. Em{" "}
							{pct(data.attributionCoveragePct)}% delas dá para saber qual campanha trouxe a
							pessoa, e só essas entram aqui.
						</li>
					)}
					{data.belowFloor.campaigns > 0 && (
						<li>
							{data.belowFloor.campaigns === 1
								? "1 campanha teve"
								: `${data.belowFloor.campaigns} campanhas tiveram`}{" "}
							menos de {n(data.thresholds.minSessions)} visitas, pouco para tirar conclusão.
							Elas não são avaliadas uma a uma, mas entram na conta de cada página.
						</li>
					)}
					{data.control && data.control.excludedPaidMarker > 0 && (
						<li>
							{n(data.control.excludedPaidMarker)} visitas tinham sinal de anúncio mas sem nome
							de campanha. Ficaram fora da comparação com quem chega sem anúncio.
						</li>
					)}
				</ul>
			</details>
			{!product && !byProduct && whole.productPages.length > 1 && (
				<div className="mt-3 px-5">{organise(`Anuncia mais de um ${noun}? Separe por página`)}</div>
			)}
		</div>
	);
}
