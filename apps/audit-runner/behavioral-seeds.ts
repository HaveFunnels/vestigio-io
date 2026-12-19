import type { PrismaClient } from "@prisma/client";
import { isSameDomain } from "../../workers/ingestion/parser";

// ──────────────────────────────────────────────
// Pixel-discovered crawl seeds
//
// The two halves of the product were not talking to each other.
//
// The pixel knows every page real visitors actually land on — for
// casamontelle.com that is 833 distinct landing URLs in a month,
// overwhelmingly product pages reached straight from TikTok/Meta ads.
// The crawler, meanwhile, discovers surfaces from the homepage, the
// sitemap, and a list of speculative critical-path guesses
// (/cart, /checkout, /precos...). On that same env it had 29 pages in
// inventory, 110 of 169 historical rows from `critical_path` guesses,
// and had never once fetched a /products/ URL — while the plan's
// thesis told the customer their leak was "concentrada na página do
// produto".
//
// This module closes that gap: the highest-traffic pages the pixel
// observed become crawl seeds, so the pages that actually receive
// paid traffic get analysed.
//
// `behavioral_event` already existed in the DiscoverySource union
// ("sent from the in-browser pixel") with no writer anywhere. This is
// that writer.
//
// Two complementary signals, because they surface disjoint pages:
//
//   1. LANDING URLs (first_touch.landing_url). The entry points paid
//      traffic arrives on — a long, diverse tail of product pages on
//      an ad-funnel store.
//   2. IN-SESSION URLs (every page in the session's `urls` array,
//      ranked by how many sessions touched it). The shared money pages
//      reached by *navigation* rather than by an ad click — classically
//      the checkout and cart. These never appear as a landing URL, so a
//      landing-only seeder leaves the page nearest the sale uncrawled
//      even though the pixel measures heavy friction on it.
//
// A fixed reservation guarantees the in-session money pages get crawl
// slots: without it, a store with hundreds of distinct product landing
// pages fills the whole cap with entry pages and the checkout is never
// seen by the copy/forms lenses. Vertical-agnostic — "high-traffic page
// the pixel saw that isn't an entry page" is the checkout on a store,
// /pricing on a SaaS, /apply on a lead funnel.
// ──────────────────────────────────────────────

/** How far back to look for observed URLs. Matches the behavioral
 *  reporting window used elsewhere in the plan. */
export const BEHAVIORAL_SEED_WINDOW_DAYS = 30;

/** Default ceiling on seeds handed to one cycle. The full-mode crawl
 *  budget is 30 pages per domain, so flooding it with 800 product URLs
 *  would starve the homepage/checkout surfaces that anchor the rest of
 *  the analysis. Top-N by session volume keeps the money pages without
 *  displacing the structural ones. */
export const DEFAULT_BEHAVIORAL_SEED_CAP = 25;

/** Seed slots reserved for high-traffic in-session pages (checkout,
 *  cart, …) that never surface as a landing URL. Carved out of the cap
 *  so these pages are seeded even when the landing-URL tail alone could
 *  fill every slot. Any reserve the in-session pass does not use is
 *  backfilled with more landing URLs, so no slot is wasted. */
export const IN_SESSION_SEED_RESERVE = 8;

export interface BehavioralSeed {
	url: string;
	sessions: number;
	/** Which pixel signal surfaced this URL. Only used for logging. */
	kind: "landing" | "in_session";
}

interface RawRow {
	landing_url: string | null;
	sessions: bigint | number;
}

/**
 * Normalize a browser-reported URL to a same-domain, query/hash-free
 * crawl seed, or null to reject it.
 *
 * This is the trust gate shared by both passes. The URL comes from the
 * browser through a public beacon endpoint, so it is the least-trusted
 * input feeding the crawl: the same-domain check is anchored on a dot
 * boundary (an unanchored suffix check would accept
 * `evilcasamontelle.com` for root `casamontelle.com` and let anyone who
 * can post a beacon steer the crawler at a domain they control). The
 * pipeline re-checks with the same helper; filtering here also keeps
 * the cap honest, since a burst of off-domain URLs would otherwise
 * consume every slot.
 *
 * Query + hash are stripped: ad traffic arrives with utm/fbclid/ttclid
 * noise that would otherwise fragment one page into dozens of
 * "distinct" seeds and blow the cap on a single product.
 */
function cleanSeedUrl(raw: string | null, rootDomain: string): string | null {
	if (!raw) return null;
	let parsed: URL;
	try {
		parsed = new URL(raw);
	} catch {
		return null;
	}
	if (!isSameDomain(parsed.hostname, rootDomain)) return null;
	return `${parsed.origin}${parsed.pathname}`.replace(/\/$/, "") || parsed.origin;
}

/** True when a cleaned seed URL is the site root (no path). The
 *  homepage is always crawled from the `homepage` source, so spending a
 *  behavioral slot on it is pure waste. */
function isRootPath(cleanUrl: string): boolean {
	try {
		const p = new URL(cleanUrl).pathname;
		return p === "" || p === "/";
	} catch {
		return false;
	}
}

/** Clean + dedup a result set, preserving the input order (rows arrive
 *  ordered by session volume). Rejected and duplicate URLs drop out. */
function cleanRows(
	rows: RawRow[],
	rootDomain: string,
	kind: BehavioralSeed["kind"],
	seen: Set<string>,
): BehavioralSeed[] {
	const out: BehavioralSeed[] = [];
	for (const r of rows) {
		const clean = cleanSeedUrl(r.landing_url, rootDomain);
		if (!clean) continue;
		if (seen.has(clean)) continue;
		seen.add(clean);
		out.push({ url: clean, sessions: Number(r.sessions), kind });
	}
	return out;
}

/**
 * Top pages the pixel observed for an environment, newest window first.
 *
 * Merges two signals — landing URLs and in-session URLs — with a
 * reservation that protects the in-session money pages (see module
 * header). Aggregated in SQL rather than in JS: BehavioralSessionAggregate
 * holds ~170k rows for a single active env, and we only need a handful.
 *
 * Returns [] on any failure — seeds are an enhancement to discovery,
 * never a precondition for it.
 */
export async function resolveBehavioralSeeds(
	prisma: PrismaClient,
	environmentId: string,
	rootDomain: string,
	cap: number = DEFAULT_BEHAVIORAL_SEED_CAP,
): Promise<BehavioralSeed[]> {
	const since = new Date(
		Date.now() - BEHAVIORAL_SEED_WINDOW_DAYS * 24 * 60 * 60 * 1000,
	);
	try {
		// 1. Landing URLs — entry pages, ranked by how many sessions
		//    began there. Over-fetch (cap*4) so the dedup/same-domain
		//    gate still leaves enough after noise drops out.
		const landingRows = await prisma.$queryRaw<RawRow[]>`
			SELECT
				(aggregate::jsonb #>> '{attribution,first_touch,landing_url}') AS landing_url,
				COUNT(*) AS sessions
			FROM "BehavioralSessionAggregate"
			WHERE "envId" = ${environmentId}
				AND "startedAt" >= ${since}
			GROUP BY 1
			HAVING (aggregate::jsonb #>> '{attribution,first_touch,landing_url}') IS NOT NULL
			ORDER BY sessions DESC
			LIMIT ${cap * 4}
		`;

		// 2. In-session URLs — every page the pixel saw, ranked by how
		//    many sessions touched it. Unnest the per-session `urls`
		//    array (timeline entries index into it) and count distinct
		//    sessions per page. This is where checkout/cart surface.
		const sessionRows = await prisma.$queryRaw<RawRow[]>`
			SELECT url AS landing_url, COUNT(*) AS sessions
			FROM "BehavioralSessionAggregate",
				LATERAL jsonb_array_elements_text("urls"::jsonb) AS url
			WHERE "envId" = ${environmentId}
				AND "startedAt" >= ${since}
			GROUP BY url
			ORDER BY sessions DESC
			LIMIT ${cap * 4}
		`;

		// Dedup across both streams with one shared `seen` set, landing
		// first so an entry page keeps its `landing` kind rather than
		// being reclassified in_session.
		const seen = new Set<string>();
		const landing = cleanRows(landingRows, rootDomain, "landing", seen);
		const inSession = cleanRows(sessionRows, rootDomain, "in_session", seen).filter(
			(s) => !isRootPath(s.url),
		);

		// Merge with a reservation. Fill up to (cap - reserve) with
		// landing URLs, then up to the cap with in-session money pages,
		// then backfill any unused reserve with the remaining landing
		// tail. Guarantees the checkout gets a slot without wasting one.
		const landingBudget = Math.max(0, cap - IN_SESSION_SEED_RESERVE);
		const picked: BehavioralSeed[] = [];
		const pickedUrls = new Set<string>();
		const take = (seeds: BehavioralSeed[], limit: number) => {
			for (const s of seeds) {
				if (picked.length >= limit) break;
				if (pickedUrls.has(s.url)) continue;
				pickedUrls.add(s.url);
				picked.push(s);
			}
		};
		take(landing, landingBudget);
		take(inSession, cap);
		take(landing, cap); // backfill unused reserve
		return picked;
	} catch (err) {
		console.warn(
			`[behavioral-seeds] lookup failed for env ${environmentId}:`,
			err instanceof Error ? err.message : err,
		);
		return [];
	}
}
