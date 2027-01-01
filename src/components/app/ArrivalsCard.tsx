import { placementName } from "../../../packages/strategy-plan/sections/traffic-fix-steps";
import CampaignPill from "./CampaignPill";
import { useTrafficWords } from "./traffic-words";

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
	const words = useTrafficWords();
	const { t, n, day, rich } = words;
	const steps = [
		{ label: t("arrivals.clicks"), value: a.clicks },
		{ label: t("arrivals.arrived"), value: a.arrived },
		{ label: t("arrivals.stayed"), value: a.arrived - a.leftAtOnce },
	];
	const widest = Math.max(a.clicks, a.arrived);
	const missing = a.clicks - a.arrived;
	const opened = a.pageViews === null ? null : Math.min(a.pageViews, a.clicks);
	const unmeasured = opened === null ? 0 : Math.max(0, opened - a.arrived);

	return (
		<div className="mb-6 rounded-card border border-edge bg-surface-card px-5 py-4">
			<h2 className="text-[14.5px] font-semibold text-content">
				{t("arrivals.title")}
			</h2>
			<p className="mt-0.5 text-[12.5px] text-content-muted">
				{t("arrivals.period", { since: day(a.since), until: day(a.until) })}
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
				{a.lostPct > 0 ? rich("arrivals.lost", { n: a.lostPct }) : t("arrivals.lost_none")}
				{opened !== null && missing > 0 && unmeasured > 0 && (
					<> {t("arrivals.missing", { missing, unseen: a.clicks - opened, unmeasured })}</>
				)}
			</p>
			{a.lostPct > 0 && (
				<p className="mt-2 text-[12.5px] leading-relaxed text-content-muted">
					{t("arrivals.note")}
				</p>
			)}

			{a.placements.length > 0 && (
				<Worse title={t("arrivals.places_title")}>
					{a.placements.map((p) => (
						<li key={p.name} className="text-[14px] leading-relaxed text-content">
							{rich("arrivals.place", {
								name: placementName(p.name, words),
								n: p.lostPct,
								rest: p.restLostPct,
							})}
						</li>
					))}
					<li className="text-[12.5px] leading-relaxed text-content-muted">
						{t("arrivals.places_note")}
					</li>
				</Worse>
			)}

			{a.campaigns.length > 0 && (
				<Worse title={t("arrivals.campaigns_title")}>
					{a.campaigns.map((c) => (
						<li key={c.name} className="text-[14px] leading-relaxed text-content">
							<CampaignPill name={c.name} label={labelOf(c.name)} />{" "}
							<span>{t("arrivals.campaign", { n: c.lostPct, rest: c.restLostPct })}</span>
						</li>
					))}
					<li className="text-[12.5px] leading-relaxed text-content-muted">
						{t("arrivals.campaigns_note")}
					</li>
				</Worse>
			)}

			{a.unnamed.length > 0 && (
				<Worse title={t("arrivals.unnamed_title")}>
					{a.unnamed.map((name) => (
						<li key={name}>
							<CampaignPill name={name} label={name} />
						</li>
					))}
					<li className="text-[12.5px] leading-relaxed text-content-muted">
						{rich("arrivals.unnamed_note", {
							code: () => (
								<code className="break-all">{"utm_campaign={{campaign.name}}|{{campaign.id}}"}</code>
							),
						})}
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
