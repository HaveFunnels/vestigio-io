import { FACEBOOK_FEED } from "../../integrations/meta-ads-placements";
import { FEEDS, MIN_PLACED_SHARE, matchCampaigns, sum, type SpendRow } from "./traffic-cost";

// ──────────────────────────────────────────────
// Clicks the ad account counted against visits that reached the site.
//
// The rest of the statement starts at the visit, so whoever clicked and
// never got here was invisible. The gap is never zero and never only the
// page's fault: people tap twice, give up while it loads, or use a browser
// that blocks measurement, ours included. So the account figure is reported
// without a verdict, and only a place or a campaign that loses clearly more
// than the others is pointed at: what affects everyone cancels out there.
//
// Same rule as the costs: only campaigns both sides know, or a
// click-to-WhatsApp campaign would read as a site nobody reaches.
// ──────────────────────────────────────────────

/** Fewer clicks than this is not a share worth printing. */
const MIN_CLICKS = 100;

/** On each side of a comparison. With this many, a gap of LOSES_MORE is
 *  three standard errors away from luck in the worst case. */
const MIN_CLICKS_TO_COMPARE = 200;

/** Points above the others. */
const LOSES_MORE = 15;

/** Times Meta must have seen the page open before we say a campaign's
 *  visits reach us without a name. */
const MIN_VIEWS_UNNAMED = 50;

const MAX_LISTED = 3;

export interface ArrivalTally {
	campaign: string;
	name: string;
	placement: string | null;
	/** Paid clicks that became a visit, however short. */
	sessions: number;
	/** Of those, the ones gone before there was anything to read. */
	leftAtOnce: number;
}

export interface LosesMore {
	name: string;
	clicks: number;
	lostPct: number;
	/** The other places in the same campaigns, or the other campaigns. */
	restLostPct: number;
}

export interface Arrivals {
	clicks: number;
	arrived: number;
	lostPct: number;
	leftAtOnce: number;
	/** Null when Meta does not see the page open. */
	pageViews: number | null;
	placements: LosesMore[];
	campaigns: LosesMore[];
	/** Meta saw the page open and no visit carries the campaign's name. */
	unnamed: string[];
}

interface Flow {
	clicks: number;
	arrived: number;
}

const total = (m: Record<string, number> | undefined) => sum(Object.values(m ?? {}));

/** Never negative: a link that gets shared brings visits nobody clicked. */
const lost = (f: Flow) => Math.max(0, 1 - f.arrived / f.clicks);

const pctOf = (share: number) => Math.round(100 * share);

const worstFirst = (list: LosesMore[]) =>
	list
		.filter((x) => x.lostPct - x.restLostPct >= LOSES_MORE)
		.sort((a, b) => b.lostPct - a.lostPct)
		.slice(0, MAX_LISTED);

export function arrivals(tallies: ArrivalTally[], spend: SpendRow[]): Arrivals | null {
	if (!spend.some((c) => c.clicks)) return null;

	const seen = new Map<string, { name: string; sessions: number; leftAtOnce: number }>();
	for (const t of tallies) {
		const c = seen.get(t.campaign) ?? { name: t.name, sessions: 0, leftAtOnce: 0 };
		c.sessions += t.sessions;
		c.leftAtOnce += t.leftAtOnce;
		seen.set(t.campaign, c);
	}
	const matched = matchCampaigns(seen, spend);

	const flows = new Map<string, Flow & { name: string }>();
	let leftAtOnce = 0;
	let views = 0;
	for (const [key, rows] of matched) {
		const clicks = sum(rows.map((r) => total(r.clicks)));
		if (clicks === 0) {
			matched.delete(key);
			continue;
		}
		const c = seen.get(key)!;
		flows.set(key, { name: c.name, clicks, arrived: c.sessions });
		leftAtOnce += c.leftAtOnce;
		views += sum(rows.map((r) => total(r.page_views)));
	}
	const account: Flow = {
		clicks: sum([...flows.values()].map((f) => f.clicks)),
		arrived: sum([...flows.values()].map((f) => f.arrived)),
	};
	if (account.clicks < MIN_CLICKS) return null;

	const campaigns: LosesMore[] = [];
	for (const f of flows.values()) {
		const rest = { clicks: account.clicks - f.clicks, arrived: account.arrived - f.arrived };
		if (Math.min(f.clicks, rest.clicks) < MIN_CLICKS_TO_COMPARE) continue;
		campaigns.push({
			name: f.name,
			clicks: f.clicks,
			lostPct: pctOf(lost(f)),
			restLostPct: pctOf(lost(rest)),
		});
	}

	const names = new Set([...seen.values()].map((c) => c.name.trim().toLowerCase()));
	return {
		...account,
		lostPct: pctOf(lost(account)),
		leftAtOnce,
		pageViews: views > 0 ? views : null,
		placements: worstFirst(byPlacement(tallies, matched, seen)),
		campaigns: worstFirst(campaigns),
		unnamed: spend
			.filter((c) => !seen.has(c.id) && !names.has(c.name.trim().toLowerCase()))
			.filter((c) => total(c.page_views) >= MIN_VIEWS_UNNAMED)
			.sort((a, b) => total(b.clicks) - total(a.clicks))
			.slice(0, MAX_LISTED)
			.map((c) => c.name),
	};
}

/** Each place against the others inside the same campaigns, where the page
 *  behind the click is mostly the same one. */
function byPlacement(
	tallies: ArrivalTally[],
	matched: Map<string, SpendRow[]>,
	seen: Map<string, { sessions: number }>,
): LosesMore[] {
	const strata = new Map<string, Map<string, Flow>>();
	const flowOf = (campaign: string, place: string): Flow => {
		const places = strata.get(campaign) ?? new Map<string, Flow>();
		strata.set(campaign, places);
		const f = places.get(place) ?? { clicks: 0, arrived: 0 };
		places.set(place, f);
		return f;
	};
	const placed = new Map<string, number>();
	for (const t of tallies) {
		if (t.placement && matched.has(t.campaign)) {
			placed.set(t.campaign, (placed.get(t.campaign) ?? 0) + t.sessions);
		}
	}
	const share = (campaign: string) =>
		(placed.get(campaign) ?? 0) / seen.get(campaign)!.sessions;
	for (const t of tallies) {
		if (!t.placement || !matched.has(t.campaign) || share(t.campaign) < MIN_PLACED_SHARE) continue;
		const raw = t.placement.toLowerCase();
		// Visits that did not say their place did arrive. Spread over the
		// places that are known, or every one of them would look worse.
		flowOf(t.campaign, FEEDS.has(raw) ? FACEBOOK_FEED : raw).arrived +=
			t.sessions / share(t.campaign);
	}
	for (const [campaign, rows] of matched) {
		if (!strata.has(campaign)) continue;
		for (const row of rows) {
			for (const [place, v] of Object.entries(row.clicks ?? {})) flowOf(campaign, place).clicks += v;
		}
	}

	// A place only one side knows is a name we failed to translate, not a
	// place where everybody is lost.
	const totals = new Map<string, Flow>();
	for (const places of strata.values()) {
		for (const [place, f] of places) {
			const t = totals.get(place) ?? { clicks: 0, arrived: 0 };
			t.clicks += f.clicks;
			t.arrived += f.arrived;
			totals.set(place, t);
		}
	}
	const joined = [...totals].filter(([, t]) => t.clicks > 0 && t.arrived > 0).map(([p]) => p);

	const out: LosesMore[] = [];
	for (const place of joined) {
		const own: Flow = { clicks: 0, arrived: 0 };
		let restClicks = 0;
		/** What this place would lose if it lost like its neighbours. */
		let expected = 0;
		for (const places of strata.values()) {
			const f = places.get(place);
			if (!f || f.clicks === 0) continue;
			const rest: Flow = { clicks: 0, arrived: 0 };
			for (const other of joined) {
				const o = other === place ? undefined : places.get(other);
				rest.clicks += o?.clicks ?? 0;
				rest.arrived += o?.arrived ?? 0;
			}
			if (rest.clicks === 0) continue;
			own.clicks += f.clicks;
			own.arrived += f.arrived;
			restClicks += rest.clicks;
			expected += f.clicks * lost(rest);
		}
		if (Math.min(own.clicks, restClicks) < MIN_CLICKS_TO_COMPARE) continue;
		out.push({
			name: place,
			clicks: own.clicks,
			lostPct: pctOf(lost(own)),
			restLostPct: pctOf(expected / own.clicks),
		});
	}
	return out;
}
