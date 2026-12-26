import { describe, expect, it } from "vitest";
import { groupPages, type ProductCorrections } from "./traffic-products";

function names(visits: Record<string, number>, corrections: Record<string, string> = {}) {
	const fixed: ProductCorrections = new Map(Object.entries(corrections));
	const out = groupPages(new Map(Object.entries(visits)), fixed);
	return Object.fromEntries([...out].map(([path, g]) => [path, g.name]));
}

describe("which product a page sells", () => {
	it("reads the instrumented store the way its owner does", () => {
		expect(
			names({
				"/products/pillow-top-orthobed": 48467,
				"/products/pillow-top-orthobed-2": 1123,
				"/products/vedaplus-kit-potes-hermeticos": 11344,
				"/products/vedaplus-kit-potes-hermeticos-de-vidro": 3157,
				"/products/vedaplus-kit": 2547,
				"/products/vedaplus": 658,
				"/products/vaportech": 4002,
				"/products/vaportech-pro": 544,
				"/products/limpamax-robo-aspirador": 3638,
				"/products/limpamax-robo": 1,
				"/products/travesseiro-alignex-pro": 1031,
				"/products/conjunto-mason-luxo": 190,
				"/": 585,
				"/collections/all": 65,
				"/cart": 78,
				"/c/NX-34D2C1686479": 131,
				"/pages/contact": 19,
				"/order/236e47b0-a884-489d-9c30-36dbe2ce3c53": 18,
			}),
		).toEqual({
			"/products/pillow-top-orthobed": "Pillow Top Orthobed",
			"/products/pillow-top-orthobed-2": "Pillow Top Orthobed",
			"/products/vedaplus-kit-potes-hermeticos": "Vedaplus",
			"/products/vedaplus-kit-potes-hermeticos-de-vidro": "Vedaplus",
			"/products/vedaplus-kit": "Vedaplus",
			"/products/vedaplus": "Vedaplus",
			"/products/vaportech": "Vaportech",
			"/products/vaportech-pro": "Vaportech",
			"/products/limpamax-robo-aspirador": "Limpamax Robo Aspirador",
			"/products/limpamax-robo": "Limpamax Robo Aspirador",
			"/products/travesseiro-alignex-pro": "Travesseiro Alignex Pro",
			"/products/conjunto-mason-luxo": "Conjunto Mason Luxo",
			"/": "Página inicial e categorias",
			"/collections/all": "Página inicial e categorias",
			"/cart": "Outros",
			"/c/NX-34D2C1686479": "Outros",
			"/pages/contact": "Outros",
			"/order/236e47b0-a884-489d-9c30-36dbe2ce3c53": "Outros",
		});
	});

	it("does not merge products that only share the first word", () => {
		const out = names({ "/tenis": 500, "/tenis-corrida": 300, "/tenis-casual": 300 });
		expect(new Set(Object.values(out)).size).toBe(3);
	});

	it("keeps two models of the same line apart", () => {
		const out = names({ "/products/iphone-15": 500, "/products/iphone-16": 500 });
		expect(new Set(Object.values(out)).size).toBe(2);
	});

	it("joins colours, sizes, copies and test versions of one page", () => {
		const out = names({
			"/products/camiseta-basica-azul": 100,
			"/products/camiseta-basica-preta": 100,
			"/collections/novidades/products/camiseta-basica": 100,
			"/products/copia-de-camiseta-basica": 100,
			"/pt-br/products/camiseta-basica-lp2": 100,
		});
		expect(new Set(Object.values(out))).toEqual(new Set(["Camiseta Basica"]));
	});

	it("reads a service site, where nothing lives under /products", () => {
		expect(
			names({
				"/implante-dentario": 400,
				"/servicos/clareamento-dental": 300,
				"/servicos": 40,
				"/contato": 50,
				"/blog/quanto-custa-um-implante": 90,
			}),
		).toEqual({
			"/implante-dentario": "Implante Dentario",
			"/servicos/clareamento-dental": "Clareamento Dental",
			"/servicos": "Página inicial e categorias",
			"/contato": "Outros",
			"/blog/quanto-custa-um-implante": "Outros",
		});
	});

	it("does not let a stray address split a product", () => {
		const out = names({
			"/products/vedaplus": 600,
			"/products/vedaplus-kit": 2500,
			"/products/vedaplus-antigo": 1,
		});
		expect(new Set(Object.values(out))).toEqual(new Set(["Vedaplus"]));
	});
});

describe("what the customer corrected", () => {
	const visits = { "/products/potes": 900, "/products/potes-vidro": 800, "/products/cama": 700 };

	it("wins over the suggestion", () => {
		expect(
			names(visits, { "/products/potes": "Potes", "/products/potes-vidro": "Potes de vidro" }),
		).toEqual({
			"/products/potes": "Potes",
			"/products/potes-vidro": "Potes de vidro",
			"/products/cama": "Cama",
		});
	});

	it("joins pages by name, however it was typed", () => {
		const out = groupPages(
			new Map(Object.entries(visits)),
			new Map([["/products/cama", "  PÓTES "]]),
		);
		expect(out.get("/products/cama")!.key).toBe(out.get("/products/potes")!.key);
	});

	it("keeps the home and collections a group of their own when their name is saved", () => {
		const out = groupPages(
			new Map(Object.entries({ ...visits, "/": 400 })),
			new Map([["/", "Página inicial e categorias"]]),
		);
		expect(out.get("/")!.kind).toBe("vitrine");
	});

	it("takes a page out of the products with an empty name", () => {
		expect(names(visits, { "/products/cama": "" })["/products/cama"]).toBe("Outros");
	});

	it("carries the name to a page that shows up later", () => {
		expect(
			names({ ...visits, "/products/cama-queen-size-nova": 50 }, { "/products/cama": "Cama Box" })[
				"/products/cama-queen-size-nova"
			],
		).toBe("Cama Box");
	});
});
