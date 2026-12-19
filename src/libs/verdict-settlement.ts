import { prisma } from "@/libs/prismaDb";
import {
	scoreVerdicts,
	DAYS_BEFORE_SCORING,
} from "../../packages/strategy-plan/sections/traffic-scoreboard";

// ──────────────────────────────────────────────
// Settling our own predictions, on a clock we control.
//
// This file exists because of a single measured fact: the account this
// product ships against had twelve verdicts issued and zero settled,
// and the reason was not the operator. `scoreVerdicts` was called from
// exactly one place, the GET of /api/traffic-statement, so a verdict
// could only ever be settled by the customer opening the screen.
//
// That is the worst possible dependency this product could have. The
// whole positioning is a scoreboard that publishes our own error, and
// the agency owner on the council measured that 3 of 40 owners open a
// panel in a given week. So the clock on the one thing that makes the
// product defensible was wired to the rarest event in the system, and
// the emptiness of the board was being read as "the operator did not
// act" when the honest reading was "the pass never ran".
//
// A prediction that only gets graded when the person being graded
// chooses to look is not a prediction, it is a brochure.
// ──────────────────────────────────────────────

/** Environments with at least one verdict old enough to grade. Asked as
 *  a query rather than by walking every environment, because the pass
 *  should cost nothing on the accounts that have nothing to settle. */
async function environmentsWithSettleableVerdicts(now: Date): Promise<string[]> {
	const cutoff = new Date(now.getTime() - DAYS_BEFORE_SCORING * 86400000);
	const rows = await prisma.$queryRawUnsafe<{ envId: string }[]>(
		`SELECT DISTINCT "envId" FROM "TrafficVerdict"
		 WHERE "outcome" IS NULL AND "issuedAt" <= $1`,
		cutoff,
	);
	return rows.map((r) => r.envId);
}

export async function settlePendingVerdicts(now: Date = new Date()): Promise<{
	environments: number;
	settled: number;
	failed: number;
}> {
	const envIds = await environmentsWithSettleableVerdicts(now);
	let settled = 0;
	let failed = 0;

	for (const envId of envIds) {
		try {
			// scoreVerdicts only ever writes rows whose outcome is still
			// null, so running this more often than necessary is cheap and
			// safe. It is deliberately NOT paired with recordVerdicts:
			// issuing a verdict requires a freshly built statement, and a
			// statement built by a background pass nobody asked for is how
			// a product starts talking to itself.
			const board = await scoreVerdicts(prisma, envId, now);
			settled += board.judged + board.sumiu + board.cumprido;
		} catch (err) {
			failed++;
			console.error(`[verdict-settlement] env ${envId} failed:`, err);
		}
	}

	return { environments: envIds.length, settled, failed };
}
