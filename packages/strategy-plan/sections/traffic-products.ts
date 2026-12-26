// ──────────────────────────────────────────────
// Which product a paid visit was about.
//
// One store sells a mattress topper, a steam mop and a robot vacuum, and
// the statement judged all of their campaigns against one normal. On the
// instrumented account (2026-12-26) a page that shows its button on
// arrival loses 2% of its visits and one that does not loses 46%, and
// both sell the same per visit. So every campaign of the first kind came
// out as "put more money here" and none of the second kind could.
//
// The landing page says which product a visit was about: 189 of the 191
// campaigns with 50 visits or more send at least 90% of them to one page.
// Several pages can sell the same product, and that part is a suggestion
// read from the address, which the customer can correct.
//
// It prefers splitting to merging. Two rows for one product is something
// a person sees and fixes; two products in one row is the average they
// asked us to stop showing.
//
// No imports on purpose: the screen reads the types from here.
// ──────────────────────────────────────────────

/**
 * produto: a page that sells one thing, or explains one service.
 * vitrine: the home page, a category, a search. Many products at once.
 * fora: cart, order, contact, article. Not somewhere an ad sells from.
 */
export type PageKind = "produto" | "vitrine" | "fora";

export interface PageGroup {
	/** Stable for as long as the name is. What the screen puts in the URL. */
	key: string;
	name: string;
	kind: PageKind;
}

export const SHOWCASE: PageGroup = {
	key: "inicio-e-categorias",
	name: "Página inicial e categorias",
	kind: "vitrine",
};
export const ELSEWHERE: PageGroup = { key: "outros", name: "Outros", kind: "fora" };

/** Page address to the product name the customer gave it. An empty name
 *  means "this is not a product". */
export type ProductCorrections = ReadonlyMap<string, string>;

/** Fewer visits than this and an address does not get to decide how the
 *  others are grouped. Typos and old links live down here. */
const MIN_VISITS_TO_SHAPE_GROUPS = 10;

const NAME_WORDS = 6;

const SHOWCASE_ALONE = new Set(["shop", "loja", "store", "produtos", "products", "servicos", "services", "home", "inicio", "index"]);
const SHOWCASE_ROOT = new Set([
	"collections", "collection", "colecoes", "colecao", "categoria", "categorias", "category",
	"categories", "departamento", "catalogo", "search", "busca", "tag",
]);
const NOT_A_PRODUCT = new Set([
	"cart", "carrinho", "checkout", "checkouts", "finalizar", "finalizar-compra", "order", "orders",
	"pedido", "pedidos", "account", "conta", "minha-conta", "login", "cadastro", "c", "contact",
	"contact-us", "contato", "fale-conosco", "policies", "politica-de-privacidade",
	"politica-de-troca", "privacidade", "termos", "termos-de-uso", "obrigado", "thank-you",
	"thank_you", "sucesso", "rastreio", "rastrear", "blog", "blogs", "artigo", "artigos", "faq",
	"sobre", "sobre-nos", "about", "quem-somos",
]);

/** Say how it is sold, not what it is. */
const LEADING_NOISE = new Set(["kit", "combo", "conjunto", "novo", "nova", "oferta", "promo", "promocao", "o", "a", "os", "as"]);
/** Same product, another version of the page or of the item. */
const VARIANT = new Set([
	"copy", "copia", "azul", "preto", "preta", "branco", "branca", "rosa", "verde", "vermelho",
	"vermelha", "cinza", "bege", "marrom", "amarelo", "amarela", "solteiro", "casal", "queen",
	"king", "pp", "p", "m", "g", "gg", "xg",
]);
const PAGE_VERSION = /^(lp|v|ab|teste?|var|pg|pagina)\d*$/;
const JOINING = new Set(["de", "da", "do", "das", "dos", "e", "com", "para", "em", "por", "a", "o"]);

function plain(text: string): string {
	return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

export function productKey(name: string): string {
	return plain(name).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function segmentsOf(path: string): string[] {
	let text = path;
	try {
		text = decodeURIComponent(path);
	} catch {
		// A broken escape is still an address.
	}
	const parts = plain(text)
		.split("/")
		.map((s) => s.replace(/\.(html?|php|aspx?)$/, "").trim())
		.filter(Boolean);
	// /pt-br/products/x is the same page as /products/x.
	return parts.length > 0 && /^[a-z]{2}(-[a-z]{2})?$/.test(parts[0]) && parts.length > 1
		? parts.slice(1)
		: parts;
}

/** An order or session number, not a name anyone gave to a thing. */
function isCode(slug: string): boolean {
	return /^[0-9a-f]{8}-[0-9a-f-]{20,}$/.test(slug) || /^[0-9a-f]*\d[0-9a-f]*$/.test(slug) && slug.length >= 8;
}

function readPath(path: string): { kind: PageKind; words: string[]; tokens: string[] } {
	const none = (kind: PageKind) => ({ kind, words: [], tokens: [] });
	const parts = segmentsOf(path);
	if (parts.length === 0) return none("vitrine");
	// Shopify writes the same product under every collection it is in.
	const sold = parts.findIndex((s) => s === "products" || s === "produto" || s === "product");
	const inside = sold >= 0 && sold < parts.length - 1;
	if (!inside) {
		if (parts.length === 1 && SHOWCASE_ALONE.has(parts[0])) return none("vitrine");
		if (SHOWCASE_ROOT.has(parts[0])) return none("vitrine");
		if (parts.some((s) => NOT_A_PRODUCT.has(s))) return none("fora");
	}
	// VTEX ends every product address in /p.
	const slug = parts.length > 1 && parts.at(-1) === "p" ? parts.at(-2)! : parts.at(-1)!;
	if (isCode(slug)) return none("fora");

	let words = slug.split(/[^a-z0-9]+/).filter((w) => w && !PAGE_VERSION.test(w));
	while (words.length > 1 && (VARIANT.has(words.at(-1)!) || /^\d$/.test(words.at(-1)!))) {
		words = words.slice(0, -1);
	}
	if (/^(copia|copy)$/.test(words[0] ?? "") && words.length > 2) words = words.slice(2);
	if (words.length === 0) return none("fora");
	let tokens = words;
	while (tokens.length > 1 && LEADING_NOISE.has(tokens[0])) tokens = tokens.slice(1);
	return { kind: "produto", words, tokens };
}

function nameOf(words: string[]): string {
	const short = words.slice(0, NAME_WORDS);
	while (short.length > 1 && JOINING.has(short.at(-1)!)) short.pop();
	return short
		.map((w, i) => (i > 0 && JOINING.has(w) ? w : w[0].toUpperCase() + w.slice(1)))
		.join(" ");
}

/**
 * Every address to its product.
 *
 * An address that continues another one is the same product: "vedaplus",
 * "vedaplus-kit" and "vedaplus-kit-potes" are three pages of one thing.
 * Unless it continues in two directions, because "tenis-corrida" and
 * "tenis-casual" do not become one product by both starting with "tenis".
 */
export function groupPages(
	visits: ReadonlyMap<string, number>,
	corrections: ProductCorrections = new Map(),
): Map<string, PageGroup> {
	interface Node {
		tokens: string[];
		words: string[];
		visits: number;
	}
	const read = new Map([...visits.keys()].map((path) => [path, readPath(path)]));
	const nodes = new Map<string, Node>();
	const idOf = (tokens: string[]) => tokens.join(" ");
	for (const [path, r] of read) {
		if (r.kind !== "produto") continue;
		const id = idOf(r.tokens);
		const node = nodes.get(id) ?? { tokens: r.tokens, words: r.words, visits: 0 };
		if (r.words.length < node.words.length) node.words = r.words;
		node.visits += visits.get(path) ?? 0;
		nodes.set(id, node);
	}

	const shaping = new Set(
		[...nodes].filter(([, n]) => n.visits >= MIN_VISITS_TO_SHAPE_GROUPS).map(([id]) => id),
	);
	/** The longest other address this one continues. */
	const continues = (tokens: string[]): string | null => {
		for (let n = tokens.length - 1; n > 0; n--) {
			const id = idOf(tokens.slice(0, n));
			if (shaping.has(id)) return id;
		}
		return null;
	};
	const children = new Map<string, string[]>();
	for (const id of shaping) {
		const parent = continues(nodes.get(id)!.tokens);
		if (parent !== null) children.set(parent, [...(children.get(parent) ?? []), id]);
	}
	/** The shortest address of the same product, which also names it. */
	const rootOf = (id: string): string => {
		const parent = continues(nodes.get(id)!.tokens);
		if (parent !== null) {
			// A stray address joins what it continues without a say in it.
			const alone = shaping.has(id) ? children.get(parent)!.length === 1 : true;
			return alone ? rootOf(parent) : id;
		}
		if (shaping.has(id)) return id;
		const longer = [...shaping].filter((o) => o.startsWith(`${id} `)).map(rootOf);
		return longer.length > 0 && new Set(longer).size === 1 ? longer[0] : id;
	};

	const suggested = new Map<string, string>();
	for (const [path, r] of read) {
		if (r.kind === "produto") suggested.set(path, rootOf(idOf(r.tokens)));
	}

	// A page that shows up after the customer named the others takes the
	// name most of its group's visits already carry.
	const given = new Map<string, Map<string, number>>();
	const groupVisits = new Map<string, number>();
	for (const [path, root] of suggested) {
		groupVisits.set(root, (groupVisits.get(root) ?? 0) + (visits.get(path) ?? 0));
		const name = corrections.get(path);
		if (name === undefined) continue;
		const names = given.get(root) ?? new Map<string, number>();
		names.set(name, (names.get(name) ?? 0) + (visits.get(path) ?? 0));
		given.set(root, names);
	}

	const named = (name: string): PageGroup => {
		const key = productKey(name);
		if (!key) return ELSEWHERE;
		return (
			[ELSEWHERE, SHOWCASE].find((g) => g.key === key || productKey(g.name) === key) ?? {
				key,
				name: name.trim(),
				kind: "produto",
			}
		);
	};
	const out = new Map<string, PageGroup>();
	for (const [path, r] of read) {
		const own = corrections.get(path);
		if (own !== undefined) {
			out.set(path, named(own));
		} else if (r.kind !== "produto") {
			out.set(path, r.kind === "vitrine" ? SHOWCASE : ELSEWHERE);
		} else {
			const root = suggested.get(path)!;
			const inherited = [...(given.get(root) ?? [])].find(
				([, n]) => n > groupVisits.get(root)! / 2,
			)?.[0];
			out.set(path, named(inherited ?? nameOf(nodes.get(root)!.words)));
		}
	}
	return out;
}
