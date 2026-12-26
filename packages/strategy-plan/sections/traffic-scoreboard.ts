import type { PrismaClient } from "@prisma/client";
import { createHash } from "node:crypto";
import { RULER_VERSION, marginOfError, type TrafficStatement } from "./traffic-statement";
import { splitDecisions } from "./traffic-fix-steps";
import { crossesMeasurementChange } from "./measurement-change";

// ──────────────────────────────────────────────
// The scoreboard of our own recommendations.
//
// Six of nine reviewers asked for this under six names. The clearest
// statement of why came from the one who sells judgement for a living:
// "se não fecha o laço, não é julgamento, é opinião. Julgamento é
// opinião com consequência."
//
// Three properties make it the right thing to build rather than one
// more detector.
//
// It is the only category the free competitors cannot enter, and the
// barrier is incentive. A generative product cannot publish its own
// error rate when its own documentation apologises in advance, and a
// reporting product has nothing to score because it issues no
// judgement. "Dificuldade técnica a Microsoft resolve com dois
// engenheiros, incentivo contrário ela não resolve nunca."
//
// It fixes the month-two problem by itself, because a scoreboard
// changes every week even when the customer's site does not: it is
// measuring us.
//
// And it is what turns our silence from an absence into an assertion.
// Saying nothing is only worth money if there is a record proving that
// when there was something to say, we said it.
//
// The discipline that makes it honest: the claim is FROZEN at issue
// time. We copy the rate, the margin, the cost and the ruler into the
// row rather than recomputing them later, because a scoreboard that
// can rewrite its own predictions is a worse artefact than no
// scoreboard at all.
// ──────────────────────────────────────────────

/** Only verdicts that ask for an action get scored. Scoring
 *  "entregando" would pad the hit rate with predictions nobody acted
 *  on, which is the oldest trick in performance reporting. */
const SCORED: ReadonlySet<string> = new Set([
	"cortar",
	"corrigir",
	"medicao_suspeita",
	// The page verdict that says the page converts and the ads are
	// wrong. Scored like the others, because it is just as much a claim
	// about what will happen.
	"anuncio_errado",
	// Turn this placement off. Scored like the rest, and this one is
	// special for a reason worth writing down: it is the cheapest
	// recommendation the product makes, a checkbox rather than a budget
	// decision, so it is the one most likely to actually be followed.
	// The first settled verdict in this product's history will probably
	// be a placement.
	"desligar",
	// Compare what this placement costs before keeping it. Recorded
	// because the screen can only mark as done what is on record.
	"conferir",
]);

/** How long before a verdict can be judged. Shorter than this and we
 *  are measuring noise; the operator has not had time to act. */
export const DAYS_BEFORE_SCORING = 21;

/** Days of visits behind the rate a verdict was issued with. */
const CLAIM_WINDOW_DAYS = 30;

/**
 * Verdicts whose requested action IS to stop sending traffic to the
 * thing. For these, and only these, traffic going to zero is the
 * recommendation being carried out rather than an unrelated event.
 *
 * "medicao_suspeita" is deliberately absent: there the requested
 * action is to fix the instrumentation, so traffic disappearing is
 * not the thing we asked for and cannot be scored as adherence.
 */
const SUBTRACTIONS: ReadonlySet<string> = new Set([
	"cortar",
	"desligar",
	"conferir",
	"anuncio_errado",
	"corrigir",
]);

/** Movement smaller than this is "igual". Matches the materiality
 *  floor the weekly alert already uses, so the scoreboard and the
 *  alert cannot disagree about what counts as a change. */
export const OUTCOME_MATERIAL_POINTS = 5;

/** Sessions falling below this share of the original means the traffic
 *  stopped. It does NOT mean the operator acted: see judge(). */
export const PAUSED_SHARE = 0.2;

/**
 * Measured base rate of campaigns disappearing on their own, with no
 * recommendation from us.
 *
 * On the instrumented account, 91 of the 111 campaigns that cleared the
 * session floor fell below PAUSED_SHARE of their traffic within 21
 * days, and nobody had advised anything about any of them. 82%.
 *
 * That number destroys the previous design. This file used to read
 * vanished traffic as `acted: true`, "the operator followed our
 * recommendation", so the self-reported adherence rate started at 82%
 * for free and carried no information at all. It was also the number
 * most likely to end up in a renewal conversation, which is the worst
 * possible place for a metric inflated by construction.
 *
 * Kept as a constant so the screen can print it beside any adherence
 * figure. A rate you cannot discount is a rate you should not believe.
 */
export const MEASURED_BASE_DISAPPEARANCE = 0.82;

export type Outcome =
	| "melhorou"
	| "piorou"
	| "igual"
	/**
	 * The recommendation was a subtraction, the traffic went to zero,
	 * AND the operator's own change log corroborates that they did it.
	 *
	 * This exists because the board used to have no way to record a
	 * recommendation that worked. A cut executed perfectly sends the
	 * traffic to zero, which landed in "sumiu", and "sumiu" sat in the
	 * denominator with no path to the numerator. The published rate
	 * therefore FELL as the customer obeyed, and the first settled
	 * verdict in this product's history was always going to be a
	 * placement cut, so the first rate ever published would have been
	 * 0%.
	 *
	 * Separate from "melhorou" on purpose: nothing improved in the
	 * measurement, the thing is gone. We are claiming adherence, not a
	 * better rate, and the two must not share a bucket.
	 */
	| "cumprido"
	| "sumiu"
	| "indefinido";

/**
 * Record what we just said, once per statement generation.
 *
 * Idempotent on (env, dimension, key, day): regenerating a statement
 * on the same day updates the row rather than minting a second
 * prediction, so an operator refreshing the page does not inflate the
 * denominator.
 */
export async function recordVerdicts(
	prisma: PrismaClient,
	environmentId: string,
	statement: Pick<TrafficStatement, "campaigns" | "landingPages" | "placements">,
	now: Date = new Date(),
): Promise<number> {
	// Both dimensions, because the decision card now draws from both and
	// a scoreboard that only scores half the recommendations is a
	// scoreboard that can be gamed by which half we record.
	//
	// A page verdict has no pause cost: there is nothing to pause, so
	// the magnitude is the share of the account's waste the page holds.
	// It rides in the same column with its own unit rather than getting
	// a second column that is null for every campaign.
	type Row = {
		dimension: "campaign" | "page" | "placement";
		key: string;
		label: string | null;
		verdict: string;
		blindPct: number;
		blindPctLow: number;
		marginPoints: number;
		sessions: number;
		cost: number;
		costUnit: string;
		/** Which deterministic guard withheld a cut, or null. Frozen so
		 *  the guard and any authorship bias can be told apart later;
		 *  they push the same way, so without this they are collinear. */
		blockReason: string | null;
		falseZeroRiskPct: number | null;
		leakStep: string | null;
		/** The flagged page that already carries this campaign, so the
		 *  screen shows the page and not the campaign. */
		foldedIntoPage: string | null;
	};
	const { foldedInto } = splitDecisions(statement);
	const rows: Row[] = [
		...statement.campaigns
			.filter((c) => SCORED.has(c.verdict))
			.map((c) => ({
				dimension: "campaign" as const,
				key: c.platformId ?? c.name,
				label: c.displayName,
				verdict: c.verdict,
				blindPct: c.arrivedBlindPct,
				blindPctLow: c.blindPctLow,
				marginPoints: c.marginPoints,
				sessions: c.sessions,
				cost: c.pauseCost,
				costUnit: c.pauseCostUnit,
				blockReason: c.cutUnsafeReason,
				falseZeroRiskPct: c.falseZeroRiskPct,
				leakStep: c.leakStep,
				foldedIntoPage: foldedInto(c),
			})),
		...statement.landingPages
			.filter((g) => SCORED.has(g.verdict))
			.map((g) => ({
				dimension: "page" as const,
				key: g.path,
				label: g.path,
				verdict: g.verdict,
				blindPct: g.arrivedBlindPct,
				blindPctLow: g.blindPctLow,
				marginPoints: g.marginPoints,
				sessions: g.sessions,
				cost: Math.round(g.wasteShare),
				costUnit: "pct_do_desperdicio",
				// A page verdict has no cut to withhold, so no guard can
				// have acted. Null here means "not applicable", which is
				// why it is not folded in with the campaign nulls when
				// the board is sliced by guard.
				blockReason: null,
				falseZeroRiskPct: null,
				leakStep: null,
				foldedIntoPage: null,
			})),
		...statement.placements
			.filter((pl) => SCORED.has(pl.verdict))
			.map((pl) => ({
				dimension: "placement" as const,
				key: pl.name,
				label: pl.name,
				verdict: pl.verdict,
				blindPct: pl.arrivedBlindPct,
				blindPctLow: pl.blindPctLow,
				marginPoints: pl.marginPoints,
				sessions: pl.sessions,
				// A placement has no pause cost: turning it off moves
				// the money to the rest of the inventory rather than
				// returning it. What is recorded instead is how far
				// above the rest of the account it sat, which is the
				// magnitude the claim was made on.
				cost: Math.round(pl.pointsAboveRest),
				costUnit: "pontos_acima_do_resto",
				blockReason: null,
				falseZeroRiskPct: null,
				leakStep: null,
				foldedIntoPage: null,
			})),
	];
	if (rows.length === 0) return 0;

	const day = now.toISOString().slice(0, 10);
	let written = 0;

	for (const c of rows) {
		const key = c.key;
		const id = `tvd_${createHash("sha1")
			.update(`${environmentId} ${day} ${c.dimension} ${key}`)
			.digest("hex")}`;
		await prisma.$executeRawUnsafe(
			`INSERT INTO "TrafficVerdict"
			 ("id","envId","dimension","key","label","verdict","issuedAt",
			  "blindPct","blindPctLow","marginPoints","sessions",
			  "pauseCost","pauseCostUnit","rulerVersion",
			  "blockReason","falseZeroRiskPct","leakStep","foldedIntoPage")
			 VALUES ($1,$2,$14,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$15,$16,$17,$18)
			 ON CONFLICT ("envId","dimension","key","issuedAt") DO UPDATE SET
			   "label" = EXCLUDED."label",
			   "verdict" = EXCLUDED."verdict",
			   "blindPct" = EXCLUDED."blindPct",
			   "blindPctLow" = EXCLUDED."blindPctLow",
			   "marginPoints" = EXCLUDED."marginPoints",
			   "sessions" = EXCLUDED."sessions",
			   "pauseCost" = EXCLUDED."pauseCost",
			   "pauseCostUnit" = EXCLUDED."pauseCostUnit",
			   "rulerVersion" = EXCLUDED."rulerVersion",
			   "blockReason" = EXCLUDED."blockReason",
			   "falseZeroRiskPct" = EXCLUDED."falseZeroRiskPct",
			   "leakStep" = EXCLUDED."leakStep",
			   "foldedIntoPage" = EXCLUDED."foldedIntoPage"`,
			id,
			environmentId,
			key,
			c.label,
			c.verdict,
			new Date(`${day}T00:00:00.000Z`),
			c.blindPct,
			c.blindPctLow,
			c.marginPoints,
			c.sessions,
			c.cost,
			c.costUnit,
			RULER_VERSION,
			c.dimension,
			c.blockReason,
			c.falseZeroRiskPct,
			c.leakStep,
			c.foldedIntoPage,
		);
		written++;
	}
	return written;
}

/**
 * Decide what happened to one verdict.
 *
 * Pure, so the rule is testable without a database and visible without
 * reading a query.
 */
export function judge(args: {
	/**
	 * Which recommendation is being judged. Needed because "the
	 * traffic went to zero" means opposite things depending on what we
	 * asked for: for a subtraction it is the action being carried out,
	 * for anything else it is an unrelated event.
	 */
	verdict: string;
	claimedPct: number;
	laterPct: number | null;
	laterSessions: number;
	originalSessions: number;
	rulerThen: number;
	rulerNow: number;
	/** The two rates come from visits collected in different ways. */
	measurementChanged?: boolean;
	/**
	 * Did the operator log a change touching this campaign after we
	 * spoke? The only evidence of adherence this product can actually
	 * obtain, because it is the only one that comes from outside our
	 * own measurement.
	 */
	loggedChange?: boolean;
	/**
	 * What the operator declared the business produced, before and
	 * after. Null when they filled nothing, which is the state of
	 * every account today.
	 *
	 * This is the money anchor. Without it the scoreboard compares our
	 * own number to our own number, so it can declare victory in a week
	 * the business earned less, and nothing in the code prevents that
	 * sentence.
	 */
	declaredBefore?: number | null;
	declaredAfter?: number | null;
}): { outcome: Outcome; acted: boolean | null; moneyFell: boolean } {
	// A verdict measured under one definition cannot be scored against
	// an outcome measured under another. Saying "indefinido" is the
	// honest answer and it is rare, since the ruler only moves when we
	// change what we count.
	// Did the business earn less? Computed first, because it can veto a
	// win no matter what our own number did.
	const moneyFell =
		args.declaredBefore !== null &&
		args.declaredBefore !== undefined &&
		args.declaredAfter !== null &&
		args.declaredAfter !== undefined &&
		args.declaredBefore > 0 &&
		args.declaredAfter < args.declaredBefore;

	if (args.rulerThen !== args.rulerNow) {
		return { outcome: "indefinido", acted: null, moneyFell };
	}

	// The traffic is gone. For a campaign that is almost always a
	// pause, which is itself the action we recommended. For a page it
	// means the operator stopped sending traffic there, which is a
	// different response to "this page wastes what you send it" but is
	// still a response. Either way it is a recommendation acted on, not
	// a recommendation missing.
	const share = args.originalSessions > 0 ? args.laterSessions / args.originalSessions : 0;
	if (args.laterPct === null || share < PAUSED_SHARE) {
		// The traffic stopped. It used to be recorded as `acted: true`,
		// the operator following our advice, and the measurement showed
		// that 82% of campaigns do this on their own with no advice at
		// all. So traffic alone proves nothing and `acted` is null,
		// which means unknown and never counts toward adherence.
		//
		// The one thing that does corroborate is the operator's own
		// change log, because it is the only evidence that comes from
		// outside our own measurement.
		//
		// And when it DOES corroborate a subtraction, that is the
		// recommendation working, so it belongs in the numerator. It
		// used to fall through to "sumiu" and sit in the denominator
		// forever: the board's published rate went DOWN every time a
		// customer did exactly what we told them to do.
		if (args.loggedChange && SUBTRACTIONS.has(args.verdict)) {
			// The money veto applies here too, and it has to. We told
			// them to cut something, they cut it, and the business
			// earned less: that is not a win no matter how well the
			// instruction was followed.
			if (moneyFell) return { outcome: "igual", acted: true, moneyFell };
			return { outcome: "cumprido", acted: true, moneyFell };
		}
		return { outcome: "sumiu", acted: args.loggedChange ? true : null, moneyFell };
	}

	// They said they did it and we can still see it, so adherence is known
	// here too. It never touches the outcome: the rate moved or it did not.
	const acted = args.loggedChange ? true : null;
	// After the traffic check on purpose: traffic that stopped is still
	// visible across the change, a rate is not.
	if (args.measurementChanged) return { outcome: "indefinido", acted, moneyFell };
	const delta = args.laterPct - args.claimedPct;

	// Regression to the mean, which this design invites by construction:
	// a campaign is recorded BECAUSE its rate was extreme, and an
	// extreme rate comes back toward the middle on its own. The
	// statistician on the council computed that at n=80 pure binomial
	// noise moves the rate 5 or more points about 53% of the time, so a
	// flat 5-point floor would hand "melhorou" or "piorou" to more than
	// half the board for free, tilted toward "melhorou" by the
	// selection.
	//
	// The movement now has to clear the combined uncertainty of BOTH
	// measurements, not a fixed number of points. On a thin campaign
	// that bar is high, which is correct: a thin campaign is exactly
	// where the noise lives.
	const combined =
		marginOfError(args.claimedPct, args.originalSessions) +
		marginOfError(args.laterPct, args.laterSessions);
	const floor = Math.max(OUTCOME_MATERIAL_POINTS, combined);
	if (Math.abs(delta) < floor) return { outcome: "igual", acted, moneyFell };

	// And the veto: our own number improving while the business earned
	// less is not a win. Calling it one is the single sentence that
	// would prove to the operator that we optimise a metric which is
	// not theirs.
	if (delta < 0 && moneyFell) return { outcome: "igual", acted, moneyFell };

	return { outcome: delta < 0 ? "melhorou" : "piorou", acted, moneyFell };
}

export interface ScoreboardRow {
	/** campaign | page. The row says which, because "corrigir" means a
	 *  different action on each and the reader needs to know which one
	 *  we were judged on. */
	dimension: string;
	key: string;
	label: string | null;
	verdict: string;
	issuedAt: string;
	claimedPct: number;
	pauseCost: number;
	pauseCostUnit: string;
	outcome: Outcome | null;
	outcomeBlindPct: number | null;
	outcomeDays: number | null;
	acted: boolean | null;
}

export interface Scoreboard {
	rows: ScoreboardRow[];
	/** Verdicts old enough to have an outcome. */
	judged: number;
	melhorou: number;
	piorou: number;
	igual: number;
	/** Subtractions the operator's own change log confirms they made.
	 *  Counts as a hit: see the Outcome union. */
	cumprido: number;
	sumiu: number;
	/** Still inside the waiting period. Shown as pending, never as a
	 *  miss: a prediction nobody has had time to act on is not wrong. */
	pending: number;
	/**
	 * How many of the judged verdicts have corroborated adherence, that
	 * is the operator logged a change touching them.
	 *
	 * Reported separately from `sumiu` because traffic stopping is not
	 * evidence: 82% of campaigns on the instrumented account stop on
	 * their own within 21 days with no advice from anyone. Any adherence
	 * figure has to be read against that, and a rate you cannot
	 * discount is a rate you should not believe.
	 */
	corroborated: number;
	/** The base rate above, carried to the screen so the reader can
	 *  discount without having to know it. */
	baseDisappearancePct: number;
	/** Verdicts where our own number improved while the business earned
	 *  less. Never counted as wins, and shown, because hiding them
	 *  would be the exact dishonesty the scoreboard exists to prevent. */
	moneyFellCount: number;
}

/**
 * Score the verdicts whose waiting period has passed, then read the
 * board back.
 */
export async function scoreVerdicts(
	prisma: PrismaClient,
	environmentId: string,
	now: Date = new Date(),
): Promise<Scoreboard> {
	const cutoff = new Date(now.getTime() - DAYS_BEFORE_SCORING * 86400000);

	const open = await prisma.$queryRawUnsafe<
		{
			id: string;
			dimension: string;
			key: string;
			label: string | null;
			verdict: string;
			issuedAt: Date;
			blindPct: number;
			sessions: number;
			rulerVersion: number;
		}[]
	>(
		// The dimension comes out of the row. It used to be hardcoded to
		// 'campaign' in the query below, which was correct while only
		// campaigns were recorded and became a silent bug the moment
		// page verdicts started being written: every page verdict would
		// have looked for its history in the campaign rollups, found
		// nothing, and scored itself "sumiu" forever.
		`SELECT "id","dimension","key","label","verdict","issuedAt","blindPct","sessions","rulerVersion"
		 FROM "TrafficVerdict"
		 WHERE "envId" = $1 AND "outcome" IS NULL AND "issuedAt" <= $2`,
		environmentId,
		cutoff,
	);

	let moneyFellSeen = 0;

	for (const v of open) {
		// How the thing behaved AFTER we spoke, never including the
		// window we judged on. Reading the same days back would score
		// the claim against itself.
		const after = await prisma.$queryRawUnsafe<{ sessions: bigint; blind: bigint }[]>(
			// The ruler is pinned in the query rather than only checked
			// in judge(). The chain that makes the unfiltered version
			// safe is real but it lives in another file, and a
			// guarantee you have to reason about across two modules is
			// a guarantee someone eventually breaks.
			//
			// The key matches on both sides by dimension: platformId ??
			// name for a campaign, the landing path for a page, which is
			// exactly how the rollup groups each, so a verdict can always
			// find its own history.
			`SELECT COALESCE(SUM("sessions"),0)::bigint AS sessions,
			        COALESCE(SUM("blind"),0)::bigint AS blind
			 FROM "TrafficDailyRollup"
			 WHERE "envId" = $1 AND "dimension" = $5 AND "key" = $2
			   AND "day" > $3::date AND "rulerVersion" = $4`,
			environmentId,
			v.key,
			v.issuedAt,
			v.rulerVersion,
			v.dimension,
		);
		const laterSessions = Number(after[0]?.sessions ?? 0);
		const laterBlind = Number(after[0]?.blind ?? 0);
		const laterPct =
			laterSessions > 0 ? Math.round((1000 * laterBlind) / laterSessions) / 10 : null;

		// Did the operator log a change touching this thing after we
		// spoke? Free text, so the match is a containment test on the
		// key and the label, which is deliberately loose: a false
		// negative costs a row of adherence, a false positive would
		// manufacture the very evidence this is meant to supply.
		// The comment above promised a containment test "on the key and
		// the label" and the query only ever bound the key. For a
		// campaign the key is `platformId ?? name`, which on a connected
		// account is a Meta numeric id, and no operator on earth types a
		// campaign id into a free text box. Eight of the twelve verdicts
		// this product has ever issued are campaigns, so the corroboration
		// could not have fired for two thirds of them even with a full
		// table. The label is the human-readable name and it is what a
		// person actually writes, so it is passed now, and an empty label
		// is replaced with the key rather than matching everything.
		const labelMatch = v.label && v.label.trim().length >= 3 ? v.label.trim() : v.key;
		const logged = await prisma.$queryRawUnsafe<{ n: bigint }[]>(
			`SELECT COUNT(*)::bigint AS n FROM "TrafficChange"
			 WHERE "envId" = $1
			   AND (
			     -- Marked with the button: it names the recommendation, so
			     -- nothing is guessed. A day of slack because issuedAt is a
			     -- UTC day and the person's evening may still be the one
			     -- before it.
			     ("verdictDimension" = $5 AND "verdictKey" = $3
			       AND "happenedOn" >= $2::timestamp - interval '1 day')
			     OR
			     ("verdictKey" IS NULL AND "happenedOn" >= $2
			       AND ("what" ILIKE '%' || $3 || '%' OR COALESCE("scope",'') ILIKE '%' || $3 || '%'
			         OR "what" ILIKE '%' || $4 || '%' OR COALESCE("scope",'') ILIKE '%' || $4 || '%'))
			   )`,
			environmentId,
			v.issuedAt,
			v.key,
			labelMatch,
			v.dimension,
		);
		const loggedChange = Number(logged[0]?.n ?? 0) > 0;

		// And what the operator declared the business produced, before
		// and after we spoke. This is the money anchor: without it the
		// scoreboard compares our own number to our own number and can
		// call a week a win while the business earned less.
		//
		// Two bugs lived here and both pushed the same way, which is why
		// neither was visible: they made the veto fire, and a veto that
		// always fires looks like caution.
		//
		// The first was asymmetric windows. `before` summed a fixed 28
		// days and `after` summed everything from the verdict forward
		// with no ceiling. At the first eligible pass, which is 21 days,
		// that compared 28 days of before against 21 days of after: a
		// built-in deficit of a quarter on the after side, so `moneyFell`
		// came out true by arithmetic and demoted every corroborated cut
		// to "igual". The first win this product ever earned would have
		// been vetoed by the clock. Both sides now span the same number
		// of days, taken from how long the verdict has actually been
		// alive and capped at 28.
		//
		// The second was COALESCE across three columns. Attendances and
		// reais were summed into one series, so ten people who showed up
		// plus forty thousand reais came to 40010. The columns are now
		// read apart and only one of them answers, chosen by what the
		// operator actually filled on BOTH sides, money first because
		// this is a money veto.
		const windowDays = Math.min(
			28,
			Math.max(7, Math.round((now.getTime() - v.issuedAt.getTime()) / 86400000)),
		);
		const declared = await prisma.$queryRawUnsafe<
			{
				rev_before: number | null;
				rev_after: number | null;
				showed_before: number | null;
				showed_after: number | null;
				booked_before: number | null;
				booked_after: number | null;
			}[]
		>(
			`SELECT
			   (SELECT SUM("revenueBrl")::float FROM "TrafficGroundTruth"
			      WHERE "envId" = $1 AND "week" < $2::date
			        AND "week" >= $2::date - $3::int) AS rev_before,
			   (SELECT SUM("revenueBrl")::float FROM "TrafficGroundTruth"
			      WHERE "envId" = $1 AND "week" >= $2::date
			        AND "week" < $2::date + $3::int) AS rev_after,
			   (SELECT SUM("showed")::float FROM "TrafficGroundTruth"
			      WHERE "envId" = $1 AND "week" < $2::date
			        AND "week" >= $2::date - $3::int) AS showed_before,
			   (SELECT SUM("showed")::float FROM "TrafficGroundTruth"
			      WHERE "envId" = $1 AND "week" >= $2::date
			        AND "week" < $2::date + $3::int) AS showed_after,
			   (SELECT SUM("booked")::float FROM "TrafficGroundTruth"
			      WHERE "envId" = $1 AND "week" < $2::date
			        AND "week" >= $2::date - $3::int) AS booked_before,
			   (SELECT SUM("booked")::float FROM "TrafficGroundTruth"
			      WHERE "envId" = $1 AND "week" >= $2::date
			        AND "week" < $2::date + $3::int) AS booked_after`,
			environmentId,
			v.issuedAt,
			windowDays,
		);
		const d = declared[0];
		// One unit answers, never a blend. Money first: the veto exists
		// to stop us calling a week a win while the business earned
		// less, and the other two columns are proxies for that.
		const pairs: [number | null | undefined, number | null | undefined][] = [
			[d?.rev_before, d?.rev_after],
			[d?.showed_before, d?.showed_after],
			[d?.booked_before, d?.booked_after],
		];
		const anchor = pairs.find(
			([b, a]) => b !== null && b !== undefined && a !== null && a !== undefined,
		);

		const measurementChanged = crossesMeasurementChange(
			new Date(v.issuedAt.getTime() - CLAIM_WINDOW_DAYS * 86400000),
			now,
		);
		const { outcome, acted, moneyFell } = judge({
			verdict: v.verdict,
			loggedChange,
			declaredBefore: anchor?.[0] ?? null,
			declaredAfter: anchor?.[1] ?? null,
			claimedPct: v.blindPct,
			laterPct,
			laterSessions,
			originalSessions: v.sessions,
			rulerThen: v.rulerVersion,
			rulerNow: RULER_VERSION,
			measurementChanged,
		});
		if (moneyFell) moneyFellSeen++;
		const days = Math.round((now.getTime() - v.issuedAt.getTime()) / 86400000);

		await prisma.$executeRawUnsafe(
			`UPDATE "TrafficVerdict"
			 SET "outcome" = $2, "outcomeAt" = now(), "outcomeBlindPct" = $3,
			     "outcomeDays" = $4, "acted" = $5
			 WHERE "id" = $1`,
			v.id,
			outcome,
			// Printed beside the claim, so it has to be comparable to it.
			measurementChanged ? null : laterPct,
			days,
			acted,
		);
	}

	const all = await prisma.$queryRawUnsafe<
		{
			dimension: string;
			key: string;
			label: string | null;
			verdict: string;
			issuedAt: Date;
			blindPct: number;
			pauseCost: number;
			pauseCostUnit: string;
			outcome: string | null;
			outcomeBlindPct: number | null;
			outcomeDays: number | null;
			acted: boolean | null;
		}[]
	>(
		`SELECT "dimension","key","label","verdict","issuedAt","blindPct","pauseCost",
		        "pauseCostUnit","outcome","outcomeBlindPct","outcomeDays","acted"
		 FROM "TrafficVerdict"
		 WHERE "envId" = $1
		 ORDER BY "issuedAt" DESC
		 LIMIT 60`,
		environmentId,
	);

	const rows: ScoreboardRow[] = all.map((r) => ({
		dimension: r.dimension,
		key: r.key,
		label: r.label,
		verdict: r.verdict,
		issuedAt: r.issuedAt.toISOString().slice(0, 10),
		claimedPct: r.blindPct,
		pauseCost: r.pauseCost,
		pauseCostUnit: r.pauseCostUnit,
		outcome: (r.outcome as Outcome | null) ?? null,
		outcomeBlindPct: r.outcomeBlindPct,
		outcomeDays: r.outcomeDays,
		acted: r.acted,
	}));

	const count = (o: Outcome) => rows.filter((r) => r.outcome === o).length;
	return {
		rows,
		// Two outcomes are NOT judged, for two different reasons, and
		// keeping them out is what makes the published rate mean
		// something.
		//
		// "sumiu" is unknown. Traffic vanishing with nothing to
		// corroborate it proves nothing, and 82% of campaigns on the
		// instrumented account do it unprompted. Unknown is not a miss,
		// so it cannot sit in the denominator: that is how a board
		// punishes itself for other people's housekeeping.
		//
		// "cumprido" is adherence, not accuracy, and this is the harder
		// one. It was briefly counted as a hit, to fix a real bug where
		// a perfectly executed cut scored as nothing and the published
		// rate FELL as the customer obeyed. But a cut only becomes
		// "cumprido" in the branch where the traffic is gone, which is
		// exactly the branch where our own instrument lost sight of it,
		// so the point was being awarded on the strength of a change log
		// the operator writes about themselves. That is the one thing a
		// scoreboard must never contain: a line only the party being
		// judged can move. Shown to a second buyer, the first sceptical
		// question is "who filled this in", and "the advertiser being
		// evaluated" discards the whole number, including the true part.
		//
		// So it leaves the accuracy denominator as not-assessable and is
		// reported on its own line as corroborated adherence, labelled
		// as declared. The original bug stays fixed either way: obeying
		// no longer lowers the rate, because obeying is no longer in the
		// denominator at all.
		judged: rows.filter(
			(r) =>
				r.outcome !== null &&
				r.outcome !== "indefinido" &&
				r.outcome !== "sumiu" &&
				r.outcome !== "cumprido",
		).length,
		melhorou: count("melhorou"),
		piorou: count("piorou"),
		igual: count("igual"),
		cumprido: count("cumprido"),
		sumiu: count("sumiu"),
		pending: rows.filter((r) => r.outcome === null).length,
		corroborated: rows.filter((r) => r.acted === true).length,
		baseDisappearancePct: Math.round(MEASURED_BASE_DISAPPEARANCE * 1000) / 10,
		moneyFellCount: moneyFellSeen,
	};
}
