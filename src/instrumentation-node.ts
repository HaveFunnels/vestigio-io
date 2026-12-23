/**
 * Node-only instrumentation extension.
 *
 * This file is imported from `instrumentation.ts` ONLY when
 * `process.env.NEXT_RUNTIME === 'nodejs'`. The DefinePlugin substitutes
 * that literal at build time, so the entire dynamic import gets dead-code
 * eliminated from the Edge runtime bundle.
 *
 * Anything that transitively pulls in Node builtins (`http`, `https`,
 * `fs`, `child_process`, …) MUST live here, not in `instrumentation.ts`.
 *
 * Currently registers:
 *   - Audit-runner heal cron (60s) — recovers AuditCycles whose worker
 *     died (process restart, crash). Boots once on startup, then runs
 *     periodically. See apps/audit-runner/run-cycle.ts.
 *   - AnonymousLead cleanup cron (1h) — deletes /audit lead drafts
 *     that have passed their expiresAt timestamp. Keeps the lead table
 *     bounded and respects the data retention promise on /audit.
 *   - Behavioral rate-limit prune (5m) — Wave 0.2 in-memory rate
 *     buckets for /api/behavioral/ingest. Just stops the Map from
 *     growing forever; doesn't touch DB.
 */

const HEAL_INTERVAL_MS = 60_000;
const LEAD_CLEANUP_INTERVAL_MS = 60 * 60 * 1000; // 1 hour
const RATE_PRUNE_INTERVAL_MS = 5 * 60 * 1000; // 5 min
// Wave 5 Fase 2 — check once an hour whether any env has gone 14 days
// without access and should be paused. Hourly cadence is fine because
// the threshold is measured in days; a pause that lands up to 60min
// late is invisible to the user.
// 3.13 — Daily digest email. Runs once per day. Sends narrative
// briefing with cross-signal highlights, health score, top changes.
const DIGEST_INTERVAL_MS = 24 * 60 * 60 * 1000; // 24 hours
const INACTIVITY_PAUSE_INTERVAL_MS = 60 * 60 * 1000; // 1 hour
const INACTIVITY_THRESHOLD_MS = 14 * 24 * 60 * 60 * 1000; // 14 days
const SILENCE_WATCH_INTERVAL_MS = 60 * 60 * 1000; // 1 hour
// Dispatcher drains NotificationLog rows queued as status="skipped".
// Email delivery isn't time-critical (inactivity-pause tolerates minutes
// of latency) but we don't want rows piling up either. 5min keeps the
// queue age low enough that operators won't file a "why didn't I get
// an email" ticket before the first tick fires.
const NOTIFICATION_DISPATCHER_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes
// Wave 5 Fase 3 — scheduler runs once per hour. Enough to cover every
// plan cadence (Max's 15min hot cycles will sample 4x per hot window;
// Starter's weekly cold lands within 1h of due time).
const SCHEDULER_INTERVAL_MS = 60 * 60 * 1000; // 1 hour
// Wave 21.2 — probe cron tick. Fires every 60s; per-env cadence is
// enforced inside the probe runner via the probeLastRunAt debounce.
// Max-plan envs probe every 5 min, pro every 15 min, vestigio every
// 60 min — picking 60s here means a freshly-due env never waits more
// than a tick to be picked up regardless of plan.
const PROBE_INTERVAL_MS = 60 * 1000; // 60 seconds

export async function registerNodeInstrumentation(): Promise<void> {
	// Fail-fast guard: VESTIGIO_SECRET_KEY must be present in production.
	// Without it, encryptSecret() silently falls back to a `dev:` base64
	// scheme that anyone with DB read can decrypt. The existing
	// enforceProductionSecrets() function was written for this exact
	// purpose but had no caller — added here so a missing key crashes the
	// boot rather than degrading the security boundary at first write.
	try {
		const { enforceProductionSecrets } = await import(
			"../apps/platform/secret-service"
		);
		enforceProductionSecrets();
	} catch (err) {
		// Re-throw — startup failure is the correct behavior here.
		console.error("✖ Secret enforcement failed:", err);
		throw err;
	}

	// OpenTelemetry SDK MUST initialize before any other module loads its
	// http/Prisma/Redis client — the SDK patches those modules at boot so
	// subsequent imports can be traced transparently. Putting init here
	// (Node-only file, dynamically imported from instrumentation.ts) keeps
	// the OTel SDK + gRPC transitive deps out of the Edge bundle entirely.
	try {
		const { initOtel } = await import("@/libs/otel");
		initOtel({ serviceName: "vestigio-web" });
	} catch (err) {
		console.warn("⚠ OTel initialization failed:", err);
	}

	const { healStuckCycles, redispatchOrphanedPending } = await import(
		"../apps/audit-runner/run-cycle"
	);
	const { healStuckProspectScans } = await import(
		"../apps/audit-runner/run-prospect-scan"
	);
	const { prisma } = await import("@/libs/prismaDb");
	// Wave 5 Fase 1A — every cron below is gated by a Redis-backed leader
	// lock so multi-replica Railway deploys don't N-fold the work. When
	// Redis isn't configured, the helper returns true unconditionally
	// (single-process behavior is preserved).
	const { withLeadership } = await import("@/libs/leader-election");
	// Wave 5 Fase 1A fix (C1): explicitly initialize the Redis client at
	// boot. Without this call, getRedis() (the sync getter used by the
	// queue + leader-election + chromium pool) returns null indefinitely
	// because nothing else triggers the lazy connect. Net effect of
	// missing this: queue is a no-op, every dispatch falls back to in-
	// process Promise.then(), leader election always returns true on every
	// replica → N-fold heal/inactivity-pause work. Discovered by Fase 1
	// audit agent (issue C1).
	//
	// It regressed exactly that way on 2026-06-19: a debug-log sweep
	// deleted the call along with the console.warn inside its catch and
	// left the import behind. check-invariants now asserts the call.
	const { initRedis, isRedisConfigured } = await import("@/libs/redis");
	const redisConnected = await initRedis().catch(() => false);
	if (redisConnected) {
		console.log("✓ Redis connected: audits dispatch to the worker");
	} else if (isRedisConfigured()) {
		console.error("[instrumentation] REDIS_URL is set but Redis did not connect at boot");
	}

	// Wave 5 Fase 2 fix (#15): legacy backfill. Pre-Fase-2 envs don't
	// have Environment.activated=true even though they have completed
	// audit cycles. Without this, the JWT.hasActivatedEnv stays false
	// for existing customers and they get bounced into onboarding on
	// next login. One-shot idempotent updateMany at boot — once all envs
	// are flipped, subsequent runs are zero-row no-ops.
	try {
		const backfilled = await prisma.environment.updateMany({
			where: {
				activated: false,
				auditCycles: {
					some: { status: "complete" },
				},
			},
			data: { activated: true },
		});
		if (backfilled.count > 0) {
			console.log(
				`[instrumentation] backfilled activated=true on ${backfilled.count} legacy envs`,
			);
		}
	} catch (err) {
	}

	// Wave 22.5 Tier 3 — seed the catch-all Surface for any env that
	// landed BEFORE the surface_entity migration ran OR was created in
	// the small window between the migration applying and the next
	// backfill touch. Idempotent: findMany of envs WITHOUT surfaces +
	// createMany skipDuplicates.
	try {
		const envsWithoutSurface = await prisma.environment.findMany({
			where: { surfaces: { none: {} } },
			select: { id: true },
		});
		if (envsWithoutSurface.length > 0) {
			await prisma.surface.createMany({
				data: envsWithoutSurface.map((e) => ({
					environmentId: e.id,
					kind: "public",
					urlPattern: "*",
					label: "Site público",
					authRequired: false,
					displayOrder: 100,
				})),
				skipDuplicates: true,
			});
			console.log(
				`[instrumentation] seeded default Surface for ${envsWithoutSurface.length} env(s) missing one`,
			);
		}
	} catch (err) {
	}

	// ── Audit-runner heal cron ──
	// Covers both customer audit cycles AND admin prospect scans (which
	// share the same staleness pattern: stuck >10min in 'running').
	const runHealPass = async () => {
		await withLeadership("heal", { ttlSec: 90 }, async () => {
			try {
				const healed = await healStuckCycles();
				const redispatched = await redispatchOrphanedPending();
				const prospectsHealed = await healStuckProspectScans();
				if (healed > 0 || redispatched > 0 || prospectsHealed > 0) {
					console.log(
						`[heal] cycles healed=${healed} redispatched=${redispatched} prospects=${prospectsHealed}`,
					);
				}
			} catch (err) {
				console.error("[heal] pass failed:", err);
			}
		});
	};

	// Boot pass — non-blocking. Catches any orphans from a previous
	// process incarnation that died mid-crawl.
	runHealPass();

	// Recurring pass.
	setInterval(runHealPass, HEAL_INTERVAL_MS);

	console.log("✓ Audit-runner heal cron registered (60s interval)");

	// ── AnonymousLead + behavioral pixel cleanup cron ──
	const runLeadCleanup = async () => {
		await withLeadership("lead-cleanup", { ttlSec: 90 }, async () => {
		try {
			const result = await prisma.anonymousLead.deleteMany({
				where: {
					expiresAt: { lt: new Date() },
					// Never delete converted leads — they're linked to a real
					// User+Org and we keep them for audit history.
					status: { not: "converted" },
				},
			});

			// Also expire stale MiniAuditResults — the cache TTL is enforced
			// at lookup time but we delete rows past the cap to keep the
			// table bounded. We retain a 7-day grace window past expiresAt
			// so an admin can still inspect a recently-expired result.
			//
			// Also GC the R2 screenshot objects captured for those rows —
			// otherwise every purged free-audit lead orphans a JPEG. Read
			// the r2Key out of each doomed row's preview blob, batch-delete
			// from R2, then deleteMany the DB rows. R2 delete failures are
			// swallowed inside deleteScreenshots so a stuck object never
			// blocks the DB cleanup.
			const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
			const doomed = await prisma.miniAuditResult.findMany({
				where: { expiresAt: { lt: sevenDaysAgo } },
				select: { id: true, preview: true },
			});
			if (doomed.length > 0) {
				const keys: string[] = [];
				for (const row of doomed) {
					try {
						const preview = row.preview ? JSON.parse(row.preview) : null;
						const key = preview?.screenshot_r2_key;
						if (typeof key === "string" && key.length > 0) keys.push(key);
					} catch { /* malformed preview — no key to reclaim */ }
				}
				if (keys.length > 0) {
					try {
						const { deleteScreenshots } = await import("@/libs/r2-screenshots");
						await deleteScreenshots(keys);
					} catch (err) {
						console.warn("[lead-cleanup] R2 screenshot GC failed:", err instanceof Error ? err.message : err);
					}
				}
			}
			const purged = await prisma.miniAuditResult.deleteMany({
				where: { expiresAt: { lt: sevenDaysAgo } },
			});

			// Raw behavioral events are now STAGING, not storage. The
			// per-session aggregator deletes each session's raw rows ~35min
			// after it goes idle (BEHAVIORAL_AGGREGATE_PRUNE), and the
			// plan-tiered retention window (30/90d) lives on
			// BehavioralSessionAggregate instead — where it costs ~13x less.
			//
			// This is now only a BACKSTOP: raw rows older than 2 days that
			// still exist were never aggregated (malformed session, a tab
			// left open so the session never went idle, an aggregator
			// outage). Two days is far beyond the ~35min aggregation lag, so
			// it never races the aggregator, and it keeps the staging table
			// bounded even if aggregation stalls. Aggregated data is
			// unaffected — the aggregate is the retained copy.
			const RAW_STAGING_BACKSTOP_DAYS = 2;
			const totalPruned = (
				await prisma.rawBehavioralEvent.deleteMany({
					where: {
						receivedAt: {
							lt: new Date(Date.now() - RAW_STAGING_BACKSTOP_DAYS * 24 * 60 * 60 * 1000),
						},
					},
				})
			).count;
			// Previously accumulated and then dropped on the floor, so a
			// working prune and a silently failing one looked identical
			// from the logs. They must not.
			if (result.count > 0 || purged.count > 0 || totalPruned > 0) {
				console.log(
					`[lead-cleanup] leads=${result.count} miniAudits=${purged.count} behavioralEvents=${totalPruned}`,
				);
			}
		} catch (err) {
			console.error("[lead-cleanup] pass failed:", err);
		}
		});
	};

	// Boot pass — clears any leftovers from previous downtime
	runLeadCleanup();
	setInterval(runLeadCleanup, LEAD_CLEANUP_INTERVAL_MS);

	console.log("✓ Lead cleanup cron registered (1h interval)");

	// ── Audit-artifact retention + disk guard ──
	//
	// Added 2026-09-08 after the production database filled its 5 GB
	// volume and crash-looped for eight days. Cause: the audit pipeline
	// stores a full set of artifacts per cycle, and none of Evidence,
	// SurfaceRelation, AuditCycle or PageProbe had any prune at all. One
	// environment left on a 15-minute cadence wrote ~450 KB/cycle —
	// ~1.3 GB/month — until the disk ran out.
	//
	// Two jobs here, deliberately separate:
	//   1. Retention, which bounds the tables. Driven by the policy
	//      registry so the set of bounded tables is auditable in one
	//      place and enforced by check-invariants, rather than being
	//      whatever someone remembered to add to this cron.
	//   2. A disk guard, because the failure mode above was invisible.
	//      There was no signal between "fine" and "database down".
	//
	// DELETE alone does not return space to the OS — it only makes the
	// pages reusable. That is fine steady-state (the tables stop growing)
	// but it means a one-off VACUUM FULL is still needed after a large
	// backlog is cleared. The guard says so when it fires.
	// Windows live in src/libs/retention-policies.ts, not here, because a
	// list of tables in a cron body is exactly what nobody audits. That
	// file is enforced by a check-invariants rule: a new model fails the
	// build until someone declares what bounds it.
	const { RETENTION_POLICIES, NULLIFY_POLICIES } =
		await import("@/libs/retention-policies");

	const DB_SIZE_WARN_PCT = 70;
	const DB_SIZE_CRITICAL_PCT = 85;
	const VOLUME_MB = Number(process.env.DB_VOLUME_SIZE_MB || 5000);

	const runStorageRetention = async () => {
		await withLeadership("storage-retention", { ttlSec: 300 }, async () => {
			const cutoff = (days: number) =>
				new Date(Date.now() - days * 24 * 60 * 60 * 1000);
			const pruned: string[] = [];
			const failures: string[] = [];

			// Roll up friction BEFORE anything is pruned.
			//
			// The rollup counts what the raw timelines say. If it ran
			// after the BehavioralSessionAggregate pass, the day that
			// just aged out would be deleted before it was ever counted,
			// and the loss would be silent: the plan would simply show a
			// slightly smaller number with no error anywhere.
			//
			// Idempotent by (envId, day, path), so a double run from a
			// lease handover costs duplicated work, never duplicated
			// counts. That matters because the 300s lease above is not
			// enough for this loop past a few dozen environments; at
			// that point it needs its own job rather than a ride on the
			// retention pass. Casa Montelle's two days take ~3.5s.
			try {
				const { rollUpFriction } = await import(
					"../packages/strategy-plan/sections/friction-rollup"
				);
				const envs = await prisma.environment.findMany({
					where: { activated: true },
					select: { id: true },
				});
				let rolled = 0;
				for (const env of envs) {
					try {
						const r = await rollUpFriction(prisma, env.id);
						rolled += r.rowsWritten;
					} catch (err) {
						failures.push(
							`friction-rollup:${env.id}(${err instanceof Error ? err.message.split("\n")[0] : String(err)})`,
						);
					}
				}
				if (rolled > 0) pruned.push(`FrictionDailyRollup=${rolled}`);
			} catch (err) {
				failures.push(
					`friction-rollup(${err instanceof Error ? err.message.split("\n")[0] : String(err)})`,
				);
			}

			// Roll up traffic, for the same reason and in the same
			// place: it reads BehavioralSessionAggregate, so it has to
			// run before the day that just aged out is pruned.
			//
			// This one is the product's memory rather than a query
			// optimisation. Nine reviewers were asked to choose between
			// three delivery formats and five of them, independently,
			// named the same missing thing instead: the product cannot
			// remember what it said or what the number used to be.
			//
			// It starts today rather than when a screen needs it,
			// because this is the one asset that cannot be bought later.
			// Every day not stored is gone. 63 rows a day per
			// environment, measured.
			//
			// Idempotent by (envId, day, dimension, key), so a double
			// run from a lease handover costs duplicated work and never
			// duplicated counts.
			try {
				const { rollUpTraffic } = await import(
					"../packages/strategy-plan/sections/traffic-rollup"
				);
				const envs = await prisma.environment.findMany({
					where: { activated: true },
					select: { id: true, organizationId: true },
				});
				let rolled = 0;
				for (const env of envs) {
					try {
						// conversionModel decides what counts as the action,
						// so a lawyer's series is not judged on a checkout
						// he does not have.
						const profile = await prisma.businessProfile
							.findUnique({
								where: { organizationId: env.organizationId },
								select: { conversionModel: true },
							})
							.catch(() => null);
						const r = await rollUpTraffic(
							prisma,
							env.id,
							undefined,
							undefined,
							profile?.conversionModel ?? null,
						);
						rolled += r.rowsWritten;
					} catch (err) {
						failures.push(
							`traffic-rollup:${env.id}(${err instanceof Error ? err.message.split("\n")[0] : String(err)})`,
						);
					}
				}
				if (rolled > 0) pruned.push(`TrafficDailyRollup=${rolled}`);
			} catch (err) {
				failures.push(
					`traffic-rollup(${err instanceof Error ? err.message.split("\n")[0] : String(err)})`,
				);
			}

			// Drop payloads nothing can still read. Separate from
			// NULLIFY_POLICIES because its bound is not an age: it is
			// "not one of the recent cycles per environment", with an
			// age floor on top. carryEvidenceForward reads the cycle
			// before the running one, and a monthly-cadence customer's
			// previous cycle is always near the retention edge, so a
			// pure age cutoff cannot be safe for both them and an
			// hourly customer. See packages/evidence/prune-payloads.ts.
			try {
				const { pruneEvidencePayloads } = await import(
					"../packages/evidence/prune-payloads"
				);
				const res = await pruneEvidencePayloads(prisma);
				if (res.pruned > 0) pruned.push(`Evidence.payload=${res.pruned}`);
			} catch (err) {
				failures.push(
					`evidence-payload-prune(${err instanceof Error ? err.message.split("\n")[0] : String(err)})`,
				);
			}

			// Nullify FIRST, before the deletes.
			//
			// Blanking a fat column is a cheap indexed updateMany with a
			// bounded cost. Deleting AuditCycle rows cascades into
			// Evidence (620k rows and counting) and is the part of this
			// pass that can blow its time budget or get cut short by a
			// container restart. Running the cheap bounded work last
			// meant it was the work that got starved: production had
			// 3,188 cycles still carrying projectionsCache past their
			// 30-day nullify deadline, some 89 days old — surviving
			// until the 90-day row delete finally removed them, which is
			// 60 days of a 9.5 KB cache nobody can read.
			//
			// Neither loop depends on the other, so cheap-and-certain
			// goes first.
			for (const policy of NULLIFY_POLICIES) {
				try {
					const delegate = (prisma as any)[
						policy.model.charAt(0).toLowerCase() + policy.model.slice(1)
					];
					const res = await delegate.updateMany({
						where: {
							[policy.field]: { lt: cutoff(policy.days) },
							[policy.column]: { not: null },
						},
						data: { [policy.column]: null },
					});
					if (res.count > 0)
						pruned.push(`${policy.model}.${policy.column}=${res.count}`);
				} catch (err) {
					failures.push(
						`${policy.model}.${policy.column}(${err instanceof Error ? err.message.split("\n")[0] : String(err)})`,
					);
				}
			}

			// Ordered as declared: AuditCycle runs first so its cascade to
			// Evidence/Finding/Action leaves the later passes less to do.
			// That cascade only terminates in reasonable time because
			// Evidence.auditCycleId is indexed — see schema.prisma.
			for (const policy of RETENTION_POLICIES) {
				// One bad policy must not take the whole pass down with it;
				// a typo'd field would otherwise silently stop every table
				// after it from ever being pruned.
				try {
					const delegate = (prisma as any)[
						policy.model.charAt(0).toLowerCase() + policy.model.slice(1)
					];
					if (!delegate?.deleteMany) {
						failures.push(`${policy.model}(no delegate)`);
						continue;
					}
					const where = { [policy.field]: { lt: cutoff(policy.days) } };

					// Reclaim the blob before dropping the pointer to it.
					// Done first and deliberately non-fatally: a failed R2
					// delete leaves one orphan object, while skipping the row
					// delete would leave the table growing — the worse of the
					// two. Batched because DeleteObjects caps at 1000 keys.
					if (policy.r2KeyField) {
						try {
							const doomed = await delegate.findMany({
								where,
								select: { [policy.r2KeyField]: true },
							});
							const keys = doomed
								.map((r: any) => r[policy.r2KeyField!])
								.filter((k: unknown): k is string => typeof k === "string" && k.length > 0);
							if (keys.length > 0) {
								const { deleteScreenshots } = await import("@/libs/r2-screenshots");
								for (let i = 0; i < keys.length; i += 1000) {
									await deleteScreenshots(keys.slice(i, i + 1000));
								}
								pruned.push(`${policy.model}.r2=${keys.length}`);
							}
						} catch (err) {
							console.warn(
								`[storage-retention] R2 reclaim for ${policy.model} failed (rows still pruned, objects orphaned):`,
								err instanceof Error ? err.message : err,
							);
						}
					}

					const res = await delegate.deleteMany({ where });
					if (res.count > 0) pruned.push(`${policy.model}=${res.count}`);
				} catch (err) {
					failures.push(
						`${policy.model}(${err instanceof Error ? err.message.split("\n")[0] : String(err)})`,
					);
				}
			}


			if (pruned.length > 0) console.log(`[storage-retention] ${pruned.join(" ")}`);
			// Loud on failure. The behavioral prune that existed before this
			// counted rows into a variable it never logged, so a working pass
			// and a silently failing one were indistinguishable for months.
			if (failures.length > 0) {
				console.error(`[storage-retention] FAILED: ${failures.join(" ")}`);
			}

			// Disk guard. Runs even when retention throws above, because a
			// failing retention pass is exactly when the size matters.
			try {
				const rows = await prisma.$queryRaw<Array<{ mb: number }>>`
					SELECT pg_database_size(current_database()) / 1024 / 1024 AS mb
				`;
				const usedMb = Number(rows[0]?.mb ?? 0);
				const pct = Math.round((usedMb / VOLUME_MB) * 100);

				if (pct >= DB_SIZE_WARN_PCT) {
					const critical = pct >= DB_SIZE_CRITICAL_PCT;
					const line =
						`database at ${usedMb}MB of ${VOLUME_MB}MB (${pct}%)` +
						(critical
							? ". Retention alone will NOT recover this — DELETE frees pages for reuse but does not return them to the volume. A VACUUM FULL is required."
							: "");
					if (critical) console.error(`[storage-guard] CRITICAL: ${line}`);
					else console.warn(`[storage-guard] ${line}`);

					// A log line is not an alert. The 2026-09 outage ran for
					// eight days with the failure visible in logs the whole
					// time. Above the critical threshold this has to reach a
					// person, throttled to once per day so it stays readable.
					if (critical) {
						const admins = (process.env.ADMIN_EMAILS || "")
							.split(",")
							.map((e) => e.trim())
							.filter(Boolean);
						if (admins.length === 0) {
							console.error(
								"[storage-guard] ADMIN_EMAILS is unset — nobody is being told the disk is nearly full.",
							);
						} else {
							const { safeRedisCall } = await import("@/libs/redis");
							// NX+EX: the first caller of the day wins and the key
							// expires on its own. Null (Redis down) means we send —
							// a duplicate alert beats a missed one.
							const firstToday = await safeRedisCall(async (c) => {
								const key = `storage-guard:alerted:${new Date().toISOString().slice(0, 10)}`;
								return (await c.set(key, "1", "EX", 86400, "NX")) === "OK";
							});
							if (firstToday !== false) {
								const { notifyDirect } = await import("@/libs/notifications");
								for (const email of admins) {
									await notifyDirect({
										event: "activation_link" as any,
										to: { email },
										subject: `[Vestigio] Banco em ${pct}% do volume`,
										bodyHtml:
											`<p>O banco de produção está em <strong>${usedMb}MB de ${VOLUME_MB}MB (${pct}%)</strong>.</p>` +
											`<p>A retenção sozinha não recupera esse espaço: DELETE libera páginas para reuso mas não devolve ao volume. É preciso um VACUUM FULL.</p>` +
											`<p>Em setembro de 2026 esse mesmo cenário derrubou o banco por oito dias.</p>`,
										bodyText: `Banco em ${usedMb}MB de ${VOLUME_MB}MB (${pct}%). Retencao nao devolve espaco ao volume — rode VACUUM FULL.`,
										tag: "storage_guard",
									});
								}
								console.error(`[storage-guard] alerted ${admins.length} admin(s)`);
							}
						}
					}
				}
			} catch (err) {
				console.error("[storage-guard] size check failed:", err);
			}
		});
	};
	runStorageRetention();
	setInterval(runStorageRetention, LEAD_CLEANUP_INTERVAL_MS);
	console.log("✓ Storage retention + disk guard registered (1h interval)");

	// ── Behavioral session aggregation ──
	// MOVED to the worker (apps/audit-runner/worker-loop.ts). It is heavy DB
	// work and the web service pools through pgbouncer at
	// connection_limit=1, where prune-mode aggregation timed out fetching a
	// connection under load. The worker's pool (20) has room, and
	// withLeadership keeps it single-run. Left here as a pointer so the next
	// person looks in the right place.

	// ── Mini-audit followup 24h cron (Wave 22.8 #10 Move 2) ──
	// Para leads que rodaram o mini-audit, viram resultado, e
	// nao converteram em 24h. Manda 1 email "Voce viu N vazamentos
	// em [domain]. Faltam M." com link de volta ao /audit/result
	// que carrega o leadId pro localStorage, e o signup CTA dentro
	// pre-preenche email no /auth/signup (commit de3d757a).
	//
	// Filtros: status='audit_complete' + createdAt < now - 24h +
	// createdAt > now - 7d + followupSentAt IS NULL + email IS NOT NULL.
	// O 7d ceiling evita spammar leads frios; o NULL previne
	// duplicidade.
	const FOLLOWUP_WINDOW_MIN_MS = 24 * 60 * 60 * 1000;
	const FOLLOWUP_WINDOW_MAX_MS = 7 * 24 * 60 * 60 * 1000;
	const FOLLOWUP_BATCH_SIZE = 20;

	const runLeadFollowup24h = async () => {
		await withLeadership("lead-followup-24h", { ttlSec: 90 }, async () => {
			try {
				const now = Date.now();
				const candidates = await prisma.anonymousLead.findMany({
					where: {
						status: "audit_complete",
						followupSentAt: null,
						email: { not: null },
						domain: { not: null },
						miniAuditId: { not: null },
						createdAt: {
							lt: new Date(now - FOLLOWUP_WINDOW_MIN_MS),
							gt: new Date(now - FOLLOWUP_WINDOW_MAX_MS),
						},
					},
					select: {
						id: true,
						email: true,
						domain: true,
						locale: true,
						miniAuditId: true,
					},
					take: FOLLOWUP_BATCH_SIZE,
				});

				if (candidates.length === 0) return;

				const { sendMiniAuditFollowupEmail } = await import(
					"@/libs/notification-triggers"
				);

				let sent = 0;
				for (const lead of candidates) {
					try {
						const result = await prisma.miniAuditResult.findUnique({
							where: { id: lead.miniAuditId! },
							select: {
								visibleFindings: true,
								blurredFindings: true,
							},
						});
						if (!result) {
							// Marca enviado para nao reentrar — o lead expira
							// via lead-cleanup eventualmente.
							await prisma.anonymousLead.update({
								where: { id: lead.id },
								data: { followupSentAt: new Date() },
							});
							continue;
						}
						let visibleFindings: any[] = [];
						let blurredFindings: any[] = [];
						try {
							visibleFindings = JSON.parse(result.visibleFindings);
							blurredFindings = JSON.parse(result.blurredFindings);
						} catch {
							// Mal-formed cache row — mark sent so we skip it.
							await prisma.anonymousLead.update({
								where: { id: lead.id },
								data: { followupSentAt: new Date() },
							});
							continue;
						}
						const visibleCount = visibleFindings.length;
						const hiddenCount = blurredFindings.length;
						if (visibleCount === 0) continue;

						// Sum monthly impact from each visible negative finding
						// (positive findings carry impact=null).
						let totalMin = 0;
						let totalMax = 0;
						for (const f of visibleFindings) {
							if (!f?.impact) continue;
							totalMin += Number(f.impact.min_brl_cents ?? 0);
							totalMax += Number(f.impact.max_brl_cents ?? 0);
						}

						await sendMiniAuditFollowupEmail({
							email: lead.email!,
							domain: lead.domain!,
							leadId: lead.id,
							visibleCount,
							hiddenCount,
							totalImpactMin: totalMin,
							totalImpactMax: totalMax,
							locale: lead.locale ?? "pt-BR",
						});
						await prisma.anonymousLead.update({
							where: { id: lead.id },
							data: { followupSentAt: new Date() },
						});
						sent += 1;
					} catch (err) {
						console.error(
							`[lead-followup-24h] failed for lead ${lead.id}:`,
							err,
						);
					}
				}

				if (sent > 0) {
					console.log(
						`[lead-followup-24h] sent ${sent}/${candidates.length}`,
					);
				}
			} catch (err) {
				console.error("[lead-followup-24h] pass failed:", err);
			}
		});
	};

	runLeadFollowup24h();
	setInterval(runLeadFollowup24h, LEAD_CLEANUP_INTERVAL_MS);

	console.log("✓ Lead followup 24h cron registered (1h interval)");

	// ── Mini-audit pre-expiry warning (Wave 22.8 reta-final) ──
	// Segundo (e ultimo) email do funnel: vai a D+10 de createdAt, com
	// copy "expira em 4 dias" — urgencia REAL porque LEAD_TTL_DAYS=14.
	// Council-of-4-lenses rejeitou D+3 quando o usuario apontou que
	// "regeramos quando voce quiser" eh giveaway que mata a scarcity.
	// Filtros: status='audit_complete' + followupSentAt IS NOT NULL +
	// preExpirySentAt IS NULL + createdAt entre D+10 e D+13 ago.
	// O followupSentAt IS NOT NULL garante que so leads que receberam
	// o primeiro touchpoint recebem o segundo (consistencia narrativa).
	const PREEXPIRY_WINDOW_MIN_MS = 10 * 24 * 60 * 60 * 1000;
	const PREEXPIRY_WINDOW_MAX_MS = 13 * 24 * 60 * 60 * 1000;
	const PREEXPIRY_BATCH_SIZE = 20;

	const runLeadPreExpiryD10 = async () => {
		await withLeadership("lead-pre-expiry-d10", { ttlSec: 90 }, async () => {
			try {
				const now = Date.now();
				const candidates = await prisma.anonymousLead.findMany({
					where: {
						status: "audit_complete",
						followupSentAt: { not: null },
						preExpirySentAt: null,
						email: { not: null },
						domain: { not: null },
						miniAuditId: { not: null },
						createdAt: {
							lt: new Date(now - PREEXPIRY_WINDOW_MIN_MS),
							gt: new Date(now - PREEXPIRY_WINDOW_MAX_MS),
						},
					},
					select: {
						id: true,
						email: true,
						domain: true,
						locale: true,
						miniAuditId: true,
					},
					take: PREEXPIRY_BATCH_SIZE,
				});

				if (candidates.length === 0) return;

				const { sendMiniAuditPreExpiryEmail } = await import(
					"@/libs/notification-triggers"
				);

				let sent = 0;
				for (const lead of candidates) {
					try {
						const result = await prisma.miniAuditResult.findUnique({
							where: { id: lead.miniAuditId! },
							select: {
								visibleFindings: true,
								blurredFindings: true,
							},
						});
						if (!result) {
							await prisma.anonymousLead.update({
								where: { id: lead.id },
								data: { preExpirySentAt: new Date() },
							});
							continue;
						}
						let visibleFindings: any[] = [];
						let blurredFindings: any[] = [];
						try {
							visibleFindings = JSON.parse(result.visibleFindings);
							blurredFindings = JSON.parse(result.blurredFindings);
						} catch {
							await prisma.anonymousLead.update({
								where: { id: lead.id },
								data: { preExpirySentAt: new Date() },
							});
							continue;
						}
						const visibleCount = visibleFindings.length;
						const hiddenCount = blurredFindings.length;
						if (visibleCount === 0) continue;

						let totalMin = 0;
						let totalMax = 0;
						for (const f of visibleFindings) {
							if (!f?.impact) continue;
							totalMin += Number(f.impact.min_brl_cents ?? 0);
							totalMax += Number(f.impact.max_brl_cents ?? 0);
						}

						await sendMiniAuditPreExpiryEmail({
							email: lead.email!,
							domain: lead.domain!,
							leadId: lead.id,
							visibleCount,
							hiddenCount,
							totalImpactMin: totalMin,
							totalImpactMax: totalMax,
							locale: lead.locale ?? "pt-BR",
						});
						await prisma.anonymousLead.update({
							where: { id: lead.id },
							data: { preExpirySentAt: new Date() },
						});
						sent += 1;
					} catch (err) {
						console.error(
							`[lead-pre-expiry-d10] failed for lead ${lead.id}:`,
							err,
						);
					}
				}

				if (sent > 0) {
					console.log(
						`[lead-pre-expiry-d10] sent ${sent}/${candidates.length}`,
					);
				}
			} catch (err) {
				console.error("[lead-pre-expiry-d10] pass failed:", err);
			}
		});
	};

	runLeadPreExpiryD10();
	setInterval(runLeadPreExpiryD10, LEAD_CLEANUP_INTERVAL_MS);

	console.log("✓ Lead pre-expiry D+10 cron registered (1h interval)");

	// ── Behavioral ingest rate-limit prune (Wave 0.2) ──
	const { pruneRateBuckets } = await import("@/libs/behavioral-ingest");
	setInterval(() => {
		try {
			pruneRateBuckets();
		} catch (err) {
			console.error("[behavioral-ingest] rate prune failed:", err);
		}
	}, RATE_PRUNE_INTERVAL_MS);

	console.log("✓ Behavioral rate-limit prune cron registered (5m interval)");

	// ── Inactivity pause cron (Wave 5 Fase 2) ──
	// Auto-pauses continuous audits for envs the customer hasn't opened in
	// 14 days. A NotificationLog row is inserted so the owner gets an email
	// explaining the pause. When they come back, the layout's resume hook
	// clears the flag and dispatches a catch-up cycle.
	//
	// Demo orgs are exempt — they must stay live so sales surfaces don't
	// fall back to empty state.
	const runInactivityPause = async () => {
		await withLeadership("inactivity-pause", { ttlSec: 90 }, async () => {
		try {
			const { INACTIVITY_PAUSEABLE_ORG_FILTER } = await import(
				"@/libs/inactivity-pause-policy"
			);
			const cutoff = new Date(Date.now() - INACTIVITY_THRESHOLD_MS);
			// Find candidate envs (activated, not already paused, idle past
			// the threshold, and not belonging to a demo org). Null
			// lastAccessedAt counts as "never accessed" → also eligible after
			// creation + threshold. We gate on activated=true so we never
			// pause something that hasn't had a real cycle yet.
			//
			// Wave 5 Fase 2 fix (#11): use an explicit `in` list instead of
			// `not: "demo"`. Prisma `not` semantics include null rows, so
			// any legacy org with `orgType=null` would be auto-paused. The
			// schema default is "customer" but pre-migration rows may be
			// null. Listing only the orgTypes we DO want to pause is safer.
			const candidates = await prisma.environment.findMany({
				where: {
					activated: true,
					continuousPaused: false,
					OR: [
						{ lastAccessedAt: { lt: cutoff } },
						{ lastAccessedAt: null, createdAt: { lt: cutoff } },
					],
					// A paying, active org is never paused for being quiet.
					// See src/libs/inactivity-pause-policy.ts — this pause
					// stops the probe cron too, so it takes an environment
					// fully dark, which is not a thing to do to someone who
					// pays us to watch their site while they are not looking.
					organization: INACTIVITY_PAUSEABLE_ORG_FILTER,
				},
				select: {
					id: true,
					organizationId: true,
					domain: true,
					organization: {
						select: { name: true, ownerId: true },
					},
				},
				take: 50, // batch cap — long tail catches up on the next hour
			});

			// Second round-trip: resolve owner emails. Organization.ownerId is
			// a plain string field, not a Prisma relation, so we can't nest
			// the select. A single IN query is fine at batch=50 and gives us
			// the email needed on NotificationLog.recipient so the dispatcher
			// has something real to send to.
			const ownerIds = Array.from(
				new Set(
					candidates
						.map((c) => c.organization?.ownerId)
						.filter((id): id is string => Boolean(id)),
				),
			);
			const ownerEmailsById = new Map<string, string | null>();
			if (ownerIds.length > 0) {
				const owners = await prisma.user.findMany({
					where: { id: { in: ownerIds } },
					select: { id: true, email: true },
				});
				for (const u of owners) {
					ownerEmailsById.set(u.id, u.email);
				}
			}

			if (candidates.length === 0) return;

			for (const env of candidates) {
				// Wave 5 Fase 2 fix (H4): skip rows whose organization
				// relation is somehow null (stale FK, soft-delete artifact)
				// — otherwise `recipient: "unknown"` poisons NotificationLog.
				if (!env.organization?.ownerId) {
					console.warn(
						`[inactivity-pause] skipping env=${env.id} (no owner resolvable)`,
					);
					continue;
				}
				const ownerEmail = ownerEmailsById.get(env.organization.ownerId) ?? null;
				try {
					await prisma.environment.update({
						where: { id: env.id },
						// pausedReason lets the admin UI and the resume path tell
						// this apart from a site_dead pause (probe-runner).
						data: { continuousPaused: true, pausedReason: "inactivity" },
					});
					// Record the event via NotificationLog so the dispatcher
					// cron (notification-dispatcher.ts) can deliver a real
					// email. We don't send inline here — NotificationLog is
					// the queue/record, the dispatcher drains it. Keeps this
					// cron fast and idempotent.
					//
					// If ownerEmail is null (user deleted their email or the
					// owner is a platform shell without email) we still write
					// the row as `skipped` but the dispatcher will fail-fast
					// on the invalid recipient and surface the bad data via
					// errorMsg instead of burning API calls on null sends.
					await prisma.notificationLog.create({
						data: {
							userId: env.organization.ownerId,
							channel: "email",
							event: "inactivity_pause",
							recipient: ownerEmail || "",
							subject: `Audits paused for ${env.domain}`,
							status: "skipped", // actual send is handled downstream
							provider: "internal",
						},
					});
					console.log(
						`[inactivity-pause] paused env=${env.id} domain=${env.domain} org=${env.organizationId} notify=${ownerEmail ? "queued" : "skipped-no-email"}`,
					);
				} catch (err) {
					console.error(
						`[inactivity-pause] failed to pause env=${env.id}:`,
						err,
					);
				}
			}
		} catch (err) {
			console.error("[inactivity-pause] pass failed:", err);
		}
		});
	};

	// Boot pass — catch anything missed while the process was down.
	runInactivityPause();
	setInterval(runInactivityPause, INACTIVITY_PAUSE_INTERVAL_MS);
	console.log("✓ Inactivity pause cron registered (1h interval, 14d threshold)");

	// ── Silent-environment watch ──
	//
	// The heal cron watches cycles that HANG. Nothing watched for
	// cycles that never start, and that is the failure that actually
	// happened: Casa Montelle, a paying Max customer, produced 160
	// cycles on 2026-10-09 and then nothing of any kind until 10-14.
	// Four days, ended only because the owner happened to open the
	// app. The gap was visible the whole time, but only to someone
	// grouping cycles per day per environment, which nobody was doing.
	//
	// A log line is not an alert — the same lesson the storage guard
	// below already carries — so this reaches a person, throttled to
	// once per day per environment so a long outage stays readable.
	const runSilenceWatch = async () => {
		await withLeadership("silence-watch", { ttlSec: 90 }, async () => {
			try {
				const { findSilentEnvironments } = await import("@/libs/silent-environment");
				const findings = await findSilentEnvironments(prisma);
				if (findings.length === 0) return;

				for (const f of findings) {
					console.error(
						`[silence-watch] ${f.kind.toUpperCase()} ${f.domain ?? f.envId}: ${f.detail}`,
					);
				}

				const admins = (process.env.ADMIN_EMAILS || "")
					.split(",")
					.map((e) => e.trim())
					.filter(Boolean);
				if (admins.length === 0) {
					console.error(
						"[silence-watch] ADMIN_EMAILS is unset — nobody is being told a customer stopped being analysed.",
					);
					return;
				}

				const { safeRedisCall } = await import("@/libs/redis");
				const { notifyDirect } = await import("@/libs/notifications");
				const today = new Date().toISOString().slice(0, 10);

				for (const f of findings) {
					// NX+EX per environment: the first detection of the day
					// wins and the key expires on its own. Null (Redis down)
					// means we send, because a duplicate alert beats a
					// missed one.
					const firstToday = await safeRedisCall(async (c) => {
						const key = `silence-watch:${f.envId}:${today}`;
						return (await c.set(key, "1", "EX", 86400, "NX")) === "OK";
					});
					if (firstToday === false) continue;

					const label = f.domain ?? f.envId;
					for (const email of admins) {
						await notifyDirect({
							event: "activation_link" as any,
							to: { email },
							subject: `[Vestigio] ${label} parou de ser analisado`,
							bodyHtml:
								`<p><strong>${label}</strong> não está mais produzindo ciclos.</p>` +
								`<p>${f.detail}</p>` +
								`<p>Último ciclo: ${f.hoursSinceLastCycle === null ? "nunca" : `${f.hoursSinceLastCycle}h atrás`}. ` +
								`O limite para este plano é ${f.thresholdHours}h de silêncio total.</p>` +
								`<p>Em outubro de 2026 um cliente pagante ficou quatro dias sem análise nenhuma, ` +
								`e só voltou porque o dono abriu o app por acaso.</p>`,
						});
					}
				}
			} catch (err) {
				console.error("[silence-watch] pass failed:", err);
			}
		});
	};
	runSilenceWatch();
	setInterval(runSilenceWatch, SILENCE_WATCH_INTERVAL_MS);
	console.log("✓ Silent-environment watch registered (1h interval)");

	// ── Audit scheduler cron (Wave 5 Fase 3) ──
	// Hourly leader-elected pass. Walks every activated env, checks
	// plan cadence, enqueues hot/warm/cold cycles as they come due.
	// See apps/audit-runner/scheduler.ts for the per-env decision logic.
	const { runSchedulerPass } = await import("../apps/audit-runner/scheduler");
	const runScheduler = async () => {
		await withLeadership("audit-scheduler", { ttlSec: 90 }, async () => {
			try {
				const result = await runSchedulerPass();
				if (result.cyclesEnqueued > 0) {
					console.log(
						`[audit-scheduler] pass: evaluated=${result.envsEvaluated} enqueued=${result.cyclesEnqueued} hot=${result.enqueuedByType.hot} warm=${result.enqueuedByType.warm} cold=${result.enqueuedByType.cold}`,
					);
				}
			} catch (err) {
				console.error("[audit-scheduler] pass failed:", err);
			}
		});
	};
	// Boot pass — catch anything that was due while the process was
	// down, but do it async so we don't block startup.
	runScheduler();
	setInterval(runScheduler, SCHEDULER_INTERVAL_MS);
	console.log("✓ Audit scheduler cron registered (1h interval)");

	// ── Probe cron (Wave 21.2) ──
	// Plan-cadence probing of critical pages. The cron tick is 60s but
	// each env's actual cadence is enforced inside runProbeCronPass via
	// the probeLastRunAt debounce (max=5min, pro=15min, vestigio=60min).
	// On hash diff vs prior probe, the cron enqueues a targeted audit
	// cycle via the audit-cycle-queue with scopeJson pointing at the
	// changed URL — the audit-runner reads scopeJson and routes to
	// engine.run({ scope: { kind: 'targeted', url } }).
	const { runProbeCronPass } = await import("../apps/probe-runner/cron-pass");
	const runProbe = async () => {
		await withLeadership("probe-cron", { ttlSec: 90 }, async () => {
			try {
				const r = await runProbeCronPass(prisma);
				if (r.envsProbed > 0 || r.changesDetected > 0) {
					console.log(
						`[probe-cron] scanned=${r.envsScanned} probed=${r.envsProbed} skipped=${r.envsSkipped} changes=${r.changesDetected} enqueued=${r.cyclesEnqueued} errors=${r.errors} took=${r.durationMs}ms`,
					);
				}
			} catch (err) {
				console.error("[probe-cron] pass failed:", err);
			}
		});
	};
	// No boot pass — every env's debounce is the source of truth, and
	// the first tick lands within 60s anyway. Skipping boot avoids a
	// surge of probes on every restart.
	setInterval(runProbe, PROBE_INTERVAL_MS);
	console.log("✓ Probe cron registered (60s tick; per-env cadence via debounce)");

	// ── MP PIX dunning cron ──
	// Hourly leader-elected pass that issues fresh PIX charges, fires
	// 5d/2d/0d reminder emails, and suspends orgs that hit D+14 past
	// dueAt without an approved payment. Card-recurring users are
	// skipped (MP handles those via authorized_payment events).
	const { runMpDunningSweep } = await import("../apps/audit-runner/dunning-pix");
	const runDunning = async () => {
		await withLeadership("mp-pix-dunning", { ttlSec: 90 }, async () => {
			try {
				const r = await runMpDunningSweep();
				if (r.remindersSent > 0 || r.chargesCreated > 0 || r.suspended > 0) {
					console.log(
						`[mp-pix-dunning] users=${r.usersEvaluated} charges=${r.chargesCreated} reminders=${r.remindersSent} suspended=${r.suspended}`,
					);
				}
			} catch (err) {
				console.error("[mp-pix-dunning] sweep failed:", err);
			}
		});
	};
	runDunning();
	setInterval(runDunning, SCHEDULER_INTERVAL_MS);
	console.log("✓ MP PIX dunning cron registered (1h interval)");

	// ── Notification dispatcher cron ──
	// Drains NotificationLog rows queued with status="skipped". The only
	// current producer is the inactivity-pause cron above; future producers
	// (trial ending warnings, plan downgrades, etc.) plug in via the
	// buildEmailBody switch in notification-dispatcher.ts.
	const { runNotificationDispatcher } = await import("./libs/notification-dispatcher");
	const runDispatcher = async () => {
		await withLeadership(
			"notification-dispatcher",
			{ ttlSec: 60 },
			async () => {
				try {
					const result = await runNotificationDispatcher();
					if (result.sent > 0 || result.failed > 0 || result.dropped > 0) {
						console.log(
							`[notification-dispatcher] pass: evaluated=${result.evaluated} sent=${result.sent} failed=${result.failed} dropped=${result.dropped}`,
						);
					}
				} catch (err) {
					console.error("[notification-dispatcher] pass failed:", err);
				}
			},
		);
	};
	// Boot pass — drain anything queued while the process was down.
	runDispatcher();
	setInterval(runDispatcher, NOTIFICATION_DISPATCHER_INTERVAL_MS);
	console.log("✓ Notification dispatcher cron registered (5m interval)");

	// ── Product telemetry crons (3.16) ──────────────────────────

	const ENGAGEMENT_SCORE_INTERVAL_MS = 60 * 60 * 1000; // 1 hour
	const PRODUCT_EVENT_PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000; // 24 hours

	const { computeEngagementScores, pruneOldProductEvents } = await import(
		"@/libs/product-telemetry"
	);

	// Engagement score computation — hourly, leader-elected
	const runEngagementScore = async () => {
		await withLeadership(
			"engagement-score",
			{ ttlSec: 120 },
			async () => {
				try {
					const result = await computeEngagementScores();
					if (result.envsScored > 0) {
						console.log(
							`[engagement-score] scored ${result.envsScored} envs, avg=${result.avgScore.toFixed(1)}`,
						);
					}
				} catch (err) {
					console.error("[engagement-score] pass failed:", err);
				}
			},
		);
	};
	runEngagementScore(); // boot pass
	setInterval(runEngagementScore, ENGAGEMENT_SCORE_INTERVAL_MS);
	console.log("✓ Engagement score cron registered (1h interval)");

	// Product event pruning — daily, 90-day retention, leader-elected
	const runProductEventPrune = async () => {
		await withLeadership(
			"product-event-prune",
			{ ttlSec: 120 },
			async () => {
				try {
					const result = await pruneOldProductEvents(90);
					if (result.count > 0) {
						console.log(
							`[product-event-prune] deleted ${result.count} events older than 90 days`,
						);
					}
				} catch (err) {
					console.error("[product-event-prune] pass failed:", err);
				}
			},
		);
	};
	runProductEventPrune(); // boot pass
	setInterval(runProductEventPrune, PRODUCT_EVENT_PRUNE_INTERVAL_MS);
	console.log("✓ Product event prune cron registered (24h interval)");

	// ── Inventory orphan hard-delete cron ──
	// Daily, leader-elected. Hard-deletes PageInventoryItem rows that
	// were soft-deleted (removedAt set) more than 60 days ago. The
	// 60-day grace window lets a page be "resurrected" if the customer
	// reinstates a removed URL — beyond that, the row is genuinely dead.
	const INVENTORY_PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000; // 24 hours
	const INVENTORY_PRUNE_GRACE_MS = 60 * 24 * 60 * 60 * 1000; // 60 days
	const runInventoryPrune = async () => {
		await withLeadership(
			"inventory-orphan-prune",
			{ ttlSec: 120 },
			async () => {
				try {
					const cutoff = new Date(Date.now() - INVENTORY_PRUNE_GRACE_MS);
					const result = await prisma.pageInventoryItem.deleteMany({
						where: { removedAt: { lt: cutoff } },
					});
					if (result.count > 0) {
						console.log(
							`[inventory-orphan-prune] hard-deleted ${result.count} rows (removed > 60d ago)`,
						);
					}
				} catch (err) {
					console.error("[inventory-orphan-prune] pass failed:", err);
				}
			},
		);
	};
	runInventoryPrune(); // boot pass — drain anything past cutoff
	setInterval(runInventoryPrune, INVENTORY_PRUNE_INTERVAL_MS);
	console.log("✓ Inventory orphan prune cron registered (24h interval, 60d grace)");

	// ── 21.5: Monthly value-caught report ──
	// Daily-with-idempotency cron. Each tick covers the prior calendar
	// month and only fires within the first 7 days of the new month.
	// The NotificationLog `tag` field is the dedup key, so re-runs are
	// safe even without a leader-elected lock (we still scope-lock for
	// concurrent-replica protection).
	const { runMonthlyValueCaughtPass } = await import("./libs/value-caught-monthly");
	const runValueCaughtMonthly = async () => {
		await withLeadership(
			"value-caught-monthly",
			{ ttlSec: 300 },
			async () => {
				try {
					const r = await runMonthlyValueCaughtPass();
					if (r.envsEvaluated > 0 || r.reportsSent > 0) {
						console.log(
							`[value-caught-monthly] envs=${r.envsEvaluated} sent=${r.reportsSent} skipped=${r.skipped} errors=${r.errors}`,
						);
					}
				} catch (err) {
					console.error("[value-caught-monthly] pass failed:", err);
				}
			},
		);
	};
	// Run once per day. The internal early-month gate inside the pass
	// is what limits actual delivery to days 1-7 of each month.
	const VALUE_CAUGHT_INTERVAL_MS = 24 * 60 * 60 * 1000;
	// Boot pass — catches early-month customers if the previous process
	// missed the window (e.g. deploy at 23:59 on day 1).
	runValueCaughtMonthly();
	setInterval(runValueCaughtMonthly, VALUE_CAUGHT_INTERVAL_MS);
	console.log("✓ Value-caught monthly cron registered (24h interval, fires days 1-7 of each month)");

	// ── 22.6 Step 5: Monthly Strategy Plan cron ──
	// Daily-with-idempotency. The pass itself only runs work in days
	// 1–7 of the current month. Idempotency via the
	// MonthlyStrategyPlan unique constraint (envId, month) — the pass
	// skips envs whose plan already exists (unless archived).
	const { runMonthlyStrategyPlanPass } = await import(
		"./libs/strategy-plan-monthly"
	);
	const runStrategyPlanMonthly = async () => {
		// The v1 plan is retired. Measured before switching it off: the
		// chain feeding it was still burning ~US$ 0.52/day for a
		// document nobody will open again. Reversible with
		// V1_PLAN_ENABLED=true.
		const { isV1PlanEnabled } = await import("./libs/v1-plan-flag");
		if (!isV1PlanEnabled()) return;
		await withLeadership(
			"strategy-plan-monthly",
			{ ttlSec: 600 }, // generation runs LLM calls — 5min is too tight
			async () => {
				try {
					const r = await runMonthlyStrategyPlanPass();
					if (r.envsEvaluated > 0 || r.plansGenerated > 0) {
						console.log(
							`[strategy-plan-monthly] envs=${r.envsEvaluated} generated=${r.plansGenerated} skipped=${r.skipped} errors=${r.errors}`,
						);
					}
				} catch (err) {
					console.error("[strategy-plan-monthly] pass failed:", err);
				}
			},
		);
	};
	const STRATEGY_PLAN_INTERVAL_MS = 24 * 60 * 60 * 1000;
	runStrategyPlanMonthly();
	setInterval(runStrategyPlanMonthly, STRATEGY_PLAN_INTERVAL_MS);
	console.log(
		"✓ Strategy-plan monthly cron registered (24h interval; v1 plan retired, gated by V1_PLAN_ENABLED)",
	);

	// ── 3.13: Daily digest email ──
	const { sendDailyDigests } = await import("./libs/cycle-digest");
	const runDigest = async () => {
		await withLeadership(
			"daily-digest",
			{ ttlSec: 300 },
			async () => {
				try {
					const { sent, skipped } = await sendDailyDigests();
				} catch (err) {
					console.error("[daily-digest] pass failed:", err);
				}
			},
		);
	};
	// Don't run on boot — first digest fires after 24h
	setInterval(runDigest, DIGEST_INTERVAL_MS);
	console.log("✓ Daily digest cron registered (24h interval)");

	// ── Weekly traffic-move alert ──
	//
	// The twenty-persona review scored "would you pay again in month
	// two" lowest in sixteen of twenty responses, and every one of them
	// gave the same reason: month two shows the same table. This is the
	// part that is only true this week.
	//
	// Monday because that is literally what was asked for: the operator
	// with the biggest spend of the twenty described his own ritual as a
	// Monday traffic meeting and said a monthly page "não chega na hora
	// da decisão". Checked hourly and gated on the weekday, the same
	// shape the monthly strategy-plan cron uses, so a deploy at any hour
	// of Monday still catches it. The dedupe tag carries the ISO week,
	// so it fires once per environment per week regardless of ticks.
	const { sendTrafficMoveAlerts } = await import("./libs/traffic-move-alert");
	const runTrafficMoves = async () => {
		// 1 = Monday, in the server's local zone, which is America/Sao_Paulo
		// for this deployment.
		if (new Date().getDay() !== 1) return;
		await withLeadership("traffic-move-alert", { ttlSec: 600 }, async () => {
			try {
				const { sent, skipped, silent } = await sendTrafficMoveAlerts();
				console.log(
					`[traffic-move] sent=${sent} silent=${silent} skipped=${skipped}`,
				);
			} catch (err) {
				console.error("[traffic-move] pass failed:", err);
			}
		});
	};
	const TRAFFIC_MOVE_INTERVAL_MS = 60 * 60 * 1000;
	setInterval(runTrafficMoves, TRAFFIC_MOVE_INTERVAL_MS);
	console.log("✓ Weekly traffic-move cron registered (hourly tick, fires Mondays)");

	// ── Settling our own verdicts ──
	//
	// Measured on the live account: twelve verdicts issued, zero
	// settled. The cause was not the operator. `scoreVerdicts` was
	// reachable from exactly one place, the GET of
	// /api/traffic-statement, so a prediction could only be graded by
	// the customer opening the screen, and 3 of 40 owners open a panel
	// in a given week. The clock on the only thing that makes this
	// product defensible was wired to the rarest event in the system,
	// and the empty board was being misread as "nobody acted".
	//
	// No weekday gate: a verdict becomes gradeable DAYS_BEFORE_SCORING
	// days after it was issued, which lands on whatever day it lands on,
	// and waiting for Monday would add up to six days to the one number
	// the product is judged by. Hourly is fine because the pass only
	// touches rows whose outcome is still null and skips accounts with
	// nothing to settle.
	const { settlePendingVerdicts } = await import("./libs/verdict-settlement");
	const runVerdictSettlement = async () => {
		await withLeadership("verdict-settlement", { ttlSec: 600 }, async () => {
			try {
				const { environments, settled, failed } = await settlePendingVerdicts();
				if (environments > 0) {
					console.log(
						`[verdict-settlement] envs=${environments} settled=${settled} failed=${failed}`,
					);
				}
			} catch (err) {
				console.error("[verdict-settlement] pass failed:", err);
			}
		});
	};
	const VERDICT_SETTLEMENT_INTERVAL_MS = 60 * 60 * 1000;
	setInterval(runVerdictSettlement, VERDICT_SETTLEMENT_INTERVAL_MS);
	console.log("✓ Verdict settlement cron registered (hourly tick)");
}
