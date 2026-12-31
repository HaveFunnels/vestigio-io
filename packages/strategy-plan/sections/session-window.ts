import type { PrismaClient } from "@prisma/client";
import type { StatementSessionInput } from "./traffic-statement";

// ──────────────────────────────────────────────
// The visits of a period, for everything that judges paid traffic.
//
// A cap on this read is unavoidable and used to be taken in the
// database's own order, oldest first. On the busiest account that cut
// the three most recent days out of a screen that says "until today".
// So it reads backwards from the end, and when it has to stop it says
// where: `from` is the first moment actually covered.
//
// It also asks for only what the statement looks at. The stored visit
// is ~2.7 KB, half of it a second copy of the ad link.
// ──────────────────────────────────────────────

/** Visits held in memory at once. */
export const MAX_WINDOW_ROWS = 300_000;

const DAY_MS = 86400000;

/** What the statement, the rollup's predicates and the visit list read
 *  from a stored visit. A test runs the statement over a visit that
 *  records every field asked of it, so one missing here fails there. */
export const WINDOW_FIELDS = [
	"surface_progression",
	"load_ms",
	"dom_ready_ms",
	"max_scroll_depth",
	"session_duration_ms",
	"checkout_reached",
	"reached_thank_you",
	"contact_channels",
	"contact_started",
	"support_opened",
	"handoff_started",
	"form_started",
	"form_completed",
	"cta_viewed_count",
	"cta_rendered_late_count",
	"dead_click_count",
	"input_focus_abandon_count",
	"hesitation_pause_count",
	"backtrack_count",
	"rapid_backtrack_count",
	"interaction_kinds",
	"interactions_measured",
	"time_to_first_commercial_action_ms",
	"js_error_count",
] as const;

export type WindowSession = StatementSessionInput & { startedAt: Date };

export interface SessionWindow {
	rows: WindowSession[];
	/** Start of what was read: the one asked for, or later when the cap
	 *  was reached. */
	from: Date;
	/** False when older visits of the period were left behind. */
	whole: boolean;
}

// A visit the database cannot parse (a stray %00 in an ad link is enough)
// comes back null: it drops itself, never the request.
const SLIM_SQL = `
	SELECT s."startedAt", s."eventCount", s."userAgent",
	       CASE WHEN s.a IS NULL THEN NULL ELSE jsonb_strip_nulls(jsonb_build_object(
	         'attribution', jsonb_build_object('first_touch', s.a #> '{attribution,first_touch}'),
	         ${WINDOW_FIELDS.map((f) => `'${f}', s.a -> '${f}'`).join(", ")}
	       ))::text END AS slim
	FROM (
	  SELECT "startedAt", "eventCount", "userAgent",
	         CASE WHEN pg_input_is_valid("aggregate", 'jsonb') THEN "aggregate"::jsonb END AS a
	  FROM "BehavioralSessionAggregate"
	  WHERE "envId" = $1 AND "startedAt" >= ($2::timestamptz AT TIME ZONE 'UTC')
	    AND "startedAt" < ($3::timestamptz AT TIME ZONE 'UTC')
	  ORDER BY "startedAt" DESC
	  LIMIT $4
	  OFFSET 0
	) s`;

export async function readSessionWindow(
	prisma: PrismaClient,
	environmentId: string,
	start: Date,
	end: Date,
	maxRows: number = MAX_WINDOW_ROWS,
): Promise<SessionWindow> {
	const rows: WindowSession[] = [];
	let read = 0;
	// A day at a time, so the raw text of a month never sits in memory
	// next to the parsed one.
	for (let to = end; to > start; ) {
		const from = new Date(Math.max(start.getTime(), to.getTime() - DAY_MS));
		const left = maxRows - read;
		const batch = await prisma.$queryRawUnsafe<
			{ startedAt: Date; eventCount: number; userAgent: string | null; slim: string | null }[]
		>(SLIM_SQL, environmentId, from, to, left + 1);
		for (const r of batch.slice(0, left)) {
			if (r.slim === null) continue;
			rows.push({
				aggregate: JSON.parse(r.slim) as Record<string, unknown>,
				eventCount: r.eventCount,
				userAgent: r.userAgent,
				startedAt: r.startedAt,
			});
		}
		if (batch.length > left) {
			return { rows, from: left > 0 ? batch[left - 1].startedAt : to, whole: false };
		}
		read += batch.length;
		to = from;
	}
	return { rows, from: start, whole: true };
}
