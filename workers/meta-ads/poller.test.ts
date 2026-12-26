import { afterEach, describe, expect, it, vi } from "vitest";
import { matchedPeriod, pollMetaAdsData } from "./poller";

const DAY = 86_400_000;

/** Answers by what the URL asks for, and remembers every URL. */
function meta(over: Record<string, () => { status?: number; body: unknown }> = {}) {
	const urls: URL[] = [];
	const reply: typeof over = {
		account: () => ({ body: { currency: "BRL", timezone_offset_hours_utc: -3 } }),
		total: () => ({
			body: {
				data: [
					{
						spend: "300",
						account_currency: "BRL",
						action_values: [
							{ action_type: "purchase", value: "1000" },
							{ action_type: "omni_purchase", value: "1000" },
							{ action_type: "onsite_web_purchase", value: "200" },
						],
					},
				],
			},
		}),
		campaigns: () => ({ body: { data: [{ campaign_id: "1", campaign_name: "A", spend: "300" }] } }),
		placements: () => ({ body: { data: [] } }),
		clicks: () => ({ body: { data: [] } }),
		ads: () => ({ body: { data: [] } }),
		...over,
	};
	vi.stubGlobal("fetch", async (input: string) => {
		const u = new URL(input);
		urls.push(u);
		const kind = u.pathname.endsWith("/ads")
			? "ads"
			: !u.pathname.endsWith("/insights")
				? "account"
				: u.searchParams.has("breakdowns")
					? u.searchParams.get("fields")!.includes("outbound_clicks")
						? "clicks"
						: "placements"
					: u.searchParams.get("level") === "campaign"
						? "campaigns"
						: "total";
		const r = reply[kind]();
		return new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
	});
	return urls;
}
const poll = (since: Date | null = new Date(Date.now() - 60 * DAY)) =>
	pollMetaAdsData({ access_token: "t", ad_account_id: "9", pixel_since: since });

afterEach(() => vi.unstubAllGlobals());

describe("the days asked for", () => {
	const now = new Date("2026-12-26T12:00:00Z");
	it("is four whole weeks ending yesterday", () => {
		expect(matchedPeriod(new Date("2026-01-01T00:00:00Z"), -3, now)).toEqual({
			since: "2026-11-28",
			until: "2026-12-25",
		});
	});
	it("starts after the pixel's first, incomplete day", () => {
		expect(matchedPeriod(new Date("2026-12-10T15:00:00Z"), -3, now)!.since).toBe("2026-12-11");
	});
	it("uses the account's calendar, not ours", () => {
		// 01:00 UTC on the 26th is still the 25th in São Paulo.
		expect(matchedPeriod(new Date("2026-01-01"), -3, new Date("2026-12-26T01:00:00Z"))!.until).toBe(
			"2026-12-24",
		);
	});
	it("waits for seven whole days", () => {
		expect(matchedPeriod(new Date("2026-12-19T15:00:00Z"), -3, now)).toBeNull();
		expect(matchedPeriod(new Date("2026-12-18T15:00:00Z"), -3, now)).not.toBeNull();
	});
});

describe("spend by place", () => {
	const row = (id: string, platform: string, position: string, spend: string) => ({
		campaign_id: id,
		campaign_name: `C${id}`,
		publisher_platform: platform,
		platform_position: position,
		spend,
	});

	it("reads every page and adds rows of the same place", async () => {
		let page = 0;
		const urls = meta({
			placements: () =>
				page++ === 0
					? {
							body: {
								data: [
									row("1", "audience_network", "an_classic", "10.10"),
									row("1", "audience_network", "rewarded_video", "0.20"),
								],
								paging: { next: "https://x", cursors: { after: "abc" } },
							},
						}
					: {
							body: {
								data: [row("1", "instagram", "instagram_reels", "5")],
								paging: { cursors: { after: "zzz" } },
							},
						},
		});
		const r = await poll();
		expect(r.errors).toEqual([]);
		expect(r.data.matched_spend!.campaigns).toEqual([
			{ id: "1", name: "C1", placements: { an: 10.3, instagram_reels: 5 }, clicks: {} },
		]);
		expect(urls.some((u) => u.searchParams.get("after") === "abc")).toBe(true);
		expect(urls.every((u) => u.pathname.startsWith("/v27.0/"))).toBe(true);
	});

	it("keeps the rest when only that call fails", async () => {
		meta({ placements: () => ({ status: 400, body: { error: { message: "too much data" } } }) });
		const r = await poll();
		expect(r.data.matched_spend).toBeNull();
		expect(r.data.ad_spend_30d).toBe(300);
		expect(r.failed).toBe(false);
		expect(r.errors[0]).toContain("placement_insights");
	});

	const clicked = (id: string, position: string, clicks: string, views?: string) => ({
		campaign_id: id,
		publisher_platform: "instagram",
		platform_position: position,
		outbound_clicks: [{ action_type: "outbound_click", value: clicks }],
		actions: [
			{ action_type: "link_click", value: "999" },
			...(views ? [{ action_type: "landing_page_view", value: views }] : []),
		],
	});
	const spends = () => ({ body: { data: [row("1", "instagram", "feed", "5")] } });

	it("puts clicks to the site, and pages Meta saw open, next to the spend", async () => {
		const urls = meta({
			placements: spends,
			clicks: () => ({
				body: { data: [clicked("1", "feed", "40", "30"), clicked("8", "feed", "7")] },
			}),
		});
		const r = await poll();
		expect(r.data.matched_spend!.campaigns).toEqual([
			{
				id: "1",
				name: "C1",
				placements: { instagram_feed: 5 },
				clicks: { instagram_feed: 40 },
				page_views: { instagram_feed: 30 },
			},
		]);
		const ranges = urls
			.filter((u) => u.searchParams.has("breakdowns"))
			.map((u) => u.searchParams.get("time_range"));
		expect(ranges).toHaveLength(2);
		expect(ranges[0]).toBe(ranges[1]);
	});

	it("does not call a missing Meta pixel zero pages", async () => {
		meta({ placements: spends, clicks: () => ({ body: { data: [clicked("1", "feed", "40")] } }) });
		expect((await poll()).data.matched_spend!.campaigns[0].page_views).toBeUndefined();
	});

	it("keeps the spend when Meta refuses the clicks", async () => {
		meta({
			placements: spends,
			clicks: () => ({ status: 400, body: { error: { message: "invalid combination" } } }),
		});
		const r = await poll();
		expect(r.data.matched_spend!.campaigns).toEqual([
			{ id: "1", name: "C1", placements: { instagram_feed: 5 } },
		]);
		expect(r.errors[0]).toContain("click_insights");
	});

	it("does not ask before the pixel has run", async () => {
		const urls = meta();
		expect((await poll(null)).data.matched_spend).toBeNull();
		expect(urls.some((u) => u.searchParams.has("breakdowns"))).toBe(false);
	});
});

it("counts a sale once, however many names Meta gives it", async () => {
	meta();
	expect((await poll()).data.attributed_revenue_30d).toBe(1000);
});

it("tells a refused token from a bad moment", async () => {
	meta({ total: () => ({ status: 400, body: { error: { message: "expired", code: 190 } } }) });
	expect(await poll()).toMatchObject({ failed: true, auth_failed: true });
	meta({ total: () => ({ status: 500, body: { error: { message: "try later", code: 2 } } }) });
	expect(await poll()).toMatchObject({ failed: true, auth_failed: false });
});
