import { splitDecisions } from "./traffic-fix-steps";
import type { ProductRow, TrafficStatement } from "./traffic-statement";

// ──────────────────────────────────────────────
// One product out of the statement, and what to do about each of them.
//
// The engine already judged every campaign inside its product. This only
// decides which rows belong on which screen, so it can run in the browser
// and switching product never waits for the server.
// ──────────────────────────────────────────────

const tenth = (v: number) => Math.round(10 * v) / 10;

/** The statement as if this product were the whole account. Null when
 *  there is no such product, as in a link saved before it was renamed. */
export function scopeToProduct(whole: TrafficStatement, key: string): TrafficStatement | null {
	const row = whole.products.find((p) => p.key === key);
	if (!row) return null;
	const campaigns = whole.campaigns.filter((c) => c.product === key);
	const sum = (value: (c: TrafficStatement["campaigns"][number]) => number | null) =>
		campaigns.some((c) => value(c) !== null)
			? campaigns.reduce((n, c) => n + (value(c) ?? 0), 0)
			: null;
	return {
		...whole,
		products: [],
		productPages: whole.productPages.filter((p) => p.key === key),
		attributedSessions: row.sessions,
		accountBlindPct: row.arrivedBlindPct,
		accountVerdict: row.verdict,
		campaigns,
		landingPages: whole.landingPages
			.filter((p) => p.product === key)
			.map((p) => ({
				...p,
				wasteShare: row.arrivedBlind > 0 ? tenth((100 * p.arrivedBlind) / row.arrivedBlind) : 0,
			})),
		placements: row.placements,
		adCost: row.cost && whole.adCost ? { ...whole.adCost, ...row.cost } : null,
		totals: {
			...whole.totals,
			campaignsAboveFloor: campaigns.length,
			sessions: row.sessions,
			arrivedBlind: row.arrivedBlind,
			purchases: row.results,
			spendBrl: sum((c) => c.spendBrl),
			spendWastedBrl: sum((c) => c.spendWastedBrl),
		},
		// Counted for the account as a whole, and said there.
		arrivals: null,
		notLoaded: { ...whole.notLoaded, sessions: 0, withPaidMarker: 0, sharePct: 0 },
		belowFloor: { ...whole.belowFloor, campaigns: 0, sessions: 0 },
		contactsByChannel: [],
		searchTerms: [],
		control: null,
	};
}

/** Below this the lost-visit rate is off by five points either way, and
 *  "nothing to change" would be a guess. */
export const MIN_SESSIONS_TO_CLEAR_A_PRODUCT = 300;

/** The engine's MAX_FALSE_ZERO_RISK, which lives in a file the browser
 *  must not load. A test holds the two together. */
export const ZERO_BY_CHANCE = 0.1;

export type ProductNextStep =
	| { kind: "pagina"; paths: string[] }
	| { kind: "anuncios"; paths: string[] }
	| { kind: "campanhas"; count: number }
	| { kind: "tudo" }
	| { kind: "sem_resultado" }
	| { kind: "lugar"; names: string[] }
	/** Loses a lot, with too few campaigns to tell the page from the ads. */
	| { kind: "sem_comparacao" }
	| { kind: "pouca_visita" }
	| { kind: "nada" };

/** The first thing to do about a product, in the order its own screen
 *  lists them. */
export function productNextStep(whole: TrafficStatement, row: ProductRow): ProductNextStep {
	const { pages, campaigns } = splitDecisions({
		landingPages: whole.landingPages.filter((p) => p.product === row.key),
		campaigns: whole.campaigns.filter((c) => c.product === row.key),
	});
	const toFix = pages.filter((p) => p.verdict === "corrigir").map((p) => p.path);
	if (toFix.length > 0) return { kind: "pagina", paths: toFix };
	if (row.verdict) return { kind: "tudo" };
	if (pages.length > 0) return { kind: "anuncios", paths: pages.map((p) => p.path) };
	if (campaigns.length > 0) return { kind: "campanhas", count: campaigns.length };

	if (row.results === 0 && !whole.conversionSuspect.blocked) {
		const results = whole.products.reduce((n, p) => n + p.results, 0);
		const sessions = whole.products.reduce((n, p) => n + p.sessions, 0);
		// Would a product selling like the rest show zero by chance?
		if (results > 0 && (1 - results / sessions) ** row.sessions <= ZERO_BY_CHANCE) {
			return { kind: "sem_resultado" };
		}
	}
	const places = row.placements
		.filter((p) => p.verdict === "desligar" || p.verdict === "conferir")
		.map((p) => p.name);
	if (places.length > 0) return { kind: "lugar", names: places };
	if (row.sessions < MIN_SESSIONS_TO_CLEAR_A_PRODUCT) return { kind: "pouca_visita" };
	const uncompared = whole.campaigns
		.filter((c) => c.product === row.key)
		.every((c) => c.verdict === "sem_comparacao");
	return {
		kind:
			uncompared && row.arrivedBlindPct >= whole.thresholds.absoluteBlindPct
				? "sem_comparacao"
				: "nada",
	};
}

/**
 * What to save after someone rearranged the pages.
 *
 * Every page of a group that was touched goes along, not only the one
 * that moved: a page nobody named takes the name of its neighbours, and
 * would follow the one that has just been taken out of the group.
 */
export function correctionsToSave(
	before: ReadonlyMap<string, string>,
	after: ReadonlyMap<string, string>,
): { path: string; product: string }[] {
	const touched = new Set<string>();
	for (const [path, name] of after) {
		if (before.get(path) === name) continue;
		touched.add(name);
		touched.add(before.get(path) ?? name);
	}
	return [...after]
		.filter(([path, name]) => touched.has(name) || touched.has(before.get(path) ?? name))
		.map(([path, product]) => ({ path, product }));
}
