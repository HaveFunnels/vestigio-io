import { FACEBOOK_FEED } from "../../integrations/meta-ads-placements";

// ──────────────────────────────────────────────
// What a purchase cost, per campaign and per place the ad ran.
//
// Money comes from the ad account, results from our own pixel, over the
// same days. The ad platform's own count is not used: it credits itself
// with people who only saw the ad, and the point of this product is an
// outside measurement.
//
// Two things make the naive division lie, and most of this file is about
// them:
//
//  - Spend that never leads to the site. A click-to-WhatsApp campaign
//    spends in Instagram Stories and the pixel sees none of it. So only
//    campaigns the pixel also sees enter, on both sides of the division.
//
//  - Mix. If the expensive product happens to run mostly in Stories,
//    Stories looks expensive. So places are compared inside each campaign
//    and the comparisons are then pooled (Mantel-Haenszel, for rates).
// ──────────────────────────────────────────────

/** Visits a campaign needs in the period before its spend is believed to
 *  lead to this site. */
const MIN_CAMPAIGN_SESSIONS = 10;

/** Below this share of visits with a known place, splitting the campaign's
 *  spend by place would charge the known ones for the unknown. */
export const MIN_PLACED_SHARE = 0.8;

const MIN_PLACE_SESSIONS = 50;

/** Fewer results than this in the other places is not a price to compare
 *  with. */
const MIN_REST_RESULTS = 10;

/** Half as expensive again. Less than that is within what a week of
 *  auction prices does on its own. */
const DEAR = 1.5;

/** Zero results count against a place once the others would have brought
 *  three with the same money: the chance of that zero being luck is 5%. */
const MIN_EXPECTED = 3;

/** The phone feed may keep the whole feed's spend when the computer is
 *  this small a part of it, and the other way around. */
const NEGLIGIBLE_SHARE = 0.05;

export const FEEDS: ReadonlySet<string> = new Set(["facebook_mobile_feed", "facebook_desktop_feed"]);

export interface CostTally {
	/** Campaign key: the platform's id, or the name when there is none. */
	campaign: string;
	name: string;
	/** As the pixel recorded it. Null when the visit did not say. */
	placement: string | null;
	sessions: number;
	results: number;
}

export interface SpendRow {
	id: string;
	name: string;
	placements: Record<string, number>;
	clicks?: Record<string, number>;
	page_views?: Record<string, number>;
}

export interface Cost {
	spend: number;
	results: number;
	/** Null when nothing came of it. */
	perResult: number | null;
}

export interface PlacementCost extends Cost {
	/** The other places, in the campaigns that also ran here. */
	restPerResult: number | null;
	/**
	 * caro: each result costs at least half as much again, even on the
	 * cautious end. sem_resultado: nothing came, and the same money
	 * elsewhere would have brought some. ok: not dear, even on the bad end.
	 * sem_certeza: too few results to tell. Null: nothing to compare with.
	 */
	standing: "caro" | "sem_resultado" | "ok" | "sem_certeza" | null;
}

export interface AdCosts {
	account: Cost;
	/** By campaign key, as given in the tallies. */
	campaigns: Map<string, Cost>;
	/** By lowercased placement, as the pixel writes it. */
	placements: Map<string, PlacementCost>;
}

const cost = (spend: number, results: number): Cost => ({
	spend,
	results,
	perResult: results > 0 ? spend / results : null,
});

export const sum = (values: Iterable<number>) => [...values].reduce((n, v) => n + v, 0);

/**
 * One pixel campaign to the ad account rows it stands for.
 *
 * A visit without an id can only be matched by name, and the name may cover
 * several campaigns, or one that other visits already matched by id. That
 * last case gets nothing: its rows are taken.
 */
export function matchCampaigns(
	seen: Map<string, { name: string; sessions: number }>,
	spend: SpendRow[],
): Map<string, SpendRow[]> {
	const byId = new Map(spend.map((c) => [c.id, c]));
	const nameOf = (s: string) => s.trim().toLowerCase();
	const byName = new Map<string, SpendRow[]>();
	for (const c of spend) byName.set(nameOf(c.name), [...(byName.get(nameOf(c.name)) ?? []), c]);

	const taken = new Set([...seen.keys()].filter((k) => byId.has(k)));
	const matched = new Map<string, SpendRow[]>();
	for (const [key, c] of seen) {
		if (c.sessions < MIN_CAMPAIGN_SESSIONS) continue;
		const own = byId.get(key);
		const rows = own ? [own] : (byName.get(nameOf(c.name)) ?? []);
		if (rows.length > 0 && (own || !rows.some((r) => taken.has(r.id)))) matched.set(key, rows);
	}
	return matched;
}

export function adCosts(tallies: CostTally[], spend: SpendRow[]): AdCosts {
	const seen = new Map<string, { name: string; sessions: number; results: number }>();
	for (const t of tallies) {
		const c = seen.get(t.campaign) ?? { name: t.name, sessions: 0, results: 0 };
		c.sessions += t.sessions;
		c.results += t.results;
		seen.set(t.campaign, c);
	}
	const matched = matchCampaigns(seen, spend);

	const campaigns = new Map<string, Cost>();
	for (const [key, rows] of matched) {
		const total = sum(rows.flatMap((r) => Object.values(r.placements)));
		campaigns.set(key, cost(total, seen.get(key)!.results));
	}
	const account = cost(
		sum([...campaigns.values()].map((c) => c.spend)),
		sum([...campaigns.values()].map((c) => c.results)),
	);

	return { account, campaigns, placements: placementCosts(tallies, matched, seen) };
}

interface Cell {
	spend: number;
	sessions: number;
	results: number;
}

function placementCosts(
	tallies: CostTally[],
	matched: Map<string, SpendRow[]>,
	seen: Map<string, { sessions: number }>,
): Map<string, PlacementCost> {
	const spendKey = (placement: string) => (FEEDS.has(placement) ? FACEBOOK_FEED : placement);

	// campaign → place → money, visits, results
	const strata = new Map<string, Map<string, Cell>>();
	const placed = new Map<string, number>();
	const cellOf = (campaign: string, place: string): Cell => {
		const places = strata.get(campaign) ?? new Map<string, Cell>();
		strata.set(campaign, places);
		const cell = places.get(place) ?? { spend: 0, sessions: 0, results: 0 };
		places.set(place, cell);
		return cell;
	};
	const feedVisits = new Map<string, number>();
	for (const t of tallies) {
		if (!t.placement || !matched.has(t.campaign)) continue;
		const raw = t.placement.toLowerCase();
		const cell = cellOf(t.campaign, spendKey(raw));
		cell.sessions += t.sessions;
		cell.results += t.results;
		placed.set(t.campaign, (placed.get(t.campaign) ?? 0) + t.sessions);
		if (FEEDS.has(raw)) feedVisits.set(raw, (feedVisits.get(raw) ?? 0) + t.sessions);
	}
	for (const [campaign, rows] of matched) {
		const share = (placed.get(campaign) ?? 0) / seen.get(campaign)!.sessions;
		if (share < MIN_PLACED_SHARE) {
			strata.delete(campaign);
			continue;
		}
		for (const row of rows) {
			for (const [place, v] of Object.entries(row.placements)) cellOf(campaign, place).spend += v;
		}
	}

	const totals = new Map<string, Cell>();
	for (const places of strata.values()) {
		for (const [place, c] of places) {
			const t = totals.get(place) ?? { spend: 0, sessions: 0, results: 0 };
			t.spend += c.spend;
			t.sessions += c.sessions;
			t.results += c.results;
			totals.set(place, t);
		}
	}
	// A place known to only one side is a name we failed to translate. Left
	// in, it would put money without results, or the reverse, in the "rest"
	// everyone else is compared with.
	const joined = new Set(
		[...totals].filter(([, t]) => t.spend > 0 && t.sessions > 0).map(([place]) => place),
	);

	const out = new Map<string, PlacementCost>();
	for (const place of joined) {
		const own = totals.get(place)!;
		if (own.sessions < MIN_PLACE_SESSIONS) continue;
		const result = { ...cost(own.spend, own.results), ...compare(place, own.results, strata, joined) };
		if (place !== FACEBOOK_FEED) {
			out.set(place, result);
			continue;
		}
		const all = sum(feedVisits.values());
		for (const [feed, visits] of feedVisits) {
			if (visits / all >= 1 - NEGLIGIBLE_SHARE) out.set(feed, result);
		}
	}
	return out;
}

function compare(
	place: string,
	allResults: number,
	strata: Map<string, Map<string, Cell>>,
	joined: ReadonlySet<string>,
): Pick<PlacementCost, "restPerResult" | "standing"> {
	let ownSpend = 0;
	let ownResults = 0;
	let restSpend = 0;
	let restResults = 0;
	// Mantel-Haenszel sums for a ratio of rates (results per money).
	let here = 0;
	let elsewhere = 0;
	let variance = 0;
	for (const places of strata.values()) {
		const own = places.get(place);
		if (!own || own.spend <= 0) continue;
		let s = 0;
		let r = 0;
		for (const [other, c] of places) {
			if (other === place || !joined.has(other)) continue;
			s += c.spend;
			r += c.results;
		}
		if (s <= 0) continue;
		const n = own.spend + s;
		ownSpend += own.spend;
		ownResults += own.results;
		restSpend += s;
		restResults += r;
		here += (own.results * s) / n;
		elsewhere += (r * own.spend) / n;
		variance += ((own.results + r) * own.spend * s) / (n * n);
	}
	if (restResults < MIN_REST_RESULTS) return { restPerResult: null, standing: null };

	const restPerResult = restSpend / restResults;
	if (ownResults === 0) {
		// allResults also counts campaigns that ran nowhere else.
		const enough =
			allResults === 0 &&
			elsewhere >= MIN_EXPECTED &&
			ownSpend / restPerResult >= MIN_EXPECTED;
		return { restPerResult, standing: enough ? "sem_resultado" : "sem_certeza" };
	}

	/** How many times dearer than the rest, within the same campaigns. */
	const ratio = elsewhere / here;
	const spread = Math.exp(1.96 * Math.sqrt(variance / (here * elsewhere)));
	const pooled = ownSpend / ownResults / restPerResult;
	const standing =
		ratio / spread >= DEAR && pooled >= DEAR
			? "caro"
			: ratio * spread < DEAR && pooled <= DEAR
				? "ok"
				: "sem_certeza";
	return { restPerResult, standing };
}
