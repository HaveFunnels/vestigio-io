import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

// The plan is a pt-BR document and two of the three priorities it now
// opens with arrived in English: "Script supply chain risk high. 7
// external script(s) load..." and "Your social proof doesn't
// convince". The engine has a translation layer for exactly this, and
// it was locked shut.

const ROOT = path.join(__dirname, "..", "..");
const ENGINE = fs.readFileSync(path.join(__dirname, "engine.ts"), "utf8");

function templates(): Record<string, string> {
	const d = JSON.parse(
		fs.readFileSync(path.join(ROOT, "dictionary", "pt-BR.json"), "utf8"),
	);
	return d.engine.reasoning_templates;
}

describe("pt-BR reasoning templates", () => {
	const tpl = templates();

	it("covers the keys that were rendering English", () => {
		for (const k of [
			"script_supply_chain_risk",
			"social_proof_ineffective",
			"cta_clarity_weak_on_commercial",
			"copy_cross_page_inconsistent",
			"seo_conversion_conflict",
			"oscillation_clustering",
			"commercial_pages_weak_search_representation",
			"social_previews_fail_commercial_value",
			"weak_semantic_intent_signals",
			"commercial_pages_not_exposed_for_discovery",
		]) {
			expect(tpl[k], `missing template for ${k}`).toBeTruthy();
		}
	});

	it("carries no em-dash and no interpunct", () => {
		for (const [k, v] of Object.entries(tpl)) {
			expect(v, `${k} has an em-dash`).not.toContain("—");
			expect(v, `${k} has an interpunct`).not.toContain("·");
		}
	});

	it("connects the observation to buyer behaviour, not to a generic best practice", () => {
		// House rule: a finding has to reach money or behaviour. The
		// ten new templates are checked for a buyer-facing noun rather
		// than pure technical description.
		const added = [
			"script_supply_chain_risk",
			"social_proof_ineffective",
			"cta_clarity_weak_on_commercial",
			"seo_conversion_conflict",
			"commercial_pages_weak_search_representation",
			"social_previews_fail_commercial_value",
			"commercial_pages_not_exposed_for_discovery",
		];
		for (const k of added) {
			expect(
				/compra|comprador|visitante|venda|vende|visita|confian|decidir|decis/i.test(tpl[k]),
				`${k} reads as a generic best practice`,
			).toBe(true);
		}
	});
});

describe("dynamic funnel keys", () => {
	// funnel_broken_path_browse_to_decision and friends are built at
	// runtime, so they can never appear as dictionary keys. Only the
	// title had a template path; cause and effect fell through to the
	// English literals the pack builds. The plan renders both (headline
	// falls back to cause, the "why" line to effect), so a pt-BR plan
	// printed "No link or CTA connects browse to decision" under a
	// Portuguese title. Measured on the customer's 2026-11-01 cycle:
	// 3 English causes, 5 English effects out of 21 findings.
	const SECTIONS = [
		"dynamic_titles",
		"dynamic_causes",
		"dynamic_effects",
		"dynamic_reasoning",
	] as const;
	const NAMES = [
		"funnel_missing_stage",
		"funnel_broken_path",
		"funnel_weak_connection",
		"funnel_dead_end_page",
	];

	it("resolves cause, effect AND reasoning, not only the title", () => {
		expect(ENGINE).toContain("'dynamic_causes', translations)");
		expect(ENGINE).toContain("'dynamic_effects', translations)");
		// reasoning_templates is keyed by inference_key, which a
		// runtime-built funnel key can never match, so resolveReasoning
		// needs the dynamic section as its second lookup.
		expect(ENGINE).toContain("'dynamic_reasoning', translations)");
		const fn = ENGINE.slice(ENGINE.indexOf("function resolveReasoning"));
		expect(fn.slice(0, fn.indexOf("\n}"))).toContain("dynamic_reasoning");
	});

	it("has pt-BR copy for every template in every section", () => {
		const d = JSON.parse(
			fs.readFileSync(path.join(ROOT, "dictionary", "pt-BR.json"), "utf8"),
		);
		for (const section of SECTIONS) {
			for (const name of NAMES) {
				const v = d.engine[section]?.[name];
				expect(v, `${section}.${name} missing`).toBeTruthy();
				expect(v, `${section}.${name} has an em-dash`).not.toContain("—");
			}
		}
	});

	it("keeps the placeholders the engine substitutes", () => {
		const d = JSON.parse(
			fs.readFileSync(path.join(ROOT, "dictionary", "pt-BR.json"), "utf8"),
		);
		// A translation that drops {from}/{to} would render a sentence
		// with no stage names in it at all, which reads as a generic
		// claim rather than a measurement.
		for (const section of [
			"dynamic_causes",
			"dynamic_effects",
			"dynamic_reasoning",
		] as const) {
			expect(d.engine[section].funnel_missing_stage).toContain("{stage}");
			for (const name of ["funnel_broken_path", "funnel_weak_connection"]) {
				expect(d.engine[section][name]).toContain("{from}");
				expect(d.engine[section][name]).toContain("{to}");
			}
		}
	});
});

describe("funnel stage names", () => {
	// funnel-resolver.ts defines the stage keys across four
	// business-model templates. engine.funnel_stage_names carried 4 of
	// the 18, so the rest fell through to token.replace(/_/g, " ") and
	// the customer's plan read "Sem caminho de CTA: browse -> Decisao".
	// Localizing cause and effect then repeated the raw token in three
	// fields instead of one.
	it("covers every stage key the resolver can emit, in every locale", () => {
		const resolver = fs.readFileSync(
			path.join(ROOT, "packages", "classification", "funnel-resolver.ts"),
			"utf8",
		);
		const stages = [
			...resolver.matchAll(/\{\s*key:\s*'([a-z_]+)',\s*label:\s*'[^']+'/g),
		].map((m) => m[1]);
		expect(stages.length).toBeGreaterThan(10);

		for (const loc of ["pt-BR", "es", "de"]) {
			const d = JSON.parse(
				fs.readFileSync(path.join(ROOT, "dictionary", `${loc}.json`), "utf8"),
			);
			const names = d.engine.funnel_stage_names ?? {};
			for (const stage of stages) {
				expect(names[stage], `${loc} has no name for stage '${stage}'`).toBeTruthy();
				// The English label must not be the translation.
				expect(names[stage].toLowerCase()).not.toBe(stage);
			}
		}
	});
});
