// ──────────────────────────────────────────────
// Emails the findings engine used to send on its own.
//
// The product is the Extrato de Tráfego. The engine underneath still
// runs, but its messages were burying the one email that carries a
// decision: in the 30 days before this shipped, two people received
// 62 incident alerts, 41 daily digests and 10 regression alerts
// against 3 traffic alerts.
//
// Covers incident, engine regression, daily digest, monthly value
// caught, and the "recovery confirmed" celebration. Gated in each
// sender rather than by event name in notifyUser, because the weekly
// traffic alert goes out under the same "regression" event and has to
// keep arriving.
//
// Default OFF. OLD_ENGINE_EMAILS_ENABLED=true brings them back, but
// the settings page no longer offers their opt-outs, so restore those
// rows with it.
// ──────────────────────────────────────────────

export function areOldEngineEmailsEnabled(): boolean {
	return process.env.OLD_ENGINE_EMAILS_ENABLED === "true";
}
