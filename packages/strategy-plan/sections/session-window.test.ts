import { describe, expect, it } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { readSessionWindow, WINDOW_FIELDS } from "./session-window";
import { foldDay } from "./traffic-rollup";
import {
	buildTrafficStatement,
	reachedCheckout,
	sawNothing,
	sawThePage,
} from "./traffic-statement";

const DAY = 86400000;
const END = new Date("2027-01-31T12:00:00.000Z");
const START = new Date(END.getTime() - 30 * DAY);

/** One visit every hour, answered the way the query answers. */
function fakeDb(opts: { broken?: number } = {}) {
	const all = Array.from({ length: 30 * 24 }, (_, i) => ({
		startedAt: new Date(END.getTime() - (i + 0.5) * 3600000),
		eventCount: 3,
		userAgent: null,
		slim: i === opts.broken ? null : JSON.stringify({ load_ms: i }),
	}));
	return {
		$queryRawUnsafe: async (_sql: string, _env: string, from: Date, to: Date, limit: number) =>
			all.filter((r) => r.startedAt >= from && r.startedAt < to).slice(0, limit),
	} as unknown as PrismaClient;
}

describe("the visits of a period", () => {
	it("reads every one when they fit", async () => {
		const w = await readSessionWindow(fakeDb(), "e", START, END);
		expect(w.rows).toHaveLength(720);
		expect(w.whole).toBe(true);
		expect(w.from).toEqual(START);
	});

	it("leaves the oldest behind when they do not, and says from when it read", async () => {
		const w = await readSessionWindow(fakeDb(), "e", START, END, 100);
		expect(w.rows).toHaveLength(100);
		expect(w.whole).toBe(false);
		expect(w.rows[0].aggregate.load_ms).toBe(0);
		expect(w.from).toEqual(w.rows[99].startedAt);
	});

	it("is whole when the cap is exactly the number of visits", async () => {
		const w = await readSessionWindow(fakeDb(), "e", START, END, 720);
		expect(w.whole).toBe(true);
	});

	it("drops a visit that cannot be parsed, not the request", async () => {
		const w = await readSessionWindow(fakeDb({ broken: 5 }), "e", START, END);
		expect(w.rows).toHaveLength(719);
	});
});

describe("the fields asked for", () => {
	it("are all the ones the statement and the rollup look at", () => {
		const asked = new Set<string>();
		const visit = (i: number) => {
			const stored: Record<string, unknown> = {
				attribution: {
					first_touch: {
						campaign: `c${i % 3}`,
						medium: "feed",
						utm_term: i % 2 ? "an" : "Instagram_Reels",
						fbclid: `f${i}`,
						landing_url: "https://loja.com/products/x",
					},
				},
				surface_progression: i % 4 ? ["/products/x"] : ["/products/x", "/cart"],
				load_ms: 1200,
				dom_ready_ms: 900,
				max_scroll_depth: i % 5 ? 0 : 40,
			};
			return {
				eventCount: 3,
				userAgent: i % 2 ? "iPhone" : "Android",
				aggregate: new Proxy(stored, {
					get(t, k) {
						if (typeof k === "string") asked.add(k);
						return t[k as string];
					},
				}),
			};
		};
		const rows = Array.from({ length: 900 }, (_, i) => visit(i));
		for (const conversionModel of [null, "checkout", "whatsapp", "lead_form"]) {
			buildTrafficStatement(rows, {
				windowStart: "2027-01-01",
				windowEnd: "2027-01-31",
				conversionModel,
				previous: rows,
			});
			foldDay("2027-01-10", rows, conversionModel);
		}
		for (const r of rows.slice(0, 10)) {
			sawNothing(r.aggregate);
			sawThePage(r);
			reachedCheckout(r.aggregate);
		}
		asked.delete("attribution");
		expect([...asked].filter((k) => !(WINDOW_FIELDS as readonly string[]).includes(k))).toEqual([]);
		expect(asked.size).toBeGreaterThan(15);
	});
});
