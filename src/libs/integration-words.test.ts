import { describe, expect, it } from "vitest";
import { integrationErrorKey, sourceStatus } from "./integration-words";

describe("integrationErrorKey", () => {
	it.each([
		["access_denied", "denied"],
		["meta_app_not_configured", "unavailable"],
		["nuvemshop_not_configured", "unavailable"],
		["state_session_mismatch", "expired_link"],
		["state:state expired", "expired_link"],
		["missing_code", "expired_link"],
		["insufficient_scope:read_orders_missing", "permission"],
		["no_ad_accounts_accessible", "no_account"],
		["Invalid Shopify access token", "credentials"],
		["Token de acesso Nuvemshop inválido", "credentials"],
		["Invalid Meta Ads access token or account id", "credentials"],
		["invalid_shop_domain", "credentials"],
		["Shopify API request timed out", "no_answer"],
		["Nuvemshop API retornou 502", "no_answer"],
		["Failed to decrypt credentials — re-connect required", "reconnect"],
		["Deauthorized in Meta at 2026-12-30T10:00:00.500Z", "reconnect"],
		["Store uninstalled the app via Shopify Admin", "reconnect"],
		["save_failed", "other"],
		["campaign_insights: unknown", "other"],
	])("%s → %s", (raw, key) => {
		expect(integrationErrorKey(raw)).toBe(key);
	});
});

describe("sourceStatus", () => {
	it("reads what the connection row stores", () => {
		expect(sourceStatus("connected")).toBe("verified");
		expect(sourceStatus("pending")).toBe("configured");
		expect(sourceStatus("error")).toBe("failed");
		expect(sourceStatus("disconnected")).toBe("not_configured");
		expect(sourceStatus("unconfigured")).toBe("not_configured");
		expect(sourceStatus("something new")).toBe("not_configured");
		expect(sourceStatus(null)).toBe("not_configured");
	});
});
