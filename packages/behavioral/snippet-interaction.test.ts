import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { aggregateSession } from "./session-aggregator";
import { classifyAddress, normalizeSurface, pageTypeOfSurfaceId } from "./surface-normalizer";
import type { RawBehavioralEvent } from "./types";

vi.mock("../../src/libs/prismaDb", () => ({ prisma: {} }));

const SNIPPET = readFileSync(join(process.cwd(), "public/snippet/vestigio.js"), "utf8");
const PAGE = "https://loja.com/products/potes";

const visit = (events: Pick<RawBehavioralEvent, "type" | "data">[]) =>
	aggregateSession({
		session_id: "s",
		env_id: "e",
		attribution: {} as never,
		events: events.map((e, i) => ({ ts: 1000 + i, url: PAGE, session_id: "s", ...e }) as never),
	});

describe("what the pixel sends, the server keeps", () => {
	it("knows every event the snippet emits", async () => {
		// contact_handoff was sent for seven weeks and dropped at the door,
		// because nobody had added it to the list.
		const { KNOWN_EVENT_TYPES } = await import("../../src/libs/behavioral-ingest");
		const sent = [...SNIPPET.matchAll(/\bemit\('([a-z_]+)'/g)].map((m) => m[1]);
		expect(sent).toContain("interaction");
		expect(sent).toContain("contact_handoff");
		expect(sent.filter((type) => !KNOWN_EVENT_TYPES.has(type))).toEqual([]);
	});
});

describe("what the person did with their own hand", () => {
	it("is kept once per kind", () => {
		const a = visit([
			{ type: "page_view", data: { url: PAGE, interactions: true } },
			{ type: "interaction", data: { kind: "tap" } },
			{ type: "interaction", data: { kind: "tap" } },
			{ type: "interaction", data: { kind: "scroll" } },
		]);
		expect(a.interactions_measured).toBe(true);
		expect(a.interaction_kinds).toEqual(["tap", "scroll"]);
	});

	it("is only known to be nothing when every page could have said", () => {
		const old = visit([{ type: "page_view", data: { url: PAGE } }]);
		expect(old.interactions_measured).toBe(false);
		const mixed = visit([
			{ type: "page_view", data: { url: PAGE, interactions: true } },
			{ type: "page_view", data: { url: PAGE } },
		]);
		expect(mixed.interactions_measured).toBe(false);
	});
});

describe("a checkout hosted on its own address", () => {
	it("is recognised by the host when the path is a code", () => {
		expect(classifyAddress("seguro.loja.com", "/c/NX-34D2")).toBe("checkout");
		expect(classifyAddress("pay.kiwify.com.br", "/abc123")).toBe("checkout");
		expect(normalizeSurface("https://seguro.loja.com/c/NX-34D2").page_type).toBe("checkout");
	});

	it("is not every address with the word in it", () => {
		expect(classifyAddress("seguro.banco.com", "/auto")).not.toBe("checkout");
		expect(classifyAddress("loja.com", "/c/tenis")).not.toBe("checkout");
	});

	it("is read back from a visit stored before the rule", () => {
		expect(pageTypeOfSurfaceId("surface:seguro.loja.com:/c/nx-34d2")).toBe("checkout");
	});
});
