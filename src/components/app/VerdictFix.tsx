"use client";

import { useId, useState } from "react";
import { IconCheck, IconCompare, IconFix } from "@/components/app/traffic-icons";
import {
	PHONE,
	placementName,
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
	copied: (dimension: DecisionDimension, label: string) => void;
}

function dayMonth(day: string): string {
	const [, m, d] = day.split("-");
	return `${d}/${m}`;
}

function pct(v: number): string {
	return v.toLocaleString("pt-BR", { maximumFractionDigits: 1 });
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
	caption,
	quiet,
	className = "w-40",
	expandable = false,
}: {
	shot: Shot;
	caption: string;
	quiet: string;
	className?: string;
	expandable?: boolean;
}) {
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
					alt={`${caption}, no celular, em ${dayMonth(shot.capturedOn)}`}
					loading="lazy"
					className="absolute inset-x-0 top-0 w-full"
				/>
				{whole && taller && (
					<div
						className="absolute inset-x-0 border-t-2 border-dashed border-[#A8490D]"
						style={{ top: `${fold * 100}%` }}
					>
						<span className="absolute right-1 top-1 rounded-pill bg-[#A8490D] px-1.5 py-0.5 text-[10px] font-semibold text-white">
							a primeira tela acaba aqui
						</span>
					</div>
				)}
			</div>
			<figcaption className={`mt-1.5 text-[11.5px] leading-snug ${quiet}`}>
				{caption}, em {dayMonth(shot.capturedOn)}
				{expandable && taller && (
					<button
						type="button"
						onClick={() => setWhole(!whole)}
						aria-expanded={whole}
						className="mt-0.5 block underline decoration-dotted underline-offset-2"
					>
						{whole ? "ver só a primeira tela" : "ver mais da página"}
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
	const c = TONE[tone];
	const dateId = useId();
	const [open, setOpen] = useState(startOpen);
	const [picking, setPicking] = useState(false);
	const [day, setDay] = useState(today);
	const [saving, setSaving] = useState(false);
	const [failed, setFailed] = useState(false);
	const [copied, setCopied] = useState<string | null>(null);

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
			{open ? "Fechar" : fix.change ? "Como corrigir" : "O que conferir"}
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
							Feito em {dayMonth(marked.happenedOn)}
						</span>
						<span className={`text-[12px] ${c.quiet}`}>
							{marked.noRate
								? `Sem antes e depois: nossa medição mudou em ${dayMonth(MEASUREMENT_CHANGED_ON)}.`
								: `O antes e depois sai em ${dayMonth(marked.readyOn)}.`}
						</span>
						<button
							type="button"
							disabled={saving}
							onClick={() => run(() => actions.undo(marked.id))}
							className={link}
						>
							desfazer
						</button>
					</>
				) : !fix.change && !picking ? (
					<button type="button" onClick={() => setPicking(true)} className={link}>
						mudei algo aqui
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
							{saving ? "Salvando" : fix.change ? "Fiz isso" : "Salvar mudança"}
						</button>
						{picking ? (
							<span className="inline-flex items-center gap-2">
								<label htmlFor={dateId} className={`text-[12px] ${c.quiet}`}>
									no dia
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
								fiz em outro dia
							</button>
						)}
						{!fix.change && (
							<button
								type="button"
								disabled={saving}
								onClick={() => setPicking(false)}
								className={link}
							>
								cancelar
							</button>
						)}
					</>
				)}
				{(fix.change || marked) && details}
			</div>
			{failed && (
				<p role="alert" className={`mt-2 text-[12px] ${c.error}`}>
					Não salvou. Tente de novo.
				</p>
			)}

			{open && (
				<div className={`mt-3 flex flex-col gap-4 rounded-mid border p-4 sm:flex-row ${c.box}`}>
					{shot && (
						<PhoneShot
							shot={shot}
							caption="O que a pessoa vê ao chegar"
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
								{fix.copy.map((t) => (
									<li
										key={t.label}
										className={`flex items-start justify-between gap-3 rounded-mid border px-3 py-2 ${c.box}`}
									>
										<span className="min-w-0">
											<span className={`block text-[11.5px] ${c.quiet}`}>{t.label}</span>
											<span
												className={`block whitespace-pre-line break-words text-[13.5px] leading-snug ${c.strong}`}
											>
												{t.text}
											</span>
										</span>
										<button
											type="button"
											onClick={() => {
												navigator.clipboard
													.writeText(t.text)
													.then(() => {
														setCopied(t.label);
														actions.copied(dimension, t.label);
													})
													.catch(() => setCopied(null));
											}}
											className={`${link} min-h-9 shrink-0`}
											aria-label={`Copiar: ${t.label}`}
										>
											{copied === t.label ? "copiado" : "copiar"}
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

const DID: Record<string, string> = {
	"page:corrigir": "Você corrigiu a página",
	"page:anuncio_errado": "Você trocou os anúncios que caem em",
	"campaign:cortar": "Você desligou a campanha",
	"campaign:corrigir": "Você corrigiu a campanha",
	"campaign:medicao_suspeita": "Você corrigiu a medição da campanha",
	"placement:desligar": "Você parou de anunciar em",
	"placement:conferir": "Você mudou os anúncios em",
};

/** What happened, in the reader's terms. Never "because of": the same
 *  weeks may hold a price change or a holiday. */
function outcome(f: MarkedFix): { text: string; tone: string } {
	const quiet = "text-content-secondary";
	const changed = {
		text: `Nossa medição mudou em ${dayMonth(MEASUREMENT_CHANGED_ON)}, no meio deste período, então o antes e o depois não se comparam.`,
		tone: quiet,
	};
	switch (f.result) {
		case null:
			return f.noRate ? changed : { text: `O antes e depois sai em ${dayMonth(f.readyOn)}.`, tone: quiet };
		case "melhorou":
			return { text: "As visitas perdidas caíram.", tone: "text-accent-text" };
		case "piorou":
			return { text: "As visitas perdidas subiram.", tone: "text-attention" };
		case "igual":
			return { text: "Não mudou mais do que a margem de erro.", tone: quiet };
		case "parou":
			return f.verdict === "cortar" || f.verdict === "desligar"
				? { text: "As visitas pararam de chegar, como era para ser.", tone: "text-accent-text" }
				: { text: "Quase não chegaram mais visitas, então não dá para comparar.", tone: quiet };
		case "continua":
			return {
				text: "Ainda chegam visitas por aqui. Confira se ficou algum anúncio ligado.",
				tone: "text-attention",
			};
		case "sem_base":
			return { text: "Teve poucas visitas para comparar.", tone: quiet };
		case "medicao_mudou":
			return changed;
	}
}

export function FixResults({ fixes }: { fixes: MarkedFix[] }) {
	if (fixes.length === 0) return null;
	return (
		<section className="mb-6 rounded-card border border-edge bg-surface-card px-5 py-4">
			<h2 className="flex items-center gap-2 text-[14.5px] font-semibold text-content">
				<IconCompare size={16} />O que você mudou
			</h2>
			<p className="mt-1 text-[12.5px] leading-relaxed text-content-muted">
				Comparamos os 21 dias antes com os 21 dias depois. Outra coisa pode ter mudado no mesmo
				período, por isso o total dos seus anúncios vai ao lado.
			</p>
			<ul className="mt-3 divide-y divide-edge">
				{fixes.map((f) => {
					const o = outcome(f);
					const measured =
						f.result === "melhorou" || f.result === "piorou" || f.result === "igual";
					return (
						<li key={f.id} className="py-3.5">
							<p className="break-words text-[13.5px] leading-relaxed text-content">
								{DID[`${f.dimension}:${f.verdict}`] ?? "Você mexeu em"}{" "}
								<strong>{f.dimension === "placement" ? placementName(f.key) : f.label}</strong> em {dayMonth(f.happenedOn)}.{" "}
								<span className={o.tone}>{o.text}</span>
							</p>
							{measured && f.beforePct !== null && f.afterPct !== null && (
								<p className="mt-1 text-[12.5px] tabular-nums text-content-muted">
									De {pct(f.beforePct)}% para{" "}
									<strong className="text-content">{pct(f.afterPct)}%</strong> de visitas perdidas.
									{f.accountBeforePct !== null && f.accountAfterPct !== null && (
										<>
											{" "}
											Todos os seus anúncios: de {pct(f.accountBeforePct)}% para {pct(f.accountAfterPct)}%.
										</>
									)}
								</p>
							)}
							{(f.before || f.after) && (
								<div className="mt-3 flex gap-3">
									{f.before && (
										<PhoneShot
											shot={f.before}
											caption="Antes"
											quiet="text-content-muted"
											className="w-28"
										/>
									)}
									{f.after && (
										<PhoneShot
											shot={f.after}
											caption="Depois"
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
