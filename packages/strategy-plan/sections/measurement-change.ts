// ──────────────────────────────────────────────
// The day the pixel started counting differently.
//
// Until this day a visit was sent every 5 seconds or on `beforeunload`,
// which phone browsers and the in-app browsers of Instagram and
// Facebook may never fire. Somebody who left within seconds could
// vanish from our count and be read as a click that never arrived.
// Snippet v2.7 sends as soon as the page leaves the screen.
//
// So the share of lost visits can rise from this day with nothing
// having got worse, and a rate from before cannot be set against a rate
// from after. RULER_VERSION does not cover this: it versions the rule
// applied to a stored visit, and a rollup recomputed under a new rule
// is comparable again. A visit that was never sent cannot be recomputed.
// ──────────────────────────────────────────────

/** UTC day. It holds visits measured both ways, so it is on neither side. */
export const MEASUREMENT_CHANGED_ON = "2026-12-26";

function dayOf(d: Date | string): string {
	return (typeof d === "string" ? d : d.toISOString()).slice(0, 10);
}

/** Does a stretch of days hold visits measured in two different ways? */
export function crossesMeasurementChange(from: Date | string, to: Date | string): boolean {
	return dayOf(from) <= MEASUREMENT_CHANGED_ON && dayOf(to) >= MEASUREMENT_CHANGED_ON;
}

/** Is this week, named by its Monday, entirely after the change? */
export function weekIsAfterChange(monday: string): boolean {
	return dayOf(monday) > MEASUREMENT_CHANGED_ON;
}
