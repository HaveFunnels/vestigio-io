import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { IMPACT_BASELINES, POSITIVE_IMPACT_BASELINES } from "../impact/baselines";
import { INFERENCE_TITLES } from "./engine";

// Every finding with a value attached reaches the actions screen with a
// title, a cause and an effect. When the dictionary lacks one, the engine
// prints its own English literal, silently, so the gap has to fail here.

const engine = JSON.parse(
	fs.readFileSync(
		path.join(__dirname, "..", "..", "dictionary", "pt-BR.json"),
		"utf8",
	),
).engine;

const ENGLISH = /\b(the|your|with|and|before|after|buyers?|without|will|from)\b/i;

const keys = [
	...new Set([
		...Object.keys(IMPACT_BASELINES),
		...Object.keys(POSITIVE_IMPACT_BASELINES),
	]),
];

/** What the screen prints for a Portuguese account. */
function shown(key: string) {
	const baseline = IMPACT_BASELINES[key] ?? POSITIVE_IMPACT_BASELINES[key];
	const cause =
		engine.inference_causes[key] ?? engine.dynamic_causes[key] ?? baseline.cause;
	return {
		title:
			engine.inference_titles[key] ??
			INFERENCE_TITLES[key] ??
			engine.dynamic_titles[key] ??
			baseline.cause,
		cause,
		effect:
			engine.inference_effects[key] ??
			engine.dynamic_effects[key] ??
			baseline.effect,
	};
}

describe("finding text for a Portuguese account", () => {
	it("has a cause and an effect of its own for every valued finding", () => {
		const missing = keys.filter(
			(k) =>
				!(engine.inference_causes[k] ?? engine.dynamic_causes[k]) ||
				!(engine.inference_effects[k] ?? engine.dynamic_effects[k]),
		);
		expect(missing).toEqual([]);
	});

	it("never falls back to an English sentence", () => {
		const english = keys.flatMap((k) =>
			Object.entries(shown(k))
				.filter(([, text]) => ENGLISH.test(text))
				.map(([field, text]) => `${k}.${field}: ${text}`),
		);
		expect(english).toEqual([]);
	});
});
