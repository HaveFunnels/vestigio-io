import { describe, expect, it } from "vitest";
import { placementKeyFromInsights } from "../../integrations/meta-ads-placements";
import { adCosts, type CostTally } from "./traffic-cost";
import { buildTrafficStatement, type StatementSessionInput } from "./traffic-statement";
import { placementFix, whatWorks } from "./traffic-fix-steps";
import { trafficWordsFor } from "@/libs/traffic-words-server";

const visits = (
	campaign: string,
	placement: string | null,
	sessions: number,
	results: number,
): CostTally => ({ campaign, name: `nome ${campaign}`, placement, sessions, results });

const spent = (id: string, placements: Record<string, number>) => ({
	id,
	name: `nome ${id}`,
	placements,
});

describe("what a result cost", () => {
	it("divides the spend of a place by what came from it", () => {
		const c = adCosts(
			[visits("1", "Instagram_Reels", 1000, 40), visits("1", "an", 500, 5)],
			[spent("1", { instagram_reels: 1200, an: 600 })],
		);
		expect(c.placements.get("instagram_reels")!.perResult).toBe(30);
		expect(c.placements.get("an")!.perResult).toBe(120);
		expect(c.account).toEqual({ spend: 1800, results: 45, perResult: 40 });
		expect(c.campaigns.get("1")!.perResult).toBe(40);
	});

	it("leaves out campaigns that never lead to the site", () => {
		// Click-to-WhatsApp: spends in the same place, pixel sees nobody.
		const c = adCosts(
			[visits("1", "Instagram_Stories", 1000, 20), visits("1", "an", 200, 4)],
			[
				spent("1", { instagram_stories: 1000, an: 100 }),
				spent("9", { instagram_stories: 50_000 }),
			],
		);
		expect(c.placements.get("instagram_stories")!.perResult).toBe(50);
		expect(c.account.spend).toBe(1100);
	});

	it("does not blame a place for the campaign that happens to run there", () => {
		// Both campaigns cost the same in both places. The expensive one
		// spends mostly in Stories, so Stories looks 2.6 times dearer when
		// the campaigns are thrown together.
		const c = adCosts(
			[
				visits("caro", "Instagram_Stories", 2000, 90),
				visits("caro", "Instagram_Feed", 200, 10),
				visits("barato", "Instagram_Stories", 200, 40),
				visits("barato", "Instagram_Feed", 2000, 360),
			],
			[
				spent("caro", { instagram_stories: 9000, instagram_feed: 1000 }),
				spent("barato", { instagram_stories: 1000, instagram_feed: 9000 }),
			],
		);
		const stories = c.placements.get("instagram_stories")!;
		expect(stories.perResult! / stories.restPerResult!).toBeGreaterThan(2.5);
		expect(stories.standing).not.toBe("caro");
	});

	it("calls a place dear only when even the cautious end says so", () => {
		const of = (n: number) =>
			adCosts(
				[visits("1", "an", 500, 2 * n), visits("1", "Instagram_Feed", 2000, 30 * n)],
				[spent("1", { an: 500 * n, instagram_feed: 1500 * n })],
			).placements.get("an")!;
		// Five times dearer both times. With two purchases that is luck.
		expect(of(1).standing).toBe("sem_certeza");
		expect(of(10).standing).toBe("caro");
	});

	it("reads zero results against what the same money brings elsewhere", () => {
		const of = (spend: number) =>
			adCosts(
				[visits("1", "an", 300, 0), visits("1", "Instagram_Feed", 2000, 100)],
				[spent("1", { an: spend, instagram_feed: 5000 })],
			).placements.get("an")!;
		expect(of(60).standing).toBe("sem_certeza");
		expect(of(400).standing).toBe("sem_resultado");
	});

	it("does not compare when the rest brought almost nothing", () => {
		const c = adCosts(
			[visits("1", "an", 300, 0), visits("1", "Instagram_Feed", 2000, 4)],
			[spent("1", { an: 900, instagram_feed: 5000 })],
		);
		expect(c.placements.get("an")!.standing).toBeNull();
	});

	it("keeps a place it cannot translate out of everyone's comparison", () => {
		const c = adCosts(
			[visits("1", "an", 300, 10), visits("1", "Instagram_Feed", 2000, 100)],
			[spent("1", { an: 500, instagram_feed: 5000, "facebook/novidade": 90_000 })],
		);
		expect(c.placements.get("an")!.restPerResult).toBe(50);
		expect(c.placements.has("facebook/novidade")).toBe(false);
	});

	it("gives the Facebook feed's cost to the phone only when it is nearly all of it", () => {
		const of = (desktop: number) =>
			adCosts(
				[
					visits("1", "Facebook_Mobile_Feed", 1000, 20),
					visits("1", "Facebook_Desktop_Feed", desktop, 0),
				],
				[spent("1", { facebook_feed: 800 })],
			).placements;
		expect([...of(20).keys()]).toEqual(["facebook_mobile_feed"]);
		expect([...of(400).keys()]).toEqual([]);
	});

	it("does not split by place when many visits never said theirs", () => {
		const c = adCosts(
			[visits("1", "an", 500, 10), visits("1", null, 500, 10)],
			[spent("1", { an: 1000 })],
		);
		expect(c.placements.size).toBe(0);
		expect(c.campaigns.get("1")!.perResult).toBe(50);
	});

	it("matches by name when the link carries no id, and never charges twice", () => {
		const named: CostTally = { ...visits("Promo", "an", 100, 2), name: "Promo" };
		const ad = { id: "77", name: "promo ", placements: { an: 100 } };
		expect(adCosts([named], [ad]).campaigns.get("Promo")!.perResult).toBe(50);
		const both = adCosts([named, { ...named, campaign: "77" }], [ad]);
		expect(both.account.spend).toBe(100);
		expect(both.campaigns.has("Promo")).toBe(false);
	});
});

describe("Meta's names for places", () => {
	it("lands on the word the pixel wrote", () => {
		const cases: [string, string, string][] = [
			["audience_network", "an_classic", "an"],
			["audience_network", "rewarded_video", "an"],
			["instagram", "instagram_stories", "instagram_stories"],
			["instagram", "instagram_reels", "instagram_reels"],
			["instagram", "feed", "instagram_feed"],
			["facebook", "feed", "facebook_feed"],
			["facebook", "facebook_reels", "facebook_mobile_reels"],
			["facebook", "facebook_stories", "facebook_stories"],
			["threads", "threads_feed", "threads_feed"],
		];
		for (const [platform, position, key] of cases) {
			expect(placementKeyFromInsights(platform, position)).toBe(key);
		}
		expect(placementKeyFromInsights("facebook", "novidade")).toBe("facebook/novidade");
	});
});

describe("cost in the statement", () => {
	const sessions = (
		n: number,
		mute: number,
		results: number,
		placement: string,
		done: Record<string, unknown> = { reached_thank_you: true, checkout_reached: true },
	): StatementSessionInput[] =>
		Array.from({ length: n }, (_, i) => ({
			aggregate: {
				attribution: {
					first_touch: { source: "FB", campaign: "Verao|700000000001", utm_term: placement },
				},
				max_scroll_depth: i < mute ? 0 : 70,
				session_duration_ms: i < mute ? 900 : 40_000,
				...(i >= n - results ? done : {}),
			},
			eventCount: 5,
			userAgent: null,
		}));
	const build = (
		rows: StatementSessionInput[],
		placements: Record<string, number> | null,
		conversionModel = "checkout",
	) =>
		buildTrafficStatement(rows, {
			windowStart: "2026-11-26",
			windowEnd: "2026-12-26",
			conversionModel,
			adSpend: placements && {
				since: "2026-11-28",
				until: "2026-12-25",
				campaigns: [{ id: "700000000001", name: "Verao", placements }],
				rows,
			},
		});
	const verdict = (st: ReturnType<typeof build>, name = "an") =>
		st.placements.find((p) => p.name === name)!.verdict;

	const rows = [
		...sessions(600, 420, 20, "an"),
		...sessions(2000, 400, 100, "Instagram_Reels"),
	];

	it("leaves everything as it was without an ad account", () => {
		const st = build(rows, null);
		expect(verdict(st)).toBe("conferir");
		expect(st.adCost).toBeNull();
		expect(st.placements[0].cost).toBeNull();
		expect(st.campaigns[0].costPerResult).toBeNull();
	});

	it("keeps a place that loses many people and sells cheap", () => {
		const st = build(rows, { an: 400, instagram_reels: 5000 });
		expect(verdict(st)).toBe("entregando");
		expect(whatWorks(st).placements.map((p) => p.name)).toContain("an");
	});

	it("turns off a place that sells dear", () => {
		expect(verdict(build(rows, { an: 4000, instagram_reels: 5000 }))).toBe("desligar");
	});

	it("turns off a dear place that loses nobody", () => {
		const quiet = [...sessions(600, 60, 20, "an"), ...sessions(2000, 400, 100, "Instagram_Reels")];
		expect(verdict(build(quiet, null))).toBe("entregando");
		expect(verdict(build(quiet, { an: 4000, instagram_reels: 5000 }))).toBe("desligar");
	});

	it("stops asking the person to check a cost it already read", () => {
		const few = [...sessions(600, 420, 3, "an"), ...sessions(2000, 400, 100, "Instagram_Reels")];
		expect(verdict(build(few, null))).toBe("conferir");
		expect(verdict(build(few, { an: 300, instagram_reels: 5000 }))).toBe("observar");
	});

	it("prices contacts for a business that does not sell online", () => {
		const contact = { contact_started: true };
		const st = build(
			[
				...sessions(600, 420, 20, "an", contact),
				...sessions(2000, 400, 100, "Instagram_Reels", contact),
			],
			{ an: 4000, instagram_reels: 5000 },
			"whatsapp",
		);
		expect(st.adCost!.perResult).toBe(75);
		expect(st.campaigns[0].costPerResult).toBe(75);
		expect(verdict(st)).toBe("desligar");
	});

	it("prices nothing while the purchases are not being seen", () => {
		const blind = sessions(2000, 400, 100, "Instagram_Reels", { checkout_reached: true });
		const st = build(blind, { instagram_reels: 5000 });
		expect(st.conversionSuspect.blocked).toBe(true);
		expect(st.adCost).toBeNull();
		expect(st.campaigns[0].costPerResult).toBeNull();
	});
});

describe("what to do about a dear place", () => {
	it("tries one ad set before touching the others", async () => {
		const steps = placementFix("an", await trafficWordsFor("pt-BR"), "desligar", "compras", true).steps;
		expect(steps[0]).toContain("que mais gasta");
		expect(steps.join(" ")).toContain("Espere duas semanas");
		expect(steps.join(" ")).toContain("5%");
	});

	it("does not suggest more budget where each sale costs more than usual", () => {
		const c = (verdict: string, pauseCost: number, sessions: number, costPerResult: number) => ({
			verdict,
			pauseCost,
			sessions,
			costPerResult,
			arrivedBlindPct: 10,
		});
		const input = (cost: number) => ({
			placements: [],
			landingPages: [],
			campaigns: [c("entregando", 100, 5000, 50), c("escalar", 30, 700, cost)],
			adCost: { perResult: 50 },
		});
		expect(whatWorks(input(90)).scale).toBeNull();
		expect(whatWorks(input(30)).scale).not.toBeNull();
	});
});
