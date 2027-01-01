import fs from "node:fs";
import path from "node:path";
import { parse, TYPE, type MessageFormatElement } from "@formatjs/icu-messageformat-parser";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { resolveDynamicText } from "./engine";
import { localizeFindings } from "./localize";
import { renderReasoning } from "./reasoning-text";
import type { EngineTranslations, FindingProjection } from "./types";

// A problem is explained in the reader's language, and a sentence is
// either complete or not shown. These tests read the packs themselves, so
// a new inference without its four texts, or a text asking for a value
// its pack does not store, fails here and not on a customer's screen.

const ROOT = path.join(__dirname, "..", "..");
const LOCALES = ["en", "pt-BR", "es", "de"] as const;

const engineOf = (locale: string): EngineTranslations => ({
	...JSON.parse(fs.readFileSync(path.join(ROOT, "dictionary", `${locale}.json`), "utf8")).engine,
	locale,
});
const ENGINE = Object.fromEntries(LOCALES.map((l) => [l, engineOf(l)]));

interface Site {
	at: string;
	key: string;
	slots: Set<string>;
	/** Slots built elsewhere and only named here. */
	opaque: boolean;
}

/** Every place in the packs where a problem is written. */
function sites(): Site[] {
	const out: Site[] = [];
	const walkDir = (dir: string): string[] =>
		fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
			const p = path.join(dir, e.name);
			if (e.isDirectory()) return walkDir(p);
			return /\.ts$/.test(e.name) && !/\.test\./.test(e.name) ? [p] : [];
		});
	const files = [
		...walkDir(path.join(ROOT, "packages/inference")),
		path.join(ROOT, "packages/workspace/recompute.ts"),
	];
	for (const file of files) {
		const source = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
		const add = (node: ts.Node, key: string, slots: ts.Node | undefined) => {
			const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
			const literal = slots && ts.isObjectLiteralExpression(slots) ? slots : null;
			out.push({
				at: `${path.relative(ROOT, file)}:${line}`,
				key,
				slots: new Set(literal?.properties.map((p) => p.name?.getText() ?? "...") ?? []),
				opaque: Boolean(slots && !literal) || Boolean(literal?.properties.some((p) => !p.name)),
			});
		};
		const visit = (node: ts.Node) => {
			if (ts.isObjectLiteralExpression(node)) {
				const get = (name: string) =>
					node.properties.find((p) => p.name?.getText() === name) as ts.PropertyAssignment | undefined;
				const key = get("inference_key")?.initializer;
				if (key && get("reasoning") && /^['"`]/.test(key.getText())) {
					add(node, key.getText().slice(1, -1).replace(/\$\{.*$/, "*"), get("reasoning_slots")?.initializer);
				}
			}
			if (ts.isCallExpression(node) && node.arguments.length >= 7 && ts.isStringLiteral(node.arguments[0])) {
				const last = node.arguments[node.arguments.length - 1];
				add(node, node.arguments[0].text, ts.isObjectLiteralExpression(last) ? last : undefined);
			}
			ts.forEachChild(node, visit);
		};
		visit(source);
	}
	return out;
}

/** What a text asks for, in every branch. */
function asks(ast: MessageFormatElement[], found = new Map<string, TYPE>()) {
	for (const e of ast) {
		if (e.type === TYPE.literal || e.type === TYPE.pound) continue;
		if (e.type === TYPE.tag) {
			asks(e.children, found);
			continue;
		}
		if (!found.has(e.value) || e.type === TYPE.argument) found.set(e.value, e.type);
		if (e.type === TYPE.select || e.type === TYPE.plural) {
			for (const o of Object.values(e.options)) asks(o.value, found);
		}
	}
	return found;
}
const asked = (text: string) => asks(parse(text, { ignoreTag: true }));

describe("every problem the packs can write", () => {
	const all = sites();

	it("finds the packs", () => {
		expect(all.length).toBeGreaterThan(350);
	});

	it.each(LOCALES)("has its explanation in %s, with values the pack stores", (locale) => {
		const wrong: string[] = [];
		for (const site of all) {
			// The funnel checks name their stages at run time; next test.
			if (site.at.includes("funnel-gap-inference")) continue;
			const text = ENGINE[locale].reasoning_templates?.[site.key];
			if (!text) {
				wrong.push(`${site.at} ${site.key}: no text`);
				continue;
			}
			if (site.opaque) continue;
			for (const name of asked(text).keys()) {
				if (!site.slots.has(name) && !site.slots.has(name.replace(/^has_/, ""))) {
					wrong.push(`${site.at} ${site.key}: {${name}} is not stored`);
				}
			}
		}
		expect(wrong).toEqual([]);
	});
});

describe("problems named after a funnel stage", () => {
	it.each(LOCALES)("are written in %s with the stage in plain words", (locale) => {
		for (const key of [
			"funnel_missing_stage_decision",
			"funnel_broken_path_browse_to_decision",
			"funnel_weak_connection_browse_to_decision",
			"funnel_dead_end_page",
		]) {
			for (const section of ["dynamic_titles", "dynamic_causes", "dynamic_effects", "dynamic_reasoning"] as const) {
				const text = resolveDynamicText(key, section, ENGINE[locale]);
				expect(text, `${section} ${key}`).toBeTruthy();
				expect(text, `${section} ${key}`).not.toMatch(/[{}_]/);
				if (locale !== "en") {
					expect(text, `${section} ${key}`).not.toBe(resolveDynamicText(key, section, ENGINE.en));
				}
			}
		}
	});
});

describe("the explanations", () => {
	const pt = ENGINE["pt-BR"].reasoning_templates!;

	it.each(LOCALES)("%s has the same texts asking for the same values", (locale) => {
		const mine = ENGINE[locale].reasoning_templates!;
		expect(Object.keys(mine).sort()).toEqual(Object.keys(pt).sort());
		for (const [key, text] of Object.entries(mine)) {
			expect([...asked(text).keys()].sort(), key).toEqual([...asked(pt[key]).keys()].sort());
		}
		expect(Object.keys(ENGINE[locale].reasoning_parts!).sort()).toEqual(
			Object.keys(ENGINE["pt-BR"].reasoning_parts!).sort(),
		);
	});

	it.each(LOCALES)("%s reads like a person wrote it", (locale) => {
		for (const [key, text] of [
			...Object.entries(ENGINE[locale].reasoning_templates!),
			...Object.entries(ENGINE[locale].reasoning_parts!),
		]) {
			expect(text, key).not.toMatch(/[—–·]/);
			// In ICU an ASCII apostrophe starts a quote and eats the next value.
			expect(text, key).not.toContain("'");
			expect(text, key).not.toMatch(/\baudit|auditor/i);
			// Severity arrives as an English word: it may choose a branch, never be printed.
			expect(asked(text).get("severity"), key).not.toBe(TYPE.argument);
		}
	});
});

describe("renderReasoning", () => {
	const tr = (template: string): EngineTranslations =>
		({
			locale: "pt-BR",
			reasoning_templates: { a_problem: template, "family_*": "Etapa {stage}." },
			reasoning_parts: { one: "{n, plural, one {# formulário} other {# formulários}}", two: "sem política" },
		}) as unknown as EngineTranslations;

	it("writes the number in the words that fit it", () => {
		const t = tr("{count, plural, one {# página} other {# páginas}}.");
		expect(renderReasoning("a_problem", { count: 1 }, t)).toBe("1 página.");
		expect(renderReasoning("a_problem", { count: 1200 }, t)).toBe("1.200 páginas.");
	});

	it("shows nothing rather than half a sentence", () => {
		const t = tr("São {count} páginas: {factors}.");
		expect(renderReasoning("a_problem", null, t)).toBeNull();
		expect(renderReasoning("a_problem", { count: 2 }, t)).toBeNull();
		expect(renderReasoning("a_problem", { count: 2, factors: [{ part: "unknown" }] }, t)).toBeNull();
		expect(renderReasoning("another", { count: 2 }, t)).toBeNull();
	});

	it("joins the parts once each, and says when there are none", () => {
		const t = tr("{has_factors, select, yes {Vimos: {factors}.} other {Nada.}}");
		const factors = [{ part: "one", n: 2 }, { part: "two" }, { part: "two" }];
		expect(renderReasoning("a_problem", { factors }, t)).toBe("Vimos: 2 formulários; sem política.");
		expect(renderReasoning("a_problem", { factors: [] }, t)).toBe("Nada.");
	});

	it("finds the text of a key built at run time", () => {
		expect(renderReasoning("family_cart_to_checkout", { stage: "x" }, tr("."))).toBe("Etapa x.");
	});
});

describe("localizeFindings", () => {
	const stored = {
		inference_key: "trust_boundary_crossed",
		polarity: "negative",
		title: "stored title",
		cause: "stored cause",
		effect: "stored effect",
		root_cause: "stored root cause",
		root_cause_key: null,
		reasoning: "stored reasoning",
		reasoning_slots: null,
		remediation_steps: ["stored step"],
		verification_notes: null,
		workspace_refs: [{ id: "revenue", name: "stored name", type: "revenue" }],
	} as unknown as FindingProjection;

	it.each(LOCALES)("writes a stored finding again in %s", (locale) => {
		const [f] = localizeFindings([stored], ENGINE[locale]);
		for (const text of [f.title, f.cause, f.effect, f.root_cause, f.workspace_refs[0].name, ...(f.remediation_steps ?? [])]) {
			expect(text).toBeTruthy();
			expect(text).not.toMatch(/stored|[{}]/);
		}
		expect(f.reasoning).not.toMatch(/[{}]/);
		// What the cycle had not stored is not invented.
		expect(f.verification_notes).toBeNull();
	});

	it("names a problem that has no title by its cause", () => {
		const untitled = { ...stored, inference_key: "script_supply_chain_risk" } as FindingProjection;
		const [f] = localizeFindings([untitled], ENGINE.en);
		expect(f.title).toBe(f.cause);
		expect(f.title).not.toMatch(/stored/);
	});

	it("keeps the stored text of a problem no dictionary knows", () => {
		const unknown = { ...stored, inference_key: "never_heard_of_it" } as FindingProjection;
		const [f] = localizeFindings([unknown], ENGINE.es);
		expect([f.title, f.cause, f.effect, f.reasoning]).toEqual([
			"stored title", "stored cause", "stored effect", "stored reasoning",
		]);
	});

	it("leaves everything alone without translations", () => {
		expect(localizeFindings([stored], undefined)).toEqual([stored]);
	});
});
