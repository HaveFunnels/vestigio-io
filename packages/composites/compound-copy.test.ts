import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { COMPOUND_COPY, COMPOUND_VERIFICATION_NOTE } from "./compound-copy";
import {
	buildCompoundInputs,
	detectCompoundFindings,
	type CompoundType,
} from "./compound-findings";
import type { EngineTranslations } from "../projections/types";

// A Portuguese account read "Your sensitive endpoint exposed on /
// (sitewide) is blocking tracking scripts" in the middle of its action
// list. The sentences were written inside the detectors, in whichever
// language the author had at hand, and two of the findings they joined
// were ones the product had decided not to show.

const LOCALES = ["en", "pt-BR", "es", "de"] as const;
const TYPES = Object.keys(COMPOUND_COPY) as CompoundType[];
const ENGLISH = /\b(the|your|with|and|before|after|buyers?|without|will)\b/i;

function dict(locale: string) {
	return JSON.parse(
		fs.readFileSync(
			path.join(__dirname, "..", "..", "dictionary", `${locale}.json`),
			"utf8",
		),
	);
}

function texts(type: CompoundType, locale: (typeof LOCALES)[number]) {
	const c = COMPOUND_COPY[type][locale];
	return [c.narrative, ...c.steps, ...Object.values(c.links)];
}

const ptBR = { ...dict("pt-BR").engine, locale: "pt-BR" } as EngineTranslations;

const inference = (key: string, extra: Record<string, unknown> = {}) => ({
	inference_key: key,
	conclusion_value: "true",
	severity_hint: "high",
	confidence: 80,
	scoping: { surface_ref: "/" },
	...extra,
});
const value = (key: string, confidence = 80) => ({
	inference_key: key,
	confidence,
	estimated_impact: { range: { min: 1000, max: 3000 } },
});

function detect(
	inferences: ReturnType<typeof inference>[],
	values: ReturnType<typeof value>[],
) {
	return detectCompoundFindings(
		buildCompoundInputs(inferences, values, ptBR),
		null,
		null,
		"pt-BR",
	);
}

describe("compound copy", () => {
	it("says the same things in every language", () => {
		for (const type of TYPES) {
			const en = COMPOUND_COPY[type].en;
			for (const locale of LOCALES) {
				const c = COMPOUND_COPY[type][locale];
				expect(c.steps.length, `${type} ${locale}`).toBe(en.steps.length);
				expect(Object.keys(c.links), `${type} ${locale}`).toEqual(Object.keys(en.links));
				for (const text of texts(type, locale)) expect(text.trim()).not.toBe("");
			}
		}
	});

	it("has no English outside the English version", () => {
		for (const type of TYPES) {
			for (const locale of ["pt-BR", "es", "de"] as const) {
				for (const text of texts(type, locale)) expect(text).not.toMatch(ENGLISH);
			}
		}
	});

	it("carries no money, no em-dash and no Auditoria", () => {
		for (const type of TYPES) {
			for (const locale of LOCALES) {
				for (const text of [...texts(type, locale), COMPOUND_VERIFICATION_NOTE[locale]]) {
					expect(text).not.toMatch(/—|[$€]|auditoria/i);
				}
			}
		}
	});

	it("has a title for every type in every language", () => {
		for (const locale of LOCALES) {
			const titles = dict(locale).engine.compound_type_titles;
			for (const type of TYPES) expect(titles[type], `${type} ${locale}`).toBeTruthy();
		}
	});

	it("covers every link the detectors add that is not a finding", () => {
		const src = fs.readFileSync(path.join(__dirname, "compound-findings.ts"), "utf8");
		const literal = [...src.matchAll(/finding_key: '([a-z_]+)'/g)].map((m) => m[1]);
		const covered = new Set(TYPES.flatMap((t) => Object.keys(COMPOUND_COPY[t].en.links)));
		expect(literal.length).toBeGreaterThan(20);
		for (const key of literal) expect(covered.has(key), key).toBe(true);
	});
});

describe("compound detection", () => {
	it("writes the whole compound in the account's language", () => {
		const [cf] = detect(
			[inference("sensitive_endpoint_exposed"), inference("tracking_stack_gaps")],
			[value("sensitive_endpoint_exposed"), value("tracking_stack_gaps")],
		);
		expect(cf.compound_type).toBe("security_revenue_chain");
		const all = [cf.narrative, ...cf.remediation_chain, ...cf.chain.map((l) => l.description)];
		for (const text of all) {
			expect(text).not.toMatch(ENGLISH);
			expect(text).not.toContain("{finding}");
		}
		expect(cf.narrative).toContain(ptBR.inference_titles.sensitive_endpoint_exposed);
	});

	it("does not build on a finding the product hides", () => {
		const infs = [inference("sensitive_endpoint_exposed"), inference("tracking_stack_gaps")];
		expect(detect(infs, [value("sensitive_endpoint_exposed"), value("tracking_stack_gaps", 30)])).toEqual([]);
		expect(detect(infs, [value("sensitive_endpoint_exposed")])).toEqual([]);
	});

	it("does not build on a check that found no problem", () => {
		const infs = [
			inference("sensitive_endpoint_exposed"),
			inference("tracking_stack_gaps", { conclusion_value: "false" }),
			inference("measurement_coverage"),
		];
		expect(detect(infs, infs.map((i) => value(i.inference_key)))).toEqual([]);
	});

	it("does not pair a finding with itself", () => {
		const key = "checkout_trust_brittle_infrastructure";
		const types = detect([inference(key)], [value(key)]).map((c) => c.compound_type);
		expect(types).not.toContain("subdomain_trust_fragmentation");
	});
});
