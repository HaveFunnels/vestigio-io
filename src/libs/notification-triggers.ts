import { prisma } from "@/libs/prismaDb";
import { notifyOrganization, notifyUser } from "@/libs/notifications";
import { renderSmsFromTemplate, renderEmailFromTemplate, rawHtml } from "@/libs/notification-templates";
import { areOldEngineEmailsEnabled } from "@/libs/old-engine-emails";

// ──────────────────────────────────────────────
// Notification triggers — high-level events that fan out
// to user/org notification preferences via Brevo.
//
// These are called from the inference pipeline + health worker.
// They are deduplicated by `notificationLog` (per event+recipient+window)
// to prevent the same incident firing multiple times within a short window.
// ──────────────────────────────────────────────

interface FindingLike {
	id: string;
	title: string;
	severity: string;
	change_class?: string | null;
	impact?: { midpoint?: number };
	root_cause?: string | null;
	/** Stable cross-cycle identity. `id` is a Finding row id, which is
	 *  re-minted every cycle (see pruneOlderThan) — keying dedupe on it
	 *  made the key unique per cycle, so the same open incident alerted
	 *  daily forever. Callers pass FindingProjection, which carries
	 *  these; optional so the legacy shape still type-checks. */
	inference_key?: string | null;
	surface?: string | null;
}

/**
 * Stable dedupe identity for a finding.
 *
 * Prefers inference_key (+ surface), which survives across cycles.
 * Falls back to the row id only when the projection did not carry one
 * — that reproduces the old per-cycle behaviour rather than silently
 * deduping two different findings together.
 */
function findingIdentity(f: FindingLike): string {
	if (f.inference_key) {
		return f.surface ? `${f.inference_key}@${f.surface}` : f.inference_key;
	}
	return f.id;
}

/** Window during which the same finding event will not re-fire (24h) */
const DEDUPE_WINDOW_MS = 24 * 60 * 60 * 1000;

export { wasRecentlySent };

// ──────────────────────────────────────────────
// Critical finding (incident) trigger
// ──────────────────────────────────────────────

export async function triggerIncidentNotifications(args: {
	userId: string;
	domain: string;
	findings: FindingLike[];
}): Promise<void> {
	if (!areOldEngineEmailsEnabled()) return;
	const critical = args.findings.filter(
		(f) => f.severity === "critical" || f.change_class === "new_issue",
	);
	if (critical.length === 0) return;

	// Resolve org + user locale (most users have a single membership)
	const membership = await prisma.membership.findFirst({
		where: { userId: args.userId, organization: { status: "active" } },
		select: { organizationId: true },
	});
	if (!membership) return;

	const userLocale = await getUserLocale(args.userId);

	// Pick the most impactful one to headline (avoid spam — single notification per cycle)
	const headline = critical.sort(
		(a, b) => (b.impact?.midpoint || 0) - (a.impact?.midpoint || 0),
	)[0];

	const dedupeKey = `incident:${findingIdentity(headline)}`;
	if (await wasRecentlySent(dedupeKey, args.userId)) return;

	const vars = {
		count: String(critical.length),
		domain: args.domain,
		headline: headline.title,
		// Plain-text suffix — em-dash + root cause, no HTML tags. The
		// template renderer now escapes interpolated values, so passing
		// the raw string is the safe choice. Em-dash is unicode-safe in
		// the HTML body (renders as-is in UTF-8).
		rootCauseSuffix: headline.root_cause ? ` — ${headline.root_cause}` : "",
	};

	const email = renderEmailFromTemplate("incident", vars, getBaseUrl(), userLocale)!;
	const smsText = renderSmsFromTemplate("incident", vars, userLocale)!;

	await notifyOrganization(membership.organizationId, {
		event: "incident",
		subject: email.subject,
		bodyHtml: email.html,
		bodyText: smsText,
		tag: dedupeKey,
		// Meta WhatsApp template params for "vestigio_incident":
		// {{1}} = domain, {{2}} = headline, {{3}} = root_cause_summary
		whatsappBodyParams: [
			args.domain,
			truncate(headline.title, 60),
			truncate(headline.root_cause || `${critical.length} issue${critical.length > 1 ? "s" : ""} detected`, 120),
		],
	});
}

// ──────────────────────────────────────────────
// Regression trigger (cycle-over-cycle)
// ──────────────────────────────────────────────

export async function triggerRegressionNotifications(args: {
	userId: string;
	domain: string;
	regressions: FindingLike[];
}): Promise<void> {
	if (!areOldEngineEmailsEnabled()) return;
	if (args.regressions.length === 0) return;

	const membership = await prisma.membership.findFirst({
		where: { userId: args.userId, organization: { status: "active" } },
		select: { organizationId: true },
	});
	if (!membership) return;

	const userLocale = await getUserLocale(args.userId);

	const headline = args.regressions.sort(
		(a, b) => (b.impact?.midpoint || 0) - (a.impact?.midpoint || 0),
	)[0];

	const dedupeKey = `regression:${findingIdentity(headline)}`;
	if (await wasRecentlySent(dedupeKey, args.userId)) return;

	const vars = {
		count: String(args.regressions.length),
		domain: args.domain,
		headline: headline.title,
		// HTML fragment: <br/> tags + escaped root-cause text. The escape
		// here protects the inner value; rawHtml() marks the whole thing
		// as deliberate markup so the renderer doesn't escape the <br/>.
		rootCauseSuffix: headline.root_cause
			? rawHtml(`<br/><br/>${escapeHtml(headline.root_cause)}`)
			: "",
	};

	const email = renderEmailFromTemplate("regression", vars, getBaseUrl(), userLocale)!;
	const smsText = renderSmsFromTemplate("regression", vars, userLocale)!;

	await notifyOrganization(membership.organizationId, {
		event: "regression",
		subject: email.subject,
		bodyHtml: email.html,
		bodyText: smsText,
		tag: dedupeKey,
		// Meta WhatsApp template params for "vestigio_regression":
		// {{1}} = domain, {{2}} = headline, {{3}} = count
		whatsappBodyParams: [
			args.domain,
			truncate(headline.title, 60),
			String(args.regressions.length),
		],
	});
}

// ──────────────────────────────────────────────
// Page down trigger
//
// Reserved for when customer-facing surface monitoring ships
// (Wire 6 — Surface drift / SurfaceVitality). Today no production
// code path calls this. Internal platform uptime is handled by
// Railway's healthcheck and dashboard; Vestigio doesn't maintain
// a duplicate signal.
// ──────────────────────────────────────────────

export async function triggerPageDownNotification(args: {
	organizationId: string;
	pageUrl: string;
	statusCode?: number;
	errorMessage?: string;
}): Promise<void> {
	const dedupeKey = `page_down:${args.organizationId}:${args.pageUrl}`;
	if (await wasRecentlySent(dedupeKey)) return;

	const vars = {
		pageUrl: args.pageUrl,
		statusSuffix: args.statusCode ? ` (HTTP ${args.statusCode})` : "",
		// HTML fragments with <br/> + <strong>. Status code is a number
		// (safe in template literal); error message gets HTML-escaped
		// inside the rawHtml() wrapper to protect against an upstream
		// fetch error containing markup characters.
		statusDetail: args.statusCode
			? rawHtml(`<br/><br/>HTTP status: <strong>${args.statusCode}</strong>`)
			: "",
		errorDetail: args.errorMessage
			? rawHtml(`<br/><br/>${escapeHtml(args.errorMessage)}`)
			: "",
	};

	const email = renderEmailFromTemplate("page_down", vars, getBaseUrl())!;
	const smsText = renderSmsFromTemplate("page_down", vars)!;

	await notifyOrganization(args.organizationId, {
		event: "page_down",
		subject: email.subject,
		bodyHtml: email.html,
		bodyText: smsText,
		tag: dedupeKey,
		// Meta WhatsApp template params for "vestigio_page_down":
		// {{1}} = page_url, {{2}} = status_code
		whatsappBodyParams: [
			truncate(args.pageUrl, 80),
			args.statusCode ? String(args.statusCode) : "unknown",
		],
	});
}

// ──────────────────────────────────────────────
// Magic link / password reset / support reply (transactional, always fired)
// ──────────────────────────────────────────────

export async function sendMagicLink(email: string, link: string): Promise<void> {
	const vars = { link };
	const rendered = renderEmailFromTemplate("magic_link", vars, getBaseUrl())!;
	const smsText = renderSmsFromTemplate("magic_link", vars)!;

	const { notifyDirect } = await import("@/libs/notifications");
	await notifyDirect({
		event: "magic_link",
		to: { email },
		subject: rendered.subject,
		bodyHtml: rendered.html,
		bodyText: smsText,
		tag: "magic_link",
	});
}

/**
 * Post-purchase activation email for /lp buyers. Sent once per lead
 * conversion — does NOT deliver a magic link. The link lands the user
 * on /activate/:token where they pick Google, GitHub, or a password.
 *
 * Kept separate from sendMagicLink because:
 *   1. Wording is different ("your audit is ready" vs. "sign in")
 *   2. TTL is 24h here, 10min for magic links
 *   3. We NEVER want /lp buyers to receive an autologin link — the
 *      activation token is the authority, but it must be consumed
 *      through a deliberate auth-method choice, not a one-click
 *      signin that bypasses password/OAuth setup entirely.
 */
export async function sendActivationEmail(
	email: string,
	token: string,
	domain: string,
): Promise<void> {
	const base =
		process.env.NEXTAUTH_URL ||
		process.env.NEXT_PUBLIC_APP_URL ||
		"https://app.vestigio.io";
	const link = `${base}/activate/${encodeURIComponent(token)}`;
	const vars = { domain: domain.replace(/[<>&"']/g, ""), link };

	const rendered = renderEmailFromTemplate("activation_link", vars, getBaseUrl())!;
	const smsText = renderSmsFromTemplate("activation_link", vars)!;

	const { notifyDirect } = await import("@/libs/notifications");
	const result = await notifyDirect({
		event: "activation_link",
		to: { email },
		subject: rendered.subject,
		bodyHtml: rendered.html,
		bodyText: smsText,
		tag: "activation_link",
	});

	// THROW on a failed send. notifyDirect reports delivery in its return
	// value and never throws — a missing BREVO_API_KEY or a rejected API
	// call both come back as { sent: false }. Discarding that result let
	// promote-lead log "activation email sent" on top of a send that
	// never happened, leaving a paying customer with an account, a null
	// password, and no link. Brevo rejected 107/107 sends for 33 days on
	// an IP allowlist and nothing surfaced it.
	//
	// This email is the ONLY entry point to the account on the Paddle
	// funnel, so a silent failure here is indistinguishable from fraud
	// from the customer's side. Callers must handle the throw.
	if (!result.email.sent) {
		throw new Error(
			`activation email was not delivered to ${email}: ${result.email.error ?? "unknown provider error"}`,
		);
	}
}

/**
 * Post-paywall activation email — sent once when the MP webhook
 * materializes the user's org+membership after an approved payment
 * (Pix or card). Idempotent via tag paywall_activated:{userId}:{date}
 * so a duplicate webhook delivery on the same day doesn't double-send.
 *
 * `auditDomain` is optional — when the lead came through /audit the
 * email mentions that the Analysis is now attached to the account.
 * When absent (Path A — pricing → signup → paywall) the audit clause
 * is empty so the email reads as a clean welcome.
 */
export async function sendPaywallActivatedEmail(args: {
	email: string;
	name: string;
	userId: string;
	cycle: "monthly" | "annually";
	auditDomain?: string | null;
	locale?: string | null;
}): Promise<void> {
	const cycleLabel = args.cycle === "annually" ? "anual" : "mensal";
	const auditClause = args.auditDomain
		? `Sua Análise de <strong>${args.auditDomain.replace(/[<>&"']/g, "")}</strong> já foi atribuída à conta.<br/><br/>`
		: "";
	const vars = {
		name: args.name || "",
		cycleLabel,
		auditClause,
	};

	const rendered = renderEmailFromTemplate(
		"paywall_activated",
		vars,
		getBaseUrl(),
		args.locale,
	);
	const smsText = renderSmsFromTemplate(
		"paywall_activated",
		vars,
		args.locale,
	);
	if (!rendered || !smsText) return;

	const dayTag = new Date().toISOString().slice(0, 10); // YYYY-MM-DD
	const { notifyDirect } = await import("@/libs/notifications");
	await notifyDirect({
		event: "paywall_activated",
		to: { email: args.email },
		subject: rendered.subject,
		bodyHtml: rendered.html,
		bodyText: smsText,
		tag: `paywall_activated:${args.userId}:${dayTag}`,
	});
}

// ──────────────────────────────────────────────
// Gap 7: New workspace notification — sent to existing users
// when a new org is silently attached to their account via
// lead promotion (email collision with existing account).
// ──────────────────────────────────────────────

export async function sendNewWorkspaceNotification(
	email: string,
	domain: string,
	orgName: string,
): Promise<void> {
	const base =
		process.env.NEXTAUTH_URL ||
		process.env.NEXT_PUBLIC_APP_URL ||
		"https://app.vestigio.io";
	const link = `${base}/app`;

	const subject = `Novo workspace adicionado: ${domain}`;
	const bodyHtml = `
		<p>Um novo workspace foi adicionado à sua conta Vestigio:</p>
		<p><strong>${orgName}</strong> (${domain})</p>
		<p>A primeira auditoria completa já está rodando. Acesse para ver os resultados:</p>
		<p><a href="${link}">${link}</a></p>
	`;
	const bodyText = `Novo workspace "${orgName}" (${domain}) adicionado. Acesse: ${link}`;

	const { notifyDirect } = await import("@/libs/notifications");
	await notifyDirect({
		event: "activation_link" as any, // Gap 7: reuse existing event type — the notification system routes by tag, not event
		to: { email },
		subject,
		bodyHtml,
		bodyText,
		tag: "new_workspace",
	});
}

// ──────────────────────────────────────────────
// Mini-audit completion email — sent to the lead's email
// when audit_complete fires. Includes findings summary
// with severity + impact, and a CTA to the result page.
// ──────────────────────────────────────────────

interface MiniAuditFinding {
	title: string;
	severity: string;
	impact?: { min_brl_cents: number; max_brl_cents: number } | null;
}

const SEVERITY_LABELS: Record<string, string> = {
	critical: "Crítico",
	high: "Alto",
	medium: "Médio",
	low: "Baixo",
};

const SEVERITY_COLORS: Record<string, string> = {
	critical: "#f87171",
	high: "#fbbf24",
	medium: "#facc15",
	low: "#a1a1aa",
};

function formatBRLCents(cents: number): string {
	return `R$ ${Math.round(cents / 100).toLocaleString("pt-BR")}`;
}

function buildFindingsHtml(
	domain: string,
	findings: MiniAuditFinding[],
	totalImpactMin: number,
	totalImpactMax: number,
	hiddenCount: number,
): string {
	const rows = findings
		.filter((f) => f.severity !== "positive")
		.map((f) => {
			const color = SEVERITY_COLORS[f.severity] || "#a1a1aa";
			const label = SEVERITY_LABELS[f.severity] || f.severity;
			const impact = f.impact
				? `<span style="color:#f87171;font-family:monospace;font-size:12px;">↓ ${formatBRLCents(f.impact.min_brl_cents)}–${formatBRLCents(f.impact.max_brl_cents)}/mês</span>`
				: "";
			return `<tr>
				<td style="padding:8px 12px;border-bottom:1px solid #27272a;">
					<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${color};margin-right:8px;vertical-align:middle;"></span>
					<span style="font-size:11px;font-weight:600;text-transform:uppercase;color:${color};letter-spacing:0.5px;">${escapeHtml(label)}</span>
				</td>
				<td style="padding:8px 12px;border-bottom:1px solid #27272a;font-size:14px;color:#e4e4e7;">${escapeHtml(f.title)}</td>
				<td style="padding:8px 12px;border-bottom:1px solid #27272a;text-align:right;">${impact}</td>
			</tr>`;
		})
		.join("");

	return `<p style="margin:0 0 8px 0;font-size:15px;color:#d4d4d8;">
		Encontramos <strong style="color:#f87171;">${findings.filter((f) => f.severity !== "positive").length} vazamentos</strong> em
		<strong>${escapeHtml(domain)}</strong> custando entre
		<strong style="color:#f87171;">${formatBRLCents(totalImpactMin)}</strong> e
		<strong style="color:#f87171;">${formatBRLCents(totalImpactMax)}</strong> por mês.
	</p>
	<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:16px 0;background:#0f0f17;border:1px solid #27272a;border-radius:8px;overflow:hidden;">
		${rows}
	</table>
	${hiddenCount > 0 ? `<p style="margin:0 0 8px 0;font-size:13px;color:#71717a;">+ ${hiddenCount} findings adicionais bloqueados no diagnóstico gratuito.</p>` : ""}`;
}

export async function sendMiniAuditEmail(args: {
	email: string;
	domain: string;
	leadId: string;
	findings: MiniAuditFinding[];
	hiddenCount: number;
	totalImpactMin: number;
	totalImpactMax: number;
}): Promise<void> {
	const baseUrl = getBaseUrl();
	const resultUrl = `${baseUrl}/audit/result/${args.leadId}`;
	const negativeCount = args.findings.filter((f) => f.severity !== "positive").length;

	const findingsHtml = buildFindingsHtml(
		args.domain,
		args.findings,
		args.totalImpactMin,
		args.totalImpactMax,
		args.hiddenCount,
	);

	const vars = {
		domain: args.domain.replace(/[<>&"']/g, ""),
		count: String(negativeCount),
		impact: `${formatBRLCents(args.totalImpactMin)}–${formatBRLCents(args.totalImpactMax)}`,
		resultUrl,
		// Pre-built HTML table with severity rows + impact totals. The
		// individual values (label, title, domain) are HTML-escaped
		// inside buildFindingsHtml() so the rawHtml() wrapper only marks
		// the surrounding markup as deliberate.
		findingsHtml: rawHtml(findingsHtml),
	};

	const rendered = renderEmailFromTemplate("mini_audit_complete", vars, baseUrl)!;
	const smsText = renderSmsFromTemplate("mini_audit_complete", vars)!;

	const { notifyDirect } = await import("@/libs/notifications");
	await notifyDirect({
		event: "mini_audit_complete",
		to: { email: args.email },
		subject: rendered.subject,
		bodyHtml: rendered.html,
		bodyText: smsText,
		tag: `mini_audit:${args.leadId}`,
	});
}

/**
 * Wave 22.8 #10 Move 2 — followup email 24h post mini-audit.
 *
 * Disparado pelo cron `lead-followup-24h` em instrumentation-node.ts
 * para leads que terminaram audit_complete > 24h atras, nao
 * converteram, e nao receberam o followup ainda.
 *
 * O resultUrl tem leadId como query param para que /audit/result o
 * abra normalmente (já é a rota standard). O signup CTA dentro da
 * pagina ja carrega o leadId pro localStorage, que aciona o pre-fill
 * de email no /auth/signup (shipped em commit de3d757a).
 */
export async function sendMiniAuditFollowupEmail(args: {
	email: string;
	domain: string;
	leadId: string;
	visibleCount: number;
	hiddenCount: number;
	totalImpactMin: number;
	totalImpactMax: number;
	locale?: string;
	// Telemetry attribution. "d1" = 24h cron (default), "d3" = 3-day
	// followup. Appended to resultUrl as ?from=followup&day=d1|d3 so
	// the result page can fire mini_audit.followup.clicked with the
	// right day attribution.
	day?: "d1" | "d3";
}): Promise<void> {
	const baseUrl = getBaseUrl();
	const day = args.day ?? "d1";
	const resultUrl = `${baseUrl}/audit/result/${args.leadId}?from=followup&day=${day}`;
	const totalLeaks = args.visibleCount + args.hiddenCount;

	const vars = {
		domain: args.domain.replace(/[<>&"']/g, ""),
		count: String(totalLeaks),
		visibleCount: String(args.visibleCount),
		hiddenCount: String(args.hiddenCount),
		impact: `${formatBRLCents(args.totalImpactMin)}–${formatBRLCents(args.totalImpactMax)}`,
		resultUrl,
	};

	const locale = args.locale && ["pt-BR", "en", "es", "de"].includes(args.locale)
		? args.locale
		: "pt-BR";
	const rendered = renderEmailFromTemplate(
		"mini_audit_followup_24h",
		vars,
		baseUrl,
		locale,
	)!;
	const smsText = renderSmsFromTemplate("mini_audit_followup_24h", vars, locale)!;

	const { notifyDirect } = await import("@/libs/notifications");
	await notifyDirect({
		event: "mini_audit_followup_24h",
		to: { email: args.email },
		subject: rendered.subject,
		bodyHtml: rendered.html,
		bodyText: smsText,
		tag: `mini_audit_followup:${args.leadId}`,
	});
}

// ──────────────────────────────────────────────
// Wave 22.8 reta-final — pre-expiry warning (D+10) trigger.
//
// Disparado pelo cron lead-pre-expiry-d10 em instrumentation-node.ts
// quando um lead recebeu o followup 24h, nao converteu, e esta a
// ~4 dias do TTL de 14 dias (= D+10 a D+11 de createdAt).
//
// Diferenca para sendMiniAuditFollowupEmail:
//   - usa template mini_audit_pre_expiry (copy de scarcity real)
//   - CTA url carrega ?day=d10 para attribution
//   - tag = mini_audit_pre_expiry:{leadId} (unique-ish por lead)
// ──────────────────────────────────────────────
export async function sendMiniAuditPreExpiryEmail(args: {
	email: string;
	domain: string;
	leadId: string;
	visibleCount: number;
	hiddenCount: number;
	totalImpactMin: number;
	totalImpactMax: number;
	locale?: string;
}): Promise<void> {
	const baseUrl = getBaseUrl();
	const resultUrl = `${baseUrl}/audit/result/${args.leadId}?from=followup&day=d10`;
	const totalLeaks = args.visibleCount + args.hiddenCount;

	const vars = {
		domain: args.domain.replace(/[<>&"']/g, ""),
		count: String(totalLeaks),
		visibleCount: String(args.visibleCount),
		hiddenCount: String(args.hiddenCount),
		impact: `${formatBRLCents(args.totalImpactMin)}–${formatBRLCents(args.totalImpactMax)}`,
		resultUrl,
	};

	const locale = args.locale && ["pt-BR", "en", "es", "de"].includes(args.locale)
		? args.locale
		: "pt-BR";
	const rendered = renderEmailFromTemplate(
		"mini_audit_pre_expiry",
		vars,
		baseUrl,
		locale,
	)!;
	const smsText = renderSmsFromTemplate("mini_audit_pre_expiry", vars, locale)!;

	const { notifyDirect } = await import("@/libs/notifications");
	await notifyDirect({
		event: "mini_audit_pre_expiry",
		to: { email: args.email },
		subject: rendered.subject,
		bodyHtml: rendered.html,
		bodyText: smsText,
		tag: `mini_audit_pre_expiry:${args.leadId}`,
	});
}

export async function sendPasswordResetEmail(userId: string, _email: string, link: string): Promise<void> {
	const userLocale = await getUserLocale(userId);
	const vars = { link };
	const rendered = renderEmailFromTemplate("password_reset", vars, getBaseUrl(), userLocale)!;
	const smsText = renderSmsFromTemplate("password_reset", vars, userLocale)!;

	await notifyUser({
		userId,
		event: "password_reset",
		subject: rendered.subject,
		bodyHtml: rendered.html,
		bodyText: smsText,
		tag: "password_reset",
	});
}

// ──────────────────────────────────────────────
// Wave 22.6 Step 7 — Strategy Plan ready email
// ──────────────────────────────────────────────

import { resolveLocale, monthLabel as renderMonthLabel } from "../../packages/strategy-plan/i18n";
import type { SupportedLocale } from "../../packages/strategy-plan/i18n";

interface FirstPlanCopy {
	first: string;
	recurring: string;
	firstSubject: string;
}

const FIRST_PLAN_LINE: Record<SupportedLocale, FirstPlanCopy> = {
	"pt-BR": {
		first:
			"Sua primeira análise terminou e seu primeiro <strong>Plano de Estratégia</strong> está pronto para <strong>{domain}</strong>.",
		recurring:
			"O Plano de <strong>{monthLabel}</strong> para <strong>{domain}</strong> foi gerado e está disponível.",
		firstSubject: "Sua primeira análise terminou. Plano de Estratégia pronto.",
	},
	en: {
		first:
			"Your first audit completed and your first <strong>Strategy Plan</strong> is ready for <strong>{domain}</strong>.",
		recurring:
			"The <strong>{monthLabel}</strong> Plan for <strong>{domain}</strong> has been generated and is available.",
		firstSubject: "Your first audit completed. Strategy Plan ready.",
	},
	es: {
		first:
			"Tu primera auditoría terminó y tu primer <strong>Plan de Estrategia</strong> está listo para <strong>{domain}</strong>.",
		recurring:
			"El Plan de <strong>{monthLabel}</strong> para <strong>{domain}</strong> ha sido generado y está disponible.",
		firstSubject: "Tu primera auditoría terminó. Plan de Estrategia listo.",
	},
	de: {
		first:
			"Deine erste Analyse ist abgeschlossen und dein erster <strong>Strategieplan</strong> ist bereit für <strong>{domain}</strong>.",
		recurring:
			"Der Plan für <strong>{monthLabel}</strong> für <strong>{domain}</strong> wurde erstellt und ist verfügbar.",
		firstSubject: "Deine erste Analyse ist fertig. Strategieplan bereit.",
	},
};

/**
 * Fire the Monthly Strategy Plan ready email. Idempotent via tag
 * `strategy-plan:{envId}:{YYYYMM}`. Picks the right narrative
 * (first-plan vs recurring) based on `isFirstPlan`.
 */
export async function triggerStrategyPlanReadyEmail(args: {
	userId: string;
	environmentId: string;
	domain: string;
	month: string; // YYYY-MM
	heroMetrics: {
		retainedMid: number;
		capturedMid: number;
		criticalCount: number;
	};
	isFirstPlan: boolean;
}): Promise<void> {
	const userLocale = (await getUserLocale(args.userId)) ?? "pt-BR";
	const locale = resolveLocale(userLocale);
	// Tag matches strategy-plan:{envId}:{YYYYMM} so wasRecentlySent
	// hits the new NotificationLog.tag column (see Wave 22.6 migration
	// notification_log_tag) for reliable dedup.
	const dedupeKey = `strategy-plan:${args.environmentId}:${args.month.replace("-", "")}`;
	if (await wasRecentlySent(dedupeKey, args.userId)) return;

	const monthLabel = renderMonthLabel(args.month, locale);
	const copy = FIRST_PLAN_LINE[locale];
	const firstLineRaw = args.isFirstPlan ? copy.first : copy.recurring;
	const firstPlanLine = firstLineRaw
		.replace(/\{domain\}/g, args.domain)
		.replace(/\{monthLabel\}/g, monthLabel);

	const fmt = (n: number) =>
		Math.round(n).toLocaleString(locale === "pt-BR" ? "pt-BR" : "en-US");
	const vars = {
		domain: args.domain,
		monthLabel,
		planMonth: args.month,
		retainedAmount: fmt(args.heroMetrics.retainedMid),
		capturedAmount: fmt(args.heroMetrics.capturedMid),
		criticalCount: String(args.heroMetrics.criticalCount),
		firstPlanLine: rawHtml(firstPlanLine),
	};

	const email = renderEmailFromTemplate(
		"strategy_plan_ready",
		vars,
		getBaseUrl(),
		locale,
	);
	if (!email) return;

	// Subject override for the first-plan variant — lives alongside
	// the body copy in FIRST_PLAN_LINE so adding a locale only
	// touches one map entry.
	const subject = args.isFirstPlan ? copy.firstSubject : email.subject;

	const sms = renderSmsFromTemplate("strategy_plan_ready", vars, locale);

	await notifyUser({
		userId: args.userId,
		event: "strategy_plan_ready",
		subject,
		bodyHtml: email.html,
		bodyText: sms ?? email.text,
		tag: dedupeKey,
	});
}

// ──────────────────────────────────────────────
// Onboarding — welcome (fires on env activation)
// ──────────────────────────────────────────────

export async function triggerWelcomeEmail(args: {
	userId: string;
	email: string;
	domain: string;
}): Promise<void> {
	const userLocale = (await getUserLocale(args.userId)) ?? "pt-BR";
	const locale = resolveLocale(userLocale);
	const tag = `welcome:${args.userId}`;
	if (await wasRecentlySent(tag, args.userId)) return;

	const vars = {
		domain: args.domain.replace(/[<>&"']/g, ""),
	};
	const email = renderEmailFromTemplate("welcome", vars, getBaseUrl(), locale);
	const smsText = renderSmsFromTemplate("welcome", vars, locale);
	if (!email) return;

	const { notifyDirect } = await import("@/libs/notifications");
	await notifyDirect({
		event: "welcome",
		to: { email: args.email },
		userId: args.userId,
		subject: email.subject,
		bodyHtml: email.html,
		bodyText: smsText ?? email.subject,
		tag,
	});
}

// ──────────────────────────────────────────────
// Onboarding — activation celebrated (fires when first UserAction
// transitions to in_progress)
// ──────────────────────────────────────────────

export async function triggerActivationCelebratedEmail(args: {
	userId: string;
	actionTitle: string;
	impactMidpoint: number;
	currency: string;
}): Promise<void> {
	const userLocale = (await getUserLocale(args.userId)) ?? "pt-BR";
	const locale = resolveLocale(userLocale);
	const tag = `activation_celebrated:${args.userId}`;
	// Dedupe so a user toggling status pending↔in_progress doesn't
	// retrigger the celebration.
	if (await wasRecentlySent(tag, args.userId)) return;

	const fmt = (n: number) =>
		Math.round(n).toLocaleString(locale === "pt-BR" ? "pt-BR" : "en-US");
	const vars = {
		actionTitle: args.actionTitle.replace(/[<>&"']/g, "").slice(0, 200),
		impactAmount: fmt(args.impactMidpoint),
	};
	const email = renderEmailFromTemplate(
		"activation_celebrated",
		vars,
		getBaseUrl(),
		locale,
	);
	const smsText = renderSmsFromTemplate("activation_celebrated", vars, locale);
	if (!email) return;

	const userRow = await prisma.user
		.findUnique({ where: { id: args.userId }, select: { email: true } })
		.catch(() => null);
	if (!userRow?.email) return;

	const { notifyDirect } = await import("@/libs/notifications");
	await notifyDirect({
		event: "activation_celebrated",
		to: { email: userRow.email },
		userId: args.userId,
		subject: email.subject,
		bodyHtml: email.html,
		bodyText: smsText ?? email.subject,
		tag,
	});
}

// ──────────────────────────────────────────────
// Helpers
// ──────────────────────────────────────────────

/**
 * Has this notification already been ATTEMPTED inside the dedupe
 * window?
 *
 * "Attempted", not "delivered" — and that distinction is the whole
 * point. This used to filter `status: "sent"`, so when the email
 * provider started rejecting every call the dedupe stopped matching
 * and each cron tick re-queued the same alert. A 33-day provider
 * outage turned into 107 duplicate rows: the failure defeated the
 * very mechanism meant to bound it.
 *
 * Counting `failed` as "already attempted" means a provider outage
 * costs the customer one missed notification per window instead of a
 * retry storm. That is the right trade: these are recurring-condition
 * alerts (an incident that is still open re-fires next cycle anyway),
 * not one-shot transactional mail. The one-shot cases — activation
 * links, password resets — do not route through here.
 */
async function wasRecentlySent(
	tag: string,
	userId?: string,
	/** Override for events whose natural cadence is not daily. A weekly
	 *  alert deduped on a 24h window re-fires six more times in the
	 *  same week, which is the failure the whole feature exists to
	 *  avoid. */
	windowMs: number = DEDUPE_WINDOW_MS,
): Promise<boolean> {
	try {
		const cutoff = new Date(Date.now() - windowMs);
		// Both terminal states count. See the note above.
		const attempted = { in: ["sent", "failed"] };
		// First, try the explicit tag column (Wave 22.6 — first-class
		// dedup key). Until the fix in src/libs/notifications.ts this
		// column was NULL on every row the real send path wrote, so this
		// lookup could never match and everything fell through to the
		// legacy subject match below.
		const byTag = await prisma.notificationLog.findFirst({
			where: {
				tag,
				createdAt: { gte: cutoff },
				status: attempted,
				...(userId ? { userId } : {}),
			},
			select: { id: true },
		});
		if (byTag) return true;
		// Legacy fallback — subject-substring match for rows written
		// before tags were persisted.
		const recent = await prisma.notificationLog.findFirst({
			where: {
				event: { startsWith: tag.split(":")[0] },
				subject: { contains: tag.split(":").slice(1).join(":").slice(0, 80) },
				createdAt: { gte: cutoff },
				status: attempted,
				...(userId ? { userId } : {}),
			},
			select: { id: true },
		});
		return !!recent;
	} catch {
		return false; // never block on dedupe failure
	}
}

function getBaseUrl(): string {
	return process.env.NEXT_PUBLIC_APP_URL || process.env.NEXTAUTH_URL || "https://vestigio.io";
}

/** Look up a user's preferred locale for template i18n. Best-effort. */
async function getUserLocale(userId: string): Promise<string | null> {
	try {
		const user = await prisma.user.findUnique({
			where: { id: userId },
			select: { locale: true },
		});
		return user?.locale ?? null;
	} catch {
		return null;
	}
}

function escapeHtml(s: string): string {
	return s
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

/**
 * Meta WhatsApp rejects template params that contain newlines or exceed
 * the template's allowed length. Truncate + collapse whitespace to keep
 * sends from failing with error 131008 (template param mismatch).
 */
function truncate(s: string, max: number): string {
	const clean = s.replace(/\s+/g, " ").trim();
	if (clean.length <= max) return clean;
	return clean.slice(0, max - 1) + "…";
}
