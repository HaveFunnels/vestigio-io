import type { MetaAdsMatchedSpend, MetaAdsSnapshotData } from "../../packages/integrations/types";
import { placementKeyFromInsights } from "../../packages/integrations/meta-ads-placements";
import { META_ADS_GRAPH_BASE as GRAPH_BASE } from "../../packages/integrations/meta-ads-version";

// ──────────────────────────────────────────────
// Meta Ads Poller — Graph Marketing API
//
// Reads: account insights (total spend 30d), spend per campaign and per
// placement, and top ads with creative content and per-ad spend.
// Read-only.
//
// Authentication: long-lived access token (System User token for
// business assets, or 60-day extended user token). Same static-
// credential model as Shopify — no OAuth dance at poll time.
//
// Failure modes: returns non-fatal errors in the result's `errors`
// array; the caller logs and continues. Never throws.
// ──────────────────────────────────────────────

export interface MetaAdsCredentials {
	/** Long-lived access token (System User recommended). */
	access_token: string;
	/** Ad account id with leading "act_" prefix. We normalize if absent. */
	ad_account_id: string;
	/** Timestamp (epoch ms) when the token was issued — used for refresh logic. */
	token_issued_at?: number;
	/** Seconds until expiry from issue time — used for refresh logic. */
	token_expires_in_sec?: number;
	/** First visit the pixel recorded. Spend from before it has no results
	 *  to be divided by. Without it, matched_spend stays null. */
	pixel_since?: Date | null;
}

export interface MetaAdsPollResult {
	data: MetaAdsSnapshotData;
	errors: string[];
	/** The account total did not arrive, so there is nothing new to keep. */
	failed: boolean;
	/** Meta refused the token. Polling again will not fix it. */
	auth_failed: boolean;
	duration_ms: number;
	/** Set when the token was proactively refreshed (< 5 days remaining). */
	refreshed_token?: {
		access_token: string;
		token_issued_at: number;
		token_expires_in_sec: number;
	};
}

interface CampaignInsightsRow {
	campaign_id?: string;
	campaign_name?: string;
	spend?: string;
	actions?: { action_type?: string; value?: string }[];
}

/**
 * Messaging conversations started, from the campaign's action list.
 *
 * The only readable signal for a click-to-message campaign whose
 * traffic never loads the site and therefore never runs the pixel. Two
 * reviewers' entire businesses work that way: an ad opens a Direct
 * message inside Instagram and the person never visits.
 *
 * Returns null when the campaign reports no messaging action at all,
 * which keeps "runs no click-to-message campaigns" distinct from "ran
 * them and got zero". That difference matters when the number is shown
 * to an operator.
 */
export function messagingConversations(
	actions: { action_type?: string; value?: string }[] | undefined,
): number | null {
	if (!Array.isArray(actions) || actions.length === 0) return null;
	let total = 0;
	let seen = false;
	for (const a of actions) {
		// Only the 7-day window, which is what Meta returns by default.
		// Summing every window would count one conversation several
		// times, since the 1d figure is a subset of the 7d.
		if (a.action_type !== "onsite_conversion.messaging_conversation_started_7d") {
			continue;
		}
		seen = true;
		total += parseFloat(a.value ?? "0") || 0;
	}
	return seen ? total : null;
}

/** One count out of the lists Meta sends clicks and actions in. */
function countOf(
	list: { action_type?: string; value?: string }[] | undefined,
	type: string,
): number {
	const v = Number(list?.find((a) => a.action_type === type)?.value ?? 0);
	return Number.isFinite(v) ? v : 0;
}

interface InsightsResponse {
	data?: {
		spend?: string;
		impressions?: string;
		clicks?: string;
		account_currency?: string;
		actions?: { action_type?: string; value?: string }[];
		action_values?: { action_type?: string; value?: string }[];
	}[];
}

// Meta reports the same purchase under several action types:
//   - "omni_purchase"       → every channel, already deduplicated
//   - "purchase"            → the same total, older name
//   - "onsite_web_purchase" → only checkouts inside Meta (Shops)
// They contain one another, so the first one present is the answer.
// Adding them up counted each sale two or three times.
const META_PURCHASE_ACTION_TYPES = ["omni_purchase", "purchase", "onsite_web_purchase"];

// Currencies we accept without conversion. The signal/inference layer
// compares ad-attributed revenue against Stripe MRR; if currencies
// don't match the org primary, the comparison is meaningless.
// Cross-currency conversion is a follow-up — for now we only emit a
// value when currency is in this allowlist AND the engine layer is
// responsible for the org-currency match check + skipping mismatches.
const META_SUPPORTED_CURRENCIES = new Set<string>(["USD", "BRL", "EUR"]);

function purchaseValue(
	actionValues: { action_type?: string; value?: string }[] | undefined,
): number {
	for (const type of META_PURCHASE_ACTION_TYPES) {
		const row = actionValues?.find((av) => av.action_type === type);
		if (!row) continue;
		const v = parseFloat(row.value ?? "0");
		return Number.isFinite(v) ? v : 0;
	}
	return 0;
}

interface AdsListResponse {
	data?: {
		id: string;
		name?: string;
		status?: string;
		creative?: {
			id?: string;
			title?: string;
			body?: string;
			call_to_action_type?: string;
			object_story_spec?: {
				link_data?: {
					link?: string;
					name?: string;
					description?: string;
					call_to_action?: { type?: string };
				};
				video_data?: {
					link_description?: string;
					title?: string;
					call_to_action?: { type?: string };
				};
			};
		};
		insights?: {
			data?: { spend?: string }[];
		};
	}[];
}

function normaliseAccountId(id: string): string {
	const trimmed = id.trim();
	return trimmed.startsWith("act_") ? trimmed : `act_${trimmed}`;
}

async function graphGet<T>(
	path: string,
	accessToken: string,
	timeoutMs = 15_000,
): Promise<{ ok: boolean; data?: T; error?: string; status: number; code?: number }> {
	try {
		const url = `${GRAPH_BASE}${path}${path.includes("?") ? "&" : "?"}access_token=${encodeURIComponent(accessToken)}`;
		const res = await fetch(url, {
			method: "GET",
			headers: { "Content-Type": "application/json" },
			signal: AbortSignal.timeout(timeoutMs),
		});

		const text = await res.text();
		let body: any = {};
		try { body = text ? JSON.parse(text) : {}; } catch { /* ignore */ }

		if (!res.ok) {
			const msg = body?.error?.message || `HTTP ${res.status}`;
			return { ok: false, error: msg, status: res.status, code: body?.error?.code };
		}
		return { ok: true, data: body as T, status: res.status };
	} catch (err) {
		const msg = err instanceof Error ? err.message : String(err);
		return { ok: false, error: msg, status: 0 };
	}
}

/** Expired or revoked tokens come back as code 190, often on a plain 400. */
function isAuthError(res: { status: number; code?: number }): boolean {
	return res.status === 401 || res.status === 403 || res.code === 190;
}

/** More pages than this is not an account we can hold in one read. */
const MAX_PAGES = 30;

/** Every page or an error, never half: a partial sum looks like a real one. */
async function graphGetAll<R>(
	path: string,
	accessToken: string,
): Promise<{ ok: true; rows: R[] } | { ok: false; error: string }> {
	const rows: R[] = [];
	let after: string | null = null;
	for (let page = 0; page < MAX_PAGES; page++) {
		const res: Awaited<ReturnType<typeof graphGet<PagedResponse<R>>>> = await graphGet(
			after ? `${path}&after=${encodeURIComponent(after)}` : path,
			accessToken,
			30_000,
		);
		if (!res.ok) return { ok: false, error: res.error ?? "unknown" };
		rows.push(...(res.data?.data ?? []));
		// `next` is what says there is another page; the cursor is present
		// on the last one too.
		if (!res.data?.paging?.next) return { ok: true, rows };
		const cursor = res.data.paging.cursors?.after;
		if (!cursor || cursor === after) return { ok: false, error: "pagination stopped early" };
		after = cursor;
	}
	return { ok: false, error: `more than ${MAX_PAGES} pages` };
}

interface PagedResponse<R> {
	data?: R[];
	paging?: { next?: string; cursors?: { after?: string } };
}

/** Four whole weeks, so no weekday weighs more than another. */
const MATCHED_DAYS = 28;

/** Meta may spend 75% over the daily budget on a given day and make up for
 *  it later in the week, so less than a week says nothing about cost. */
const MIN_MATCHED_DAYS = 7;

const DAY_MS = 86_400_000;

/**
 * The days to ask spend for: whole ones, ending yesterday, none of them
 * before the pixel's first complete day. All in the ad account's time
 * zone, because that is how Meta cuts a day.
 */
export function matchedPeriod(
	pixelSince: Date,
	utcOffsetHours: number,
	now: Date,
): { since: string; until: string } | null {
	const localDay = (d: Date) =>
		Math.floor((d.getTime() + utcOffsetHours * 3_600_000) / DAY_MS);
	const until = localDay(now) - 1;
	const since = Math.max(until - MATCHED_DAYS + 1, localDay(pixelSince) + 1);
	if (until - since + 1 < MIN_MATCHED_DAYS) return null;
	const iso = (day: number) => new Date(day * DAY_MS).toISOString().slice(0, 10);
	return { since: iso(since), until: iso(until) };
}

export async function pollMetaAdsData(
	credentials: MetaAdsCredentials,
): Promise<MetaAdsPollResult> {
	const started = Date.now();
	const errors: string[] = [];
	let refreshedToken: MetaAdsPollResult["refreshed_token"] = undefined;
	let activeToken = credentials.access_token;

	// ── Proactive token refresh ────────────────────────────
	// If the token is within 5 days of expiry, attempt to exchange it for
	// a new long-lived token. This prevents silent failures when the 60-day
	// window closes between audit cycles.
	if (credentials.token_issued_at && credentials.token_expires_in_sec) {
		const expiresAtMs = credentials.token_issued_at + credentials.token_expires_in_sec * 1000;
		const daysRemaining = (expiresAtMs - Date.now()) / (1000 * 60 * 60 * 24);
		if (daysRemaining < 5) {
			const appId = process.env.META_ADS_APP_ID || process.env.META_APP_ID || "";
			const appSecret = process.env.META_ADS_APP_SECRET || process.env.META_APP_SECRET || "";
			if (appId && appSecret) {
				try {
					// POST the app secret in the body — never in the URL
					// query string, which every proxy along the outbound
					// path (Railway egress, Cloudflare, Meta CDN) logs
					// verbatim. Body stays inside the TLS payload only.
					const refreshBody_form = new URLSearchParams({
						grant_type: "fb_exchange_token",
						client_id: appId,
						client_secret: appSecret,
						fb_exchange_token: credentials.access_token,
					});
					const refreshRes = await fetch(`${GRAPH_BASE}/oauth/access_token`, {
						method: "POST",
						headers: { "Content-Type": "application/x-www-form-urlencoded" },
						body: refreshBody_form.toString(),
						signal: AbortSignal.timeout(10_000),
					});
					const refreshBody = await refreshRes.json().catch(() => ({})) as any;
					if (refreshRes.ok && refreshBody.access_token) {
						activeToken = refreshBody.access_token;
						refreshedToken = {
							access_token: refreshBody.access_token,
							token_issued_at: Date.now(),
							token_expires_in_sec: refreshBody.expires_in ?? 5184000, // default 60d
						};
					} else {
						errors.push(`token_refresh_warning: ${refreshBody?.error?.message || "refresh failed, continuing with current token"}`);
					}
				} catch (err) {
					errors.push(`token_refresh_warning: ${err instanceof Error ? err.message : "refresh request failed"}`);
				}
			} else {
				errors.push("token_refresh_warning: META_ADS_APP_ID/SECRET not configured, cannot refresh expiring token");
			}
		}
	}

	const accountId = normaliseAccountId(credentials.ad_account_id);

	// 0. The account's own currency and time zone. Insights only says the
	// currency when there was spend, and never says the time zone.
	const accountRes = await graphGet<{ currency?: string; timezone_offset_hours_utc?: number }>(
		`/${accountId}?fields=currency,timezone_offset_hours_utc`,
		activeToken,
	);

	// 1. Account insights — total spend 30d + currency + purchase attribution.
	// `actions` and `action_values` are free additions to the field mask and
	// give us per-event purchase counts + revenue for the same 30d window.
	const insightsRes = await graphGet<InsightsResponse>(
		`/${accountId}/insights?fields=spend,impressions,clicks,account_currency,actions,action_values&date_preset=last_30d&level=account`,
		activeToken,
	);

	let adSpend30d = 0;
	let currency = accountRes.data?.currency ?? "";
	// null = "we don't know" (field absent, request failed, or conversion
	// tracking not configured). 0 with no errors = "tracking on, no sales".
	let attributedRevenue30d: number | null = null;
	if (!insightsRes.ok) {
		errors.push(`insights: ${insightsRes.error ?? "unknown"}`);
	} else {
		const rec = insightsRes.data?.data?.[0];
		adSpend30d = parseFloat(rec?.spend ?? "0") || 0;
		currency = rec?.account_currency ?? currency;

		// Only populate attributed revenue when:
		//   (a) Meta returned an action_values array (i.e. pixel/CAPI is
		//       wired and the account has conversion events configured),
		//   (b) currency is in our supported allowlist (no FX conversion yet).
		// Otherwise leave as null so the engine layer can skip the signal.
		if (rec?.action_values && META_SUPPORTED_CURRENCIES.has(currency)) {
			attributedRevenue30d = purchaseValue(rec.action_values);
		}
	}

	// 1b. Campaign-level spend.
	//
	// The account total above says how much was spent and nothing about
	// where. The pixel stamps Meta's own campaign id on every paid
	// session, so this call is the join key between money and behaviour:
	// it is what turns "494 arrivals saw nothing" into "you paid R$ 740
	// for 494 arrivals that saw nothing".
	//
	// Failures here are collected and do not abort: the statement
	// degrades to counts, which is still useful, rather than losing the
	// whole snapshot over a permissions edge case on one endpoint.
	const campaigns: MetaAdsSnapshotData["campaigns"] = [];
	const campaignRes = await graphGetAll<CampaignInsightsRow>(
		// actions comes along for messaging conversations, which is the
		// only readable signal for a click-to-message campaign whose
		// traffic never loads the site and therefore never runs the
		// pixel. Same call, one more field, no extra request.
		`/${accountId}/insights?fields=campaign_id,campaign_name,spend,actions&date_preset=last_30d&level=campaign&limit=500`,
		activeToken,
	);
	if (!campaignRes.ok) {
		errors.push(`campaign_insights: ${campaignRes.error}`);
	} else {
		for (const rec of campaignRes.rows) {
			if (!rec.campaign_id) continue;
			campaigns.push({
				id: rec.campaign_id,
				name: rec.campaign_name ?? rec.campaign_id,
				spend_30d: parseFloat(rec.spend ?? "0") || 0,
				messaging_conversations_30d: messagingConversations(rec.actions),
			});
		}
	}

	// 1c. The same money split by campaign AND placement, over days the
	// pixel was already running. Per campaign because an account may also
	// pay for ads that never lead to the site, and their spend must not
	// land on the cost of the ones that do.
	let matchedSpend: MetaAdsMatchedSpend | null = null;
	const offset = accountRes.data?.timezone_offset_hours_utc;
	const period =
		credentials.pixel_since && typeof offset === "number"
			? matchedPeriod(credentials.pixel_since, offset, new Date())
			: null;
	if (credentials.pixel_since && !accountRes.ok) {
		errors.push(`account: ${accountRes.error ?? "unknown"}`);
	}
	if (period && typeof offset === "number") {
		const placementRes = await graphGetAll<{
			campaign_id?: string;
			campaign_name?: string;
			spend?: string;
			publisher_platform?: string;
			platform_position?: string;
		}>(
			`/${accountId}/insights?fields=campaign_id,campaign_name,spend&level=campaign` +
				`&breakdowns=publisher_platform,platform_position` +
				`&time_range=${encodeURIComponent(JSON.stringify(period))}&limit=500`,
			activeToken,
		);
		if (!placementRes.ok) {
			errors.push(`placement_insights: ${placementRes.error}`);
		} else {
			const byCampaign = new Map<string, MetaAdsMatchedSpend["campaigns"][number]>();
			for (const rec of placementRes.rows) {
				const spend = parseFloat(rec.spend ?? "0") || 0;
				if (!rec.campaign_id || spend <= 0) continue;
				const c = byCampaign.get(rec.campaign_id) ?? {
					id: rec.campaign_id,
					name: rec.campaign_name ?? rec.campaign_id,
					placements: {},
				};
				const key = placementKeyFromInsights(
					rec.publisher_platform ?? "",
					rec.platform_position ?? "",
				);
				c.placements[key] = Math.round(((c.placements[key] ?? 0) + spend) * 100) / 100;
				byCampaign.set(rec.campaign_id, c);
			}
			matchedSpend = { ...period, utc_offset_hours: offset, campaigns: [...byCampaign.values()] };

			// 1d. Clicks that left Meta for the site, over the same split. Its
			// own request, so that Meta refusing it never costs us the spend.
			// outbound_clicks and not inline_link_clicks: the latter also
			// counts taps that open something inside Meta, like a form.
			const clickRes = await graphGetAll<{
				campaign_id?: string;
				publisher_platform?: string;
				platform_position?: string;
				outbound_clicks?: { action_type?: string; value?: string }[];
				actions?: { action_type?: string; value?: string }[];
			}>(
				`/${accountId}/insights?fields=campaign_id,outbound_clicks,actions&level=campaign` +
					`&breakdowns=publisher_platform,platform_position` +
					`&time_range=${encodeURIComponent(JSON.stringify(period))}&limit=500`,
				activeToken,
			);
			if (!clickRes.ok) {
				errors.push(`click_insights: ${clickRes.error}`);
			} else {
				const seesPages = clickRes.rows.some((r) => countOf(r.actions, "landing_page_view") > 0);
				for (const c of byCampaign.values()) {
					c.clicks = {};
					if (seesPages) c.page_views = {};
				}
				for (const rec of clickRes.rows) {
					const c = byCampaign.get(rec.campaign_id ?? "");
					if (!c) continue;
					const key = placementKeyFromInsights(
						rec.publisher_platform ?? "",
						rec.platform_position ?? "",
					);
					const clicks = countOf(rec.outbound_clicks, "outbound_click");
					const views = countOf(rec.actions, "landing_page_view");
					if (c.clicks && clicks > 0) c.clicks[key] = (c.clicks[key] ?? 0) + clicks;
					if (c.page_views && views > 0) c.page_views[key] = (c.page_views[key] ?? 0) + views;
				}
			}
		}
	}

	// 2. Top ads with creative + per-ad spend. Cap at 20 to keep payload
	//    small; the engine only needs a representative sample.
	const adsFields = [
		"id",
		"name",
		"status",
		"creative{id,title,body,call_to_action_type,object_story_spec}",
		"insights.date_preset(last_30d){spend}",
	].join(",");
	const adsRes = await graphGet<AdsListResponse>(
		`/${accountId}/ads?fields=${encodeURIComponent(adsFields)}&limit=20`,
		activeToken,
	);

	const creatives: MetaAdsSnapshotData["creatives"] = [];
	if (!adsRes.ok) {
		errors.push(`ads: ${adsRes.error ?? "unknown"}`);
	} else {
		for (const ad of adsRes.data?.data ?? []) {
			const adSpend = parseFloat(ad.insights?.data?.[0]?.spend ?? "0") || 0;
			const linkData = ad.creative?.object_story_spec?.link_data;
			const videoData = ad.creative?.object_story_spec?.video_data;
			const headline =
				ad.creative?.title ?? linkData?.name ?? videoData?.title ?? ad.name ?? "";
			const body =
				ad.creative?.body ?? linkData?.description ?? videoData?.link_description ?? "";
			const cta =
				ad.creative?.call_to_action_type ??
				linkData?.call_to_action?.type ??
				videoData?.call_to_action?.type ??
				"";
			const destinationUrl = linkData?.link ?? "";
			creatives.push({
				id: ad.id,
				headline,
				body,
				cta,
				destination_url: destinationUrl,
				status: ad.status ?? "UNKNOWN",
				spend_30d: adSpend,
			});
		}
	}

	const durationMs = Date.now() - started;

	return {
		data: {
			ad_spend_30d: adSpend30d,
			attributed_revenue_30d: attributedRevenue30d,
			currency,
			campaigns,
			creatives,
			matched_spend: matchedSpend,
		},
		errors,
		failed: !insightsRes.ok,
		auth_failed: !insightsRes.ok && isAuthError(insightsRes),
		duration_ms: durationMs,
		refreshed_token: refreshedToken,
	};
}

export async function verifyMetaAdsConnection(
	credentials: MetaAdsCredentials,
): Promise<{ ok: boolean; error?: string }> {
	const accountId = normaliseAccountId(credentials.ad_account_id);
	const res = await graphGet<{ id?: string; name?: string }>(
		`/${accountId}?fields=id,name`,
		credentials.access_token,
	);
	if (!res.ok) {
		if (isAuthError(res)) {
			return { ok: false, error: "Invalid Meta Ads access token or account id" };
		}
		return { ok: false, error: res.error ?? `HTTP ${res.status}` };
	}
	return { ok: true };
}
