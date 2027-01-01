// ──────────────────────────────────────────────
// Surface label humanizer — Wave 23.2
//
// Surface vem cru de packages/projections/engine.ts INFERENCE_SURFACES
// em formato "developer-facing":
//   "/ (sitewide security headers)"
//   "/checkout → /policy → abandonment (behavioral)"
//
// Customer-facing (pt-BR, mas o mesmo vale para os quatro idiomas):
//   "Site inteiro · cabeçalhos de segurança"
//   "Checkout → Políticas → abandono"
//
// As palavras vivem no dicionário, em console.surface_labels (`paths` e
// `notes`). Path desconhecido aparece cru; nota entre parênteses sem
// palavra é descartada (jargão interno tipo "behavioral").
//
// Componentes usam o hook useSurfaceLabel(); esta função é pura para os
// testes e para quem já tem as palavras na mão.
// ──────────────────────────────────────────────

import { useMemo } from "react";
import { useTranslations } from "next-intl";

export interface SurfaceWords {
	paths: Record<string, string>;
	notes: Record<string, string>;
}

function translateParenthetical(
	raw: string,
	words: SurfaceWords
): string | null {
	const lower = raw.trim().toLowerCase();
	if (words.notes[lower]) return words.notes[lower];
	// Fallback: split por vírgula + traduz cada
	if (lower.includes(",")) {
		const parts = lower
			.split(",")
			.map((p) => translateParenthetical(p.trim(), words))
			.filter(Boolean);
		if (parts.length > 0) return parts.join(", ");
	}
	return null;
}

function renderPath(path: string, words: SurfaceWords): string {
	const trimmed = path.trim();
	if (!trimmed) return "";

	// Arrows "→" first — fluxo entre páginas
	if (trimmed.includes("→")) {
		return trimmed
			.split("→")
			.map((s) => renderPath(s.trim(), words))
			.join(" → ");
	}
	// Commas — lista de páginas (não é fluxo entre elas). "/menu, /cardapio"
	// é a mesma página em dois idiomas: aparece uma vez só.
	if (trimmed.includes(",")) {
		const labels = trimmed.split(",").map((s) => renderPath(s.trim(), words));
		return [...new Set(labels)].join(" + ");
	}
	// Lookup direto. Chave do dicionário não pode ter ponto (o next-intl lê
	// como aninhamento e recusa o arquivo inteiro), então "*.domain" vive
	// como "*_domain".
	const key = trimmed.replaceAll(".", "_");
	if (words.paths[key]) return words.paths[key];
	// Lookup case-insensitive (alguns surfaces vêm com casing inconsistente)
	const lower = key.toLowerCase();
	if (words.paths[lower]) return words.paths[lower];
	// Fallback: path cru
	return trimmed;
}

/**
 * Humaniza um surface raw vindo de packages/projections/engine.ts.
 * Nenhuma tela deve renderizar o surface raw.
 */
export function humanizeSurfaceLabel(
	surface: string,
	words: SurfaceWords
): string {
	const trimmed = surface.trim();
	if (!trimmed) return "";

	// 1. Extract parenthetical (se houver)
	const parenMatch = trimmed.match(/^(.*?)\s*\(([^)]+)\)\s*$/);
	const corePath = parenMatch ? parenMatch[1].trim() : trimmed;
	const parenRaw = parenMatch ? parenMatch[2].trim() : null;
	const parenTranslated = parenRaw
		? translateParenthetical(parenRaw, words)
		: null;

	// 2. Process the core path
	let coreLabel = renderPath(corePath, words);

	// 3. Anexa parenthetical traduzido como subtítulo natural
	if (parenTranslated) {
		coreLabel = `${coreLabel} · ${parenTranslated}`;
	}
	return coreLabel;
}

/** The same, in the language of the screen. */
export function useSurfaceLabel(): (surface: string) => string {
	const t = useTranslations("console.surface_labels");
	return useMemo(() => {
		const words: SurfaceWords = { paths: t.raw("paths"), notes: t.raw("notes") };
		return (surface) => humanizeSurfaceLabel(surface, words);
	}, [t]);
}
