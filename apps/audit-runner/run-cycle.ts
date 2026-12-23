// ──────────────────────────────────────────────
// Audit Runner — Background Worker
//
// Picks up an AuditCycle row in `pending` status and executes it end-to-end:
//   1. Mark cycle as `running`
//   2. Resolve org → environment → website (upsert Website if missing)
//   3. Run staged pipeline (workers/ingestion/staged-pipeline.ts)
//   4. Persist Evidence to Postgres via PrismaEvidenceStore
//   5. Persist PageInventoryItem rows from coverage map
//   6. Mark cycle as `complete` (or `failed` on error)
//
// Designed to be called fire-and-forget from webhook handlers:
//
//   const cycle = await prisma.auditCycle.create({...});
//   import('@/../apps/audit-runner/run-cycle').then(m =>
//     m.runAuditCycle(cycle.id).catch(err => console.error(...))
//   );
//
// The webhook returns 200 immediately; the worker keeps running in the
// background of the Next.js process. A heal cron in instrumentation.ts
// recovers cycles that get stuck (process restart, crash, etc).
// ──────────────────────────────────────────────

import { createHash } from "crypto";
import { prisma } from "@/libs/prismaDb";
import { runStagedPipeline, type PipelineEvent } from "../../workers/ingestion/staged-pipeline";
import { getRootDomain } from "../../workers/ingestion/parser";
import { PrismaEvidenceStore } from "../../packages/evidence";
import { PrismaSnapshotStore } from "../../packages/change-detection";
import { PrismaActionStore, PrismaFindingStore } from "../../packages/projections";
import { runEngine } from "../../packages/workspace";
import { recomputeWithPool } from "./recompute-pool";
import { loadEngineTranslationsForLocale } from "@/lib/engine-translations";
import { runFrameworkLensForCycle } from "./run-framework-lens";
import { populateDomainFingerprint } from "./populate-domain-fingerprint";
import { processBehavioralEventsForEnv } from "./process-behavioral";
import { pollShopifyData } from "../../workers/shopify/poller";
import { mapPollResultToSnapshotData as mapShopifyPollResult } from "../../packages/shopify-adapter/snapshot-mapper";
import { pollNuvemshopData } from "../../workers/nuvemshop/poller";
import { mapPollResultToSnapshotData as mapNuvemshopPollResult } from "../../packages/nuvemshop-adapter/snapshot-mapper";
import { pollMetaAdsData } from "../../workers/meta-ads/poller";
import { pollGoogleAdsData } from "../../workers/google-ads/poller";
import { pollStripeData } from "../../workers/stripe/poller";
import { decryptConfig } from "@/libs/integration-crypto";
import type { IntegrationSnapshot } from "../../packages/integrations/types";
import type { Evidence } from "../../packages/domain";
import { inProcessFallbackAllowed } from "@/libs/audit-dispatch";
import { triggerIncidentNotifications, triggerRegressionNotifications } from "@/libs/notification-triggers";
import { analyzeAdMessageMatch } from "../../workers/ingestion/enrichment/ad-message-match";
import { currencyFromLocale } from "../../packages/impact";
import { classifyPages, resolveFunnelModel, serializeStageDefinitions, scoreEdges, type PageForClassification, type SurfaceRelationForScoring } from "../../packages/classification";
import { computeFunnelGapInferences, type FunnelGapInput } from "../../packages/inference/funnel-gap-inference";
import { computeFormFlowInferences, type FormFlowInput } from "../../packages/inference/form-flow-inference";

export interface RunAuditCycleResult {
	cycleId: string;
	status: "complete" | "failed";
	pagesDiscovered: number;
	evidenceCount: number;
	durationMs: number;
	error?: string;
}

// Step-level transaction helpers. Each cycle step runs as one short
// transaction (chunked when batched) so a mid-write crash leaves the
// DB in a consistent state instead of half-written. The heal cron
// reads `AuditCycle.lastError` to know which step failed and whether
// to retry. Per-tx timeout is enforced at the connection level via
// Postgres `statement_timeout`; the array-form $transaction below
// doesn't accept a `timeout` option (only the callback form does).

async function stampCycleError(cycleId: string, step: string, err: unknown): Promise<void> {
	const message = err instanceof Error ? err.message : String(err);
	try {
		await prisma.auditCycle.update({
			where: { id: cycleId },
			data: {
				lastError: `${step}: ${message}`.slice(0, 1000),
				lastErrorAt: new Date(),
				retryCount: { increment: 1 },
			},
		});
	} catch {
		// Stamping is best-effort — don't mask the original error by throwing here.
	}
}

function chunked<T>(items: T[], size: number): T[][] {
	const out: T[][] = [];
	for (let i = 0; i < items.length; i += size) {
		out.push(items.slice(i, i + size));
	}
	return out;
}

// Per-plan Playwright budget for ingestion. Kept tight on purpose:
// renders are the most expensive thing the pipeline does, and the
// long tail of "javascript-heavy" pages is large. Plans without a
// budget skip the renderer entirely (and we never pay the launch cost).
// Mirrors packages/plans/entitlements.ts → PLAN_LIMITS.playwright_budget.
function resolvePlaywrightBudget(plan: string | null | undefined): number {
	switch (plan) {
		case "max": return 20;
		case "pro": return 5;
		default: return 0;
	}
}

// Page-type heuristics — keep in sync with /api/inventory expectations.
// Falls back to "other" if nothing matches.
const PAGE_TYPE_PATTERNS: Array<{ pattern: RegExp; type: string; tier: string }> = [
	{ pattern: /\/(checkout|cart|carrinho|comprar|pay|payment|billing)/i, type: "checkout", tier: "primary" },
	{ pattern: /\/(product|produto|item|p\/)/i, type: "product", tier: "primary" },
	{ pattern: /\/(pricing|preco|planos|plans)/i, type: "pricing", tier: "primary" },
	{ pattern: /\/(login|signin|signup|register|account|conta)/i, type: "account", tier: "secondary" },
	{ pattern: /\/(privacy|terms|refund|return|shipping|cookie|policy|termos|privacidade|reembolso|devolucao|frete)/i, type: "policy", tier: "tertiary" },
	{ pattern: /\/(contact|contato|support|suporte|help|faq|fale-conosco)/i, type: "support", tier: "secondary" },
	{ pattern: /\/(blog|news|noticia|article|post)/i, type: "blog", tier: "tertiary" },
	{ pattern: /\/(category|categoria|collection|colecao)/i, type: "category", tier: "secondary" },
];

function inferPageType(pathname: string): { pageType: string; tier: string } {
	if (pathname === "/" || pathname === "") {
		return { pageType: "landing", tier: "primary" };
	}
	for (const { pattern, type, tier } of PAGE_TYPE_PATTERNS) {
		if (pattern.test(pathname)) return { pageType: type, tier };
	}
	return { pageType: "other", tier: "tertiary" };
}

function safePathname(rawUrl: string): string {
	try {
		return new URL(rawUrl).pathname || "/";
	} catch {
		return "/";
	}
}

// ── Evidence index — built once per cycle, O(1) lookups per URL ──
interface EvidenceIndex {
	titleByUrl: Map<string, string>;
	statusByUrl: Map<string, number>;
	contentTypeByUrl: Map<string, string>;
	/** Wave 15.3 — http_response duration_ms by URL, for inventory aggregate. */
	durationMsByUrl: Map<string, number>;
}

function buildEvidenceIndex(evidence: Evidence[]): EvidenceIndex {
	const titleByUrl = new Map<string, string>();
	const statusByUrl = new Map<string, number>();
	const contentTypeByUrl = new Map<string, string>();
	// Wave 15.3 — extract duration_ms from http_response payloads so
	// PageInventoryItem.lastResponseTimeMs can be written at upsert time,
	// eliminating the per-request Evidence findMany in /api/inventory.
	const durationMsByUrl = new Map<string, number>();
	for (const ev of evidence) {
		const p = ev.payload as any;
		if (!p?.url) continue;
		if (ev.evidence_type === "page_content" && p.title && !titleByUrl.has(p.url)) {
			titleByUrl.set(p.url, String(p.title));
		} else if (ev.evidence_type === "http_response") {
			if (typeof p.status_code === "number" && !statusByUrl.has(p.url)) {
				statusByUrl.set(p.url, p.status_code);
			}
			const ct = p?.headers?.["content-type"] ?? p?.content_type;
			if (typeof ct === "string" && !contentTypeByUrl.has(p.url)) {
				contentTypeByUrl.set(p.url, ct.toLowerCase());
			}
			if (typeof p.duration_ms === "number" && p.duration_ms >= 0 && !durationMsByUrl.has(p.url)) {
				durationMsByUrl.set(p.url, Math.round(p.duration_ms));
			}
		}
	}
	return { titleByUrl, statusByUrl, contentTypeByUrl, durationMsByUrl };
}

// Backward-compat shims — prefer EvidenceIndex for hot loops.
function findTitleForUrl(evidence: Evidence[], url: string): string | null {
	for (const ev of evidence) {
		if (ev.evidence_type === "page_content") {
			const p = ev.payload as any;
			if (p?.url === url && p?.title) return String(p.title);
		}
	}
	return null;
}

function findStatusForUrl(evidence: Evidence[], url: string): number | null {
	for (const ev of evidence) {
		if (ev.evidence_type === "http_response") {
			const p = ev.payload as any;
			if (p?.url === url && typeof p?.status_code === "number") return p.status_code;
		}
	}
	return null;
}

function findContentTypeForUrl(evidence: Evidence[], url: string): string | null {
	for (const ev of evidence) {
		if (ev.evidence_type === "http_response") {
			const p = ev.payload as any;
			if (p?.url === url) {
				const ct = p?.headers?.["content-type"] ?? p?.content_type;
				if (typeof ct === "string") return ct.toLowerCase();
			}
		}
	}
	return null;
}

// ──────────────────────────────────────────────
// Public API
// ──────────────────────────────────────────────

export async function runAuditCycle(cycleId: string): Promise<RunAuditCycleResult> {
	const startedAt = Date.now();
	let pagesDiscovered = 0;
	let evidenceCount = 0;

	// 1. Load + validate cycle
	const cycle = await prisma.auditCycle.findUnique({
		where: { id: cycleId },
		include: { environment: true, organization: true },
	});

	if (!cycle) {
		throw new Error(`AuditCycle ${cycleId} not found`);
	}

	if (cycle.status !== "pending") {
		// Already running or finished — silently return existing state.
		// Heal cron may double-fire; this is the idempotency guard.
		return {
			cycleId,
			status: cycle.status === "complete" ? "complete" : "failed",
			pagesDiscovered: 0,
			evidenceCount: 0,
			durationMs: 0,
		};
	}

	// 2. Mark running + seed heartbeat so the heal cron immediately
	// sees this row as alive instead of having to wait for the first
	// 30s tick. Without the seed the cycle would be heartbeat-NULL
	// for up to WORKER_HEARTBEAT_MS, during which a heal pass could
	// (in theory) re-dispatch it via the legacy createdAt path.
	await prisma.auditCycle.update({
		where: { id: cycleId },
		data: { status: "running", lastHeartbeatAt: new Date() },
	});

	// Wave 18z — heartbeat timer. Writes NOW() to lastHeartbeatAt
	// every WORKER_HEARTBEAT_MS so healStuckCycles can detect a
	// truly-orphaned cycle (worker died, DB connection lost) within
	// STUCK_RUNNING_HEARTBEAT_MS instead of the 25min legacy window,
	// while never re-dispatching an actively-running cycle.
	// Defensive: a stale connection during the heartbeat write must
	// not crash the worker — the legacy createdAt cutoff is still a
	// safety net.
	const heartbeatIntervalMs = Number(process.env.WORKER_HEARTBEAT_MS) || 30_000;
	const heartbeatTimer = setInterval(() => {
		prisma.auditCycle
			.update({
				where: { id: cycleId },
				data: { lastHeartbeatAt: new Date() },
			})
			.catch((err) => {
				console.warn(
					`[audit-runner ${cycleId}] heartbeat write failed (non-fatal):`,
					err instanceof Error ? err.message : err,
				);
			});
	}, heartbeatIntervalMs);
	// Don't hold the event loop open if the cycle exits without
	// clearing — Node will already exit when runCycle returns and
	// the worker-loop awaits, but this is belt-and-suspenders.
	if (typeof heartbeatTimer.unref === "function") {
		heartbeatTimer.unref();
	}

	try {
		const env = cycle.environment;
		const domain = env.domain;
		const landingUrl = env.landingUrl || `https://${domain}`;

		// 3. Upsert Website row — required for /api/inventory to find pages.
		// Without this, even successfully-crawled pages would be invisible.
		const website = await prisma.website.upsert({
			where: { environmentRef_domain: { environmentRef: env.id, domain } },
			create: {
				environmentRef: env.id,
				domain,
				rootUrl: landingUrl,
				isPrimary: true,
			},
			update: {},
		});

		// Wave 22 Fase B+ — staged pipeline events now flow into the same
		// AuditCycle.currentPhase / phaseUpdatedAt columns that the engine
		// drainer writes to. Without this the dashboard SSE stream had ~14
		// minutes of silence (full bootstrap + crawl + headless +
		// enrichment) before the engine yields kicked in for the final
		// minute. From the customer's seat the audit looked frozen.
		//
		// We persist `stage_complete` events as canonical phase transitions
		// AND bump phaseUpdatedAt on `step` / `coverage_update` /
		// `stage_progress` as an additional heartbeat-of-progress signal.
		// The latter does NOT change currentPhase — just refreshes the
		// "we are still working" timestamp the heal/healing logic reads.
		//
		// Errors are swallowed because a failed UPDATE must not crash the
		// cycle. The cycle row's heartbeat column still ticks at 30s, so
		// even if every phase write fails the worker is still alive.
		let lastPersistedPipelinePhase: string | null = null;
		const pipelineEmit = (event: PipelineEvent) => {
			void (async () => {
				try {
					const now = new Date();
					if (event.type === "stage_complete" && event.stage) {
						const phaseKey = `pipeline_${event.stage}`;
						if (phaseKey === lastPersistedPipelinePhase) return;
						lastPersistedPipelinePhase = phaseKey;
						const cur = await prisma.auditCycle.findUnique({
							where: { id: cycleId },
							select: { phaseHistory: true, phaseUpdatedAt: true },
						});
						const history = Array.isArray(cur?.phaseHistory)
							? (cur!.phaseHistory as Array<{ phase: string; at: string; durationMs: number }>)
							: [];
						const durationMs = cur?.phaseUpdatedAt
							? now.getTime() - cur.phaseUpdatedAt.getTime()
							: 0;
						const nextHistory = [
							...history,
							{ phase: phaseKey, at: now.toISOString(), durationMs },
						].slice(-16);
						await prisma.auditCycle.update({
							where: { id: cycleId },
							data: {
								currentPhase: phaseKey,
								phaseUpdatedAt: now,
								phaseHistory: nextHistory,
							},
						});
					} else if (
						event.type === "step" ||
						event.type === "coverage_update" ||
						event.type === "stage_progress"
					) {
						// Refresh "we're working" timestamp WITHOUT changing
						// currentPhase. Throttle to one write per ~3s to keep
						// DB load bounded on chatty stages.
						const cur = await prisma.auditCycle.findUnique({
							where: { id: cycleId },
							select: { phaseUpdatedAt: true },
						});
						if (
							!cur?.phaseUpdatedAt ||
							now.getTime() - cur.phaseUpdatedAt.getTime() > 3000
						) {
							await prisma.auditCycle.update({
								where: { id: cycleId },
								data: { phaseUpdatedAt: now },
							});
						}
					}
				} catch {
					// non-fatal — phase persistence is best-effort
				}
			})();
		};

		// Look up the business profile early so we can pass business_model
		// into the pipeline. Stage D (Wave 1) uses this to pick the right
		// commercial-path scenario for the audit. Wave 0.7's recompute
		// also reads businessProfile but does its own lookup later — both
		// callers tolerate it being null.
		const businessProfileForPipeline = await prisma.businessProfile
			.findUnique({ where: { organizationId: cycle.organizationId } })
			.catch(() => null);

		// ── Wave 5 Fase 3 — incremental cycle prep ──
		// Resolve cycleType into a runtime CycleMode. Legacy DB rows use
		// "full"; new scheduler-produced rows use "hot"/"warm"/"cold".
		// Any unknown value falls back to cold so we always do the safe
		// thing (full pipeline, no carry-forward).
		const {
			CYCLE_MODE_CONFIG,
			resolveCriticalSurfaces,
			buildUrlAllowList,
			carryEvidenceForward,
			getPreviousCompletedCycle,
			canonicalizeUrl,
		} = await import("./cycle-modes");
		const declaredType = (cycle.cycleType || "cold").toLowerCase();

		// Wave 21.2 — targeted re-analysis enqueued by the probe cron.
		// scopeJson carries { kind: 'targeted', url, triggered_by,
		// prior_hash, current_hash }. We treat targeted as a 'hot' cycle
		// (shallow_plus pipeline, carry-forward for unrelated URLs) AND
		// pass the targeted scope through to runEngine so projectAll
		// filters the output to findings/actions touching the changed
		// URL. The scope object stays null for non-targeted cycles, so
		// runEngine falls back to its default { kind: 'full_cycle' }.
		const targetedScope: { kind: "targeted"; url: string; enrichers?: string[] } | null =
			declaredType === "targeted" && cycle.scopeJson
				? (() => {
						const s = cycle.scopeJson as { kind?: string; url?: unknown; enrichers?: unknown };
						if (s?.kind === "targeted" && typeof s.url === "string" && s.url.length > 0) {
							const enrichers = Array.isArray(s.enrichers)
								? (s.enrichers.filter((e) => typeof e === "string") as string[])
								: undefined;
							return { kind: "targeted" as const, url: s.url, enrichers };
						}
						return null;
				  })()
				: null;
		if (declaredType === "targeted" && !targetedScope) {
			console.warn(
				`[audit-runner ${cycleId}] cycleType=targeted but scopeJson invalid; falling back to hot cycle without scope filter`,
			);
		}

		// Mutable: the first-cycle fallback downgrades hot/warm → cold
		// because we have nothing to carry forward from. Keeping it `let`
		// means `pipelineMode` + `behavioralWindowHours` + `modeConfig`
		// all follow the downgrade automatically instead of running a
		// half-broken shallow_plus baseline.
		let cycleMode: "hot" | "warm" | "cold" =
			declaredType === "hot" || declaredType === "targeted"
				? "hot"
				: declaredType === "warm"
					? "warm"
					: "cold";
		let modeConfig = CYCLE_MODE_CONFIG[cycleMode];

		// For hot/warm: build allow-list from critical surfaces + rotating
		// sample. For cold: null → pipeline crawls everything.
		let urlFilter: string[] | null = null;
		let prevCycle: Awaited<ReturnType<typeof getPreviousCompletedCycle>> = null;
		let carryForwardSummary = { carriedUrls: 0, uncoveredUrls: 0, rowsCarried: 0 };

		if (cycleMode !== "cold") {
			prevCycle = await getPreviousCompletedCycle(prisma, env.id, cycleId);
			if (!prevCycle) {
				// Wave 5 Fase 3 fix (#3): no prior baseline → this hot/warm
				// request is the first cycle for this env. Actually downgrade
				// to cold (not just log) so pipelineMode, budget, and
				// behavioral window all follow. Without this the cycle
				// would run as shallow_plus with a 1h behavioral window,
				// producing a garbage baseline that the next real hot
				// would diff against and emit false regressions.
				console.log(
					`[audit-runner ${cycleId}] no prior cycle found — downgrading ${cycleMode} → cold for this first run`,
				);
				cycleMode = "cold";
				modeConfig = CYCLE_MODE_CONFIG.cold;
			} else {
				const criticalSet = await resolveCriticalSurfaces(prisma, env.id);
				// Fase 3 fix #7: canonicalize inventory URLs before the
				// allow-list intersect so trailing-slash / query-string
				// drift doesn't silently exclude valid pages. The set
				// produced by resolveCriticalSurfaces is already canonical.
				//
				// Wave 18b: also pull sessionCount30d so warm allow-list
				// prioritizes the rotation by real traffic instead of
				// pure-random shuffle. Customers without pixel events have
				// all values = 0 → degrades gracefully to random sampling.
				const inventoryRows = await prisma.pageInventoryItem
					.findMany({
						where: { environmentRef: env.id },
						select: { normalizedUrl: true, sessionCount30d: true },
						take: 500,
					})
					.catch(() => [] as Array<{ normalizedUrl: string; sessionCount30d: number }>);
				const inventoryUrls = inventoryRows.map((r) => ({
					url: canonicalizeUrl(r.normalizedUrl),
					sessionCount30d: r.sessionCount30d ?? 0,
				}));
				urlFilter = buildUrlAllowList({
					mode: cycleMode,
					critical: criticalSet,
					allInventoryUrls: inventoryUrls,
				});

				// Wave 5 Fase 3 fix (#2): carry evidence forward ONLY for
				// URLs OUTSIDE the allow-list (i.e. pages this cycle won't
				// re-crawl). Those pages still need representation in the
				// recompute evidence set or the engine sees them as "page
				// disappeared" and emits phantom regressions. Pages INSIDE
				// the allow-list will be freshly crawled and produce new
				// evidence — carrying forward for them would double-count
				// (duplicate rows with different evidence_key but same
				// URL), biasing averages in signal extraction.
				if (!modeConfig.disableCarryForward && urlFilter) {
					const allowSet = new Set<string>(urlFilter);
					const urlsToCarry = inventoryUrls
						.filter((u) => !allowSet.has(u.url))
						.map((u) => u.url);
					if (urlsToCarry.length > 0) {
						const cf = await carryEvidenceForward(prisma, {
							previousCycleRef: prevCycle.cycleRef,
							newCycleRef: `audit_cycle:${cycleId}`,
							environmentRef: env.id,
							urls: urlsToCarry,
						});
						carryForwardSummary = {
							carriedUrls: cf.carriedUrls.length,
							uncoveredUrls: cf.uncoveredUrls.length,
							rowsCarried: cf.rowsCarried,
						};
						console.log(
							`[audit-runner ${cycleId}] ${cycleMode} carry-forward: ${cf.rowsCarried} rows across ${cf.carriedUrls.length} non-allowlisted urls (${cf.uncoveredUrls.length} uncovered)`,
						);
					}
				}
			}
		}

		// Stage D (Selective Headless) gates on `mode === 'full'`. Hot/warm
		// cycles are time-budgeted and skipping Stage D on them is
		// deliberate — browser verification is the most expensive step
		// and only pays off in a full-baseline context. Cold runs
		// everything; hot/warm run the crawl + engine but skip Playwright.
		const pipelineMode: "full" | "shallow_plus" = cycleMode === "cold" ? "full" : "shallow_plus";

		// Wave-22.6 review fix P2.3 — load user-supplied manual URLs so
		// they get re-fetched every cycle. discoverySource = "manual" is
		// sticky (set on first POST to /api/inventory/manual and never
		// overwritten), so a row stays seedable as long as it isn't
		// soft-deleted. Same-domain enforcement happens inside the
		// pipeline. Cap comes from Organization.manualSeedCap so
		// platform admin can bump it for enterprise customers without
		// touching code.
		const manualSeedCap =
			(cycle.organization as { manualSeedCap?: number }).manualSeedCap ?? 200;
		const manualSeedRows = await prisma.pageInventoryItem
			.findMany({
				where: {
					websiteRef: website.id,
					discoverySource: "manual",
					removedAt: null,
				},
				select: { normalizedUrl: true },
				take: manualSeedCap,
			})
			.catch(() => [] as Array<{ normalizedUrl: string }>);
		const manualSeeds = manualSeedRows.map((r) => r.normalizedUrl);
		if (manualSeeds.length > 0) {
			console.log(
				`[audit-runner ${cycleId}] seeding ${manualSeeds.length} manual URLs into the crawl`,
			);
		}

		// Pixel-discovered landing URLs. Homepage links + sitemap +
		// critical-path guesses systematically miss the pages ad traffic
		// actually lands on: casamontelle had 833 distinct landing URLs
		// in the pixel and zero product pages ever crawled, while the
		// plan told the customer the leak was on their product page.
		const { resolveBehavioralSeeds } = await import("./behavioral-seeds");
		const behavioralSeedRows = await resolveBehavioralSeeds(
			prisma,
			env.id,
			getRootDomain(domain),
		);
		const behavioralSeeds = behavioralSeedRows.map((s) => s.url);
		if (behavioralSeeds.length > 0) {
			const top = behavioralSeedRows
				.slice(0, 3)
				.map((s) => `${s.url} (${s.sessions}, ${s.kind})`)
				.join(", ");
			const inSessionCount = behavioralSeedRows.filter(
				(s) => s.kind === "in_session",
			).length;
			console.log(
				`[audit-runner ${cycleId}] seeding ${behavioralSeeds.length} pixel-discovered URLs into the crawl (${inSessionCount} in-session) — top: ${top}`,
			);
		}

		const result = await runStagedPipeline(
			{
				domain,
				workspace_ref: `workspace:${cycle.organizationId}`,
				environment_ref: `environment:${env.id}`,
				website_ref: `website:${website.id}`,
				cycle_ref: `audit_cycle:${cycleId}`,
				mode: pipelineMode,
				onboarding_business_model: businessProfileForPipeline?.businessModel ?? undefined,
				onboarding_conversion_model: businessProfileForPipeline?.conversionModel ?? undefined,
				// Wave 5 Fase 3 — url_filter scopes the crawl to the
				// cycle's allow-list. Cold cycles pass null/undefined here
				// and crawl everything.
				url_filter: urlFilter ?? undefined,
				exclude_patterns: (env as any).crawlExcludePatterns ?? [],
				manual_seeds: manualSeeds.length > 0 ? manualSeeds : undefined,
				behavioral_seeds: behavioralSeeds.length > 0 ? behavioralSeeds : undefined,
				// Playwright budget per cycle, scoped by org plan. Cold
				// cycles are the only mode where the renderer fires
				// (it's gated by mode='full' inside the pipeline too,
				// so a non-zero budget here is harmless for hot/warm).
				playwright_budget: pipelineMode === 'full' ? resolvePlaywrightBudget(cycle.organization?.plan) : 0,
				crawl_constraints: {
					// Honor the per-mode wall-clock budget. Cold uses the
					// default 60s; hot caps at 60s anyway but warm gets
					// 4min to cover its sample.
					global_timeout_ms: modeConfig.cycleBudgetMs,
					// Fase 3 fix #4 cont. — override shallow_plus's default
					// 6-page cap when the allow-list exceeds it. +1 for the
					// homepage which the pipeline always retains.
					...(urlFilter && urlFilter.length > 0
						? { max_pages_per_domain: urlFilter.length + 1 }
						: {}),
				},
			},
			pipelineEmit,
		);

		evidenceCount = result.evidence.length;

		// Diagnostic: log enrichment pass status so we can see why
		// semantic enrichment skipped (LLM off? no evidence? mode?)
		console.log(`[audit-runner ${cycleId}] pipeline mode=${pipelineMode}, evidence=${evidenceCount}, LLM=${process.env.VESTIGIO_LLM_ENABLED === 'true'}, ANTHROPIC_KEY=${process.env.ANTHROPIC_API_KEY ? 'set' : 'MISSING'}`);
		const contentEv = result.evidence.filter((e: any) => e.evidence_type === 'page_content').length;
		const policyEv = result.evidence.filter((e: any) => e.evidence_type === 'policy_page').length;
		const enrichEv = result.evidence.filter((e: any) => e.evidence_type === 'content_enrichment').length;
		console.log(`[audit-runner ${cycleId}] page_content=${contentEv}, policy_page=${policyEv}, content_enrichment=${enrichEv}`);

		// 5. Persist evidence to Postgres
		//
		// Wave 18g — evidence persistence is now FATAL. Pre-fix the
		// catch swallowed the error with a "non-fatal — pipeline
		// succeeded, just couldn't persist for warm restart" comment.
		// That was wrong: every downstream consumer (Framework Lens,
		// /api/workspace/copy-content, /api/inventory, MCP context,
		// findings drawer source URLs) reads Evidence rows. A cycle
		// completing with a populated cache but zero Evidence rows
		// means dashboards work but workspace lenses are silently
		// blank. Diagnosed on havefunnels full cycle cmp7t1l7p where
		// 96 signals + 31 findings landed but Evidence count was 0
		// — Framework Lens stayed empty even though copy_alignment
		// was producing findings.
		//
		// Throwing here marks the cycle failed; the heal cron retries
		// on the next interval. Loud failure is the right default —
		// a broken cycle that LOOKS healthy is the worst outcome.
		if (result.evidence.length > 0) {
			const store = new PrismaEvidenceStore(prisma);
			await store.addMany(result.evidence);
		} else {
			console.warn(
				`[audit-runner ${cycleId}] pipeline produced 0 evidence rows — likely crawl block / 4xx / Cloudflare challenge. Findings derived from in-memory state will land but downstream lenses will be empty.`,
			);
		}

		// 6. Persist PageInventoryItem rows from coverage map
		// Build evidence index once for O(1) lookups in the upsert loop
		// (was O(N²) before — 3 full evidence scans per page).
		const evIdx = buildEvidenceIndex(result.evidence);

		// Build the upsert payloads once. Chunks of 50 keep each tx
		// short enough to stay under the 15s timeout even on cold-cache
		// Postgres connections, and small enough that a tx retry won't
		// stall the whole loop.
		const inventoryUpserts: Array<{ url: string; create: any; update: any }> = [];
		// Skip reasons that should NOT result in a persisted inventory
		// row. These are URLs we never actually attempted (excluded by
		// pattern, over the per-domain budget, or aborted) — persisting
		// them would bloat the inventory with thousands of sitemap URLs
		// on big sites and clutter the customer's view with pages they
		// either opted out of (excluded) or simply weren't budgeted.
		// Other skip reasons (loop_detected, challenge, asset, fetch_failed,
		// deduped, disallowed) DO get persisted so the customer can see
		// the audit trail of what we tried.
		const NON_PERSISTED_SKIP_REASONS = new Set(["excluded", "over_budget", "aborted"]);

		for (const entry of result.coverage_entries || []) {
			const url = entry.url;
			const skipReason: string | null = ((entry as any).skipReason as string | null) ?? null;
			if (skipReason && NON_PERSISTED_SKIP_REASONS.has(skipReason)) continue;

			const path = safePathname(url);
			const { pageType, tier } = inferPageType(path);
			const title = evIdx.titleByUrl.get(url) ?? null;
			// statusCode === null  → fetch never completed (timeout, DNS,
			// connection refused). We still persist the row so the user
			// sees it under "Not checked" — the failure is our fetcher's,
			// not the page being broken.
			// statusCode  >= 0    → fetch reached the server; whatever it
			// returned (200, 404, 500…) goes through.
			const statusCode = evIdx.statusByUrl.get(url) ?? null;

			const isFresh = statusCode !== null && entry.validated && statusCode < 400;
			const ct = evIdx.contentTypeByUrl.get(url) ?? null;
			const isAssetContent = ct !== null && !ct.includes("text/html");
			const finalPageType = isAssetContent ? "asset" : pageType;

			// Wave 9.3 — per-URL audit trail. discoverySource is sticky:
			// once we attribute "homepage_link", a later sitemap sighting
			// won't reattribute. skipReason flips between null (success)
			// and a tag (loop_detected / challenge / asset / fetch_failed
			// / deduped / disallowed). Reasons in NON_PERSISTED_SKIP_REASONS
			// never reach this line because of the early continue above.
			const discoverySource = (entry as any).discoverySource ?? null;
			const abTestPlatform = (entry as any).abTestPlatform ?? null;
			const localeCode = (entry as any).localeCode ?? null;
			const persistedSkipReason = isFresh ? null : skipReason;
			// Wave 15.3 — denormalized aggregate. Pull duration_ms from
			// the EvidenceIndex; falls back to undefined (no update) when
			// not present so we don't blow away a previous-cycle value.
			const responseTimeMs = evIdx.durationMsByUrl.get(url) ?? null;

			inventoryUpserts.push({
				url,
				create: {
					websiteRef: website.id,
					environmentRef: env.id,
					normalizedUrl: url,
					path,
					pageType: finalPageType,
					tier,
					priority: entry.critical ? 10 : 0,
					criticality: Math.round(entry.confidence ?? 0),
					title,
					statusCode,
					freshnessState: isFresh ? "fresh" : "stale",
					freshnessAge: isFresh ? 0 : null,
					lastSeenCycleId: isFresh ? cycleId : null,
					discoverySource,
					skipReason: persistedSkipReason,
					abTestPlatform,
					localeCode,
					lastResponseTimeMs: responseTimeMs,
					aggregatesUpdatedAt: responseTimeMs !== null ? new Date() : null,
				},
				update: {
					title: title ?? undefined,
					// Never overwrite a previously valid statusCode with
					// null — once we successfully checked a page, the
					// historical result is the truth until we re-verify
					// it. New non-null values always win.
					...(statusCode !== null ? { statusCode } : {}),
					freshnessState: isFresh ? "fresh" : "stale",
					freshnessAge: isFresh ? 0 : undefined,
					pageType: finalPageType,
					criticality: Math.round(entry.confidence ?? 0),
					...(isFresh ? { lastSeenCycleId: cycleId, removedAt: null } : {}),
					// Wave 15.3 — only update response_time when we actually
					// fetched it this cycle. Same logic as statusCode above.
					...(responseTimeMs !== null
						? { lastResponseTimeMs: responseTimeMs, aggregatesUpdatedAt: new Date() }
						: {}),
					// discoverySource is sticky — only set on create.
					// skipReason + abTestPlatform + localeCode refresh
					// every cycle so the UI reflects the most recent
					// state (an A/B test can be removed from a page
					// between cycles; a localized variant can have its
					// lang attribute fixed).
					skipReason: persistedSkipReason,
					abTestPlatform,
					localeCode,
				},
			});
		}

		for (const batch of chunked(inventoryUpserts, 50)) {
			try {
				const ops = batch.map((item) =>
					prisma.pageInventoryItem.upsert({
						where: {
							environmentRef_normalizedUrl: {
								environmentRef: env.id,
								normalizedUrl: item.url,
							},
						},
						create: item.create,
						update: item.update,
					}),
				);
				await prisma.$transaction(ops);
				pagesDiscovered += batch.length;
			} catch (err) {
				console.error(`[audit-runner ${cycleId}] inventory upsert tx failed (chunk size=${batch.length}):`, err);
				await stampCycleError(cycleId, "inventory_upsert", err);
				// Non-fatal: subsequent chunks still get a chance. Heal
				// cron retry will replay the cycle on next pass.
			}
		}

		// Inventory telemetry — operators need to know what happened.
		const totalEntries = (result.coverage_entries || []).length;
		const fetchedCount = (result.coverage_entries || []).filter(
			(e: any) => evIdx.statusByUrl.has(e.url),
		).length;
		const skippedCount = totalEntries - fetchedCount;
		const downCount = (result.coverage_entries || []).filter((e: any) => {
			const s = evIdx.statusByUrl.get(e.url);
			return s !== undefined && s >= 400;
		}).length;
		const assetCount = (result.coverage_entries || []).filter((e: any) => {
			const ct = evIdx.contentTypeByUrl.get(e.url);
			return ct && !ct.includes("text/html");
		}).length;
		const excludedCount = (result as any).excluded_urls ?? 0;
		const pwRenders = (result as any).playwright_renders ?? 0;
		const pwSkipped = (result as any).playwright_skipped_budget ?? 0;
		const pwAvgMs = (result as any).playwright_avg_ms ?? 0;
		console.log(
			`[audit-runner ${cycleId}] inventory: persisted=${pagesDiscovered} fetched=${fetchedCount}/${totalEntries} ` +
			`skipped=${skippedCount} 4xx_5xx=${downCount} assets=${assetCount} excluded=${excludedCount} ` +
			`playwright=${pwRenders}(skip=${pwSkipped},avg=${pwAvgMs}ms)`,
		);

		// Persist per-pass observability (M2). One row per (cycleId, passName)
		// captures status + reason + duration + evidence count returned by
		// each enrichment pass. The enrichment runner never throws — it
		// always returns one EnrichmentResult per registered pass, including
		// "skipped" entries with the reason. Persisting here gives queryable
		// answer to "did Nuclei fire for env X in the last N days, and if
		// not, what reason did it return". Non-fatal: a write failure logs
		// but doesn't abort the cycle.
		const enrichmentResults = (result as any).enrichment_results as
			| import("../../workers/ingestion/enrichment/types").EnrichmentResult[]
			| undefined;
		if (enrichmentResults && enrichmentResults.length > 0) {
			try {
				await prisma.$transaction(
					enrichmentResults.map((r) =>
						prisma.auditCyclePass.upsert({
							where: {
								cycleId_passName: { cycleId, passName: r.pass_name },
							},
							create: {
								cycleId,
								passName: r.pass_name,
								status: r.status,
								reason: r.reason ? r.reason.slice(0, 1000) : null,
								durationMs: r.duration_ms,
								evidenceCount: r.evidence_added.length,
								attempts: r.attempts,
							},
							update: {
								status: r.status,
								reason: r.reason ? r.reason.slice(0, 1000) : null,
								durationMs: r.duration_ms,
								evidenceCount: r.evidence_added.length,
								attempts: r.attempts,
							},
						}),
					),
				);
				const ok = enrichmentResults.filter((r) => r.status === "completed").length;
				const skipped = enrichmentResults.filter((r) => r.status === "skipped").length;
				const failed = enrichmentResults.filter((r) => r.status === "failed").length;
				console.log(
					`[audit-runner ${cycleId}] persisted ${enrichmentResults.length} pass rows ` +
					`(${ok} ok, ${skipped} skipped, ${failed} failed)`,
				);
			} catch (err) {
				console.warn(
					`[audit-runner ${cycleId}] failed to persist AuditCyclePass rows:`,
					err instanceof Error ? err.message : err,
				);
			}
		}

		// 6a-maintenance: three post-upsert steps (aging, stale transition,
		// statusCode=0 cleanup, orphan-marking) run atomically so the
		// inventory view never reflects a partially-aged state.
		try {
			const cycleDurationSec = Math.round((Date.now() - new Date(cycle.createdAt).getTime()) / 1000);
			const updatedUrls = (result.coverage_entries || [])
				.filter((e: any) => evIdx.statusByUrl.has(e.url))
				.map((e: any) => e.url);
			const orphanThresholdSec = 14 * 24 * 60 * 60;

			const ops: any[] = [];
			if (cycleDurationSec > 0) {
				ops.push(prisma.pageInventoryItem.updateMany({
					where: { environmentRef: env.id, normalizedUrl: { notIn: updatedUrls } },
					data: { freshnessAge: { increment: cycleDurationSec } },
				}));
				ops.push(prisma.pageInventoryItem.updateMany({
					where: {
						environmentRef: env.id,
						freshnessAge: { gt: 7 * 24 * 60 * 60 },
						freshnessState: "fresh",
					},
					data: { freshnessState: "stale" },
				}));
			}
			ops.push(prisma.pageInventoryItem.deleteMany({
				where: { environmentRef: env.id, statusCode: 0 },
			}));
			ops.push(prisma.pageInventoryItem.updateMany({
				where: {
					environmentRef: env.id,
					lastSeenCycleId: { not: cycleId },
					freshnessAge: { gt: orphanThresholdSec },
					removedAt: null,
				},
				data: { removedAt: new Date() },
			}));

			const results = await prisma.$transaction(ops);
			// Last two results are statusCode-0 cleanup + orphan-marking
			// counts (positions depend on whether aging ran). Pluck by tail.
			const orphanResult = results[results.length - 1] as { count: number } | undefined;
			const cleanedResult = results[results.length - 2] as { count: number } | undefined;
			if (cleanedResult?.count) {
				console.log(`[audit-runner ${cycleId}] cleaned ${cleanedResult.count} inventory rows with statusCode=0`);
			}
			if (orphanResult?.count) {
				console.log(`[audit-runner ${cycleId}] orphan-marked ${orphanResult.count} rows (not seen in >14d)`);
			}
		} catch (err) {
			console.warn(`[audit-runner ${cycleId}] inventory maintenance tx failed:`, err);
			await stampCycleError(cycleId, "inventory_maintenance", err);
		}

		// 6b. Persist SurfaceRelation records from crawled link graph.
		//
		// The link graph is current state, not a per-cycle log. Before the
		// 20260908 migration this table had no unique constraint, so the
		// skipDuplicates below deduped nothing and each cycle re-inserted
		// the whole graph — 1.08M rows for ~416 real edges on one site,
		// which also made the edge-score updateMany and the funnel-gap
		// findMany (both keyed on websiteRef alone) walk thousands of
		// stale copies of every edge.
		//
		// Now: insert the edges we have never seen, then stamp lastSeenAt
		// and the observing cycle on everything in this batch. Two
		// queries, and the row count tracks the site rather than time.
		if (result.surface_relations && result.surface_relations.length > 0) {
			const relDedup = new Set<string>();
			const batchData: Array<{
				websiteRef: string; edgeKey: string; sourceUrl: string; targetUrl: string;
				relationType: string; sourceHost: string; targetHost: string;
				isSameDomain: boolean; confidence: number; cycleRef: string; metadata: string;
			}> = [];
			for (const rel of result.surface_relations) {
				const key = `${rel.sourceUrl}|${rel.targetUrl}|${rel.relationType}`;
				if (relDedup.has(key)) continue;
				relDedup.add(key);
				batchData.push({
					websiteRef: website.id,
					// Hashed rather than a unique on the URL columns directly:
					// two long URLs plus the type can exceed Postgres' btree
					// index row limit and would reject inserts on real sites.
					edgeKey: createHash("sha256").update(key).digest("hex"),
					sourceUrl: rel.sourceUrl,
					targetUrl: rel.targetUrl,
					relationType: rel.relationType,
					sourceHost: rel.sourceHost,
					targetHost: rel.targetHost,
					isSameDomain: rel.isSameDomain,
					confidence: 1.0,
					cycleRef: cycleId,
					metadata: JSON.stringify({ linkText: rel.linkText ?? null, position: rel.position ?? 'unknown' }),
				});
			}
			try {
				const seenNow = new Date();
				const result2 = await prisma.surfaceRelation.createMany({ data: batchData, skipDuplicates: true });
				// Chunked so the `in` list stays a reasonable query size on
				// sites with large graphs.
				const edgeKeys = batchData.map((d) => d.edgeKey);
				let stamped = 0;
				for (let i = 0; i < edgeKeys.length; i += 500) {
					const chunk = edgeKeys.slice(i, i + 500);
					const r = await prisma.surfaceRelation.updateMany({
						where: { websiteRef: website.id, edgeKey: { in: chunk } },
						data: { lastSeenAt: seenNow, cycleRef: cycleId },
					});
					stamped += r.count;
				}
				console.log(`[audit-runner ${cycleId}] surface relations: ${result2.count} new, ${stamped} seen (from ${batchData.length} deduped, ${result.surface_relations.length} raw)`);
			} catch (err) {
				// Wave 18m — kept non-fatal (link graph is supporting
				// metadata, not load-bearing), but stamp a partial-write
				// signal on the cycle so the dashboard can flag missing
				// funnel-bottleneck data instead of pretending it's complete.
				console.error(`[audit-runner ${cycleId}] surface relation batch error (link graph degraded, audit continues):`, err);
				await stampCycleError(cycleId, "surface_relations_partial", err);
			}
		}

		// 6c. Multi-signal page classification (User Journey Intelligence Layer).
		// Uses evidence from the pipeline to classify pages more accurately
		// than pathname regex alone. Writes classifiedPageType + confidence
		// to PageInventoryItem for journey map + engine consumption.
		let classifiedPageMap = new Map<string, string>();
		try {
			// Build page context from evidence
			const pageContexts: PageForClassification[] = [];
			const pageContentByUrl = new Map<string, { title: string | null; h1: string | null; metaDescription: string | null; hasForms: boolean; formCount: number; bodyWordCount: number }>();

			for (const ev of result.evidence) {
				if (ev.evidence_type === 'page_content') {
					const p = ev.payload as any;
					if (p?.url) {
						pageContentByUrl.set(p.url, {
							title: p.title || null,
							h1: p.h1 || null,
							metaDescription: p.meta_description || null,
							hasForms: p.has_forms ?? false,
							formCount: p.form_count ?? 0,
							bodyWordCount: p.body_word_count ?? 0,
						});
					}
				}
			}

			// Build classification input for each page in inventory
			for (const entry of result.coverage_entries || []) {
				if (!entry.validated) continue;
				const url = entry.url;
				const path = safePathname(url);
				const content = pageContentByUrl.get(url);
				const { pageType } = inferPageType(path);

				pageContexts.push({
					url,
					path,
					title: content?.title ?? null,
					h1: content?.h1 ?? null,
					metaDescription: content?.metaDescription ?? null,
					hasForms: content?.hasForms ?? false,
					formCount: content?.formCount ?? 0,
					bodyWordCount: content?.bodyWordCount ?? 0,
					existingPageType: pageType,
				});
			}

			// Resolve business model (prefer explicitly loaded profile over navigation)
			const businessModel = businessProfileForPipeline?.businessModel
				|| result.classification?.primary_model
				|| null;

			// Run multi-signal classification
			const classifications = classifyPages(pageContexts, result.evidence, businessModel);

			// Persist classifications (batched to avoid N+1)
			const classificationOps = [...classifications].map(([url, classification]) =>
				prisma.pageInventoryItem.updateMany({
					where: { environmentRef: env.id, normalizedUrl: url },
					data: {
						classifiedPageType: classification.classifiedPageType,
						classificationConfidence: classification.classificationConfidence,
						classificationSignals: JSON.stringify(classification.classificationSignals),
					},
				})
			);
			// Execute in chunks of 50 to avoid overwhelming connection pool.
			// Track rejections explicitly so partial failures are visible
			// instead of silently dropping rows. If more than half the
			// chunks fail, stamp the cycle so heal/admin debugging can see
			// where it broke instead of just "cycle marked complete with
			// fewer-classifications-than-expected".
			let classifiedCount = 0;
			let rejectedCount = 0;
			let firstRejection: unknown = null;
			for (let i = 0; i < classificationOps.length; i += 50) {
				const chunk = classificationOps.slice(i, i + 50);
				const results = await Promise.allSettled(chunk);
				for (const r of results) {
					if (r.status === 'fulfilled') {
						classifiedCount++;
					} else {
						rejectedCount++;
						if (firstRejection === null) firstRejection = r.reason;
					}
				}
			}

			if (rejectedCount > 0) {
				console.warn(`[audit-runner ${cycleId}] classification: ${rejectedCount} rows rejected (first reason: ${firstRejection instanceof Error ? firstRejection.message : String(firstRejection)})`);
				// Systemic failure (>50% rejected) deserves a stamped
				// cycle error — looks like a schema/connection issue
				// rather than a one-off row problem.
				if (classificationOps.length > 0 && rejectedCount * 2 > classificationOps.length) {
					await stampCycleError(cycleId, "classification_persist", firstRejection ?? new Error(`${rejectedCount} classification rows rejected`));
				}
			}
			console.log(`[audit-runner ${cycleId}] page classification: ${classifiedCount} pages classified, ${rejectedCount} rejected (business_model=${businessModel || 'inferred'})`);

			// Build URL→pageType map for funnel-moment inference engine
			for (const [url, cls] of classifications) {
				classifiedPageMap.set(url, cls.classifiedPageType);
			}

			// 6d. Resolve and persist funnel model.
			const classifiedTypes = new Set(
				[...classifications.values()].map(c => c.classifiedPageType)
			);
			const funnelModel = resolveFunnelModel(businessModel, result.classification?.primary_model, classifiedTypes as any);

			await prisma.funnelModel.upsert({
				where: { environmentRef: env.id },
				create: {
					environmentRef: env.id,
					modelType: funnelModel.modelType,
					stageDefinitions: serializeStageDefinitions(funnelModel.stages),
					isAutoDetected: true,
				},
				update: {
					modelType: funnelModel.modelType,
					stageDefinitions: serializeStageDefinitions(funnelModel.stages),
					isAutoDetected: true,
				},
			});

			console.log(`[audit-runner ${cycleId}] funnel model: ${funnelModel.modelType} (${funnelModel.stages.length} stages)`);

			// 6e. Score edges for link intent classification.
			if (result.surface_relations && result.surface_relations.length > 0) {
				const relationsForScoring: SurfaceRelationForScoring[] = result.surface_relations.map(rel => ({
					sourceUrl: rel.sourceUrl,
					targetUrl: rel.targetUrl,
					relationType: rel.relationType,
					linkText: rel.linkText ?? null,
					position: (rel.position as any) ?? undefined,
					targetPageType: classifications.get(rel.targetUrl)?.classifiedPageType ?? null,
				}));

				// Use distinct source URLs as denominator (not pageContexts which only counts validated entries)
				const totalSourcePages = new Set(result.surface_relations.map(r => r.sourceUrl)).size;
				const edgeScores = scoreEdges(relationsForScoring, Math.max(totalSourcePages, 1));

				// Update SurfaceRelation metadata with scores (batched)
				const scoreOps = [...edgeScores]
					.filter(([, score]) => score.linkWeight >= 0.1)
					.map(([key, score]) => {
						const [sourceUrl, targetUrl] = key.split('|');
						return prisma.surfaceRelation.updateMany({
							where: { websiteRef: website.id, sourceUrl, targetUrl },
							data: { metadata: JSON.stringify(score) },
						});
					});
				let scoredCount = 0;
				let scoreRejected = 0;
				let firstScoreRejection: unknown = null;
				for (let i = 0; i < scoreOps.length; i += 50) {
					const chunk = scoreOps.slice(i, i + 50);
					const results = await Promise.allSettled(chunk);
					for (const r of results) {
						if (r.status === 'fulfilled') scoredCount++;
						else {
							scoreRejected++;
							if (firstScoreRejection === null) firstScoreRejection = r.reason;
						}
					}
				}
				if (scoreRejected > 0) {
					console.warn(`[audit-runner ${cycleId}] edge scoring: ${scoreRejected} rows rejected (first reason: ${firstScoreRejection instanceof Error ? firstScoreRejection.message : String(firstScoreRejection)})`);
					if (scoreOps.length > 0 && scoreRejected * 2 > scoreOps.length) {
						await stampCycleError(cycleId, "edge_score_persist", firstScoreRejection ?? new Error(`${scoreRejected} edge score rows rejected`));
					}
				}
				console.log(`[audit-runner ${cycleId}] edge scoring: ${scoredCount} edges scored, ${scoreRejected} rejected`);
			}
		} catch (err) {
			// The classification block crashed BEFORE the chunked persist
			// loop finished — stamp the cycle so partial state is visible.
			// Still "non-fatal" in the sense that we continue with engine
			// + findings, but the lastError lets ops see what failed.
			console.error(`[audit-runner ${cycleId}] classification/funnel error (non-fatal but stamped):`, err);
			await stampCycleError(cycleId, "classification_funnel", err);
		}

		// 6f. Compute funnel-gap inferences (structural journey analysis).
		// Runs after classification + edge scoring so it has all the data.
		let funnelGapInferences: import("../../packages/inference/funnel-gap-inference").FunnelGapInput extends never ? never : ReturnType<typeof computeFunnelGapInferences> = { signals: [], inferences: [] };
		try {
			const funnelModelForGap = await prisma.funnelModel.findUnique({ where: { environmentRef: env.id } });
			if (funnelModelForGap) {
				const stages = JSON.parse(funnelModelForGap.stageDefinitions);
				const classifiedPages = await prisma.pageInventoryItem.findMany({
					where: { environmentRef: env.id, classifiedPageType: { not: null } },
					select: { normalizedUrl: true, path: true, classifiedPageType: true, title: true },
				});
				const scoredRelations = await prisma.surfaceRelation.findMany({
					where: { websiteRef: website.id },
					select: { sourceUrl: true, targetUrl: true, metadata: true },
				});

				const gapInput: FunnelGapInput = {
					pages: classifiedPages.map(p => ({
						url: p.normalizedUrl,
						path: p.path,
						classifiedPageType: p.classifiedPageType!,
						title: p.title,
					})),
					relations: scoredRelations.map(r => {
						let weight = 0.5;
						let intent = 'body_contextual';
						try {
							const meta = typeof r.metadata === 'string' ? JSON.parse(r.metadata) : r.metadata;
							if (meta?.linkWeight != null) weight = meta.linkWeight;
							if (meta?.linkIntent) intent = meta.linkIntent;
						} catch {}
						return { sourceUrl: r.sourceUrl, targetUrl: r.targetUrl, linkWeight: weight, linkIntent: intent };
					}),
					stages,
					modelType: funnelModelForGap.modelType,
					scoping: {
						workspace_ref: `org:${cycle.organizationId}`,
						environment_ref: env.id,
						subject_ref: `website:${website.id}`,
						path_scope: null,
					},
					cycleRef: cycleId,
				};

				funnelGapInferences = computeFunnelGapInferences(gapInput);
				console.log(`[audit-runner ${cycleId}] funnel-gap findings: ${funnelGapInferences.inferences.length}`);
			}
		} catch (err) {
			console.error(`[audit-runner ${cycleId}] funnel-gap inference error (non-fatal):`, err);
		}

		// 6f-2. Form Flow inference (Fase A — static). Builds the form
		// graph from Form evidence + form_action relations and surfaces
		// multi-step checkout friction, external handoffs, and field
		// overload findings. Fase B (dynamic submission via Playwright)
		// is documented in docs/FORM_FLOW_PHASE_B.md.
		let formFlowInferences: { signals: any[]; inferences: any[] } = { signals: [], inferences: [] };
		try {
			const formEvidencePayloads = (result.evidence || [])
				.filter((e: any) => e.evidence_type === 'form')
				.map((e: any) => {
					const p = typeof e.payload === 'string' ? JSON.parse(e.payload) : e.payload;
					return {
						page_url: p?.page_url ?? '',
						action: p?.action ?? '',
						method: p?.method ?? 'get',
						target_host: p?.target_host ?? null,
						is_external: !!p?.is_external,
						field_names: Array.isArray(p?.field_names) ? p.field_names : [],
						has_payment_fields: !!p?.has_payment_fields,
					};
				})
				.filter((f: any) => f.page_url);

			if (formEvidencePayloads.length > 0) {
				const formActionRelations = (result.surface_relations || [])
					.filter((r: any) => r.relationType === 'form_action')
					.map((r: any) => ({
						sourceUrl: r.sourceUrl,
						targetUrl: r.targetUrl,
						sourceHost: r.sourceHost,
						targetHost: r.targetHost,
						isSameDomain: r.isSameDomain,
					}));

				const ctaRelations = (result.surface_relations || [])
					.filter((r: any) => r.relationType === 'anchor' && r.isSameDomain)
					.map((r: any) => ({ sourceUrl: r.sourceUrl, targetUrl: r.targetUrl }));

				const pagesForFlow = await prisma.pageInventoryItem.findMany({
					where: { environmentRef: env.id, removedAt: null },
					select: { normalizedUrl: true, path: true, classifiedPageType: true },
				});

				const flowInput: FormFlowInput = {
					formEvidence: formEvidencePayloads,
					formActionRelations,
					ctaRelations,
					pages: pagesForFlow.map(p => ({
						url: p.normalizedUrl,
						path: p.path,
						classifiedPageType: p.classifiedPageType,
					})),
					rootDomain: domain,
					scoping: {
						workspace_ref: `org:${cycle.organizationId}`,
						environment_ref: env.id,
						subject_ref: `website:${website.id}`,
						path_scope: null,
					},
					cycleRef: cycleId,
				};

				formFlowInferences = computeFormFlowInferences(flowInput);
				console.log(`[audit-runner ${cycleId}] form-flow findings: ${formFlowInferences.inferences.length}`);
			}
		} catch (err) {
			console.error(`[audit-runner ${cycleId}] form-flow inference error (non-fatal):`, err);
		}

		// 7. Run the engine + project findings + persist snapshot & findings.
		// This is the part that makes change detection actually work and
		// what populates the real `finding_count` per surface in /api/inventory.
		//
		// Order:
		//   a. Load the previous snapshot for this workspace+env (if any)
		//   b. Run recomputeAll() with previous_snapshot → engine produces
		//      change_report when there's a previous to compare against
		//   c. projectAll() turns the engine output into FindingProjections
		//      (each carries change_class derived from change_report)
		//   d. Save the new snapshot to PrismaSnapshotStore so the NEXT
		//      cycle can see it as previous
		//   e. Save findings to PrismaFindingStore so the inventory + cold
		//      start path can read them without recomputing
		//   f. Prune old snapshots beyond retention cap
		//
		// Per-step failures are caught individually so a single store
		// hiccup can't fail the whole cycle (audit results in DB are
		// still useful even if the projection cache is stale).
		// persistenceInProgress distinguishes "transactional completion
		// failed — fatal" from "prep step threw — non-fatal" inside the
		// shared catch. cycleMarkedComplete tracks whether the transaction
		// already landed the completion so the fallback mark-complete
		// below doesn't double-update.
		let persistenceInProgress = false;
		let cycleMarkedComplete = false;
		let projectionsForNotifications: any[] = [];
		let changeReportForNotifications: any = null;
		try {
			const workspaceRef = `workspace:${cycle.organizationId}`;
			const environmentRef = `environment:${env.id}`;
			const cycleRefStr = `audit_cycle:${cycleId}`;

			const snapshotStore = new PrismaSnapshotStore(prisma);
			const findingStore = new PrismaFindingStore(prisma);

			// (a) Previous snapshot
			let previousSnapshot = null;
			try {
				const prev = await snapshotStore.asyncGetLatest(workspaceRef, environmentRef);
				previousSnapshot = prev?.snapshot ?? null;
			} catch (err) {
				console.warn(`[audit-runner ${cycleId}] previous snapshot lookup failed (treating as first cycle):`, err);
			}

			// Reuse the BusinessProfile we already loaded for the pipeline
			// inputs above — same data, no second roundtrip.
			const businessProfile = businessProfileForPipeline;

			// Engine translations (locale-aware finding titles, root cause titles, etc.)
			// Resolve org locale for engine translations.
			// Single source of truth: Organization.locale > owner User.locale > English.
			let translations;
			try {
				const orgLocale = (cycle.organization as any).locale;
				if (orgLocale) {
					translations = loadEngineTranslationsForLocale(orgLocale);
				} else {
					// Fallback: owner's locale (legacy path for orgs without locale set)
					const owner = await prisma.user.findUnique({
						where: { id: cycle.organization.ownerId },
						select: { locale: true },
					});
					translations = loadEngineTranslationsForLocale(owner?.locale);
				}
			} catch {
				translations = undefined;
			}

			// Wave 0.3: Process behavioral pixel events for this env and
			// append the resulting BehavioralSessionPayload as evidence so
			// the engine sees it in the same recompute pass. Returns an
			// empty result when there are no events in the 30-day window —
			// the engine handles the empty case gracefully (behavioral
			// inferences gated by session_count >= 20 in eligibility.ts).
			try {
				const behavioral = await processBehavioralEventsForEnv(
					env.id,
					{
						workspace_ref: workspaceRef,
						environment_ref: environmentRef,
						subject_ref: `website:${website.id}`,
						path_scope: null,
					},
					cycleRefStr,
					// Wave 5 Fase 3 — scope the behavioral window to the
					// current cycle mode (hot=1h, warm=24h, cold=30d).
					modeConfig.behavioralWindowHours,
				);
				if (behavioral.evidence.length > 0) {
					result.evidence.push(...behavioral.evidence);
					// Also persist to PrismaEvidenceStore so the cold-start
					// rehydration path (ensureContext → loadLatestCycle) sees
					// behavioral evidence after a server restart. The earlier
					// addMany() at step 5 ran before this evidence existed.
					//
					// Wave 18m — fatal, mirroring the Wave H change for the
					// initial Evidence persist at line ~456. Pre-fix the
					// try/catch swallowed addMany errors with the misleading
					// note "in-cycle still works" — the in-MEMORY processing
					// runs, but the cold-start path reads from DB, so a
					// failure here silently dropped 30 days of behavioral
					// evidence (sessions, attribution, device classification)
					// from every server restart that followed. Loud failure
					// → cycle marks failed → heal cron retries.
					{
						const evidenceStore = new PrismaEvidenceStore(prisma);
						await evidenceStore.addMany(behavioral.evidence);
					}
					console.log(
						`[audit-runner ${cycleId}] behavioral evidence added (sessions=${behavioral.sessionCount}, events=${behavioral.eventCount})`,
					);
				}
			} catch (err) {
				console.warn(`[audit-runner ${cycleId}] behavioral processing failed:`, err);
				// Non-fatal — the cycle still produces non-behavioral findings.
			}

			// Wave 0.4: Load integration connections for this environment
			// and fetch Shopify data if a connected Shopify integration
			// exists. The snapshot is passed to recomputeAll() so the
			// engine can factor real commerce data into its analysis.
			const integrationSnapshots: IntegrationSnapshot[] = [];
			try {
				const integrationConnections = await prisma.integrationConnection.findMany({
					where: { environmentId: env.id, status: 'connected' },
				});

				const shopifyConn = integrationConnections.find(c => c.provider === 'shopify');
				if (shopifyConn) {
					try {
						const config = decryptConfig(shopifyConn.config);
						// Normalize store_url → bare domain for the Shopify client
						// (user input may include protocol, e.g. "https://example.myshopify.com")
						const shopDomain = (config.store_url || '')
							.replace(/^https?:\/\//, '')
							.replace(/\/+$/, '');
						// Extract crawled page paths for promoted product cross-reference
						const crawledPaths = (result.coverage_entries || []).map((e: any) => {
							try { return new URL(e.url).pathname; } catch { return e.url; }
						});
						const pollResult = await pollShopifyData({
							shop_domain: shopDomain,
							access_token: config.access_token,
							api_key: config.api_key || '',
							api_secret: config.api_secret || '',
						}, {}, crawledPaths);

						if (pollResult.metrics.length > 0) {
							const snapshot: IntegrationSnapshot<'shopify'> = {
								provider: 'shopify',
								fetched_at: new Date().toISOString(),
								window: '30d',
								data: mapShopifyPollResult(pollResult),
							};
							integrationSnapshots.push(snapshot);
						}

						// Update last synced timestamp
						await prisma.integrationConnection.update({
							where: { id: shopifyConn.id },
							data: { lastSyncedAt: new Date(), status: 'connected', syncError: null },
						});

						console.log(
							`[audit-runner ${cycleId}] Shopify integration synced (orders=${pollResult.orders_fetched}, basis=${pollResult.basis_type})`,
						);
					} catch (err) {
						// Non-fatal: log error but don't block the audit
						console.warn(`[audit-runner ${cycleId}] Shopify integration sync failed:`, err);
						await prisma.integrationConnection.update({
							where: { id: shopifyConn.id },
							data: { syncError: err instanceof Error ? err.message : 'Unknown error' },
						}).catch((secondaryErr) => {
							// Wave 18m — log the secondary failure instead of
							// swallowing it. If syncError can't even be stamped
							// on the connection row, the admin dashboard shows
							// no signal of the original integration failure;
							// at least surface the secondary write failure in
							// Railway logs so ops can correlate.
							console.error(`[audit-runner ${cycleId}] failed to stamp syncError on integration connection:`, secondaryErr);
						});
					}
				}

					// Wave 0.5: Nuvemshop integration (same pattern as Shopify)
					const nuvemshopConn = integrationConnections.find(c => c.provider === 'nuvemshop');
					if (nuvemshopConn) {
						try {
							const config = decryptConfig(nuvemshopConn.config);
							const nuvemshopPollResult = await pollNuvemshopData({
								store_id: config.store_id || '',
								access_token: config.access_token,
							});

							if (nuvemshopPollResult.metrics.length > 0) {
								const snapshot: IntegrationSnapshot<'nuvemshop'> = {
									provider: 'nuvemshop',
									fetched_at: new Date().toISOString(),
									window: '30d',
									data: mapNuvemshopPollResult(nuvemshopPollResult),
								};
								integrationSnapshots.push(snapshot);
							}

							await prisma.integrationConnection.update({
								where: { id: nuvemshopConn.id },
								data: { lastSyncedAt: new Date(), status: 'connected', syncError: null },
							});

							console.log(
								`[audit-runner ${cycleId}] Nuvemshop integration synced (orders=${nuvemshopPollResult.orders_fetched}, basis=${nuvemshopPollResult.basis_type})`,
							);
						} catch (err) {
							console.warn(`[audit-runner ${cycleId}] Nuvemshop integration sync failed:`, err);
							await prisma.integrationConnection.update({
								where: { id: nuvemshopConn.id },
								data: { syncError: err instanceof Error ? err.message : 'Unknown error' },
							}).catch((secondaryErr) => {
							// Wave 18m — log the secondary failure instead of
							// swallowing it. If syncError can't even be stamped
							// on the connection row, the admin dashboard shows
							// no signal of the original integration failure;
							// at least surface the secondary write failure in
							// Railway logs so ops can correlate.
							console.error(`[audit-runner ${cycleId}] failed to stamp syncError on integration connection:`, secondaryErr);
						});
						}
					}

					// Meta Ads integration — ad spend + creatives from Marketing API.
					// Poller returns MetaAdsSnapshotData directly; no adapter needed.
					const metaAdsConn = integrationConnections.find(c => c.provider === 'meta_ads');
					if (metaAdsConn) {
						try {
							const config = decryptConfig(metaAdsConn.config);
							const metaPollResult = await pollMetaAdsData({
								access_token: config.access_token,
								ad_account_id: config.ad_account_id,
								token_issued_at: config.token_issued_at ? Number(config.token_issued_at) : undefined,
								token_expires_in_sec: config.token_expires_in_sec ? Number(config.token_expires_in_sec) : undefined,
							});

							if (metaPollResult.errors.length === 0 || metaPollResult.data.ad_spend_30d > 0) {
								integrationSnapshots.push({
									provider: 'meta_ads',
									fetched_at: new Date().toISOString(),
									window: '30d',
									data: metaPollResult.data,
								});
							}

							// If token was refreshed, update stored credentials with new token.
							if (metaPollResult.refreshed_token) {
								try {
									const updatedConfig = {
										...config,
										access_token: metaPollResult.refreshed_token.access_token,
										token_issued_at: String(metaPollResult.refreshed_token.token_issued_at),
										token_expires_in_sec: String(metaPollResult.refreshed_token.token_expires_in_sec),
									};
									const { encryptConfig } = await import("@/libs/integration-crypto");
									const reEncrypted = encryptConfig(updatedConfig);
									await prisma.integrationConnection.update({
										where: { id: metaAdsConn.id },
										data: { config: reEncrypted },
									});
									console.log(`[audit-runner ${cycleId}] Meta Ads token refreshed successfully`);
								} catch (refreshErr) {
									console.warn(`[audit-runner ${cycleId}] Meta Ads token refresh persist failed:`, refreshErr);
								}
							}

							// Filter out token_refresh_warning from error count for status determination
							const realErrors = metaPollResult.errors.filter(e => !e.startsWith("token_refresh_warning:"));
							const tokenExpiresAt = metaPollResult.refreshed_token
								? metaPollResult.refreshed_token.token_issued_at + metaPollResult.refreshed_token.token_expires_in_sec * 1000
								: (config.token_issued_at && config.token_expires_in_sec
									? Number(config.token_issued_at) + Number(config.token_expires_in_sec) * 1000
									: null);

							await prisma.integrationConnection.update({
								where: { id: metaAdsConn.id },
								data: {
									lastSyncedAt: new Date(),
									status: realErrors.length > 0 ? 'error' : 'connected',
									syncError: realErrors[0] ?? null,
									syncMetadata: JSON.stringify({
										ad_spend_30d: metaPollResult.data.ad_spend_30d,
										// ONDA 2.2 — the plan's ad ledger reads spend AND
										// platform-attributed revenue from here (the full
										// snapshot only lives in-memory during the cycle).
										attributed_revenue_30d: metaPollResult.data.attributed_revenue_30d ?? null,
										currency: metaPollResult.data.currency,
										creative_count: metaPollResult.data.creatives.length,
										synced_at: new Date().toISOString(),
										...(tokenExpiresAt ? { token_expires_at: tokenExpiresAt } : {}),
									}),
								},
							});

							console.log(
								`[audit-runner ${cycleId}] Meta Ads integration synced (spend_30d=${metaPollResult.data.ad_spend_30d} ${metaPollResult.data.currency}, creatives=${metaPollResult.data.creatives.length}, errors=${metaPollResult.errors.length})`,
							);
						} catch (err) {
							console.warn(`[audit-runner ${cycleId}] Meta Ads integration sync failed:`, err);
							await prisma.integrationConnection.update({
								where: { id: metaAdsConn.id },
								data: { syncError: err instanceof Error ? err.message : 'Unknown error' },
							}).catch((secondaryErr) => {
							// Wave 18m — log the secondary failure instead of
							// swallowing it. If syncError can't even be stamped
							// on the connection row, the admin dashboard shows
							// no signal of the original integration failure;
							// at least surface the secondary write failure in
							// Railway logs so ops can correlate.
							console.error(`[audit-runner ${cycleId}] failed to stamp syncError on integration connection:`, secondaryErr);
						});
						}
					}

					// Google Ads integration — spend + campaigns + RSA creative text.
					const googleAdsConn = integrationConnections.find(c => c.provider === 'google_ads');
					if (googleAdsConn) {
						try {
							const config = decryptConfig(googleAdsConn.config);
							const googlePollResult = await pollGoogleAdsData({
								developer_token: config.developer_token,
								client_id: config.client_id,
								client_secret: config.client_secret,
								refresh_token: config.refresh_token,
								customer_id: config.customer_id,
								login_customer_id: config.login_customer_id || undefined,
							});

							if (googlePollResult.errors.length === 0 || googlePollResult.data.ad_spend_30d > 0) {
								integrationSnapshots.push({
									provider: 'google_ads',
									fetched_at: new Date().toISOString(),
									window: '30d',
									data: googlePollResult.data,
								});
							}

							// If refresh token was revoked, mark disconnected instead of error
							const connectionStatus = googlePollResult.token_revoked
								? 'disconnected'
								: googlePollResult.errors.length > 0
									? 'error'
									: 'connected';

							await prisma.integrationConnection.update({
								where: { id: googleAdsConn.id },
								data: {
									lastSyncedAt: new Date(),
									status: connectionStatus,
									syncError: googlePollResult.errors[0] ?? null,
									syncMetadata: JSON.stringify({
										ad_spend_30d: googlePollResult.data.ad_spend_30d,
										// ONDA 2.2 — see meta_ads note above.
										attributed_revenue_30d: googlePollResult.data.attributed_revenue_30d ?? null,
										currency: googlePollResult.data.currency,
										campaign_count: googlePollResult.data.campaigns.length,
										synced_at: new Date().toISOString(),
										...(googlePollResult.token_revoked ? { token_revoked: true } : {}),
									}),
								},
							});

							if (googlePollResult.token_revoked) {
								console.warn(
									`[audit-runner ${cycleId}] Google Ads refresh token revoked — connection marked disconnected`,
								);
							} else {
								console.log(
									`[audit-runner ${cycleId}] Google Ads integration synced (spend_30d=${googlePollResult.data.ad_spend_30d} ${googlePollResult.data.currency}, campaigns=${googlePollResult.data.campaigns.length}, errors=${googlePollResult.errors.length})`,
								);
							}
						} catch (err) {
							console.warn(`[audit-runner ${cycleId}] Google Ads integration sync failed:`, err);
							await prisma.integrationConnection.update({
								where: { id: googleAdsConn.id },
								data: { syncError: err instanceof Error ? err.message : 'Unknown error' },
							}).catch((secondaryErr) => {
							// Wave 18m — log the secondary failure instead of
							// swallowing it. If syncError can't even be stamped
							// on the connection row, the admin dashboard shows
							// no signal of the original integration failure;
							// at least surface the secondary write failure in
							// Railway logs so ops can correlate.
							console.error(`[audit-runner ${cycleId}] failed to stamp syncError on integration connection:`, secondaryErr);
						});
						}
					}

					// Stripe integration — revenue, MRR, churn, disputes, refunds.
					const stripeConn = integrationConnections.find(c => c.provider === 'stripe' && c.status === 'connected');
					if (stripeConn) {
						try {
							const config = decryptConfig(stripeConn.config);
							const stripePollResult = await pollStripeData({
								access_token: config.access_token,
								stripe_user_id: config.stripe_user_id,
							});

							if (stripePollResult.errors.length === 0) {
								integrationSnapshots.push({
									provider: 'stripe',
									fetched_at: new Date().toISOString(),
									window: '30d',
									data: stripePollResult.data,
								});
							}

							await prisma.integrationConnection.update({
								where: { id: stripeConn.id },
								data: {
									lastSyncedAt: new Date(),
									status: stripePollResult.errors.length > 0 ? 'error' : 'connected',
									syncError: stripePollResult.errors[0] ?? null,
									syncMetadata: JSON.stringify({
										mrr: stripePollResult.data.mrr,
										dispute_rate: stripePollResult.data.dispute_rate,
										charge_count: stripePollResult.data.revenue.charge_count,
										synced_at: new Date().toISOString(),
									}),
								},
							});

							console.log(
								`[audit-runner ${cycleId}] Stripe integration synced (revenue=${stripePollResult.data.revenue.total} ${stripePollResult.data.revenue.currency}, mrr=${stripePollResult.data.mrr}, disputes=${stripePollResult.data.dispute_rate}, errors=${stripePollResult.errors.length})`,
							);
						} catch (err) {
							console.warn(`[audit-runner ${cycleId}] Stripe integration sync failed:`, err);
							await prisma.integrationConnection.update({
								where: { id: stripeConn.id },
								data: { syncError: err instanceof Error ? err.message : 'Unknown error' },
							}).catch((secondaryErr) => {
							// Wave 18m — log the secondary failure instead of
							// swallowing it. If syncError can't even be stamped
							// on the connection row, the admin dashboard shows
							// no signal of the original integration failure;
							// at least surface the secondary write failure in
							// Railway logs so ops can correlate.
							console.error(`[audit-runner ${cycleId}] failed to stamp syncError on integration connection:`, secondaryErr);
						});
						}
					}
				} catch (err) {
					console.warn(`[audit-runner ${cycleId}] integration connections lookup failed:`, err);
					// Non-fatal — the cycle still works without integration data.
				}

			// (b-pre) Wave 3.9 C-E: Ad-LP message-match analysis (LLM enrichment)
			// Only on cold (full) cycles — hot/warm skip the LLM cost.
			if (cycleMode === 'cold' && integrationSnapshots.length > 0) {
				try {
					const adMatchEvidence = await analyzeAdMessageMatch(
						integrationSnapshots,
						result.evidence,
						{
							workspace_ref: workspaceRef,
							environment_ref: environmentRef,
							subject_ref: `website:${website.id}`,
							path_scope: null,
						},
						cycleRefStr,
					);
					if (adMatchEvidence.length > 0) {
						result.evidence.push(...adMatchEvidence);
						console.log(
							`[audit-runner ${cycleId}] ad-LP message match: ${adMatchEvidence.length} pairs analyzed`,
						);
					}
				} catch (err) {
					console.warn(`[audit-runner ${cycleId}] ad-LP message match failed:`, err);
					// Non-fatal — the cycle still produces all other findings.
				}
			}

			// (b-static) Run static checks for supplementary signals
			let staticCheckSignals: import("../../packages/domain").Signal[] = [];
			try {
				const { runStaticChecks } = await import("../../workers/ingestion/stages/static-checks");
				staticCheckSignals = await runStaticChecks({
					evidence: result.evidence,
					rootDomain: domain,
					scoping: {
						workspace_ref: workspaceRef,
						environment_ref: environmentRef,
						subject_ref: `website:${website.id}`,
						path_scope: null,
					},
					cycle_ref: `audit_cycle:${cycleId}`,
				});
				console.log(`[audit-runner ${cycleId}] static checks: ${staticCheckSignals.length} signals`);
			} catch (err) {
				console.warn(`[audit-runner ${cycleId}] static checks failed (non-fatal):`, err);
			}

			// (b) Engine
			// Resolve currency: org.currency > derived from org.locale > USD
			let resolvedCurrency = 'USD';
			try {
				const orgCurrency = (cycle.organization as any).currency;
				if (orgCurrency) {
					resolvedCurrency = orgCurrency;
				} else {
					const orgLocale = (cycle.organization as any).locale;
					resolvedCurrency = currencyFromLocale(orgLocale);
				}
			} catch {
				// Fallback to USD on any resolution error
			}

			// Build funnel stage multipliers from classified pages.
			// Deeper funnel stages get higher multipliers.
			const STAGE_MULTIPLIERS: Record<number, number> = {
				0: 1.0,  // awareness (homepage/landing)
				1: 1.3,  // consideration (features/category)
				2: 1.8,  // evaluation/decision (pricing/demo)
				3: 2.5,  // conversion (checkout/signup/cart)
				4: 1.2,  // activation/retention (onboarding/account)
			};

			let funnelMultipliers: import("../../packages/impact").FunnelStageMultipliers | undefined;
			try {
				const funnelModelForEngine = await prisma.funnelModel.findUnique({ where: { environmentRef: env.id } });
				if (funnelModelForEngine) {
					const stages = JSON.parse(funnelModelForEngine.stageDefinitions) as Array<{ order: number; pageTypes: string[] }>;
					const classifiedPages = await prisma.pageInventoryItem.findMany({
						where: { environmentRef: env.id, classifiedPageType: { not: null } },
						select: { path: true, normalizedUrl: true, classifiedPageType: true },
					});

					const byPath = new Map<string, number>();
					for (const page of classifiedPages) {
						const stage = stages.find(s => s.pageTypes.includes(page.classifiedPageType!));
						if (stage) {
							const mult = STAGE_MULTIPLIERS[stage.order] ?? 1.0;
							byPath.set(page.path, mult);
							byPath.set(page.normalizedUrl, mult);
							// Also index by pathname portion of URL for signal_ref matching
							try { byPath.set(new URL(page.normalizedUrl).pathname, mult); } catch {}
						}
					}
					if (byPath.size > 0) {
						funnelMultipliers = { byPath, default: 1.0 };
					}
				}
			} catch {
				// Non-fatal — proceed without funnel multipliers
			}

			// Wave 18g — load the previous cycle's findings BEFORE the
			// engine runs, so projectAll (inside runEngine) can compute
			// real inference-level change_class (new_issue / regression /
			// improvement / stable_risk) by comparing inferenceKey sets.
			// Pre-fix every Finding row had changeClass=null because the
			// decision-level change_report didn't share inferenceKey
			// granularity with FindingProjection — the dashboard's
			// "O que mudou" + Cycle Delta widgets were silently empty.
			let previousFindings: import("../../packages/projections").FindingProjection[] = [];
			try {
				const findingStorePrev = new PrismaFindingStore(prisma);
				const prev = await findingStorePrev.loadLatestForEnvironment(env.id);
				previousFindings = prev?.findings ?? [];
			} catch (err) {
				console.warn(`[audit-runner ${cycleId}] failed to load prev findings for change-class:`, err);
			}

			// Wave 22.5 Tier 3 — load the env's declared Surface rows and
			// build a resolver to pass into the engine. Falls back to the
			// hardcoded URL-substring heuristic when an env hasn't yet
			// been seeded with surfaces (one-off legacy case; the
			// migration seeds the catch-all surface for every existing
			// env).
			let surfaceResolver: import("../../packages/domain").InferenceSurfaceResolver | undefined;
			let surfaceDeclarations:
				| ReadonlyArray<{
					id: string;
					kind: string;
					urlPattern: string;
					label: string;
					authRequired: boolean;
					displayOrder: number;
				}>
				| undefined;
			try {
				const declared = await prisma.surface.findMany({
					where: { environmentId: env.id },
					select: {
						id: true,
						kind: true,
						urlPattern: true,
						label: true,
						authRequired: true,
						displayOrder: true,
					},
				});
				if (declared.length > 0) {
					const { buildSurfaceResolver } = await import("../../packages/surfaces");
					surfaceResolver = buildSurfaceResolver(declared);
					// Phase 4 follow-up — carry the raw declarations so the
					// recompute worker-thread path can rebuild the resolver
					// after structured-clone strips the function-bearing
					// surface_resolver. In-process path ignores this field.
					surfaceDeclarations = declared;
				}
			} catch (err) {
				console.warn(
					`[audit-runner ${cycleId}] failed to load Surface declarations — falling back to URL heuristic:`,
					err instanceof Error ? err.message : err,
				);
			}

			// Wire 0 — load active suppression rules scoped to this env or
			// its parent workspace. The recompute applies them in Phase 26
			// (packages/workspace/recompute.ts:1013-1044) reducing confidence
			// of matching decisions, never hiding them. Rules with passed
			// expiresAt or isActive=false are excluded at the query level so
			// the engine sees only what's currently in effect.
			let suppressionRules: import("../../packages/domain").SuppressionRule[] = [];
			try {
				const now = new Date();
				const rows = await prisma.suppressionRule.findMany({
					where: {
						scopeRef: { in: [workspaceRef, environmentRef] },
						isActive: true,
						OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
					},
				});
				suppressionRules = rows.map((r) => ({
					id: r.id,
					scope_ref: r.scopeRef,
					match_key: r.matchKey,
					reason: r.reason,
					created_by: r.createdBy,
					expires_at: r.expiresAt,
					review_policy: r.reviewPolicy as "manual" | "auto_expire" | "permanent",
					is_active: r.isActive,
					created_at: r.createdAt,
					updated_at: r.updatedAt,
				}));
				if (suppressionRules.length > 0) {
					console.log(
						`[audit-runner ${cycleId}] loaded ${suppressionRules.length} active suppression rule(s)`,
					);
				}
			} catch (err) {
				console.warn(
					`[audit-runner ${cycleId}] failed to load suppression rules — proceeding without:`,
					err instanceof Error ? err.message : err,
				);
			}

			const recomputeStartMs = Date.now();
			// Wave 20.7 — single entry point. runEngine wraps recompute +
			// projectAll; the audit-runner only knows about the engine
			// contract, not the internals. Worker-threads offloading is
			// preserved by injecting `recomputeWithPool` as the recompute
			// backend (RECOMPUTE_USE_WORKER_THREADS=1 still works).
			const engineOut = await runEngine({
				evidence: result.evidence,
				additional_signals: staticCheckSignals,
				// Wave 21.2 — targeted cycles pass their scope through so
				// runEngine filters projections to findings touching the
				// changed URL. Full/hot/warm/cold cycles fall through with
				// scope undefined → runEngine defaults to full_cycle.
				scope: targetedScope ?? undefined,
				// Wave 22.5 Tier 3 — env-specific Surface resolver. When
				// the env has declared surfaces (default = catch-all
				// public), URL-based classification consults them instead
				// of the substring heuristic. Undefined for envs without
				// surface rows (the heuristic is the fallback).
				surface_resolver: surfaceResolver,
				surface_declarations: surfaceDeclarations,
				scoping: {
					workspace_ref: workspaceRef,
					environment_ref: environmentRef,
					subject_ref: `website:${website.id}`,
					path_scope: null,
				},
				cycle_ref: cycleRefStr,
				root_domain: domain,
				landing_url: landingUrl,
				conversion_proximity: 3, // mid-funnel default (1=checkout, 5=homepage); <= 2 triggers severity escalation
				is_production: env.isProduction,
				onboarding_business_model: businessProfile?.businessModel ?? null,
				onboarding_conversion_model: businessProfile?.conversionModel ?? null,
				// PV.3 — reconciled perception (vertical + surfaces) for the
				// vertical-inference dispatch. Dynamic import keeps the engine
				// package boundary clean; getBusinessContext never throws.
				business_context: await import("../../packages/perception/business-context").then((m) => m.getBusinessContext(env.id)),
				// Wave 27 (2026-06-24) — env locale plumbing. Pairs with the
				// reconciled vertical above to look up the peer-prevalence
				// cohort (packages/signals/peer-prevalence.ts) that gates
				// "missing pattern" inferences for non-US/EU markets — e.g.
				// suppresses no_urgency_indicators on BR D2C where peer
				// cohort prevalence of countdowns is 11% (absence = norm).
				// Sourced from Organization.locale — same path used by the
				// translations + currency resolution above (search 'orgLocale').
				env_locale: ((cycle.organization as any).locale as string | null) ?? null,
				previous_snapshot: previousSnapshot,
				suppression_rules: suppressionRules.length > 0 ? suppressionRules : undefined,
				translations,
				integration_snapshots: integrationSnapshots.length > 0 ? integrationSnapshots : undefined,
				currency: resolvedCurrency,
				funnel_multipliers: funnelMultipliers,
				additional_inferences: (() => {
					const merged = [
						...(funnelGapInferences.inferences || []),
						...(formFlowInferences.inferences || []),
					];
					return merged.length > 0 ? merged : undefined;
				})(),
				classified_pages: classifiedPageMap.size > 0 ? classifiedPageMap : undefined,
				// Wave 20.3 — pass the classification staged-pipeline already
				// computed so recompute doesn't run the same computation
				// over the same evidence. result.classification is the
				// canonical one (computed in buildResult with full evidence).
				classification: result.classification,
				// Wave 20.7 wiring — keep the worker-pool offloading when
				// RECOMPUTE_USE_WORKER_THREADS=1 is set; fall back to in-
				// process recompute otherwise.
				recompute: recomputeWithPool,
				previousFindings,
				// Wave 22 Fase B — phase progress side-channel. The drainer
				// in recomputeAllAsync invokes this at every yield boundary.
				// We persist on AuditCycle so the dashboard SSE stream can
				// emit phase events without re-querying the engine. Errors
				// are swallowed inside the engine (the cycle must not crash
				// because a progress UPDATE failed).
				onPhase: async (phase, prevPhaseDurationMs) => {
					const now = new Date();
					try {
						// Append to history; cap at 12 entries to keep row size
						// bounded even on slow / re-tried cycles.
						const cur = await prisma.auditCycle.findUnique({
							where: { id: cycleId },
							select: { phaseHistory: true },
						});
						const history = Array.isArray(cur?.phaseHistory)
							? (cur!.phaseHistory as Array<{ phase: string; at: string; durationMs: number }>)
							: [];
						const nextHistory = [
							...history,
							{ phase, at: now.toISOString(), durationMs: prevPhaseDurationMs },
						].slice(-12);
						await prisma.auditCycle.update({
							where: { id: cycleId },
							data: {
								currentPhase: phase,
								phaseUpdatedAt: now,
								phaseHistory: nextHistory,
							},
						});
					} catch (err) {
						console.warn(
							`[audit-runner ${cycleId}] phase-persist failed for ${phase}:`,
							err,
						);
					}
				},
			});
			const multiPackResult = engineOut.multipack;
			const projections = engineOut.projections;
			const recomputeMs = Date.now() - recomputeStartMs;

			// Wave 20.4 — Apply finding lifecycle (Modelo B). After
			// projectAll produces the current cycle's findings, match
			// each against the prior cycle's findings by
			// (inferenceKey, surface) and compute status transitions
			// (created → confirmed → stale → resolved → regressed).
			// Phantom 'resolved' rows are appended so the value-caught
			// query (Wave 21.5) is a simple WHERE status='resolved'.
			//
			// Best-effort: a lifecycle failure leaves the projections
			// untouched (default status='created') so the cycle still
			// completes. The next cycle re-tries.
			try {
				const { applyLifecycle } = await import("../../packages/projections/lifecycle");
				const findingStoreForLifecycle = new PrismaFindingStore(prisma);
				const priorStates = await findingStoreForLifecycle.loadPriorFindingStates(env.id, cycleId);
				const { findings: stamped, resolved: phantoms } = applyLifecycle(
					projections.findings,
					priorStates,
				);
				projections.findings = [...stamped, ...phantoms];
				const transitionCount = stamped.filter((f) => priorStates.has(`${f.inference_key}::${(f.surface || "").replace(/\/$/, "") || "/"}`)).length;
				console.log(
					`[audit-runner ${cycleId}] lifecycle: ${stamped.length} active findings, ${phantoms.length} resolved phantoms, ${transitionCount} cross-cycle matches`,
				);
			} catch (err) {
				console.warn(
					`[audit-runner ${cycleId}] lifecycle pass failed (using default status='created'):`,
					err instanceof Error ? err.message : err,
				);
			}

			// (d+e+complete) Transactional persistence.
			//
			// Before this block existed, snapshot save, findings save, and
			// cycle.status='complete' ran in three separate awaits. A crash
			// between them (or a catastrophic finding-upsert loss) left the
			// DB in a half-written state: cycle marked complete with 0
			// findings persisted, dashboard showed stale data from a
			// previous cycle, and the user had no signal anything was wrong.
			//
			// Now the three writes go in a single Prisma interactive tx.
			// If ANY fails — including the explicit catastrophic-loss
			// throw when 0/N findings upserted — the tx rolls back
			// atomically and the error propagates to the outer catch,
			// which marks the cycle FAILED instead of complete. Heal cron
			// will pick that up and the next scheduled audit retries.
			//
			// Partial loss (some written, some failed) is still treated as
			// complete — majority findings are queryable and the next
			// cycle re-persists everything anyway. The failed rows are
			// logged at ERROR level for monitoring.
			//
			// persistenceInProgress flag lets the outer try's catch
			// distinguish "the transaction failed — fatal" from "behavioral
			// processing threw earlier — non-fatal". Without it, the same
			// catch would swallow both.
			persistenceInProgress = true;
			await prisma.$transaction(
				async (tx: any) => {
					if (multiPackResult.current_snapshot) {
						// Wave 7.2: Extract per-cycle revenue from integration snapshots
						// for cross-cycle revenue correlation in the Revenue Recovery Tracker.
						const revenueData = extractRevenueFromIntegrations(integrationSnapshots);
						await snapshotStore.asyncSave(
							multiPackResult.current_snapshot,
							cycleId,
							tx,
							revenueData,
						);
						console.log(
							`[audit-runner ${cycleId}] snapshot saved (${multiPackResult.current_snapshot.metadata.decision_count} decisions, ${multiPackResult.current_snapshot.metadata.signal_count} signals, recompute ${recomputeMs}ms)`,
						);
					}

					const saveResult = await findingStore.saveForCycle(
						{
							cycleId,
							environmentId: env.id,
							cycleRef: cycleRefStr,
							findings: projections.findings,
						},
						tx,
					);
					if (saveResult.failed.length > 0) {
						console.error(
							`[audit-runner ${cycleId}] findings persistence had ${saveResult.failed.length}/${saveResult.attempted} failures`,
							saveResult.failed.slice(0, 5),
						);
					}
					if (saveResult.attempted > 0 && saveResult.written === 0) {
						throw new Error(
							`catastrophic findings persistence loss: 0/${saveResult.attempted} written — aborting cycle completion`,
						);
					}
					console.log(
						`[audit-runner ${cycleId}] persisted ${saveResult.written}/${saveResult.attempted} findings`,
					);

					// Wave 18t-B — dual-write actions to the new relational table.
					// Best-effort: a failure here logs loud but doesn't fail the
					// cycle. /app/actions readers fall through to projectionsCache
					// when the table is empty, so a partial write degrades to
					// the legacy code path rather than breaking the page.
					try {
						const actionStore = new PrismaActionStore(prisma);
						const actionResult = await actionStore.saveForCycle(
							{
								cycleId,
								environmentId: env.id,
								cycleRef: cycleRefStr,
								actions: projections.actions,
							},
							tx,
						);
						if (actionResult.failed.length > 0) {
							console.error(
								`[audit-runner ${cycleId}] actions persistence had ${actionResult.failed.length}/${actionResult.attempted} failures`,
								actionResult.failed.slice(0, 5),
							);
						}
						console.log(
							`[audit-runner ${cycleId}] persisted ${actionResult.written}/${actionResult.attempted} actions`,
						);
					} catch (actionErr) {
						console.error(
							`[audit-runner ${cycleId}] actions persistence threw — continuing with projectionsCache only:`,
							actionErr,
						);
					}

					// Wave 16 — serialize ProjectionResult (findings, actions,
					// workspaces, change_report, maps) into the cycle row so
					// page loads can skip recomputeAll() entirely. Caps total
					// JSON size at ~10MB by trimming maps (which embed nodes
					// + edges that can blow up for dense graphs). Done inside
					// the transaction so cache + cycle status flip together —
					// no chance of "complete cycle with stale cache."
					const { buildAllMaps } = await import("../../packages/maps");
					const maps = buildAllMaps(projections, multiPackResult, translations);
					const cachePayload = {
						findings: projections.findings,
						actions: projections.actions,
						workspaces: projections.workspaces,
						change_report: projections.change_report,
						maps,
						coherence_score: projections.coherence_score,
						system_health: projections.system_health,
						// Wave 19d — bridge CompoundFinding[] into the cache so the
						// /cross-signals surface can render real causal chains
						// instead of the heuristic URL-co-occurrence fallback.
						// Without this, compoundFindingsToChains() has nothing to
						// convert because the data never reaches the readback path.
						compound_findings: multiPackResult.composites?.compound_findings ?? [],
						cached_at: new Date().toISOString(),
						cycle_ref: cycleRefStr,
					};

					await tx.auditCycle.update({
						where: { id: cycleId },
						data: {
							status: "complete",
							completedAt: new Date(),
							projectionsCache: cachePayload as any,
						},
					});
				},
				// Default 5s is tight for cycles with hundreds of findings
				// on a loaded DB. 30s gives headroom without hiding a
				// genuinely stuck connection.
				{ timeout: 30_000 },
			);
			persistenceInProgress = false;
			cycleMarkedComplete = true;

			projectionsForNotifications = projections.findings;
			changeReportForNotifications = projections.change_report;

			// Wave 15.3 — denormalize findingCount per page from the just-
			// persisted findings. Replaces the per-request groupBy in
			// /api/inventory with a single bulk update right after the
			// findings are written. Best-effort: failure logs but doesn't
			// fail the cycle (inventory falls back to 0 on null aggregates).
			//
			// Wave 18g+ fix: previous version keyed off `f.surface` (the
			// engine-emitted INFERENCE_SURFACES string like
			// "/checkout, /payment (clickjack protection)") and matched
			// against `PageInventoryItem.normalizedUrl` (a canonical URL
			// like "https://havefunnels.com/checkout"). They never match
			// → 0 inventory rows ever got `findingCount > 0` on
			// havefunnels (60 rows, 0 with count, despite 22 findings).
			// The reliable attribution is `f.source_url`, which is the
			// actual URL we crawled when the finding was inferred. About
			// half of findings carry it; the rest are sitewide or
			// behavioral aggregates with no single source page, which is
			// the correct semantic for "leave it off the per-page count".
			try {
				const findingCountByUrl = new Map<string, number>();
				for (const f of projections.findings) {
					// Mirror the polarity filter used by the old groupBy.
					if (f.polarity === 'positive') continue;
					const url = f.source_url;
					if (!url || !/^https?:\/\//.test(url)) continue;
					findingCountByUrl.set(url, (findingCountByUrl.get(url) ?? 0) + 1);
				}
				const now = new Date();
				// Reset all rows for this env to 0, then bump matched ones.
				// Two updateMany calls is dramatically cheaper than per-row
				// upserts when most pages stay at 0.
				await prisma.pageInventoryItem.updateMany({
					where: { environmentRef: env.id },
					data: { findingCount: 0 },
				});
				for (const [url, count] of findingCountByUrl) {
					await prisma.pageInventoryItem.updateMany({
						where: { environmentRef: env.id, normalizedUrl: url },
						data: { findingCount: count, aggregatesUpdatedAt: now },
					});
				}
				if (findingCountByUrl.size > 0) {
					console.log(
						`[audit-runner ${cycleId}] findingCount denorm: ${findingCountByUrl.size} URL(s) updated`,
					);
				}
			} catch (err) {
				console.warn(`[audit-runner ${cycleId}] findingCount denorm failed:`, err);
			}

			// PV.9b - capture viewport screenshots of the top crawled surfaces
			// (where findings cluster) + upload to R2, so the Plano can show the
			// customer THEIR page next to the finding instead of a text-only
			// description. Best-effort: no-ops without R2, never blocks the cycle.
			try {
				const { captureTopSurfaceScreenshots } = await import(
					"../../workers/verification/screenshot-capture"
				);
				const shot = await captureTopSurfaceScreenshots(prisma, env.id, cycleRefStr);
				if (shot.captured > 0) {
					console.log(`[audit-runner ${cycleId}] surface screenshots: ${shot.captured} captured`);
				}
			} catch (err) {
				console.warn(`[audit-runner ${cycleId}] surface screenshot capture failed:`, err instanceof Error ? err.message : err);
			}

			// The paid landing pages as a phone sees them, for the traffic
			// statement: the picture, the measured problems and the text to
			// paste. Weekly is enough, so cold only.
			if (cycleMode === "cold") {
				try {
					const { capturePaidPages } = await import(
						"../../workers/verification/paid-page-capture"
					);
					const paid = await capturePaidPages(prisma, {
						organizationId: cycle.organizationId,
						environmentId: env.id,
						cycleId,
					});
					console.log(
						`[audit-runner ${cycleId}] paid pages: ${paid.captured} captured, ${paid.written} with copy, ${paid.skipped.length} skipped`,
					);
				} catch (err) {
					console.warn(`[audit-runner ${cycleId}] paid page capture failed:`, err instanceof Error ? err.message : err);
				}
			}

			// Wave 15.3 — denormalize sessionCount30d via single GROUP BY on
			// RawBehavioralEvent, then bulk update. Same idea: replace the
			// per-request scan in /api/inventory with one query at audit
			// complete time. The 30-day window matches the old API filter.
			try {
				const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
				const rows = await prisma.$queryRaw<Array<{ url: string; session_count: number }>>`
					SELECT url, COUNT(DISTINCT "sessionId")::int AS session_count
					FROM "RawBehavioralEvent"
					WHERE "envId" = ${env.id}
						AND "occurredAt" >= ${thirtyDaysAgo}
					GROUP BY url
				`;
				const now = new Date();
				// Reset env-wide to 0 first so deleted/inactive URLs don't
				// keep stale counts.
				await prisma.pageInventoryItem.updateMany({
					where: { environmentRef: env.id },
					data: { sessionCount30d: 0 },
				});
				for (const row of rows) {
					await prisma.pageInventoryItem.updateMany({
						where: { environmentRef: env.id, normalizedUrl: row.url },
						data: { sessionCount30d: Number(row.session_count), aggregatesUpdatedAt: now },
					});
				}
			} catch (err) {
				console.warn(`[audit-runner ${cycleId}] sessionCount30d denorm failed:`, err);
			}

			// Wave 19a Phase 2 — pre-populate Copy Framework Lens audits
			// for the org's locale, ONLY on cold cycles. Warm/hot cycles
			// skip this step (see run-framework-lens.ts header for the
			// cost rationale). Best-effort: a Haiku timeout or rate-
			// limit must not block the cycle from being marked complete.
			try {
				// Resolve the locale we'll write under. Same priority as
				// the engine-translations resolver above: org.locale wins,
				// owner.locale is the legacy fallback, English when both
				// are unset.
				let lensLocale = (cycle.organization as { locale?: string }).locale ?? "";
				if (!lensLocale) {
					const owner = await prisma.user
						.findUnique({ where: { id: cycle.organization.ownerId }, select: { locale: true } })
						.catch(() => null);
					lensLocale = owner?.locale ?? "en";
				}
				const lensResult = await runFrameworkLensForCycle({
					prisma,
					organizationId: cycle.organizationId,
					envId: env.id,
					cycleId,
					cycleMode,
					locale: lensLocale,
				});
				if (lensResult.skipped) {
					console.log(
						`[audit-runner ${cycleId}] framework-lens skipped: ${lensResult.reason}`,
					);
				} else {
					console.log(
						`[audit-runner ${cycleId}] framework-lens persisted ${lensResult.written}/${lensResult.attempted} cells`,
					);
				}
			} catch (err) {
				console.warn(`[audit-runner ${cycleId}] framework-lens failed:`, err);
			}

			// Wave 19c — snapshot the slow-changing domain identity into
			// DomainFingerprint. Cold-only, 90-day freshness gate inside
			// the populator so back-to-back cold cycles don't repeatedly
			// re-classify the same domain. Best-effort: failures (Haiku
			// down, homepage fetch flaky) just leave the prior row in
			// place and let the next cycle retry.
			try {
				const fpResult = await populateDomainFingerprint({
					prisma,
					organizationId: cycle.organizationId,
					envId: env.id,
					cycleId,
					cycleMode,
					domain: env.domain,
				});
				if (fpResult.skipped) {
					console.log(
						`[audit-runner ${cycleId}] domain-fingerprint skipped: ${fpResult.reason}`,
					);
				} else {
					console.log(
						`[audit-runner ${cycleId}] domain-fingerprint refreshed (industry-classified=${fpResult.classified})`,
					);
				}
			} catch (err) {
				console.warn(`[audit-runner ${cycleId}] domain-fingerprint failed:`, err);
			}

			// (f) Retention prune — best-effort, outside the transaction
			try {
				await snapshotStore.asyncPrune(workspaceRef, environmentRef);
			} catch (err) {
				console.warn(`[audit-runner ${cycleId}] snapshot prune failed:`, err);
			}
		} catch (err) {
			if (persistenceInProgress) {
				// Transactional cycle completion failed — bail to the outer
				// catch so the cycle is marked FAILED. Dashboard showing
				// "audit failed, retry" is strictly better than an empty
				// state from half-written data.
				console.error(
					`[audit-runner ${cycleId}] transactional cycle completion failed:`,
					err,
				);
				throw err;
			}
			// Wave 22.6 — recompute/engine failure upstream of the
			// transaction is also a fatal cycle error. Previously this
			// branch swallowed the exception and let the cycle land in
			// `complete` (the rationale was "ensureContext will recompute
			// lazily"), but observed prod behavior is:
			//   - runEngine throws for an env every cycle
			//   - cycle marked complete with empty cache + 0 findings
			//   - layout fast-path returns null → falls through to a slow
			//     ensureContext that runs the same engine + throws again
			//   - customer sees infinite loading on /actions /findings etc
			// Mark FAILED instead so heal-cron retries on the next pass
			// and the customer's UI shows an actionable error state.
			console.error(
				`[audit-runner ${cycleId}] recompute/persist block failed — marking cycle FAILED:`,
				err,
			);
			throw err;
		}

		// (e2) Trigger notifications for critical findings — best-effort,
		// outside the transaction so a SMTP hiccup can't rollback data.
		if (projectionsForNotifications.length > 0) {
			try {
				await triggerIncidentNotifications({
					userId: cycle.organization.ownerId,
					domain: env.domain,
					findings: projectionsForNotifications,
				});
			} catch {
				// Non-fatal: notification failure shouldn't block the audit
			}
		}

		// (e2b) Trigger regression notifications for material regressions
		// from the change report — best-effort, same pattern as incidents.
		if (changeReportForNotifications?.regressions?.length > 0) {
			const materialRegressions = changeReportForNotifications.regressions.filter(
				(r: any) => r.change_severity === "significant" || r.change_severity === "critical",
			);
			if (materialRegressions.length > 0) {
				try {
					await triggerRegressionNotifications({
						userId: cycle.organization.ownerId,
						domain: env.domain,
						regressions: materialRegressions.map((r: any) => ({
							id: r.decision_key,
							title: r.title,
							severity: r.current_severity || r.change_severity,
							change_class: r.change_class,
							impact: r.risk_score_delta ? { midpoint: Math.abs(r.risk_score_delta) } : undefined,
							root_cause: r.contributing_factors?.join(", ") || null,
						})),
					});
				} catch {
					// Non-fatal: notification failure shouldn't block the audit
				}
			}
		}

		// (e3) Attribution confirmation job — scans UserActions the
		// operator marked as done and stamps `verifiedResolvedAt` when
		// the current cycle confirms the underlying finding is resolved
		// (or no longer present under its inferenceKey). Fires a
		// celebration email per confirmation. Non-fatal: we're
		// observing/rewarding, not persisting state the rest of the
		// audit depends on.
		try {
			const { runAttributionConfirmation } = await import(
				"@/libs/attribution-confirmation"
			);
			const attribResult = await runAttributionConfirmation({
				cycleId,
				environmentId: env.id,
				// cycleRef is synthesized deterministically throughout
				// this file (see line ~395) — Finding.cycleRef and
				// UserAction.baselineCycleRef use the same pattern.
				cycleRef: `audit_cycle:${cycleId}`,
				organizationId: cycle.organizationId,
				domain: env.domain,
			});
			if (attribResult.confirmed > 0) {
				console.log(
					`[audit-runner ${cycleId}] attribution: confirmed ${attribResult.confirmed}/${attribResult.scanned} user actions (${attribResult.errors} errors)`,
				);
			}
		} catch (err) {
			console.warn(
				`[audit-runner ${cycleId}] attribution confirmation failed (non-fatal):`,
				err,
			);
		}

		// ─────────────────────────────────────────────
		// Wave 22.6 Step 5 — Strategy Plan safety net.
		// Fires when a cycle lands in `complete` and the current month has
		// no plan. The day-1 cron is still the normal path; this is what
		// makes a missed window recoverable instead of permanent.
		// Best-effort: failure must not block the cycle outcome.
		//
		// Concurrency: Two cycles for the same env can complete near-
		// simultaneously (probe-targeted, retries, etc.). The original
		// findFirst → generate pattern had a TOCTOU window where both
		// would see prior=null, both would run generateAndPersistPlan,
		// and both would fire onReady → two "your plan is ready" emails
		// for the customer (the trigger's wasRecentlySent dedup has a
		// race window too).
		//
		// Fix: atomically CLAIM the plan row via the @@unique([envId,
		// month]) constraint. Only the cycle that successfully inserts
		// the placeholder proceeds; concurrent cycles catch the unique
		// violation and skip. The full generator runs against the row
		// we just claimed (upsert takes the update path, no double
		// insert).
		// ─────────────────────────────────────────────
		try {
			const nowForMonth = new Date();
			const month = `${nowForMonth.getUTCFullYear()}-${String(
				nowForMonth.getUTCMonth() + 1,
			).padStart(2, "0")}`;
			const ownerId = cycle.organization?.ownerId ?? null;

			// Pre-check scoped to THIS month. It used to look for a plan in
			// any month at all, which quietly made this a first-plan-ever
			// trigger rather than a first-cycle-of-the-month one — and that
			// left a month with no way to ever get a plan:
			//
			//   - the monthly cron bails once daysIntoMonth >= 7
			//   - decideAutoRegen returns "no_plan" and refuses to create
			//   - this hook skipped because a June plan existed
			//
			// Any environment that missed the 7-day window — paused that
			// week, org inactive, or, as happened on 2026-09, the database
			// down for eight days — was then stuck with no plan for the
			// month and no path to one. casamontelle had plans for June and
			// July, none for August or September, and no mechanism that
			// could produce one.
			//
			// Scoped to the month, a completed cycle in a month without a
			// plan generates it. That is what the cron's own comment
			// assumed was already happening ("caught by the first-cycle
			// trigger"). Cost is unchanged in the normal case: the day-1
			// cron still gets there first, and the atomic claim below stops
			// concurrent cycles from generating twice.
			//
			// Skipped entirely while v1 is retired, and BEFORE the claim.
			// The generator refuses to run when the flag is off, but the
			// claim below used to be written first, so every environment
			// got a row stuck in "generating" on its first cycle of the
			// month and a screen that waited on it forever.
			const { isV1PlanEnabled } = await import(
				"../../packages/strategy-plan/v1-retired"
			);
			const v1PlanEnabled = isV1PlanEnabled();
			const prior = v1PlanEnabled
				? await prisma.monthlyStrategyPlan.findFirst({
					where: { environmentId: env.id, month },
					select: { id: true },
				})
				: null;
			if (v1PlanEnabled && !prior) {
				// Atomic claim. Concurrent first-cycle hooks racing this
				// code get a P2002 from the unique constraint and bail.
				let claimedRowId: string | null = null;
				try {
					const claimed = await prisma.monthlyStrategyPlan.create({
						data: {
							environmentId: env.id,
							month,
							locale: (cycle.organization as { locale?: string }).locale ?? "pt-BR",
							status: "generating",
							heroMetricsJson: {},
							buyerSegmentsJson: [],
							memoryRollupsJson: {},
							valuePreviewJson: {},
							narrativeWhatHappened: "",
							valuePreviewNarrative: "",
						},
						select: { id: true },
					});
					claimedRowId = claimed.id;
				} catch (err) {
					const msg = err instanceof Error ? err.message : String(err);
					const isUniqueViolation =
						msg.includes("Unique constraint") ||
						msg.includes("environmentId_month") ||
						msg.includes("23505");
					if (!isUniqueViolation) throw err;
					console.log(
						`[audit-runner ${cycleId}] strategy-plan first-cycle: lost claim race for month ${month}, skipping`,
					);
				}

				if (claimedRowId) {
					const { generateAndPersistPlan } = await import(
						"../../packages/strategy-plan"
					);
					const { triggerStrategyPlanReadyEmail } = await import(
						"@/libs/notification-triggers"
					);
					await generateAndPersistPlan(prisma, {
						environmentId: env.id,
						month,
						onReady: ownerId
							? async (ready) => {
								await triggerStrategyPlanReadyEmail({
									userId: ownerId,
									environmentId: ready.environmentId,
									domain: env.domain,
									month: ready.month,
									heroMetrics: ready.heroMetrics,
									isFirstPlan: ready.isFirstPlan,
								});
							}
							: undefined,
					});
					console.log(
						`[audit-runner ${cycleId}] strategy-plan first-cycle generated for month ${month}`,
					);
				}
			}
		} catch (err) {
			console.warn(
				`[audit-runner ${cycleId}] strategy-plan first-cycle failed (non-fatal):`,
				err instanceof Error ? err.message : err,
			);
		}

		// ─────────────────────────────────────────────
		// Wave 22.6 Step 6 — re-narrative event triggers.
		// Detects in-cycle events that warrant a partial regeneration
		// of the existing month's plan. All best-effort; never blocks
		// the cycle outcome. Trigger routing + cap enforcement lives
		// in packages/strategy-plan/renarrate.ts.
		// ─────────────────────────────────────────────
		try {
			const { maybeTriggerRenarrative } = await import(
				"../../packages/strategy-plan"
			);

			// (a) new critical findings introduced this cycle. Excludes
			// regressions — those are handled by the regression_chain
			// trigger below to avoid double-counting against the cap +
			// double-overwriting the same regenerated narrative.
			const newCritical = projectionsForNotifications.filter(
				(f: any) =>
					f.severity === "critical" && f.change_class === "new_issue",
			);
			if (newCritical.length > 0) {
				await maybeTriggerRenarrative({
					prisma,
					trigger: "new_critical",
					environmentId: env.id,
					cycleId,
				});
			}

			// (b) regression chain — 3+ regressions in a single cycle.
			const regressionCount =
				changeReportForNotifications?.regressions?.length ?? 0;
			if (regressionCount >= 3) {
				await maybeTriggerRenarrative({
					prisma,
					trigger: "regression_chain",
					environmentId: env.id,
					cycleId,
				});
			}

			// (c) probe-triggered surface change — targeted cycle whose
			// scopeJson.triggered_by hints at the probe-diff path.
			if (cycle.cycleType === "targeted" && cycle.scopeJson) {
				const trigger = (cycle.scopeJson as any)?.triggered_by;
				if (trigger === "probe_diff") {
					await maybeTriggerRenarrative({
						prisma,
						trigger: "probe_surface_change",
						environmentId: env.id,
						cycleId,
					});
				}
			}

			// (d) chronic findings detected. Uses the detectChronicFindings
			// helper from packages/value-caught. Wrapped in its own
			// try/catch so a chronic-detection failure doesn't suppress
			// the other triggers above.
			try {
				const { detectChronicFindings } = await import(
					"../../packages/value-caught"
				);
				const chronic = await detectChronicFindings(prisma, env.id, {
					minResolves: 3,
				});
				if (chronic.length > 0) {
					await maybeTriggerRenarrative({
						prisma,
						trigger: "chronic_detected",
						environmentId: env.id,
						cycleId,
					});
				}
			} catch (chronicErr) {
				console.warn(
					`[audit-runner ${cycleId}] chronic detection failed (non-fatal):`,
					chronicErr instanceof Error ? chronicErr.message : chronicErr,
				);
			}
		} catch (err) {
			console.warn(
				`[audit-runner ${cycleId}] strategy-plan renarrate dispatch failed (non-fatal):`,
				err instanceof Error ? err.message : err,
			);
		}

		// Defensive fallback. After the Wave 22.6 fix that rethrows
		// recompute failures, this branch should not fire — the inner
		// catch now bails to the outer catch (cycle → FAILED). If we
		// land here, it means a new non-throwing path skipped the
		// transaction. Write an empty-shape projectionsCache so the
		// layout fast-path returns a coherent empty state instead of
		// null (which would otherwise drop the request into the slow
		// ensureContext path).
		if (!cycleMarkedComplete) {
			console.warn(
				`[audit-runner ${cycleId}] reached defensive fallback — cycle completed without transaction. Writing empty-shape cache so layout fast-path returns empty (not null).`,
			);
			await prisma.auditCycle.update({
				where: { id: cycleId },
				data: {
					status: "complete",
					completedAt: new Date(),
					projectionsCache: {
						findings: [],
						actions: [],
						workspaces: [],
						change_report: null,
						maps: [],
						coherence_score: 0,
						system_health: null,
						compound_findings: [],
						cached_at: new Date().toISOString(),
						cycle_ref: `audit_cycle:${cycleId}`,
					} as any,
				},
			});
		}

		const durationMs = Date.now() - startedAt;
		console.log(
			`[audit-runner ${cycleId}] complete — ${pagesDiscovered} pages, ${evidenceCount} evidence, ${durationMs}ms`,
		);

		// Prune findings from old cycles — keep only the 2 most recent.
		// Without this, findings accumulate across cycles causing duplicates
		// in the UI and inflated counts in workspace perspectives.
		try {
			const { PrismaFindingStore } = await import("../../packages/projections");
			const findingStore = new PrismaFindingStore(prisma);
			const pruned = await findingStore.pruneOlderThan(env.id, 2);
			if (pruned > 0) {
				console.log(`[audit-runner ${cycleId}] pruned ${pruned} findings from old cycles`);
			}
		} catch (err) {
			console.warn(`[audit-runner ${cycleId}] finding prune failed:`, err);
		}

		// Same for actions, which never had a prune at all. Their only
		// bound was the 90-day AuditCycle cascade while every hot/warm
		// cycle re-emitted the full set: production held 23,353 Action
		// rows for 26 distinct decisionKeys (898x, 112 MB).
		//
		// keepCount is 10 rather than findings' 2 because pickTopActions
		// deliberately reads across cycles — incremental cycles do not
		// regenerate every action, so a tight window would drop valid
		// ones. Ten cycles plus the newest comprehensive keeps that
		// guarantee and still removes ~99% of the duplication.
		try {
			const { PrismaActionStore } = await import("../../packages/projections");
			const actionStore = new PrismaActionStore(prisma);
			const prunedActions = await actionStore.pruneOlderThan(env.id, 10);
			if (prunedActions > 0) {
				console.log(`[audit-runner ${cycleId}] pruned ${prunedActions} actions from old cycles`);
			}
		} catch (err) {
			console.warn(`[audit-runner ${cycleId}] action prune failed:`, err);
		}

		// Wave 5 Fase 1B — pay-as-you-go meter. Best-effort write of
		// cycles_run + pages_crawled + compute_seconds for this org. Failure
		// here must NOT change the cycle outcome; the helper swallows.
		try {
			const { recordCycleUsage } = await import("@/libs/usage-meter");
			await recordCycleUsage({
				organizationId: cycle.organizationId,
				cycleId,
				pagesCrawled: pagesDiscovered,
				computeSeconds: Math.round(durationMs / 1000),
			});
		} catch (err) {
			console.warn(`[audit-runner ${cycleId}] usage meter write failed:`, err);
		}

		// Wave 22.9 — auto-regen Monthly Strategy Plan when a completed
		// cycle materially moves the exposureMid vs the persisted plan's
		// heroMetricsJson. Casa Montelle's July plan was generated on
		// day-1 with 0 findings; 42 findings arrived on day-13 and the
		// plan's hero read "R$ 0 vazando agora" while the findings table
		// showed R$ 45k open — a stale-snapshot problem the day-1 cron +
		// weekly refresh couldn't catch. The decideAutoRegen policy
		// gates on cooldown (6h) + divergence threshold (20%) so a burst
		// of cycles can't thrash the LLM bill. Fire-and-forget: any
		// failure here logs but never poisons the cycle result.
		try {
			const { maybeAutoRegenPlan } = await import("../../packages/strategy-plan");
			const result = await maybeAutoRegenPlan(prisma, {
				environmentId: env.id,
				organizationId: cycle.organizationId,
			});
			if (result.triggered && result.planId) {
				console.log(
					`[audit-runner ${cycleId}] auto-regen plan triggered — planId=${result.planId} divergence=${(result.decision.divergenceRatio ?? 0).toFixed(2)}`,
				);
			} else if (result.triggered && result.error) {
				console.warn(
					`[audit-runner ${cycleId}] auto-regen plan failed: ${result.error}`,
				);
			}
		} catch (err) {
			console.warn(`[audit-runner ${cycleId}] auto-regen hook failed:`, err);
		}

		return { cycleId, status: "complete", pagesDiscovered, evidenceCount, durationMs };
	} catch (err) {
		const errorMsg = err instanceof Error ? err.message : String(err);
		const errorStack = err instanceof Error ? err.stack : "";
		console.error(`[audit-runner ${cycleId}] failed:`, errorMsg);
		if (errorStack) console.error(`[audit-runner ${cycleId}] stack:`, errorStack.slice(0, 800));

		// Wave 18j — also stamp lastError so the dashboard can show
		// WHY a cycle failed without needing Railway logs. Pre-fix
		// this top-level catch only updated status + completedAt,
		// which is why every havefunnels failure landed with
		// lastError=null. Step-level stampCycleError already fills
		// in step-specific errors for some paths, but throws from
		// any unprotected step (recompute, project, persist) bubble
		// up here and were going undiagnosed.
		await prisma.auditCycle
			.update({
				where: { id: cycleId },
				data: {
					status: "failed",
					completedAt: new Date(),
					lastError: `runAuditCycle: ${errorMsg}`.slice(0, 1000),
					lastErrorAt: new Date(),
				},
			})
			.catch(() => {
				/* swallow secondary error */
			});

		return {
			cycleId,
			status: "failed",
			pagesDiscovered,
			evidenceCount,
			durationMs: Date.now() - startedAt,
			error: errorMsg,
		};
	} finally {
		// Always stop the heartbeat timer when runCycle returns,
		// regardless of success or failure. Otherwise the timer
		// keeps writing to a completed/failed row forever and
		// pins the process.
		clearInterval(heartbeatTimer);
	}
}

// ──────────────────────────────────────────────
// Heal helpers — called by cron in instrumentation.ts
// ──────────────────────────────────────────────

// Wave 18i — bumped from 10 → 25 min. The 10-minute cutoff was
// catching legitimate full audits before they could finish. A real
// cold/full cycle on a medium site takes 8-11 min end-to-end
// (Playwright headless renders + LLM enrichment passes + recompute +
// projection + snapshot save + cache write).
//
// Wave 22 Fase B+ — IMPORTANT CLARIFICATION:
// This is a LEGACY-ONLY cutoff. It only catches cycles that have
// `lastHeartbeatAt IS NULL` (pre-Wave-18z rows or rows that died
// before the first heartbeat tick fired). Modern cycles heartbeat
// every 30s via WORKER_HEARTBEAT_MS and are governed by
// STUCK_RUNNING_HEARTBEAT_MS (3min) instead. A legitimate 60-minute
// enterprise audit on a heartbeating worker is NOT bound by this
// 25min — its safety is the heartbeat freshness predicate below.
const STUCK_RUNNING_AFTER_MS = 25 * 60 * 1000; // 25 minutes (legacy only)
// Wave 18z — heartbeat-staleness cutoff for running cycles. Six×
// the default WORKER_HEARTBEAT_MS (30s) so a worker that loses its
// DB connection mid-cycle gets re-dispatched within 3min instead
// of waiting 25min. Only applies to cycles that have written at
// least one heartbeat — legacy in-flight cycles (lastHeartbeatAt
// IS NULL) fall back to the createdAt-based cutoff above.
const STUCK_RUNNING_HEARTBEAT_MS =
	Number(process.env.STUCK_RUNNING_HEARTBEAT_MS) || 3 * 60 * 1000; // 3 minutes
// Wave 22.6 fix — zombie-worker cutoff. A worker that keeps the
// heartbeat fresh (DB connection alive, event loop pumping) but
// never advances `currentPhase` is invisible to the heartbeat-based
// heal predicate. Observed in prod when pipeline_headless looped
// indefinitely without exception, leaving cycles "running" for
// 16+ hours while a customer's /actions /findings /workspaces /
// inventory all rendered the layout's loading state. If a cycle
// sits on the same phase past this cutoff, heal it regardless of
// heartbeat freshness — a healthy audit advances phases every few
// minutes; sitting 15min on one is conclusive evidence of stall.
const STUCK_RUNNING_PHASE_MS =
	Number(process.env.STUCK_RUNNING_PHASE_MS) || 15 * 60 * 1000; // 15 minutes
// Wave 18m — bumped 5→15 min. The previous 5min cutoff was too
// aggressive for a latency-sensitive queue: a transient Redis hiccup
// or a worker scaling event could leave a pending cycle untouched
// for 5+ minutes legitimately. Re-dispatching at the 5min mark could
// double-run the cycle (orphan re-dispatch races the original worker
// finally picking it up). 15min gives genuine room for queue delays
// while still recovering from real worker crashes within a useful
// window.
const ORPHANED_PENDING_AFTER_MS = 15 * 60 * 1000; // 15 minutes

/**
 * Auto-fail any AuditCycle stuck in `running` for too long.
 * Returns the count of cycles that were healed.
 *
 * Wave 18i — also stamps lastError + lastErrorAt so ops can tell a
 * heal-cron auto-fail apart from a regular failure. Pre-fix every
 * heal-killed cycle landed with lastError=null which made the
 * failure indistinguishable from a worker-side crash that happened
 * before stampCycleError could write.
 */
export async function healStuckCycles(): Promise<number> {
	const createdAtCutoff = new Date(Date.now() - STUCK_RUNNING_AFTER_MS);
	const heartbeatCutoff = new Date(Date.now() - STUCK_RUNNING_HEARTBEAT_MS);
	const phaseCutoff = new Date(Date.now() - STUCK_RUNNING_PHASE_MS);
	// Three heal predicates ORed together:
	//   1. lastHeartbeatAt IS NULL AND createdAt < createdAtCutoff
	//      (legacy / pre-column cycles or never-heartbeated)
	//   2. lastHeartbeatAt < heartbeatCutoff
	//      (heartbeated at some point but now stale → worker died)
	//   3. phaseUpdatedAt < phaseCutoff
	//      (Wave 22.6 fix — zombie worker: heartbeat alive but no
	//       phase progress for too long → infinite loop somewhere)
	const result = await prisma.auditCycle.updateMany({
		where: {
			status: "running",
			OR: [
				{ lastHeartbeatAt: null, createdAt: { lt: createdAtCutoff } },
				{ lastHeartbeatAt: { lt: heartbeatCutoff } },
				{ phaseUpdatedAt: { lt: phaseCutoff } },
			],
		},
		data: {
			status: "failed",
			completedAt: new Date(),
			lastError: `heal-cron: auto-failed (heartbeat stale >${Math.round(STUCK_RUNNING_HEARTBEAT_MS / 60000)}min, createdAt >${Math.round(STUCK_RUNNING_AFTER_MS / 60000)}min without heartbeat, OR phase stuck >${Math.round(STUCK_RUNNING_PHASE_MS / 60000)}min)`,
			lastErrorAt: new Date(),
		},
	});
	if (result.count > 0) {
		console.warn(`[audit-runner heal] auto-failed ${result.count} stuck running cycles`);
	}
	return result.count;
}

/**
 * Re-dispatch any AuditCycle that has been `pending` longer than the
 * orphan threshold. This catches cycles whose webhook fired but whose
 * worker died (process restart between create + dispatch).
 *
 * Wave 5 Fase 1A: prefers the Redis queue (re-enqueues at "cold"
 * priority — orphan recovery isn't latency-sensitive) so the dedicated
 * worker service picks it up. Falls back to in-process dispatch when
 * Redis isn't configured, but only where inProcessFallbackAllowed():
 * this pass also runs in the web process, and in production an audit
 * must never run there.
 */
export async function redispatchOrphanedPending(): Promise<number> {
	const cutoff = new Date(Date.now() - ORPHANED_PENDING_AFTER_MS);
	const orphans = await prisma.auditCycle.findMany({
		where: {
			status: "pending",
			createdAt: { lt: cutoff },
			// Deactivating an environment has to stop work on it, not just
			// stop new work being scheduled. Without this the heal pass
			// happily resurrects cycles queued before the deactivation —
			// observed in production on 2026-09-08, when a demo env that
			// had just been switched off ran a full cycle anyway because a
			// pending row from before the change was still sitting there.
			// The scheduler already gates on activated; this closes the
			// other door into the same work.
			environment: { activated: true, organization: { status: { not: "suspended" } } },
		},
		select: { id: true, organizationId: true, environmentId: true },
		take: 10, // safety cap per heal pass
	});

	let enqueueModule: { enqueueAuditCycle: (i: any) => Promise<boolean> } | null = null;
	try {
		enqueueModule = await import("../platform/audit-cycle-queue");
	} catch {
		enqueueModule = null;
	}

	for (const o of orphans) {
		let enqueued = false;
		if (enqueueModule) {
			try {
				enqueued = await enqueueModule.enqueueAuditCycle({
					cycleId: o.id,
					environmentId: o.environmentId,
					organizationId: o.organizationId,
					priority: "cold",
				});
			} catch {
				enqueued = false;
			}
		}
		if (enqueued) {
			console.warn(`[audit-runner heal] re-enqueued orphan cycle ${o.id} → queue`);
		} else if (!inProcessFallbackAllowed()) {
			console.error(`[audit-runner heal] could not enqueue orphan cycle ${o.id}, will retry next pass`);
		} else {
			console.warn(`[audit-runner heal] re-dispatching orphan cycle ${o.id} in-process`);
			runAuditCycle(o.id).catch((err) => {
				console.error(`[audit-runner heal] re-dispatch failed for ${o.id}:`, err);
			});
		}
	}
	return orphans.length;
}

// ──────────────────────────────────────────────
// Wave 7.2: Extract per-cycle revenue from integration snapshots
// ──────────────────────────────────────────────

function extractRevenueFromIntegrations(
	snapshots: IntegrationSnapshot[],
): { cents: number; source: string } | null {
	// Priority: Stripe > Shopify > Nuvemshop (SaaS MRR is more authoritative than order revenue)
	const stripe = snapshots.find(s => s.provider === 'stripe');
	if (stripe && 'revenue' in stripe.data) {
		const data = stripe.data as { revenue: { total: number }; mrr: number | null };
		// Use MRR for SaaS if available, otherwise total revenue
		const revenueCents = data.mrr != null
			? Math.round(data.mrr * 100)
			: Math.round(data.revenue.total * 100);
		if (revenueCents > 0) return { cents: revenueCents, source: 'stripe' };
	}

	const shopify = snapshots.find(s => s.provider === 'shopify');
	if (shopify && 'revenue' in shopify.data) {
		const data = shopify.data as { revenue: { total: number } };
		const revenueCents = Math.round(data.revenue.total * 100);
		if (revenueCents > 0) return { cents: revenueCents, source: 'shopify' };
	}

	const nuvemshop = snapshots.find(s => s.provider === 'nuvemshop');
	if (nuvemshop && 'revenue' in nuvemshop.data) {
		const data = nuvemshop.data as { revenue: { total: number } };
		const revenueCents = Math.round(data.revenue.total * 100);
		if (revenueCents > 0) return { cents: revenueCents, source: 'nuvemshop' };
	}

	return null;
}
