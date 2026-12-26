import { describe, it, expect } from "vitest";
import {
	MEASUREMENT_CHANGED_ON as CHANGE,
	crossesMeasurementChange,
	weekIsAfterChange,
} from "./measurement-change";
import { compareFix, COMPARE_DAYS } from "./traffic-fixes";
import { judge } from "./traffic-scoreboard";
import { stitch, mondayOf } from "./traffic-ground-truth";
import { readTrafficSeries } from "./traffic-series";

const plus = (day: string, n: number) =>
	new Date(Date.parse(`${day}T00:00:00.000Z`) + n * 86400000).toISOString().slice(0, 10);

/** The week that holds the change. */
const monday = mondayOf(CHANGE)!.toISOString().slice(0, 10);

describe("the day the pixel started counting differently", () => {
	it("puts the day itself on neither side", () => {
		expect(crossesMeasurementChange(plus(CHANGE, -9), plus(CHANGE, -1))).toBe(false);
		expect(crossesMeasurementChange(plus(CHANGE, -9), CHANGE)).toBe(true);
		expect(crossesMeasurementChange(CHANGE, plus(CHANGE, 9))).toBe(true);
		expect(crossesMeasurementChange(plus(CHANGE, 1), plus(CHANGE, 9))).toBe(false);
		expect(weekIsAfterChange(monday)).toBe(false);
		expect(weekIsAfterChange(plus(monday, 7))).toBe(true);
	});

	const fix = (happenedOn: string, verdict = "corrigir", after = 600) =>
		compareFix({
			verdict,
			happenedOn,
			today: plus(happenedOn, COMPARE_DAYS + 1),
			before: { sessions: 2000, blind: 900 },
			after: { sessions: after, blind: after * 0.3 },
			accountBefore: { sessions: 9000, blind: 3000 },
			accountAfter: { sessions: 9000, blind: 2950 },
		});

	it("gives no before and after for a fix whose days straddle it", () => {
		const r = fix(CHANGE, "corrigir", 2000);
		expect(r).toMatchObject({ result: "medicao_mudou", beforePct: null, afterPct: null, noRate: true });
		expect(r.accountBeforePct).toBeNull();
		expect(fix(plus(CHANGE, COMPARE_DAYS), "corrigir", 2000).result).toBe("medicao_mudou");
		expect(fix(plus(CHANGE, COMPARE_DAYS + 1), "corrigir", 2000).result).toBe("melhorou");
	});

	it("still says whether the traffic stopped, which needs no rate", () => {
		expect(fix(CHANGE, "desligar", 10)).toMatchObject({ result: "parou", noRate: false });
		expect(fix(CHANGE, "desligar", 2000).result).toBe("continua");
	});

	it("leaves our own verdicts unanswered rather than graded on two methods", () => {
		const base = {
			verdict: "cortar",
			claimedPct: 40,
			laterPct: 70,
			laterSessions: 1000,
			originalSessions: 1000,
			rulerThen: 2,
			rulerNow: 2,
		};
		expect(judge(base).outcome).toBe("piorou");
		expect(judge({ ...base, measurementChanged: true }).outcome).toBe("indefinido");
		expect(judge({ ...base, laterSessions: 0, measurementChanged: true }).outcome).toBe(
			judge({ ...base, laterSessions: 0 }).outcome,
		);
	});

	const series = async (first: string, pcts: number[]) =>
		readTrafficSeries(
			{
				$queryRawUnsafe: async () =>
					pcts.map((p, i) => ({
						week: new Date(`${plus(first, i * 7)}T00:00:00.000Z`),
						dimension: "account",
						key: "*",
						label: null,
						sessions: BigInt(1000),
						blind: BigInt(p * 10),
					})),
			} as never,
			"env",
		);

	it("reads a trend only from weeks measured the same way", async () => {
		// Flat, a jump at the change, flat again: nothing got worse.
		const three = await series(plus(monday, -14), [30, 30, 38, 45, 45, 45]);
		expect(three.account).toHaveLength(6);
		expect(three.trend).toHaveLength(3);
		expect(three.driftPoints).toBeNull();
		expect(three.measurementChangedOn).toBe(CHANGE);
		const four = await series(plus(monday, -14), [30, 30, 38, 45, 45, 45, 45]);
		expect(four.driftPoints).toBe(0);
	});

	it("does not mention the change to an account that started after it", async () => {
		expect((await series(plus(monday, 7), [45, 45])).measurementChangedOn).toBeNull();
	});

	it("does not pair the weeks on either side with the customer's own numbers", () => {
		const at = (first: string) =>
			stitch(
				[30, 45].map((blindPct, i) => ({ week: plus(first, i * 7), blindPct, sessions: 500 })),
				[30, 20].map((showed, i) => ({
					week: plus(first, i * 7),
					booked: null,
					showed,
					revenueBrl: null,
					note: null,
				})),
			);
		expect(at(plus(monday, -14)).paired).toBe(1);
		expect(at(plus(monday, -7)).paired).toBe(0);
		expect(at(monday).paired).toBe(0);
		expect(at(plus(monday, 7)).paired).toBe(1);
	});
});
