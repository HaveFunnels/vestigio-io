// ──────────────────────────────────────────────
// Behavioral Intelligence — Types
//
// Semantic behavioral signals from first-party snippet.
// NOT session replay. NOT raw telemetry.
//
// This module:
// - normalizes URLs into logical surfaces
// - aggregates sessions into behavioral patterns
// - produces evidence for the decision pipeline
// ──────────────────────────────────────────────

// ── Event Types from Snippet ──

export type BehavioralEventType =
  | 'page_view'
  | 'route_change'
  | 'cta_click'
  | 'scroll_depth'
  | 'form_start'
  | 'form_submit'
  | 'form_error'
  | 'support_open'
  | 'policy_open'
  | 'checkout_open'
  | 'backtrack'
  | 'page_leave'
  | 'dead_click'
  | 'heartbeat'
  | 'step_reached'
  | 'order_bump_seen'
  | 'order_bump_accept'
  | 'upsell_seen'
  | 'upsell_accept'
  // Phase 4B hardening: new event types
  | 'confirmation_seen'
  | 'cta_viewed'
  | 'cta_rendered_late'
  | 'hesitation_pause'
  | 'trusted_handoff'
  | 'field_inventory'
  | 'input_focus_abandon'
  | 'form_retry'
  | 'rapid_backtrack'
  // The visitor left to talk to a human: tapped tel:, WhatsApp, a
  // Direct message, or copied a phone number. Classified by protocol
  // and host rather than by label text, because support_open already
  // classifies by label and therefore cannot tell a FAQ link from a
  // tap on WhatsApp. For a lawyer, a dentist or an esthetician that
  // distinction is the conversion itself.
  | 'contact_handoff'
  // The first thing the person did with their own hand on a page: tap,
  // scroll, swipe or key. Once per page load, snippet v2.8 onwards.
  | 'interaction';

export interface RawBehavioralEvent {
  type: BehavioralEventType;
  ts: number;
  session_id: string;
  env_id: string;
  url: string;
  data: Record<string, unknown>;
}

export interface RawBehavioralBatch {
  events: RawBehavioralEvent[];
  attribution: AttributionContext;
  session_id: string;
  env_id: string;
}

// ── Attribution ──

export interface AttributionContext {
  source: string | null;
  medium: string | null;
  campaign: string | null;
  referrer: string | null;
  landing_url: string | null;
  gclid: string | null;
  fbclid: string | null;
}

export interface MultiTouchAttribution {
  first_touch: AttributionContext;
  latest_touch: AttributionContext;
  touch_count: number;
}

// ── Surface Model ──

/**
 * Logical surface — a normalized page/route/step.
 * NOT a raw URL. Represents the business intent of a page.
 */
export interface Surface {
  /** Stable surface identifier (derived from host + normalized path) */
  surface_id: string;
  /** Display label (e.g. "Pricing Page", "Checkout Step 1") */
  label: string;
  /** Normalized path (e.g. /checkout, /pricing) */
  normalized_path: string;
  /** Host domain */
  host: string;
  /** Commercial intent classification */
  page_type: SurfacePageType;
  /** Whether this surface has commercial intent */
  is_commercial: boolean;
  /** Discovery sources that have seen this surface */
  discovered_by: SurfaceDiscoverySource[];
  /** Last time any session visited this surface */
  last_seen_at: Date | null;
  /** Whether the surface is alive (heartbeat within last 24h) */
  is_live: boolean;
  /** Number of unique sessions that visited this surface */
  session_count: number;
  /** Number of findings associated with this surface */
  finding_count: number;
}

export type SurfacePageType =
  | 'homepage'
  | 'landing'
  | 'product'
  | 'category'
  | 'cart'
  | 'checkout'
  | 'pricing'
  | 'support'
  | 'policy'
  | 'account'
  | 'onboarding'
  | 'thank_you'
  | 'blog'
  | 'unknown';

export type SurfaceDiscoverySource =
  | 'static_crawl'
  | 'katana_crawl'
  | 'browser_verification'
  | 'snippet_observed'
  | 'shopify_landing';

/**
 * Surface variant — a variation of the same logical surface.
 */
export interface SurfaceVariant {
  /** Parent surface ID */
  surface_id: string;
  /** Variant identifier */
  variant_id: string;
  /** What makes this a variant (e.g. A/B test, query param) */
  variant_type: 'ab_test' | 'query_param' | 'experiment' | 'utm_decorated' | 'path_variant';
  /** Raw URL that produced this variant */
  raw_url: string;
  /** Session count for this variant */
  session_count: number;
}

// ── Canonical Milestone Taxonomy ──

/**
 * Canonical progression milestones — substrate for inference quality.
 * NOT customer-facing analytics metrics.
 */
export type CanonicalMilestone =
  | 'awareness_seen'
  | 'consideration_started'
  | 'intent_expressed'
  | 'conversion_started'
  | 'conversion_completed'
  | 'post_conversion_seen';

// ── Field Inventory (structural only, no values) ──

export type FieldKind =
  | 'email'
  | 'phone'
  | 'name'
  | 'company'
  | 'address'
  | 'cpf_cnpj_like'
  | 'password'
  | 'coupon'
  | 'card_like'
  | 'freeform_message'
  | 'other';

export interface FieldInventory {
  field_count: number;
  field_kinds: FieldKind[];
  has_sensitive_fields: boolean;
  has_password: boolean;
  has_card_like: boolean;
  has_freeform_message: boolean;
}

// ── Handoff Context ──

export interface HandoffContext {
  target_host: string;
  provider_guess: string | null;
  source_surface_id: string;
  returned: boolean;
  confirmation_after_return: boolean;
}

// ── Surface Pair (for oscillation detection) ──

export interface SurfacePair {
  surface_a: string;
  surface_b: string;
  oscillation_count: number;
  page_type_a: SurfacePageType;
  page_type_b: SurfacePageType;
}

// ── Session Aggregate ──

/**
 * Aggregated session behavioral summary.
 * NOT a raw event log — a compact behavioral interpretation.
 */
export interface SessionAggregate {
  session_id: string;
  env_id: string;
  /** Ordered surfaces visited */
  surface_progression: string[];  // surface_ids in order
  /** Attribution context */
  attribution: MultiTouchAttribution;
  /** Behavioral signals */
  checkout_reached: boolean;
  form_started: boolean;
  form_completed: boolean;
  support_opened: boolean;
  /**
   * Channels the visitor used to leave and talk to a human, deduped
   * per session: phone, sms, email, whatsapp, messenger,
   * instagram_dm, telegram, phone_copy.
   *
   * Separate from support_opened (which is label-classified and mixes
   * FAQ links in) and from handoff_started (which means a CHECKOUT
   * handoff and feeds trust-continuity). Overloading either would
   * corrupt a consumer that already exists.
   */
  contact_channels: string[];
  /** Did the visitor try to reach a human by any channel? */
  contact_started: boolean;
  policy_opened: boolean;
  backtrack_count: number;
  dead_click_count: number;
  max_scroll_depth: number;
  /** True when every page of the visit ran a snippet that reports
   *  `interaction`, so an empty interaction_kinds means the person did
   *  nothing. Absent or false means the snippet could not say. */
  interactions_measured?: boolean;
  /** What they did with their own hand: tap, scroll, swipe, key. */
  interaction_kinds?: string[];
  /** Duration */
  session_duration_ms: number;
  /** Navigation timing from the arrival's first heartbeat, or null when
   *  the visitor left before the load event fired. Null is itself
   *  information: it means the page never finished loading for them. */
  load_ms?: number | null;
  dom_ready_ms?: number | null;
  js_error_count?: number;
  resource_error_count?: number;
  /** Outcome */
  reached_thank_you: boolean;
  /** Timestamps */
  started_at: Date;
  ended_at: Date;

  // ── Phase 4B Hardening ──

  /** Milestone progression (highest milestone reached) */
  highest_milestone: CanonicalMilestone | null;
  /** Whether confirmation / success was observed */
  confirmation_seen: boolean;
  /** Time from session start to first commercial action (CTA click, checkout, form) */
  time_to_first_commercial_action_ms: number | null;
  /** Time from intent expressed to conversion start */
  time_intent_to_conversion_ms: number | null;
  /** Time from conversion start to confirmation */
  time_conversion_to_confirmation_ms: number | null;

  /** CTA operability */
  cta_viewed_count: number;
  cta_clicked_count: number;
  cta_rendered_late_count: number;

  /** Hesitation / friction patterns */
  hesitation_pause_count: number;
  rapid_backtrack_count: number;
  form_retry_count: number;
  input_focus_abandon_count: number;

  /** Field inventory (structural, no values) */
  field_inventories: FieldInventory[];
  /** Sensitive fields interacted then abandoned */
  sensitive_input_abandon_kinds: FieldKind[];

  /** Handoff continuity */
  handoff_started: boolean;
  handoff_returned: boolean;
  handoff_confirmed: boolean;
  handoff_target_host: string | null;

  /** Surface oscillation pairs detected */
  oscillation_pairs: SurfacePair[];

  /** Policy detour before conversion (policy opened while intent was expressed but before conversion) */
  policy_before_conversion: boolean;
  /** Pricing viewed then backtracked */
  pricing_then_backtrack: boolean;

  /** Journey type classification */
  journey_type: JourneyType | null;

  /** Form error count — friction signal from form_error events */
  form_errors?: number;
  /** Last page URL before session exit — drop-off analysis */
  last_exit_page?: string;

  // ── Wave 22.9 · Fase 0 — Ecommerce-derived aggregates ──
  //
  // Populated ONLY when the env's vertical is ecommerce (explicit
  // perceivedVertical OR path-evidence auto-detect via
  // packages/behavioral/ecommerce-semantics.ts::shouldApplyEcommerceSemantics).
  // Non-ecommerce sessions leave these undefined so downstream
  // narrators (SaaS/leadgen/etc.) don't gain ecommerce vocabulary
  // they can't ground in the data.
  //
  // Each signal derives from cta_click.label (regex) OR page path
  // (regex) — see ecommerce-semantics.ts::classifyCtaLabel/classifyPath.

  /** Count of cta_clicks classified as cart_add (label matched
   *  "Adicionar ao carrinho" / "Comprar agora" / etc). */
  cart_add_count?: number;
  /** Count of variant-selector clicks (label matched
   *  "Tamanho" / "Cor" / etc). */
  variant_toggle_count?: number;
  /** Count of coupon-apply clicks. Combined with form_retry_count
   *  gives the "coupon_retry_stuck" pattern. */
  coupon_apply_count?: number;
  /** Count of shipping-calculator clicks. */
  shipping_calc_count?: number;
  /** Count of page_enters into policy/trocas/devolução/faq/etc. */
  policy_visit_count?: number;
  /** True when the session hit a login/signup gate — used by the
   *  "forced_signup_gate" pattern. */
  signup_gate_hit?: boolean;
  /** True when the session reached a shipping step page. */
  shipping_step_reached?: boolean;
  /** True when the session reached a payment step page. */
  payment_step_reached?: boolean;
  /** Number of backtracks from checkout back to cart step —
   *  the "cart_oscillation" signal that surfaces revision anxiety. */
  cart_oscillation_count?: number;
  /**
   * True when the session viewed pricing THEN reached checkout
   * THEN backtracked to cart — a proxy for the "custo-surpresa no
   * total" story the checkout-optimization council seat identified
   * as the top ecom abandonment root cause.
   */
  pricing_delta_backtrack?: boolean;
}

export type JourneyType =
  | 'ecommerce'
  | 'lead_gen'
  | 'saas_onboarding'
  | 'support_reassurance'
  | 'checkout_billing'
  | 'informational';

// ── Surface Vitality ──

export interface SurfaceVitality {
  surface_id: string;
  is_live: boolean;
  last_heartbeat_at: Date | null;
  /** Aggregate timing from heartbeat */
  avg_dom_ready_ms: number | null;
  avg_load_ms: number | null;
  js_error_rate: number;  // errors per session
  resource_error_rate: number;
  session_count_24h: number;
  /** How many heartbeats the means above were computed from. */
  heartbeats_seen?: number;
}

// ── Funnel Model ──

export interface FunnelStep {
  surface_id: string;
  step_index: number;
  session_count: number;
  drop_off_rate: number;  // % that don't reach next step
  backtrack_rate: number; // % that go backwards
  avg_time_on_step_ms: number;
}

export interface FunnelAnalysis {
  funnel_id: string;
  steps: FunnelStep[];
  total_sessions: number;
  completion_rate: number;
}

// ── Behavioral Cohort Model ──

/**
 * Cohort-level behavioral slice — subset of BehavioralSessionPayload
 * metrics computed for a specific audience segment.
 *
 * Used by pixel-dependent workspaces (First Impression Revenue,
 * Acquisition Integrity, Mobile Revenue Exposure, etc.)
 */
export interface BehavioralCohortSlice {
  session_count: number;
  conversion_rate: number;
  checkout_reached_rate: number;
  avg_time_to_first_commercial_action_ms: number | null;
  avg_time_intent_to_conversion_ms: number | null;
  backtrack_rate: number;
  dead_click_rate: number;
  hesitation_pause_rate: number;
  form_retry_rate: number;
  input_focus_abandon_rate: number;
  cta_viewed_count: number;
  cta_clicked_count: number;
  cta_engagement_rate: number;
  cta_rendered_late_count: number;
  policy_opened_rate: number;
  policy_then_abandon_rate: number;
  support_opened_rate: number;
  sensitive_input_abandon_rate: number;
  sensitive_input_abandon_top_kinds: FieldKind[];
  surface_oscillation_rate: number;
  avg_surface_progression_length: number;
  milestone_awareness_count: number;
  milestone_consideration_count: number;
  milestone_intent_count: number;
  milestone_conversion_start_count: number;
  milestone_conversion_complete_count: number;
  handoff_without_return_rate: number;
  pricing_backtrack_rate: number;
  policy_detour_before_conversion_rate: number;
}

/**
 * Cohort-level behavioral breakdown — computed from SessionAggregate[].
 * Each slice contains the same metrics for a specific audience segment.
 */
export interface BehavioralCohortPayload {
  type: 'behavioral_cohort';
  /** Total sessions used to compute cohorts */
  total_session_count: number;
  cohorts: {
    /** First-time visitors (attribution.touch_count == 1) */
    first_session: BehavioralCohortSlice;
    /** Returning visitors (attribution.touch_count > 1) */
    returning: BehavioralCohortSlice;
    /** Paid traffic (has gclid, fbclid, or utm_campaign) */
    paid_traffic: BehavioralCohortSlice;
    /** Organic traffic (no paid markers) */
    organic_traffic: BehavioralCohortSlice;
    /** Mobile sessions */
    mobile: BehavioralCohortSlice;
    /** Desktop sessions */
    desktop: BehavioralCohortSlice;
  };
}
