import { createTranslator } from "next-intl";
import { SUPPORTED_LOCALES } from "@/i18n/supported-locales";
import { createTrafficFormat } from "@/libs/traffic-format";

// ──────────────────────────────────────────────
// The Extrato's words where there is no request to read a language from:
// the weekly alert runs on a timer and writes to whoever owns the
// account.
// ──────────────────────────────────────────────

/** The same `{ t, n, pct, day, money, list }` the screen works with. */
export async function trafficWordsFor(wanted: string | null | undefined) {
	const locale = wanted && SUPPORTED_LOCALES.includes(wanted) ? wanted : "en";
	const messages = (await import(`../../dictionary/${locale}.json`)).default;
	const t = createTranslator({ locale, messages, namespace: "console.traffic" });
	return {
		locale,
		// Keys are built from codes ("campaign_worse"), so they are plain
		// strings here, the same as useTranslations gives the screen.
		t: t as unknown as (key: string, values?: Record<string, string | number>) => string,
		...createTrafficFormat(locale),
	};
}

export type TrafficWordsFor = Awaited<ReturnType<typeof trafficWordsFor>>;
