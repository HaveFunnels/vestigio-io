"use client";

import { useMemo } from "react";
import type { ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { createTrafficFormat } from "@/libs/traffic-format";

// ──────────────────────────────────────────────
// Every word of the Extrato, in the reader's language.
//
// The sentences are whole in the dictionary, never glued together here:
// a fragment that agrees in Portuguese does not agree in German. Codes
// the database keeps (cortar, compras, vitrine) go in as they are and
// each dictionary decides what to show for them.
// ──────────────────────────────────────────────

type Values = Record<string, string | number | ((chunks: ReactNode) => ReactNode)>;

const TAGS = {
	b: (c: ReactNode) => <strong className="text-content">{c}</strong>,
	bad: (c: ReactNode) => <strong className="text-attention">{c}</strong>,
	good: (c: ReactNode) => <strong className="text-accent-text">{c}</strong>,
};

/** On the dark card the emphasis is white. */
export const ON_DARK = {
	b: (c: ReactNode) => <strong className="text-white">{c}</strong>,
};

export function useTrafficWords() {
	const t = useTranslations("console.traffic");
	const locale = useLocale();
	return useMemo(
		() => ({
			t,
			...createTrafficFormat(locale),
			rich: (key: string, values?: Values): ReactNode => t.rich(key, { ...TAGS, ...values }),
			/** "1 compra", "12 contatos". */
			results: (n: number, unit: string) => t("results", { n, unit }),
			/** A stored code said in words, or the code when it is a new one. */
			known: (group: string, code: string) =>
				t.has(`${group}.${code}`) ? t(`${group}.${code}`) : code.replace(/_/g, " "),
		}),
		[t, locale],
	);
}

export type TrafficWords = ReturnType<typeof useTrafficWords>;
