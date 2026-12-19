"use client";

import { useState, useEffect } from "react";
import { useTranslations } from "next-intl";
import ExportButton from "@/components/app/ExportButton";

// ──────────────────────────────────────────────
// Admin — Usage Dashboard + Unit Economics
// Matches Overview visual identity.
// ──────────────────────────────────────────────

type OrgTypeFilter = "all" | "customer" | "trial" | "demo";

interface OrgUsageRow {
  org_id: string;
  org_name: string;
  plan: string;
  org_type: "customer" | "demo" | "trial";
  trial_ends_at: string | null;
  mcp_queries: number;
  playwright_runs: number;
  estimated_tokens: number;
  is_over_mcp_limit: boolean;
  is_over_playwright_limit: boolean;
  cost: {
    mcp_cost_cents: number;
    playwright_cost_cents: number;
    token_cost_cents: number;
    total_cost_cents: number;
  };
  limits: {
    daily_mcp_budget: number;
    playwright_budget: number;
  };
}

interface UsageTotals {
  total_orgs: number;
  total_mcp_queries: number;
  total_playwright_runs: number;
  total_cost_cents: number;
  billable_cost_cents: number;
  billable_orgs: number;
  demo_orgs: number;
  trial_orgs: number;
  customer_orgs: number;
  orgs_over_mcp_limit: number;
}

interface PlanEconomics {
  plan: string;
  monthly_price_cents: number;
  estimated_max_daily_cost_cents: number;
  estimated_max_monthly_cost_cents: number;
  margin_pct: number;
}

/* ---------- Helpers ---------- */

function cents(n: number): string {
  return `$${(n / 100).toFixed(2)}`;
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function formatNum(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return n.toLocaleString();
}

function trialDaysRemaining(trialEndsAt: string | null): number | null {
  if (!trialEndsAt) return null;
  const diff = new Date(trialEndsAt).getTime() - Date.now();
  return Math.max(0, Math.ceil(diff / (1000 * 60 * 60 * 24)));
}

function OrgTypeBadge({ orgType, trialEndsAt }: { orgType: string; trialEndsAt?: string | null }) {
  const t = useTranslations("console.admin.usage_billing");
  if (orgType === "demo") {
    return (
      <span className="ml-2 rounded-sm px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide bg-zinc-500/15 text-zinc-400">
        {t("badge_demo")}
      </span>
    );
  }
  if (orgType === "trial") {
    const days = trialDaysRemaining(trialEndsAt ?? null);
    const expired = days !== null && days <= 0;
    let label = t("badge_trial");
    if (days !== null) {
      label = expired
        ? t("badge_trial_expired")
        : t("badge_trial_days_left", { days });
    }
    return (
      <span className={`ml-2 rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
        expired
          ? "bg-red-500/15 text-red-400"
          : days !== null && days <= 3
            ? "bg-amber-500/15 text-amber-400"
            : "bg-sky-500/15 text-sky-400"
      }`}>
        {label}
      </span>
    );
  }
  return null; // customer — no extra badge needed
}

/* ---------- Icons ---------- */

const icons = {
  bolt: (
    <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 13.5l10.5-11.25L12 10.5h8.25L9.75 21.75 12 13.5H3.75z" />
    </svg>
  ),
  playwright: (
    <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" d="M9 17.25v1.007a3 3 0 01-.879 2.122L7.5 21h9l-.621-.621A3 3 0 0115 18.257V17.25m6-12V15a2.25 2.25 0 01-2.25 2.25H5.25A2.25 2.25 0 013 15V5.25m18 0A2.25 2.25 0 0018.75 3H5.25A2.25 2.25 0 003 5.25m18 0V12a2.25 2.25 0 01-2.25 2.25H5.25A2.25 2.25 0 013 12V5.25" />
    </svg>
  ),
  currencyDollar: (
    <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 6v12m-3-2.818l.879.659c1.171.879 3.07.879 4.242 0 1.172-.879 1.172-2.303 0-3.182C13.536 12.219 12.768 12 12 12c-.725 0-1.45-.22-2.003-.659-1.106-.879-1.106-2.303 0-3.182s2.9-.879 4.006 0l.415.33M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
    </svg>
  ),
  exclamation: (
    <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
    </svg>
  ),
  building: (
    <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 21h19.5m-18-18v18m10.5-18v18m6-13.5V21M6.75 6.75h.75m-.75 3h.75m-.75 3h.75m3-6h.75m-.75 3h.75m-.75 3h.75M6.75 21v-3.375c0-.621.504-1.125 1.125-1.125h2.25c.621 0 1.125.504 1.125 1.125V21M3 3h12m-.75 4.5H21" />
    </svg>
  ),
};

/* ---------- Stat Card ---------- */

function StatCard({
  label,
  value,
  sub,
  accent,
  icon,
  warn,
}: {
  label: string;
  value: string;
  sub?: string;
  accent?: boolean;
  icon: React.ReactNode;
  warn?: boolean;
}) {
  return (
    <div className="group relative overflow-hidden rounded-lg border border-edge bg-surface-card p-5 transition-colors hover:bg-surface-card-hover">
      <div className="flex items-start justify-between">
        <div className="min-w-0 flex-1">
          <p className="text-xs font-medium uppercase tracking-wider text-content-muted">
            {label}
          </p>
          <p
            className={`mt-2 text-2xl font-bold tracking-tight ${
              warn
                ? "text-amber-400"
                : accent
                  ? "text-accent-text"
                  : "text-content"
            }`}
          >
            {value}
          </p>
          {sub && (
            <p className="mt-1 text-xs text-content-faint">{sub}</p>
          )}
        </div>
        <div
          className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ${
            warn
              ? "bg-amber-500/10 text-amber-400"
              : accent
                ? "bg-accent-subtle-bg/10 text-accent-text"
                : "bg-surface-inset text-content-muted"
          }`}
        >
          {icon}
        </div>
      </div>
    </div>
  );
}

/* ---------- Main Page ---------- */

export default function AdminUsageBillingPage() {
  const t = useTranslations("console.admin.usage_billing");
  const [tab, setTab] = useState<"usage" | "economics" | "tokens">("usage");
  const [date, setDate] = useState(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  });
  const [period, setPeriod] = useState(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  });
  const [orgs, setOrgs] = useState<OrgUsageRow[]>([]);
  const [totals, setTotals] = useState<UsageTotals | null>(null);
  const [economics, setEconomics] = useState<PlanEconomics[]>([]);
  const [tokenData, setTokenData] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [orgTypeFilter, setOrgTypeFilter] = useState<OrgTypeFilter>("all");

  const filteredOrgs = orgTypeFilter === "all"
    ? orgs
    : orgs.filter((o) => o.org_type === orgTypeFilter);

  useEffect(() => {
    if (tab === "usage") fetchUsage();
    if (tab === "economics") fetchEconomics();
    if (tab === "tokens") fetchTokenCosts();
  }, [tab, date, period]);

  async function fetchUsage() {
    setLoading(true);
    try {
      const res = await fetch(`/api/admin/usage?date=${date}`);
      if (res.ok) {
        const data = await res.json();
        setOrgs(data.organizations || []);
        setTotals(data.totals || null);
      }
    } catch { /* ignore */ } finally { setLoading(false); }
  }

  async function fetchEconomics() {
    setLoading(true);
    try {
      const res = await fetch("/api/admin/usage?view=unit_economics");
      if (res.ok) {
        const data = await res.json();
        setEconomics(data.economics || []);
      }
    } catch { /* ignore */ } finally { setLoading(false); }
  }

  async function fetchTokenCosts() {
    setLoading(true);
    try {
      const res = await fetch(`/api/admin/usage?view=token_costs&period=${period}`);
      if (res.ok) {
        const data = await res.json();
        setTokenData(data);
      }
    } catch { /* ignore */ } finally { setLoading(false); }
  }

  const placeholder = loading ? "..." : "--";

  const tabs = [
    { key: "usage" as const, label: t("tab_usage") },
    { key: "economics" as const, label: t("tab_economics") },
    { key: "tokens" as const, label: t("tab_tokens") },
  ];

  return (
    <div className="space-y-6 p-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div>
            <h1 className="text-xl font-semibold text-content">{t("page_title")}</h1>
            <p className="mt-1 text-sm text-content-muted">
              {t("page_description")}
            </p>
          </div>
          <ExportButton
            data={filteredOrgs.map((o) => ({
              organization: o.org_name,
              org_type: o.org_type,
              plan: o.plan,
              mcp_queries: o.mcp_queries,
              playwright_runs: o.playwright_runs,
              estimated_tokens: o.estimated_tokens,
              mcp_cost: o.cost.mcp_cost_cents / 100,
              playwright_cost: o.cost.playwright_cost_cents / 100,
              token_cost: o.cost.token_cost_cents / 100,
              total_cost: o.cost.total_cost_cents / 100,
              over_mcp_limit: o.is_over_mcp_limit,
              over_playwright_limit: o.is_over_playwright_limit,
            }))}
            filename={`usage-${date}`}
          />
        </div>
        <div className="flex items-center gap-3">
          {/* Tab switcher */}
          <div className="flex rounded-lg border border-edge">
            {tabs.map((t) => (
              <button
                key={t.key}
                onClick={() => setTab(t.key)}
                className={`px-3.5 py-1.5 text-xs font-medium transition-colors ${
                  tab === t.key
                    ? "bg-accent-subtle-bg/10 text-accent-text"
                    : "text-content-muted hover:text-content-secondary"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
          {tab === "usage" && (
            <input
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="rounded-lg border border-edge bg-surface-card px-3 py-1.5 text-sm text-content focus:border-accent/50 focus:outline-hidden focus:ring-1 focus:ring-accent/30"
            />
          )}
          {tab === "tokens" && (
            <input
              type="month"
              value={period}
              onChange={(e) => setPeriod(e.target.value)}
              className="rounded-lg border border-edge bg-surface-card px-3 py-1.5 text-sm text-content focus:border-accent/50 focus:outline-hidden focus:ring-1 focus:ring-accent/30"
            />
          )}
        </div>
      </div>

      {/* ── Usage Tab ── */}
      {tab === "usage" && (
        <>
          {/* Summary cards */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
            <StatCard
              label={t("stat_organizations")}
              value={totals ? String(totals.total_orgs) : placeholder}
              sub={totals ? t("stat_organizations_breakdown", { customers: totals.customer_orgs, trial: totals.trial_orgs, demo: totals.demo_orgs }) : t("stat_organizations_default")}
              icon={icons.building}
            />
            <StatCard
              label={t("stat_mcp_queries")}
              value={totals ? formatNum(totals.total_mcp_queries) : placeholder}
              sub={t("stat_mcp_today")}
              icon={icons.bolt}
              accent
            />
            <StatCard
              label={t("stat_playwright_runs")}
              value={totals ? formatNum(totals.total_playwright_runs) : placeholder}
              sub={t("stat_playwright_today")}
              icon={icons.playwright}
            />
            <StatCard
              label={t("stat_billable_cost")}
              value={totals ? cents(totals.billable_cost_cents) : placeholder}
              sub={totals ? t("stat_billable_cost_sub", { count: totals.billable_orgs }) : t("stat_billable_cost_default")}
              icon={icons.currencyDollar}
              accent
            />
            <StatCard
              label={t("stat_total_cost")}
              value={totals ? cents(totals.total_cost_cents) : placeholder}
              sub={totals && totals.orgs_over_mcp_limit > 0 ? t("stat_total_cost_over_limit", { count: totals.orgs_over_mcp_limit }) : t("stat_total_cost_default")}
              icon={icons.currencyDollar}
              warn={!!totals && totals.orgs_over_mcp_limit > 0}
            />
          </div>

          {/* Over limit warning */}
          {totals && totals.orgs_over_mcp_limit > 0 && (
            <div className="flex items-center gap-3 rounded-lg border border-amber-500/30 bg-amber-500/5 px-5 py-3">
              <span className="text-amber-400">{icons.exclamation}</span>
              <p className="text-sm text-amber-300">
                {t("over_limit_warning", { count: totals.orgs_over_mcp_limit })}
              </p>
            </div>
          )}

          {/* Org type filter */}
          <div className="flex items-center gap-2">
            <span className="text-xs font-medium text-content-muted">{t("filter_label")}</span>
            {(["all", "customer", "trial", "demo"] as OrgTypeFilter[]).map((f) => (
              <button
                key={f}
                onClick={() => setOrgTypeFilter(f)}
                className={`rounded-md px-3 py-1 text-xs font-medium capitalize transition-colors ${
                  orgTypeFilter === f
                    ? f === "demo"
                      ? "bg-zinc-500/20 text-zinc-300"
                      : f === "trial"
                        ? "bg-sky-500/20 text-sky-300"
                        : f === "customer"
                          ? "bg-emerald-500/20 text-emerald-300"
                          : "bg-accent-subtle-bg/10 text-accent-text"
                    : "bg-surface-inset text-content-muted hover:text-content-secondary"
                }`}
              >
                {f === "all"
                  ? t("filter_all")
                  : f === "customer"
                    ? t("filter_customer")
                    : f === "trial"
                      ? t("filter_trial")
                      : t("filter_demo")}
                {f !== "all" && totals && (
                  <span className="ml-1 opacity-70">
                    ({f === "customer" ? totals.customer_orgs : f === "trial" ? totals.trial_orgs : totals.demo_orgs})
                  </span>
                )}
              </button>
            ))}
          </div>

          {/* Usage table */}
          <div className="rounded-lg border border-edge bg-surface-card">
            <div className="border-b border-edge px-5 py-4">
              <h2 className="text-sm font-semibold text-content">{t("section_usage_by_org")}</h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-edge">
                    <th className="px-5 py-3 text-xs font-medium uppercase tracking-wider text-content-muted">{t("col_organization")}</th>
                    <th className="px-5 py-3 text-xs font-medium uppercase tracking-wider text-content-muted">{t("col_plan")}</th>
                    <th className="px-5 py-3 text-xs font-medium uppercase tracking-wider text-content-muted">{t("col_mcp")}</th>
                    <th className="px-5 py-3 text-xs font-medium uppercase tracking-wider text-content-muted">{t("col_playwright")}</th>
                    <th className="px-5 py-3 text-xs font-medium uppercase tracking-wider text-content-muted">{t("col_tokens")}</th>
                    <th className="px-5 py-3 text-xs font-medium uppercase tracking-wider text-content-muted">{t("col_est_cost")}</th>
                    <th className="px-5 py-3 text-xs font-medium uppercase tracking-wider text-content-muted">{t("col_status")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-edge">
                  {loading ? (
                    <tr>
                      <td colSpan={7} className="px-5 py-12 text-center text-sm text-content-faint">{t("loading")}</td>
                    </tr>
                  ) : filteredOrgs.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-5 py-12 text-center text-sm text-content-faint">{t("no_usage_data")}</td>
                    </tr>
                  ) : (
                    filteredOrgs.map((row) => (
                      <tr key={row.org_id} className={`hover:bg-surface-card-hover ${row.org_type === "demo" ? "opacity-60" : ""}`}>
                        <td className="px-5 py-3 font-medium text-content">
                          <span className="inline-flex items-center">
                            {row.org_name}
                            <OrgTypeBadge orgType={row.org_type} trialEndsAt={row.trial_ends_at} />
                          </span>
                        </td>
                        <td className="px-5 py-3">
                          <span className={`rounded px-2 py-0.5 text-xs font-medium capitalize ${
                            row.plan === "max"
                              ? "bg-purple-500/10 text-purple-400"
                              : row.plan === "pro"
                                ? "bg-accent-subtle-bg/10 text-accent-text"
                                : "bg-surface-inset text-content-muted"
                          }`}>
                            {row.plan}
                          </span>
                        </td>
                        <td className="px-5 py-3 font-mono text-xs text-content-secondary">
                          {row.mcp_queries}/{row.limits.daily_mcp_budget}
                        </td>
                        <td className="px-5 py-3 font-mono text-xs text-content-secondary">
                          {row.playwright_runs}/{row.limits.playwright_budget}
                        </td>
                        <td className="px-5 py-3 font-mono text-xs text-content-secondary">
                          {formatTokens(row.estimated_tokens)}
                        </td>
                        <td className="px-5 py-3 font-mono text-sm font-semibold text-content tabular-nums">
                          {cents(row.cost.total_cost_cents)}
                        </td>
                        <td className="px-5 py-3">
                          {row.is_over_mcp_limit || row.is_over_playwright_limit ? (
                            <span className="rounded-sm bg-red-500/10 px-2 py-0.5 text-xs font-medium text-red-400">
                              {t("status_over_limit")}
                            </span>
                          ) : (
                            <span className="rounded-sm bg-emerald-500/10 px-2 py-0.5 text-xs font-medium text-emerald-400">
                              {t("status_ok")}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {/* ── Unit Economics Tab ── */}
      {tab === "economics" && (
        <div className="rounded-lg border border-edge bg-surface-card">
          <div className="border-b border-edge px-5 py-4">
            <h2 className="text-sm font-semibold text-content">{t("section_unit_economics")}</h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-edge">
                  <th className="px-5 py-3 text-xs font-medium uppercase tracking-wider text-content-muted">{t("col_plan")}</th>
                  <th className="px-5 py-3 text-xs font-medium uppercase tracking-wider text-content-muted">{t("col_monthly_price")}</th>
                  <th className="px-5 py-3 text-xs font-medium uppercase tracking-wider text-content-muted">{t("col_max_daily_cost")}</th>
                  <th className="px-5 py-3 text-xs font-medium uppercase tracking-wider text-content-muted">{t("col_max_monthly_cost")}</th>
                  <th className="px-5 py-3 text-xs font-medium uppercase tracking-wider text-content-muted">{t("col_margin")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-edge">
                {loading ? (
                  <tr>
                    <td colSpan={5} className="px-5 py-12 text-center text-sm text-content-faint">{t("loading")}</td>
                  </tr>
                ) : economics.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-5 py-12 text-center text-sm text-content-faint">{t("no_economics_data")}</td>
                  </tr>
                ) : (
                  economics.map((row) => (
                    <tr key={row.plan} className="hover:bg-surface-card-hover">
                      <td className="px-5 py-3 font-medium capitalize text-content">{row.plan}</td>
                      <td className="px-5 py-3 font-mono text-content-secondary tabular-nums">{cents(row.monthly_price_cents)}</td>
                      <td className="px-5 py-3 font-mono text-content-secondary tabular-nums">{cents(row.estimated_max_daily_cost_cents)}</td>
                      <td className="px-5 py-3 font-mono text-content-secondary tabular-nums">{cents(row.estimated_max_monthly_cost_cents)}</td>
                      <td className="px-5 py-3">
                        <span className={`rounded px-2 py-0.5 text-xs font-medium ${
                          row.margin_pct >= 50
                            ? "bg-emerald-500/10 text-emerald-400"
                            : row.margin_pct >= 20
                              ? "bg-amber-500/10 text-amber-400"
                              : "bg-red-500/10 text-red-400"
                        }`}>
                          {row.margin_pct}%
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ── Tokens Tab ── */}
      {tab === "tokens" && (
        <>
          {/* Token summary cards */}
          {tokenData && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
              <StatCard
                label={t("stat_billable_cost")}
                value={cents(tokenData.totals?.billableCostCents || 0)}
                sub={t("stat_billable_cost_sub", { count: tokenData.totals?.billableOrgCount || 0 })}
                icon={icons.currencyDollar}
                accent
              />
              <StatCard
                label={t("stat_total_cost")}
                value={cents(tokenData.totals?.totalCostCents || 0)}
                sub={t("stat_total_cost_includes_demo")}
                icon={icons.currencyDollar}
              />
              <StatCard
                label={t("stat_total_calls")}
                value={formatNum(tokenData.totals?.totalCalls || 0)}
                sub={t("stat_total_calls_sub")}
                icon={icons.bolt}
              />
              <StatCard
                label={t("stat_input_tokens")}
                value={formatTokens(tokenData.totals?.totalInputTokens || 0)}
                sub={t("stat_input_tokens_sub")}
                icon={icons.bolt}
              />
              <StatCard
                label={t("stat_output_tokens")}
                value={formatTokens(tokenData.totals?.totalOutputTokens || 0)}
                sub={t("stat_output_tokens_sub")}
                icon={icons.bolt}
              />
            </div>
          )}

          {/* Token usage by org */}
          <div className="rounded-lg border border-edge bg-surface-card">
            <div className="border-b border-edge px-5 py-4">
              <h2 className="text-sm font-semibold text-content">{t("section_token_usage_by_org")}</h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-edge">
                    <th className="px-5 py-3 text-xs font-medium uppercase tracking-wider text-content-muted">{t("col_organization")}</th>
                    <th className="px-5 py-3 text-xs font-medium uppercase tracking-wider text-content-muted">{t("col_calls")}</th>
                    <th className="px-5 py-3 text-xs font-medium uppercase tracking-wider text-content-muted">{t("col_input_tokens")}</th>
                    <th className="px-5 py-3 text-xs font-medium uppercase tracking-wider text-content-muted">{t("col_output_tokens")}</th>
                    <th className="px-5 py-3 text-xs font-medium uppercase tracking-wider text-content-muted">{t("col_cost")}</th>
                    <th className="px-5 py-3 text-xs font-medium uppercase tracking-wider text-content-muted">{t("col_by_model")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-edge">
                  {loading ? (
                    <tr>
                      <td colSpan={6} className="px-5 py-12 text-center text-sm text-content-faint">{t("loading")}</td>
                    </tr>
                  ) : tokenData?.organizations?.length > 0 ? (
                    tokenData.organizations.map((org: any) => (
                      <tr key={org.organizationId} className={`hover:bg-surface-card-hover ${org.orgType === "demo" ? "opacity-60" : ""}`}>
                        <td className="px-5 py-3 font-medium text-content">
                          <span className="inline-flex items-center">
                            {org.orgName}
                            <OrgTypeBadge orgType={org.orgType || "customer"} />
                          </span>
                        </td>
                        <td className="px-5 py-3 font-mono text-content-secondary">{org.callCount}</td>
                        <td className="px-5 py-3 font-mono text-content-secondary">{formatTokens(org.totalInputTokens)}</td>
                        <td className="px-5 py-3 font-mono text-content-secondary">{formatTokens(org.totalOutputTokens)}</td>
                        <td className="px-5 py-3 font-mono font-semibold text-content tabular-nums">{cents(org.totalCostCents)}</td>
                        <td className="px-5 py-3">
                          <div className="flex flex-wrap gap-1">
                            {Object.entries(org.byModel || {}).map(([model, data]: [string, any]) => (
                              <span key={model} className="rounded-sm bg-surface-inset px-1.5 py-0.5 text-[10px] font-medium text-content-muted">
                                {model.replace(/_/g, " ")}: {cents(data.cost)}
                              </span>
                            ))}
                          </div>
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan={6} className="px-5 py-12 text-center text-sm text-content-faint">{t("no_token_data_period")}</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Spend by purpose — added 2026-06-24 cost audit. The
              org table above answers "who is paying"; this answers
              "what surface costs the most". Pair it with the cache
              hit rate column to verify prompt caching is firing
              after the 2026-06-24 client.ts change. Cells with
              cache share = 0% on system prompts < 1024 tokens
              (Sonnet) / < 2048 tokens (Haiku) are expected — the
              Anthropic API rejects cache_control below those
              minimums, so we pass through without caching. The
              `cache hint` cell flags it explicitly so the admin
              isn't tempted to chase a non-bug. */}
          {tokenData?.purposes?.length > 0 && (
            <div className="rounded-lg border border-edge bg-surface-card">
              <div className="border-b border-edge px-5 py-4">
                <h2 className="text-sm font-semibold text-content">Spend by purpose</h2>
                <p className="mt-1 text-xs text-content-muted">
                  Per-surface breakdown. Cache share &gt; 30% means prompt caching is working on that purpose; 0% on small prompts is expected (below Anthropic's min cacheable size).
                </p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-edge">
                      <th className="px-5 py-3 text-xs font-medium uppercase tracking-wider text-content-muted">Purpose</th>
                      <th className="px-5 py-3 text-xs font-medium uppercase tracking-wider text-content-muted">Calls</th>
                      <th className="px-5 py-3 text-xs font-medium uppercase tracking-wider text-content-muted">Input</th>
                      <th className="px-5 py-3 text-xs font-medium uppercase tracking-wider text-content-muted">Output</th>
                      <th className="px-5 py-3 text-xs font-medium uppercase tracking-wider text-content-muted">Cache read</th>
                      <th className="px-5 py-3 text-xs font-medium uppercase tracking-wider text-content-muted">Cache share</th>
                      <th className="px-5 py-3 text-xs font-medium uppercase tracking-wider text-content-muted">Cost</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-edge">
                    {tokenData.purposes.map((p: any) => {
                      const shareLabel = `${(p.cacheReadShare * 100).toFixed(0)}%`;
                      const shareTone = p.cacheReadShare >= 0.3
                        ? "text-emerald-400"
                        : p.cacheReadShare > 0
                          ? "text-amber-400"
                          : "text-content-muted";
                      return (
                        <tr key={p.purpose} className="hover:bg-surface-card-hover">
                          <td className="px-5 py-3 font-mono text-[12px] text-content">{p.purpose}</td>
                          <td className="px-5 py-3 font-mono text-content-secondary">{p.callCount}</td>
                          <td className="px-5 py-3 font-mono text-content-secondary">{formatTokens(p.totalInputTokens)}</td>
                          <td className="px-5 py-3 font-mono text-content-secondary">{formatTokens(p.totalOutputTokens)}</td>
                          <td className="px-5 py-3 font-mono text-content-secondary">{formatTokens(p.totalCacheReadTokens)}</td>
                          <td className={`px-5 py-3 font-mono tabular-nums ${shareTone}`}>{shareLabel}</td>
                          <td className="px-5 py-3 font-mono font-semibold tabular-nums text-content">{cents(p.totalCostCents)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {!tokenData && !loading && (
            <div className="rounded-lg border border-dashed border-edge px-6 py-12 text-center">
              <p className="text-sm text-content-faint">{t("no_token_data")}</p>
            </div>
          )}
        </>
      )}
    </div>
  );
}
