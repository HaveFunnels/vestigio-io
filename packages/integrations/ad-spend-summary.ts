import type { MetaAdsMatchedSpend, MetaAdsSnapshotData } from "./types";

// ──────────────────────────────────────────────
// What IntegrationConnection.syncMetadata holds for an ad account, with
// the writer and the reader side by side.
//
// Three places used to write this column, each with its own idea of the
// shape and each erasing what the others had put there: the nightly cycle
// dropped the spend per campaign that the statement reads, and both syncs
// dropped the Meta user id that the data deletion callback looks up.
// ──────────────────────────────────────────────

/** An account can hold thousands of campaigns; the statement only reports
 *  the ones above its session floor. */
const MAX_CAMPAIGNS = 200;

/** The nightly cycle renews the spend. Older than this, it stopped. */
const MAX_AGE_MS = 10 * 86_400_000;

type Json = Record<string, unknown>;

function parse(raw: string | null | undefined): Json {
	if (!raw) return {};
	try {
		const v = JSON.parse(raw);
		return v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {};
	} catch {
		return {};
	}
}

/** Google's campaigns as the statement joins them, biggest spenders first. */
export function topCampaigns(
	campaigns: { id: string; name: string; spend_30d: number }[],
): { id: string; name: string; spend_30d: number }[] {
	return [...campaigns]
		.sort((a, b) => b.spend_30d - a.spend_30d)
		.slice(0, MAX_CAMPAIGNS)
		.map((c) => ({ id: c.id, name: c.name, spend_30d: c.spend_30d }));
}

/**
 * The new blob, on top of the old one.
 *
 * Whatever this sync did not learn is kept, so a refused placement call
 * leaves yesterday's split in place with yesterday's dates on it. The
 * statement decides whether those dates are still good.
 */
export function metaSyncMetadata(
	previous: string | null,
	data: MetaAdsSnapshotData,
	tokenExpiresAt: number | null,
	now: Date = new Date(),
): string {
	const messaging = data.campaigns.filter((c) => c.messaging_conversations_30d !== null);
	return JSON.stringify({
		...parse(previous),
		ad_spend_30d: data.ad_spend_30d,
		attributed_revenue_30d: data.attributed_revenue_30d,
		currency: data.currency,
		creative_count: data.creatives.length,
		// An account that spent always has campaigns; an empty list next to
		// spend means that one call failed.
		...(data.campaigns.length > 0 || data.ad_spend_30d === 0
			? {
					// For a click-to-message campaign the visitor never loads the
					// site, so this is the only number that exists.
					messaging_conversations_30d: messaging.reduce(
						(n, c) => n + (c.messaging_conversations_30d ?? 0),
						0,
					),
					has_messaging_campaigns: messaging.length > 0,
				}
			: {}),
		...(data.matched_spend ? { matched_spend: data.matched_spend } : {}),
		...(tokenExpiresAt ? { token_expires_at: tokenExpiresAt } : {}),
		synced_at: now.toISOString(),
	});
}

export interface AdSpend {
	/** ISO code. Amounts in any other currency were left out. */
	currency: string;
	/** Spend by campaign id and by lowercased name: Meta puts the id in the
	 *  landing URL, Google only the name. */
	byCampaign: Map<string, number>;
	/** Meta's share of it, split by placement, with the dates it covers. */
	matched: MetaAdsMatchedSpend | null;
}

export function readAdSpend(
	connections: { provider: string; syncMetadata: string | null }[],
	now: Date = new Date(),
): { spend: AdSpend | null; conversations: number | null } {
	let currency: string | null = null;
	let matched: MetaAdsMatchedSpend | null = null;
	let conversations: number | null = null;
	const byCampaign = new Map<string, number>();
	const add = (key: string | undefined, spend: number) => {
		const k = key?.trim().toLowerCase();
		if (k) byCampaign.set(k, (byCampaign.get(k) ?? 0) + spend);
	};

	// Meta first: it is the one that can name a placement, so when the two
	// bill in different currencies its own wins.
	const ordered = [...connections].sort(
		(a, b) => Number(b.provider === "meta_ads") - Number(a.provider === "meta_ads"),
	);
	for (const conn of ordered) {
		const meta = parse(conn.syncMetadata);
		if (typeof meta.messaging_conversations_30d === "number" && meta.has_messaging_campaigns) {
			conversations = (conversations ?? 0) + meta.messaging_conversations_30d;
		}
		if (typeof meta.currency !== "string" || !meta.currency) continue;
		if (currency !== null && currency !== meta.currency) continue;

		const read = readMatched(meta.matched_spend);
		const own =
			read && now.getTime() - spendPeriod(read).to.getTime() <= MAX_AGE_MS ? read : null;
		const campaigns = own
			? own.campaigns.map((c) => ({
					id: c.id,
					name: c.name,
					spend: Object.values(c.placements).reduce((n, v) => n + v, 0),
				}))
			: // Meta's 30-day total is no substitute: on an account measured
				// for ten days it would charge them for the whole month.
				conn.provider !== "meta_ads" && Array.isArray(meta.campaigns)
				? (meta.campaigns as Json[]).map((c) => ({
						id: c.id ? String(c.id) : undefined,
						name: c.name ? String(c.name) : undefined,
						spend: Number(c.spend_30d) || 0,
					}))
				: [];
		if (campaigns.length === 0) continue;
		currency = meta.currency;
		matched = matched ?? own;
		for (const c of campaigns) {
			add(c.id, c.spend);
			if (c.name !== c.id) add(c.name, c.spend);
		}
	}
	return {
		spend: currency !== null ? { currency, byCampaign, matched } : null,
		conversations,
	};
}

/** The period's first moment and the one right after its last, as instants. */
export function spendPeriod(m: MetaAdsMatchedSpend): { from: Date; to: Date } {
	const midnight = (day: string) =>
		Date.parse(`${day}T00:00:00.000Z`) - m.utc_offset_hours * 3_600_000;
	return { from: new Date(midnight(m.since)), to: new Date(midnight(m.until) + 86_400_000) };
}

function readMatched(raw: unknown): MetaAdsMatchedSpend | null {
	const m = raw as MetaAdsMatchedSpend | undefined;
	return m &&
		typeof m.since === "string" &&
		typeof m.until === "string" &&
		typeof m.utc_offset_hours === "number" &&
		Array.isArray(m.campaigns)
		? m
		: null;
}
