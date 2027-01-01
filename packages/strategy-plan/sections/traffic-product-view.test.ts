import { describe, expect, it } from "vitest";
import { choosePages } from "../../../workers/verification/paid-page-capture";
import { PAGE_FLOOR_PCT, pageFix, whatWorks } from "./traffic-fix-steps";
import {
	ZERO_BY_CHANCE,
	correctionsToSave,
	productNextStep,
	scopeToProduct,
} from "./traffic-product-view";
import { groupPages } from "./traffic-products";
import { trafficWordsFor } from "@/libs/traffic-words-server";
import {
	MAX_FALSE_ZERO_RISK,
	PAGE_ALONE_FLOOR,
	buildTrafficStatement,
	type StatementSessionInput,
} from "./traffic-statement";

const WIN = { windowStart: "2026-10-09", windowEnd: "2026-11-08", conversionModel: "checkout" };
const ROBO = "/products/robo-aspirador";
const POTES = "/products/potes-hermeticos";
const CAMA = "/products/cama-elastica";

function visits(
	campaign: string,
	path: string,
	total: number,
	lost: number,
	sold = 0,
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
					utm_term: "Instagram_Feed",
				},
			},
			...(i < lost
				? { max_scroll_depth: 0, surface_progression: ["a"] }
				: { max_scroll_depth: 80, reached_thank_you: i < lost + sold }),
		},
	}));
}

const robo = [
	...visits("101", ROBO, 400, 20, 10),
	...visits("102", ROBO, 400, 24, 9),
	...visits("103", ROBO, 400, 18, 11),
];
const potes = [
	...visits("201", POTES, 400, 224, 12),
	...visits("202", POTES, 400, 228, 10),
	...visits("203", POTES, 400, 220, 11),
];
const stepOf = (rows: StatementSessionInput[], key: string) => {
	const s = buildTrafficStatement(rows, WIN);
	return productNextStep(s, s.products.find((p) => p.key === key)!);
};

describe("a product with a single campaign", () => {
	it("is not told that every campaign fails alike, nor that all is well", () => {
		const rows = [...robo, ...visits("301", CAMA, 500, 400, 8)];
		const s = buildTrafficStatement(rows, WIN);
		expect(s.products.find((p) => p.key === "cama-elastica")!.verdict).toBeNull();
		expect(stepOf(rows, "cama-elastica").kind).toBe("sem_comparacao");
	});
});

describe("the statement of one product", () => {
	const whole = buildTrafficStatement([...robo, ...potes], WIN);

	it("holds only what is about it", () => {
		const s = scopeToProduct(whole, "robo-aspirador")!;
		expect(s.campaigns).toHaveLength(3);
		expect(s.landingPages.map((p) => p.path)).toEqual([ROBO]);
		expect(s.landingPages[0].wasteShare).toBe(100);
		expect(s.totals.sessions).toBe(1200);
		expect(s.totals.purchases).toBe(30);
		expect(s.accountBlindPct).toBeCloseTo(5.2, 1);
		expect(s.products).toEqual([]);
	});

	it("does not exist for a name nobody has", () => {
		expect(scopeToProduct(whole, "sumiu")).toBeNull();
	});

	it("says a product without sales sold nothing, not that we cannot see them", () => {
		const s = scopeToProduct(
			buildTrafficStatement([...robo, ...potes, ...visits("301", CAMA, 400, 20)], WIN),
			"cama-elastica",
		)!;
		expect(whatWorks(s).measured).toBe(false);
		expect(whatWorks({ ...s, measured: true }).measured).toBe(true);
		expect(whatWorks({ ...s, measured: true }).pages).toEqual([]);
	});
});

describe("what to do about a product", () => {
	it("starts with the page that loses too many", () => {
		expect(stepOf([...robo, ...potes], "potes-hermeticos")).toEqual({
			kind: "pagina",
			paths: [POTES],
		});
	});

	it("leaves alone the one that keeps people and sells", () => {
		expect(stepOf([...robo, ...potes], "robo-aspirador")).toEqual({ kind: "nada" });
	});

	it("points at a product nobody buys, when the visits were enough to expect it", () => {
		const rows = [...robo, ...potes, ...visits("301", CAMA, 400, 20)];
		expect(stepOf(rows, "cama-elastica")).toEqual({ kind: "sem_resultado" });
	});

	it("does not call a product fine on few visits", () => {
		const rows = [...robo, ...potes, ...visits("301", CAMA, 100, 5, 2)];
		expect(stepOf(rows, "cama-elastica")).toEqual({ kind: "pouca_visita" });
	});

	it("says nothing about sales when no sale is measured at all", () => {
		const unseen = [101, 201].flatMap((c, i) => visits(String(c), [ROBO, CAMA][i], 500, 20));
		expect(stepOf(unseen, "cama-elastica")).toEqual({ kind: "nada" });
	});
});

describe("saving a rearranged list", () => {
	const visitsOf = new Map([
		["/products/veda", 100],
		["/products/veda-kit", 500],
		["/products/robo", 300],
	]);
	const before = new Map([
		["/products/veda", "Veda"],
		["/products/veda-kit", "Veda"],
		["/products/robo", "Robo"],
	]);

	it("holds the rest of the group in place when a page leaves it", () => {
		const after = new Map(before).set("/products/veda-kit", "Potes");
		const saved = correctionsToSave(before, after);
		expect(saved).toEqual([
			{ path: "/products/veda", product: "Veda" },
			{ path: "/products/veda-kit", product: "Potes" },
		]);
		const groups = groupPages(visitsOf, new Map(saved.map((s) => [s.path, s.product])));
		expect(groups.get("/products/veda")!.name).toBe("Veda");
		expect(groups.get("/products/veda-kit")!.name).toBe("Potes");
	});

	it("saves nothing when nothing changed", () => {
		expect(correctionsToSave(before, new Map(before))).toEqual([]);
	});
});

describe("numbers the browser keeps a copy of", () => {
	it("are the engine's", () => {
		expect(ZERO_BY_CHANCE).toBe(MAX_FALSE_ZERO_RISK);
		expect(PAGE_FLOOR_PCT).toBe(PAGE_ALONE_FLOOR);
	});

	it("name the ads to change on a page judged on its own", async () => {
		const fix = pageFix({
			verdict: "anuncio_errado",
			facts: null,
			copy: null,
			medianLoadMs: null,
			elsewhereMedianPct: null,
			campaigns: [
				{ displayName: "ruim", arrivedBlind: 60, judgedOn: { blindPct: 60 } },
				{ displayName: "boa", arrivedBlind: 10, judgedOn: { blindPct: 10 } },
			],
			words: await trafficWordsFor("pt-BR"),
		});
		expect(fix.copy).toEqual([{ kind: "campaign", text: "ruim" }]);
	});
});

describe("which pages get a picture", () => {
	it("includes every product, even one that wastes little", () => {
		const waste = Array.from({ length: 14 }, (_, i) => ({
			path: `/collections/linha-${i}`,
			rank: 2,
			sessions: 500 - i,
		}));
		const picked = choosePages([
			{ path: "/products/pedido", rank: 0, sessions: 0 },
			...waste,
			{ path: POTES, rank: 2, sessions: 90 },
			{ path: ROBO, rank: 2, sessions: 60 },
		]).map((r) => r.path);
		expect(picked[0]).toBe("/products/pedido");
		expect(picked).toContain(POTES);
		expect(picked).toContain(ROBO);
		expect(picked).toHaveLength(12);
	});
});
