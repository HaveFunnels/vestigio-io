import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { IMPACT_BASELINES, POSITIVE_IMPACT_BASELINES } from "../impact/baselines";
import { INFERENCE_TITLES } from "./engine";
import { REMEDIATION_CATALOG } from "./remediation-catalog";

// Every finding with a value attached reaches the actions screen with a
// title, a cause, an effect and the steps to fix it. When a dictionary lacks
// one, the engine prints its own literal, silently: English for the first
// three, Portuguese for the steps. So the gap has to fail here.

type Fix = { remediation_steps: string[]; verification_notes: string };

function engineOf(locale: string) {
	return JSON.parse(
		fs.readFileSync(
			path.join(__dirname, "..", "..", "dictionary", `${locale}.json`),
			"utf8",
		),
	).engine;
}

const ENGLISH = /\b(the|your|and|before|after|buyers?|without|from)\b/i;
const PORTUGUESE =
	/\b(não|você|uma|dos|das|seus?|suas?|são|também|até|página|botão|comprador|aguardando|pra)\b/i;

/** Words of one language that are normal in another. */
const FOREIGN: Record<string, RegExp> = {
	"pt-BR": ENGLISH,
	es: /\b(the|your|and|before|after|buyers?|without|from|não|você|uma|seus?|suas?|são|também|até|botão|aguardando|pra)\b/i,
	de: /\b(the|your|and|before|after|buyers?|without|from|não|você|uma|seus?|suas?|são|também|até|página|botão|aguardando|pra)\b/i,
	en: PORTUGUESE,
};

const keys = [
	...new Set([
		...Object.keys(IMPACT_BASELINES),
		...Object.keys(POSITIVE_IMPACT_BASELINES),
	]),
];

/** What the screen prints for an account in that language. */
function shown(key: string, locale: string) {
	// English accounts read everything but the steps from the code
	// (see loadEngineTranslationsForLocale).
	const engine = locale === "en" ? {} : engineOf(locale);
	const baseline = IMPACT_BASELINES[key] ?? POSITIVE_IMPACT_BASELINES[key];
	return {
		title:
			engine.inference_titles?.[key] ??
			INFERENCE_TITLES[key] ??
			engine.dynamic_titles?.[key] ??
			baseline.cause,
		cause:
			engine.inference_causes?.[key] ??
			engine.dynamic_causes?.[key] ??
			baseline.cause,
		effect:
			engine.inference_effects?.[key] ??
			engine.dynamic_effects?.[key] ??
			baseline.effect,
	};
}

describe.each(["pt-BR", "es", "de"])("finding text for a %s account", (locale) => {
	const engine = engineOf(locale);

	it("has a title, a cause and an effect of its own for every valued finding", () => {
		const missing = keys.filter(
			(k) =>
				(INFERENCE_TITLES[k] && !engine.inference_titles[k]) ||
				!(engine.inference_causes[k] ?? engine.dynamic_causes[k]) ||
				!(engine.inference_effects[k] ?? engine.dynamic_effects[k]),
		);
		expect(missing).toEqual([]);
	});
});

describe.each(["pt-BR", "es", "de", "en"])("finding text in %s", (locale) => {
	it("is not written in another language", () => {
		const foreign = keys.flatMap((k) =>
			Object.entries(shown(k, locale))
				.filter(([, text]) => FOREIGN[locale].test(text))
				.map(([field, text]) => `${k}.${field}: ${text}`),
		);
		expect(foreign).toEqual([]);
	}, 30_000);
});

// The catalog is the Portuguese text, so the other three need their own.
describe.each(["es", "de", "en"])("fix steps in %s", (locale) => {
	const fixes: Record<string, Fix> = engineOf(locale).remediation;

	it("exist for everything the catalog knows how to fix", () => {
		const missing = [
			...Object.keys(REMEDIATION_CATALOG),
			"funnel_missing_stage",
			"funnel_broken_path",
			"funnel_weak_connection",
		].filter((k) => !fixes[k]?.remediation_steps.length);
		expect(missing).toEqual([]);
	});

	it("are in the right language and carry no raw placeholder", () => {
		const bad = Object.entries(fixes).flatMap(([k, f]) =>
			[...f.remediation_steps, f.verification_notes]
				.filter(
					(t) =>
						// Header names (Retry-After) are English everywhere.
						FOREIGN[locale].test(t.replace(/\b[A-Z][a-z]+(-[A-Z][a-z]+)+\b/g, "")) ||
						/\{\w+\}|—/.test(t),
				)
				.map((t) => `${k}: ${t}`),
		);
		expect(bad).toEqual([]);
	});
});
