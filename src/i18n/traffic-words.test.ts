import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import { trafficWordsFor } from "@/libs/traffic-words-server";
import { renderEmailFromTemplate } from "@/libs/notification-templates";
import { SUPPORTED_LOCALES } from "./supported-locales";

// The Extrato has to say the same thing in every language. A key that
// exists in one dictionary only falls back to English in the middle of a
// Spanish sentence, and a lost placeholder is a number that vanishes.

type Tree = { [key: string]: string | Tree };

const read = (locale: string) =>
	(JSON.parse(readFileSync(join(process.cwd(), `dictionary/${locale}.json`), "utf8")) as Tree)
		.console as Tree;

function flat(tree: Tree, prefix = ""): [string, string][] {
	return Object.entries(tree).flatMap(([k, v]) =>
		typeof v === "string" ? [[prefix + k, v] as [string, string]] : flat(v, `${prefix}${k}.`),
	);
}

const messages = Object.fromEntries(
	SUPPORTED_LOCALES.map((l) => [l, new Map(flat(read(l).traffic as Tree))]),
);

/** What a message asks for: its arguments and its tags. */
const asks = (message: string) =>
	[
		...new Set([
			...[...message.matchAll(/\{(\w+)(?=\s*[,}])/g)].map((m) => m[1]),
			...[...message.matchAll(/<(\w+)>/g)].map((m) => `<${m[1]}>`),
		]),
	].sort();

/** Arguments as the source language names them, so a word inside a
 *  plural branch ("{contato}") is not taken for one. */
const argsOf = (message: string) =>
	asks(message).filter((a) => a.startsWith("<") || new RegExp(`\\{${a}\\s*,|\\{${a}\\}`).test(message));

const NUMBERS = new Set([
	"n", "visits", "lost", "bad", "all", "good", "part", "total", "places", "pages",
	"lower", "higher", "min",
]);

describe.each(SUPPORTED_LOCALES)("the Extrato in %s", (locale) => {
	const mine = messages[locale];
	const source = messages["pt-BR"];

	it("has every sentence, and no other", () => {
		expect([...mine.keys()].sort()).toEqual([...source.keys()].sort());
	});

	it("builds every sentence, in every branch, with everything it was given", () => {
		const errors: string[] = [];
		const t = createTranslator({
			locale,
			messages: { traffic: read(locale).traffic } as never,
			namespace: "traffic" as never,
			onError: (e) => errors.push(e.message),
		}) as unknown as {
			rich: (key: string, values: Record<string, unknown>) => unknown;
		};
		const tags = Object.fromEntries(
			["b", "bad", "good", "quiet", "info", "pill", "mono", "code"].map((tag) => [
				tag,
				(c: unknown) => c,
			]),
		);
		for (const [key, message] of source) {
			for (const count of [0, 1, 2, 1234]) {
				for (const choice of ["contatos", "yes", "grupo", "servico", "conta", "change", "other"]) {
					const values = Object.fromEntries(
						argsOf(message)
							.filter((a) => !a.startsWith("<"))
							.map((a) => [
								a,
								new RegExp(`\\{${a}, (number|plural)`).test(message) || NUMBERS.has(a)
									? count
									: choice,
							]),
					);
					t.rich(key, { ...tags, ...values });
				}
			}
		}
		expect([...new Set(errors)]).toEqual([]);
	});

	it("keeps the emphasis the source has", () => {
		const tagsOf = (m: string) => asks(m).filter((a) => a.startsWith("<"));
		for (const [key, message] of source) {
			expect([key, tagsOf(mine.get(key) ?? "")]).toEqual([key, tagsOf(message)]);
		}
	});

	it("uses no dash and never calls it an audit", () => {
		for (const [key, message] of mine) {
			expect([key, message]).not.toEqual([key, expect.stringMatching(/[—–]|\baudit/i)]);
		}
	});
});

describe("the weekly alert", () => {
	it("is written in the language of the account, and opens the Extrato", async () => {
		const said = new Set<string>();
		for (const locale of SUPPORTED_LOCALES) {
			const words = await trafficWordsFor(locale);
			const headline = words.t("alert.page_worse", {
				name: "/p",
				points: words.pct(8.5),
				before: words.pct(40),
				now: words.pct(48.5),
			});
			const mail = renderEmailFromTemplate(
				"traffic_move",
				{ headline, domain: "x.com", count: "1", rootCauseSuffix: "" },
				"https://v",
				locale,
			);
			expect(mail?.text).toContain(headline);
			expect(mail?.text).toContain("https://v/app/traffic");
			said.add(mail?.subject ?? "");
		}
		expect(said.size).toBe(SUPPORTED_LOCALES.length);
	});

	it("falls back to English for a language we do not have", async () => {
		expect((await trafficWordsFor("fr")).locale).toBe("en");
		expect((await trafficWordsFor(null)).locale).toBe("en");
	});
});

describe("the screen's own code", () => {
	it("holds no sentence in Portuguese", () => {
		const files = [
			"src/app/app/traffic/page.tsx",
			"packages/strategy-plan/sections/traffic-fix-steps.ts",
			...[
				"ArrivalsCard", "CampaignPill", "GroundTruthColumn", "MetricInfo", "OpenTheCount",
				"OrganiseProducts", "ProductList", "Scoreboard", "Sparkline", "VerdictFix", "WhatWorks",
			].map((c) => `src/components/app/${c}.tsx`),
		];
		for (const file of files) {
			const code = readFileSync(join(process.cwd(), file), "utf8")
				.replace(/\/\*[\s\S]*?\*\//g, "")
				.replace(/(^|\s)\/\/.*$/gm, "");
			expect([file, code.match(/.*[ãõçáéíóúâêô].*/gi) ?? []]).toEqual([file, []]);
		}
	});
});
