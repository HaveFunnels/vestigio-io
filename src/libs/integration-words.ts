// What the platforms and our own callbacks say when a connection goes
// wrong, and the status a connection row carries, turned into the keys
// the screens have words for (console.data_sources_extra).

export type IntegrationErrorKey =
	| "denied"
	| "unavailable"
	| "expired_link"
	| "permission"
	| "no_account"
	| "credentials"
	| "no_answer"
	| "reconnect"
	| "other";

// Order matters: the first rule that fits wins.
const ERROR_RULES: [RegExp, IntegrationErrorKey][] = [
	[/access_denied|user_denied/i, "denied"],
	[/_not_configured|^GOOGLE_ADS_\w+ not/i, "unavailable"],
	[/insufficient_scope|permission|scope/i, "permission"],
	[/no_ad_accounts|no_(accessible_)?customers?/i, "no_account"],
	[/decrypt|re-?connect|deauthorized|uninstalled|disconnected via|session has expired|invalid_grant/i, "reconnect"],
	[/^state\b|^state_|missing_(code|state)|hmac_invalid|expired code|code has (expired|been used)/i, "expired_link"],
	[/timed? ?out|timeout|aborted|fetch failed|failed to reach|ECONN|ENOTFOUND|\b(HTTP |returned |retornou )?5\d\d\b/i, "no_answer"],
	[/invalid.*(token|credential|account|shop|key)|credencia|inválid|are required|is required|missing_shop|unauthorized|malformed|\b40[134]\b/i, "credentials"],
];

export function integrationErrorKey(raw: string): IntegrationErrorKey {
	return ERROR_RULES.find(([rule]) => rule.test(raw))?.[1] ?? "other";
}

export type SourceStatus =
	| "not_configured"
	| "configured"
	| "verified"
	| "failed"
	| "disconnected"
	| "awaiting_manual_mfa"
	| "expired"
	| "coming_soon"
	| "always_on";

const KNOWN = new Set<string>([
	"configured",
	"verified",
	"failed",
	"awaiting_manual_mfa",
	"expired",
	"coming_soon",
	"always_on",
]);

export function sourceStatus(raw: string | null | undefined): SourceStatus {
	if (raw === "connected") return "verified";
	if (raw === "pending") return "configured";
	if (raw === "error") return "failed";
	// Disconnected on purpose is the same as never connected.
	return raw && KNOWN.has(raw) ? (raw as SourceStatus) : "not_configured";
}
