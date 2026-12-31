import { describe, expect, it } from "vitest";
import { buildTrafficStatement, type StatementSessionInput } from "./traffic-statement";

// Two products whose pages lose visits at very different rates, which is
// what the instrumented account looks like: the button of one is visible
// on arrival and the other's is not.

const WIN = { windowStart: "2026-10-09", windowEnd: "2026-11-08", conversionModel: "checkout" };
const ROBO = "/products/robo-aspirador";
const POTES = "/products/potes-hermeticos";

function visits(
	campaign: string,
	path: string,
	total: number,
	lost: number,
	sold = 0,
	placement = "Instagram_Feed",
): StatementSessionInput[] {
	return Array.from({ length: total }, (_, i) => ({
		eventCount: 5,
		userAgent: null,
		aggregate: {
			attribution: {
				first_touch: {
					source: "FB",
					campaign: `${campaign}|${campaign.padStart(12, "9")}`,
					landing_url: `https://loja.com${path}`,
					utm_term: placement,
				},
			},
			...(i < lost
				? { max_scroll_depth: 0, surface_progression: ["a"] }
				: { max_scroll_depth: 80, reached_thank_you: i < lost + sold }),
		},
	}));
}

/** Robô loses 5% and Potes 56%, and Potes sells more per visit. */
const store = () => [
	...["11", "12", "13", "14"].flatMap((c) => visits(c, ROBO, 400, 20, 4)),
	...["21", "22", "23", "24"].flatMap((c, i) => visits(c, POTES, 400, 225 + i, 8)),
];
const build = (rows: StatementSessionInput[], over = {}) =>
	buildTrafficStatement(rows, { ...WIN, ...over });
const campaign = (st: ReturnType<typeof build>, id: string) =>
	st.campaigns.find((c) => c.name === id)!;

describe("an account that sells several products", () => {
	it("does not call a campaign good for selling the easier page", () => {
		const st = build(store());
		expect(st.products.map((p) => p.key)).toEqual(["robo-aspirador", "potes-hermeticos"]);
		expect(new Set(st.campaigns.map((c) => c.verdict))).toEqual(new Set(["entregando"]));
	});

	it("would have, with everything in one pile", () => {
		// The premise. If this stops holding, the test above proves nothing.
		const one = new Map([ROBO, POTES].map((path) => [path, "Loja"]));
		const st = build(store(), { products: one });
		expect(st.products).toEqual([]);
		expect(campaign(st, "11").verdict).toBe("escalar");
		expect(campaign(st, "24").verdict).toBe("corrigir");
	});

	it("catches a campaign that is bad for its product and ordinary for the account", () => {
		const st = build([...store(), ...visits("15", ROBO, 400, 140, 4)]);
		const c = campaign(st, "15");
		expect(c.product).toBe("robo-aspirador");
		expect(c.normalBlindPct).toBe(5);
		expect(c.verdict).toBe("corrigir");
	});

	it("says it cannot judge the only campaign of a product", () => {
		const st = build([...store(), ...visits("31", "/products/travesseiro", 200, 120)]);
		const c = campaign(st, "31");
		expect(c.normalBlindPct).toBeNull();
		expect(c.verdict).toBe("sem_comparacao");
	});

	it("still says so when that whole product is bad", () => {
		// One campaign on each colour of the page: no page has enough of
		// them to take the blame, and they all lose alike.
		const pillows = ["azul", "branco", "verde"].flatMap((colour, i) =>
			visits(`3${i}`, `/products/travesseiro-${colour}`, 300, 240, 3),
		);
		const st = build([...store(), ...pillows]);
		expect(st.products.find((p) => p.key === "travesseiro")!.verdict).not.toBeNull();
		expect(st.accountVerdict).toBeNull();
	});

	it("does not take a product without a sale for a broken measurement", () => {
		const rows = visits("31", "/products/travesseiro", 400, 20).map((r) => ({
			...r,
			aggregate: { ...r.aggregate, checkout_reached: true },
		}));
		const st = build([...store(), ...rows]);
		expect(campaign(st, "31").cutUnsafeReason).not.toBe("medicao_de_compra_quebrada");
	});

	it("asks for the page that loses too many on its own", () => {
		const st = build(store());
		expect(st.landingPages.find((p) => p.path === POTES)!.verdict).toBe("corrigir");
		expect(st.landingPages.find((p) => p.path === ROBO)!.verdict).toBe("entregando");
	});

	it("keeps every visit: campaigns and pages carry the account's own numbers", () => {
		const rows = [...store(), ...visits("11", POTES, 20, 10)];
		const st = build(rows);
		expect(campaign(st, "11").sessions).toBe(420);
		expect(campaign(st, "11").product).toBe("robo-aspirador");
		expect(st.landingPages.find((p) => p.path === POTES)!.sessions).toBe(1620);
		expect(st.products.reduce((n, p) => n + p.sessions, 0)).toBe(rows.length);
	});
});

describe("a campaign that spreads over several products", () => {
	it("is compared with what those pages lose, in its own proportions", () => {
		const st = build([
			...store(),
			...visits("41", ROBO, 200, 10),
			...visits("41", POTES, 200, 113),
		]);
		const c = campaign(st, "41");
		expect(c.product).toBeNull();
		expect(c.normalBlindPct).toBeCloseTo(30.7, 0);
		expect(c.verdict).toBe("entregando");
	});
});

describe("a place that carries the harder product", () => {
	const rows = () => [
		...store(),
		...visits("21", POTES, 380, 214, 8, "Facebook_Stories"),
		...visits("11", ROBO, 20, 1, 0, "Facebook_Stories"),
	];
	const place = (st: ReturnType<typeof build>) =>
		st.placements.find((p) => p.name === "Facebook_Stories")!;

	it("is not blamed for the product", () => {
		const own = place(build(rows()));
		expect(own.restBlindPct).toBeCloseTo(54.1, 0);
		expect(own.verdict).toBe("entregando");
	});

	it("nor for the page, when the account is a single product", () => {
		const one = new Map([ROBO, POTES].map((path) => [path, "Loja"]));
		const st = build(rows(), { products: one });
		// Far above the account, and no worse than its own pages elsewhere.
		expect(place(st).arrivedBlindPct - st.accountBlindPct).toBeGreaterThan(10);
		expect(place(st).pointsAboveRest).toBeLessThan(0);
	});
});

describe("a place that loses people on any page", () => {
	// Audience Network, in short: 8 in 10 wherever it sends them.
	const AN = "an";

	it("is not counted against the page or the campaign it ran on", () => {
		const st = build([
			...store(),
			...visits("11", ROBO, 60, 50, 0, AN),
			...visits("51", ROBO, 200, 10, 2),
			...visits("51", ROBO, 600, 500, 0, AN),
		]);
		expect(st.placesLeftOut).toEqual([AN]);
		const page = st.landingPages.find((p) => p.path === ROBO)!;
		expect(page.arrivedBlindPct).toBeGreaterThan(20);
		expect(page.judgedOn.blindPct).toBe(5);
		expect(page.verdict).toBe("entregando");
		expect(campaign(st, "51").judgedOn).toEqual({ sessions: 200, blindPct: 5 });
		expect(campaign(st, "51").verdict).toBe("entregando");
	});

	it("still answers for the page when it is the only one feeding it", () => {
		const st = build([...store(), ...visits("61", "/products/sofa", 600, 500, 0, AN)]);
		expect(st.placesLeftOut).toEqual([]);
		expect(st.landingPages.find((p) => p.path === "/products/sofa")!.judgedOn.sessions).toBe(600);
	});
});

describe("a page that loses half of its visits", () => {
	it("is never told it is doing well, even inside the margin", () => {
		const st = build([
			...["11", "12", "13", "14"].flatMap((c) => visits(c, ROBO, 400, 20, 4)),
			...["21", "22", "23"].flatMap((c) => visits(c, POTES, 150, 77, 3)),
		]);
		expect(st.landingPages.find((p) => p.path === POTES)!.verdict).toBe("observar");
	});
});

describe("one product", () => {
	it("is judged as before, and still lists its pages to be told apart", () => {
		const st = build([
			...visits("21", POTES, 400, 200, 8),
			...visits("22", `${POTES}-de-vidro`, 400, 100, 8),
		]);
		expect(st.products).toEqual([]);
		expect(st.campaigns.every((c) => c.product === null)).toBe(true);
		expect(st.productPages.map((p) => p.key)).toEqual(["potes-hermeticos", "potes-hermeticos"]);
	});

	it("becomes two when the customer says so", () => {
		const st = build(
			[
				...visits("21", POTES, 400, 200, 8),
				...visits("22", `${POTES}-de-vidro`, 400, 100, 8),
			],
			{ products: new Map([[`${POTES}-de-vidro`, "Potes de vidro"]]) },
		);
		expect(st.products.map((p) => p.name).sort()).toEqual(["Potes Hermeticos", "Potes de vidro"]);
	});
});

describe("a business that sells by conversation", () => {
	it("counts contacts per service", () => {
		const talk = (rows: StatementSessionInput[], n: number) =>
			rows.map((r, i) => ({
				...r,
				aggregate: { ...r.aggregate, contact_started: i >= rows.length - n },
			}));
		const st = build(
			[
				...talk(visits("1", "/implante-dentario", 300, 60), 30),
				...talk(visits("2", "/clareamento", 200, 40), 4),
			],
			{ conversionModel: "whatsapp" },
		);
		expect(st.products.map((p) => [p.name, p.resultsPer100])).toEqual([
			["Implante Dentario", 10],
			["Clareamento", 2],
		]);
	});
});
