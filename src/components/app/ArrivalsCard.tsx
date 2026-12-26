import { placementName } from "../../../packages/strategy-plan/sections/traffic-fix-steps";
import CampaignPill from "./CampaignPill";

interface LosesMore {
	name: string;
	clicks: number;
	lostPct: number;
	restLostPct: number;
}

export interface ArrivalsView {
	since: string;
	until: string;
	clicks: number;
	arrived: number;
	lostPct: number;
	leftAtOnce: number;
	pageViews: number | null;
	placements: LosesMore[];
	campaigns: LosesMore[];
	unnamed: string[];
}

const n = (v: number) => v.toLocaleString("pt-BR");
const dayMonth = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

/**
 * From the click Meta counted to the person who stayed to look.
 *
 * Meta's own count of opened pages, when there is one, is what separates
 * "the page did not open" from "it opened and our measurement did not
 * start". Without it the two are said to be mixed, never blamed on the page.
 */
export default function ArrivalsCard({
	arrivals: a,
	labelOf,
}: {
	arrivals: ArrivalsView;
	labelOf: (campaign: string) => string;
}) {
	const steps = [
		{ label: "Cliques que o Meta contou para o site", value: a.clicks },
		{ label: "Visitas que chegaram", value: a.arrived },
		{ label: "Ficaram o bastante para ver algo", value: a.arrived - a.leftAtOnce },
	];
	const widest = Math.max(a.clicks, a.arrived);
	const missing = a.clicks - a.arrived;
	const opened = a.pageViews === null ? null : Math.min(a.pageViews, a.clicks);
	const unmeasured = opened === null ? 0 : Math.max(0, opened - a.arrived);

	return (
		<div className="mb-6 rounded-card border border-edge bg-surface-card px-5 py-4">
			<h2 className="text-[14.5px] font-semibold text-content">
				Do clique no anúncio até a página
			</h2>
			<p className="mt-0.5 text-[12.5px] text-content-muted">
				Anúncios do Meta, de {dayMonth(a.since)} a {dayMonth(a.until)}
			</p>

			<dl className="mt-4 space-y-3">
				{steps.map((s) => (
					<div key={s.label}>
						<div className="flex items-baseline justify-between gap-4">
							<dt className="text-[13.5px] text-content">{s.label}</dt>
							<dd className="text-[15px] font-semibold tabular-nums text-content">{n(s.value)}</dd>
						</div>
						<div className="mt-1.5 h-2 overflow-hidden rounded-pill bg-surface-inset" aria-hidden>
							<div
								className="h-full rounded-pill bg-accent"
								style={{ width: `${(100 * s.value) / widest}%` }}
							/>
						</div>
					</div>
				))}
			</dl>

			<p className="mt-4 text-[15px] leading-relaxed text-content">
				{a.lostPct > 0 ? (
					<>
						De cada 100 cliques, <strong>{a.lostPct}</strong> não viraram visita no seu site.
					</>
				) : (
					<>Praticamente todos os cliques viraram visita no seu site.</>
				)}
				{opened !== null && missing > 0 && unmeasured > 0 && (
					<>
						{" "}
						Dos {n(missing)} que faltam, em {n(a.clicks - opened)} o Meta também não viu a
						página abrir. Nos outros {n(unmeasured)} a página abriu, mas a nossa medição não
						chegou a registrar a visita.
					</>
				)}
			</p>
			{a.lostPct > 0 && (
				<p className="mt-2 text-[12.5px] leading-relaxed text-content-muted">
					Perder uma parte é normal: tem quem toque duas vezes, quem desista enquanto a página
					carrega e quem use um navegador que bloqueia a medição. O que dá para melhorar é a
					velocidade. Abra o seu site pelo celular, sem Wi-Fi, e veja quanto demora.
				</p>
			)}

			{a.placements.length > 0 && (
				<Worse title="Lugares que perdem mais cliques">
					{a.placements.map((p) => (
						<li key={p.name} className="text-[14px] leading-relaxed text-content">
							<strong>{placementName(p.name)}</strong>: {p.lostPct} de cada 100 cliques não
							chegam. Nos outros lugares das mesmas campanhas, são {p.restLostPct}.
						</li>
					))}
					<li className="text-[12.5px] leading-relaxed text-content-muted">
						As campanhas são as mesmas, então a diferença costuma vir do lugar, como toques sem
						querer. Antes de desligar, compare o custo.
					</li>
				</Worse>
			)}

			{a.campaigns.length > 0 && (
				<Worse title="Campanhas que perdem mais cliques">
					{a.campaigns.map((c) => (
						<li key={c.name} className="text-[14px] leading-relaxed text-content">
							<CampaignPill name={c.name} label={labelOf(c.name)} />{" "}
							<span>
								{c.lostPct} de cada 100 cliques não chegam. Nas outras campanhas, são{" "}
								{c.restLostPct}.
							</span>
						</li>
					))}
					<li className="text-[12.5px] leading-relaxed text-content-muted">
						Abra o link do anúncio pelo celular. Ele deve ir direto para a página certa, sem
						passar por outro endereço no caminho.
					</li>
				</Worse>
			)}

			{a.unnamed.length > 0 && (
				<Worse title="Campanhas que não reconhecemos nas visitas">
					{a.unnamed.map((name) => (
						<li key={name}>
							<CampaignPill name={name} label={name} />
						</li>
					))}
					<li className="text-[12.5px] leading-relaxed text-content-muted">
						O Meta viu a página abrir, mas nenhuma visita trouxe o nome ou o número delas. Elas
						ficaram fora desta conta. Confira se o anúncio leva a este site e se os parâmetros de
						URL incluem{" "}
						<code className="break-all">{"utm_campaign={{campaign.name}}|{{campaign.id}}"}</code>.
					</li>
				</Worse>
			)}
		</div>
	);
}

function Worse({ title, children }: { title: string; children: React.ReactNode }) {
	return (
		<div className="mt-4 border-t border-edge pt-3">
			<h3 className="mb-2 text-[13.5px] font-semibold text-content">{title}</h3>
			<ul className="space-y-2">{children}</ul>
		</div>
	);
}
