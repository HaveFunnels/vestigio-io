// ──────────────────────────────────────────────
// Integration Data Layer — Provider Types
//
// Generic typed snapshots for each data source.
// Allows multiple providers (Shopify, Stripe,
// Meta Ads, Google Ads) to feed into the engine
// without breaking when any source is absent.
// ──────────────────────────────────────────────

// Integration provider types
export type IntegrationProvider = 'shopify' | 'nuvemshop' | 'stripe' | 'meta_ads' | 'google_ads';

// Generic typed snapshot per source
export interface IntegrationSnapshot<T extends IntegrationProvider = IntegrationProvider> {
  provider: T;
  fetched_at: string; // ISO timestamp
  window: '7d' | '30d' | '90d';
  data: IntegrationDataMap[T];
}

// Map provider -> data shape
interface IntegrationDataMap {
  shopify: ShopifySnapshotData;
  nuvemshop: NuvemshopSnapshotData;
  stripe: StripeSnapshotData;
  meta_ads: MetaAdsSnapshotData;
  google_ads: GoogleAdsSnapshotData;
}

// Shopify data (expanded from existing ShopifyStoreMetrics)
export interface ShopifySnapshotData {
  revenue: { total: number; order_count: number; average_order_value: number; currency: string };
  refunds: { total_amount: number; refund_count: number; refund_rate: number };
  transactions: { total: number; successful: number; failed: number; failure_rate: number };
  order_status: { cancellation_rate: number; fulfilled_rate: number };
  discounts: { discount_usage_rate: number; total_discount_amount: number };
  payment_methods: { concentration_ratio: number; methods: { gateway: string; count: number; failure_count: number }[] };
  // Expanded data — null when not available
  abandoned_checkouts: { count: number; recovery_rate: number; total_value: number } | null;
  customers: { total: number; repeat_rate: number; new_vs_returning_ratio: number; avg_lifetime_value: number } | null;
  products: { total: number; never_sold_30d: number; top_by_revenue: { title: string; revenue: number }[] } | null;
  inventory: { out_of_stock_promoted: number } | null;
}

// Nuvemshop data — mirrors ShopifySnapshotData shape for engine compatibility.
// Nuvemshop lacks abandoned checkout API and separate inventory levels API,
// so those fields are always null. Stock data comes from product variants.
// Extended fields (coupons, shipping, channels) are Nuvemshop-exclusive.
export interface NuvemshopSnapshotData {
  revenue: { total: number; order_count: number; average_order_value: number; currency: string };
  refunds: { total_amount: number; refund_count: number; refund_rate: number };
  transactions: { total: number; successful: number; failed: number; failure_rate: number };
  order_status: { cancellation_rate: number; fulfilled_rate: number };
  discounts: { discount_usage_rate: number; total_discount_amount: number };
  payment_methods: { concentration_ratio: number; methods: { gateway: string; count: number; failure_count: number }[] };
  abandoned_checkouts: { count: number; recovery_rate: number; total_value: number } | null;
  customers: { total: number; repeat_rate: number; new_vs_returning_ratio: number; avg_lifetime_value: number } | null;
  products: { total: number; never_sold_30d: number; top_by_revenue: { title: string; revenue: number }[] } | null;
  inventory: { out_of_stock_promoted: number } | null;
  // Nuvemshop-exclusive extended data
  coupons: {
    active_coupons: number;
    total_used: number;
    stacking_enabled_count: number;
    unlimited_coupons: number;
    expired_but_active: number;
  } | null;
  shipping: {
    orders_with_free_shipping: number;
    avg_shipping_cost_customer: number;
    avg_shipping_days: number;
    pickup_rate: number;
    shipping_cost_ratio: number;
  } | null;
  channels: {
    entries: { channel: string; count: number }[];
    fraud_cancelled_count: number;
    inventory_cancelled_count: number;
  } | null;
}

// Stub types for future integrations — just enough to compile
export interface StripeSnapshotData {
  revenue: { total: number; currency: string; charge_count: number };
  mrr: number | null;
  churn_rate: number | null;
  refund_rate: number;
  dispute_rate: number;
  failed_payment_rate: number;
  subscriptions: { active: number; canceled_30d: number } | null;
}

export interface MetaAdsSnapshotData {
  ad_spend_30d: number;
  currency: string;
  /**
   * Spend per campaign, mirroring GoogleAdsSnapshotData.campaigns.
   *
   * The poller fetched insights at `level=account` only, so the product
   * knew the total and not where it went. The pixel records Meta's own
   * campaign id on every paid session (attribution.first_touch.campaign
   * carries "name|id"), so this is the key that turns "494 arrivals saw
   * nothing" into "you paid X for 494 arrivals that saw nothing".
   *
   * Empty when the account-level call succeeded and the campaign-level
   * one did not, so a partial failure degrades the statement to counts
   * rather than taking the whole snapshot down.
   */
  campaigns: {
    id: string;
    name: string;
    spend_30d: number;
    /**
     * Messaging conversations the platform says this campaign started.
     *
     * The one case the pixel can never reach. An esthetician's ad opens
     * a Direct message inside Instagram and the person never loads her
     * site, so no pixel runs at any point. Two reviewers' entire
     * businesses work that way, and for them the site-side measurement
     * is not incomplete, it is absent.
     *
     * Read with the incentive gap stated rather than hidden: this is
     * Meta reporting on Meta's own performance, which is precisely the
     * dependency this product exists to reduce. It is kept anyway
     * because a conversation count is a discrete event rather than an
     * attributed revenue figure, and because there is no second
     * source. It must never be presented as Vestigio having measured
     * it.
     *
     * null when the account runs no click-to-message campaigns, which
     * is the common case for a store.
     */
    messaging_conversations_30d: number | null;
  }[];
  creatives: { id: string; headline: string; body: string; cta: string; destination_url: string; status: string; spend_30d: number }[];
  // Wave 6.1 — Revenue Attribution Integrity. Total platform-reported
  // attributed revenue over the trailing 30d window. Used to cross-check
  // against actual transaction revenue (Stripe MRR or Shopify gross) so
  // we can flag overattribution from last-click windows. `null` when the
  // poller hasn't shipped the field yet (Phase 2 backfill).
  attributed_revenue_30d: number | null;
  /**
   * Spend per campaign and placement over whole days the pixel also saw.
   *
   * Separate from the 30-day totals because dividing money by results only
   * means something when both cover the same days. Null when the caller did
   * not say since when the pixel runs, when that is too recent, or when
   * Meta did not answer in full.
   */
  matched_spend: MetaAdsMatchedSpend | null;
}

export interface MetaAdsMatchedSpend {
  /** First and last day, inclusive, in the ad account's time zone. */
  since: string;
  until: string;
  /** Hours from UTC of that time zone, to cut the pixel's visits alike. */
  utc_offset_hours: number;
  /** Placement keys come from meta-ads-placements.ts. */
  campaigns: {
    id: string;
    name: string;
    placements: Record<string, number>;
    /** Clicks that left Meta, by placement. Absent when Meta refused that
     *  call, or in a summary stored before we asked. */
    clicks?: Record<string, number>;
    /** Times Meta itself saw the page open after the click. Absent when the
     *  account reports none, which mostly means Meta's pixel is not there. */
    page_views?: Record<string, number>;
  }[];
}

export interface GoogleAdsSnapshotData {
  ad_spend_30d: number;
  currency: string;
  campaigns: { id: string; name: string; headlines: string[]; descriptions: string[]; final_url: string; spend_30d: number }[];
  // Wave 6.1 — Revenue Attribution Integrity. Total platform-reported
  // attributed revenue over the trailing 30d window. Used to cross-check
  // against actual transaction revenue (Stripe MRR or Shopify gross) so
  // we can flag overattribution from last-click windows. `null` when the
  // poller hasn't shipped the field yet (Phase 2 backfill).
  attributed_revenue_30d: number | null;
}
