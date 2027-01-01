"use client";

import type { ReactNode } from "react";
import { IconCheck } from "@/components/app/traffic-icons";
import { useTrafficWords } from "@/components/app/traffic-words";

// ──────────────────────────────────────────────
// Where to keep advertising.
//
// The screen listed ten places to stop and never one to keep, and the
// person reading it left asking whether anywhere was good. This answers
// that first, before anything that has to change.
// ──────────────────────────────────────────────

export interface WorkingItem {
	key: string;
	name: ReactNode;
	/** "219 compras". Null when this account's results are not measured. */
	result: string | null;
	/** "R$ 38 cada". Null when the ad account did not say. */
	cost?: string | null;
	lostPct: number;
	sessions: number;
}

export interface WorkingGroup {
	title: string;
	items: WorkingItem[];
	/** What the group adds up to, under the list. */
	note?: ReactNode;
}

const SHOWN = 3;

export default function WhatWorks({
	lead,
	groups,
	children,
}: {
	lead: ReactNode;
	groups: WorkingGroup[];
	children?: ReactNode;
}) {
	const { t } = useTrafficWords();
	const filled = groups.filter((g) => g.items.length > 0);
	return (
		<section className="mb-6 rounded-card border border-accent/25 bg-accent/5 px-5 py-5">
			<h2 className="flex items-center gap-2 text-[16px] font-semibold text-content">
				<span className="text-accent-text">
					<IconCheck size={16} />
				</span>
				{t("works.title")}
			</h2>
			<p className="mt-1.5 text-[14px] leading-relaxed text-content-secondary">{lead}</p>

			{filled.length > 0 && (
				<div className="mt-4 grid gap-x-8 gap-y-5 lg:grid-cols-[repeat(auto-fit,minmax(0,1fr))]">
					{filled.map((g) => (
						<div key={g.title} className="min-w-0">
							<h3 className="text-[12.5px] font-semibold text-content">{g.title}</h3>
							<ul className="mt-1.5 divide-y divide-accent/15 border-y border-accent/15">
								{g.items.slice(0, SHOWN).map((i) => (
									<li key={i.key} className="py-2.5">
										<div className="break-words text-[13.5px] font-medium text-content">
											{i.name}
										</div>
										<div className="mt-0.5 text-[12.5px] tabular-nums text-content-secondary">
											{i.result && (
												<>
													<strong className="font-semibold text-accent-text">{i.result}</strong>
													{i.cost && `, ${i.cost}`},{" "}
												</>
											)}
											{t("works.lost_line", { n: Math.round(i.lostPct) })}
										</div>
									</li>
								))}
							</ul>
							{g.note && (
								<p className="mt-2 text-[12px] leading-relaxed text-content-muted">{g.note}</p>
							)}
						</div>
					))}
				</div>
			)}
			{children}
		</section>
	);
}
