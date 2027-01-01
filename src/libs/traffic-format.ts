// ──────────────────────────────────────────────
// Numbers, days and money as the reader of the Extrato writes them.
//
// A plain module, because the same words leave by three doors: the
// screen, the spreadsheet and the alert email. The sentences live in the
// dictionaries under console.traffic; only what goes inside them is
// built here.
// ──────────────────────────────────────────────

export interface TrafficFormat {
	n: (v: number) => string;
	/** The number alone. The sentence owns the percent sign, which German
	 *  sets apart from it. */
	pct: (v: number) => string;
	/** 31/12, Dec 31 or 31.12. from YYYY-MM-DD. The German one ends in a
	 *  full stop, so no sentence may put one right after it. */
	day: (iso: string) => string;
	/** Cents only where they change the reading. */
	money: (v: number, currency: string) => string;
	list: (items: string[]) => string;
}

export function createTrafficFormat(locale: string): TrafficFormat {
	const whole = new Intl.NumberFormat(locale);
	const oneDecimal = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
	const names = new Intl.ListFormat(locale, { type: "conjunction" });
	const dayMonth = new Intl.DateTimeFormat(
		locale,
		locale.startsWith("en")
			? { day: "numeric", month: "short", timeZone: "UTC" }
			: { day: "2-digit", month: "2-digit", timeZone: "UTC" },
	);
	return {
		n: (v) => whole.format(v),
		pct: (v) => oneDecimal.format(v),
		day: (iso) => dayMonth.format(new Date(`${iso.slice(0, 10)}T00:00:00.000Z`)),
		money: (v, currency) =>
			new Intl.NumberFormat(locale, {
				style: "currency",
				currency,
				minimumFractionDigits: v > 0 && v < 10 ? 2 : 0,
				maximumFractionDigits: v > 0 && v < 10 ? 2 : 0,
			}).format(v),
		list: (items) => names.format(items),
	};
}
