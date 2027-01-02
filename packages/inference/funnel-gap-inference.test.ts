import { describe, expect, it } from "vitest";
import { resolveFunnelModel } from "../classification/funnel-resolver";
import {
	computeFunnelGapInferences,
	funnelGapNotRun,
	pagesWithOtherExits,
	type FunnelGapInput,
} from "./funnel-gap-inference";

const at = (path: string) => `https://loja.com${path}`;
const page = (path: string, classifiedPageType: string, live = true) => ({
	url: at(path),
	path,
	classifiedPageType,
	title: null,
	live,
});
const link = (from: string, to: string, linkWeight = 0.9) => ({
	sourceUrl: at(from),
	targetUrl: at(to),
	linkWeight,
	linkIntent: "cta",
});

const STORE = [
	page("/", "homepage"),
	page("/colecao", "category"),
	page("/produto/a", "product"),
	page("/produto/b", "product"),
	page("/cart", "cart"),
	page("/checkout", "checkout"),
];

function run(over: Partial<FunnelGapInput> & { businessModel?: string } = {}) {
	const { businessModel = "ecommerce", ...input } = over;
	const { stages, modelType } = resolveFunnelModel(businessModel, null);
	return computeFunnelGapInferences({
		pages: STORE,
		relations: [link("/", "/colecao"), link("/colecao", "/produto/a"), link("/produto/a", "/")],
		pagesWithOtherExits: [],
		comprehensive: true,
		stages,
		modelType,
		scoping: { workspace_ref: "w", environment_ref: "e", subject_ref: "s", path_scope: null },
		cycleRef: "c",
		...input,
	});
}
const keys = (r: ReturnType<typeof run>) => r.inferences.map((i) => i.inference_key);
const dead = { inference_key: "funnel_dead_end_page", reasoning_slots: { count: 1, pages: "/blog" } };

describe("a store that sells through buttons", () => {
	it("has no dead ends for having no link to the cart", () => {
		expect(keys(run())).toEqual([]);
	});

	it("loses the old false alarm without a claim that it was solved", () => {
		const { outcomeFor } = run();
		expect(outcomeFor({ inference_key: "funnel_dead_end_page" })).toBe("withdrawn");
		expect(outcomeFor({ inference_key: "funnel_broken_path_decision_to_purchase" })).toBe("withdrawn");
	});
});

describe("a page people leave by link", () => {
	const pages = [...STORE, page("/blog/x", "blog"), page("/blog/y", "blog")];
	const relations = [link("/", "/colecao"), link("/blog/x", "/sobre"), link("/blog/y", "/sobre")];

	it("is a dead end when none of its exits goes on, one problem for all", () => {
		const r = run({ pages, relations });
		const found = r.inferences.filter((i) => i.inference_key === "funnel_dead_end_page");
		expect(found).toHaveLength(1);
		expect(found[0].reasoning_slots).toEqual({ count: 2, pages: "/blog/y, /blog/x" });
	});

	it.each([
		["a button", { pagesWithOtherExits: [at("/blog/x"), at("/blog/y/")] }],
		["links we did not read", { relations: [link("/", "/colecao")] }],
		["only a part of the site read", { comprehensive: false }],
	])("says nothing with %s", (_, over) => {
		expect(keys(run({ pages, relations, ...over }))).not.toContain("funnel_dead_end_page");
	});

	it("says nothing about a page that is gone", () => {
		const gone = pages.map((p) => (p.classifiedPageType === "blog" ? { ...p, live: false } : p));
		expect(keys(run({ pages: gone, relations }))).not.toContain("funnel_dead_end_page");
	});

	it("is solved only when every page was judged", () => {
		const fixed = [link("/", "/colecao"), link("/blog/x", "/produto/a"), link("/blog/y", "/produto/a")];
		expect(run({ pages, relations: fixed }).outcomeFor(dead)).toBe("cleared");
		expect(run({ pages, relations: fixed, comprehensive: false }).outcomeFor(dead)).toBe("unseen");
		expect(run({ pages, relations: fixed.slice(0, 2) }).outcomeFor(dead)).toBe("withdrawn");
	});
});

describe("a missing stage", () => {
	it("is not claimed for pages reached by acting", () => {
		const noCheckout = STORE.filter((p) => !["cart", "checkout"].includes(p.classifiedPageType));
		expect(keys(run({ pages: noCheckout })).filter((k) => k.startsWith("funnel_missing"))).toEqual([]);
	});

	it("is not claimed when the pages point to another business", () => {
		expect(keys(run({ businessModel: "saas", pages: STORE })).filter((k) => k.startsWith("funnel_missing"))).toEqual([]);
	});
});

it("touches only its own problems, and keeps them when it could not run", () => {
	expect(run().outcomeFor({ inference_key: "trust_boundary_crossed" })).toBeUndefined();
	expect(funnelGapNotRun().outcomeFor(dead)).toBe("unseen");
	expect(funnelGapNotRun().outcomeFor({ inference_key: "funnel_step_friction_cost" })).toBeUndefined();
});

it("reads buttons, outside links and forms as ways out, but not the search box", () => {
	const out = pagesWithOtherExits([
		{ evidence_type: "copy_elements", payload: { url: at("/a"), cta_texts: ["Comprar"] } },
		{ evidence_type: "copy_elements", payload: { url: at("/b"), cta_texts: [] } },
		{ evidence_type: "page_content", payload: JSON.stringify({ url: at("/c"), external_link_count: 2 }) },
		{ evidence_type: "form", payload: { page_url: at("/d"), action: "/cart/add", field_names: ["id"] } },
		{ evidence_type: "form", payload: { page_url: at("/e"), action: "/search", field_names: ["q"] } },
	]);
	expect([...out].sort()).toEqual(["/a", "/c", "/d"].map(at));
});
