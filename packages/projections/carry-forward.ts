import type { ActionProjection, FindingProjection, ProjectionResult } from './types';

// ──────────────────────────────────────────────
// Problems a short cycle did not look at.
//
// A hot or warm cycle reads a few pages and writes a whole result, which
// is what every screen shows. What it did not look at has to be written
// with it, or the list, the totals and the fixes shrink and grow with the
// type of the last cycle instead of with the site.
// ──────────────────────────────────────────────

/**
 * The fixes of the carried problems, taken from the previous result. A fix
 * is left out when this cycle already wrote one for the same problems, or
 * when one of its problems turned out to be solved.
 */
export function actionsOfCarried(
  carried: FindingProjection[],
  resolved: FindingProjection[],
  actions: ActionProjection[],
  previous: ActionProjection[],
): ActionProjection[] {
  const open = new Set(carried.map((f) => f.inference_key));
  const solved = new Set(resolved.map((f) => f.inference_key));
  const ids = new Set(actions.map((a) => a.id));
  const covered = new Set(actions.map((a) => problemsOf(a).join()));
  return previous.filter((action) => {
    const problems = problemsOf(action);
    return (
      problems.some((key) => open.has(key)) &&
      !problems.some((key) => solved.has(key)) &&
      !ids.has(action.id) &&
      !covered.has(problems.join())
    );
  });
}

function problemsOf(action: ActionProjection): string[] {
  const linked = (action.linked_findings ?? []).map((f) => f.inference_key);
  return [...new Set([...(action.inference_keys ?? []), ...linked])].sort();
}

/** Adds the carried problems, with their fixes, to everything that lists them. */
export function addCarried(
  projections: Pick<ProjectionResult, 'findings' | 'actions' | 'workspaces'>,
  carried: FindingProjection[],
  carriedActions: ActionProjection[],
): void {
  if (carried.length === 0) return;
  projections.findings = [...projections.findings, ...carried].sort(byPolarityThenImpact);
  projections.actions = [...projections.actions, ...carriedActions].sort(byImpactThenConfidence);
  projections.workspaces = projections.workspaces.map((ws) => {
    const added = carried.filter((f) => f.workspace_refs?.some((w) => w.id === ws.id));
    if (added.length === 0) return ws;
    const findings = [...ws.findings, ...added].sort(byPolarityThenImpact);
    return { ...ws, findings, summary: { ...ws.summary, ...summarizeFindings(findings) } };
  });
}

const POLARITY_ORDER = { negative: 0, neutral: 1, positive: 2 };

/** Negatives first by impact, then neutrals, then positives. */
export function byPolarityThenImpact(a: FindingProjection, b: FindingProjection): number {
  return (
    POLARITY_ORDER[a.polarity] - POLARITY_ORDER[b.polarity] || b.impact.midpoint - a.impact.midpoint
  );
}

const SEVERITY_ORDER: Record<string, number> = { critical: 4, high: 3, medium: 2, low: 1, none: 0 };

/** Impact first, then confidence, then severity. */
export function byImpactThenConfidence(a: ActionProjection, b: ActionProjection): number {
  return (
    (b.impact?.midpoint || 0) - (a.impact?.midpoint || 0) ||
    b.confidence - a.confidence ||
    (SEVERITY_ORDER[b.severity] || 0) - (SEVERITY_ORDER[a.severity] || 0)
  );
}

/** The totals a workspace shows about its findings. */
export function summarizeFindings(findings: FindingProjection[]) {
  let totalMin = 0;
  let totalMax = 0;
  let totalConf = 0;
  for (const f of findings) {
    totalMin += f.impact.monthly_range.min;
    totalMax += f.impact.monthly_range.max;
    totalConf += f.confidence;
  }
  return {
    total_loss_range: { min: Math.round(totalMin), max: Math.round(totalMax) },
    total_loss_mid: Math.round((totalMin + totalMax) / 2),
    top_issues: findings.slice(0, 3).map((f) => f.title),
    confidence: findings.length > 0 ? Math.round(totalConf / findings.length) : 0,
    issue_count: findings.length,
  };
}
