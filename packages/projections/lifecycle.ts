// ──────────────────────────────────────────────
// Finding lifecycle — Wave 20.4 (Modelo B)
//
// Computes cross-cycle status transitions for FindingProjection.
// Replaces the dormant Decision-level lifecycle described in the
// original DECISION_ENGINE.md (April 2025) which never made it to
// the UI.
//
// ── Why this lives here ──────────────────────
//
// The projection engine produces a fresh `FindingProjection[]` per
// cycle. That tells us what's true RIGHT NOW. To answer "did this
// problem appear this cycle, or has it been there for weeks?" we
// need to match each current finding against the previous cycle's
// findings by stable identity, then compute the transition.
//
// Identity = (environmentId, inferenceKey, surface). Cycle ref is
// NOT part of identity — that's what changes between cycles.
//
// The Finding table keeps ONE row per inferenceKey and joins the
// surfaces of the others into it ("/cart, /pricing"), so the surface we
// read back is often not one we wrote. When the exact match fails, the
// same inferenceKey is the same problem. Without that second try the
// problem left as 'resolved' and came back as 'created' in one cycle.
//
// ── Absence ──────────────────────────────────
//
// "It is not in this cycle" has three meanings, and only one is good
// news:
//
//   cleared    we looked and it is gone → resolved (phantom row)
//   unseen     we did not look → stays open exactly as it was
//   withdrawn  we can no longer prove it was ever true → leaves without
//              a trace, because calling it solved would be a false win
//
// Hot and warm cycles read a few pages, so by default absence there is
// 'unseen'. Only a comprehensive cycle clears by absence. A detector
// that knows better says so through `outcomeFor`.
//
// ── Status transitions ───────────────────────
//
//   (no prior)             present → created
//   created  (cycles_seen<3) present → created (cycles_seen + 1)
//   created  (cycles_seen>=3) present, confidence stable/rising → confirmed
//   confirmed              present, confidence drops >20% → stale
//   stale                  present, confidence recovers above prior → confirmed
//   any                    absent in current cycle  → see "Absence" above
//   resolved               present again → regressed
//   regressed              present (2 cycles in a row) → created (reset)
//
// ── Resolved findings as phantom rows ────────
//
// When a finding present in the prior cycle is ABSENT in the
// current cycle, applyLifecycle() emits a synthetic FindingProjection
// carrying the prior cycle's data with status='resolved'. The phantom
// is persisted to this cycle's Finding table so the value-caught
// report (Wave 21.5) is a simple SQL query on `status='resolved'`.
//
// The UI lists active findings by filtering `status !== 'resolved'`.
// ──────────────────────────────────────────────

import type { FindingProjection } from "./types";

const CONFIRMED_AFTER_CYCLES = 3;
const STALE_CONFIDENCE_DROP = 20;
const REGRESSED_RESET_AFTER_CYCLES = 2;

export interface PriorFindingState {
  inference_key: string;
  surface: string;
  status: FindingProjection['status'];
  cycles_seen: number;
  confidence: number;
  /** Full prior projection — used to materialize phantom 'resolved'
   *  rows when the finding is absent in the current cycle. */
  projection: FindingProjection;
}

export type AbsenceOutcome = 'cleared' | 'unseen' | 'withdrawn';

export interface LifecycleOptions {
  /** The cycle read the whole site, so absence proves something. */
  comprehensive: boolean;
  /** A detector's own answer for a problem it did not report this time.
   *  Undefined falls back to the rule for the cycle type. */
  outcomeFor?: (prior: FindingProjection) => AbsenceOutcome | undefined;
  /** Timestamp for status_changed_at when a transition fires. */
  now?: Date;
}

export interface LifecycleResult {
  /** Current cycle's findings, each stamped with computed status +
   *  status_changed_at + cycles_seen. */
  findings: FindingProjection[];
  /** Phantom 'resolved' rows emitted for findings that were in the
   *  prior cycle but absent in the current one. These are persisted
   *  to this cycle alongside the active findings so the lifecycle
   *  index stays complete. */
  resolved: FindingProjection[];
  /** Open findings of the prior cycle this one did not look at. */
  carried: FindingProjection[];
  /** How many current findings continue one from the prior cycle. */
  matched: number;
}

/**
 * Apply lifecycle transitions. Pure function — no I/O. The caller
 * provides the prior cycle's finding state as a precomputed map; the
 * Prisma store handles the loading.
 *
 * @param current  this cycle's freshly-projected findings
 * @param prior    prior cycle's findings indexed by `${inferenceKey}::${surface}`
 */
export function applyLifecycle(
  current: FindingProjection[],
  prior: Map<string, PriorFindingState>,
  { comprehensive, outcomeFor, now = new Date() }: LifecycleOptions,
): LifecycleResult {
  const nowIso = now.toISOString();
  const stamped: FindingProjection[] = [];
  let matched = 0;

  const priorByInference = new Map<string, PriorFindingState>();
  for (const state of prior.values()) {
    const known = priorByInference.get(state.inference_key);
    // An open row says more about the present than a resolved one.
    if (!known || (known.status === 'resolved' && state.status !== 'resolved')) {
      priorByInference.set(state.inference_key, state);
    }
  }

  for (const f of current) {
    const priorState = prior.get(makeIdentityKey(f)) ?? priorByInference.get(f.inference_key);

    if (priorState) {
      matched++;
      stamped.push(transitionFromPrior(f, priorState, nowIso));
    } else {
      // First time seeing this finding instance.
      stamped.push({
        ...f,
        status: 'created',
        status_changed_at: nowIso,
        cycles_seen: 1,
      });
    }
  }

  const presentKeys = new Set(current.map((f) => f.inference_key));
  const resolved: FindingProjection[] = [];
  const carried: FindingProjection[] = [];
  for (const priorState of prior.values()) {
    if (presentKeys.has(priorState.inference_key)) continue;
    // Skip prior rows that were ALREADY resolved — we don't keep
    // re-emitting them every cycle. A resolved row from cycle N-1
    // doesn't need to live again in cycle N.
    if (priorState.status === 'resolved') continue;

    const outcome =
      outcomeFor?.(priorState.projection) ?? (comprehensive ? 'cleared' : 'unseen');
    if (outcome === 'withdrawn') continue;
    if (outcome === 'unseen') {
      const changeClass = priorState.projection.change_class;
      carried.push({
        ...priorState.projection,
        status: priorState.status,
        cycles_seen: priorState.cycles_seen,
        // It was news in the cycle that found it, not in this one.
        change_class:
          changeClass === 'new_issue' || changeClass === 'regression' ? 'stable_risk' : changeClass,
      });
      continue;
    }
    resolved.push({
      ...priorState.projection,
      status: 'resolved',
      status_changed_at: nowIso,
      // cycles_seen freezes at whatever the prior had — the finding
      // doesn't accumulate cycles after it resolves.
      cycles_seen: priorState.cycles_seen,
    });
  }

  return { findings: stamped, resolved, carried, matched };
}

/**
 * Stable identity key: `${inferenceKey}::${surface}`. Surface is
 * normalized lightly (trailing slash stripped) so /pricing and
 * /pricing/ match. environmentId scoping is handled by the loader,
 * not the key.
 */
export function makeIdentityKey(
  f: { inference_key: string; surface: string | null | undefined },
): string {
  const surface = (f.surface || '').replace(/\/$/, '') || '/';
  return `${f.inference_key}::${surface}`;
}

function transitionFromPrior(
  current: FindingProjection,
  prior: PriorFindingState,
  nowIso: string,
): FindingProjection {
  const priorStatus = prior.status;
  const cyclesSeenNext = prior.cycles_seen + 1;
  const confidenceDelta = current.confidence - prior.confidence;

  let nextStatus: FindingProjection['status'];
  let stamp = false;

  switch (priorStatus) {
    case 'created':
      if (cyclesSeenNext >= CONFIRMED_AFTER_CYCLES && confidenceDelta >= -STALE_CONFIDENCE_DROP) {
        nextStatus = 'confirmed';
        stamp = true;
      } else if (confidenceDelta < -STALE_CONFIDENCE_DROP) {
        nextStatus = 'stale';
        stamp = true;
      } else {
        nextStatus = 'created';
      }
      break;

    case 'confirmed':
      if (confidenceDelta < -STALE_CONFIDENCE_DROP) {
        nextStatus = 'stale';
        stamp = true;
      } else {
        nextStatus = 'confirmed';
      }
      break;

    case 'stale':
      // Recovery threshold: confidence is now within 10 points of where
      // it was when the finding was last confirmed. Conservative — we
      // don't flip back on a tiny bump.
      if (confidenceDelta >= -10) {
        nextStatus = 'confirmed';
        stamp = true;
      } else {
        nextStatus = 'stale';
      }
      break;

    case 'resolved':
      // Was resolved last cycle, present again this cycle → regression.
      nextStatus = 'regressed';
      stamp = true;
      break;

    case 'regressed':
      // After 2 consecutive presences post-regression, fall back to
      // created so the lifecycle can stabilize again.
      if (cyclesSeenNext >= REGRESSED_RESET_AFTER_CYCLES) {
        nextStatus = 'created';
        stamp = true;
      } else {
        nextStatus = 'regressed';
      }
      break;

    default:
      // Defensive: unknown prior status (shouldn't happen) → reset.
      nextStatus = 'created';
      stamp = true;
  }

  return {
    ...current,
    status: nextStatus,
    status_changed_at: stamp ? nowIso : (prior.projection.status_changed_at || nowIso),
    cycles_seen: cyclesSeenNext,
  };
}
