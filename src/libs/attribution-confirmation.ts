// ──────────────────────────────────────────────
// Post-cycle attribution confirmation job
//
// Fires at the end of `apps/audit-runner/run-cycle.ts` after the
// new cycle's findings are persisted and the cycle is marked
// `complete`. Scans the environment's `UserAction` rows where:
//
//   - status = 'done'
//   - verifiedResolvedAt IS NULL
//   - baselineCycleRef !== currentCycleRef  (avoid confirming
//     against the same cycle that captured the baseline — you
//     can't resolve a finding in the cycle where you just marked
//     it as done)
//
// For each candidate, we look up the source finding's
// `inferenceKey` and check whether the newest row of that problem is
// the one a cycle writes on seeing it gone (`status='resolved'`).
//
// Matches are stamped with `verifiedResolvedAt` + the cycle ref
// that did the confirming. A celebration notification is then
// fired so the user learns about the payoff in-product and by
// email.
//
// Errors are non-fatal — this job is best-effort observability +
// retention, not part of the hot path. The cycle completion is
// already committed before we run.
// ──────────────────────────────────────────────

import { prisma } from "./prismaDb";
import { notifyOrganization, renderBrandedEmail } from "./notifications";
import { areOldEngineEmailsEnabled } from "./old-engine-emails";

// Inlined here so we don't have to widen notification-triggers.ts'
// export surface — these are one-liner helpers used in both files.
function getBaseUrl(): string {
	return (
		process.env.NEXT_PUBLIC_APP_URL ||
		process.env.NEXTAUTH_URL ||
		"https://vestigio.io"
	);
}
function escapeHtml(s: string): string {
	return s
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}
function truncate(s: string, max: number): string {
	const clean = s.replace(/\s+/g, " ").trim();
	if (clean.length <= max) return clean;
	return clean.slice(0, max - 1) + "…";
}

export interface AttributionConfirmationInput {
	cycleId: string;
	environmentId: string;
	cycleRef: string;
	organizationId: string;
	domain: string;
}

export interface AttributionConfirmationResult {
	scanned: number;
	confirmed: number;
	errors: number;
}

function centsFromDollars(dollars: number): number {
	return Math.round(dollars * 100);
}

function formatUsd(cents: number): string {
	const dollars = cents / 100;
	return new Intl.NumberFormat("en-US", {
		style: "currency",
		currency: "USD",
		minimumFractionDigits: 0,
		maximumFractionDigits: 0,
	}).format(dollars);
}

export async function runAttributionConfirmation(
	input: AttributionConfirmationInput,
): Promise<AttributionConfirmationResult> {
	const result: AttributionConfirmationResult = {
		scanned: 0,
		confirmed: 0,
		errors: 0,
	};

	// Candidate actions: done, unverified, and not from this same cycle.
	const candidates = await prisma.userAction.findMany({
		where: {
			environmentId: input.environmentId,
			status: "done",
			verifiedResolvedAt: null,
			NOT: { baselineCycleRef: input.cycleRef },
		},
		select: {
			id: true,
			findingId: true,
			baselineImpactMidpoint: true,
			baselineCycleRef: true,
			title: true,
			createdByUserId: true,
		},
	});

	if (candidates.length === 0) return result;
	result.scanned = candidates.length;

	// A fix is confirmed by the row a cycle writes when it looked for the
	// problem and no longer found it. The problem just not being there
	// proves nothing: a short cycle reads a few pages, a single-page
	// recheck reports nothing at all, and a detector can stop claiming
	// what it cannot prove.
	const baselineFindings = await prisma.finding.findMany({
		where: { id: { in: candidates.map((c) => c.findingId) } },
		select: { id: true, inferenceKey: true, createdAt: true },
	});
	const baselineById = new Map(baselineFindings.map((f) => [f.id, f]));

	const laterRows = await prisma.finding.findMany({
		where: {
			environmentId: input.environmentId,
			cycle: { status: "complete" },
			inferenceKey: { in: [...new Set(baselineFindings.map((f) => f.inferenceKey))] },
		},
		orderBy: { createdAt: "desc" },
		distinct: ["inferenceKey"],
		select: { inferenceKey: true, status: true, changeClass: true, createdAt: true },
	});
	const latestByKey = new Map(laterRows.map((f) => [f.inferenceKey, f]));

	const toNotify: Array<{
		userId: string;
		actionId: string;
		title: string;
		recoveredCents: number;
	}> = [];

	for (const candidate of candidates) {
		const baseline = baselineById.get(candidate.findingId);
		const latest = baseline && latestByKey.get(baseline.inferenceKey);
		if (!latest || latest.createdAt <= baseline.createdAt) continue;
		if (latest.status !== "resolved" && latest.changeClass !== "resolved") continue;

		const confirmed = await stampVerified(candidate.id, input.cycleRef);
		if (confirmed) {
			result.confirmed++;
			toNotify.push({
				userId: candidate.createdByUserId,
				actionId: candidate.id,
				title: candidate.title,
				recoveredCents: centsFromDollars(
					candidate.baselineImpactMidpoint ?? 0,
				),
			});
		} else {
			result.errors++;
		}
	}

	// Celebration fan-out. One email per confirmed action — the
	// payoff moment is per-finding, not summarised, so the user
	// gets a concrete "this one fix recovered $X" message. Dedupe
	// happens inside notifyOrganization (via the NotificationLog
	// tag), so replaying the job is idempotent.
	for (const n of toNotify) {
		try {
			await fireCelebration({
				organizationId: input.organizationId,
				domain: input.domain,
				actionId: n.actionId,
				title: n.title,
				recoveredCents: n.recoveredCents,
			});
		} catch (err) {
			console.warn(
				`[attribution-confirmation] notify failed for action ${n.actionId}:`,
				err,
			);
			// Non-fatal — the stamp is already committed, email can
			// be retried by the dispatcher or retried next run.
		}
	}

	return result;
}

async function stampVerified(
	actionId: string,
	cycleRef: string,
): Promise<boolean> {
	try {
		await prisma.userAction.update({
			where: { id: actionId },
			data: {
				verifiedResolvedAt: new Date(),
				verificationCycleRef: cycleRef,
			},
		});
		return true;
	} catch (err) {
		console.warn(
			`[attribution-confirmation] stamp failed for ${actionId}:`,
			err,
		);
		return false;
	}
}

async function fireCelebration(args: {
	organizationId: string;
	domain: string;
	actionId: string;
	title: string;
	recoveredCents: number;
}): Promise<void> {
	// The stamp is already committed; only the email is off.
	if (!areOldEngineEmailsEnabled()) return;

	const subject = `Confirmed: your fix on ${truncate(args.title, 60)} recovered ${formatUsd(args.recoveredCents)}/mo`;
	const intro = `<strong>${escapeHtml(args.title)}</strong> is confirmed resolved on <strong>${escapeHtml(args.domain)}</strong>.<br/><br/>Our latest audit no longer detects this issue — the remediation you marked as done took. Attributed recovery: <strong>${formatUsd(args.recoveredCents)}/month</strong>.`;
	const html = renderBrandedEmail({
		headline: "Recovery confirmed",
		intro,
		ctaLabel: "See it in your dashboard",
		ctaUrl: `${getBaseUrl()}/app`,
		footerNote: `Attribution based on the audit that ran just now.`,
	});

	await notifyOrganization(args.organizationId, {
		event: "verified_resolved",
		subject,
		bodyHtml: html,
		bodyText: subject,
		tag: `verified_resolved:${args.actionId}`,
	});
}
