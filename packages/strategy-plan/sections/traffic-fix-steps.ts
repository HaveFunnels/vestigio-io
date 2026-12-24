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

/** What was measured on the first screen of a paid landing page. */
export interface PageFacts {
	headline: string | null;
	firstScreenText: string;
	/** First action button from the top, or null when none was
	 *  recognised. Null means "not recognised", never "there is none". */
	button: { label: string; y: number } | null;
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
	if (facts?.button && facts.button.y >= PHONE.height) {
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
	return { steps, copy: paste };
}

export function pageFix(input: {
	verdict: string;
	facts: PageFacts | null;
	copy: PageCopy | null;
	medianLoadMs: number | null;
	/** Campaigns landing here, any order. */
	campaigns: { displayName: string; arrivedBlind: number; arrivedBlindPct: number }[];
	elsewhereMedianPct: number | null;
}): Fix {
	if (input.verdict === "anuncio_errado") {
		const bar = input.elsewhereMedianPct;
		// The same comparison the verdict was reached with, so the names
		// listed are the ones that produced it.
		const bad = input.campaigns
			.filter((c) => bar !== null && c.arrivedBlindPct > bar)
			.sort((a, b) => b.arrivedBlind - a.arrivedBlind)
			.slice(0, 5);
		const good = input.campaigns
			.filter((c) => bar !== null && c.arrivedBlindPct <= bar)
			.sort((a, b) => a.arrivedBlindPct - b.arrivedBlindPct)[0];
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
				`Use como modelo o anúncio de "${short(good.displayName, 60)}", que leva para a mesma página e perde só ${dec(good.arrivedBlindPct)}% das visitas.`,
			);
		}
		return {
			steps,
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
	/** See adIsTheTarget. */
	adAtFault: boolean;
	/** Every campaign landing on the same page, this one included. */
	siblings: { displayName: string; arrivedBlindPct: number }[];
}): Fix {
	const name = { label: "Campanha", text: input.displayName };
	const where = input.topLandingPath ? ` (${input.topLandingPath})` : "";
	if (input.verdict === "cortar") {
		return {
			steps: ["No gerenciador de anúncios, busque a campanha pelo nome e desligue."],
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
			copy: [name],
		};
	}
	const keep =
		input.pauseCost > 0
			? `Não desligue: ${input.pauseCost.toLocaleString("pt-BR")} ${input.pauseCostUnit} vieram dela. `
			: "";
	if (input.adAtFault) {
		const best = [...input.siblings].sort((a, b) => a.arrivedBlindPct - b.arrivedBlindPct)[0];
		return {
			steps: [
				`${keep}Troque o anúncio e deixe a página como está${where}: ela funciona para as outras campanhas.`,
				...(best && best.displayName !== input.displayName
					? [
							`Use como modelo o anúncio de "${short(best.displayName, 60)}", que leva para a mesma página e perde ${dec(best.arrivedBlindPct)}% das visitas.`,
						]
					: []),
			],
			copy: [name],
		};
	}
	const page = pageSteps(input.facts, input.copy, null);
	return {
		steps: [
			keep
				? `${keep}Mexa na página para onde ela leva${where}.`
				: `Mexa na página para onde ela leva${where} antes de mexer na verba.`,
			...page.steps,
			"Confira se o anúncio e o topo da página mostram a mesma coisa, com a mesma oferta.",
		],
		copy: [...page.copy, name],
	};
}

export function placementFix(raw: string): Fix {
	const name = placementName(raw);
	return {
		steps: [
			"No gerenciador de anúncios, edite o conjunto de anúncios e abra Posicionamentos.",
			`Escolha a opção manual e desmarque ${name}.`,
			"Repita nos outros conjuntos ativos. A verba vai para os lugares que sobraram.",
		],
		copy: [],
	};
}
