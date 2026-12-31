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
// engine would ship it to every reader of the page.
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

export interface Fix {
	steps: string[];
	/** Whether the steps say what to change. False when all they ask is to
	 *  go and look: nobody can answer "fiz isso" to that. */
	change: boolean;
	/** Text to paste, ready. */
	copy: { label: string; text: string }[];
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

/** Ad platforms write placements as codes in the landing URL. Nobody
 *  can find "an" in the ads manager. */
const PLACEMENT_NAME: Record<string, string> = {
	an: "Audience Network",
	fb: "Facebook",
	ig: "Instagram",
	msg: "Messenger",
	facebook_feed: "Facebook Feed",
	facebook_mobile_feed: "Facebook Feed no celular",
	facebook_desktop_feed: "Facebook Feed no computador",
	facebook_mobile_reels: "Facebook Reels",
	facebook_instream_video: "Vídeos in-stream do Facebook",
	whatsapp_status: "WhatsApp Status",
	others: "Outros lugares",
};

export function placementName(raw: string): string {
	return PLACEMENT_NAME[raw.toLowerCase()] ?? raw.replace(/_/g, " ");
}

function dec(v: number): string {
	return v.toLocaleString("pt-BR", { maximumFractionDigits: 1 });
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
): Fix {
	const steps: string[] = [];
	const paste: Fix["copy"] = [];

	if (facts?.overlayText) {
		steps.push(
			`Tire o aviso que cobre a tela na chegada ("${short(facts.overlayText, 60)}"). Quem vem do anúncio vê ele antes de ver a página.`,
		);
	}
	if (medianLoadMs !== null && medianLoadMs > SLOW_LOAD_MS) {
		steps.push(
			`Deixe a página mais leve antes de mexer no texto: metade de quem chega espera mais de ${dec(medianLoadMs / 1000)}s. Comece pelas imagens e vídeos do topo.`,
		);
	}
	if (facts?.button && facts.button.y >= PHONE.height && facts.actionOnArrival === false) {
		steps.push(
			`Suba o botão "${short(facts.button.label, 40)}" para a primeira tela. No celular ele só aparece depois de rolar ${dec(facts.button.y / PHONE.height)} telas.`,
		);
	}
	if (copy) {
		steps.push(
			facts?.headline
				? `Troque o texto do topo. Hoje a pessoa chega e lê "${short(facts.headline)}".`
				: "Troque o texto do topo pelo que está abaixo.",
		);
		paste.push({ label: "Título", text: copy.headline });
		if (copy.subheadline) paste.push({ label: "Linha de apoio", text: copy.subheadline });
		if (copy.button) paste.push({ label: "Botão", text: copy.button });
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
}): Fix {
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
		if (bad.length > 0) {
			steps.push(
				bad.length === 1
					? "Não mexa na página. Troque o anúncio desta campanha, ou desligue ela."
					: `Não mexa na página. Troque os anúncios destas ${bad.length} campanhas, ou desligue elas.`,
			);
		} else {
			steps.push("Não mexa na página. Troque os anúncios que mais mandam gente para cá.");
		}
		if (good) {
			steps.push(
				`Use como modelo o anúncio de "${short(good.displayName, 60)}", que leva para a mesma página e perde só ${dec(good.judgedOn.blindPct)}% das visitas.`,
			);
		}
		return {
			steps,
			change: true,
			copy:
				bad.length > 0
					? [
							{
								label: bad.length === 1 ? "Campanha" : "Campanhas",
								text: bad.map((c) => c.displayName).join("\n"),
							},
						]
					: [],
		};
	}

	const fix = pageSteps(input.facts, input.copy, input.medianLoadMs);
	fix.steps.push(
		"Abra o anúncio que mais traz visitas ao lado da página e confira se os dois mostram a mesma coisa, com a mesma oferta.",
	);
	return fix;
}

export function campaignFix(input: {
	verdict: string;
	displayName: string;
	topLandingPath: string | null;
	pauseCost: number;
	pauseCostUnit: string;
	facts: PageFacts | null;
	copy: PageCopy | null;
	/** Of the page it lands on. */
	medianLoadMs: number | null;
	/** See adIsTheTarget. */
	adAtFault: boolean;
	/** Every campaign landing on the same page, this one included. */
	siblings: { displayName: string; judgedOn: { blindPct: number } }[];
}): Fix {
	const name = { label: "Campanha", text: input.displayName };
	const where = input.topLandingPath ? ` (${input.topLandingPath})` : "";
	if (input.verdict === "cortar") {
		return {
			steps: ["No gerenciador de anúncios, busque a campanha pelo nome e desligue."],
			change: true,
			copy: [name],
		};
	}
	if (input.verdict === "medicao_suspeita") {
		return {
			steps: [
				"Abra o link do anúncio no seu celular e veja se a página carrega até o fim.",
				`Confira se o pixel da Vestigio está na página para onde ele leva${where}.`,
				"Se o link passa por encurtador ou redirecionamento, aponte direto para a página.",
			],
			change: false,
			copy: [name],
		};
	}
	const keep =
		input.pauseCost > 0
			? `Não desligue: ${input.pauseCost.toLocaleString("pt-BR")} ${input.pauseCostUnit} ${input.pauseCost === 1 ? "veio" : "vieram"} dela. `
			: "";
	if (input.adAtFault) {
		const best = [...input.siblings].sort(
			(a, b) => a.judgedOn.blindPct - b.judgedOn.blindPct,
		)[0];
		return {
			steps: [
				`${keep}Troque o anúncio e deixe a página como está${where}: ela funciona para as outras campanhas.`,
				...(best && best.displayName !== input.displayName
					? [
							`Use como modelo o anúncio de "${short(best.displayName, 60)}", que leva para a mesma página e perde ${dec(best.judgedOn.blindPct)}% das visitas.`,
						]
					: []),
			],
			change: true,
			copy: [name],
		};
	}
	const page = pageSteps(input.facts, input.copy, input.medianLoadMs);
	if (!page.change) {
		// "Mexa na página" without saying where is not something to do.
		return {
			steps: [
				`${keep}Abra no celular o anúncio e a página para onde ele leva${where} e confira se os dois mostram a mesma coisa, com a mesma oferta.`,
				"Se não mostrarem, acerte o topo da página.",
			],
			change: false,
			copy: [name],
		};
	}
	return {
		steps: [
			keep
				? `${keep}Mexa na página para onde ela leva${where}.`
				: `Mexa na página para onde ela leva${where} antes de mexer na verba.`,
			...page.steps,
			"Confira se o anúncio e o topo da página mostram a mesma coisa, com a mesma oferta.",
		],
		change: true,
		copy: [...page.copy, name],
	};
}

export function placementFix(
	raw: string,
	verdict = "desligar",
	unit = "compra",
	/** The reason is what it cost, not the visits it lost. */
	dear = false,
): Fix {
	const name = placementName(raw);
	// Meta offers this on sales and leads campaigns, and with it on the
	// place is never really off.
	const refuse = `Se aparecer a opção de gastar até 5% nos lugares desmarcados, deixe desligada.`;
	if (dear) {
		return {
			// One ad set first, on purpose. Meta buys the cheap results of a
			// place before the dear ones, so an expensive average does not
			// prove that the money does better elsewhere. Trying it does.
			steps: [
				"No gerenciador de anúncios, edite o conjunto de anúncios que mais gasta e abra Posicionamentos.",
				`Escolha a opção manual e desmarque ${name}. ${refuse}`,
				`Espere duas semanas e olhe o custo por ${unit} desse conjunto. Se não subiu, repita nos outros.`,
			],
			change: true,
			copy: [],
		};
	}
	if (verdict === "conferir") {
		return {
			steps: [
				"No gerenciador de anúncios, clique em Detalhamento e escolha Posicionamento.",
				`Compare o custo por ${unit} em ${name} com o dos outros lugares.`,
				`Saiu mais caro lá? Edite o conjunto de anúncios, abra Posicionamentos e desmarque ${name}. Saiu mais barato? Deixe ligado.`,
			],
			change: false,
			copy: [],
		};
	}
	return {
		steps: [
			"No gerenciador de anúncios, edite o conjunto de anúncios e abra Posicionamentos.",
			`Escolha a opção manual e desmarque ${name}. ${refuse}`,
			"Repita nos outros conjuntos ativos. A verba vai para os lugares que sobraram.",
		],
		change: true,
		copy: [],
	};
}
