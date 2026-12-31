import { describe, expect, it } from "vitest";
import { arrivals, type ArrivalTally } from "./traffic-arrivals";
import { buildTrafficStatement, type StatementSessionInput } from "./traffic-statement";

const came = (
	campaign: string,
	placement: string | null,
	sessions: number,
	leftAtOnce = 0,
): ArrivalTally => ({ campaign, name: `nome ${campaign}`, placement, sessions, leftAtOnce });

const ad = (id: string, clicks?: Record<string, number>, page_views?: Record<string, number>) => ({
	id,
	name: `nome ${id}`,
	placements: { an: 1 },
	clicks,
	page_views,
});

describe("clicks against arrivals", () => {
	it("counts what did not arrive, over campaigns both sides know", () => {
		// 9 is click-to-WhatsApp: clicks, and nobody on the site.
		const a = arrivals(
			[came("1", "an", 750, 50), came("solta", "an", 400)],
			[ad("1", { an: 1000 }), ad("9", { an: 5000 })],
		)!;
		expect(a).toMatchObject({
			clicks: 1000,
			arrived: 750,
			lostPct: 25,
			leftAtOnce: 50,
			pageViews: null,
			unnamed: [],
		});
	});

	it("says nothing without clicks, or with a handful", () => {
		expect(arrivals([came("1", "an", 750)], [ad("1")])).toBeNull();
		expect(arrivals([came("1", "an", 40)], [ad("1", { an: 60 })])).toBeNull();
		expect(arrivals([], [ad("1", { an: 6000 })])).toBeNull();
	});

	it("never loses less than nothing", () => {
		expect(arrivals([came("1", "an", 1100)], [ad("1", { an: 1000 })])!.lostPct).toBe(0);
	});

	it("points at a place that loses more than its neighbours", () => {
		const a = arrivals(
			[came("1", "an", 400), came("1", "Instagram_Reels", 1600)],
			[ad("1", { an: 1000, instagram_reels: 2000 })],
		)!;
		expect(a.placements).toEqual([{ name: "an", clicks: 1000, lostPct: 60, restLostPct: 20 }]);
	});

	it("does not blame a place for the slow page of the campaign that runs there", () => {
		const a = arrivals(
			[
				came("lenta", "an", 900),
				came("lenta", "Instagram_Reels", 100),
				came("boa", "an", 180),
				came("boa", "Instagram_Reels", 1800),
			],
			[
				ad("lenta", { an: 1800, instagram_reels: 200 }),
				ad("boa", { an: 200, instagram_reels: 2000 }),
			],
		)!;
		expect(a.placements).toEqual([]);
		expect(a.campaigns.map((c) => c.name)).toEqual(["nome lenta"]);
	});

	it("does not call a place it cannot translate lost", () => {
		const a = arrivals(
			[came("1", "an", 800), came("1", "Lugar_Novo", 800)],
			[ad("1", { an: 1000, "facebook/novidade": 1000 })],
		)!;
		expect(a.placements).toEqual([]);
	});

	it("adds the phone and computer feeds, which Meta reports as one", () => {
		const a = arrivals(
			[
				came("1", "Facebook_Mobile_Feed", 500),
				came("1", "Facebook_Desktop_Feed", 300),
				came("1", "an", 300),
			],
			[ad("1", { facebook_feed: 1000, an: 1000 })],
		)!;
		expect(a.placements).toEqual([{ name: "an", clicks: 1000, lostPct: 70, restLostPct: 20 }]);
	});

	it("does not charge the places for visits that never said theirs", () => {
		const a = arrivals(
			[came("1", "an", 400), came("1", "Instagram_Reels", 1240), came("1", null, 360)],
			[ad("1", { an: 1000, instagram_reels: 1550 })],
		)!;
		expect(a.placements[0]).toMatchObject({ name: "an", lostPct: 51, restLostPct: 2 });
	});

	it("names a campaign Meta saw arrive and we could not recognise", () => {
		const a = arrivals(
			[came("1", "an", 750)],
			[ad("1", { an: 1000 }, { an: 800 }), ad("5", { an: 900 }, { an: 700 })],
		)!;
		expect(a.unnamed).toEqual(["nome 5"]);
		expect(a.pageViews).toBe(800);
	});
});

describe("arrivals in the statement", () => {
	const visit = (fbclid: string | null, eventCount: number): StatementSessionInput => ({
		aggregate: {
			attribution: {
				first_touch: { source: "FB", campaign: "Verao|700000000001", utm_term: "an", fbclid },
			},
			max_scroll_depth: eventCount > 1 ? 50 : 0,
			session_duration_ms: 20_000,
			checkout_reached: eventCount > 1,
		},
		eventCount,
		userAgent: null,
	});

	it("counts the short visits, one per click, even with purchases unseen", () => {
		const rows = [
			...Array.from({ length: 700 }, (_, i) => visit(`a${i}`, 8)),
			...Array.from({ length: 50 }, (_, i) => visit(`b${i}`, 1)),
			// The same clicks, opened again later.
			...Array.from({ length: 30 }, (_, i) => visit(`b${i}`, 8)),
			...Array.from({ length: 10 }, () => visit(null, 8)),
		];
		const st = buildTrafficStatement(rows, {
			windowStart: "2026-11-26",
			windowEnd: "2026-12-26",
			conversionModel: "checkout",
			adSpend: {
				since: "2026-11-28",
				until: "2026-12-25",
				campaigns: [
					{ id: "700000000001", name: "Verao", placements: { an: 10 }, clicks: { an: 1000 } },
				],
				rows,
			},
		});
		expect(st.conversionSuspect.blocked).toBe(true);
		expect(st.arrivals).toMatchObject({
			since: "2026-11-28",
			clicks: 1000,
			arrived: 760,
			leftAtOnce: 20,
			lostPct: 24,
		});
	});
});
