// ──────────────────────────────────────────────
// From a verdict to something a person can do this afternoon.
//
// The statement was good at saying what is wrong and stopped there:
// "o alvo é a página". Which part of the page, and changed into what,
// was left to the reader, and a recommendation that needs a second
// person to become a task is one that does not get done.
//
// Every step here is either measured on the page or is the literal path
// to the setting. When a measurement is missing the step is dropped,
// never guessed: "suba o botão" on a page whose button we failed to
// recognise would send someone to fix a thing that is fine.
//
// No imports on purpose. This runs in the browser, and importing the
// engine would ship it to every reader of the page. The words come in
// from whoever calls, in the reader's language.
// ──────────────────────────────────────────────

/** Phone viewport the captures are taken in. An ad click is a phone. */
export const PHONE = { width: 390, height: 844 } as const;

/** Above this, half of the arrivals wait longer than most people do. */
const SLOW_LOAD_MS = 3000;

/** The engine's PAGE_ALONE_FLOOR: what a page loses before it is a
 *  problem without another page to compare it with. */
export const PAGE_FLOOR_PCT = 50;

/** What was measured on the first screen of a paid landing page. */
export interface PageFacts {
	headline: string | null;
	firstScreenText: string;
	/** First action button from the top, or null when none was
	 *  recognised. Null means "not recognised", never "there is none". */
	button: { label: string; y: number } | null;
	/** Whether anything that could be the action was already on the first
	 *  screen, `button` or not. Missing on pictures taken before we looked
	 *  for it: those only knew buttons built as buttons, and sent someone
	 *  to move up one that was in plain sight. */
	actionOnArrival?: boolean;
	/** Text of a notice covering most of the first screen on arrival. */
	overlayText: string | null;
	pageHeight: number;
}

export interface PageCopy {
	headline: string;
	subheadline: string | null;
	button: string | null;
}

/** The sentences (console.traffic in the dictionaries) and how the
 *  reader's language writes a rate. */
export interface FixWords {
	t: (key: string, values?: Record<string, string | number>) => string;
	pct: (v: number) => string;
}

export type CopyKind = "headline" | "subheadline" | "button" | "campaign" | "campaigns";

/** What this account counts as a result. */
export type ResultUnit = "compras" | "contatos";

export interface Fix {
	steps: string[];
	/** Whether the steps say what to change. False when all they ask is to
	 *  go and look: nobody can answer "fiz isso" to that. */
	change: boolean;
	/** Text to paste, ready. */
	copy: { kind: CopyKind; text: string }[];
}

export type DecisionDimension = "page" | "campaign" | "placement";

interface DecidablePage {
	path: string;
	verdict: string;
	arrivedBlind: number;
}
interface DecidableCampaign {
	verdict: string;
	topLandingPath: string | null;
}

/**
 * Which verdicts the screen actually asks someone to act on.
 *
 * A campaign that lands on a flagged page is already inside that page's
 * number, so it is folded into it rather than listed: one problem, one
 * investigation. Shared by the screen and by the record of what we
 * recommended, because "how many of our recommendations were followed"
 * is only true if both agree on what was recommended.
 */
export function splitDecisions<P extends DecidablePage, C extends DecidableCampaign>(input: {
	landingPages: P[];
	campaigns: C[];
}): { pages: P[]; campaigns: C[]; foldedInto: (c: C) => string | null } {
	const pages = input.landingPages
		.filter((g) => g.verdict === "corrigir" || g.verdict === "anuncio_errado")
		.sort((a, b) => b.arrivedBlind - a.arrivedBlind);
	const flagged = new Set(pages.map((g) => g.path));
	const foldedInto = (c: C) =>
		c.topLandingPath && flagged.has(c.topLandingPath) ? c.topLandingPath : null;
	const campaigns = input.campaigns.filter(
		(c) =>
			(c.verdict === "cortar" ||
				c.verdict === "corrigir" ||
				c.verdict === "medicao_suspeita") &&
			foldedInto(c) === null,
	);
	return { pages, campaigns, foldedInto };
}

interface Judged {
	verdict: string;
	sessions: number;
	arrivedBlindPct: number;
}

/** What the ad account says about a place. See PlacementCost. */
interface Priced {
	cost?: { standing: string | null } | null;
}

/**
 * Where to keep advertising: what loses no more people than usual and,
 * when this account's results are measured at all, actually produces.
 *
 * The screen only listed what to stop, and the person it was built for
 * left it asking whether anywhere was good.
 */
export function whatWorks<
	P extends Judged & { results: number } & Priced,
	C extends Judged & { pauseCost: number; costPerResult?: number | null },
	G extends Judged & { results: number },
>(input: {
	placements: P[];
	campaigns: C[];
	landingPages: G[];
	adCost?: { perResult: number | null } | null;
	/** Whether results are measured at all, when the rows are only part of
	 *  the account. A product that sold nothing is not one we cannot see. */
	measured?: boolean;
}): {
	measured: boolean;
	placements: P[];
	/** Keep people, but bring few results for the visits they get. */
	weakPlacements: P[];
	campaigns: C[];
	pages: G[];
	scale: C | null;
} {
	const measured = input.measured ?? input.campaigns.some((c) => c.pauseCost > 0);
	const sessions = input.campaigns.reduce((n, c) => n + c.sessions, 0);
	const average = input.campaigns.reduce((n, c) => n + c.pauseCost, 0) / Math.max(1, sessions);
	const healthy = (r: Judged) => r.verdict === "entregando" || r.verdict === "escalar";
	// Under half the account's average is not "going well", however few
	// people it loses: TikTok kept its visitors on 2026-12-25 and sold 3
	// times in 766 visits, against 1.8 per hundred everywhere.
	const produces = (r: Judged, results: number) =>
		!measured || (results > 0 && results / r.sessions >= average / 2);
	// Few results per visit is fine where the visits are cheap enough, and
	// the ad account just said they are.
	const paysOff = (r: Judged & Priced, results: number) =>
		r.cost?.standing === "ok" || produces(r, results);
	const pick = <T extends Judged & Priced>(rows: T[], results: (row: T) => number): T[] =>
		rows
			.filter((r) => healthy(r) && paysOff(r, results(r)))
			.sort((a, b) => results(b) - results(a) || b.sessions - a.sessions);
	const campaigns = pick(input.campaigns, (c) => c.pauseCost);

	// More budget is only worth suggesting where a visit also produces
	// more than the account's average. Losing few people is not enough, and
	// neither is producing at a higher price than the rest.
	const usual = input.adCost?.perResult ?? null;
	const dear = (c: C) =>
		usual !== null && typeof c.costPerResult === "number" && c.costPerResult > usual;
	const scale =
		campaigns.find(
			(c) =>
				c.verdict === "escalar" &&
				c.pauseCost >= 5 &&
				c.pauseCost / c.sessions > average &&
				!dear(c),
		) ?? null;

	return {
		measured,
		placements: pick(input.placements, (p) => p.results),
		weakPlacements: input.placements.filter((p) => healthy(p) && !paysOff(p, p.results)),
		campaigns,
		pages: pick(input.landingPages, (g) => g.results),
		scale,
	};
}

/**
 * True when the page works for most campaigns that land on it, so a bad
 * one among them has a bad ad. The page table and the campaign list both
 * ask here: they used to answer separately, and told the same person
 * "the target is the page" and "the target is the ad" about one campaign.
 */
export function adIsTheTarget(
	page: { campaignsJudged: number; campaignsAboveMedian: number } | null | undefined,
): boolean {
	return (
		!!page &&
		page.campaignsJudged >= 3 &&
		page.campaignsAboveMedian > 0 &&
		page.campaignsAboveMedian / page.campaignsJudged <= 0.4
	);
}

/** Brands, the same in every language. */
const PLACEMENT_BRAND: Record<string, string> = {
	an: "Audience Network",
	fb: "Facebook",
	ig: "Instagram",
	msg: "Messenger",
};

const PLACEMENT_KEYS: ReadonlySet<string> = new Set([
	"facebook_feed",
	"facebook_mobile_feed",
	"facebook_desktop_feed",
	"facebook_mobile_reels",
	"facebook_instream_video",
	"whatsapp_status",
	"others",
]);

/** Ad platforms write placements as codes in the landing URL. Nobody
 *  can find "an" in the ads manager. */
export function placementName(raw: string, words: Pick<FixWords, "t">): string {
	const code = raw.toLowerCase();
	if (PLACEMENT_KEYS.has(code)) return words.t(`placement.${code}`);
	return PLACEMENT_BRAND[code] ?? raw.replace(/_/g, " ");
}

function short(text: string, max = 80): string {
	const t = text.replace(/\s+/g, " ").trim();
	return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

/** The steps that come from looking at the page itself. */
function pageSteps(
	facts: PageFacts | null,
	copy: PageCopy | null,
	medianLoadMs: number | null,
	{ t, pct }: FixWords,
): Fix {
	const steps: string[] = [];
	const paste: Fix["copy"] = [];

	if (facts?.overlayText) {
		steps.push(
			t("steps.overlay", { text: short(facts.overlayText, 60) }),
		);
	}
	if (medianLoadMs !== null && medianLoadMs > SLOW_LOAD_MS) {
		steps.push(
			t("steps.slow", { seconds: pct(medianLoadMs / 1000) }),
		);
	}
	if (facts?.button && facts.button.y >= PHONE.height && facts.actionOnArrival === false) {
		steps.push(
			t("steps.raise_button", {
				label: short(facts.button.label, 40),
				screens: pct(facts.button.y / PHONE.height),
			}),
		);
	}
	if (copy) {
		steps.push(
			facts?.headline
				? t("steps.headline", { text: short(facts.headline) })
				: t("steps.headline_new"),
		);
		paste.push({ kind: "headline", text: copy.headline });
		if (copy.subheadline) paste.push({ kind: "subheadline", text: copy.subheadline });
		if (copy.button) paste.push({ kind: "button", text: copy.button });
	}
	return { steps, change: steps.length > 0, copy: paste };
}

export function pageFix(input: {
	verdict: string;
	facts: PageFacts | null;
	copy: PageCopy | null;
	medianLoadMs: number | null;
	/** Campaigns landing here, any order. */
	campaigns: { displayName: string; arrivedBlind: number; judgedOn: { blindPct: number } }[];
	/** Null when the product has no other page to compare with, and the
	 *  page was judged against PAGE_FLOOR_PCT. */
	elsewhereMedianPct: number | null;
	words: FixWords;
}): Fix {
	const { t, pct } = input.words;
	if (input.verdict === "anuncio_errado") {
		const bar = input.elsewhereMedianPct ?? PAGE_FLOOR_PCT;
		// The same comparison the verdict was reached with, so the names
		// listed are the ones that produced it.
		const bad = input.campaigns
			.filter((c) => c.judgedOn.blindPct > bar)
			.sort((a, b) => b.arrivedBlind - a.arrivedBlind)
			.slice(0, 5);
		const good = input.campaigns
			.filter((c) => c.judgedOn.blindPct <= bar)
			.sort((a, b) => a.judgedOn.blindPct - b.judgedOn.blindPct)[0];
		const steps: string[] = [];
		steps.push(
			bad.length > 0 ? t("steps.swap_ads", { n: bad.length }) : t("steps.swap_ads_any"),
		);
		if (good) {
			steps.push(
				t("steps.model_ad_only", {
					name: short(good.displayName, 60),
					pct: pct(good.judgedOn.blindPct),
				}),
			);
		}
		return {
			steps,
			change: true,
			copy:
				bad.length > 0
					? [
							{
								kind: bad.length === 1 ? "campaign" : "campaigns",
								text: bad.map((c) => c.displayName).join("\n"),
							},
						]
					: [],
		};
	}

	const fix = pageSteps(input.facts, input.copy, input.medianLoadMs, input.words);
	fix.steps.push(t("steps.compare_page"));
	return fix;
}

export function campaignFix(input: {
	verdict: string;
	displayName: string;
	topLandingPath: string | null;
	pauseCost: number;
	pauseCostUnit: ResultUnit;
	facts: PageFacts | null;
	copy: PageCopy | null;
	/** Of the page it lands on. */
	medianLoadMs: number | null;
	/** See adIsTheTarget. */
	adAtFault: boolean;
	/** Every campaign landing on the same page, this one included. */
	siblings: { displayName: string; judgedOn: { blindPct: number } }[];
	words: FixWords;
}): Fix {
	const { t, pct } = input.words;
	const name = { kind: "campaign" as const, text: input.displayName };
	const path = input.topLandingPath;
	/** The same step, naming the page when we know which one it is. */
	const at = (key: string) => (path ? t(`steps.${key}_at`, { path }) : t(`steps.${key}`));
	if (input.verdict === "cortar") {
		return {
			steps: [t("steps.switch_off")],
			change: true,
			copy: [name],
		};
	}
	if (input.verdict === "medicao_suspeita") {
		return {
			steps: [t("steps.open_link"), at("check_pixel"), t("steps.no_redirect")],
			change: false,
			copy: [name],
		};
	}
	const keep =
		input.pauseCost > 0
			? `${t("steps.keep", { n: input.pauseCost, unit: input.pauseCostUnit })} `
			: "";
	if (input.adAtFault) {
		const best = [...input.siblings].sort(
			(a, b) => a.judgedOn.blindPct - b.judgedOn.blindPct,
		)[0];
		return {
			steps: [
				`${keep}${at("swap_ad")}`,
				...(best && best.displayName !== input.displayName
					? [
							t("steps.model_ad", {
								name: short(best.displayName, 60),
								pct: pct(best.judgedOn.blindPct),
							}),
						]
					: []),
			],
			change: true,
			copy: [name],
		};
	}
	const page = pageSteps(input.facts, input.copy, input.medianLoadMs, input.words);
	if (!page.change) {
		// "Mexa na página" without saying where is not something to do.
		return {
			steps: [`${keep}${at("compare_phone")}`, t("steps.match_top")],
			change: false,
			copy: [name],
		};
	}
	return {
		steps: [
			keep ? `${keep}${at("change_page")}` : at("change_page_first"),
			...page.steps,
			t("steps.compare_top"),
		],
		change: true,
		copy: [...page.copy, name],
	};
}

export function placementFix(
	raw: string,
	words: FixWords,
	verdict = "desligar",
	unit: ResultUnit = "compras",
	/** The reason is what it cost, not the visits it lost. */
	dear = false,
): Fix {
	const { t } = words;
	const name = placementName(raw, words);
	// steps.uncheck also refuses the "up to 5% there" option: Meta offers it
	// on sales and leads campaigns, and with it on the place is never off.
	if (dear) {
		return {
			// One ad set first, on purpose. Meta buys the cheap results of a
			// place before the dear ones, so an expensive average does not
			// prove that the money does better elsewhere. Trying it does.
			steps: [
				t("steps.biggest_set"),
				t("steps.uncheck", { name }),
				t("steps.wait_cost", { unit }),
			],
			change: true,
			copy: [],
		};
	}
	if (verdict === "conferir") {
		return {
			steps: [
				t("steps.breakdown"),
				t("steps.compare_cost", { name, unit }),
				t("steps.decide_cost", { name }),
			],
			change: false,
			copy: [],
		};
	}
	return {
		steps: [t("steps.any_set"), t("steps.uncheck", { name }), t("steps.repeat")],
		change: true,
		copy: [],
	};
}
