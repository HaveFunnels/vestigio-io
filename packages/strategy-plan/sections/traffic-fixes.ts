import type { PrismaClient } from "@prisma/client";
import { RULER_VERSION, marginOfError } from "./traffic-statement";
import {
	DAYS_BEFORE_SCORING,
	OUTCOME_MATERIAL_POINTS,
	PAUSED_SHARE,
} from "./traffic-scoreboard";
import { crossesMeasurementChange } from "./measurement-change";

// ──────────────────────────────────────────────
// "Fiz isso", and what happened after.
//
// The scoreboard grades US, from the day we spoke. This answers a
// different question for the person who did the work: I changed it on
// the 12th, did it do anything? So the clock starts on the day they
// acted, with the same number of days on each side.
//
// What it cannot prove is cause. Something else may have changed in the
// same weeks, which is why every comparison carries the whole account
// over the same days: a page that fell 10 points while the account fell
// 10 points did not improve.
// ──────────────────────────────────────────────

/** Days on each side of the action. */
export const COMPARE_DAYS = DAYS_BEFORE_SCORING;

/** Fewer sessions than this on either side is not a rate. */
export const MIN_SESSIONS_TO_COMPARE = 50;

/** Recommendations to switch the thing off, where success means there is
 *  nothing left to measure. */
const SWITCH_OFF: ReadonlySet<string> = new Set(["cortar", "desligar"]);

export interface Tally {
	sessions: number;
	blind: number;
}

export type FixResult =
	| "melhorou"
	| "piorou"
	| "igual"
	/** The traffic stopped: what a switch-off asked for, and the end of
	 *  the evidence for anything else. */
	| "parou"
	/** Marked as switched off, and visits kept arriving. */
	| "continua"
	/** Too few visits on one of the sides. */
	| "sem_base"
	/** The two sides were measured in different ways. */
	| "medicao_mudou";

export interface FixComparison {
	/** First day the comparison is complete (UTC, YYYY-MM-DD). */
	readyOn: string;
	/** True when no rate will come out of this one, known from the day it
	 *  is marked so the screen does not promise it. */
	noRate: boolean;
	/** Null while the after side is still filling up. No partial number:
	 *  half a window invites a conclusion the other half can undo. */
	result: FixResult | null;
	beforePct: number | null;
	afterPct: number | null;
	accountBeforePct: number | null;
	accountAfterPct: number | null;
}

function rate(t: Tally): number | null {
	return t.sessions > 0 ? Math.round((1000 * t.blind) / t.sessions) / 10 : null;
}

function dayPlus(day: string, days: number): string {
	return new Date(Date.parse(`${day}T00:00:00.000Z`) + days * 86400000)
		.toISOString()
		.slice(0, 10);
}

/** Pure, so the rule can be read and tested without a database. */
export function compareFix(args: {
	verdict: string;
	happenedOn: string;
	today: string;
	before: Tally;
	after: Tally;
	accountBefore: Tally;
	accountAfter: Tally;
}): FixComparison {
	// The action day belongs to neither side: it holds both versions.
	const readyOn = dayPlus(args.happenedOn, COMPARE_DAYS + 1);
	const switchOff = SWITCH_OFF.has(args.verdict);
	const changed = crossesMeasurementChange(
		dayPlus(args.happenedOn, -COMPARE_DAYS),
		dayPlus(args.happenedOn, COMPARE_DAYS),
	);
	const noRate = changed && !switchOff;
	const waiting: FixComparison = {
		readyOn,
		noRate,
		result: null,
		beforePct: null,
		afterPct: null,
		accountBeforePct: null,
		accountAfterPct: null,
	};
	if (args.today < readyOn) return waiting;

	const show = (t: Tally) => (changed ? null : rate(t));
	const beforePct = show(args.before);
	const afterPct = show(args.after);
	const done = (result: FixResult): FixComparison => ({
		readyOn,
		noRate,
		result,
		beforePct,
		afterPct,
		accountBeforePct: show(args.accountBefore),
		accountAfterPct: show(args.accountAfter),
	});

	if (args.before.sessions < MIN_SESSIONS_TO_COMPARE) return done("sem_base");
	const stopped = args.after.sessions / args.before.sessions < PAUSED_SHARE;
	if (stopped) return done("parou");
	if (switchOff) return done("continua");
	if (changed) return done("medicao_mudou");
	if (args.after.sessions < MIN_SESSIONS_TO_COMPARE) return done("sem_base");

	// The scoreboard's own bar, so the two can never disagree about
	// whether something moved.
	const delta = (afterPct ?? 0) - (beforePct ?? 0);
	const floor = Math.max(
		OUTCOME_MATERIAL_POINTS,
		marginOfError(beforePct ?? 0, args.before.sessions) +
			marginOfError(afterPct ?? 0, args.after.sessions),
	);
	if (Math.abs(delta) < floor) return done("igual");
	return done(delta < 0 ? "melhorou" : "piorou");
}

export interface MarkedFix extends FixComparison {
	id: string;
	dimension: string;
	key: string;
	label: string;
	verdict: string;
	happenedOn: string;
	markedAt: Date;
}

/** Everything marked as done in the last six months, newest first. */
export async function readMarkedFixes(
	prisma: PrismaClient,
	environmentId: string,
	now: Date = new Date(),
): Promise<MarkedFix[]> {
	const rows = await prisma.$queryRawUnsafe<
		{
			id: string;
			dimension: string;
			key: string;
			label: string | null;
			verdict: string | null;
			happenedOn: Date;
			createdAt: Date;
			sb: bigint;
			bb: bigint;
			sa: bigint;
			ba: bigint;
			asb: bigint;
			abb: bigint;
			asa: bigint;
			aba: bigint;
		}[]
	>(
		`WITH c AS (
		   SELECT "id", "verdictDimension" AS dimension, "verdictKey" AS key,
		          "scope" AS label, "verdict", "happenedOn", "createdAt",
		          "happenedOn"::date AS d
		   FROM "TrafficChange"
		   WHERE "envId" = $1 AND "verdictKey" IS NOT NULL
		     AND "happenedOn" >= $2
		   ORDER BY "happenedOn" DESC, "createdAt" DESC
		   LIMIT 50
		 )
		 SELECT c."id", c.dimension, c.key, c.label, c."verdict", c."happenedOn", c."createdAt",
		   COALESCE(SUM(r."sessions") FILTER (WHERE NOT acc AND r."day" < c.d),0)::bigint AS sb,
		   COALESCE(SUM(r."blind")    FILTER (WHERE NOT acc AND r."day" < c.d),0)::bigint AS bb,
		   COALESCE(SUM(r."sessions") FILTER (WHERE NOT acc AND r."day" > c.d),0)::bigint AS sa,
		   COALESCE(SUM(r."blind")    FILTER (WHERE NOT acc AND r."day" > c.d),0)::bigint AS ba,
		   COALESCE(SUM(r."sessions") FILTER (WHERE acc AND r."day" < c.d),0)::bigint AS asb,
		   COALESCE(SUM(r."blind")    FILTER (WHERE acc AND r."day" < c.d),0)::bigint AS abb,
		   COALESCE(SUM(r."sessions") FILTER (WHERE acc AND r."day" > c.d),0)::bigint AS asa,
		   COALESCE(SUM(r."blind")    FILTER (WHERE acc AND r."day" > c.d),0)::bigint AS aba
		 FROM c
		 LEFT JOIN LATERAL (
		   SELECT x.*, x."dimension" = 'account' AS acc
		   FROM "TrafficDailyRollup" x
		   WHERE x."envId" = $1 AND x."rulerVersion" = $3
		     AND x."day" BETWEEN c.d - $4::int AND c.d + $4::int
		     AND ((x."dimension" = c.dimension AND x."key" = c.key)
		          OR x."dimension" = 'account')
		 ) r ON true
		 GROUP BY c."id", c.dimension, c.key, c.label, c."verdict", c."happenedOn", c."createdAt"
		 ORDER BY c."happenedOn" DESC, c."createdAt" DESC`,
		environmentId,
		new Date(now.getTime() - 180 * 86400000),
		RULER_VERSION,
		COMPARE_DAYS,
	);

	const today = now.toISOString().slice(0, 10);
	return rows.map((r) => {
		const happenedOn = r.happenedOn.toISOString().slice(0, 10);
		const verdict = r.verdict ?? "";
		return {
			id: r.id,
			dimension: r.dimension,
			key: r.key,
			label: r.label ?? r.key,
			verdict,
			happenedOn,
			markedAt: r.createdAt,
			...compareFix({
				verdict,
				happenedOn,
				today,
				before: { sessions: Number(r.sb), blind: Number(r.bb) },
				after: { sessions: Number(r.sa), blind: Number(r.ba) },
				accountBefore: { sessions: Number(r.asb), blind: Number(r.abb) },
				accountAfter: { sessions: Number(r.asa), blind: Number(r.aba) },
			}),
		};
	});
}

/**
 * The one number: of the recommendations we put in front of someone,
 * how many did they say they carried out.
 *
 * Counted by thing, not by row, because the same recommendation is
 * written once a day for as long as it stands. Starts on the first day
 * there was a button to press: nobody can have ignored advice they had
 * no way to answer. Campaigns folded into a flagged page are left out,
 * since the screen never asked anyone to act on them. So are the verdicts
 * that only ask someone to go and look (see Fix.change).
 */
export const COUNTING_SINCE = "2026-12-23";

export async function countVerdictsActedOn(
	prisma: PrismaClient,
): Promise<{ recommended: number; acted: number; since: string }> {
	const rows = await prisma.$queryRawUnsafe<{ recommended: bigint; acted: bigint }[]>(
		`WITH v AS (
		   SELECT DISTINCT t."envId", t."dimension", t."key"
		   FROM "TrafficVerdict" t
		   JOIN "Environment" e ON e."id" = t."envId"
		   JOIN "Organization" o ON o."id" = e."organizationId"
		   WHERE t."issuedAt" >= $1::date AND t."foldedIntoPage" IS NULL
		     AND t."verdict" NOT IN ('conferir', 'medicao_suspeita')
		     AND o."orgType" <> 'demo'
		 )
		 SELECT COUNT(*)::bigint AS recommended,
		        COUNT(*) FILTER (WHERE EXISTS (
		          SELECT 1 FROM "TrafficChange" c
		          WHERE c."envId" = v."envId" AND c."verdictDimension" = v."dimension"
		            AND c."verdictKey" = v."key"))::bigint AS acted
		 FROM v`,
		COUNTING_SINCE,
	);
	return {
		recommended: Number(rows[0]?.recommended ?? 0),
		acted: Number(rows[0]?.acted ?? 0),
		since: COUNTING_SINCE,
	};
}
