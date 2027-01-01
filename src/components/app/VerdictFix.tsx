"use client";

import { useId, useState } from "react";
import { IconCheck, IconCompare, IconFix } from "@/components/app/traffic-icons";
import { useTrafficWords, type TrafficWords } from "@/components/app/traffic-words";
import {
	PHONE,
	placementName,
	type CopyKind,
	type DecisionDimension,
	type Fix,
	type PageCopy,
	type PageFacts,
} from "../../../packages/strategy-plan/sections/traffic-fix-steps";
import type { FixResult } from "../../../packages/strategy-plan/sections/traffic-fixes";
import { MEASUREMENT_CHANGED_ON } from "../../../packages/strategy-plan/sections/measurement-change";

// ──────────────────────────────────────────────
// What turns a verdict into something done: the page as the visitor saw
// it, the steps, the text to paste, and "fiz isso". Where all we ask is
// to go and look, there is no "fiz isso", only a way to say that looking
// led to a change.
// ──────────────────────────────────────────────

export interface Shot {
	url: string;
	width: number;
	height: number;
	capturedOn: string;
}

export interface CapturedPage {
	path: string;
	shot: Shot | null;
	facts: PageFacts;
	copy: PageCopy | null;
}

export interface MarkedFix {
	id: string;
	dimension: string;
	key: string;
	label: string;
	verdict: string;
	happenedOn: string;
	readyOn: string;
	noRate: boolean;
	result: FixResult | null;
	beforePct: number | null;
	afterPct: number | null;
	accountBeforePct: number | null;
	accountAfterPct: number | null;
	before: Shot | null;
	after: Shot | null;
}

export interface FixActions {
	/** False when it did not save, so the button can say so. */
	mark: (dimension: DecisionDimension, key: string, happenedOn: string) => Promise<boolean>;
	undo: (id: string) => Promise<boolean>;
	copied: (dimension: DecisionDimension, kind: CopyKind) => void;
}

function today(): string {
	// The person's own day. In UTC, a fix made after 21h in Brazil would
	// be shown to them as done tomorrow.
	return new Date().toLocaleDateString("sv-SE");
}

const TONE = {
	dark: {
		text: "text-[#D3EDE2]",
		quiet: "text-[#9ECFBC]",
		strong: "text-white",
		box: "border-white/[0.14] bg-white/10",
		primary: "bg-white text-[#073A2D] hover:bg-[#E6F5EE]",
		secondary: "border-white/25 text-white hover:bg-white/10",
		focus: "focus-visible:outline-white",
		error: "text-[#F7C9A4]",
	},
	light: {
		text: "text-content-secondary",
		quiet: "text-content-muted",
		strong: "text-content",
		box: "border-edge bg-surface-card",
		primary: "bg-[#0A5240] text-white hover:bg-[#073A2D]",
		secondary: "border-edge text-content hover:bg-surface-card-hover",
		focus: "focus-visible:outline-current",
		error: "text-attention",
	},
} as const;

function PhoneShot({
	shot,
	moment,
	quiet,
	className = "w-40",
	expandable = false,
}: {
	shot: Shot;
	/** Which picture this is, for its caption. */
	moment: "now" | "before" | "after";
	quiet: string;
	className?: string;
	expandable?: boolean;
}) {
	const { t, day } = useTrafficWords();
	const [whole, setWhole] = useState(false);
	const fold = Math.min(1, PHONE.height / shot.height);
	const taller = shot.height > PHONE.height;
	return (
		<figure className={`shrink-0 ${className}`}>
			<div
				className="relative overflow-hidden rounded-mid border border-black/10 bg-white"
				style={{ aspectRatio: `${shot.width} / ${whole ? shot.height : PHONE.height}` }}
			>
				{/* A signed link that expires, so next/image has nothing
				    stable to cache or optimise. */}
				{/* eslint-disable-next-line @next/next/no-img-element */}
				<img
					src={shot.url}
					alt={t(`fix.shot_${moment}_alt`, { day: day(shot.capturedOn) })}
					loading="lazy"
					className="absolute inset-x-0 top-0 w-full"
				/>
				{whole && taller && (
					<div
						className="absolute inset-x-0 border-t-2 border-dashed border-[#A8490D]"
						style={{ top: `${fold * 100}%` }}
					>
						<span className="absolute right-1 top-1 rounded-pill bg-[#A8490D] px-1.5 py-0.5 text-[10px] font-semibold text-white">
							{t("fix.fold")}
						</span>
					</div>
				)}
			</div>
			<figcaption className={`mt-1.5 text-[11.5px] leading-snug ${quiet}`}>
				{t(`fix.shot_${moment}`, { day: day(shot.capturedOn) })}
				{expandable && taller && (
					<button
						type="button"
						onClick={() => setWhole(!whole)}
						aria-expanded={whole}
						className="mt-0.5 block underline decoration-dotted underline-offset-2"
					>
						{whole ? t("fix.fold_only") : t("fix.fold_more")}
					</button>
				)}
			</figcaption>
		</figure>
	);
}

export default function VerdictFix({
	dimension,
	itemKey,
	fix,
	shot,
	marked,
	actions,
	tone = "dark",
	startOpen = false,
	canMark = true,
	loading = false,
}: {
	dimension: DecisionDimension;
	itemKey: string;
	fix: Fix;
	shot?: Shot | null;
	/** The mark still waiting for its result, when there is one. */
	marked: MarkedFix | null;
	actions: FixActions;
	tone?: keyof typeof TONE;
	startOpen?: boolean;
	/** False where the row is only part of what a mark would be about. */
	canMark?: boolean;
	/** The page's facts and the marks have not arrived, so whether there is
	 *  something to change is not known yet. */
	loading?: boolean;
}) {
	const w = useTrafficWords();
	const { t } = w;
	const c = TONE[tone];
	const dateId = useId();
	const [open, setOpen] = useState(startOpen);
	const [picking, setPicking] = useState(false);
	const [day, setDay] = useState(today);
	const [saving, setSaving] = useState(false);
	const [failed, setFailed] = useState(false);
	const [copied, setCopied] = useState<CopyKind | null>(null);

	const run = async (work: () => Promise<boolean>) => {
		setSaving(true);
		setFailed(false);
		const ok = await work();
		setSaving(false);
		setFailed(!ok);
		if (ok) setPicking(false);
	};

	const button = `inline-flex min-h-9 items-center gap-1.5 rounded-mid px-3 py-1.5 text-[12.5px] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-50 ${c.focus}`;
	const link = `text-[12px] underline decoration-dotted underline-offset-2 disabled:opacity-50 ${c.quiet}`;

	if (loading) {
		return <div aria-hidden="true" className={`mt-3 h-9 w-56 animate-pulse rounded-mid border ${c.box}`} />;
	}

	const details = (
		<button
			type="button"
			onClick={() => setOpen(!open)}
			aria-expanded={open}
			className={`${button} border ${c.secondary}`}
		>
			<IconFix size={14} />
			{open ? t("fix.close") : fix.change ? t("fix.how") : t("fix.check")}
		</button>
	);

	return (
		<div className="mt-3">
			<div className="flex flex-wrap items-center gap-x-3 gap-y-2">
				{!fix.change && !marked && details}
				{!canMark ? null : marked ? (
					<>
						<span className={`inline-flex items-center gap-1.5 text-[12.5px] font-semibold ${c.strong}`}>
							<IconCheck size={14} />
							{t("fix.done_on", { day: w.day(marked.happenedOn) })}
						</span>
						<span className={`text-[12px] ${c.quiet}`}>
							{marked.noRate
								? t("fix.no_rate", { day: w.day(MEASUREMENT_CHANGED_ON) })
								: t("fix.ready_on", { day: w.day(marked.readyOn) })}
						</span>
						<button
							type="button"
							disabled={saving}
							onClick={() => run(() => actions.undo(marked.id))}
							className={link}
						>
							{t("fix.undo")}
						</button>
					</>
				) : !fix.change && !picking ? (
					<button type="button" onClick={() => setPicking(true)} className={link}>
						{t("fix.changed_here")}
					</button>
				) : (
					<>
						<button
							type="button"
							disabled={saving}
							onClick={() => run(() => actions.mark(dimension, itemKey, picking ? day : today()))}
							className={`${button} ${c.primary}`}
						>
							<IconCheck size={14} />
							{saving ? t("fix.saving") : fix.change ? t("fix.did_it") : t("fix.save_change")}
						</button>
						{picking ? (
							<span className="inline-flex items-center gap-2">
								<label htmlFor={dateId} className={`text-[12px] ${c.quiet}`}>
									{t("fix.on_day")}
								</label>
								<input
									id={dateId}
									type="date"
									value={day}
									max={today()}
									onChange={(e) => setDay(e.target.value || today())}
									className="min-h-9 rounded-mid border border-black/15 bg-white px-2 text-[12.5px] text-[#1B2421]"
								/>
							</span>
						) : (
							<button type="button" onClick={() => setPicking(true)} className={link}>
								{t("fix.other_day")}
							</button>
						)}
						{!fix.change && (
							<button
								type="button"
								disabled={saving}
								onClick={() => setPicking(false)}
								className={link}
							>
								{t("fix.cancel")}
							</button>
						)}
					</>
				)}
				{(fix.change || marked) && details}
			</div>
			{failed && (
				<p role="alert" className={`mt-2 text-[12px] ${c.error}`}>
					{t("fix.failed")}
				</p>
			)}

			{open && (
				<div className={`mt-3 flex flex-col gap-4 rounded-mid border p-4 sm:flex-row ${c.box}`}>
					{shot && (
						<PhoneShot
							shot={shot}
							moment="now"
							quiet={c.quiet}
							expandable
						/>
					)}
					<div className="min-w-0 flex-1">
						<ol className={`list-decimal space-y-2 pl-4 text-[13.5px] leading-relaxed ${c.text}`}>
							{fix.steps.map((s) => (
								<li key={s}>{s}</li>
							))}
						</ol>
						{fix.copy.length > 0 && (
							<ul className="mt-4 space-y-2">
								{fix.copy.map((item) => (
									<li
										key={item.kind}
										className={`flex items-start justify-between gap-3 rounded-mid border px-3 py-2 ${c.box}`}
									>
										<span className="min-w-0">
											<span className={`block text-[11.5px] ${c.quiet}`}>{t(`fix.label_${item.kind}`)}</span>
											<span
												className={`block whitespace-pre-line break-words text-[13.5px] leading-snug ${c.strong}`}
											>
												{item.text}
											</span>
										</span>
										<button
											type="button"
											onClick={() => {
												navigator.clipboard
													.writeText(item.text)
													.then(() => {
														setCopied(item.kind);
														actions.copied(dimension, item.kind);
													})
													.catch(() => setCopied(null));
											}}
											className={`${link} min-h-9 shrink-0`}
											aria-label={t("fix.copy_aria", { label: t(`fix.label_${item.kind}`) })}
										>
											{copied === item.kind ? t("fix.copied") : t("fix.copy")}
										</button>
									</li>
								))}
							</ul>
						)}
					</div>
				</div>
			)}
		</div>
	);
}

/** What happened, in the reader's terms. Never "because of": the same
 *  weeks may hold a price change or a holiday. */
function outcome(f: MarkedFix, { t, day }: TrafficWords): { text: string; tone: string } {
	const quiet = "text-content-secondary";
	const changed = {
		text: t("did.remeasured", { day: day(MEASUREMENT_CHANGED_ON) }),
		tone: quiet,
	};
	switch (f.result) {
		case null:
			return f.noRate
				? changed
				: { text: t("fix.ready_on", { day: day(f.readyOn) }), tone: quiet };
		case "melhorou":
			return { text: t("did.melhorou"), tone: "text-accent-text" };
		case "piorou":
			return { text: t("did.piorou"), tone: "text-attention" };
		case "igual":
			return { text: t("did.igual"), tone: quiet };
		case "parou":
			return f.verdict === "cortar" || f.verdict === "desligar"
				? { text: t("did.parou_planned"), tone: "text-accent-text" }
				: { text: t("did.parou"), tone: quiet };
		case "continua":
			return { text: t("did.continua"), tone: "text-attention" };
		case "sem_base":
			return { text: t("did.sem_base"), tone: quiet };
		case "medicao_mudou":
			return changed;
	}
}

export function FixResults({ fixes }: { fixes: MarkedFix[] }) {
	const w = useTrafficWords();
	const { t, pct, rich } = w;
	if (fixes.length === 0) return null;
	return (
		<section className="mb-6 rounded-card border border-edge bg-surface-card px-5 py-4">
			<h2 className="flex items-center gap-2 text-[14.5px] font-semibold text-content">
				<IconCompare size={16} />
				{t("did.title")}
			</h2>
			<p className="mt-1 text-[12.5px] leading-relaxed text-content-muted">
				{t("did.intro")}
			</p>
			<ul className="mt-3 divide-y divide-edge">
				{fixes.map((f) => {
					const o = outcome(f, w);
					const did = `did.${f.dimension}_${f.verdict}`;
					const measured =
						f.result === "melhorou" || f.result === "piorou" || f.result === "igual";
					return (
						<li key={f.id} className="py-3.5">
							<p className="break-words text-[13.5px] leading-relaxed text-content">
								{rich(t.has(did) ? did : "did.other", {
									name: f.dimension === "placement" ? placementName(f.key, w) : f.label,
									day: w.day(f.happenedOn),
								})}{" "}
								<span className={o.tone}>{o.text}</span>
							</p>
							{measured && f.beforePct !== null && f.afterPct !== null && (
								<p className="mt-1 text-[12.5px] tabular-nums text-content-muted">
									{rich("did.rates", { before: pct(f.beforePct), after: pct(f.afterPct) })}
									{f.accountBeforePct !== null && f.accountAfterPct !== null && (
										<>
											{" "}
											{t("did.rates_account", {
												before: pct(f.accountBeforePct),
												after: pct(f.accountAfterPct),
											})}
										</>
									)}
								</p>
							)}
							{(f.before || f.after) && (
								<div className="mt-3 flex gap-3">
									{f.before && (
										<PhoneShot
											shot={f.before}
											moment="before"
											quiet="text-content-muted"
											className="w-28"
										/>
									)}
									{f.after && (
										<PhoneShot
											shot={f.after}
											moment="after"
											quiet="text-content-muted"
											className="w-28"
										/>
									)}
								</div>
							)}
						</li>
					);
				})}
			</ul>
		</section>
	);
}
