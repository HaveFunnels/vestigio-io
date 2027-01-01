"use client";

import { useState, type ReactNode } from "react";
import MetricInfo from "@/components/app/MetricInfo";
import { useTrafficWords } from "@/components/app/traffic-words";
import { MEASUREMENT_CHANGED_ON } from "../../../packages/strategy-plan/sections/measurement-change";

// ──────────────────────────────────────────────
// Our own track record, printed where the customer can see it.
//
// Six of nine reviewers asked for this under six names. The one who
// sells judgement for a living said why in one line: "se não fecha o
// laço, não é julgamento, é opinião. Julgamento é opinião com
// consequência."
//
// Two design decisions carry the whole thing.
//
// The errors are shown with the same weight as the hits. A board that
// can only go up is marketing, and a reader recognises it in about
// three seconds. The reviewer who audits reports for a living put the
// bar where it belongs: "qualquer um publica o acerto. O produto é
// quem publica o erro."
//
// And "indefinido" is printed rather than dropped. Verdicts we cannot
// honestly score, because the definition of a mute visit changed
// underneath them, are excluded from the rate and still listed, so the
// denominator is visible instead of convenient.
// ──────────────────────────────────────────────

export interface ScoreboardRow {
	key: string;
	label: string | null;
	verdict: string;
	issuedAt: string;
	claimedPct: number;
	pauseCost: number;
	pauseCostUnit: string;
	outcome: string | null;
	outcomeBlindPct: number | null;
	outcomeDays: number | null;
	acted: boolean | null;
}

export interface ScoreboardData {
	rows: ScoreboardRow[];
	judged: number;
	melhorou: number;
	piorou: number;
	igual: number;
	cumprido: number;
	sumiu: number;
	pending: number;
	corroborated: number;
	baseDisappearancePct: number;
	moneyFellCount: number;
}

/** Days left before a verdict can honestly be apurado. Computed from
 *  the issue date, never from outcomeDays, which does not exist until
 *  the verdict has already been judged: reading it here printed "21d"
 *  on a recommendation made nineteen days ago. */
function daysLeft(issuedAt: string): number {
	const issued = new Date(`${issuedAt}T00:00:00.000Z`).getTime();
	const elapsed = Math.floor((Date.now() - issued) / 86400000);
	return Math.max(0, 21 - elapsed);
}

const OUTCOME_TONE: Record<string, string> = {
	melhorou: "text-accent-text",
	piorou: "text-attention",
	igual: "text-content-secondary",
	cumprido: "text-accent-text",
	sumiu: "text-content-secondary",
	indefinido: "text-content-muted",
};

export default function Scoreboard({ data }: { data: ScoreboardData }) {
	const { t, pct, day, rich, known } = useTrafficWords();
	const [open, setOpen] = useState(false);

	// Nothing to stand on yet. Said as a date rather than hidden,
	// because "we started counting on the 8th" is a promise a reader
	// can hold us to, and an empty section is just an absence.
	if (data.rows.length === 0) return null;

	// One thing counts as a hit, and only one: the waste fell on
	// something our own instrument could still see.
	//
	// "cumprido" was briefly added here, to fix a real bug where a
	// perfectly executed cut scored as nothing and the rate we publish
	// fell as the customer obeyed. It is out again, because a cut only
	// becomes "cumprido" in the branch where the traffic is gone, which
	// is the branch where we stopped being able to see, so the point
	// came from a change log the operator writes about themselves. A
	// board must not contain a line only the party being judged can
	// move. It is reported below, on its own line, as declared.
	//
	// The original bug is still fixed: "cumprido" is out of the
	// denominator too, so obeying no longer costs us anything.
	//
	// "sumiu" was never a hit and never will be: 82% of campaigns on
	// the live account stop within 21 days with nobody advising
	// anything.
	const hits = data.melhorou;
	const rate = data.judged > 0 ? Math.round((100 * hits) / data.judged) : null;
	const untold = data.rows.filter((r) => r.outcome === "indefinido").length;
	const oldest = data.rows[data.rows.length - 1]?.issuedAt ?? null;

	return (
		<div className="mb-6 rounded-card border border-edge bg-surface-card px-5 py-4">
			<div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
				<span className="text-[14.5px] font-semibold text-content">
					{t("board.title")}
				</span>
				{oldest && (
					<span className="text-[11.5px] text-content-muted">{t("board.since", { day: day(oldest) })}</span>
				)}
			</div>

			{data.judged === 0 ? (
				<p className="text-[13.5px] leading-relaxed text-content-secondary">
					{t("board.early", { n: data.pending })}
				</p>
			) : (
				<>
					<p className="text-[15px] leading-relaxed text-content">
						{rich(data.igual > 0 ? "board.result_same" : "board.result", {
							judged: data.judged,
							hits,
							misses: data.piorou,
							same: data.igual,
							b: (c) => <strong>{c}</strong>,
							...(data.piorou > 0 ? {} : { bad: (c: ReactNode) => <strong>{c}</strong> }),
						})}
						{rate !== null && <> {t("board.rate", { pct: rate })}</>}
					</p>
					{/* The sentence that makes the number mean something.
					    Without it a reader cannot tell whether 70% is good,
					    and the honest answer is that the comparison is not
					    against a competitor's board, because nobody else
					    publishes one. */}
					<p className="mt-2 text-[12.5px] leading-relaxed text-content-muted">
						{t("board.how")}{" "}
						<MetricInfo>
							{/* The figure is a constant measured on one account. It
							    was printed as "medido na sua conta" to everyone. */}
							{t("board.how_info", { pct: pct(data.baseDisappearancePct) })}
						</MetricInfo>
					</p>
					{data.corroborated > 0 && (
						<p className="mt-1.5 text-[12.5px] leading-relaxed text-content-muted">
							{t("board.corroborated", { n: data.corroborated })}
						</p>
					)}
					{data.moneyFellCount > 0 && (
						// Shown, never hidden. Our number improving while the
						// business earned less is the one sentence that would
						// prove we optimise a metric that is not theirs.
						<p className="mt-1.5 text-[12.5px] leading-relaxed text-attention">
							{t("board.money_fell", { n: data.moneyFellCount })}
						</p>
					)}
				</>
			)}

			{/* Adherence, and it is deliberately a second board that never
			    adds to the first.

			    Outside the ternary on purpose: a recommendation can be
			    carried out long before it can be assessed, and the account
			    this ships against has twelve issued and nothing assessed,
			    so putting adherence inside the "already assessed" branch
			    hides the only thing there is to show.

			    The word "você" does the work the label has to do. This
			    number moves when the operator says it moved, so it is
			    reported as their statement, never as our measurement, and
			    it is kept away from the hit rate for exactly that reason. */}
			{data.cumprido > 0 && (
				<p className="mt-2 text-[12.5px] leading-relaxed text-content-muted">
					{rich("board.followed", { n: data.cumprido })}
				</p>
			)}

			{untold > 0 && (
				<p className="mt-2 text-[12.5px] leading-relaxed text-content-muted">
					{rich("board.untold", {
						also: data.cumprido > 0 ? "yes" : "no",
						n: untold,
						day: day(MEASUREMENT_CHANGED_ON),
					})}
				</p>
			)}

			<button
				type="button"
				onClick={() => setOpen(!open)}
				className="mt-3 text-[11.5px] text-content-muted underline decoration-dotted underline-offset-2 hover:text-content"
				aria-expanded={open}
			>
				{open ? t("board.close") : t("board.open")}
			</button>

			{open && (
				<div className="mt-3 max-h-80 overflow-auto rounded-mid border border-edge bg-surface-inset">
					<table className="w-full border-collapse text-[12px]">
						<thead className="sticky top-0 bg-surface-inset">
							<tr className="text-left text-content-muted">
								<th className="px-3 py-2 font-medium">{t("board.col_when")}</th>
								<th className="px-3 py-2 font-medium">{t("board.col_where")}</th>
								<th className="px-3 py-2 font-medium">{t("board.col_said")}</th>
								<th className="px-3 py-2 text-right font-medium">{t("board.col_then")}</th>
								<th className="px-3 py-2 text-right font-medium">{t("board.col_after")}</th>
								<th className="px-3 py-2 font-medium">{t("board.col_outcome")}</th>
							</tr>
						</thead>
						<tbody>
							{data.rows.map((r) => {
								const tone = r.outcome ? OUTCOME_TONE[r.outcome] : null;
								const left = daysLeft(r.issuedAt);
								return (
									<tr key={`${r.key}-${r.issuedAt}`} className="border-t border-edge/60">
										<td className="px-3 py-2 tabular-nums text-content-secondary">
											{day(r.issuedAt)}
										</td>
										<td className="max-w-56 truncate px-3 py-2 text-content-secondary">
											{r.label ?? r.key}
										</td>
										<td className="px-3 py-2 text-content-secondary">
											{known("board.said", r.verdict)}
										</td>
										<td className="px-3 py-2 text-right tabular-nums text-content-secondary">
											{t("rate", { pct: Math.round(r.claimedPct) })}
										</td>
										<td className="px-3 py-2 text-right tabular-nums text-content-secondary">
											{/* A word, not a dash. The cell is empty for a
											    reason the reader can act on: either we have
											    not looked yet, or the traffic stopped and
											    there was nothing left to measure. */}
											{r.outcomeBlindPct === null ? (
												<span className="text-content-faint">{t("board.no_data")}</span>
											) : (
												t("rate", { pct: Math.round(r.outcomeBlindPct) })
											)}
										</td>
										<td className={`px-3 py-2 ${tone ?? "text-content-muted"}`}>
											{r.outcome && tone ? (
												t(`board.outcome.${r.outcome}`)
											) : (
												// Pending, said as a wait rather than as a blank.
												<span className="text-content-faint">
													{left === 0 ? t("board.today") : t("board.in_days", { n: left })}
												</span>
											)}
										</td>
									</tr>
								);
							})}
						</tbody>
					</table>
				</div>
			)}
		</div>
	);
}
