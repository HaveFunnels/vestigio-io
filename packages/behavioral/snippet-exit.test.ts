import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";

// A visit that ends within seconds is the one the report is about, and
// it used to be the one most likely to never reach us. These load the
// real snippet and leave the page the ways browsers leave it.

const SNIPPET = readFileSync(join(__dirname, "../../public/snippet/vestigio.js"), "utf-8");

function openPage(opts: { beaconAccepts?: boolean } = {}) {
	const on: Record<string, Function[]> = {};
	const listen = (scope: string) => (ev: string, fn: Function) => {
		(on[`${scope}:${ev}`] ??= []).push(fn);
	};
	const storage = () => {
		const m = new Map<string, string>();
		return {
			getItem: (k: string) => m.get(k) ?? null,
			setItem: (k: string, v: string) => void m.set(k, String(v)),
			removeItem: (k: string) => void m.delete(k),
		};
	};
	const script = {
		getAttribute: (a: string) => (a === "data-env" ? "env_test" : null),
		src: "https://app.vestigio.io/snippet/vestigio.js",
	};
	const doc: any = {
		readyState: "complete",
		title: "Loja",
		referrer: "",
		hidden: false,
		cookie: "",
		querySelector: (s: string) => (s === "script[data-env]" ? script : null),
		querySelectorAll: () => [],
		addEventListener: listen("document"),
		removeEventListener: () => {},
	};
	const url = new URL("https://loja.com/oferta?utm_source=ig");
	const location = { href: url.href, hostname: url.hostname, search: url.search, pathname: url.pathname };
	const beacons: any[] = [];
	const fetches: any[] = [];
	const observer = class {
		observe() {}
		disconnect() {}
	};
	vi.stubGlobal("window", {
		location,
		addEventListener: listen("window"),
		performance: { timing: {}, getEntriesByType: () => [] },
		history: {},
	});
	vi.stubGlobal("document", doc);
	vi.stubGlobal("location", location);
	vi.stubGlobal("navigator", {
		userAgent: "test",
		sendBeacon: (_u: string, body: string) => {
			if (opts.beaconAccepts === false) return false;
			beacons.push(JSON.parse(body));
			return true;
		},
	});
	vi.stubGlobal("localStorage", storage());
	vi.stubGlobal("sessionStorage", storage());
	vi.stubGlobal("IntersectionObserver", observer);
	vi.stubGlobal("MutationObserver", observer);
	vi.stubGlobal("fetch", (_u: string, init: any) => {
		fetches.push(JSON.parse(init.body));
		return Promise.resolve({ ok: true });
	});
	// Never fires: nobody in these tests stays the five seconds.
	vi.stubGlobal("setInterval", () => 0);
	vi.stubGlobal("setTimeout", () => 0);

	new Function(SNIPPET)();

	const fire = (name: string) => (on[name] ?? []).forEach((fn) => fn({}));
	const types = (batches: any[]) => batches.flatMap((b) => b.events.map((e: any) => e.type));
	return {
		beacons,
		fetches,
		types,
		fire,
		leaves: () => types(beacons).filter((t) => t === "page_leave").length,
		hide: () => {
			doc.hidden = true;
			fire("document:visibilitychange");
		},
		show: () => {
			doc.hidden = false;
			fire("document:visibilitychange");
		},
	};
}

describe("leaving the page", () => {
	beforeEach(() => vi.unstubAllGlobals());

	it("sends the visit when the page is hidden, before any interval runs", () => {
		const p = openPage();
		expect(p.beacons).toHaveLength(0);
		p.hide();
		expect(p.types(p.beacons)).toContain("page_view");
		expect(p.leaves()).toBe(1);
	});

	it("sends it on pagehide alone", () => {
		const p = openPage();
		p.fire("window:pagehide");
		expect(p.types(p.beacons)).toContain("page_view");
	});

	it("counts one departure when the browser fires every exit event", () => {
		const p = openPage();
		p.fire("window:beforeunload");
		p.fire("window:pagehide");
		p.hide();
		expect(p.leaves()).toBe(1);
	});

	it("counts a second departure after coming back", () => {
		const p = openPage();
		p.hide();
		p.show();
		p.hide();
		expect(p.leaves()).toBe(2);
		p.fire("window:pageshow");
		p.fire("window:pagehide");
		expect(p.leaves()).toBe(3);
	});

	it("falls back to fetch when the browser refuses the beacon", () => {
		const p = openPage({ beaconAccepts: false });
		p.hide();
		expect(p.types(p.fetches)).toContain("page_view");
	});
});
