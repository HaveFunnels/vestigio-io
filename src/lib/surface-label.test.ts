import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { humanizeSurfaceLabel as humanize, type SurfaceWords } from "./surface-label";
import { INFERENCE_SURFACES } from "../../packages/projections/engine";

function wordsFor(locale: string): SurfaceWords {
	const file = path.join(process.cwd(), "dictionary", `${locale}.json`);
	return JSON.parse(fs.readFileSync(file, "utf8")).console.surface_labels;
}

const ptBR = wordsFor("pt-BR");
const humanizeSurfaceLabel = (surface: string) => humanize(surface, ptBR);

describe("surface labels in every language", () => {
	// A page note the engine can write but no dictionary knows is dropped
	// in silence, so the reader loses it without anyone noticing.
	const DROPPED_ON_PURPOSE = new Set(["behavioral", "sitewide"]);

	it.each(["en", "pt-BR", "es", "de"])("%s knows every surface of the engine", (locale) => {
		const words = wordsFor(locale);
		for (const surface of Object.values(INFERENCE_SURFACES)) {
			const note = surface.match(/\(([^)]+)\)\s*$/)?.[1].toLowerCase();
			const label = humanize(surface, words);
			expect(label, surface).not.toMatch(/(^|\s)\/\S|[()]/);
			if (note && !DROPPED_ON_PURPOSE.has(note)) {
				expect(label, surface).toContain("·");
			}
		}
	});
});

describe("humanizeSurfaceLabel", () => {
	it("returns empty string for empty input", () => {
		expect(humanizeSurfaceLabel("")).toBe("");
		expect(humanizeSurfaceLabel("   ")).toBe("");
	});

	it("translates known root path", () => {
		expect(humanizeSurfaceLabel("/")).toContain("Site");
	});

	it("translates checkout path", () => {
		expect(humanizeSurfaceLabel("/checkout")).toContain("Checkout");
	});

	it("renders arrow flow with ' → ' separator", () => {
		const out = humanizeSurfaceLabel("/cart → /checkout");
		expect(out).toMatch(/→/);
		expect(out).toContain("Checkout");
	});

	it("renders comma list with ' + ' separator", () => {
		const out = humanizeSurfaceLabel("/checkout, /pricing");
		expect(out).toMatch(/\+/);
		expect(out).toContain("Checkout");
	});

	it("translates known parenthetical as subtitle", () => {
		const out = humanizeSurfaceLabel("/ (sitewide security headers)");
		expect(out).toContain("·");
		expect(out).toContain("Site");
	});

	it("falls back to raw path for unknown surface", () => {
		expect(humanizeSurfaceLabel("/totally-unknown-path-xyz")).toBe(
			"/totally-unknown-path-xyz",
		);
	});

	it("strips unknown parenthetical jargon entirely", () => {
		// "behavioral" jargão técnico — não traduzível, descarta
		const out = humanizeSurfaceLabel("/checkout (behavioral)");
		expect(out).toContain("Checkout");
		expect(out).not.toContain("behavioral");
		expect(out).not.toContain("(");
	});

	it("handles case-insensitive lookups", () => {
		const out = humanizeSurfaceLabel("/CHECKOUT");
		expect(out).toContain("Checkout");
	});

	it("preserves arrow flow with multiple hops", () => {
		const out = humanizeSurfaceLabel("/cart → /checkout → /thank-you");
		const arrows = (out.match(/→/g) || []).length;
		expect(arrows).toBe(2);
	});
});
