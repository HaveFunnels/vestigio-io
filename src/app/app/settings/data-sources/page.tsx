"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import PageHeader from "@/components/console/PageHeader";
import { integrationErrorKey, sourceStatus, type SourceStatus } from "@/libs/integration-words";

// ──────────────────────────────────────────────
// Data Sources Settings
//
// Canonical settings surface for all integrations
// and access sources. Card-based, extensible.
//
// Wired to: /api/data-sources/saas
// ──────────────────────────────────────────────

type AuthMethod = "password" | "oauth" | "magic_link" | "unknown";
type MfaMode = "none" | "optional" | "required" | "unknown";

interface SaasFormData {
	loginUrl: string;
	email: string;
	password: string;
	authMethod: AuthMethod;
	mfaMode: MfaMode;
	hasTestAccount: boolean | null;
	hasTrial: boolean | null;
	requiresSeedData: boolean | null;
	activationGoal: string;
	primaryUpgradePath: string;
}

const defaultSaasForm: SaasFormData = {
	loginUrl: "",
	email: "",
	password: "",
	authMethod: "unknown",
	mfaMode: "unknown",
	hasTestAccount: null,
	hasTrial: null,
	requiresSeedData: null,
	activationGoal: "",
	primaryUpgradePath: "",
};

interface SaasPublicView {
	id: string;
	environment_id: string;
	login_url: string;
	email: string | null;
	has_password: boolean;
	auth_method: string;
	mfa_mode: string;
	has_trial: boolean | null;
	requires_seed_data: boolean | null;
	test_account_available: boolean | null;
	activation_goal: string | null;
	primary_upgrade_path: string | null;
	last_verified_at: string | null;
	last_failure_reason: string | null;
	status: string;
}

const STATUS_COLORS: Record<SourceStatus, string> = {
	not_configured: "#71717a",
	configured: "#f59e0b",
	verified: "#22c55e",
	failed: "#ef4444",
	disconnected: "#ef4444",
	awaiting_manual_mfa: "#f59e0b",
	expired: "#f59e0b",
	coming_soon: "#6366f1",
	always_on: "#22c55e",
};

// ── Brand Logos ───────────────────────────────
const SOURCE_LOGOS: Record<string, React.ReactNode> = {
	surface_audit: (
		<svg className="w-5 h-5 text-emerald-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
			<path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-5.197-5.197m0 0A7.5 7.5 0 105.196 5.196a7.5 7.5 0 0010.607 10.607z" />
		</svg>
	),
	saas_access: (
		<svg className="w-5 h-5 text-violet-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
			<path strokeLinecap="round" strokeLinejoin="round" d="M15.75 5.25a3 3 0 013 3m3 0a6 6 0 01-7.029 5.912c-.563-.097-1.159.026-1.563.43L10.5 17.25H8.25v2.25H6v2.25H2.25v-2.818c0-.597.237-1.17.659-1.591l6.499-6.499c.404-.404.527-1 .43-1.563A6 6 0 1121.75 8.25z" />
		</svg>
	),
	pixel: (
		<svg className="w-5 h-5 text-blue-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
			<path strokeLinecap="round" strokeLinejoin="round" d="M17.25 6.75L22.5 12l-5.25 5.25m-10.5 0L1.5 12l5.25-5.25m7.5-3l-4.5 16.5" />
		</svg>
	),
	stripe: <img src="/logos/stripe.svg" alt="Stripe" className="w-full h-full object-cover" />,
	shopify: <img src="/logos/shopify.svg" alt="Shopify" className="w-full h-full object-cover" />,
	nuvemshop: <img src="/logos/nuvemshop.svg" alt="Nuvemshop" className="w-full h-full object-cover" />,
	meta_ads: <img src="/logos/meta.svg" alt="Meta" className="w-full h-full object-cover" />,
	google_ads: <img src="/logos/google-ads.svg" alt="Google Ads" className="w-full h-full object-cover" />,
};

function getEnvironmentId(): string {
	if (typeof window !== "undefined") {
		// Priority: URL param > active_env cookie > fallback
		const params = new URLSearchParams(window.location.search);
		const fromUrl = params.get("env");
		if (fromUrl) return fromUrl;
		const match = document.cookie.match(/(?:^|;\s*)active_env=([^;]*)/);
		if (match?.[1]) return match[1];
	}
	return "default_env";
}

export default function DataSourcesPage() {
	const t = useTranslations("console.data_sources_extra");
	const tc = useTranslations("console.common");
	const format = useFormatter();
	const locale = useLocale();
	// A raw code or a platform's own message, in words the reader can act on.
	const explain = (raw: string) => t(`errors.${integrationErrorKey(raw)}`, { detail: raw });
	const [expandedCard, setExpandedCard] = useState<string | null>(null);
	const [saasForm, setSaasForm] = useState<SaasFormData>(defaultSaasForm);
	const [saasStatus, setSaasStatus] = useState<SourceStatus>("not_configured");
	const [hasPassword, setHasPassword] = useState(false);
	const [lastVerified, setLastVerified] = useState<string | null>(null);
	const [lastFailure, setLastFailure] = useState<string | null>(null);
	// Business-model gate for SaaS-only banners (Setup Required, Verification
	// Failed, Awaiting MFA). null while loading; "ecommerce"|"lead_gen"|
	// "saas"|"hybrid" once /api/organization resolves. Non-SaaS customers
	// previously saw "SaaS Setup Required" warnings even though they have
	// no SaaS surface to authenticate — pure confusion, no signal.
	const [businessModel, setBusinessModel] = useState<string | null>(null);
	const showsSaasBanners = businessModel === "saas" || businessModel === "hybrid";
	const [saving, setSaving] = useState(false);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const environmentId = getEnvironmentId();
	// Demo detection: only match the exact demo envId from DEMO_CONTEXT.
	// "default_env" means cookie not set yet — NOT demo mode.
	const isDemo = environmentId === "env_1";

	const fetchConfig = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			const res = await fetch(`/api/data-sources/saas?environment_id=${environmentId}`);
			if (!res.ok) {
				setError(t("error_load"));
				return;
			}
			const { data } = await res.json() as { data: SaasPublicView | null };
			if (data) {
				setSaasForm({
					loginUrl: data.login_url || "",
					email: data.email || "",
					password: "", // NEVER pre-fill password
					authMethod: (data.auth_method as AuthMethod) || "unknown",
					mfaMode: (data.mfa_mode as MfaMode) || "unknown",
					hasTestAccount: data.test_account_available,
					hasTrial: data.has_trial,
					requiresSeedData: data.requires_seed_data,
					activationGoal: data.activation_goal || "",
					primaryUpgradePath: data.primary_upgrade_path || "",
				});
				setSaasStatus(sourceStatus(data.status));
				setHasPassword(data.has_password);
				setLastVerified(data.last_verified_at);
				setLastFailure(data.last_failure_reason);
			}
		} catch {
			setError(t("error_network"));
		} finally {
			setLoading(false);
		}
	}, [environmentId]);

	// Auto-expand a card when deep-linked via ?expand=<id>. Used by
	// the Workspaces "Fontes de dados" summary so clicking a specific
	// integration card lands the user *on* that card open, instead of
	// dropping them on the index where they have to find and click it
	// a second time.
	useEffect(() => {
		if (typeof window === "undefined") return;
		const params = new URLSearchParams(window.location.search);
		const expand = params.get("expand");
		if (expand) {
			setExpandedCard(expand);
			// Strip the param so back-nav doesn't re-trigger and so the
			// URL after first paint reflects the actual state.
			params.delete("expand");
			const qs = params.toString();
			window.history.replaceState(
				{},
				"",
				window.location.pathname + (qs ? `?${qs}` : ""),
			);
		}
	}, []);

	// What the authorize/callback routes send back in the URL.
	useEffect(() => {
		const params = new URLSearchParams(window.location.search);
		const returns = [
			{ id: "meta_ads", setStatus: setMetaAdsStatus, setLastSync: setMetaAdsLastSync, setFailure: setMetaAdsError },
			{ id: "google_ads", setStatus: setGoogleAdsStatus, setLastSync: setGoogleAdsLastSync, setFailure: setGoogleAdsError },
			{ id: "stripe", setStatus: setStripeStatus, setLastSync: setStripeLastSync, setFailure: setStripeError },
			{ id: "shopify", setStatus: setShopifyStatus, setLastSync: setShopifyLastSync, setFailure: setShopifyError },
			{ id: "nuvemshop", setStatus: setNuvemshopStatus, setLastSync: setNuvemshopLastSync, setFailure: setNuvemshopError },
		];
		let handled = false;
		for (const { id, setStatus, setLastSync, setFailure } of returns) {
			const failure = params.get(`${id}_error`);
			if (failure) {
				setFailure(explain(failure));
			} else if (params.get(`${id}_connected`) || params.get("connected") === id) {
				setStatus("verified");
				setLastSync(new Date().toISOString());
				setFailure(null);
			} else {
				continue;
			}
			// The message lives inside the card, so the card has to be open.
			setExpandedCard(id);
			params.delete(`${id}_error`);
			params.delete(`${id}_connected`);
			params.delete("connected");
			handled = true;
		}
		if (handled) {
			const qs = params.toString();
			window.history.replaceState({}, "", window.location.pathname + (qs ? `?${qs}` : ""));
		}
	}, []);

	useEffect(() => {
		if (isDemo) {
			// Demo user: show mock connected integrations
			setSaasStatus("verified");
			setShopifyStatus("verified");
			setMetaAdsStatus("verified");
			setMetaAdsLastSync(new Date().toISOString());
			setGoogleAdsStatus("verified");
			setGoogleAdsLastSync(new Date().toISOString());
			setBusinessModel("saas"); // demo env shows everything
			setLoading(false);
			return;
		}
		fetchConfig();
		// Fire-and-forget businessModel fetch — the SaaS banners need to know
		// whether to render at all. Silent failure leaves the gate false, which
		// hides the (potentially confusing) banner rather than mis-showing it.
		fetch("/api/organization")
			.then((res) => (res.ok ? res.json() : null))
			.then((body) => {
				if (body?.businessModel) setBusinessModel(body.businessModel);
			})
			.catch(() => { /* leave gate false — hide banner is safer than mis-show */ });
	}, [fetchConfig, isDemo]);

	const required = (...fields: string[]) =>
		t("error_required", { fields: format.list(fields, { type: "conjunction" }) });

	const updateSaas = (field: keyof SaasFormData, value: any) => {
		setSaasForm((prev) => ({ ...prev, [field]: value }));
	};

	const handleSaveSaas = async () => {
		setSaving(true);
		setError(null);
		try {
			const res = await fetch("/api/data-sources/saas", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					environment_id: environmentId,
					login_url: saasForm.loginUrl,
					email: saasForm.email || null,
					password: saasForm.password || null, // only sent if changed
					auth_method: saasForm.authMethod,
					mfa_mode: saasForm.mfaMode,
					has_trial: saasForm.hasTrial,
					requires_seed_data: saasForm.requiresSeedData,
					test_account_available: saasForm.hasTestAccount,
					activation_goal: saasForm.activationGoal || null,
					primary_upgrade_path: saasForm.primaryUpgradePath || null,
				}),
			});

			if (!res.ok) {
				setError(t("error_save"));
				return;
			}

			// Refetch to show persisted state
			await fetchConfig();
		} catch {
			setError(t("error_network"));
		} finally {
			setSaving(false);
		}
	};

	// ── Shopify state ──
	const [shopifyStatus, setShopifyStatus] = useState<SourceStatus>("not_configured");
	const [shopifyStoreUrl, setShopifyStoreUrl] = useState("");
	const [shopifyToken, setShopifyToken] = useState("");
	const [shopifySaving, setShopifySaving] = useState(false);
	const [shopifySyncing, setShopifySyncing] = useState(false);
	const [shopifyLastSync, setShopifyLastSync] = useState<string | null>(null);
	const [shopifyError, setShopifyError] = useState<string | null>(null);

	const handleConnectShopify = async () => {
		if (!shopifyStoreUrl.trim() || !shopifyToken.trim()) {
			setShopifyError(required(t("shopify.store_url"), "Admin API access token"));
			return;
		}
		setShopifySaving(true);
		setShopifyError(null);
		try {
			const res = await fetch("/api/integrations", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					environmentId,
					provider: "shopify",
					config: { store_url: shopifyStoreUrl.trim(), access_token: shopifyToken.trim() },
				}),
			});
			const data = await res.json();
			if (!res.ok || data.status === "error") {
				setShopifyError(data.message ? explain(data.message) : t("error_connect"));
				return;
			}
			setShopifyStatus("configured");
			setShopifyToken("");
			await fetchIntegrations();
		} catch {
			setShopifyError(t("error_network"));
		} finally {
			setShopifySaving(false);
		}
	};

	const handleDisconnectShopify = async () => {
		if (!confirm(t("confirm.shopify"))) return;
		try {
			await fetch("/api/integrations", {
				method: "DELETE",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ environmentId, provider: "shopify" }),
			});
			setShopifyStatus("not_configured");
			setShopifyStoreUrl("");
			setShopifyToken("");
			setShopifyLastSync(null);
			setShopifyError(null);
		} catch { /* silent */ }
	};

	const handleSyncShopify = async () => {
		setShopifySyncing(true);
		setShopifyError(null);
		try {
			const res = await fetch("/api/integrations/sync", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ environmentId, provider: "shopify" }),
			});
			if (res.ok) await fetchIntegrations();
		} catch { /* silent */ }
		finally { setShopifySyncing(false); }
	};

	// ── Nuvemshop state ──
	const [nuvemshopStatus, setNuvemshopStatus] = useState<SourceStatus>("not_configured");
	const [nuvemshopStoreId, setNuvemshopStoreId] = useState("");
	const [nuvemshopToken, setNuvemshopToken] = useState("");
	const [nuvemshopSaving, setNuvemshopSaving] = useState(false);
	const [nuvemshopSyncing, setNuvemshopSyncing] = useState(false);
	const [nuvemshopLastSync, setNuvemshopLastSync] = useState<string | null>(null);
	const [nuvemshopError, setNuvemshopError] = useState<string | null>(null);

	const handleConnectNuvemshop = async () => {
		if (!nuvemshopStoreId.trim() || !nuvemshopToken.trim()) {
			setNuvemshopError(required("Store ID", "Access Token"));
			return;
		}
		setNuvemshopSaving(true);
		setNuvemshopError(null);
		try {
			const res = await fetch("/api/integrations", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					environmentId,
					provider: "nuvemshop",
					config: { store_id: nuvemshopStoreId.trim(), access_token: nuvemshopToken.trim() },
				}),
			});
			const data = await res.json();
			if (!res.ok || data.status === "error") {
				setNuvemshopError(data.message ? explain(data.message) : t("error_connect"));
				return;
			}
			setNuvemshopStatus("configured");
			setNuvemshopToken("");
			await fetchIntegrations();
		} catch {
			setNuvemshopError(t("error_network"));
		} finally {
			setNuvemshopSaving(false);
		}
	};

	const handleDisconnectNuvemshop = async () => {
		if (!confirm(t("confirm.nuvemshop"))) return;
		try {
			await fetch("/api/integrations", {
				method: "DELETE",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ environmentId, provider: "nuvemshop" }),
			});
			setNuvemshopStatus("not_configured");
			setNuvemshopStoreId("");
			setNuvemshopToken("");
			setNuvemshopLastSync(null);
			setNuvemshopError(null);
		} catch { /* silent */ }
	};

	const handleSyncNuvemshop = async () => {
		setNuvemshopSyncing(true);
		setNuvemshopError(null);
		try {
			const res = await fetch("/api/integrations/sync", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ environmentId, provider: "nuvemshop" }),
			});
			if (res.ok) await fetchIntegrations();
		} catch { /* silent */ }
		finally { setNuvemshopSyncing(false); }
	};

	// ── Meta Ads state ──
	const [metaAdsStatus, setMetaAdsStatus] = useState<SourceStatus>("not_configured");
	const [metaAdsAccountId, setMetaAdsAccountId] = useState("");
	const [metaAdsToken, setMetaAdsToken] = useState("");
	const [metaAdsSaving, setMetaAdsSaving] = useState(false);
	const [metaAdsLastSync, setMetaAdsLastSync] = useState<string | null>(null);
	const [metaAdsError, setMetaAdsError] = useState<string | null>(null);
	const [metaAdsAdvanced, setMetaAdsAdvanced] = useState(false);
	const [metaAdsTokenDaysLeft, setMetaAdsTokenDaysLeft] = useState<number | null>(null);
	const [metaAdsTokenType, setMetaAdsTokenType] = useState<string | null>(null);

	const handleConnectMetaAds = async () => {
		if (!metaAdsAccountId.trim() || !metaAdsToken.trim()) {
			setMetaAdsError(required("Ad Account ID", "System User Access Token"));
			return;
		}
		setMetaAdsSaving(true);
		setMetaAdsError(null);
		try {
			const res = await fetch("/api/integrations", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					environmentId,
					provider: "meta_ads",
					config: {
						ad_account_id: metaAdsAccountId.trim(),
						access_token: metaAdsToken.trim(),
					},
				}),
			});
			const data = await res.json();
			if (!res.ok || data.status === "error") {
				setMetaAdsError(data.message ? explain(data.message) : t("error_connect"));
				return;
			}
			setMetaAdsStatus("configured");
			setMetaAdsToken("");
			await fetchIntegrations();
		} catch {
			setMetaAdsError(t("error_network"));
		} finally {
			setMetaAdsSaving(false);
		}
	};

	const handleDisconnectMetaAds = async () => {
		if (!confirm(t("confirm.meta_ads"))) return;
		try {
			await fetch("/api/integrations", {
				method: "DELETE",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ environmentId, provider: "meta_ads" }),
			});
			setMetaAdsStatus("not_configured");
			setMetaAdsAccountId("");
			setMetaAdsToken("");
			setMetaAdsLastSync(null);
			setMetaAdsError(null);
		} catch { /* silent */ }
	};

	// ── Google Ads state ──
	const [googleAdsStatus, setGoogleAdsStatus] = useState<SourceStatus>("not_configured");
	const [googleAdsDeveloperToken, setGoogleAdsDeveloperToken] = useState("");
	const [googleAdsClientId, setGoogleAdsClientId] = useState("");
	const [googleAdsClientSecret, setGoogleAdsClientSecret] = useState("");
	const [googleAdsRefreshToken, setGoogleAdsRefreshToken] = useState("");
	const [googleAdsCustomerId, setGoogleAdsCustomerId] = useState("");
	const [googleAdsLoginCustomerId, setGoogleAdsLoginCustomerId] = useState("");
	const [googleAdsSaving, setGoogleAdsSaving] = useState(false);
	const [googleAdsLastSync, setGoogleAdsLastSync] = useState<string | null>(null);
	const [googleAdsError, setGoogleAdsError] = useState<string | null>(null);
	const [googleAdsAdvanced, setGoogleAdsAdvanced] = useState(false);

	const handleConnectGoogleAds = async () => {
		const missing = [
			["Developer Token", googleAdsDeveloperToken],
			["OAuth Client ID", googleAdsClientId],
			["OAuth Client Secret", googleAdsClientSecret],
			["Refresh Token", googleAdsRefreshToken],
			["Customer ID", googleAdsCustomerId],
		].filter(([, v]) => !String(v).trim());
		if (missing.length > 0) {
			setGoogleAdsError(required(...missing.map(([label]) => label)));
			return;
		}
		setGoogleAdsSaving(true);
		setGoogleAdsError(null);
		try {
			const res = await fetch("/api/integrations", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					environmentId,
					provider: "google_ads",
					config: {
						developer_token: googleAdsDeveloperToken.trim(),
						client_id: googleAdsClientId.trim(),
						client_secret: googleAdsClientSecret.trim(),
						refresh_token: googleAdsRefreshToken.trim(),
						customer_id: googleAdsCustomerId.trim(),
						...(googleAdsLoginCustomerId.trim() && { login_customer_id: googleAdsLoginCustomerId.trim() }),
					},
				}),
			});
			const data = await res.json();
			if (!res.ok || data.status === "error") {
				setGoogleAdsError(data.message ? explain(data.message) : t("error_connect"));
				return;
			}
			setGoogleAdsStatus("configured");
			setGoogleAdsClientSecret("");
			setGoogleAdsRefreshToken("");
			await fetchIntegrations();
		} catch {
			setGoogleAdsError(t("error_network"));
		} finally {
			setGoogleAdsSaving(false);
		}
	};

	const handleDisconnectGoogleAds = async () => {
		if (!confirm(t("confirm.google_ads"))) return;
		try {
			await fetch("/api/integrations", {
				method: "DELETE",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ environmentId, provider: "google_ads" }),
			});
			setGoogleAdsStatus("not_configured");
			setGoogleAdsDeveloperToken("");
			setGoogleAdsClientId("");
			setGoogleAdsClientSecret("");
			setGoogleAdsRefreshToken("");
			setGoogleAdsCustomerId("");
			setGoogleAdsLoginCustomerId("");
			setGoogleAdsLastSync(null);
			setGoogleAdsError(null);
		} catch { /* silent */ }
	};

	// ── Stripe state ──
	const [stripeStatus, setStripeStatus] = useState<SourceStatus>("not_configured");
	const [stripeSyncing, setStripeSyncing] = useState(false);
	const [stripeLastSync, setStripeLastSync] = useState<string | null>(null);
	const [stripeError, setStripeError] = useState<string | null>(null);
	const [stripeSyncMeta, setStripeSyncMeta] = useState<Record<string, any> | null>(null);

	const handleDisconnectStripe = async () => {
		if (!confirm(t("confirm.stripe"))) return;
		try {
			await fetch("/api/integrations", {
				method: "DELETE",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ environmentId, provider: "stripe" }),
			});
			setStripeStatus("not_configured");
			setStripeLastSync(null);
			setStripeError(null);
			setStripeSyncMeta(null);
		} catch { /* silent */ }
	};

	const handleSyncStripe = async () => {
		setStripeSyncing(true);
		setStripeError(null);
		try {
			const res = await fetch("/api/integrations/sync", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ environmentId, provider: "stripe" }),
			});
			if (res.ok) {
				const data = await res.json();
				if (data.summary) setStripeSyncMeta(data.summary);
				await fetchIntegrations();
			}
		} catch { /* silent */ }
		finally { setStripeSyncing(false); }
	};

	// ── Pixel state ──
	const [pixelStatus, setPixelStatus] = useState<SourceStatus>("not_configured");
	const [pixelLastVisit, setPixelLastVisit] = useState<string | null>(null);
	const [pixelCopied, setPixelCopied] = useState(false);
	const pixelSnippet = `<script async src="https://app.vestigio.io/snippet/vestigio.js" data-env="${environmentId}"></script>`;

	const fetchIntegrations = useCallback(async () => {
		try {
			const res = await fetch(`/api/integrations?environment_id=${environmentId}`);
			if (!res.ok) return;
			const { integrations } = await res.json();
			const apply = (
				provider: string,
				setStatus: (s: SourceStatus) => void,
				setLastSync: (d: string | null) => void,
				setFailure: (e: string) => void,
			) => {
				const found = integrations?.find((i: any) => i.provider === provider);
				if (!found) return;
				setStatus(sourceStatus(found.status));
				setLastSync(found.lastSyncedAt);
				// Only ever adds: the page may be showing why the last
				// attempt to connect failed, which the row knows nothing of.
				if (found.syncError) setFailure(explain(found.syncError));
			};
			apply("shopify", setShopifyStatus, setShopifyLastSync, setShopifyError);
			apply("nuvemshop", setNuvemshopStatus, setNuvemshopLastSync, setNuvemshopError);
			apply("stripe", setStripeStatus, setStripeLastSync, setStripeError);
			apply("google_ads", setGoogleAdsStatus, setGoogleAdsLastSync, setGoogleAdsError);
			apply("meta_ads", setMetaAdsStatus, setMetaAdsLastSync, setMetaAdsError);
			const metaAds = integrations?.find((i: any) => i.provider === "meta_ads");
			setMetaAdsTokenType(metaAds?.tokenType ?? null);
			setMetaAdsTokenDaysLeft(
				metaAds?.tokenExpiresAt ? Math.floor((metaAds.tokenExpiresAt - Date.now()) / 86_400_000) : null,
			);
			apply("pixel", setPixelStatus, setPixelLastVisit, () => {});
		} catch { /* silent */ }
	}, [environmentId]);

	useEffect(() => { fetchIntegrations(); }, [fetchIntegrations]);

	const sources: { id: string; title: string; status: SourceStatus; configurable: boolean }[] = [
		{ id: "surface_audit", title: t("sources.surface_audit.title"), status: "always_on", configurable: false },
		{ id: "saas_access", title: t("sources.saas_access.title"), status: saasStatus, configurable: true },
		{ id: "pixel", title: t("sources.pixel.title"), status: pixelStatus, configurable: true },
		{ id: "stripe", title: "Stripe", status: stripeStatus, configurable: true },
		{ id: "shopify", title: "Shopify", status: shopifyStatus, configurable: true },
		{ id: "nuvemshop", title: "Nuvemshop", status: nuvemshopStatus, configurable: true },
		{ id: "meta_ads", title: "Meta Ads", status: metaAdsStatus, configurable: true },
		{ id: "google_ads", title: "Google Ads", status: googleAdsStatus, configurable: true },
	];

	return (
		<div className="p-4 sm:p-6">
			<PageHeader
				title={t("title")}
				tooltip={tc("page_tooltips.data_sources")}
			/>

			{error && (
				<div className="mb-4 rounded-lg border border-red-900 bg-red-950/20 px-3.5 py-2.5 text-[13px] text-red-300">
					{error}
				</div>
			)}

			{/* SaaS Setup Required Banner — only when the org actually has
			    a SaaS surface (ecommerce / lead_gen orgs would see this and
			    think Vestigio is broken). */}
			{showsSaasBanners && saasStatus === "not_configured" && (
				<div className="mb-4 flex items-start gap-3 rounded-10 border border-yellow-800 bg-yellow-950 px-[18px] py-3.5">
					<svg className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
						<path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
					</svg>
					<div>
						<p className="mb-0.5 text-sm font-semibold text-amber-200">{t("banner.setup.title")}</p>
						<p className="text-[13px] text-amber-600">
							{t("banner.setup.text")}
						</p>
					</div>
				</div>
			)}

			{/* Verification Failed Banner */}
			{showsSaasBanners && saasStatus === "failed" && lastFailure && (
				<div className="mb-4 flex items-start gap-3 rounded-10 border border-red-900 bg-red-950/20 px-[18px] py-3.5">
					<svg className="mt-0.5 h-5 w-5 shrink-0 text-red-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
						<path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m9-.75a9 9 0 11-18 0 9 9 0 0118 0zm-9 3.75h.008v.008H12v-.008z" />
					</svg>
					<div>
						<p className="mb-0.5 text-sm font-semibold text-red-300">{t("banner.failed.title")}</p>
						<p className="text-[13px] text-red-600">
							{t("banner.failed.text", { reason: lastFailure })}
						</p>
					</div>
				</div>
			)}

			{/* MFA Awaiting Banner */}
			{showsSaasBanners && saasStatus === "awaiting_manual_mfa" && (
				<div className="mb-4 flex items-start gap-3 rounded-10 border border-yellow-800 bg-yellow-950 px-[18px] py-3.5">
					<svg className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
						<path strokeLinecap="round" strokeLinejoin="round" d="M16.5 10.5V6.75a4.5 4.5 0 10-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 002.25-2.25v-6.75a2.25 2.25 0 00-2.25-2.25H6.75a2.25 2.25 0 00-2.25 2.25v6.75a2.25 2.25 0 002.25 2.25z" />
					</svg>
					<div>
						<p className="mb-0.5 text-sm font-semibold text-amber-200">{t("banner.mfa.title")}</p>
						<p className="text-[13px] text-amber-600">
							{t("banner.mfa.text")}
						</p>
					</div>
				</div>
			)}

			<div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
				{sources.map((source) => (
					<div
						key={source.id}
						className={`rounded-xl border border-edge bg-surface-card overflow-hidden flex flex-col transition-all ${expandedCard === source.id ? "md:col-span-2 lg:col-span-3" : ""}`}
					>
						{/* Card */}
						<div
							className={`flex items-start gap-3.5 p-5 flex-1 ${source.configurable ? "cursor-pointer" : ""}`}
							onClick={() => source.configurable && setExpandedCard(expandedCard === source.id ? null : source.id)}
						>
							<div className={`w-10 h-10 rounded-lg overflow-hidden flex items-center justify-center shrink-0 ${["stripe", "shopify", "nuvemshop", "meta_ads", "google_ads"].includes(source.id) ? "" : "bg-surface-inset"}`}>
								{SOURCE_LOGOS[source.id]}
							</div>
							<div className="flex-1 min-w-0">
								<div className="flex items-center gap-2 mb-1">
									<span className="text-sm font-semibold text-content">{source.title}</span>
									<StatusBadge status={source.status} />
								</div>
								<p className="text-xs text-content-muted leading-relaxed">{t(`sources.${source.id}.description`)}</p>
								{!["verified", "always_on", "coming_soon"].includes(source.status) && (
									<p className="text-indigo-500 text-[11px] mt-1.5">{t("unlocks", { items: t(`sources.${source.id}.unlocks`) })}</p>
								)}
								{source.id === "saas_access" && lastVerified && saasStatus === "verified" && (
									<p className="text-zinc-600 text-[11px] mt-1">{t("last_verified", { date: format.dateTime(new Date(lastVerified), { dateStyle: "medium", timeStyle: "short" }) })}</p>
								)}
								{source.id === "saas_access" && lastFailure && saasStatus === "failed" && (
									<p className="text-red-500 text-[11px] mt-1">{t("failure", { reason: lastFailure })}</p>
								)}
								{source.configurable && (
									<p className="text-xs text-zinc-600 mt-2">
										{expandedCard === source.id ? t("close") : t("configure")} &rarr;
									</p>
								)}
							</div>
						</div>

						{/* Pixel snippet */}
						{source.id === "pixel" && expandedCard === "pixel" && (
							<div style={{ padding: "0 20px 20px", borderTop: "1px solid #27272a" }}>
								<div style={{ paddingTop: 16 }}>
									<Field label={t("pixel.label")} hint={t("pixel.hint", { tag: "</head>" })}>
										<div style={{ display: "flex", gap: 8 }}>
											<code style={{ flex: 1, fontSize: 12, padding: "8px 12px", borderRadius: 6, border: "1px solid #3f3f46", backgroundColor: "#09090b", color: "#a1a1aa", fontFamily: "monospace", wordBreak: "break-all", lineHeight: 1.5 }}>
												{pixelSnippet}
											</code>
											<button
												onClick={() => { navigator.clipboard.writeText(pixelSnippet); setPixelCopied(true); setTimeout(() => setPixelCopied(false), 2000); }}
												style={{ ...buttonStyle, flexShrink: 0, display: "flex", alignItems: "center", gap: 6 }}
											>
												{pixelCopied ? t("pixel.copied") : t("pixel.copy")}
											</button>
										</div>
									</Field>
									{/* Right after copying the code nothing happens for a
									    while, and silence reads as broken: say what comes
									    next, or that visits are already arriving. */}
									{pixelLastVisit ? (
										<p className={`mt-4 text-[12px] ${pixelStatus === "failed" ? "text-amber-300" : "text-emerald-400"}`}>
											{t(pixelStatus === "failed" ? "pixel.silent" : "pixel.receiving", { when: format.relativeTime(new Date(pixelLastVisit), new Date()) })}
										</p>
									) : (
										<div className="mt-4 rounded-lg border border-edge bg-surface-inset/40 p-3.5">
											<div className="mb-1.5 flex items-center gap-2">
												<span className="relative inline-flex h-1.5 w-1.5">
													<span className="absolute inset-0 animate-ping rounded-full bg-amber-400/60" />
													<span className="relative block h-1.5 w-1.5 rounded-full bg-amber-400" />
												</span>
												<span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-amber-300">
													{t("pixel.waiting")}
												</span>
											</div>
											<p className="text-[12px] leading-relaxed text-content-muted">
												{t.rich("pixel.waiting_text", RICH)}
											</p>
										</div>
									)}
								</div>
							</div>
						)}

						{/* Expanded Shopify form */}
						{source.id === "shopify" && expandedCard === "shopify" && (
							<div style={{ padding: "0 20px 20px", borderTop: "1px solid #27272a" }}>
								{shopifyStatus === "configured" || shopifyStatus === "verified" ? (
									<div style={{ paddingTop: 16, display: "flex", flexDirection: "column", gap: 12 }}>
										<div className="flex flex-wrap items-center justify-between gap-3">
											<div>
												<p style={{ color: "#22c55e", fontWeight: 500, fontSize: 13 }}>{t("status.verified")}</p>
												{shopifyLastSync && (
													<SyncTimestamp lastSyncedAt={shopifyLastSync} />
												)}
											</div>
											<div style={{ display: "flex", gap: 8 }}>
												<button onClick={handleSyncShopify} disabled={shopifySyncing} style={{ ...buttonStyle, backgroundColor: "#27272a", color: "#e4e4e7" }}>
													{shopifySyncing ? t("button.syncing") : t("button.sync")}
												</button>
												<button onClick={handleDisconnectShopify} style={{ ...buttonStyle, backgroundColor: "transparent", border: "1px solid #7f1d1d", color: "#f87171" }}>
													{t("button.disconnect")}
												</button>
											</div>
										</div>
										{shopifyError && (
											<div style={{ padding: "8px 12px", borderRadius: 6, border: "1px solid #7f1d1d", backgroundColor: "#450a0a30", color: "#fca5a5", fontSize: 12 }}>
												{shopifyError}
											</div>
										)}
									</div>
								) : (
									<div style={{ paddingTop: 16, display: "flex", flexDirection: "column", gap: 14 }}>
										{/* Inline instructions */}
										<div style={{ padding: "12px 14px", borderRadius: 8, backgroundColor: "#09090b", border: "1px solid #27272a" }}>
											<Steps title={t("shopify.how")} steps={[t.rich("shopify.step1", RICH), t.rich("shopify.step2", RICH), t.rich("shopify.step3", RICH), t.rich("shopify.step4", RICH), t.rich("shopify.step5", RICH)]} />
											<a href="/app/knowledge-base/shopify-integration-setup" style={{ color: "#6366f1", fontSize: 12, marginTop: 8, display: "inline-block", textDecoration: "none" }}>
												{t("guide")} &rarr;
											</a>
										</div>

										<Field label={t("shopify.store_url")} hint={t("shopify.store_url_hint")}>
											<input type="text" value={shopifyStoreUrl} onChange={(e) => setShopifyStoreUrl(e.target.value)} placeholder="mystore.myshopify.com" style={inputStyle} />
										</Field>
										<Field label="Admin API access token" hint={t("starts_with", { prefix: "shpat_" })}>
											<input type="password" value={shopifyToken} onChange={(e) => setShopifyToken(e.target.value)} placeholder="shpat_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx" style={inputStyle} />
										</Field>

										<div style={{ padding: "8px 12px", borderRadius: 6, backgroundColor: "#09090b", border: "1px solid #27272a" }}>
											<p style={{ color: "#71717a", fontSize: 11, lineHeight: 1.5 }}>
												{t.rich("read_only", RICH)}
											</p>
										</div>

										{shopifyError && (
											<div style={{ padding: "8px 12px", borderRadius: 6, border: "1px solid #7f1d1d", backgroundColor: "#450a0a30", color: "#fca5a5", fontSize: 12 }}>
												{shopifyError}
											</div>
										)}

										<button onClick={handleConnectShopify} disabled={shopifySaving} style={buttonStyle}>
											{shopifySaving ? t("button.connecting") : t("button.connect", { name: "Shopify" })}
										</button>
									</div>
								)}
							</div>
						)}

						{/* Expanded Nuvemshop form */}
						{source.id === "nuvemshop" && expandedCard === "nuvemshop" && (
							<div style={{ padding: "0 20px 20px", borderTop: "1px solid #27272a" }}>
								{nuvemshopStatus === "configured" || nuvemshopStatus === "verified" ? (
									<div style={{ paddingTop: 16, display: "flex", flexDirection: "column", gap: 12 }}>
										<div className="flex flex-wrap items-center justify-between gap-3">
											<div>
												<p style={{ color: "#22c55e", fontWeight: 500, fontSize: 13 }}>{t("status.verified")}</p>
												{nuvemshopLastSync && (
													<SyncTimestamp lastSyncedAt={nuvemshopLastSync} />
												)}
											</div>
											<div style={{ display: "flex", gap: 8 }}>
												<button onClick={handleSyncNuvemshop} disabled={nuvemshopSyncing} style={{ ...buttonStyle, backgroundColor: "#27272a", color: "#e4e4e7" }}>
													{nuvemshopSyncing ? t("button.syncing") : t("button.sync")}
												</button>
												<button onClick={handleDisconnectNuvemshop} style={{ ...buttonStyle, backgroundColor: "transparent", border: "1px solid #7f1d1d", color: "#f87171" }}>
													{t("button.disconnect")}
												</button>
											</div>
										</div>
										{nuvemshopError && (
											<div style={{ padding: "8px 12px", borderRadius: 6, border: "1px solid #7f1d1d", backgroundColor: "#450a0a30", color: "#fca5a5", fontSize: 12 }}>
												{nuvemshopError}
											</div>
										)}
									</div>
								) : (
									<div style={{ paddingTop: 16, display: "flex", flexDirection: "column", gap: 14 }}>
										{/* Inline instructions */}
										<div style={{ padding: "12px 14px", borderRadius: 8, backgroundColor: "#09090b", border: "1px solid #27272a" }}>
											<Steps title={t("nuvemshop.how")} steps={[t.rich("nuvemshop.step1", RICH), t.rich("nuvemshop.step2", RICH), t.rich("nuvemshop.step3", RICH), t.rich("nuvemshop.step4", RICH)]} />
											<a href="/app/knowledge-base/nuvemshop-integration-setup" style={{ color: "#6366f1", fontSize: 12, marginTop: 8, display: "inline-block", textDecoration: "none" }}>
												{t("guide")} &rarr;
											</a>
										</div>

										<Field label="Store ID" hint={t("nuvemshop.store_id_hint")}>
											<input type="text" value={nuvemshopStoreId} onChange={(e) => setNuvemshopStoreId(e.target.value)} placeholder="1234567" style={inputStyle} />
										</Field>
										<Field label="Access Token" hint={t("nuvemshop.token_hint")}>
											<input type="password" value={nuvemshopToken} onChange={(e) => setNuvemshopToken(e.target.value)} placeholder="xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx" style={inputStyle} />
										</Field>

										<div style={{ padding: "8px 12px", borderRadius: 6, backgroundColor: "#09090b", border: "1px solid #27272a" }}>
											<p style={{ color: "#71717a", fontSize: 11, lineHeight: 1.5 }}>
												{t.rich("read_only", RICH)}
											</p>
										</div>

										{nuvemshopError && (
											<div style={{ padding: "8px 12px", borderRadius: 6, border: "1px solid #7f1d1d", backgroundColor: "#450a0a30", color: "#fca5a5", fontSize: 12 }}>
												{nuvemshopError}
											</div>
										)}

										<button onClick={handleConnectNuvemshop} disabled={nuvemshopSaving} style={buttonStyle}>
											{nuvemshopSaving ? t("button.connecting") : t("button.connect", { name: "Nuvemshop" })}
										</button>
									</div>
								)}
							</div>
						)}

						{/* Expanded Stripe card */}
						{source.id === "stripe" && expandedCard === "stripe" && (
							<div style={{ padding: "0 20px 20px", borderTop: "1px solid #27272a" }}>
								{stripeStatus === "configured" || stripeStatus === "verified" ? (
									<div style={{ paddingTop: 16, display: "flex", flexDirection: "column", gap: 12 }}>
										<div className="flex flex-wrap items-center justify-between gap-3">
											<div>
												<p style={{ color: "#22c55e", fontWeight: 500, fontSize: 13 }}>{t("status.verified")}</p>
												{stripeLastSync && (
													<SyncTimestamp lastSyncedAt={stripeLastSync} />
												)}
											</div>
											<div style={{ display: "flex", gap: 8 }}>
												<button onClick={handleSyncStripe} disabled={stripeSyncing} style={{ ...buttonStyle, backgroundColor: "#27272a", color: "#e4e4e7" }}>
													{stripeSyncing ? t("button.syncing") : t("button.sync")}
												</button>
												<button onClick={handleDisconnectStripe} style={{ ...buttonStyle, backgroundColor: "transparent", border: "1px solid #7f1d1d", color: "#f87171" }}>
													{t("button.disconnect")}
												</button>
											</div>
										</div>
										{stripeSyncMeta && (
											<div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
												{stripeSyncMeta.mrr != null && (
													<div style={{ padding: "10px 12px", borderRadius: 8, backgroundColor: "#09090b", border: "1px solid #27272a" }}>
														<p style={{ color: "#71717a", fontSize: 11, marginBottom: 2 }}>{t("stripe.mrr")}</p>
														<p style={{ color: "#e4e4e7", fontSize: 15, fontWeight: 600 }}>{new Intl.NumberFormat(locale, { style: "currency", currency: String(stripeSyncMeta.currency || "usd").toUpperCase() }).format(Number(stripeSyncMeta.mrr))}</p>
													</div>
												)}
												{stripeSyncMeta.dispute_rate != null && (
													<div style={{ padding: "10px 12px", borderRadius: 8, backgroundColor: "#09090b", border: "1px solid #27272a" }}>
														<p style={{ color: "#71717a", fontSize: 11, marginBottom: 2 }}>{t("stripe.dispute_rate")}</p>
														<p style={{ color: stripeSyncMeta.dispute_rate > 0.01 ? "#f87171" : "#e4e4e7", fontSize: 15, fontWeight: 600 }}>{format.number(Number(stripeSyncMeta.dispute_rate), { style: "percent", minimumFractionDigits: 2, maximumFractionDigits: 2 })}</p>
													</div>
												)}
												{stripeSyncMeta.charge_count != null && (
													<div style={{ padding: "10px 12px", borderRadius: 8, backgroundColor: "#09090b", border: "1px solid #27272a" }}>
														<p style={{ color: "#71717a", fontSize: 11, marginBottom: 2 }}>{t("stripe.charges")}</p>
														<p style={{ color: "#e4e4e7", fontSize: 15, fontWeight: 600 }}>{format.number(Number(stripeSyncMeta.charge_count))}</p>
													</div>
												)}
											</div>
										)}
										{stripeError && (
											<div style={{ padding: "8px 12px", borderRadius: 6, border: "1px solid #7f1d1d", backgroundColor: "#450a0a30", color: "#fca5a5", fontSize: 12 }}>
												{stripeError}
											</div>
										)}
									</div>
								) : (
									<div style={{ paddingTop: 16, display: "flex", flexDirection: "column", gap: 14 }}>
										<div style={{ padding: "14px 16px", borderRadius: 8, backgroundColor: "#09090b", border: "1px solid #27272a" }}>
											<p style={{ color: "#e4e4e7", fontSize: 13, fontWeight: 500, marginBottom: 6 }}>{t("oauth.title", { name: "Stripe" })}</p>
											<p style={{ color: "#71717a", fontSize: 12, lineHeight: 1.6 }}>
												{t.rich("oauth.stripe", RICH)}
											</p>
										</div>

										{stripeError && (
											<div style={{ padding: "8px 12px", borderRadius: 6, border: "1px solid #7f1d1d", backgroundColor: "#450a0a30", color: "#fca5a5", fontSize: 12 }}>
												{stripeError}
											</div>
										)}

										<a href={`/api/integrations/stripe/authorize?environment_id=${encodeURIComponent(environmentId)}`} style={{ ...buttonStyle, textAlign: "center" as const, textDecoration: "none", backgroundColor: "#635bff", color: "#fff" }}>
											{t("oauth.button", { name: "Stripe" })}
										</a>

										<div style={{ padding: "8px 12px", borderRadius: 6, backgroundColor: "#09090b", border: "1px solid #27272a" }}>
											<p style={{ color: "#71717a", fontSize: 11, lineHeight: 1.5 }}>
												{t.rich("read_only", RICH)}
											</p>
										</div>
									</div>
								)}
							</div>
						)}

						{/* Expanded Meta Ads form */}
						{source.id === "meta_ads" && expandedCard === "meta_ads" && (
							<div style={{ padding: "0 20px 20px", borderTop: "1px solid #27272a" }}>
								{metaAdsStatus === "configured" || metaAdsStatus === "verified" ? (
									<div style={{ paddingTop: 16, display: "flex", flexDirection: "column", gap: 12 }}>
										<div className="flex flex-wrap items-center justify-between gap-3">
											<div>
												<p style={{ color: "#22c55e", fontWeight: 500, fontSize: 13 }}>{t("status.verified")}</p>
												{metaAdsLastSync && (
													<SyncTimestamp lastSyncedAt={metaAdsLastSync} />
												)}
											</div>
											<div style={{ display: "flex", gap: 8 }}>
												<a href={`/api/integrations/meta-ads/authorize?environment_id=${encodeURIComponent(environmentId)}`} style={{ ...buttonStyle, backgroundColor: "#27272a", color: "#e4e4e7", textDecoration: "none", textAlign: "center" as const }}>
													{t("button.reconnect")}
												</a>
												<button onClick={handleDisconnectMetaAds} style={{ ...buttonStyle, backgroundColor: "transparent", border: "1px solid #7f1d1d", color: "#f87171" }}>
													{t("button.disconnect")}
												</button>
											</div>
										</div>
										{metaAdsTokenType === "short_lived" && (
											<div style={{ padding: "8px 12px", borderRadius: 6, border: "1px solid #7f1d1d", backgroundColor: "#450a0a30", color: "#fca5a5", fontSize: 12, display: "flex", alignItems: "center", gap: 8 }}>
												<svg style={{ width: 14, height: 14, flexShrink: 0 }} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" /></svg>
												<span>{t("meta.short_token")}</span>
											</div>
										)}
										{metaAdsTokenDaysLeft !== null && metaAdsTokenDaysLeft < 7 && metaAdsTokenType !== "short_lived" && (
											<div style={{ padding: "8px 12px", borderRadius: 6, border: "1px solid #92400e", backgroundColor: "#78350f30", color: "#fbbf24", fontSize: 12, display: "flex", alignItems: "center", gap: 8 }}>
												<svg style={{ width: 14, height: 14, flexShrink: 0 }} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" /></svg>
												<span>{metaAdsTokenDaysLeft < 0 ? t("meta.token_expired") : t("meta.token_days", { days: metaAdsTokenDaysLeft })}</span>
											</div>
										)}
										{metaAdsError && (
											<div style={{ padding: "8px 12px", borderRadius: 6, border: "1px solid #7f1d1d", backgroundColor: "#450a0a30", color: "#fca5a5", fontSize: 12 }}>
												{metaAdsError}
											</div>
										)}
									</div>
								) : !metaAdsAdvanced ? (
									<div style={{ paddingTop: 16, display: "flex", flexDirection: "column", gap: 14 }}>
										<div style={{ padding: "14px 16px", borderRadius: 8, backgroundColor: "#09090b", border: "1px solid #27272a" }}>
											<p style={{ color: "#e4e4e7", fontSize: 13, fontWeight: 500, marginBottom: 6 }}>{t("oauth.title", { name: "Facebook" })}</p>
											<p style={{ color: "#71717a", fontSize: 12, lineHeight: 1.6 }}>
												{t.rich("oauth.meta_ads", RICH)}
											</p>
											<a href="/app/knowledge-base/meta-ads-integration-setup" style={{ color: "#6366f1", fontSize: 12, marginTop: 8, display: "inline-block", textDecoration: "none" }}>
												{t("guide")} &rarr;
											</a>
										</div>

										{metaAdsError && (
											<div style={{ padding: "8px 12px", borderRadius: 6, border: "1px solid #7f1d1d", backgroundColor: "#450a0a30", color: "#fca5a5", fontSize: 12 }}>
												{metaAdsError}
											</div>
										)}

										<a href={`/api/integrations/meta-ads/authorize?environment_id=${encodeURIComponent(environmentId)}`} style={{ ...buttonStyle, textAlign: "center" as const, textDecoration: "none", backgroundColor: "#1877f2", color: "#fff" }}>
											{t("oauth.button", { name: "Facebook" })}
										</a>

										<button onClick={() => setMetaAdsAdvanced(true)} style={{ background: "none", border: "none", color: "#71717a", fontSize: 11, cursor: "pointer", padding: 0, textAlign: "left" as const }}>
											{t("meta.advanced")} &rarr;
										</button>
									</div>
								) : (
									<div style={{ paddingTop: 16, display: "flex", flexDirection: "column", gap: 14 }}>
										<div style={{ padding: "12px 14px", borderRadius: 8, backgroundColor: "#09090b", border: "1px solid #27272a" }}>
											<Steps title={t("meta.how")} steps={[t.rich("meta.step1", { ...RICH, link: linkTo("https://business.facebook.com/settings") }), t.rich("meta.step2", RICH), t.rich("meta.step3", RICH), t.rich("meta.step4", RICH)]} />
										</div>

										<Field label="Ad Account ID" hint={t("meta.account_hint")}>
											<input type="text" value={metaAdsAccountId} onChange={(e) => setMetaAdsAccountId(e.target.value)} placeholder="act_123456789012345" style={inputStyle} />
										</Field>
										<Field label="System User Access Token" hint={t("meta.token_hint")}>
											<input type="password" value={metaAdsToken} onChange={(e) => setMetaAdsToken(e.target.value)} placeholder="EAAG..." style={inputStyle} />
										</Field>

										<div style={{ padding: "8px 12px", borderRadius: 6, backgroundColor: "#09090b", border: "1px solid #27272a" }}>
											<p style={{ color: "#71717a", fontSize: 11, lineHeight: 1.5 }}>
												{t.rich("read_only", RICH)}
											</p>
										</div>

										{metaAdsError && (
											<div style={{ padding: "8px 12px", borderRadius: 6, border: "1px solid #7f1d1d", backgroundColor: "#450a0a30", color: "#fca5a5", fontSize: 12 }}>
												{metaAdsError}
											</div>
										)}

										<div style={{ display: "flex", gap: 10 }}>
											<button onClick={handleConnectMetaAds} disabled={metaAdsSaving} style={buttonStyle}>
												{metaAdsSaving ? t("button.connecting") : t("button.connect", { name: "Meta Ads" })}
											</button>
											<button onClick={() => setMetaAdsAdvanced(false)} style={{ ...buttonStyle, backgroundColor: "transparent", color: "#a1a1aa", border: "1px solid #27272a" }}>
												{t("button.back")}
											</button>
										</div>
									</div>
								)}
							</div>
						)}

						{/* Expanded Google Ads form */}
						{source.id === "google_ads" && expandedCard === "google_ads" && (
							<div style={{ padding: "0 20px 20px", borderTop: "1px solid #27272a" }}>
								{googleAdsStatus === "configured" || googleAdsStatus === "verified" ? (
									<div style={{ paddingTop: 16, display: "flex", flexDirection: "column", gap: 12 }}>
										<div className="flex flex-wrap items-center justify-between gap-3">
											<div>
												<p style={{ color: "#22c55e", fontWeight: 500, fontSize: 13 }}>{t("status.verified")}</p>
												{googleAdsLastSync && (
													<SyncTimestamp lastSyncedAt={googleAdsLastSync} />
												)}
											</div>
											<div style={{ display: "flex", gap: 8 }}>
												<a href={`/api/integrations/google-ads/authorize?environment_id=${encodeURIComponent(environmentId)}`} style={{ ...buttonStyle, backgroundColor: "#27272a", color: "#e4e4e7", textDecoration: "none", textAlign: "center" as const }}>
													{t("button.reconnect")}
												</a>
												<button onClick={handleDisconnectGoogleAds} style={{ ...buttonStyle, backgroundColor: "transparent", border: "1px solid #7f1d1d", color: "#f87171" }}>
													{t("button.disconnect")}
												</button>
											</div>
										</div>
										{googleAdsError && (
											<div style={{ padding: "8px 12px", borderRadius: 6, border: "1px solid #7f1d1d", backgroundColor: "#450a0a30", color: "#fca5a5", fontSize: 12 }}>
												{googleAdsError}
											</div>
										)}
									</div>
								) : !googleAdsAdvanced ? (
									<div style={{ paddingTop: 16, display: "flex", flexDirection: "column", gap: 14 }}>
										<div style={{ padding: "14px 16px", borderRadius: 8, backgroundColor: "#09090b", border: "1px solid #27272a" }}>
											<p style={{ color: "#e4e4e7", fontSize: 13, fontWeight: 500, marginBottom: 6 }}>{t("oauth.title", { name: "Google" })}</p>
											<p style={{ color: "#71717a", fontSize: 12, lineHeight: 1.6 }}>
												{t.rich("oauth.google_ads", RICH)}
											</p>
											<a href="/app/knowledge-base/google-ads-integration-setup" style={{ color: "#6366f1", fontSize: 12, marginTop: 8, display: "inline-block", textDecoration: "none" }}>
												{t("guide")} &rarr;
											</a>
										</div>

										{googleAdsError && (
											<div style={{ padding: "8px 12px", borderRadius: 6, border: "1px solid #7f1d1d", backgroundColor: "#450a0a30", color: "#fca5a5", fontSize: 12 }}>
												{googleAdsError}
											</div>
										)}

										<a href={`/api/integrations/google-ads/authorize?environment_id=${encodeURIComponent(environmentId)}`} style={{ ...buttonStyle, textAlign: "center" as const, textDecoration: "none", backgroundColor: "#4285f4", color: "#fff" }}>
											{t("oauth.button", { name: "Google" })}
										</a>

										<button onClick={() => setGoogleAdsAdvanced(true)} style={{ background: "none", border: "none", color: "#71717a", fontSize: 11, cursor: "pointer", padding: 0, textAlign: "left" as const }}>
											{t("google.advanced")} &rarr;
										</button>
									</div>
								) : (
									<div style={{ paddingTop: 16, display: "flex", flexDirection: "column", gap: 14 }}>
										<div style={{ padding: "12px 14px", borderRadius: 8, backgroundColor: "#09090b", border: "1px solid #27272a" }}>
											<Steps title={t("google.how")} steps={[t.rich("google.step1", { ...RICH, link: linkTo("https://ads.google.com/aw/apicenter") }), t.rich("google.step2", { ...RICH, link: linkTo("https://console.cloud.google.com/apis/credentials") }), t.rich("google.step3", { ...RICH, link: linkTo("https://developers.google.com/oauthplayground") }), t.rich("google.step4", RICH), t.rich("google.step5", RICH)]} />
										</div>

										<Field label="Developer Token" hint={t("google.developer_token_hint")}>
											<input type="password" value={googleAdsDeveloperToken} onChange={(e) => setGoogleAdsDeveloperToken(e.target.value)} placeholder="XXXXXXXXXXXXXXXXXXXXXX" style={inputStyle} />
										</Field>
										<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
											<Field label="OAuth Client ID">
												<input type="text" value={googleAdsClientId} onChange={(e) => setGoogleAdsClientId(e.target.value)} placeholder="xxx.apps.googleusercontent.com" style={inputStyle} />
											</Field>
											<Field label="OAuth Client Secret">
												<input type="password" value={googleAdsClientSecret} onChange={(e) => setGoogleAdsClientSecret(e.target.value)} placeholder="GOCSPX-..." style={inputStyle} />
											</Field>
										</div>
										<Field label="Refresh Token" hint={t("google.refresh_token_hint")}>
											<input type="password" value={googleAdsRefreshToken} onChange={(e) => setGoogleAdsRefreshToken(e.target.value)} placeholder="1//0e..." style={inputStyle} />
										</Field>
										<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
											<Field label="Customer ID" hint={t("google.customer_id_hint")}>
												<input type="text" value={googleAdsCustomerId} onChange={(e) => setGoogleAdsCustomerId(e.target.value)} placeholder="1234567890" style={inputStyle} />
											</Field>
											<Field label={t("google.login_customer_id")} hint={t("google.login_customer_id_hint")}>
												<input type="text" value={googleAdsLoginCustomerId} onChange={(e) => setGoogleAdsLoginCustomerId(e.target.value)} placeholder="9876543210" style={inputStyle} />
											</Field>
										</div>

										<div style={{ padding: "8px 12px", borderRadius: 6, backgroundColor: "#09090b", border: "1px solid #27272a" }}>
											<p style={{ color: "#71717a", fontSize: 11, lineHeight: 1.5 }}>
												{t.rich("read_only", RICH)}
											</p>
										</div>

										{googleAdsError && (
											<div style={{ padding: "8px 12px", borderRadius: 6, border: "1px solid #7f1d1d", backgroundColor: "#450a0a30", color: "#fca5a5", fontSize: 12 }}>
												{googleAdsError}
											</div>
										)}

										<div style={{ display: "flex", gap: 10 }}>
											<button onClick={handleConnectGoogleAds} disabled={googleAdsSaving} style={buttonStyle}>
												{googleAdsSaving ? t("button.connecting") : t("button.connect", { name: "Google Ads" })}
											</button>
											<button onClick={() => setGoogleAdsAdvanced(false)} style={{ ...buttonStyle, backgroundColor: "transparent", color: "#a1a1aa", border: "1px solid #27272a" }}>
												{t("button.back")}
											</button>
										</div>
									</div>
								)}
							</div>
						)}

						{/* Expanded SaaS form */}
						{source.id === "saas_access" && expandedCard === "saas_access" && (
							<div style={{ padding: "0 20px 20px", borderTop: "1px solid #27272a" }}>
								{loading ? (
									<div className="space-y-4 pt-4" aria-busy="true">
										{[0, 1, 2, 3].map((i) => (
											<div key={i} className="h-9 animate-pulse rounded-md bg-surface-inset" />
										))}
									</div>
								) : (
									<div style={{ paddingTop: 16, display: "flex", flexDirection: "column", gap: 16 }}>
										<Field label={t("saas.login_url")} hint={t("saas.login_url_hint")}>
											<input type="url" value={saasForm.loginUrl} onChange={(e) => updateSaas("loginUrl", e.target.value)} placeholder="https://app.example.com/login" style={inputStyle} />
										</Field>
										<div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
											<Field label={t("saas.email")}>
												<input type="email" value={saasForm.email} onChange={(e) => updateSaas("email", e.target.value)} placeholder="test@example.com" style={inputStyle} />
											</Field>
											<Field label={t("saas.password")}>
												<input
													type="password"
													value={saasForm.password}
													onChange={(e) => updateSaas("password", e.target.value)}
													placeholder={hasPassword ? t("saas.password_keep") : t("saas.password_new")}
													style={inputStyle}
												/>
											</Field>
										</div>
										<div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
											<Field label={t("saas.auth_method")}>
												<StyledSelect value={saasForm.authMethod} onChange={(v) => updateSaas("authMethod", v)} options={[
													{ value: "unknown", label: t("saas.unknown") },
													{ value: "password", label: t("saas.auth.password") },
													{ value: "oauth", label: t("saas.auth.oauth") },
													{ value: "magic_link", label: t("saas.auth.magic_link") },
												]} />
											</Field>
											<Field label={t("saas.mfa")}>
												<StyledSelect value={saasForm.mfaMode} onChange={(v) => updateSaas("mfaMode", v)} options={[
													{ value: "unknown", label: t("saas.unknown") },
													{ value: "none", label: t("saas.mfa_mode.none") },
													{ value: "optional", label: t("saas.mfa_mode.optional") },
													{ value: "required", label: t("saas.mfa_mode.required") },
												]} />
											</Field>
										</div>
										<div className="grid grid-cols-1 items-end gap-4 sm:grid-cols-3">
											<Field label={t("saas.test_account")}>
												<BoolSelect value={saasForm.hasTestAccount} onChange={(v) => updateSaas("hasTestAccount", v)} />
											</Field>
											<Field label={t("saas.trial")}>
												<BoolSelect value={saasForm.hasTrial} onChange={(v) => updateSaas("hasTrial", v)} />
											</Field>
											<Field label={t("saas.seed_data")}>
												<BoolSelect value={saasForm.requiresSeedData} onChange={(v) => updateSaas("requiresSeedData", v)} />
											</Field>
										</div>
										<Field label={t("saas.goal")} hint={t("saas.goal_hint")}>
											<input type="text" value={saasForm.activationGoal} onChange={(e) => updateSaas("activationGoal", e.target.value)} placeholder={t("saas.goal_example")} style={inputStyle} />
										</Field>
										<Field label={t("saas.upgrade")} hint={t("saas.upgrade_hint")}>
											<input type="text" value={saasForm.primaryUpgradePath} onChange={(e) => updateSaas("primaryUpgradePath", e.target.value)} placeholder={t("saas.upgrade_example")} style={inputStyle} />
										</Field>
										<div style={{ display: "flex", alignItems: "center", gap: 12, marginTop: 4 }}>
											<button onClick={handleSaveSaas} disabled={saving} style={buttonStyle}>
												{saving ? t("button.saving") : t("button.save")}
											</button>
										</div>
									</div>
								)}
							</div>
						)}
					</div>
				))}
			</div>
		</div>
	);
}

// ── Sub-components ───────────────────────────

function SyncTimestamp({ lastSyncedAt }: { lastSyncedAt: string }) {
	const t = useTranslations("console.data_sources_extra");
	const format = useFormatter();
	const syncDate = new Date(lastSyncedAt);
	const isStale = Date.now() - syncDate.getTime() > 48 * 60 * 60 * 1000;
	return (
		<p style={{ color: isStale ? "#f59e0b" : "#52525b", fontSize: 11, marginTop: 2 }}>
			{t("last_sync", { when: format.relativeTime(syncDate, new Date()) })}
			{isStale && <span style={{ marginLeft: 6, padding: "1px 5px", borderRadius: 4, backgroundColor: "#78350f30", border: "1px solid #92400e", fontSize: 10, fontWeight: 500, color: "#fbbf24" }}>{t("stale")}</span>}
		</p>
	);
}

function StatusBadge({ status }: { status: SourceStatus }) {
	const t = useTranslations("console.data_sources_extra");
	const color = STATUS_COLORS[status];
	return (
		<span style={{ fontSize: 11, fontWeight: 500, padding: "2px 8px", borderRadius: 100, backgroundColor: color + "20", color }}>
			{t(`status.${status}`)}
		</span>
	);
}

const RICH = {
	b: (chunks: React.ReactNode) => <strong style={{ color: "#a1a1aa" }}>{chunks}</strong>,
	c: (chunks: React.ReactNode) => (
		<code style={{ backgroundColor: "#27272a", padding: "1px 4px", borderRadius: 3, fontSize: 11, overflowWrap: "anywhere" }}>{chunks}</code>
	),
};

const linkTo = (href: string) => (chunks: React.ReactNode) => (
	<a href={href} style={{ color: "#6366f1" }} target="_blank" rel="noreferrer">{chunks}</a>
);

function Steps({ title, steps }: { title: string; steps: React.ReactNode[] }) {
	return (
		<>
			<p style={{ color: "#a1a1aa", fontSize: 12, fontWeight: 600, marginBottom: 6 }}>{title}</p>
			<ol style={{ color: "#71717a", fontSize: 12, lineHeight: 1.7, margin: 0, paddingLeft: 18, listStyle: "decimal" }}>
				{steps.map((step, i) => <li key={i}>{step}</li>)}
			</ol>
		</>
	);
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
	return (
		<div>
			<label style={{ display: "block", fontWeight: 500, fontSize: 13, color: "#a1a1aa", marginBottom: 4 }}>{label}</label>
			{hint && <p style={{ color: "#52525b", fontSize: 12, marginBottom: 4 }}>{hint}</p>}
			{children}
		</div>
	);
}

function StyledSelect({ value, options, onChange }: { value: string; options: { value: string; label: string }[]; onChange: (v: string) => void }) {
	const [open, setOpen] = useState(false);
	const ref = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (!open) return;
		function h(e: MouseEvent) { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); }
		document.addEventListener("mousedown", h);
		return () => document.removeEventListener("mousedown", h);
	}, [open]);
	const activeLabel = options.find((o) => o.value === value)?.label ?? value;
	return (
		<div ref={ref} style={{ position: "relative" }}>
			<button type="button" onClick={() => setOpen(!open)} style={{ ...inputStyle, display: "flex", alignItems: "center", justifyContent: "space-between", cursor: "pointer", textAlign: "left" }}>
				<span>{activeLabel}</span>
				<svg style={{ width: 12, height: 12, color: "#71717a", transform: open ? "rotate(180deg)" : "", transition: "transform 150ms" }} fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5" /></svg>
			</button>
			{open && (
				<div style={{ position: "absolute", left: 0, top: "100%", zIndex: 50, marginTop: 4, minWidth: "100%", borderRadius: 8, border: "1px solid #27272a", backgroundColor: "#18181b", padding: 4, boxShadow: "0 10px 25px -5px rgba(0,0,0,0.5)" }}>
					{options.map((opt) => (
						<button key={opt.value} type="button" onClick={() => { onChange(opt.value); setOpen(false); }} style={{ display: "flex", width: "100%", alignItems: "center", gap: 8, padding: "6px 10px", borderRadius: 6, border: "none", background: "none", color: opt.value === value ? "#e4e4e7" : "#a1a1aa", fontSize: 13, cursor: "pointer", textAlign: "left" }}
							onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = "#27272a")}
							onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = "transparent")}
						>
							{opt.value === value ? <svg style={{ width: 14, height: 14, color: "#10b981" }} fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" /></svg> : <span style={{ width: 14 }} />}
							{opt.label}
						</button>
					))}
				</div>
			)}
		</div>
	);
}

function BoolSelect({ value, onChange }: { value: boolean | null; onChange: (v: boolean | null) => void }) {
	const t = useTranslations("console.data_sources_extra");
	return (
		<StyledSelect
			value={value === null ? "null" : String(value)}
			onChange={(v) => onChange(v === "null" ? null : v === "true")}
			options={[{ value: "null", label: t("saas.unknown") }, { value: "true", label: t("saas.yes") }, { value: "false", label: t("saas.no") }]}
		/>
	);
}

const inputStyle: React.CSSProperties = {
	width: "100%", padding: "7px 10px", borderRadius: 6,
	border: "1px solid #3f3f46", backgroundColor: "#09090b",
	color: "#e4e4e7", fontSize: 13, outline: "none",
};

const buttonStyle: React.CSSProperties = {
	padding: "8px 20px", borderRadius: 8, border: "none",
	backgroundColor: "#059669", color: "#fff", fontWeight: 500,
	fontSize: 13, cursor: "pointer",
};
