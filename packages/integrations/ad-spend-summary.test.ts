import { describe, expect, it } from "vitest";
import { metaSyncMetadata, readAdSpend, spendPeriod } from "./ad-spend-summary";
import type { MetaAdsMatchedSpend, MetaAdsSnapshotData } from "./types";

const NOW = new Date("2026-12-26T12:00:00Z");
const matched: MetaAdsMatchedSpend = {
	since: "2026-11-28",
	until: "2026-12-25",
	utc_offset_hours: -3,
	campaigns: [
		{ id: "11", name: "Verão", placements: { an: 10, instagram_reels: 30 } },
		{ id: "12", name: "Verão", placements: { an: 5 } },
	],
};
const snapshot = (over: Partial<MetaAdsSnapshotData> = {}): MetaAdsSnapshotData => ({
	ad_spend_30d: 50,
	attributed_revenue_30d: null,
	currency: "BRL",
	campaigns: [{ id: "11", name: "Verão", spend_30d: 50, messaging_conversations_30d: 4 }],
	creatives: [],
	matched_spend: matched,
	...over,
});
const meta = (raw: string) => ({ provider: "meta_ads", syncMetadata: raw });

describe("the ad account's cached summary", () => {
	it("keeps who connected it, which the data deletion request looks up", () => {
		const raw = metaSyncMetadata('{"meta_user_id":"u1","account_name":"Loja"}', snapshot(), 99);
		expect(JSON.parse(raw)).toMatchObject({
			meta_user_id: "u1",
			account_name: "Loja",
			token_expires_at: 99,
			ad_spend_30d: 50,
		});
	});

	it("keeps the last split, with its own dates, when only that call failed", () => {
		const first = metaSyncMetadata(null, snapshot(), null);
		const second = metaSyncMetadata(first, snapshot({ matched_spend: null }), null);
		expect(readAdSpend([meta(second)], NOW).spend!.matched).toEqual(matched);
	});

	it("reads spend by id and by name, adding campaigns that share one", () => {
		const { spend, conversations } = readAdSpend(
			[meta(metaSyncMetadata(null, snapshot(), null))],
			NOW,
		);
		expect(spend!.byCampaign.get("11")).toBe(40);
		expect(spend!.byCampaign.get("verão")).toBe(45);
		expect(conversations).toBe(4);
	});

	it("shows no money from Meta without a period, or with an old one", () => {
		const none = metaSyncMetadata(null, snapshot({ matched_spend: null }), null);
		expect(readAdSpend([meta(none)], NOW).spend).toBeNull();
		const old = meta(metaSyncMetadata(null, snapshot(), null));
		expect(readAdSpend([old], new Date("2027-01-20T00:00:00Z")).spend).toBeNull();
	});

	it("never adds two currencies", () => {
		const google = {
			provider: "google_ads",
			syncMetadata: JSON.stringify({
				currency: "USD",
				campaigns: [{ id: "g", name: "Busca", spend_30d: 900 }],
			}),
		};
		const { spend } = readAdSpend([google, meta(metaSyncMetadata(null, snapshot(), null))], NOW);
		expect(spend!.currency).toBe("BRL");
		expect(spend!.byCampaign.has("g")).toBe(false);
	});

	it("survives a malformed blob", () => {
		expect(readAdSpend([meta("{nope")], NOW)).toEqual({ spend: null, conversations: null });
	});

	it("cuts the period at the ad account's midnight", () => {
		const { from, to } = spendPeriod(matched);
		expect(from.toISOString()).toBe("2026-11-28T03:00:00.000Z");
		expect(to.toISOString()).toBe("2026-12-26T03:00:00.000Z");
	});
});
