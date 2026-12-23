import { describe, it, expect } from "vitest";
import { compareFix } from "./traffic-fixes";
import {
	PHONE,
	adIsTheTarget,
	campaignFix,
	pageFix,
	placementFix,
	splitDecisions,
	type PageFacts,
} from "./traffic-fix-steps";
import { checkCopy, hashText, samePath } from "../../../workers/verification/paid-page-capture";
import { judge } from "./traffic-scoreboard";

const FIX = {
	verdict: "corrigir",
	happenedOn: "2026-12-01",
	today: "2026-12-23",
	before: { sessions: 2000, blind: 900 },
	after: { sessions: 2000, blind: 600 },
	accountBefore: { sessions: 9000, blind: 3000 },
	accountAfter: { sessions: 9000, blind: 2950 },
};

describe("before and after a fix", () => {
	it("says nothing until 21 full days have passed", () => {
		const r = compareFix({ ...FIX, today: "2026-12-22" });
		expect(r.result).toBeNull();
		expect(r.afterPct).toBeNull();
		expect(r.readyOn).toBe("2026-12-23");
		expect(compareFix(FIX).result).toBe("melhorou");
	});

	it("carries the account beside it, so a general fall is visible", () => {
		const r = compareFix(FIX);
		expect([r.beforePct, r.afterPct]).toEqual([45, 30]);
		expect([r.accountBeforePct, r.accountAfterPct]).toEqual([33.3, 32.8]);
	});

	it("reports a rise as a rise and noise as noise", () => {
		expect(compareFix({ ...FIX, after: { sessions: 2000, blind: 1100 } }).result).toBe("piorou");
		expect(compareFix({ ...FIX, after: { sessions: 2000, blind: 860 } }).result).toBe("igual");
	});

	it("never calls vanished traffic an improvement", () => {
		expect(compareFix({ ...FIX, after: { sessions: 100, blind: 0 } }).result).toBe("parou");
	});

	it("tells a switch-off that worked from one that did not", () => {
		const cut = { ...FIX, verdict: "cortar" };
		expect(compareFix({ ...cut, after: { sessions: 10, blind: 5 } }).result).toBe("parou");
		expect(compareFix(cut).result).toBe("continua");
	});

	it("does not invent a rate from too few visits", () => {
		expect(compareFix({ ...FIX, before: { sessions: 20, blind: 10 } }).result).toBe("sem_base");
	});
});

describe("adherence and the outcome stay separate", () => {
	const base = {
		verdict: "corrigir",
		claimedPct: 70,
		laterSessions: 1000,
		originalSessions: 1000,
		rulerThen: 2,
		rulerNow: 2,
	};
	it("a logged change never turns a bad outcome into a good one", () => {
		const r = judge({ ...base, laterPct: 85, loggedChange: true } as Parameters<typeof judge>[0]);
		expect(r).toMatchObject({ outcome: "piorou", acted: true });
	});
	it("and stays unknown when nobody said anything", () => {
		const r = judge({ ...base, laterPct: 50 } as Parameters<typeof judge>[0]);
		expect(r).toMatchObject({ outcome: "melhorou", acted: null });
	});
});

const FACTS: PageFacts = {
	headline: "Kit de potes",
	firstScreenText: "Kit de potes",
	button: { label: "Comprar agora", y: PHONE.height * 2 },
	overlayText: null,
	pageHeight: 5000,
};
const PAGE = {
	verdict: "corrigir",
	facts: FACTS,
	copy: null,
	medianLoadMs: 1200,
	campaigns: [],
	elsewhereMedianPct: 20,
};

describe("the steps", () => {
	it("moves a button that sits below the first screen, and only then", () => {
		expect(pageFix(PAGE).steps[0]).toContain("Comprar agora");
		const high = { ...FACTS, button: { label: "Comprar agora", y: 500 } };
		expect(pageFix({ ...PAGE, facts: high }).steps.join()).not.toContain("Suba o botão");
	});

	it("claims nothing about what it could not measure", () => {
		const s = pageFix({ ...PAGE, facts: { ...FACTS, button: null }, medianLoadMs: null });
		expect(s.steps).toHaveLength(1);
		expect(pageFix({ ...PAGE, facts: null }).steps).toHaveLength(1);
	});

	it("names the campaigns that produced an ad verdict, not the good ones", () => {
		const f = pageFix({
			...PAGE,
			verdict: "anuncio_errado",
			campaigns: [
				{ displayName: "Ruim", arrivedBlind: 90, arrivedBlindPct: 60 },
				{ displayName: "Boa", arrivedBlind: 10, arrivedBlindPct: 10 },
			],
		});
		expect(f.copy).toEqual([{ label: "Campanha", text: "Ruim" }]);
		expect(f.steps[1]).toContain("Boa");
	});

	it("keeps a campaign that brings contacts, and uses that word", () => {
		const f = campaignFix({
			verdict: "corrigir",
			displayName: "Clínica",
			topLandingPath: "/avaliacao",
			pauseCost: 4,
			pauseCostUnit: "contatos",
			facts: null,
			copy: null,
			adAtFault: false,
			siblings: [],
		});
		expect(f.steps[0]).toContain("4 contatos");
	});

	it("sends them to the ad when the page works for the other campaigns", () => {
		const page = { campaignsJudged: 3, campaignsAboveMedian: 1 };
		expect(adIsTheTarget(page)).toBe(true);
		expect(adIsTheTarget({ campaignsJudged: 3, campaignsAboveMedian: 3 })).toBe(false);
		expect(adIsTheTarget({ campaignsJudged: 2, campaignsAboveMedian: 0 })).toBe(false);
		const f = campaignFix({
			verdict: "corrigir",
			displayName: "Cama 3",
			topLandingPath: "/cama",
			pauseCost: 4,
			pauseCostUnit: "compras",
			facts: null,
			copy: null,
			adAtFault: true,
			siblings: [
				{ displayName: "Cama 3", arrivedBlindPct: 84 },
				{ displayName: "Cama 2", arrivedBlindPct: 40 },
			],
		});
		expect(f.steps[0]).toContain("Troque o anúncio");
		expect(f.steps[1]).toContain("Cama 2");
		expect(f.steps.join()).not.toContain("Mexa na página");
	});

	it("uses the name the ads manager uses", () => {
		expect(placementFix("an").steps.join()).toContain("Audience Network");
		expect(placementFix("Instagram_Reels").steps.join()).toContain("Instagram Reels");
	});
});

describe("what was recommended", () => {
	it("folds a campaign into its flagged page, once", () => {
		const r = splitDecisions({
			landingPages: [
				{ path: "/a", verdict: "corrigir", arrivedBlind: 1 },
				{ path: "/b", verdict: "observar", arrivedBlind: 9 },
			],
			campaigns: [
				{ verdict: "cortar", topLandingPath: "/a" },
				{ verdict: "cortar", topLandingPath: "/b" },
				{ verdict: "observar", topLandingPath: "/b" },
			],
		});
		expect(r.pages.map((p) => p.path)).toEqual(["/a"]);
		expect(r.campaigns.map((c) => c.topLandingPath)).toEqual(["/b"]);
	});
});

describe("text we offer to paste", () => {
	const page = "Kit com 10 potes de vidro. Frete grátis acima de R$ 199.";
	it("accepts what the page supports", () => {
		expect(checkCopy({ headline: "10 potes de vidro que fecham bem" }, page)?.headline).toBeTruthy();
		expect(checkCopy({ headline: "Potes com frete grátis" }, page)).not.toBeNull();
	});
	it("rejects numbers and promises the page does not make", () => {
		expect(checkCopy({ headline: "12 potes de vidro" }, page)).toBeNull();
		expect(checkCopy({ headline: "Potes com garantia" }, page)).toBeNull();
		expect(checkCopy({ headline: "Potes", subheadline: "50% de desconto" }, page)).toBeNull();
	});
	it("rejects malformed answers", () => {
		expect(checkCopy(null, page)).toBeNull();
		expect(checkCopy({ headline: 3 }, page)).toBeNull();
	});
	it("does not pay again because a countdown moved", () => {
		const at = (t: string) => hashText({ ...FACTS, firstScreenText: `Acaba em ${t}` });
		expect(at("01:22:10")).toBe(at("01:21:09"));
		expect(at("01:22:10")).not.toBe(hashText(FACTS));
	});
	it("knows a redirect from a trailing slash", () => {
		expect(samePath("/a/", "/a")).toBe(true);
		expect(samePath("/", "/a")).toBe(false);
	});
});
