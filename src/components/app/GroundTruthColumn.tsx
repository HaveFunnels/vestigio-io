"use client";

import { useState } from "react";
import { useTrafficWords } from "@/components/app/traffic-words";

// ──────────────────────────────────────────────
// The column we cannot measure, and the person who can.
//
// The dentist offered the trade himself, which is the only reason this
// screen is allowed to exist: "eu preencho duas células por semana se
// vocês me devolverem a costura. Agendados e compareceram. O resto
// vocês medem."
//
// Two things make it work or kill it.
//
// Restraint. Two inputs, not fourteen. Every field added here is a
// field that stops being filled, and a column filled three weeks and
// abandoned is worse than an empty one, because the stitch built on it
// looks continuous and is not.
//
// And the return. He said "se vocês me devolverem", and he meant it as
// a condition. A form that takes two numbers a week and gives nothing
// back is data entry, and nobody does data entry for a vendor twice.
// So the stitched sentence sits directly above the inputs, not on
// another screen.
//
// What the stitch is NOT allowed to say is a cause. Counting weeks
// that moved together is a count; on eight weeks it is barely that.
// The copy says "andaram juntas" and never "porque".
// ──────────────────────────────────────────────

export interface StitchedWeek {
	week: string;
	blindPct: number;
	outcome: number | null;
	outcomeKind: "showed" | "booked" | "revenue" | null;
	note: string | null;
	/** `mark` names the recommendation a change answers, when it was made
	 *  with the button. Only those have words of ours. */
	changes: { what: string; mark: string | null }[];
}

export interface StitchData {
	weeks: StitchedWeek[];
	paired: number;
	together: number;
	against: number;
	sayable: boolean;
	outcomeKind: "showed" | "booked" | "revenue" | null;
	filledWeeks: number;
}

/** Monday of the current week, which is the row the operator is being
 *  asked to fill. */
function thisMonday(): string {
	const d = new Date();
	const utc = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
	const shift = (new Date(utc).getUTCDay() + 6) % 7;
	return new Date(utc - shift * 86400000).toISOString().slice(0, 10);
}

export default function GroundTruthColumn({
	stitch,
	conversionModel,
	onSaved,
}: {
	stitch: StitchData | null;
	/** BusinessProfile.conversionModel: checkout | whatsapp | form |
	 *  external. The engine has branched on this since it was written;
	 *  this surface is the last one that did not. */
	conversionModel: string | null;
	onSaved: () => void;
}) {
	const { t, n, day, rich } = useTrafficWords();
	const [week, setWeek] = useState(thisMonday());
	const [booked, setBooked] = useState("");
	const [showed, setShowed] = useState("");
	const [revenueBrl, setRevenueBrl] = useState("");
	const [note, setNote] = useState("");
	const [saving, setSaving] = useState(false);
	const [saved, setSaved] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const [changeWhat, setChangeWhat] = useState("");
	const [changeOn, setChangeOn] = useState(new Date().toISOString().slice(0, 10));
	const [changeSaved, setChangeSaved] = useState(false);

	const save = async () => {
		setSaving(true);
		setError(null);
		try {
			const r = await fetch("/api/traffic-ground-truth", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				// `revenueBrl` used to be missing from this body. The column
				// existed in the schema and the API already accepted it, and
				// the only paying account is an e-commerce store, so the one
				// customer this feature was built for had literally nowhere
				// to type their number. That, and not disinterest, is the
				// best explanation for the table being empty.
				body: JSON.stringify({ week, booked, showed, revenueBrl, note }),
			});
			if (!r.ok) throw new Error((await r.json().catch(() => ({}))).message ?? "erro");
			setSaved(true);
			setBooked("");
			setShowed("");
			setRevenueBrl("");
			setNote("");
			onSaved();
		} catch {
			setError(t("truth.save_failed"));
		} finally {
			setSaving(false);
		}
	};

	const saveChange = async () => {
		if (!changeWhat.trim()) return;
		try {
			const r = await fetch("/api/traffic-ground-truth/changes", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ what: changeWhat, happenedOn: changeOn }),
			});
			if (!r.ok) throw new Error("erro");
			setChangeWhat("");
			setChangeSaved(true);
			onSaved();
		} catch {
			setError(t("truth.log_failed"));
		}
	};

	const filled = stitch?.filledWeeks ?? 0;

	// Which number this business actually has.
	//
	// This screen used to ask every account for "Agendaram" and
	// "Compareceram", which is a clinic's week, and the only paying
	// account sells airtight containers: it had nowhere to type its
	// number, which explains an empty table far better than any theory
	// about engagement.
	//
	// The first repair read `stitch.outcomeKind`, which is derived from
	// what the account has ALREADY answered, and that was the same bug
	// pointed the other way: a service business that has answered
	// nothing yet would be asked for faturamento. An account with no
	// history is precisely the account this matters for.
	//
	// So it reads the same field the engine reads. A store earns in
	// completed purchases; everyone else earns in conversations that
	// started, which is the distinction `conversionModel` exists to
	// carry. Prior answers still win when they exist, because an account
	// already keeping a column should not be asked to switch units.
	const answeredAs = stitch?.outcomeKind;
	const serviceAccount =
		answeredAs === "showed" || answeredAs === "booked"
			? true
			: answeredAs === "revenue"
				? false
				: conversionModel !== null &&
					conversionModel !== "checkout" &&
					conversionModel !== "purchase";

	return (
		<div className="mb-6 rounded-card border border-edge bg-surface-card px-5 py-4">
			<div className="mb-1 text-[14.5px] font-semibold text-content">
				{t("truth.title")}
			</div>
			<p className="mb-4 text-[12.5px] leading-relaxed text-content-muted">
				{serviceAccount ? t("truth.intro_service") : t("truth.intro_store")}
			</p>

			{/* The return, placed above the inputs because that is the
			    order the trade was offered in. */}
			{stitch && stitch.sayable && stitch.outcomeKind && (
				<p className="mb-4 rounded-mid border border-edge bg-surface-inset px-3.5 py-3 text-[13.5px] leading-relaxed text-content">
					{rich("truth.stitched", {
						paired: stitch.paired,
						together: stitch.together,
						against: stitch.against,
						outcome: stitch.outcomeKind,
						b: (c) => <strong>{c}</strong>,
					})}
					<span className="mt-1.5 block text-[12px] text-content-muted">
						{/* The sentence that keeps this honest. Nine weeks of two
						    columns is not evidence of a cause, and a product that
						    prints a coefficient here would be lying with
						    arithmetic. */}
						{t("truth.stitched_note")}
					</span>
				</p>
			)}
			{stitch && !stitch.sayable && filled > 0 && (
				<p className="mb-4 text-[12.5px] leading-relaxed text-content-secondary">
					{t("truth.few_weeks", { n: filled })}
				</p>
			)}

			<div className="flex flex-wrap items-end gap-3">
				<label className="flex flex-col gap-1">
					<span className="text-[11px] text-content-muted">{t("truth.week_field")}</span>
					<input
						type="date"
						value={week}
						onChange={(e) => setWeek(e.target.value)}
						className="w-38 rounded-mid border border-edge bg-surface-inset px-2.5 py-1.5 text-[13px] text-content"
					/>
				</label>
				{serviceAccount ? (
					<>
						<label className="flex flex-col gap-1">
							<span className="text-[11px] text-content-muted">{t("truth.booked")}</span>
							<input
								type="number"
								min={0}
								inputMode="numeric"
								value={booked}
								onChange={(e) => setBooked(e.target.value)}
								className="w-24 rounded-mid border border-edge bg-surface-inset px-2.5 py-1.5 text-[13px] tabular-nums text-content"
							/>
						</label>
						<label className="flex flex-col gap-1">
							<span className="text-[11px] text-content-muted">{t("truth.showed")}</span>
							<input
								type="number"
								min={0}
								inputMode="numeric"
								value={showed}
								onChange={(e) => setShowed(e.target.value)}
								className="w-24 rounded-mid border border-edge bg-surface-inset px-2.5 py-1.5 text-[13px] tabular-nums text-content"
							/>
						</label>
					</>
				) : (
					<label className="flex flex-col gap-1">
						<span className="text-[11px] text-content-muted">{t("truth.revenue_field")}</span>
						<input
							type="number"
							min={0}
							inputMode="numeric"
							value={revenueBrl}
							onChange={(e) => setRevenueBrl(e.target.value)}
							placeholder="18400"
							className="w-32 rounded-mid border border-edge bg-surface-inset px-2.5 py-1.5 text-[13px] tabular-nums text-content placeholder:text-content-faint"
						/>
					</label>
				)}
				<label className="flex min-w-48 flex-1 flex-col gap-1">
					<span className="text-[11px] text-content-muted">
						{t("truth.note_field")}
					</span>
					<input
						type="text"
						value={note}
						onChange={(e) => setNote(e.target.value)}
						placeholder={t("truth.note_example")}
						className="w-full rounded-mid border border-edge bg-surface-inset px-2.5 py-1.5 text-[13px] text-content placeholder:text-content-faint"
					/>
				</label>
				<button
					type="button"
					onClick={save}
					disabled={saving || (!booked && !showed && !revenueBrl && !note)}
					className="rounded-pill bg-accent px-4 py-1.5 text-[13px] font-medium text-white disabled:opacity-40"
				>
					{saving ? t("truth.saving") : t("truth.save")}
				</button>
			</div>
			{saved && !error && (
				<p className="mt-2 text-[12px] text-accent-text">
					{t("truth.saved")}
				</p>
			)}
			{error && <p className="mt-2 text-[12px] text-attention">{error}</p>}

			{/* The log, from the other end of the same problem: "o meu
			    problema não é não saber a taxa, é não saber o que eu
			    mexi. Trocamos a foto do produto em algum momento de
			    setembro e ninguém anotou." */}
			{/* The warning goes next to the field, not in the policy.
			    The policy is what covers us; this is what actually
			    prevents the thing. A dentist typing "Maria faltou" into
			    a note is the realistic failure, and we cannot detect it:
			    trying to would mean guessing at names and producing
			    false confidence. So the only honest control is telling
			    the person before they type.

			    Asked for by the DPO on the second council, who did not
			    evaluate whether the feature was useful: "voces acabaram
			    de criar uma tabela que guarda quantos pacientes
			    compareceram num consultorio odontologico." */}
			<p className="mt-3 text-[11.5px] leading-relaxed text-content-muted">
				{t("truth.privacy")}
			</p>

			<div className="mt-5 border-t border-edge pt-4">
				<div className="mb-2 text-[13px] font-semibold text-content">
					{t("truth.log_title")}
				</div>
				<p className="mb-3 text-[12px] leading-relaxed text-content-muted">
					{t("truth.log_intro")}
				</p>
				<div className="flex flex-wrap items-end gap-3">
					<label className="flex flex-col gap-1">
						<span className="text-[11px] text-content-muted">{t("truth.log_when")}</span>
						<input
							type="date"
							value={changeOn}
							onChange={(e) => setChangeOn(e.target.value)}
							className="w-38 rounded-mid border border-edge bg-surface-inset px-2.5 py-1.5 text-[13px] text-content"
						/>
					</label>
					<label className="flex min-w-56 flex-1 flex-col gap-1">
						<span className="text-[11px] text-content-muted">{t("truth.log_what")}</span>
						<input
							type="text"
							value={changeWhat}
							onChange={(e) => setChangeWhat(e.target.value)}
							placeholder={t("truth.log_example")}
							className="w-full rounded-mid border border-edge bg-surface-inset px-2.5 py-1.5 text-[13px] text-content placeholder:text-content-faint"
						/>
					</label>
					<button
						type="button"
						onClick={saveChange}
						disabled={!changeWhat.trim()}
						className="rounded-pill border border-edge px-4 py-1.5 text-[13px] font-medium text-content disabled:opacity-40"
					>
						{t("truth.log_save")}
					</button>
				</div>
				{changeSaved && <p className="mt-2 text-[12px] text-accent-text">{t("truth.log_saved")}</p>}
			</div>

			{/* The stitched history, which is the proof the trade is
			    being honoured. */}
			{stitch && filled > 0 && (
				<div className="mt-5 max-h-64 overflow-auto rounded-mid border border-edge bg-surface-inset">
					<table className="w-full border-collapse text-[12px]">
						<thead className="sticky top-0 bg-surface-inset">
							<tr className="text-left text-content-muted">
								<th className="px-3 py-2 font-medium">{t("truth.col_week")}</th>
								<th className="px-3 py-2 text-right font-medium">{t("lost.title")}</th>
								<th className="px-3 py-2 text-right font-medium">
									{stitch.outcomeKind ? t(`truth.${stitch.outcomeKind}`) : t("truth.col_number")}
								</th>
								<th className="px-3 py-2 font-medium">{t("truth.col_changed")}</th>
							</tr>
						</thead>
						<tbody>
							{[...stitch.weeks].reverse().map((w) => (
								<tr key={w.week} className="border-t border-edge/60">
									<td className="px-3 py-2 tabular-nums text-content-secondary">
										{day(w.week)}
									</td>
									<td className="px-3 py-2 text-right tabular-nums text-content-secondary">
										{t("rate", { pct: Math.round(w.blindPct) })}
									</td>
									<td className="px-3 py-2 text-right tabular-nums text-content-secondary">
										{w.outcome === null ? (
											<span className="text-content-faint">{t("truth.blank")}</span>
										) : (
											n(w.outcome)
										)}
									</td>
									<td className="px-3 py-2 text-content-secondary">
										{w.changes.length === 0 && !w.note ? (
											<span className="text-content-faint">{t("truth.no_notes")}</span>
										) : (
											[
												...w.changes.map((c) =>
													c.mark === null
														? c.what
														: t(t.has(`log.${c.mark}`) ? `log.${c.mark}` : "log.other"),
												),
												w.note,
											]
												.filter(Boolean)
												.join("; ")
										)}
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
		</div>
	);
}
