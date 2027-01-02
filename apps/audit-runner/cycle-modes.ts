import type { PrismaClient } from "@prisma/client";

// ──────────────────────────────────────────────
// Cycle modes  (Wave 5 Fase 3)
//
// All the incremental-vs-full intelligence lives here so run-cycle.ts
// stays focused on orchestration. Three jobs:
//
//   1. Classify an env's URLs into a "critical surface" set (revenue-
//      driving pages: checkout, pricing, product, home, plus any
//      surface with a recent high/critical finding). Used by the
//      scheduler + runner to decide what a `hot` sweep covers.
//
//   2. Build a URL allow-list for the current cycleType (hot sweeps
//      only the critical set; warm sweeps critical + a rotating
//      sample of the rest; cold sweeps everything).
//
//   3. Carry evidence forward from the previous cycle when the page's
//      content hash hasn't changed. This is the real incremental win
//      — skipping parse + signal extraction for an unchanged page
//      while still having that page's evidence in the recompute set.
//
// Why this design: the engine's recomputeAll() is atomic over the
// evidence set (no delta path today, and adding one would be a
// cross-cutting refactor). Instead of building a delta path, we make
// the evidence set itself selectively incremental — unchanged pages
// appear via carry-forward rows with refreshed observed_at; changed
// pages appear as freshly-parsed rows. Engine output is identical
// shape-wise, so downstream change-detection, projections, and
// findings persistence keep working unchanged.
// ──────────────────────────────────────────────

export type CycleMode = "hot" | "warm" | "cold";

export interface CycleModeConfig {
	/** Behavioral session lookback in hours. Hot uses a short window
	 *  (last hour) so we surface fresh friction quickly; cold uses
	 *  the full 30d baseline. */
	behavioralWindowHours: number;
	/** Hard wall-clock budget for the cycle. Hot cycles must complete
	 *  fast so Max-tier 15min-cadence doesn't pile up. Cold can take
	 *  the full pipeline budget. Milliseconds. */
	cycleBudgetMs: number;
	/** Whether to disable evidence carry-forward. Cold cycles always
	 *  re-parse (baseline reset); hot/warm carry forward evidence for
	 *  pages outside the current cycle's allow-list. */
	disableCarryForward: boolean;
}

// Note: a per-mode `minSessionsForInferences` knob existed in an
// earlier draft of this config but was deleted (2026-04-14 audit #6).
// The threshold lives hardcoded in `packages/signals/engine.ts`
// (`MIN_SESSIONS = 20`); plumbing a dynamic value through recomputeAll
// + extractSignals is a cross-cutting change that needs its own spec.
// Dead config here would have been worse than no config — it implied
// a behavior we weren't actually delivering.

export const CYCLE_MODE_CONFIG: Record<CycleMode, CycleModeConfig> = {
	hot: {
		behavioralWindowHours: 1,
		cycleBudgetMs: 60_000,
		disableCarryForward: false,
	},
	warm: {
		behavioralWindowHours: 24,
		cycleBudgetMs: 4 * 60_000,
		disableCarryForward: false,
	},
	cold: {
		behavioralWindowHours: 24 * 30,
		cycleBudgetMs: 10 * 60_000,
		disableCarryForward: true,
	},
};

// ──────────────────────────────────────────────
// Critical surface classification
// ──────────────────────────────────────────────

/**
 * Regex patterns that identify revenue-critical surfaces automatically.
 * Intentionally NOT user-configurable at this stage — the value of
 * critical-surface selection comes from being consistent across the
 * product, and a misconfigured override on a real customer would cause
 * silent drift. Users marking custom pages is future work (see
 * ROADMAP Wave 5 notes); the heuristic here catches the 95th
 * percentile of e-commerce and SaaS patterns.
 *
 * Ordering matters — first match wins, so checkout takes priority
 * over product, product over pricing, etc.
 */
// Wave 18b — moved to packages/page-priority so discovery (staged-
// pipeline.ts) and allow-list (this file) share the same regex set.
// Previously these were two hard-coded lists that drifted apart —
// /precos was in pricing here but NOT in the speculative discovery
// list, so a pt-BR site without /precos linked from the homepage
// would have it allowed-in-warm but never seeded for cold discovery.
import {
	CRITICAL_SURFACE_REGEX_LIST,
	CHECKOUT_SUBDOMAIN_REGEX,
} from "../../packages/page-priority";
const CRITICAL_SURFACE_PATTERNS = CRITICAL_SURFACE_REGEX_LIST;

/**
 * Canonicalize a URL for set-membership comparisons. The pipeline
 * stores inventory URLs produced by `new URL(path, rootUrl).toString()`
 * which preserves trailing slashes and whatever path casing the origin
 * returned. Findings store `surface` as either a path or a full URL
 * depending on origin. Without normalization, set intersections
 * silently exclude valid critical surfaces. (Fase 3 audit issue #7.)
 *
 * Normalizes by: parsing, dropping query/fragment, lowercasing host,
 * stripping trailing slash (except on the root path), and serializing
 * back. Non-URL strings are returned lowercased with edges trimmed.
 */
// Delegated to packages/url-normalize for single source of truth.
// Use membershipKey form (drops ALL query params) since allow-list
// comparisons need to treat `/p?id=1` and `/p?id=2` as the same surface.
import { membershipKey } from "../../packages/url-normalize";
export function canonicalizeUrl(raw: string): string {
	return membershipKey(raw);
}

/**
 * Does the URL match a revenue-critical pattern or is it the landing
 * page? Called by the runner + scheduler to build the hot allow-list.
 */
export function isCriticalSurfaceUrl(url: string): boolean {
	let host: string;
	let path: string;
	try {
		const u = new URL(url);
		host = u.hostname.toLowerCase();
		path = u.pathname || "/";
	} catch {
		return false;
	}
	// Wave 18b — subdomain-based checkouts (seguro.X, pay.X, cobranca.X)
	// are critical regardless of path. Common pt-BR pattern for Hotmart /
	// Kiwify / Eduzz hosted checkouts. Without this branch, those URLs
	// land in the warm random sample instead of the hot allow-list —
	// meaning your highest-revenue page only gets refreshed ~30% of
	// cycles.
	if (CHECKOUT_SUBDOMAIN_REGEX.test(host)) return true;
	// Landing page (home) is always critical — it's the most-visited
	// surface and regressions here hit every downstream funnel.
	if (path === "/" || path === "") return true;
	return CRITICAL_SURFACE_PATTERNS.some((p) => p.pattern.test(path));
}

/**
 * Resolve the FULL critical-surface set for an environment by combining:
 *   (a) URLs that match the regex heuristic above, AND
 *   (b) URLs that have had at least one severity>=high finding land
 *       within the last 7 days (automatic promotion — a page that's
 *       actively breaking revenue gets hot-swept until it's fixed).
 *
 * The DB queries here are small and indexed (by environmentRef).
 */
export async function resolveCriticalSurfaces(
	prisma: PrismaClient,
	environmentId: string,
): Promise<Set<string>> {
	const out = new Set<string>();
	try {
		const inventory = await prisma.pageInventoryItem.findMany({
			where: { environmentRef: environmentId },
			select: { normalizedUrl: true },
			take: 500, // long-tail sites don't need more — the rotation
			           // will catch them via warm sweeps
		});
		for (const row of inventory) {
			// Fase 3 fix #7: canonicalize so a URL stored with trailing
			// slash matches the same URL without. The allow-list intersect
			// on the pipeline side will compare against the same
			// canonicalized form (see run-cycle.ts).
			const canon = canonicalizeUrl(row.normalizedUrl);
			if (isCriticalSurfaceUrl(canon)) {
				out.add(canon);
			}
		}
	} catch {
		// best-effort — returning an empty set means hot becomes a no-op
		// which is safer than crashing the scheduler
	}

	// Promote recent high-severity findings to hot. The Finding.surface
	// column stores the path (e.g. "/checkout") — not a full URL. We
	// resolve to a full URL by prefixing with the env's landing domain
	// so the allow-list comparison matches what the crawler emits.
	try {
		const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
		const env = await prisma.environment.findUnique({
			where: { id: environmentId },
			select: { landingUrl: true, domain: true },
		});
		const origin = env?.landingUrl
			? new URL(env.landingUrl).origin
			: env?.domain
				? `https://${env.domain}`
				: null;

		const recentCritical = await prisma.finding.findMany({
			where: {
				environmentId,
				severity: { in: ["critical", "high"] },
				status: { not: "resolved" },
				createdAt: { gte: sevenDaysAgo },
			},
			select: { surface: true },
			distinct: ["surface"],
			take: 50,
		});
		for (const f of recentCritical) {
			if (!f.surface) continue;
			// Surface may already be a full URL or just a path. Handle both.
			const fullUrl = f.surface.startsWith("http")
				? f.surface
				: origin
					? `${origin}${f.surface.startsWith("/") ? "" : "/"}${f.surface}`
					: null;
			// Fase 3 fix #7: canonicalize before adding so promoted
			// surfaces match the inventory set membership check.
			if (fullUrl) out.add(canonicalizeUrl(fullUrl));
		}
	} catch {
		// ignore — just won't auto-promote
	}

	return out;
}

/**
 * Build the URL allow-list for a cycle. Hot: only critical. Warm: all
 * critical PLUS a rotating sample of the rest, where the sample size
 * is roughly `ratio * totalNonCritical` (defaults to 30%). Cold: null
 * (all pages crawled).
 *
 * The warm rotation is intentionally stateless (random sample per
 * cycle) for the first pass — good enough to provide warm guarantee
 * across ~4 warm cycles on a medium-size site. A deterministic
 * round-robin rotation with a persistence cursor is a future
 * refinement if we see drift in warm coverage.
 */
export interface AllowListInput {
	mode: CycleMode;
	critical: Set<string>;
	/**
	 * Wave 18b — pass URLs with their 30-day session count so warm
	 * rotation can prioritize by real traffic. When session counts
	 * are unavailable (pre-pixel customers), all values are 0 and
	 * the behavior degrades to the legacy random sample.
	 */
	allInventoryUrls: Array<{ url: string; sessionCount30d: number }>;
	warmSampleRatio?: number; // default 0.3
}

export function buildUrlAllowList(input: AllowListInput): string[] | null {
	if (input.mode === "cold") return null;

	const criticalList = Array.from(input.critical);
	if (input.mode === "hot") return criticalList;

	// warm: critical + behaviorally-prioritized sample. We split the
	// per-cycle non-critical budget 70/30:
	//   - 70% goes to the highest-traffic pages (sessionCount30d desc)
	//     so a page that gets 10k sessions/day is always re-checked
	//     and weak signals there (slow page, broken checkout link)
	//     are surfaced quickly.
	//   - 30% goes to a random tail sample so low-traffic and brand-
	//     new pages still get caught within a few warm cycles instead
	//     of starving forever behind the popular ones.
	//
	// Customers without a behavioral pixel have all session counts = 0;
	// in that case the desc sort is a no-op and the random tail
	// effectively becomes the full sample — i.e. the legacy behavior.
	const nonCritical = input.allInventoryUrls.filter(
		(u) => !input.critical.has(u.url),
	);
	const ratio = input.warmSampleRatio ?? 0.3;
	const totalSampleSize = Math.max(1, Math.floor(nonCritical.length * ratio));

	const trafficShare = Math.floor(totalSampleSize * 0.7);
	const randomShare = totalSampleSize - trafficShare;

	const byTraffic = [...nonCritical].sort(
		(a, b) => b.sessionCount30d - a.sessionCount30d,
	);
	const topByTraffic = byTraffic
		.slice(0, trafficShare)
		.filter((u) => u.sessionCount30d > 0) // exclude zero-traffic from the "traffic" share
		.map((u) => u.url);
	const topByTrafficSet = new Set<string>(topByTraffic);

	// Random tail — Fisher-Yates over URLs not already picked by traffic.
	const tail = nonCritical.filter((u) => !topByTrafficSet.has(u.url));
	for (let i = tail.length - 1; i > 0; i--) {
		const j = Math.floor(Math.random() * (i + 1));
		[tail[i], tail[j]] = [tail[j], tail[i]];
	}
	// Use whatever traffic-share slots went unused (zero-traffic envs)
	// to bump the random tail, so we still hit `totalSampleSize`.
	const tailShare = totalSampleSize - topByTraffic.length;
	const randomSample = tail.slice(0, tailShare).map((u) => u.url);

	return [...criticalList, ...topByTraffic, ...randomSample];
}

// ──────────────────────────────────────────────
// Evidence carry-forward
// ──────────────────────────────────────────────

/**
 * Result of the carry-forward pass. Returned so the runner can log
 * what happened + decide which URLs still need fresh crawling.
 */
export interface CarryForwardResult {
	/** URLs whose previous-cycle evidence was successfully copied forward
	 *  (hash matched, no need to re-crawl). */
	carriedUrls: string[];
	/** URLs that weren't in the previous cycle or whose hash is unknown
	 *  — these still need a fresh crawl. */
	uncoveredUrls: string[];
	/** Number of evidence rows cloned from the previous cycle. */
	rowsCarried: number;
}

/**
 * For each URL in `candidateUrls`, look up the previous cycle's
 * HttpResponse evidence; if the hash matches what we recently fetched
 * (caller's responsibility — see runIncremental()) we copy ALL evidence
 * rows for that URL from the previous cycle into the new one with
 * refreshed observed_at and a "reused" collectionMethod marker.
 *
 * Important: this function ONLY does the cloning. The caller decides
 * which URLs are reuse candidates (by checking the hash before
 * dispatching the crawl for them). Passing a URL here whose hash we
 * haven't verified would be a correctness bug — we'd copy stale
 * evidence forward as if it were confirmed fresh.
 */
export async function carryEvidenceForward(
	prisma: PrismaClient,
	params: {
		previousCycleRef: string;
		newCycleRef: string;
		environmentRef: string;
		urls: string[];
	},
): Promise<CarryForwardResult> {
	const { previousCycleRef, newCycleRef, environmentRef, urls } = params;
	const result: CarryForwardResult = {
		carriedUrls: [],
		uncoveredUrls: [],
		rowsCarried: 0,
	};
	if (urls.length === 0) return result;

	const now = new Date();

	// Batch all URLs in a single SELECT, then group by subjectRef.
	// Previously: N SELECTs (one per URL). For 100 uncovered URLs in a
	// hot cycle, this cuts 99 DB round-trips.
	try {
		const allRows = await prisma.evidence.findMany({
			where: {
				cycleRef: previousCycleRef,
				environmentRef,
				subjectRef: { in: urls },
			},
		});
		const rowsByUrl = new Map<string, typeof allRows>();
		for (const r of allRows) {
			const existing = rowsByUrl.get(r.subjectRef) ?? [];
			existing.push(r);
			rowsByUrl.set(r.subjectRef, existing);
		}
		const toCreate: typeof allRows = [];
		for (const url of urls) {
			const rows = rowsByUrl.get(url);
			if (!rows || rows.length === 0) {
				result.uncoveredUrls.push(url);
				continue;
			}
			result.carriedUrls.push(url);
			result.rowsCarried += rows.length;
			toCreate.push(...rows);
		}
		if (toCreate.length > 0) {
			await prisma.evidence.createMany({
				data: toCreate.map((r) => ({
					evidenceKey: r.evidenceKey,
					evidenceType: r.evidenceType,
					subjectRef: r.subjectRef,
					workspaceRef: r.workspaceRef,
					environmentRef: r.environmentRef,
					pathScope: r.pathScope,
					cycleRef: newCycleRef,
					observedAt: now,
					freshUntil: r.freshUntil,
					freshnessState: r.freshnessState,
					stalenessReason: r.stalenessReason,
					sourceKind: r.sourceKind,
					collectionMethod: "carried_forward",
					qualityScore: r.qualityScore,
					payload: r.payload,
					contentHash: r.contentHash,
				})),
				skipDuplicates: true,
			});
		}
	} catch (err) {
		console.warn(`[cycle-modes.carryForward] batch failed for ${urls.length} urls cycle=${newCycleRef}:`, err);
		// On batch failure, mark all as uncovered so caller can fall back to re-fetch
		for (const url of urls) {
			if (!result.carriedUrls.includes(url)) result.uncoveredUrls.push(url);
		}
	}

	return result;
}

/**
 * Resolve the most recent successful AuditCycle for an environment.
 * Returns null if there's no prior cycle to compare against (the
 * runner treats this as "must run as cold").
 */
export async function getPreviousCompletedCycle(
	prisma: PrismaClient,
	environmentId: string,
	excludeCycleId: string,
): Promise<{ id: string; cycleRef: string; cycleType: string } | null> {
	const row = await prisma.auditCycle.findFirst({
		where: {
			environmentId,
			status: "complete",
			id: { not: excludeCycleId },
		},
		orderBy: { completedAt: "desc" },
		select: { id: true, cycleType: true },
	});
	if (!row) return null;
	return {
		id: row.id,
		cycleRef: `audit_cycle:${row.id}`,
		cycleType: row.cycleType,
	};
}

/**
 * Look up the previous cycle's contentHash for a URL (HttpResponse
 * evidence). Returns null if the URL wasn't in that cycle or the hash
 * wasn't recorded (e.g. pre-Fase-3 evidence).
 */
export async function getPreviousContentHash(
	prisma: PrismaClient,
	params: {
		previousCycleRef: string;
		environmentRef: string;
		url: string;
	},
): Promise<string | null> {
	try {
		const row = await prisma.evidence.findFirst({
			where: {
				cycleRef: params.previousCycleRef,
				environmentRef: params.environmentRef,
				subjectRef: params.url,
				evidenceType: "http_response",
			},
			select: { contentHash: true },
		});
		return row?.contentHash ?? null;
	} catch {
		return null;
	}
}
