"use client";

import { useId, useState } from "react";
import { correctionsToSave } from "../../../packages/strategy-plan/sections/traffic-product-view";
import type { TrafficStatement } from "../../../packages/strategy-plan/sections/traffic-statement";

// ──────────────────────────────────────────────
// Which page sells which product, corrected by the person who knows.
//
// We guess it from the addresses. Two pages of the same product with
// unrelated addresses come out apart, and only the customer can say so.
// ──────────────────────────────────────────────

type Pages = TrafficStatement["productPages"];

/** Pages that sell nothing. Saved as an empty name. */
const NONE = "";
/** The home page and the categories. One group, and not for renaming. */
const SHOWCASE = "vitrine";
const NEW = "novo";
const MAX_NAME = 60;

interface Draft {
	names: Map<string, string>;
	groupOf: Map<string, string>;
}

function draftOf(pages: Pages): Draft {
	const names = new Map<string, string>();
	const groupOf = new Map<string, string>();
	for (const p of pages) {
		const id = p.kind === "fora" ? NONE : p.kind === "vitrine" ? SHOWCASE : `p:${p.key}`;
		names.set(id, p.kind === "fora" ? "" : p.name);
		groupOf.set(p.path, id);
	}
	return { names, groupOf };
}

const byName = (d: Draft) =>
	new Map([...d.groupOf].map(([path, id]) => [path, (d.names.get(id) ?? "").trim()]));

export default function OrganiseProducts({
	pages,
	corrected,
	isStore,
	label,
	onSaved,
}: {
	pages: Pages;
	/** True when the customer already changed something. */
	corrected: boolean;
	isStore: boolean;
	label: string;
	onSaved: (action: "save" | "reset") => void;
}) {
	const formId = useId();
	const [open, setOpen] = useState(false);
	const [draft, setDraft] = useState<Draft>(() => draftOf(pages));
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const noun = isStore ? "produto" : "serviço";
	const products = [...draft.names.keys()].filter((id) => id !== NONE && id !== SHOWCASE);
	const pagesIn = (id: string) => pages.filter((p) => draft.groupOf.get(p.path) === id);
	const showcase = draft.names.get(SHOWCASE);

	const move = (path: string, to: string) => {
		const names = new Map(draft.names);
		const groupOf = new Map(draft.groupOf);
		let id = to;
		if (to === NEW) {
			id = `n:${path}`;
			names.set(id, "");
		}
		groupOf.set(path, id);
		setDraft({ names, groupOf });
		setError(null);
		if (to === NEW) {
			requestAnimationFrame(() => document.getElementById(`${formId}-${id}`)?.focus());
		}
	};

	const send = async (init: RequestInit, action: "save" | "reset") => {
		setSaving(true);
		setError(null);
		const res = await fetch("/api/traffic-products", init).catch(() => null);
		setSaving(false);
		if (!res?.ok) {
			setError("Não salvou. Tente de novo.");
			return;
		}
		setOpen(false);
		onSaved(action);
	};

	const save = () => {
		const unnamed = products.find((id) => pagesIn(id).length > 0 && !draft.names.get(id)?.trim());
		if (unnamed) {
			setError(`Falta o nome de um ${noun}.`);
			document.getElementById(`${formId}-${unnamed}`)?.focus();
			return;
		}
		const changed = correctionsToSave(byName(draftOf(pages)), byName(draft));
		if (changed.length === 0) {
			setOpen(false);
			return;
		}
		send(
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ pages: changed }),
			},
			"save",
		);
	};

	const link =
		"text-[12.5px] text-content-muted underline decoration-dotted underline-offset-2 hover:text-content disabled:opacity-50";
	const field =
		"min-h-10 rounded-mid border border-edge bg-surface-card px-2.5 text-[13px] text-content focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-current";

	if (!open) {
		return (
			<button
				type="button"
				className={link}
				onClick={() => {
					setDraft(draftOf(pages));
					setError(null);
					setOpen(true);
				}}
			>
				{label}
			</button>
		);
	}

	const list = (id: string) => (
		<ul className="mt-2 space-y-2">
			{pagesIn(id).map((p) => (
				<li key={p.path} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
					<span className="min-w-0 flex-1 basis-56">
						<span className="block break-all font-mono text-[12px] text-content">{p.path}</span>
						<span className="block text-[11.5px] tabular-nums text-content-muted">
							{p.sessions.toLocaleString("pt-BR")} visitas
						</span>
					</span>
					<select
						aria-label={`Onde fica ${p.path}`}
						value={id}
						disabled={saving}
						onChange={(e) => move(p.path, e.target.value)}
						className={`${field} w-full sm:w-60`}
					>
						{products
							.filter((o) => o === id || (pagesIn(o).length > 0 && draft.names.get(o)?.trim()))
							.map((o) => (
								<option key={o} value={o}>
									{draft.names.get(o)?.trim() || "Sem nome ainda"}
								</option>
							))}
						{showcase !== undefined && <option value={SHOWCASE}>{showcase}</option>}
						<option value={NONE}>Não é um {noun}</option>
						<option value={NEW}>Um {noun} novo</option>
					</select>
				</li>
			))}
		</ul>
	);

	return (
		<div className="w-full py-1">
			<h3 className="text-[14px] font-semibold text-content">Organizar {noun}s</h3>
			<p className="mt-1 max-w-[68ch] text-[12.5px] leading-relaxed text-content-muted">
				Separamos pelo endereço das páginas. Se duas páginas são do mesmo {noun}, coloque as duas
				no mesmo lugar. O nome é o que aparece na lista.
			</p>
			<div className="mt-3 divide-y divide-edge border-y border-edge">
				{products
					.filter((id) => pagesIn(id).length > 0)
					.map((id) => (
						<div key={id} className="py-3.5">
							<label htmlFor={`${formId}-${id}`} className="block text-[11.5px] text-content-muted">
								Nome do {noun}
							</label>
							<input
								id={`${formId}-${id}`}
								value={draft.names.get(id) ?? ""}
								maxLength={MAX_NAME}
								disabled={saving}
								onChange={(e) =>
									setDraft({ ...draft, names: new Map(draft.names).set(id, e.target.value) })
								}
								className={`${field} mt-1 w-full font-semibold sm:w-80`}
							/>
							{list(id)}
						</div>
					))}
				{showcase !== undefined && pagesIn(SHOWCASE).length > 0 && (
					<div className="py-3.5">
						<p className="text-[13px] font-semibold text-content">{showcase}</p>
						{list(SHOWCASE)}
					</div>
				)}
				{pagesIn(NONE).length > 0 && (
					<div className="py-3.5">
						<p className="text-[13px] font-semibold text-content">Não são {noun}s</p>
						{list(NONE)}
					</div>
				)}
			</div>
			{error && (
				<p role="alert" className="mt-3 text-[12.5px] text-attention">
					{error}
				</p>
			)}
			<div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
				<button
					type="button"
					disabled={saving}
					onClick={save}
					className="inline-flex min-h-10 items-center rounded-mid bg-[#0A5240] px-4 text-[13px] font-semibold text-white hover:bg-[#073A2D] disabled:opacity-50"
				>
					{saving ? "Salvando" : "Salvar"}
				</button>
				<button type="button" disabled={saving} onClick={() => setOpen(false)} className={link}>
					Cancelar
				</button>
				{corrected && (
					<button
						type="button"
						disabled={saving}
						onClick={() => send({ method: "DELETE" }, "reset")}
						className={link}
					>
						Voltar para as sugestões
					</button>
				)}
			</div>
		</div>
	);
}
