import { Inference, makeRef, parseRef } from '../domain';
import { MultiPackResult } from '../workspace';
import { INFERENCE_TO_PACK } from './inference-to-pack';
export { INFERENCE_TO_PACK } from './inference-to-pack';
import { QuantifiedValueCase, ImpactSummary } from '../impact';
import { RootCause, GlobalAction } from '../intelligence';
import { COMPOUND_VERIFICATION_NOTE } from '../composites/compound-copy';
import { resolveCatalogLocale } from '../decision/action-title-catalog';
import type { PackEligibility } from '../classification';
import type { ConflictReport, ResolvedDecision } from '../decision/conflict-resolver';
import {
  FindingProjection,
  ActionProjection,
  WorkspaceProjection,
  WorkspaceProjectionType,
  WorkspaceCoherence,
  ConfidenceNarrative,
  ProjectionResult,
  SystemHealthIndicators,
  FindingTruthContext,
  FindingSuppressionContext,
  EngineTranslations,
  ChangeReportProjection,
  DecisionChangeProjection,
  PerspectiveGroup,
  RevenueMapEntry,
  CycleDeltaByPerspective,
  BraggingRights,
  deriveConfidenceTier,
} from './types';
import type { DecisionChange, CycleChangeReport } from '../change-detection/types';
import { lookupRemediation, lookupRemediationForAction } from './remediation-catalog';
import { splitTitleIntoSteps } from './split-title';

// ──────────────────────────────────────────────
// Projection Engine
//
// Transforms MultiPackResult → UI-ready projections.
// Deterministic. No logic. Pure mapping.
// ──────────────────────────────────────────────


// Wave 3.10 Fase 3 — Root causes that belong to the copy alignment context.
// Used by the (future) copy_alignment workspace to pull findings from
// BOTH the copy-strategy root causes AND the ad-message-match root cause.
// This set is also consumed by CopyAlignment.tsx (when it exists) to render
// ad-mismatch findings in the "Top Issues" section with an "Ad mismatch" badge.
export const COPY_STRATEGY_ROOT_CAUSES = new Set([
  'copy_funnel_misalignment',
  'value_proposition_buried',
  'trust_copy_absent_at_decision',
  'social_proof_ineffective',
  'cta_competing_or_unclear',
  'objection_unaddressed',
  'copy_cross_page_inconsistent',
  'ad_landing_promise_gap',  // Wave 3.10 Fase 3: ad-message-match integration
]);

// Wave 4.7: Human-readable titles for compound finding types
const COMPOUND_TYPE_TITLES: Record<string, string> = {
  security_revenue_chain: 'A problem at a sensitive point, and sales tracking has gaps',
  ad_promise_reality_behavior: 'Your ad promises something your landing page doesn\'t deliver',
  trust_hesitation_revenue: 'Missing trust signals are causing checkout abandonment',
  post_purchase_chain: 'What happens after the purchase is not clear',
  brand_impersonation_revenue: 'Active brand impersonation is eroding trust',
  security_trust_double_exposure: 'Security weakness is eroding buyer trust on two fronts',
  security_chargeback_compound: 'Security gaps are creating chargeback exposure',
  copy_conversion_paralysis: 'Unclear copy is freezing buyers before conversion',
  copy_pricing_confusion: 'Pricing page copy is creating confusion and drop-off',
  vertical_saas_trial_trust: 'Trial experience lacks trust signals for SaaS buyers',
  vertical_ecommerce_size_returns: 'Sizing uncertainty is driving returns and refunds',
  vertical_food_friction_chain: 'Ordering friction is losing impatient customers',
  performance_conversion_bleed: 'Slow pages are bleeding conversion at every step',
  mobile_revenue_compound: 'Mobile experience is compounding revenue loss',
  stale_content_trust_erosion: 'Outdated content is eroding buyer trust',
  freshness_brand_decay: 'Content decay is weakening brand perception',
  invisible_commercial_pages: 'Commercial pages are invisible to search and AI',
  seo_conversion_misalignment: 'SEO content attracts traffic that doesn\'t convert',
  exposed_infrastructure_risk: 'Exposed infrastructure is creating security risk',
  subdomain_trust_fragmentation: 'Subdomain sprawl is fragmenting brand trust',
};

// Inference → typical page surface
const INFERENCE_SURFACES: Record<string, string> = {
  trust_boundary_crossed: '/checkout',
  policy_gap: '/policies',
  checkout_integrity: '/checkout',
  revenue_path_fragile: '/cart → /checkout',
  measurement_coverage: '/ (sitewide)',
  conversion_flow_fragmented: '/cart → /checkout',
  friction_on_critical_path: '/pricing → /checkout',
  revenue_leakage: '/checkout',
  trust_break_in_checkout: '/checkout',
  measurement_blindspot: '/checkout → /thank-you',
  unclear_conversion_intent: '/ → /pricing',
  refund_policy_gap: '/policies',
  support_unreachable: '/contact',
  expectation_misalignment: '/pricing → /checkout',
  dispute_risk_elevated: '/ (sitewide)',
  // SaaS
  activation_blocked: '/app (onboarding)',
  activation_friction_high: '/app (onboarding)',
  unclear_next_step: '/app (onboarding)',
  empty_state_without_guidance: '/app (in-product)',
  navigation_overcomplex: '/app (navigation)',
  feature_discovery_poor: '/app (in-product)',
  upgrade_invisible: '/app (billing)',
  upgrade_timing_wrong: '/app (billing)',
  no_expansion_path: '/app (billing)',
  landing_app_mismatch: '/ → /app (cross-surface)',
  // Phase 30: New findings
  critical_path_broken: '/checkout, /cart, /pricing',
  form_data_leaves_domain: '/checkout → external',
  checkout_provider_fragmented: '/checkout',
  // Phase 30B: Extended findings
  redirect_chain_erodes_checkout_trust: '/ → /checkout (redirect chain)',
  commercial_journey_language_break: '/ → /checkout (language switch)',
  commercial_pages_disconnected: '/checkout, /pricing (orphaned)',
  untrusted_embeds_near_purchase: '/checkout (embedded content)',
  platform_checkout_risk_unaddressed: '/checkout (platform-specific)',
  post_purchase_confirmation_absent: '/checkout → post-purchase',
  high_intent_surfaces_blind: '/checkout, /cart (measurement gap)',
  revenue_path_regressed: '/ (sitewide regression)',
  // Phase 2
  refund_terms_too_thin: '/policies (refund)',
  support_hidden_at_purchase: '/checkout (support gap)',
  trust_surface_too_thin: '/ → /checkout (trust surface)',
  tracking_stack_gaps: '/ (sitewide measurement)',
  consent_undermining_measurement: '/ (consent × analytics)',
  // Phase 2B
  mobile_commercial_path_blocked: '/ → /checkout (mobile)',
  mobile_trust_weaker_than_desktop: '/checkout (mobile trust)',
  runtime_errors_interrupt_purchase: '/checkout (runtime)',
  runtime_measurement_broken: '/checkout (runtime measurement)',
  secondary_flows_bypass_trust_path: '/checkout (alternate flow)',
  // Phase 2C
  refund_process_unclear: '/policies (refund process)',
  post_purchase_proof_too_weak: '/thank-you (confirmation)',
  support_reassurance_too_late: '/checkout, /pricing (support gap)',
  reassurance_routes_disconnected: '/help, /faq (disconnected)',
  alternate_flows_unmeasured: '/checkout (untracked alternate)',
  runtime_breaking_reassurance: '/checkout (widget failure)',
  checkout_provider_path_weak: '/checkout → external (provider)',
  trust_and_measurement_both_absent: '/ (compound trust+measurement)',
  // Phase 3A
  payment_surface_compromised: '/checkout (script exposure)',
  channel_traffic_divertible: '/ (channel diversion)',
  commerce_operations_exposed: '/ (operational exposure)',
  traffic_landing_low_trust_posture: '/ (trust posture)',
  channel_compromise_visible: '/ (multi-exposure pattern)',
  commercial_path_abuse_friendly: '/api (abuse conditions)',
  checkout_trust_brittle_infrastructure: '/checkout (brittle infrastructure)',
  economic_exploitation_active: '/cart, /checkout (business-logic abuse)',
  // Phase 3B
  promotion_logic_exposed: '/coupon, /discount, /promo (deep discovery)',
  cart_variant_weak_control: '/cart, /checkout (alternate variants)',
  hidden_discount_refund_route: '/discount, /refund (hidden routes)',
  guessable_business_endpoint: '/api, /order, /billing (guessable)',
  alternate_pricing_safeguard_bypass: '/checkout (alternate pricing path)',
  js_discovered_purchase_variant: '/checkout (JS-discovered variant)',
  dynamic_route_weak_control: '/ (dynamic routes, weak governance)',
  hidden_support_burden: '/help, /support (disconnected from journey)',
  alternate_variant_control_breakdown: '/checkout (compound control failure)',
  deep_commerce_exploitation_risk: '/cart, /checkout, /api (deep exploitation)',
  // Phase 2D
  checkout_api_latency_degraded: '/checkout (API latency)',
  commercial_pages_slow: '/checkout, /cart, /pricing (runtime)',
  paid_landing_overloaded: '/ (landing page runtime)',
  third_party_weight_delays_trust: '/checkout, /pricing (third-party weight)',
  checkout_brittle_third_party: '/checkout (dependency reliability)',
  purchase_blocked_failing_requests: '/checkout (request failures)',
  measurement_breaks_revenue_path: '/checkout, /cart (measurement runtime)',
  purchase_before_deps_ready: '/checkout (dependency sequencing)',
  trust_assets_late_load: '/checkout (trust timing)',
  mobile_heavy_runtime_chain: '/checkout (mobile runtime)',
  mobile_trust_payment_deps_failing: '/checkout (mobile dependencies)',
  trust_surfaces_unstable_deps: '/ (trust dependency reliability)',
  // Phase 3E: Discoverability
  commercial_pages_weak_search_representation: '/checkout, /pricing, /product (search snippets)',
  social_previews_fail_commercial_value: '/product, /pricing (social sharing)',
  brand_inconsistent_across_surfaces: '/ (sitewide brand consistency)',
  commercial_pages_unlikely_indexed: '/checkout, /product, /pricing (indexing)',
  weak_semantic_intent_signals: '/product, /pricing (structured data)',
  previews_disconnected_from_conversion: '/ (preview content mismatch)',
  commercial_pages_not_exposed_for_discovery: '/product, /pricing (internal linking)',
  // Phase 3E: Brand integrity
  lookalike_domain_competing_for_traffic: '/ (external brand domains)',
  external_sites_mimicking_brand: '/ (external impersonation)',
  brand_traffic_exposed_to_deceptive_surfaces: '/ (typosquat domains)',
  suspicious_domains_capturing_purchase_intent: '/ (impostor storefronts)',
  customers_exposed_to_phishing_surfaces: '/ (phishing domains)',
  brand_presence_diluted_across_variants: '/ (domain variant fragmentation)',
  // Phase 4B
  policy_view_then_abandonment: '/policy → abandonment (behavioral)',
  high_intent_detour_before_abandonment: '/checkout → /faq → abandonment (behavioral)',
  support_discovered_too_late_to_convert: '/checkout → /support (behavioral)',
  cta_visible_but_behaviorally_dead: '/ (CTA engagement, behavioral)',
  purchase_hesitation_with_backtrack: '/checkout → backtrack (behavioral)',
  critical_step_retries_before_abandonment: '/checkout (retries, behavioral)',
  mobile_fails_first_commercial_action: '/ (mobile entry, behavioral)',
  funnel_step_alive_but_not_advancing: '/ (funnel bottleneck, behavioral)',
  // Phase 4B Hardening
  hesitation_before_conversion_missing_trust: '/checkout, /pricing (CTA hesitation, behavioral)',
  pricing_hesitation_unclear_value: '/pricing → /product (backtrack, behavioral)',
  policy_detour_before_conversion: '/checkout → /policy → abandonment (behavioral)',
  cta_viewed_not_engaged: '/ (CTA visibility vs engagement, behavioral)',
  sensitive_input_abandonment: '/checkout, /contact (input abandonment, behavioral)',
  form_excessive_fields_before_conversion: '/checkout, /contact (form friction, behavioral)',
  form_submission_retry_friction: '/checkout, /contact (form retry, behavioral)',
  surface_oscillation_before_dropoff: '/ (oscillation between surfaces, behavioral)',
  conversion_final_step_retry: '/checkout (final step retry, behavioral)',
  cta_late_availability_delays_action: '/ (CTA render timing, behavioral)',
  checkout_abandon_no_feedback: '/checkout (immediate abandon, behavioral)',
  sensitive_input_perceived_risk_dropoff: '/checkout, /billing (sensitive field dropoff, behavioral)',
  // Wave 3.3: Security posture
  security_header_weakness: '/ (sitewide security headers)',
  mixed_content_exposure: '/checkout, /cart (mixed content)',
  sensitive_endpoint_exposed: '/ (exposed files and endpoints)',
  // Wave 3.3 expansion: cybersecurity pack
  checkout_script_hijack_risk: '/checkout, /payment (external scripts)',
  buyer_session_theft_risk: '/checkout, /cart, /account (cookie security)',
  checkout_clickjack_risk: '/checkout, /payment (clickjack protection)',
  payment_data_unencrypted: '/checkout, /payment (form targets)',
  error_page_information_leak: '/ (error responses)',
  email_deliverability_risk: '/ (sitewide email infrastructure)',
  cors_misconfiguration_risk: '/checkout, /cart, /payment (CORS headers)',
  rate_limiting_absent_on_commerce: '/checkout, /cart, /api (rate limiting)',
  predictable_order_urls: '/order, /invoice, /account (sequential URLs)',
  // Wave 3.1 Tier 2: LLM enrichment findings
  social_proof_generic: '/ (testimonials, reviews)',
  form_error_messages_unhelpful: '/checkout, /contact (form errors)',
  onboarding_no_quick_win: '/app (onboarding)',
  // Tier 1 Copy Analysis
  checkout_trust_language_absent: '/checkout, /cart, /payment (trust language)',
  cta_clarity_weak_on_commercial: '/, /product, /pricing, /checkout (CTA clarity)',
  product_page_copy_generic: '/product, /item, /p (product copy)',
  pricing_page_framing_unclear: '/pricing, /plans (plan framing)',
  // Phase 4A: Commerce context
  checkout_abandonment_revenue_leak: '/checkout (abandonment)',
  promoted_product_out_of_stock: '/products (inventory)',
  high_refund_rate_eroding_revenue: '/orders (refunds)',
  single_payment_gateway_risk: '/checkout (payments)',
  discount_abuse_pattern: '/cart, /checkout (discounts)',
  ad_spend_platform_concentration_risk: 'Meta Ads / Google Ads (acquisition)',
  ads_without_conversion_visibility: 'Meta Ads / Google Ads (attribution)',
  ad_creative_dead_destination: 'Meta Ads / Google Ads (dead link)',
  ad_creative_landing_trust_gap: 'Meta Ads / Google Ads → checkout/landing',
  ad_creative_form_friction_waste: 'Meta Ads / Google Ads → checkout/forms',
  ad_creative_mobile_checkout_degraded: 'Meta Ads / Google Ads → mobile path',
  ad_creative_message_mismatch: 'Meta Ads / Google Ads → landing page copy',
  low_repeat_purchase_rate: '/store (retention)',
  dead_weight_products: '/products (catalog)',
  // Wave 8.1: Payment Health & Involuntary Churn
  failed_payment_revenue_drain: 'Stripe (failed payments)',
  subscriber_churn_unsustainable: 'Stripe (subscriber churn)',
  payment_diversity_insufficient: 'Stripe (payment gateway)',
  // Wave 3.10: Copy alignment
  value_proposition_buried: '/, /product, /pricing (hero section)',
  social_proof_ineffective: '/, /product (testimonials & social proof)',
  objection_unaddressed: '/pricing, /checkout (objection handling)',
  cta_competing_or_unclear: '/, /product, /pricing (CTAs)',
  trust_copy_absent_at_decision: '/checkout, /pricing (trust language)',
  copy_funnel_misalignment: '/ → /pricing → /checkout (funnel copy)',
  copy_cross_page_inconsistent: '/ (cross-page messaging)',
  // Wave 3.10 Fase 4: Polish enrichments
  localization_persuasion_lost: '/en, /es, /fr (translated pages)',
  micro_copy_friction_high: '/contact, /signup, /app (forms & micro-copy)',
  seo_conversion_conflict: '/, /product, /pricing (SEO vs conversion)',
  copy_stale_references: '/ (sitewide content freshness)',
  // Triple-source cross-domain findings
  brand_trust_cliff_at_payment: '/ → /checkout (domain handoff)',
  ad_landing_experience_disconnect: '/ (meta tags vs page content)',
  checkout_form_mobile_hostile: '/checkout (mobile form)',
  pricing_page_complexity_paralysis: '/pricing, /planos (choice overload)',
  support_promise_impossible_to_fulfill: '/support, /contact (SLA vs reality)',
  trust_journey_inconsistency: '/ → /checkout (trust signal gap)',
  multilingual_conversion_leak: '/ → /checkout (language switch)',
  // Vertical-specific findings — Fashion/E-commerce
  size_guide_missing: '/product, /shop',
  product_images_insufficient: '/product, /shop',
  no_urgency_indicators: '/product, /shop',
  cross_sell_absent: '/product, /shop',
  return_policy_not_on_product: '/product, /shop',
  shipping_cost_revealed_late: '/product, /cart, /checkout',
  guest_checkout_absent: '/checkout, /cart',
  demand_capture_absent: '/, /product',
  // Wave 27 BR D2C
  pix_discount_not_visible: '/, /product, /cart, /checkout',
  whatsapp_attribution_missing: '/',
  whatsapp_personal_number_no_sla: '/',
  installment_not_visible: '/, /product, /cart, /checkout',
  whatsapp_buried_in_footer: '/',
  reviews_low_specificity: '/product',
  customer_photos_absent_in_reviews: '/product',
  mobile_sticky_cta_absent: '/, /product',
  // Wave 27 BR SaaS B2B
  customer_proof_minimal: '/, /customers, /pricing',
  signup_no_card_claim_missing: '/, /signup, /pricing',
  security_compliance_signal_absent: '/, /pricing, /trust',
  pricing_usd_only_for_br_site: '/pricing',
  // Vertical-specific findings — SaaS
  no_free_trial_offered: '/, /pricing',
  integration_ecosystem_invisible: '/, /pricing',
  changelog_stale_or_missing: '/, /pricing',
  annual_discount_not_highlighted: '/, /pricing',
  no_product_screenshot_visible: '/, /pricing',
  // Vertical-specific findings — Food/Restaurant
  menu_requires_signup: '/menu, /cardapio',
  no_food_photos: '/menu, /cardapio',
  delivery_area_unclear: '/menu, /cardapio',
  delivery_time_not_shown: '/menu, /cardapio',
  allergen_info_missing: '/menu, /cardapio',
  // Vertical-specific findings — Local service (appointment-driven)
  booking_absent_or_phone_only: '/agendar, /agendamento',
  contact_friction_high: '/, /contato',
  booking_intake_excessive: '/agendar, /contato',
  service_pricing_opaque: '/, /servicos',
  // Vertical-specific findings — Professional (credential-driven)
  credentials_not_visible: '/, /sobre',
  no_consultation_cta: '/, /contato',
  team_expertise_invisible: '/, /sobre, /equipe',
  // Vertical-specific findings — Infoproduct (digital course/product)
  no_proof_of_result: '/, /curso',
  guarantee_invisible: '/, /checkout',
  no_payment_options: '/, /checkout',
  no_curriculum_visible: '/, /curso',
  // Vertical-specific findings — Health/Beauty
  ingredients_not_listed: '/product, /shop',
  no_clinical_endorsement: '/product, /shop',
  usage_instructions_absent: '/product, /shop',
  subscription_not_offered: '/product, /shop',
  no_results_evidence: '/product, /shop',
  // Vertical-specific findings — Education
  curriculum_not_visible: '/, /curso, /course',
  instructor_credentials_missing: '/, /curso, /course',
  completion_certificate_absent: '/, /curso, /course',
  time_commitment_unclear: '/, /curso, /course',
  no_sample_content: '/, /curso, /course',
  // Vertical-specific findings — B2B Services
  no_case_study_with_metrics: '/, /contact, /services',
  methodology_not_explained: '/, /contact, /services',
  enterprise_signals_missing: '/, /contact, /services',
  contact_form_excessive_fields: '/, /contact, /services',
  response_time_not_promised: '/, /contact, /services',
  // Cross-domain: Static + LLM correlation findings
  meta_promise_content_mismatch: '/ (meta vs page content)',
  pricing_terms_contradictory: '/pricing, /product (price inconsistency)',
  urgency_claim_unverifiable: '/, /product, /pricing (fake urgency)',
  value_prop_diluted_by_navigation: '/ (homepage value propositions)',
  checkout_copy_creates_anxiety: '/checkout, /cart (anxiety copy)',
  faq_answers_wrong_questions: '/faq, /help (objection coverage)',
  testimonials_feel_fabricated: '/, /product (testimonials)',
  // Wave 9: Subdomain discovery findings
  staging_environment_publicly_accessible: 'staging.*, dev.*, test.* (subdomain)',
  admin_panel_exposed_to_internet: 'admin.*, panel.*, dashboard.* (subdomain)',
  subdomain_brand_visual_fragmentation: '*.domain (multiple subdomains)',
  app_subdomain_disconnected_from_site: 'app.*, portal.*, my.* (subdomain)',
  whatsapp_channel_disconnected: 'wa.*, whatsapp.*, zap.* (subdomain)',
  multiple_payment_subdomains_fragmenting_trust: 'pay.*, checkout.*, secure.* (subdomain)',
  // Static + Playwright cross-domain findings
  form_submit_unreachable_mobile: '/contact, /checkout (long form, mobile)',
  trust_badges_invisible_at_checkout: '/checkout (trust badges below fold)',
  navigation_traps_commercial_flow: '/blog, /about → dead-end (no CTA back)',
  social_proof_loads_too_late: '/, /product (lazy-loaded testimonials)',
  consent_banner_obscures_first_action: '/ (consent banner × CTA overlap)',
  price_hidden_behind_interaction: '/pricing, /plans (no static price)',
  // Funnel journey — Moment 1: First Impression
  hero_outcome_absent: '/',
  cognitive_load_first_screen: '/',
  primary_cta_delayed: '/',
  specificity_deficit: '/',
  // Funnel journey — Moment 2: Consideration
  proof_of_work_missing: '/, /about, /features, /support',
  navigation_dead_ends: '/, /about, /features, /support',
  page_depth_before_conversion: '/, /about, /features, /support',
  feature_benefit_disconnect: '/, /about, /features, /support',
  comparison_absent: '/, /about, /features, /support',
  objection_echo_chamber: '/, /about, /features, /support',
  social_channels_decorative: '/, /about, /features, /support',
  // Funnel journey — Moment 3: Decision
  pricing_without_context: '/pricing, /checkout',
  checkout_identity_break: '/pricing, /checkout',
  payment_options_invisible: '/pricing, /checkout',
  guarantee_invisible_at_decision: '/pricing, /checkout',
  urgency_mechanics_absent: '/pricing, /checkout',
  // Funnel journey — Moment 4: Post-purchase
  first_value_path_unclear: '/app, /dashboard',
  support_response_expectation_gap: '/app, /dashboard',
  billing_transparency_absent: '/app, /dashboard',
  // Funnel journey — Moment 5: Expansion
  upgrade_value_gap: '/pricing, /account',
  referral_path_nonexistent: '/pricing, /account',
  success_story_feedback_loop_broken: '/pricing, /account',
  // Funnel journey — Cross-journey
  tone_shift_across_journey: '/ (sitewide)',
  mobile_journey_friction_compound: '/ (sitewide)',
  trust_gradient_inverted: '/ (sitewide)',
};

// Human-readable titles for inference findings
// Phase 30: Every title rewritten for commercial sharpness
export const INFERENCE_TITLES: Record<string, string> = {
  // ── Vertical: Local service ─────────────────────
  booking_absent_or_phone_only: 'No online booking: people who won\'t call give up',
  contact_friction_high: 'No quick way to get in touch: local customers can\'t find how to reach you',
  booking_intake_excessive: 'Your booking form asks for too many fields',
  service_pricing_opaque: 'No hint of price: customers assume it\'s expensive and leave',
  credentials_not_visible: 'No visible credentials: buyers don\'t trust you enough to hire you',
  no_consultation_cta: 'No clear way to get started: interested visitors leave without becoming leads',
  team_expertise_invisible: 'The people who do the work are invisible, and so is their authority',
  no_proof_of_result: 'No proof of results: the promise doesn\'t convince',
  guarantee_invisible: 'No guarantee: "what if it doesn\'t work?" kills the purchase',
  no_payment_options: 'No installments in sight: the full price stops the buyer',
  no_curriculum_visible: 'Course content isn\'t shown: buyers can\'t justify the price',
  // ── Scale Readiness ─────────────────────────────
  trust_boundary_crossed: 'Buyers get sent to a different domain at checkout',
  policy_gap: 'Your store has no visible refund or privacy policy',
  checkout_integrity: 'Your checkout is falling apart in places buyers notice',
  revenue_path_fragile: 'Your checkout will break when traffic picks up',
  measurement_coverage: "You can't see what's working because tracking is missing",
  // ── Revenue Integrity ───────────────────────────
  conversion_flow_fragmented: 'Buyers get bounced between domains before they can pay',
  friction_on_critical_path: 'Obstacles between your buyers and the checkout button',
  revenue_leakage: "You're losing sales on the way to checkout",
  trust_break_in_checkout: "Nothing reassures buyers when they're about to pay",
  measurement_blindspot: "You're flying blind on the pages that make you money",
  unclear_conversion_intent: "Visitors can't tell what you want them to do",
  // ── Chargeback Resilience ───────────────────────
  refund_policy_gap: "Buyers can't find your refund or return rules",
  support_unreachable: "Buyers can't find a way to contact you",
  expectation_misalignment: 'Buyers reach checkout expecting something different than what they get',
  dispute_risk_elevated: 'Your store has multiple red flags that trigger chargebacks',
  // ── Copy Alignment (Wave 3.10) ─────────────────
  value_proposition_buried: 'Your value proposition is buried or invisible to visitors',
  social_proof_ineffective: 'Social proof is generic or missing where it matters',
  objection_unaddressed: 'Buyer objections go unanswered on commercial pages',
  cta_competing_or_unclear: 'Too many CTAs compete for attention. Visitors choose none',
  trust_copy_absent_at_decision: 'No trust language where buyers make their purchase decision',
  copy_funnel_misalignment: 'Copy tone and message do not match the funnel stage',
  copy_cross_page_inconsistent: 'Messaging contradicts itself across pages',
  // Wave 3.10 Fase 4: Polish enrichments
  localization_persuasion_lost: 'Translated pages lost their persuasive power',
  micro_copy_friction_high: 'Form labels, buttons, and error messages create friction',
  seo_conversion_conflict: 'Pages optimized for Google, not for buyers',
  copy_stale_references: 'Outdated content signals neglect to buyers',
  // Wave 8.3: Content Freshness & Decay
  social_proof_expired: 'Your social proof shows stale dates and outdated metrics',
  commercial_page_stale: 'Your commercial pages contain outdated content that signals neglect',
  pricing_page_outdated: 'Your pricing page has expired offers or stale competitive claims',
  content_decay_progression: 'Content freshness is degrading across multiple audit cycles',
  // ── SaaS Growth Readiness ───────────────────────
  activation_blocked: 'New users get stuck before they ever see your product work',
  activation_friction_high: 'Your onboarding is losing trials before they become customers',
  unclear_next_step: "New signups don't know what to do first",
  empty_state_without_guidance: 'New users hit blank screens and give up early',
  navigation_overcomplex: "Your main features are hidden in your app's menus",
  feature_discovery_poor: "Customers never find the features they're paying for",
  upgrade_invisible: "Customers never see a way to upgrade when they're ready to",
  upgrade_timing_wrong: 'You ask customers to upgrade before they see the value',
  no_expansion_path: 'Free users have no way to become paying customers on their own',
  landing_app_mismatch: "Your landing page promises something your app doesn't deliver",
  // ── Phase 30: New findings ──────────────────────
  critical_path_broken: 'Pages that make you money are broken or missing',
  form_data_leaves_domain: "Buyer info is being sent to a site you don't control",
  checkout_provider_fragmented: 'Your checkout uses multiple payment systems that confuse buyers',
  // ── Phase 30B: Extended findings ──────────────
  redirect_chain_erodes_checkout_trust: 'Buyers bounce through multiple URLs before they can pay',
  commercial_journey_language_break: 'Buyers see the site switch languages mid-purchase',
  commercial_pages_disconnected: "Your product pages aren't linked to the rest of your site",
  untrusted_embeds_near_purchase: 'Strange third-party widgets appear right where buyers pay',
  platform_checkout_risk_unaddressed: "Your platform has known checkout issues you haven't fixed",
  post_purchase_confirmation_absent: 'Buyers leave checkout without a receipt or return info',
  high_intent_surfaces_blind: "You can't see what buyers do on pages where they're ready to buy",
  revenue_path_regressed: 'Your checkout is in worse shape than it was last time',
  // Phase 2
  refund_terms_too_thin: 'Your refund terms are too vague to prevent disputes',
  support_hidden_at_purchase: "Buyers can't find help exactly when they're about to buy",
  trust_surface_too_thin: "Nothing reassures buyers on the pages where they're ready to buy",
  tracking_stack_gaps: 'Tracking is missing on the pages you most need to measure',
  consent_undermining_measurement: 'Your cookie banner is quietly breaking your analytics',
  // Phase 2B
  mobile_commercial_path_blocked: "Mobile buyers can't reach your product pages from the menu",
  mobile_trust_weaker_than_desktop: 'Mobile buyers see less reassurance than desktop buyers',
  runtime_errors_interrupt_purchase: 'Errors are crashing your checkout while buyers are in it',
  runtime_measurement_broken: 'Errors are breaking your analytics on your top-selling pages',
  secondary_flows_bypass_trust_path: 'Some purchase routes skip the reassurance buyers need',
  // Phase 2C
  refund_process_unclear: "Buyers don't know how to get a refund when they need one",
  post_purchase_proof_too_weak: "After buying, customers don't get enough proof to trust the order",
  support_reassurance_too_late: 'Help and FAQs only show up after buyers have already hesitated',
  reassurance_routes_disconnected: "Your FAQ and help pages aren't linked from product pages",
  alternate_flows_unmeasured: 'Some purchase paths run without any tracking at all',
  runtime_breaking_reassurance: 'Errors break your help widgets right when buyers hesitate',
  checkout_provider_path_weak: 'Your checkout uses a less-trusted payment route than it should',
  trust_and_measurement_both_absent: 'On some product pages you have no reassurance and no tracking',
  // Phase 3A: Channel integrity
  payment_surface_compromised: 'Outside scripts can tamper with your checkout page',
  channel_traffic_divertible: 'Attackers can redirect your customers somewhere else',
  commerce_operations_exposed: 'Your admin pages are visible to the public on your store',
  traffic_landing_low_trust_posture: 'Your ad clicks land on pages that look sketchy to buyers',
  channel_compromise_visible: 'Your site shows signs of being compromised that scare off buyers',
  commercial_path_abuse_friendly: 'Your checkout is easy to exploit for fraud',
  checkout_trust_brittle_infrastructure: 'Your checkout depends on free services that often break',
  economic_exploitation_active: 'Your store is being gamed to lose money on purpose',
  // Phase 3B: Deep discovery findings
  promotion_logic_exposed: 'Buyers can abuse your discount codes to pay less than intended',
  cart_variant_weak_control: 'Some cart options let buyers pay less than they should',
  hidden_discount_refund_route: "Hidden pages let buyers get discounts or refunds they shouldn't",
  guessable_business_endpoint: 'Attackers can guess the URLs to your most important store actions',
  alternate_pricing_safeguard_bypass: 'Some purchase routes skip your pricing rules',
  js_discovered_purchase_variant: 'Buried checkout paths run without your normal protections',
  dynamic_route_weak_control: 'Hidden checkout paths have fewer safeguards than your main one',
  hidden_support_burden: 'Your support flows make buyers do more work, not less',
  alternate_variant_control_breakdown: 'On secondary checkout routes, nothing works like it should',
  deep_commerce_exploitation_risk: 'Buried pages on your site are easier to exploit than the main checkout',
  // Phase 2D: Network analysis findings
  checkout_api_latency_degraded: 'Your checkout is slow and buyers are giving up',
  commercial_pages_slow: 'Your product and checkout pages are slower than the rest of your site',
  paid_landing_overloaded: 'Your ad landing pages are too heavy. Buyers leave before acting',
  third_party_weight_delays_trust: 'Outside scripts are making your site load slowly',
  checkout_brittle_third_party: 'Your checkout breaks when outside services have a bad day',
  purchase_blocked_failing_requests: "Buyers can't complete purchases because outside services are failing",
  measurement_breaks_revenue_path: 'Your tracking stops working on the pages that make you money',
  purchase_before_deps_ready: 'Buyers can click Buy before your checkout is fully loaded',
  trust_assets_late_load: 'Your trust badges and reviews load too late to reassure buyers',
  mobile_heavy_runtime_chain: 'Mobile buyers struggle because your site is too heavy for their phones',
  mobile_trust_payment_deps_failing: "On mobile, your support, payment, or trust widgets don't load",
  trust_surfaces_unstable_deps: 'Your review and trust widgets depend on shaky outside services',
  // Phase 3E: Discoverability findings
  commercial_pages_weak_search_representation: 'Your best pages barely show up in Google results',
  social_previews_fail_commercial_value: "When your links get shared, they don't show what you sell",
  brand_inconsistent_across_surfaces: 'Your brand looks different on Google, Facebook, and WhatsApp',
  commercial_pages_unlikely_indexed: "Google probably isn't finding your product pages",
  weak_semantic_intent_signals: "Google and ChatGPT can't tell what your pages are about",
  previews_disconnected_from_conversion: "Your Google and social previews don't push people to buy",
  commercial_pages_not_exposed_for_discovery: 'Your best pages are hidden from Google and AI search',
  // Phase 3E: Brand integrity findings
  lookalike_domain_competing_for_traffic: "Copycat websites are stealing your brand's visitors",
  external_sites_mimicking_brand: 'Other sites are pretending to be your brand',
  brand_traffic_exposed_to_deceptive_surfaces: 'People searching for your brand land on scammy sites',
  suspicious_domains_capturing_purchase_intent: 'Shady websites are catching buyers who meant to shop with you',
  customers_exposed_to_phishing_surfaces: 'Your customers could fall for phishing sites pretending to be you',
  brand_presence_diluted_across_variants: 'Your brand is split across too many similar domains',
  // Phase 4B: Behavioral intelligence findings
  policy_view_then_abandonment: 'Buyers read your refund policy, then leave without buying',
  high_intent_detour_before_abandonment: 'Buyers ready to buy detour into FAQs, then leave',
  support_discovered_too_late_to_convert: 'Buyers find your help page only after deciding to leave',
  cta_visible_but_behaviorally_dead: 'Your main buy button is visible but nobody clicks it',
  purchase_hesitation_with_backtrack: 'Buyers pause at checkout and go read your policies',
  critical_step_retries_before_abandonment: 'Buyers retry a step several times, then give up',
  mobile_fails_first_commercial_action: "Mobile buyers can't get past the first step on your site",
  funnel_step_alive_but_not_advancing: 'A step in your buying flow loads fine but nobody gets past it',
  // Phase 4B Hardening: 12 new behavioral findings
  hesitation_before_conversion_missing_trust: 'Buyers hesitate at checkout because nothing reassures them',
  pricing_hesitation_unclear_value: "Visitors stall on your pricing page because the value isn't clear",
  policy_detour_before_conversion: 'Buyers open your policies right before buying, then hesitate',
  cta_viewed_not_engaged: "Buyers see your main button but don't click it",
  sensitive_input_abandonment: 'Buyers leave when they hit a field that feels intrusive',
  form_excessive_fields_before_conversion: 'Your forms ask for too much before the buyer can pay',
  form_submission_retry_friction: 'Buyers have to submit the same form several times before it works',
  surface_oscillation_before_dropoff: 'Buyers bounce between pages trying to decide, then leave',
  conversion_final_step_retry: 'Buyers have to retry the final step to complete a purchase',
  cta_late_availability_delays_action: 'Your main button loads too late and buyers give up waiting',
  checkout_abandon_no_feedback: 'Buyers start checkout, see no progress, and bail',
  sensitive_input_perceived_risk_dropoff: 'Buyers enter their info, get nervous, and close the tab',
  // Wave 3.3: Security posture
  security_header_weakness: 'Browsers signal your site as unsafe to buyers',
  mixed_content_exposure: 'Checkout silently breaks for some visitors',
  sensitive_endpoint_exposed: 'Infrastructure credentials are one search away',
  // Wave 3.3 expansion: cybersecurity pack
  checkout_script_hijack_risk: 'Your checkout can be hijacked by compromised scripts',
  buyer_session_theft_risk: 'Buyer sessions can be stolen on your commercial pages',
  checkout_clickjack_risk: 'Your checkout page can be faked inside another site',
  payment_data_unencrypted: 'Payment data crosses an unencrypted boundary',
  error_page_information_leak: 'Your error pages help attackers map your system',
  email_deliverability_risk: 'Your order confirmation emails don\'t reach the buyer',
  cors_misconfiguration_risk: 'Malicious sites can make purchases on behalf of your customers',
  rate_limiting_absent_on_commerce: 'Fraud bots can test stolen cards on your checkout without limits',
  predictable_order_urls: 'Anyone can access your customers\' order data',
  // Wave 3.1 Tier 2: LLM enrichment findings
  social_proof_generic: "Your testimonials don't convince because they say nothing specific",
  form_error_messages_unhelpful: 'Your forms drive buyers away when they make a mistake',
  onboarding_no_quick_win: "Your onboarding doesn't deliver a quick win in the first minutes",
  // Tier 1 Copy Analysis
  checkout_trust_language_absent: "Your checkout doesn't tell the buyer it's safe to purchase",
  cta_clarity_weak_on_commercial: 'Your buttons compete with each other and none convinces',
  product_page_copy_generic: 'Your product pages use generic supplier text',
  pricing_page_framing_unclear: "Your visitor doesn't know which plan to choose",
  // Phase 4A: Commerce context (Shopify-powered)
  checkout_abandonment_revenue_leak: 'Your checkout loses money every time a buyer walks away',
  promoted_product_out_of_stock: "Products on your site can't be bought. Out of stock",
  high_refund_rate_eroding_revenue: 'Refund rate is eating into your revenue',
  single_payment_gateway_risk: 'One payment gateway outage stops all your revenue',
  discount_abuse_pattern: 'Discount overuse is leaking margin on most orders',
  ad_spend_platform_concentration_risk: 'Most of your ad budget lives on one platform. One policy change halts acquisition',
  ads_without_conversion_visibility: "You're spending on ads without the commerce data to prove they work",
  ad_creative_dead_destination: 'An ad creative is spending money sending buyers to a dead page',
  ad_creative_landing_trust_gap: 'An ad sends buyers to a page that asks for card data but shows no trust signals',
  ad_creative_form_friction_waste: 'An ad sends buyers to a form so long they abandon before converting',
  ad_creative_mobile_checkout_degraded: 'An ad sends mobile buyers to a page where checkout is broken or too slow',
  ad_creative_message_mismatch: 'An ad promises one thing but the landing page delivers another. The message disconnect wastes ad spend',
  low_repeat_purchase_rate: "Buyers aren't coming back. Acquisition cost isn't being recovered",
  dead_weight_products: "Listed products haven't sold in 30 days. Dead weight",
  // Wave 8.1: Payment Health & Involuntary Churn
  failed_payment_revenue_drain: 'Failed payments are draining revenue from subscribers who want to pay',
  subscriber_churn_unsustainable: 'Subscriber churn rate has crossed the sustainable threshold',
  payment_diversity_insufficient: 'All recurring revenue depends on a single payment gateway',
  // ── Triple-Source Cross-Domain Findings ─────────
  brand_trust_cliff_at_payment: 'Your brand disappears at checkout and buyers feel tricked',
  ad_landing_experience_disconnect: 'Your page delivers something different from what meta tags promised',
  checkout_form_mobile_hostile: 'Your checkout form punishes mobile buyers with endless typing',
  pricing_page_complexity_paralysis: 'Too many pricing options paralyze buyers into choosing nothing',
  support_promise_impossible_to_fulfill: 'You promise fast support but have no channel to deliver it',
  trust_journey_inconsistency: 'Trust signals vanish on the pages where buyers need them most',
  multilingual_conversion_leak: 'Language switches mid-funnel and confuses buyers into leaving',
  // ── Vertical-Specific Findings ─────────────────
  // Fashion/E-commerce
  size_guide_missing: "Buyers can't check if products will fit them",
  product_images_insufficient: "Buyers can't see enough of the product to commit",
  no_urgency_indicators: 'Nothing tells buyers they should act now',
  cross_sell_absent: "You're leaving money on the table after each sale",
  return_policy_not_on_product: "Buyers can't find return rules where they decide to buy",
  shipping_cost_revealed_late: 'Shipping cost only shows up at checkout, surprising buyers into leaving',
  guest_checkout_absent: 'Buyers are forced to create an account before they can purchase',
  demand_capture_absent: "Visitors who don't buy leave with no way to bring them back",
  // Wave 27 BR D2C
  pix_discount_not_visible: 'PIX accepted but no discount surfaced — buyer learns only at checkout',
  whatsapp_attribution_missing: 'WhatsApp links carry no UTM — WA-driven revenue invisible in analytics',
  whatsapp_personal_number_no_sla: 'WhatsApp uses a personal cell pattern — no Business API SLA / catalog / templates',
  installment_not_visible: 'Your site doesn\'t mention installments, and Brazilian buyers expect them',
  whatsapp_buried_in_footer: 'WhatsApp link only in footer — no floating button or above-fold CTA',
  reviews_low_specificity: 'Reviews exist but average <12 words — generic praise does not move conversion',
  customer_photos_absent_in_reviews: 'Review widget shows no customer photos — UGC beats stock for trust',
  mobile_sticky_cta_absent: 'No sticky/fixed bottom CTA — mobile buyers lose the buy button on scroll',
  // Wave 27 BR SaaS B2B
  customer_proof_minimal: 'No customer logos, no case studies, no G2 badge — zero external trust signals',
  signup_no_card_claim_missing: 'Trial offered but "no credit card required" not stated — buyers assume card needed',
  security_compliance_signal_absent: 'No SOC 2 / ISO 27001 / LGPD / PCI markers — B2B procurement hits friction',
  pricing_usd_only_for_br_site: 'PT-BR site with USD-only pricing — buyer must mentally convert mid-funnel',
  // SaaS
  no_free_trial_offered: "Buyers can't try before they commit money",
  integration_ecosystem_invisible: "Buyers don't know if your product fits their workflow",
  changelog_stale_or_missing: 'Your product looks abandoned to potential buyers',
  annual_discount_not_highlighted: "Buyers don't see the savings from committing longer",
  no_product_screenshot_visible: "Buyers can't see what they're signing up for",
  // Food/Restaurant
  menu_requires_signup: 'Hungry customers leave before seeing what you offer',
  no_food_photos: 'Customers choose with their eyes. Text-only menus lose',
  delivery_area_unclear: "Customers don't know if you deliver to them",
  delivery_time_not_shown: "Customers won't wait without knowing how long",
  allergen_info_missing: "Customers with dietary needs can't safely order from you",
  // Health/Beauty
  ingredients_not_listed: "Buyers won't put something on their skin without knowing what's in it",
  no_clinical_endorsement: "Buyers don't trust health claims without professional backing",
  usage_instructions_absent: 'Buyers worry the product will be too complicated to use',
  subscription_not_offered: "You're losing repeat revenue on products people use monthly",
  no_results_evidence: 'Buyers see promises but no proof they work',
  // Education
  curriculum_not_visible: "Students won't pay for a course they can't preview",
  instructor_credentials_missing: "Students don't know why they should learn from you",
  completion_certificate_absent: 'Career-motivated students need proof of completion',
  time_commitment_unclear: "Students won't start what they can't schedule",
  no_sample_content: "Students won't buy without tasting the teaching style",
  // B2B Services
  no_case_study_with_metrics: "Buyers can't justify the purchase to their boss",
  methodology_not_explained: "Buyers don't understand what they're actually getting",
  enterprise_signals_missing: 'Corporate buyers disqualify you before reading further',
  contact_form_excessive_fields: 'Your first impression asks for too much commitment',
  response_time_not_promised: "Buyers assume they'll be ignored after submitting",
  // Cross-domain: Static + LLM correlation findings
  meta_promise_content_mismatch: 'Your page promises one thing in Google but delivers something else',
  pricing_terms_contradictory: 'Different pages show conflicting prices for the same thing',
  urgency_claim_unverifiable: 'Your urgency claims are permanent. Buyers notice the trick',
  value_prop_diluted_by_navigation: 'Your homepage tries to say too many things at once',
  checkout_copy_creates_anxiety: 'Your checkout text scares buyers instead of reassuring them',
  faq_answers_wrong_questions: 'Your FAQ answers technical questions instead of buying objections',
  testimonials_feel_fabricated: 'Your testimonials look fabricated. Buyers distrust them',
  // Wave 9: Subdomain discovery findings
  staging_environment_publicly_accessible: 'Your staging/dev environment is publicly accessible without protection',
  admin_panel_exposed_to_internet: 'Your admin panel is publicly accessible to anyone on the internet',
  subdomain_brand_visual_fragmentation: 'Multiple subdomains create a fragmented brand experience for customers',
  app_subdomain_disconnected_from_site: "Your app exists but customers can't find how to log in from your site",
  whatsapp_channel_disconnected: 'Your WhatsApp channel exists but nobody can find it from your pages',
  multiple_payment_subdomains_fragmenting_trust: 'Buyers are redirected to unfamiliar domains at payment time',
  // Static + Playwright cross-domain findings
  form_submit_unreachable_mobile: 'Mobile buyers never find the submit button on your long forms',
  trust_badges_invisible_at_checkout: 'Your trust badges exist but buyers never see them at checkout',
  navigation_traps_commercial_flow: 'Your content pages trap visitors with no path back to buying',
  social_proof_loads_too_late: 'Your testimonials load too late to influence the buying decision',
  consent_banner_obscures_first_action: 'Your cookie banner blocks the first thing buyers want to click',
  price_hidden_behind_interaction: 'Buyers see no price until they click. Most leave before clicking',
  // ── Funnel Journey Findings ────────────────────
  // Moment 1 — First Impression
  hero_outcome_absent: 'Your headline describes what you do but not what the buyer gets',
  cognitive_load_first_screen: "Your homepage says too many things at once. Visitors can't focus",
  primary_cta_delayed: 'Visitors have to scroll past content walls to find the first action',
  specificity_deficit: 'Your commercial text uses adjectives every competitor also uses',
  // Moment 2 — Consideration
  proof_of_work_missing: 'No page shows evidence that real customers bought and got results',
  navigation_dead_ends: 'Support and help pages are dead ends with no path back to buying',
  page_depth_before_conversion: 'Too many clicks between landing and checkout',
  feature_benefit_disconnect: "Features are listed without explaining what they mean for the buyer",
  comparison_absent: 'Nothing positions your product against alternatives',
  objection_echo_chamber: 'Your FAQ answers questions you want to answer, not buying objections',
  social_channels_decorative: 'Social media links point to inactive or abandoned profiles',
  // Moment 3 — Decision
  pricing_without_context: "Prices appear without ROI context. Buyers see cost, not investment",
  checkout_identity_break: "Visual identity breaks at the payment moment. Brand continuity lost",
  payment_options_invisible: "Accepted payment methods aren't visible before checkout",
  guarantee_invisible_at_decision: 'Your guarantee exists but is hidden when buyers need it most',
  urgency_mechanics_absent: 'Nothing tells the buyer why acting today is better than tomorrow',
  // Moment 4 — Post-purchase
  first_value_path_unclear: "New users don't see a clear path to their first result after signup",
  support_response_expectation_gap: "Support page exists but doesn't promise response time",
  billing_transparency_absent: 'No page explains billing cycle, cancellation, or data retention',
  // Moment 5 — Expansion
  upgrade_value_gap: "Higher plan features are listed but their business value isn't explained",
  referral_path_nonexistent: 'No mechanism exists for satisfied customers to bring others',
  success_story_feedback_loop_broken: 'Customer success happens but is never captured as social proof',
  // Cross-journey
  tone_shift_across_journey: "Brand voice changes between pages. Feels like different companies",
  mobile_journey_friction_compound: 'Small mobile issues compound into an unbearable purchase experience',
  trust_gradient_inverted: "Trust signals are strongest where buyers already trust and absent where they don't",
  // Wave 12 — Brand Echo (off-site reconnaissance)
  g2_listing_void: "B2B buyers research you on G2. There's no profile to find",
  capterra_listing_void: 'Buyers comparing on Capterra never reach your brand',
  producthunt_listing_void: "Early-adopters scanning Product Hunt don't see you",
  wikipedia_listing_void: 'Your brand has no Wikipedia presence to back up authority claims',
  branded_serp_invisible: "Searching your brand name doesn't return your own website",
  competitor_brand_hijack_serp: 'Competitors outrank your own domain on your brand name',
  affiliate_outranks_own: 'Affiliate and review sites earn commission on your branded traffic',
  category_intent_invisible: 'Buyers shopping the category never see you on page 1',
  trustpilot_complaint_cluster: 'Negative Trustpilot reviews sit unanswered for prospects to read',
  trustpilot_response_silence: "Owner barely responds on Trustpilot. Buyers read silence as 'they don't care'",
  reclame_aqui_reputation_critical: 'Reclame Aqui flags your brand. Brazilian buyers check this before paying',
  hn_tech_audience_invisible: 'Tech early-adopters have never discussed you on Hacker News',
  reddit_forum_absence: 'Reddit recommendation threads never mention your brand',
  reddit_category_demand_unmet: 'Buyers shopping your category on Reddit. Visible demand, invisible brand',
  // Wave 13 — AI Visibility pack
  ai_visibility_score: 'AI Visibility Score. How likely AI assistants are to recommend you',
  ai_bots_blocked: "Your robots.txt blocks AI crawlers. Those platforms can't cite you",
  no_llms_txt: 'No /llms.txt. AI assistants guess what you do instead of reading your summary',
  no_machine_readable_pricing: "Pricing isn't machine-readable. AI agents comparing tools skip you",
  schema_markup_missing_for_product: "Pricing and product pages lack JSON-LD. AI can't extract your offer",
  unfindable_in_comparison_searches: "Competitors author the 'your brand vs' pages. They shape how AI describes you",
  branded_query_ai_overview_competitor: 'When AI summarizes searches for your brand, it cites competitors first',
  wikipedia_article_thin_or_outdated: 'Wikipedia article exists but is too thin or stale to be cited confidently',
  wikipedia_article_authoritative: 'Strong Wikipedia article. AI assistants cite you confidently for definitional queries',
  schema_markup_comprehensive: 'Comprehensive schema markup. AI gets full structured context when parsing your site',
  ai_bot_access_optimal: 'All major AI crawlers can access your site. Maximum citation pool available',
  pricing_machine_readable: 'Machine-readable pricing. AI agents comparing tools can parse your plans without rendering',
  branded_query_owns_ai_overview: 'Your domain ranks #1 for your brand. AI answers anchor on your own page',
  comparison_page_owns_vs_query: "You own your 'your brand vs' comparison narrative. AI summarizes using your framing",
  high_authority_third_party_citations: 'Cited across authoritative third-party sources. Structural moat for AI visibility',
  competitor_owns_category_query: "Competitors dominate 'best in category' queries. AI recommends them, not you",
  competitor_owns_comparison: "Competitor authored 'you vs them'. AI summarizes with their framing of your weaknesses",
  wikipedia_gap_to_fill: "You meet notability for Wikipedia but don't have an article. High-leverage citation gap",
  llms_txt_quick_win: '15-minute action: publish /llms.txt and /pricing.md to unblock AI agent visibility',
  schema_priority_list: 'Prioritized schema rollout to lift AI citation rate within 60 days',
  third_party_citation_target: 'Specific third-party listings missing. Claim them to enter AI citation pool',
  high_leverage_query_unowned: "A buying-intent query you're not addressing. Content gap with measurable AI lift",
  ai_visibility_trajectory_improved: "AI Visibility Score improved since last audit. Keep doing what's working",
  ai_visibility_trajectory_declined: 'AI Visibility Score dropped since last audit. Something broke or a competitor moved',
  new_citation_detected: 'A new authoritative citation surface has appeared since last audit',
  lost_citation_detected: 'A citation you had last audit is gone. Investigate why before AI weight decays',
  // Wave 14 — Cross-pack compound insights
  compound_reputation_blocks_ai_citation: 'Your reputation problem is blocking AI search citation. Fix reviews before investing in schema',
  compound_invisible_and_unclear: "Buyers can't find your category page. And when they do, the value prop is buried",
  compound_brand_authority_crisis: 'Brand authority crisis on multiple fronts. Competitors, affiliates, and SEO all undermining you',
  compound_ai_agent_invisibility: "AI agents can't parse your product across llms.txt + schema + machine-readable pricing. 30-min fix",
  compound_mobile_commerce_broken: 'Mobile commerce broken across conversion, forms, and CTA timing. Paid traffic burning',
  compound_funnel_triple_leak: 'Revenue leaking at top + middle + bottom of funnel. Order matters in the fix',
  compound_paid_acquisition_burn: 'Paid acquisition compounding waste across friction + trust + mobile. Pause or rebuild',
  compound_trust_journey_collapse: 'Trust signals collapse progressively from homepage to mobile to checkout',
  compound_saas_activation_to_expansion_blocked: "SaaS loop broken. Users don't activate, don't upgrade, don't expand",
  compound_dead_ad_spend: 'DARK WASTE. Ads to dead pages AND no conversion tracking. Pause everything',
  compound_pricing_unclear_and_unparseable: 'Pricing fails on humans AND AI agents. One rewrite covers both',
  compound_category_invisible_and_authority_thin: 'Invisible in category SERP AND no Wikipedia authority. Bottom-of-stack visibility',
};

// ── Parametric Title Resolution ──
// Findings 5 and 8 carry concrete parameters (field kind, surface pair).
// When available, the title is parameterized. When missing, the finding
// was already suppressed at signal/inference level.
const FIELD_KIND_LABELS: Record<string, string> = {
  email: 'email', phone: 'phone number', card_like: 'payment card',
  cpf_cnpj_like: 'identity document', password: 'password', address: 'address',
  name: 'name', company: 'company', coupon: 'coupon',
};

/** Resolve titles for dynamic inference keys (funnel-gap, etc.) */
/**
 * Resolve the locale copy for a funnel key the engine CONSTRUCTS at
 * runtime (funnel_broken_path_browse_to_decision and friends). Those
 * keys cannot be listed in the dictionary, so the lookup is a template
 * plus the stage names.
 *
 * Parameterised by section because title was not the only field that
 * needed it: `cause` and `effect` fell through to the English literals
 * built in the pack, and the plan renders both (headline falls back to
 * cause, the "why" line falls back to effect). On the customer's
 * 2026-11-01 cycle that was 3 English causes and 5 English effects out
 * of 21 findings.
 */
type DynamicSection =
  | 'dynamic_titles'
  | 'dynamic_causes'
  | 'dynamic_effects'
  | 'dynamic_reasoning';

const DYNAMIC_FALLBACKS: Record<DynamicSection, Record<string, string>> = {
  dynamic_titles: {
    funnel_missing_stage: 'Missing funnel stage: {stage}',
    funnel_broken_path: 'No CTA path: {from} \u2192 {to}',
    funnel_weak_connection: 'Weak connection: {from} \u2192 {to}',
    funnel_dead_end_page: 'Dead-end commercial page (no CTA to next stage)',
  },
  dynamic_causes: {
    funnel_missing_stage: 'The {stage} stage has no page of its own',
    funnel_broken_path: 'No link or CTA connects {from} to {to}',
    funnel_weak_connection: 'The path from {from} to {to} is weak',
    funnel_dead_end_page: 'A commercial page offers no way forward',
  },
  dynamic_reasoning: {
    funnel_missing_stage: 'The {stage} stage has no page of its own on the site.',
    funnel_broken_path:
      'The {from} stage has NO link to the {to} stage. Visitors cannot progress from {from} to {to} without manually navigating.',
    funnel_weak_connection:
      'The {from} stage links to {to} only via navigation or footer links, with no CTA. Visitors must search for the next step instead of being guided there.',
    funnel_dead_end_page:
      'This commercial page has no CTA linking to any later funnel stage. Visitors who land here have no guided path toward conversion.',
  },
  dynamic_effects: {
    funnel_missing_stage:
      'Buyers who need the {stage} step have nowhere to go and leave instead',
    funnel_broken_path:
      'Buyers ready to move from {from} to {to} have to find the way themselves, and most do not',
    funnel_weak_connection:
      'Buyers moving from {from} to {to} lose momentum at the handover',
    funnel_dead_end_page:
      'Buyers arrive with intent and the page gives them nothing to act on',
  },
};

function resolveDynamicText(
  key: string,
  section: DynamicSection,
  translations?: EngineTranslations,
): string | null {
  const dict = translations?.[section] as Record<string, string> | undefined;
  const fb = DYNAMIC_FALLBACKS[section];
  const stageNames = translations?.funnel_stage_names;
  const friendly = (token: string): string =>
    stageNames?.[token] ?? token.replace(/_/g, ' ');
  const tpl = (name: string): string => dict?.[name] ?? fb[name];

  if (key.startsWith('funnel_missing_stage_')) {
    const stage = friendly(key.replace('funnel_missing_stage_', ''));
    return tpl('funnel_missing_stage').replace(/\{stage\}/g, stage);
  }
  if (key.startsWith('funnel_broken_path_')) {
    const parts = key.replace('funnel_broken_path_', '').split('_to_');
    return tpl('funnel_broken_path')
      .replace(/\{from\}/g, friendly(parts[0] ?? ''))
      .replace(/\{to\}/g, friendly(parts[1] ?? ''));
  }
  if (key.startsWith('funnel_weak_connection_')) {
    const parts = key.replace('funnel_weak_connection_', '').split('_to_');
    return tpl('funnel_weak_connection')
      .replace(/\{from\}/g, friendly(parts[0] ?? ''))
      .replace(/\{to\}/g, friendly(parts[1] ?? ''));
  }
  if (key === 'funnel_dead_end_page') {
    return tpl('funnel_dead_end_page');
  }
  return null;
}

function resolveDynamicTitle(key: string, translations?: EngineTranslations): string | null {
  return resolveDynamicText(key, 'dynamic_titles', translations);
}

/** Runtime-built funnel keys share one set of steps per family, stored under
 *  the family name, as getDynamicRemediation does for the catalog. */
const DYNAMIC_REMEDIATION_FAMILIES = [
  'funnel_missing_stage',
  'funnel_broken_path',
  'funnel_weak_connection',
];

function translatedRemediation(key: string, translations?: EngineTranslations) {
  const dict = translations?.remediation;
  if (!dict) return undefined;
  const family = DYNAMIC_REMEDIATION_FAMILIES.find((f) => key.startsWith(`${f}_`));
  return dict[key] ?? (family ? dict[family] : undefined);
}

function resolveParameterizedTitle(inferenceKey: string, conclusionValue: string, fallback: string, translations?: EngineTranslations): string {
  if (inferenceKey === 'sensitive_input_abandonment') {
    // conclusion_value = "severity:field_kind"
    const parts = conclusionValue.split(':');
    const fieldKind = parts[1];
    const label = translations?.field_kind_labels?.[fieldKind] ?? FIELD_KIND_LABELS[fieldKind];
    if (fieldKind && label) {
      const template = translations?.parametric_titles?.sensitive_input_abandonment;
      return template
        ? template.replace('{field_kind}', label)
        : `Users abandon after interacting with ${label} input`;
    }
  }
  if (inferenceKey === 'surface_oscillation_before_dropoff') {
    // conclusion_value = "severity:surfaceA:surfaceB"
    const parts = conclusionValue.split(':');
    if (parts.length >= 3) {
      const surfaceA = parts[1];
      const surfaceB = parts[2];
      if (surfaceA && surfaceB) {
        const template = translations?.parametric_titles?.surface_oscillation_before_dropoff;
        return template
          ? template.replace('{surfaceA}', surfaceA).replace('{surfaceB}', surfaceB)
          : `Back-and-forth between ${surfaceA} and ${surfaceB} before dropoff due to unresolved decision friction`;
      }
    }
  }
  return fallback;
}

/**
 * Provenance of a finding, read off the evidence it actually cites.
 *
 * This was the hole under the whole "measured vs inferred" promise.
 * FindingProjection has declared `origin` and `claim_type` for a while
 * and the store persists both, but NOTHING on the projection path ever
 * set them: measured on the customer's 2026-11-05 cycle, all 22
 * findings carried origin=null and claimType=null. classifyClaim in
 * the adaptive plan reads exactly those two fields, so its primary
 * discriminator was dead and every finding fell through to
 * 'inference'. The plan could not tell the customer which of its
 * claims were counted and which were guessed.
 *
 * Derived, never guessed: Evidence carries source_kind and
 * collection_method, so the answer is in the data. The counts in
 * production are http_fetch 216,774 / behavioral_snippet 2,538 /
 * dns_lookup 2,018 / browser_verification 50 / subdomain_enum 24, and
 * collection_method api_call 22,413 / passive_collection 2,538.
 *
 * An inference citing no evidence at all gets 'inference', which is
 * the honest answer rather than a default.
 */
function deriveOrigin(
  inf: Inference,
  evidenceById: Map<string, { source_kind?: string; collection_method?: string }>,
): 'crawler' | 'pixel' | 'integration' | 'inference' {
  let sawPixel = false;
  let sawIntegration = false;
  let sawFetch = false;

  for (const evRef of inf.evidence_refs ?? []) {
    let ev: { source_kind?: string; collection_method?: string } | undefined;
    try {
      ev = evidenceById.get(parseRef(evRef).id);
    } catch {
      continue;
    }
    if (!ev) continue;
    const kind = String(ev.source_kind ?? '');
    const method = String(ev.collection_method ?? '');
    if (kind === 'behavioral_snippet' || method === 'passive_collection') sawPixel = true;
    else if (method === 'api_call') sawIntegration = true;
    else if (kind) sawFetch = true;
  }

  // Ordered by how strong the claim the origin licenses: a counted
  // session outranks a third-party report, which outranks a fetch.
  if (sawPixel) return 'pixel';
  if (sawIntegration) return 'integration';
  if (sawFetch) return 'crawler';
  return 'inference';
}

/**
 * Claim class, from provenance.
 *
 * Deliberately never returns 'defect' or 'anomaly'. A detector firing
 * is not a reproducible defect, and promoting it to one is the exact
 * overclaim this field exists to prevent. Only a counted measurement
 * earns 'behavioral', and even then the cause stays unknown.
 */
function deriveClaimType(
  origin: 'crawler' | 'pixel' | 'integration' | 'inference',
): 'behavioral' | 'inference' {
  return origin === 'pixel' ? 'behavioral' : 'inference';
}

/**
 * Resolve translated reasoning using templates + slots.
 * Template format: "Frame text {severity}. {factors}. Explanation."
 * Slots come from Inference.reasoning_slots (set at inference time).
 * Falls back to the English reasoning string when no template or slots.
 */
function resolveReasoning(
  inferenceKey: string,
  inf: Inference,
  fallbackReasoning: string,
  translations?: EngineTranslations,
): string {
  // reasoning_templates is keyed by inference_key, so a key the engine
  // BUILDS at runtime (funnel_broken_path_browse_to_decision) can
  // never appear there. Those fell through to the English literal the
  // pack composes, which is how a pt-BR plan printed 'The "Browse"
  // stage has NO link to the "Decision" stage' under a Portuguese
  // title. The dynamic section resolves the stage names itself, so
  // what comes back has no placeholders left for the slot loop.
  const template =
    translations?.reasoning_templates?.[inferenceKey] ??
    resolveDynamicText(inferenceKey, 'dynamic_reasoning', translations);
  if (!template) return fallbackReasoning;

  // Slots are optional.
  //
  // This used to require BOTH a template and reasoning_slots, which
  // locked the translation layer shut for most of the engine: 33 of
  // the 37 inference keys that actually fire carry no slots, so a
  // Portuguese template for any of them was looked up, found, and
  // then discarded in favour of the English fallback. A template with
  // no placeholders has nothing to interpolate and needs no slots.
  let result = template;
  if (inf.reasoning_slots) {
    // Simple {key} interpolation, no ICU complexity needed here
    for (const [key, value] of Object.entries(inf.reasoning_slots)) {
      // Translate the VALUE too, where the dictionary has a word for
      // it. The packs emit severity as 'high' / 'medium' / 'critical',
      // so a Portuguese template carrying {severity} still rendered
      // "Severidade do vazamento de receita: high." The template was
      // translated; the value spliced into it never was. 25 of the 38
      // templates interpolate severity, which is why this is a lookup
      // rather than 25 rewrites.
      const localized =
        translations?.reasoning_slot_values?.[key]?.[String(value)] ?? String(value);
      result = result.replace(new RegExp(`\\{${key}\\}`, 'g'), localized);
    }
  }
  return result;
}

/**
 * Wave 18g — projectAll optionally accepts the previous cycle's
 * FindingProjections so we can compute Finding-level change_class.
 *
 * Pre-Wave-18g, buildFindingChangeClass matched the current finding's
 * inferenceKey against decision_keys in the change_report. But
 * inferenceKeys (e.g. "hero_outcome_absent") and decision_keys (e.g.
 * "copy_misaligned") are at different granularities, so the substring
 * match almost never hit. Every Finding row was persisted with
 * changeClass=null, which broke the dashboard's "O que mudou" card
 * and the panorama Cycle Delta card — both read Finding.changeClass
 * to decide what counts as new/regressed/improved.
 *
 * The fix is direct: compare the current cycle's inferenceKey set
 * against the previous cycle's. Missing-from-prev → new_issue.
 * Present-with-higher-severity → regression. Lower-severity →
 * improvement. Same-severity-and-risky → stable_risk.
 *
 * Resolved findings (present-in-prev, absent-now) cannot be expressed
 * as a current FindingProjection — they have no row — so they stay
 * in the decision-level change_report consumed by the dashboard
 * aggregator separately.
 */
export interface ProjectAllOptions {
  previousFindings?: FindingProjection[];
}

export function projectAll(
  result: MultiPackResult,
  translations?: EngineTranslations,
  options: ProjectAllOptions = {},
): ProjectionResult {
  const prevMap = buildPreviousFindingMap(options.previousFindings);
  const findings = projectFindings(result, translations, prevMap);
  const actions = projectActions(result, findings, translations);
  const workspaces = projectWorkspaces(result, findings, translations);

  // 3.20: Resolve cross-references after all projections are available
  const enrichedFindings = enrichFindingsWithCrossRefs(findings, actions, workspaces, result);

  const coherenceScore = result.conflict_report?.resolved_decisions?.coherence_score ?? 100;
  const systemHealth = buildSystemHealth(result);
  const changeReport = projectChangeReport(result, translations, translations?.locale);
  return { findings: enrichedFindings, actions, workspaces, coherence_score: coherenceScore, system_health: systemHealth, change_report: changeReport };
}

const SEVERITY_RANK: Record<string, number> = {
  none: 0,
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};

function buildPreviousFindingMap(
  prev: FindingProjection[] | undefined,
): Map<string, { severity: string }> | undefined {
  if (!prev || prev.length === 0) return undefined;
  const m = new Map<string, { severity: string }>();
  for (const f of prev) {
    // Keep the highest-severity entry per inferenceKey in case the
    // previous cycle had duplicates (legacy data from before the
    // Wave 18 dedupe fix).
    const existing = m.get(f.inference_key);
    if (!existing || (SEVERITY_RANK[f.severity] ?? 0) > (SEVERITY_RANK[existing.severity] ?? 0)) {
      m.set(f.inference_key, { severity: f.severity });
    }
  }
  return m;
}

// ──────────────────────────────────────────────
// Cross-reference resolution (3.20 Unified Entity Architecture)
//
// Wires workspace_refs, action_refs, and opportunity_ref onto each
// FindingProjection after all three projection types are available.
// Runs once per cycle recompute — not on hot paths.
// ──────────────────────────────────────────────

function enrichFindingsWithCrossRefs(
  findings: FindingProjection[],
  actions: ActionProjection[],
  workspaces: WorkspaceProjection[],
  result: MultiPackResult,
): FindingProjection[] {
  const rootCauses = result.intelligence.root_causes;
  const globalActions = result.intelligence.global_actions;
  const inferences = result.inferences;

  // 1. Build inference.id → inference_key lookup
  const inferenceIdToKey = new Map<string, string>();
  for (const inf of inferences) {
    inferenceIdToKey.set(inf.id, inf.inference_key);
  }

  // 2. Build inference_key → action_refs map
  //    Path: GlobalAction.root_cause_ref → RootCause → contributing_inferences → inference.id → inference_key
  const inferenceKeyToActions = new Map<string, { id: string; title: string; status: string | null; category: string }[]>();

  for (const ga of globalActions) {
    if (!ga.root_cause_ref) continue;
    const rc = rootCauses.find(r => makeRef('root_cause', r.id) === ga.root_cause_ref);
    if (!rc) continue;

    // Find the matching ActionProjection for this GlobalAction
    const actionProj = actions.find(a => a.id === ga.action_key);
    if (!actionProj) continue;

    const actionRef = {
      id: actionProj.id,
      title: actionProj.title,
      status: actionProj.operational_status,
      category: actionProj.category,
    };

    for (const infRef of rc.contributing_inferences) {
      try {
        const parsed = parseRef(infRef);
        const inferenceKey = inferenceIdToKey.get(parsed.id);
        if (!inferenceKey) continue;

        const existing = inferenceKeyToActions.get(inferenceKey) || [];
        // Avoid duplicates (same action linked via multiple paths)
        if (!existing.some(a => a.id === actionRef.id)) {
          existing.push(actionRef);
          inferenceKeyToActions.set(inferenceKey, existing);
        }
      } catch {
        // Invalid ref format — skip silently
      }
    }
  }

  // 3. Build pack → workspace_ref map
  const packToWorkspace = new Map<string, { id: string; name: string; type: string }>();
  for (const ws of workspaces) {
    // Extract pack name from pack_key (e.g., 'scale_readiness_pack' → 'scale_readiness')
    const packName = ws.pack_key.replace(/_pack$/, '');
    packToWorkspace.set(packName, { id: ws.id, name: ws.name, type: ws.type });
  }

  // 4. Build inference_key → opportunity_ref map
  //    Path: Opportunity.decision_refs → Decision → pack → INFERENCE_TO_PACK → inference_key
  const inferenceKeyToOpportunity = new Map<string, { id: string; hypothesis: string; value_range: { min: number; max: number } }>();

  if (result.opportunities?.opportunities) {
    // Build decision_key → pack mapping from all decisions
    const decisionKeyToPack = new Map<string, string>();
    const allDecisions = [
      result.scale_readiness?.decision,
      result.revenue_integrity?.decision,
      result.chargeback_resilience?.decision,
      result.copy_alignment?.decision,
      result.channel_integrity?.decision,
      result.discoverability?.decision,
      result.brand_integrity?.decision,
      result.saas_growth_readiness?.decision,
    ].filter(Boolean);
    for (const d of allDecisions) {
      if (d) decisionKeyToPack.set(d.decision_key, d.decision_key.replace(/^is_/, ''));
    }

    for (const opp of result.opportunities.opportunities) {
      const valueRange = opp.value_case?.range
        ? { min: opp.value_case.range.low ?? 0, max: opp.value_case.range.mid ?? 0 }
        : { min: 0, max: 0 };

      const oppRef = {
        id: opp.opportunity_key,
        hypothesis: opp.uplift_hypothesis,
        value_range: valueRange,
      };

      // For each decision this opportunity references, find which inferences belong to that pack
      for (const dref of opp.decision_refs) {
        try {
          const parsed = parseRef(dref);
          // Find matching decision to get the pack
          const decision = allDecisions.find(d => d && d.id === parsed.id);
          if (!decision) continue;

          // Find root causes that contributed to this decision's pack
          for (const rc of rootCauses) {
            if (!rc.affected_packs.some(p => decision.decision_key.includes(p))) continue;

            for (const infRef of rc.contributing_inferences) {
              try {
                const infParsed = parseRef(infRef);
                const inferenceKey = inferenceIdToKey.get(infParsed.id);
                if (inferenceKey && !inferenceKeyToOpportunity.has(inferenceKey)) {
                  inferenceKeyToOpportunity.set(inferenceKey, oppRef);
                }
              } catch { /* skip */ }
            }
          }
        } catch { /* skip */ }
      }
    }
  }

  // 5. Enrich each finding with cross-references
  return findings.map(f => {
    const wsRef = packToWorkspace.get(f.pack);
    return {
      ...f,
      workspace_refs: wsRef ? [wsRef] : [],
      action_refs: inferenceKeyToActions.get(f.inference_key) || [],
      opportunity_ref: inferenceKeyToOpportunity.get(f.inference_key) || null,
    };
  });
}


// ── Surface resolution ─────────────────────────
//
// INFERENCE_SURFACES above is a vocabulary of canonical page types, not
// a statement about any particular site. Until 2026-09 its strings were
// written verbatim onto findings, so an e-commerce store received
// findings anchored on /pricing, /features, /about and /support — all
// 404 on that site. The customer's analytics team verified each one and
// scored the findings as fabricated. Nothing that cites a page may cite
// a page the crawl did not see.
//
// Resolution order:
//   1. The finding's own evidence URL — the page the observation
//      actually came from. Always wins when present.
//   2. Tokens from the static entry that a crawled path actually
//      matches (prefix match: '/product' survives via '/products/x').
//   3. Sitewide ('/') — honest when nothing more specific is real.

/** All paths the crawl actually observed, from evidence URLs. */
export function buildRealPathSet(evidence: Array<{ payload?: unknown; url?: string }>): Set<string> {
  const paths = new Set<string>(['/']);
  for (const ev of evidence) {
    // A probed URL that answered >=400 is NOT a real path on this site.
    // The pipeline speculatively probes template paths (/checkout,
    // /carrinho, /payment, …) and records an HttpResponse evidence row
    // regardless of status; without this guard those 404s enter the
    // "real" set and findings then cite surfaces the site never had —
    // the exact regression this module exists to prevent
    // (docs/EXAME_DO_PLANO.md P1). Evidence without a status_code
    // (non-HTTP shapes) passes through: absence of proof of death is
    // not proof of death, and those URLs came from real site data.
    const p = ev.payload as Record<string, unknown> | undefined;
    const status = p && typeof p.status_code === 'number' ? p.status_code : null;
    if (status !== null && status >= 400) continue;
    const url = extractEvidenceUrl(ev);
    if (!url) continue;
    try {
      paths.add(new URL(url).pathname || '/');
    } catch {
      if (url.startsWith('/')) paths.add(url);
    }
  }
  return paths;
}

// EXAME P7 — findings about ORGANIC VISIBILITY can never anchor on a
// transactional surface: "Suas melhores páginas mal aparecem no Google
// · /cart" told a merchant their CART should rank, which is category
// error (cart/checkout/login are noindex by design on every platform).
// When an SEO-family finding's evidence points at one of these, the
// honest anchor is sitewide.
const SEO_FAMILY_KEY = /seo|serp|search|organic|discover|indexab|visibilit/i;
const TRANSACTIONAL_PATH = /^\/(cart|carrinho|carrito|checkout|checkouts|payment|pagamento|login|entrar|signin|account|conta|minha-conta)(\/|$)/i;

function isImplausibleSurface(inferenceKey: string, path: string): boolean {
  return SEO_FAMILY_KEY.test(inferenceKey) && TRANSACTIONAL_PATH.test(path);
}

export function resolveFindingSurface(
  inferenceKey: string,
  sourceUrl: string | null,
  realPaths: Set<string>,
): string {
  if (sourceUrl) {
    try {
      const p = new URL(sourceUrl).pathname || '/';
      return isImplausibleSurface(inferenceKey, p) ? '/' : p;
    } catch {
      if (sourceUrl.startsWith('/')) {
        return isImplausibleSurface(inferenceKey, sourceUrl) ? '/' : sourceUrl;
      }
      // Host-only evidence (off-site recon) — sitewide is the honest anchor.
      return '/';
    }
  }
  const raw = INFERENCE_SURFACES[inferenceKey];
  if (!raw) return '/';
  const tokens = raw
    .replace(/\(.*?\)/g, '')
    .split(',')
    .map((t) => t.trim())
    .filter((t) => /^\/[a-z0-9\-_/]*$/i.test(t));
  const real = tokens.filter(
    (t) => t === '/' || [...realPaths].some((rp) => rp === t || rp.startsWith(t + '/') || rp.startsWith(t)),
  );
  const specific = real.filter((t) => t !== '/');
  if (specific.length > 0) return specific.join(', ');
  return '/';
}

// The value case is written in English. Findings and the actions built on
// them both print these two, so both go through here.
function resolveCause(
  vc: { inference_key: string; cause: string },
  translations?: EngineTranslations,
): string {
  return (
    translations?.inference_causes?.[vc.inference_key] ??
    resolveDynamicText(vc.inference_key, 'dynamic_causes', translations) ??
    vc.cause
  );
}

function resolveEffect(
  vc: { inference_key: string; effect: string },
  translations?: EngineTranslations,
): string {
  return (
    translations?.inference_effects?.[vc.inference_key] ??
    resolveDynamicText(vc.inference_key, 'dynamic_effects', translations) ??
    vc.effect
  );
}

export function projectFindings(
  result: MultiPackResult,
  translations?: EngineTranslations,
  previousByKey?: Map<string, { severity: string }>,
): FindingProjection[] {
  const valueCases = result.impact.value_cases;
  const rootCauses = result.intelligence.root_causes;
  const inferences = result.inferences;
  // Built once per projection: which paths the crawl actually saw.
  const realPaths = buildRealPathSet(result.evidence);

  // Index inferences by key for fast lookup
  const inferenceByKey = new Map<string, Inference>();
  for (const inf of inferences) {
    inferenceByKey.set(inf.inference_key, inf);
  }

  // Wave 20.6 — index compound chain membership by inference_key so each
  // FindingProjection can carry its chain context. A finding may appear
  // in more than one compound chain in pathological cases; we keep only
  // the first match (chains are emitted in detection order, so this is
  // deterministic across cycles).
  const compoundChainByInfKey = new Map<string, {
    id: string;
    type: string;
    role: 'trigger' | 'consequence' | 'evidence';
    order: number;
  }>();
  if (result.composites?.compound_findings) {
    for (const cf of result.composites.compound_findings) {
      for (const link of cf.chain ?? []) {
        if (!link?.finding_key || compoundChainByInfKey.has(link.finding_key)) continue;
        compoundChainByInfKey.set(link.finding_key, {
          id: cf.id,
          type: cf.compound_type,
          role: link.role,
          order: link.order,
        });
      }
    }
  }

  // Wave 15.6: evidence index by id for source_url + freshness lookups.
  // Same path used by projectActions for affected_surfaces, but here we
  // resolve PER FINDING (not aggregated) so the drawer can show "we
  // checked URL X on date Y" for each individual finding.
  const evidenceById = new Map<string, typeof result.evidence[number]>();
  for (const e of result.evidence) evidenceById.set(e.id, e);
  const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

  const findings: FindingProjection[] = [];

  for (const vc of valueCases) {
    const inf = inferenceByKey.get(vc.inference_key);
    if (!inf) continue;

    // Find root cause for this inference
    const infRef = makeRef('inference', inf.id);
    const rc = rootCauses.find(r => r.contributing_inferences.includes(infRef));

    const midpoint = Math.round((vc.estimated_impact.range.min + vc.estimated_impact.range.max) / 2);

    const packKey = INFERENCE_TO_PACK[vc.inference_key]
      || (vc.inference_key.startsWith('funnel_') ? 'funnel_integrity' : null)
      || 'unknown';

    // Compute finding eligibility based on its pack
    const packElig = result.pack_eligibility;
    let findingEligible = true;
    let findingEligConf = 1;

    if (packKey === 'revenue_integrity') {
      findingEligible = packElig.revenue_integrity.eligible;
      findingEligConf = packElig.revenue_integrity.confidence;
    } else if (packKey === 'chargeback_resilience') {
      findingEligible = packElig.chargeback_resilience.eligible;
      findingEligConf = packElig.chargeback_resilience.confidence;
    } else if (packKey === 'saas_growth_readiness') {
      findingEligible = packElig.saas_pack.eligible;
      findingEligConf = packElig.saas_pack.confidence;
    } else if (packKey === 'channel_integrity') {
      findingEligible = packElig.channel_integrity.eligible;
      findingEligConf = packElig.channel_integrity.confidence;
    } else if (packKey === 'discoverability') {
      findingEligible = packElig.discoverability.eligible;
      findingEligConf = packElig.discoverability.confidence;
    } else if (packKey === 'brand_integrity') {
      findingEligible = packElig.brand_integrity.eligible;
      findingEligConf = packElig.brand_integrity.confidence;
    } else if (packKey === 'payment_health') {
      findingEligible = packElig.payment_health.eligible;
      findingEligConf = packElig.payment_health.confidence;
    } else if (
      // Behavioral packs share a single pixel-data eligibility gate.
      // When pack_eligibility.behavioral_workspaces is false, every
      // behavioral finding is marked ineligible so the UI knows the
      // result is not load-bearing. The pack key strings come from
      // INFERENCE_TO_PACK in this same file.
      packKey === 'first_impression_revenue' ||
      packKey === 'action_value_map' ||
      packKey === 'acquisition_integrity' ||
      packKey === 'mobile_revenue_exposure' ||
      packKey === 'friction_tax' ||
      packKey === 'trust_revenue_gap' ||
      packKey === 'path_efficiency'
    ) {
      findingEligible = packElig.behavioral_workspaces.eligible;
      findingEligConf = packElig.behavioral_workspaces.confidence;
    }
    // scale_readiness, channel_integrity, discoverability, brand_integrity are always eligible

    // Phase 27: Build truth context from harmonization data
    const truthContext = buildFindingTruthContext(inf, result);

    // Phase 27: Build suppression context
    const suppressionContext = buildFindingSuppressionContext(inf, result);

    // Phase 0 UX: Build verification, change, and evidence quality context
    const verificationCtx = buildFindingVerificationContext(inf, result);
    const currentSeverity = mapSeverityFromInference(inf);
    const changeClass = buildFindingChangeClass(vc.inference_key, currentSeverity, result, previousByKey);
    const evidenceQualityCtx = buildFindingEvidenceQuality(inf, result);

    // Parameterize titles for findings that carry concrete parameters
    let title = translations?.inference_titles?.[vc.inference_key] ?? INFERENCE_TITLES[vc.inference_key] ?? resolveDynamicTitle(vc.inference_key, translations) ?? vc.cause;
    if (inf.conclusion_value) {
      title = resolveParameterizedTitle(vc.inference_key, inf.conclusion_value, title, translations);
    }

    // Translate root cause title using the root cause key
    const rootCauseTitle = rc
      ? (translations?.root_cause_titles?.[rc.root_cause_key] ?? rc.title)
      : null;

    // Wave 15.6: resolve source_url + observed_at + data_freshness by
    // walking the first evidence ref. For off-site recon findings this
    // surfaces the actual URL we checked (trustpilot.com/review/<brand>,
    // reclameaqui.com.br/empresa/<slug>, the lookalike domain, etc.).
    // For on-site findings, it's the customer page we crawled.
    let sourceUrl: string | null = null;
    let sourceObservedAt: string | null = null;
    let dataFreshness: 'fresh' | 'stale' | 'unknown' = 'unknown';
    for (const evRef of inf.evidence_refs ?? []) {
      try {
        const evId = parseRef(evRef).id;
        const ev = evidenceById.get(evId);
        if (!ev) continue;
        const url = extractEvidenceUrl(ev);
        if (!url) continue;
        sourceUrl = url;
        const observedAtRaw = (ev as { freshness?: { observed_at?: Date | string }; collected_at?: Date | string }).freshness?.observed_at
          ?? (ev as { collected_at?: Date | string }).collected_at
          ?? null;
        if (observedAtRaw) {
          const observedDate = observedAtRaw instanceof Date ? observedAtRaw : new Date(observedAtRaw);
          if (!isNaN(observedDate.getTime())) {
            sourceObservedAt = observedDate.toISOString();
            const ageMs = Date.now() - observedDate.getTime();
            dataFreshness = ageMs <= SEVEN_DAYS_MS ? 'fresh' : 'stale';
          }
        }
        break; // first evidence with URL wins
      } catch {
        // bad ref — skip
      }
    }

    // Disambiguate the finding id when the same inference_key fires
    // multiple times in a cycle. Funnel inferences are the canonical
    // example — `funnel_dead_end_page`, `funnel_broken_path_*`, and
    // `funnel_weak_connection_*` each produce one inference per page
    // pair, and pre-fix they all shared id=`finding_funnel_dead_end_page`.
    // React surfaced this as "Encountered two children with the same key"
    // and silently dropped duplicates from finding lists.
    //
    // inf.conclusion_value carries the parameter that distinguishes
    // sibling inferences (the URL, the page-type pair, etc.). When
    // absent we fall back to a slugified source URL — there's always at
    // least one of the two for repeating-key inferences. Single-firing
    // inferences keep their original id shape for backward-compatibility
    // with deep-link URLs (?finding=finding_trust_boundary_crossed).
    const idSuffix = (() => {
      if (inf.conclusion_value) {
        return `_${inf.conclusion_value.toString().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60)}`;
      }
      return '';
    })();
    const findingOrigin = deriveOrigin(inf, evidenceById);
    findings.push({
      id: `finding_${vc.inference_key}${idSuffix}`,
      title,
      root_cause: rootCauseTitle,
      severity: mapSeverityFromInference(inf),
      source_url: sourceUrl,
      source_url_observed_at: sourceObservedAt,
      data_freshness: dataFreshness,
      confidence: vc.confidence,
      confidence_tier: deriveConfidenceTier(vc.confidence),
      impact: {
        monthly_range: vc.estimated_impact.range,
        midpoint,
        impact_type: vc.impact_type,
        percentage_delta: vc.estimated_impact.percentage_delta,
        currency: vc.estimated_impact.currency,
        role: vc.impact_role,
      },
      pack: packKey,
      surface: resolveFindingSurface(vc.inference_key, sourceUrl, realPaths),
      freshness: inf.freshness.freshness_state,
      inference_key: vc.inference_key,
      reasoning: resolveReasoning(vc.inference_key, inf, vc.reasoning, translations),
      cause: resolveCause(vc, translations),
      effect: resolveEffect(vc, translations),
      basis_type: vc.basis_type,
      origin: findingOrigin,
      claim_type: deriveClaimType(findingOrigin),
      eligibility: {
        eligible: findingEligible,
        confidence: findingEligConf,
      },
      polarity: computePolarity(inf, vc),
      truth_context: truthContext,
      suppression_context: suppressionContext,
      verification_maturity: verificationCtx.maturity,
      verification_method: verificationCtx.method,
      change_class: changeClass,
      // Wave 7.1: Trend data is null at projection time; enriched by dashboard
      // aggregator when multi-cycle snapshots are loaded.
      trend_pattern: null,
      trend_streak: null,
      // Wave 20.4 — lifecycle defaults at projection time. The real
      // values come from applyLifecycle() which runs AFTER projectAll
      // and overwrites these with the matched prior cycle state.
      status: 'created',
      status_changed_at: new Date().toISOString(),
      cycles_seen: 1,
      evidence_quality: evidenceQualityCtx,
      // Phase 2.5: resolve remediation + verification from the
      // catalog keyed by inference_key. Null when the entry hasn't
      // been authored yet — UI / MCP fall back to the legacy generic
      // response gracefully.
      // Phase 3.2: translations override remediation_steps and
      // verification_notes when present for the user's locale.
      ...(() => {
        const entry = lookupRemediation(vc.inference_key);
        const tRemed = translatedRemediation(vc.inference_key, translations);
        return {
          remediation_steps: tRemed?.remediation_steps ?? entry?.remediation_steps ?? null,
          estimated_effort_hours: entry?.estimated_effort_hours ?? null,
          verification_strategy: entry?.verification_strategy ?? null,
          verification_notes: tRemed?.verification_notes ?? entry?.verification_notes ?? null,
          verification_eta_seconds: entry?.verification_eta_seconds ?? null,
        };
      })(),
      // Cross-references — populated later by enrichFindingsWithCrossRefs() in projectAll()
      workspace_refs: [],
      action_refs: [],
      opportunity_ref: null,
      // Wave 20.6 — compound chain membership (null when this finding
      // doesn't participate in any compound chain).
      ...(() => {
        const cc = compoundChainByInfKey.get(vc.inference_key);
        return cc
          ? { compound_chain_id: cc.id, compound_chain_type: cc.type, compound_chain_role: cc.role, compound_chain_order: cc.order }
          : { compound_chain_id: null, compound_chain_type: null, compound_chain_role: null, compound_chain_order: null };
      })(),
      // Wave 22.5 — surface_kind from the underlying inference. The
      // recompute pipeline stamps surface_kind on every inference based
      // on the aggregate surfaces of its cited signals; we just lift it
      // onto the finding here. Null when the inference predates the
      // surface-aware engine (legacy compatibility).
      surface_kind: (inf.scoping.surface_kind as 'public' | 'authenticated' | 'mixed' | 'unknown' | undefined) ?? null,
    });
  }

  // ── Add positive findings from healthy signals ──
  addPositiveFindings(findings, inferences, result, translations);

  // Sort: negatives first by impact, then positives, then neutrals
  findings.sort((a, b) => {
    const polarityOrder = { negative: 0, neutral: 1, positive: 2 };
    const pd = polarityOrder[a.polarity] - polarityOrder[b.polarity];
    if (pd !== 0) return pd;
    return b.impact.midpoint - a.impact.midpoint;
  });

  // Wave 2.4: filter `low` confidence_tier findings out of the projection.
  // The engine still processes them (they participate in maps, change
  // detection, calibration, etc.) — they just don't reach the UI. Showing
  // a finding the engine itself isn't sure about is worse than not showing
  // it at all. Threshold lives in deriveConfidenceTier (currently <50).
  return findings.filter((f) => f.confidence_tier !== 'low');
}

/**
 * Wave 15.4 — decision_key prefix → INFERENCE_TO_PACK-compatible pack name.
 * Used to derive the pack of an Action so linked_findings can be filtered
 * to pack-relevant findings only (avoiding the cross-pack confusion where
 * a brand_integrity action would link a scale_readiness finding via
 * shared root cause).
 *
 * Note: There's a separate DECISION_KEY_TO_PACK constant later in this
 * file that maps to *_pack suffix names (used by workspace_refs). This
 * one maps to plain pack names so they line up with INFERENCE_TO_PACK
 * values for filtering.
 */
const DECISION_KEY_PREFIX_TO_PACK: Array<{ prefix: RegExp; pack: string }> = [
  { prefix: /^(unsafe_to_scale|fix_before_scale|ready_with_risks|safe_to_scale)/, pack: 'scale_readiness' },
  { prefix: /^(revenue_leakage|revenue_at_risk|revenue_path_fragile|revenue_integrity)/, pack: 'revenue_integrity' },
  { prefix: /^(high_chargeback|moderate_chargeback|low_chargeback|chargeback_resilience)/, pack: 'chargeback_resilience' },
  { prefix: /^security_posture_/, pack: 'money_moment_exposure' },
  { prefix: /^copy_(misaligned|significant_gaps|minor_gaps|aligned)/, pack: 'copy_alignment' },
  { prefix: /^channel_integrity_/, pack: 'channel_integrity' },
  { prefix: /^discoverability_/, pack: 'discoverability' },
  { prefix: /^brand_integrity_/, pack: 'brand_integrity' },
  { prefix: /^payment_health_/, pack: 'payment_health' },
  { prefix: /^content_freshness_/, pack: 'content_freshness' },
  { prefix: /^saas_/, pack: 'saas_growth_readiness' },
];

function decisionKeyToPackName(decisionKey: string | null | undefined): string | null {
  if (!decisionKey) return null;
  for (const { prefix, pack } of DECISION_KEY_PREFIX_TO_PACK) {
    if (prefix.test(decisionKey)) return pack;
  }
  return null;
}

/**
 * Wave 15.2: extract URL from an Evidence's polymorphic payload. Different
 * payload types use different field names (url, page_url, fetched_url) so
 * we try them in order. Returns null for payloads with no surface URL
 * (e.g. behavioral session aggregates, integration snapshots).
 */
/**
 * A page reference the plan may show a customer, or null.
 *
 * This used to accept ANY non-empty string found under one of the
 * candidate keys. One of them is `source_url`, and some payloads carry
 * an evidence id there, so a cuid flowed all the way into the
 * customer's document: copy_cross_page_inconsistent shipped with
 * "Confirmar na própria página: cmqxwsfvr094boop1bwojyqg4", which is a
 * database row id presented as a link to go and check.
 *
 * Validated here rather than at the two display sites because this is
 * the single boundary every producer passes through, and a new payload
 * shape would otherwise reintroduce it.
 */
function isPageReference(v: string): boolean {
  if (v.startsWith('/')) return true;
  try {
    const u = new URL(v);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    // A bare host ("shop.com") is a legitimate off-site recon value.
    return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(v);
  }
}

function extractEvidenceUrl(ev: { payload?: unknown; url?: string }): string | null {
  // Some evidence shapes carry url at the top level (off-site recon does).
  if (typeof ev.url === 'string' && isPageReference(ev.url)) return ev.url;
  const p = ev.payload as Record<string, unknown> | undefined;
  if (!p) return null;
  const candidates = ['url', 'page_url', 'fetched_url', 'source_url', 'target_url', 'host'];
  for (const k of candidates) {
    const v = p[k];
    if (typeof v === 'string' && v && isPageReference(v)) return v;
  }
  return null;
}

export function projectActions(
  result: MultiPackResult,
  findings: FindingProjection[],
  translations?: EngineTranslations,
): ActionProjection[] {
  const coherenceScore = result.conflict_report?.resolved_decisions?.coherence_score ?? 100;
  const globalActions = result.intelligence.global_actions;
  const rootCauses = result.intelligence.root_causes;
  const valueCases = result.impact.value_cases;
  const inferences = result.inferences;

  // Wave 15: build inference.id → inference_key + inference_key → finding
  // lookups so each ActionProjection can resolve its linked_findings.
  // Same path used by enrichFindingsWithCrossRefs (line ~1207) but
  // inverted — actions point AT findings, not findings point AT actions.
  const inferenceIdToKey = new Map<string, string>();
  for (const inf of inferences) inferenceIdToKey.set(inf.id, inf.inference_key);
  const findingByInferenceKey = new Map<string, FindingProjection>();
  for (const f of findings) findingByInferenceKey.set(f.inference_key, f);

  // Wave 15.2: also build inference.id → Inference + evidence.id → Evidence
  // lookups so we can walk RC.contributing_inferences → inference.evidence_refs →
  // payload.url and produce affected_surfaces per action.
  const inferenceById = new Map<string, typeof inferences[number]>();
  for (const inf of inferences) inferenceById.set(inf.id, inf);
  const evidenceById = new Map<string, typeof result.evidence[number]>();
  for (const e of result.evidence) evidenceById.set(e.id, e);

  // Build map: root_cause_ref → sum of value case impacts
  const rcImpact = computeRootCauseImpact(rootCauses, valueCases, inferences);

  // Wave 18t — per-inference impact map for secondary action attribution.
  // Each ValueCase carries an evidence-based monetary range for its
  // inference; secondaries triggered by N inferences take the MAX of
  // those impacts (per user's product choice — soma double-counts vs
  // parent decision, max is conservative).
  const impactByInferenceKey = new Map<string, { min: number; max: number; midpoint: number }>();
  // Wave-22.6 review fix UC1 (P1.1) — parallel lookup of the
  // methodology fields (basis_type, cause, effect) per inference_key
  // so the action builder below can inherit them onto the
  // ActionProjection. Same lookup pattern as impactByInferenceKey.
  const methodologyByInferenceKey = new Map<
    string,
    { basis_type: string; cause: string; effect: string }
  >();
  for (const vc of valueCases) {
    const range = vc.estimated_impact.range;
    impactByInferenceKey.set(vc.inference_key, {
      min: range.min,
      max: range.max,
      midpoint: Math.round((range.min + range.max) / 2),
    });
    methodologyByInferenceKey.set(vc.inference_key, {
      basis_type: vc.basis_type,
      cause: resolveCause(vc, translations),
      effect: resolveEffect(vc, translations),
    });
  }

  // Phase 1B: Build decision lookup by ref for decision_status
  const decisionsByRef = new Map<string, { status: string; decision_key: string }>();
  const allDecisions = [
    result.scale_readiness.decision,
    result.revenue_integrity.decision,
    result.chargeback_resilience.decision,
    result.copy_alignment.decision,
    result.channel_integrity.decision,
    result.discoverability.decision,
    result.brand_integrity.decision,
    ...(result.saas_growth_readiness ? [result.saas_growth_readiness.decision] : []),
  ];
  for (const d of allDecisions) {
    decisionsByRef.set(makeRef('decision', d.id), { status: d.status, decision_key: d.decision_key });
  }

  // Phase 1B: Build domain action lookup by ref for effort_hint
  const allDomainActions = [
    ...result.scale_readiness.actions,
    ...result.revenue_integrity.actions,
    ...result.chargeback_resilience.actions,
    ...result.copy_alignment.actions,
    ...result.channel_integrity.actions,
    ...result.discoverability.actions,
    ...result.brand_integrity.actions,
    ...(result.saas_growth_readiness?.actions || []),
  ];
  const domainActionByRef = new Map<string, { effort_hint: string | null }>();
  for (const da of allDomainActions) {
    domainActionByRef.set(makeRef('action', da.id), da);
  }

  // Phase 1B + Wave 3.12: Build opportunity lookup by decision_ref
  const opportunityByDecisionRef = new Map<string, {
    status: string;
    uplift_hypothesis: string;
    upside_score: number;
    value_case_basis: string | null;
  }>();
  if (result.opportunities?.opportunities) {
    for (const opp of result.opportunities.opportunities) {
      for (const dref of opp.decision_refs) {
        opportunityByDecisionRef.set(dref, {
          status: opp.status,
          uplift_hypothesis: opp.uplift_hypothesis,
          upside_score: opp.raw_upside_score,
          value_case_basis: opp.value_case?.basis_type ?? null,
        });
      }
    }
  }

  // Wave 3.12: Build cluster lookup from OpportunityCompression
  const clusterByRootCauseKey = new Map<string, { key: string; count: number }>();
  if (result.composites?.opportunity_compression?.clusters) {
    for (const cluster of result.composites.opportunity_compression.clusters) {
      clusterByRootCauseKey.set(cluster.root_cause_key, {
        key: cluster.root_cause_key,
        count: cluster.finding_count,
      });
    }
  }

  const actions: ActionProjection[] = globalActions.map(action => {
    const rc = action.root_cause_ref
      ? rootCauses.find(r => makeRef('root_cause', r.id) === action.root_cause_ref)
      : null;

    // Wave 15: resolve linked findings from RC.contributing_inferences.
    // Dedupes by inference_key (same finding linked via multiple paths).
    //
    // Wave 15.4 — derive the action's pack from its decision_key and
    // filter linked_findings to inferences mapped to THAT pack only.
    // Previously, RootCause.contributing_inferences could span packs
    // (e.g. a brand_integrity action could link a scale_readiness
    // finding) which confused users: the action's secondaries spoke
    // about Trustpilot/Reclame Aqui while the linked finding was about
    // checkout domain. Now each action's linked findings strictly match
    // its own pack.
    const actionPack = (() => {
      // Try source_decisions → decision.decision_key → pack
      for (const dref of action.source_decisions ?? []) {
        const d = decisionsByRef.get(dref);
        const pack = decisionKeyToPackName(d?.decision_key);
        if (pack) return pack;
      }
      // Fallback: derive from action_key prefix
      return decisionKeyToPackName(action.action_key.split('_primary')[0].split('_secondary')[0].split('_verify')[0]);
    })();
    const linkedFindings: ActionProjection['linked_findings'] = [];
    // Wave 15.2: while walking the inferences, also harvest URLs from
    // each inference's evidence_refs. Different payload types use
    // different field names (url, page_url, fetched_url, page_url
    // again on browser traces) so we try them all.
    const surfaceSet = new Set<string>();
    if (rc) {
      const seen = new Set<string>();
      for (const infRef of rc.contributing_inferences) {
        try {
          const parsed = parseRef(infRef);
          const inferenceKey = inferenceIdToKey.get(parsed.id);
          if (!inferenceKey || seen.has(inferenceKey)) continue;
          const fp = findingByInferenceKey.get(inferenceKey);
          if (!fp) continue;
          // Wave 15.4: skip findings whose inference doesn't belong to
          // this action's pack. Keeps the drawer's "Findings que
          // justificam esta ação" honest.
          if (actionPack && INFERENCE_TO_PACK[inferenceKey] && INFERENCE_TO_PACK[inferenceKey] !== actionPack) {
            continue;
          }
          seen.add(inferenceKey);
          linkedFindings.push({
            id: fp.id,
            inference_key: fp.inference_key,
            title: fp.title,
            severity: fp.severity,
            confidence_tier: fp.confidence_tier,
            pack_key: fp.workspace_refs?.[0]?.id ?? null,
          });
          // Walk inference.evidence_refs → Evidence.payload.url
          const inf = inferenceById.get(parsed.id);
          if (inf?.evidence_refs) {
            for (const evRef of inf.evidence_refs) {
              try {
                const evId = parseRef(evRef).id;
                const ev = evidenceById.get(evId);
                if (!ev) continue;
                const url = extractEvidenceUrl(ev);
                if (url) surfaceSet.add(url);
              } catch {
                // bad ref — skip
              }
            }
          }
        } catch {
          // Invalid ref — skip
        }
      }
    }
    const affectedSurfaces = Array.from(surfaceSet).sort();

    // Wave 18t — impact attribution model:
    //   1. Secondaries (action.inference_keys non-empty) → MAX of triggering
    //      inferences' value_case impacts. Per the product decision, this
    //      is conservative: it picks the most expensive fired trigger
    //      rather than summing all triggers (which would inflate when a
    //      single prescription addresses multiple inferences).
    //   2. Primary / verification / compound actions → fall back to the
    //      RootCause aggregate (existing behavior). The primary card is
    //      the umbrella; dashboards dedupe by decision_ref so summing
    //      doesn't double-count secondaries against parent.
    let impact: { range: { min: number; max: number }; midpoint: number } | null = null;
    // Wave-22.6 review fix UC1 (P1.1) — methodology inheritance:
    // tracks the inference_key that produced the winning impact so
    // we can attach basis_type/cause/effect of the same value case
    // to the ActionProjection.
    let winningInferenceKey: string | null = null;
    if (action.inference_keys && action.inference_keys.length > 0) {
      const triggeredWithKey = action.inference_keys
        .map((k) => {
          const v = impactByInferenceKey.get(k);
          return v != null ? { ...v, inference_key: k } : null;
        })
        .filter((v): v is { min: number; max: number; midpoint: number; inference_key: string } => v != null);
      if (triggeredWithKey.length > 0) {
        const winner = triggeredWithKey.reduce((best, v) =>
          v.midpoint > best.midpoint ? v : best,
        triggeredWithKey[0]);
        impact = {
          range: { min: Math.round(winner.min), max: Math.round(winner.max) },
          midpoint: Math.round(winner.midpoint),
        };
        winningInferenceKey = winner.inference_key;
      }
    }
    if (!impact) {
      impact = rc && rcImpact.has(rc.root_cause_key)
        ? rcImpact.get(rc.root_cause_key)!
        : null;
    }
    // Resolve methodology fields — prefer the winning inference's
    // value case (when this action is a secondary), else fall back
    // to the first matching inference_key with methodology data
    // (when the action carries inferences but none of them produced
    // a winning impact for some reason).
    const methodology =
      (winningInferenceKey ? methodologyByInferenceKey.get(winningInferenceKey) : null) ??
      (action.inference_keys
        ? action.inference_keys
            .map((k) => methodologyByInferenceKey.get(k))
            .find((m): m is { basis_type: string; cause: string; effect: string } => m != null) ?? null
        : null);

    // Compute priority score: impact midpoint × (confidence/100) × cross-pack multiplier
    // Phase 27: Coherence affects action priority — incoherent actions are less reliable
    const impactMid = impact?.midpoint || 0;
    const crossPackMultiplier = action.cross_pack_impact > 1 ? 1.5 : 1.0;
    const coherenceMultiplier = coherenceScore < 70 ? Math.max(0.7, coherenceScore / 100) : 1.0;
    const priorityScore = Math.round(impactMid * (action.confidence / 100) * crossPackMultiplier * coherenceMultiplier);

    // Translate root cause title using root_cause_key
    const actionRcTitle = rc
      ? (translations?.root_cause_titles?.[rc.root_cause_key] ?? rc.title)
      : null;

    // Phase 1B: Map action_type to category
    const category = mapActionTypeToCategory(action.action_type);

    // Phase 1B: Resolve decision_status from source decisions
    const decisionStatus = resolveDecisionStatus(action.source_decisions, decisionsByRef);

    // Phase 1B: Resolve operational_status from matching incident/opportunity
    const operationalStatus = resolveOperationalStatus(action.source_decisions, category, opportunityByDecisionRef);

    // Phase 1B: Resolve effort_hint from domain actions via merged_from
    let effortHint = resolveEffortHint(action.merged_from, domainActionByRef);
    // Wave 18g+ fallback: domain actions almost never carry an
    // effort_hint today, so resolveEffortHint returns null for ~100% of
    // actions. The /app/actions scatter plot defaults every dot to
    // x=0.5 (medium effort) in that case, which means the "Vitórias
    // Rápidas" quadrant (left side = low effort + high impact) is
    // empty by construction even when fast wins exist.
    //
    // When the catalog ships an estimated_effort_hours instead, bucket
    // it into the 5-point hint scale the scatter plot consumes. Keeps
    // the existing domain-action source winning when it ever fires.
    if (!effortHint) {
      const hours =
        action.estimated_effort_hours ??
        lookupRemediationForAction(action.action_key)?.estimated_effort_hours ??
        null;
      if (hours != null) {
        effortHint =
          hours < 4
            ? 'trivial'
            : hours < 12
              ? 'low'
              : hours < 40
                ? 'medium'
                : hours < 100
                  ? 'high'
                  : 'very_high';
      }
    }

    // Phase 1B: Change class from change report (cross-reference via action_key)
    const changeClass = buildActionChangeClass(action.action_key, result);

    // Phase 1B: Verification maturity (derived from decision lifecycle state)
    const verificationMaturity = buildActionVerificationMaturity(action, decisionsByRef);

    // Phase 1B: Derive resolve_path
    const resolvePath = deriveResolvePath(category, verificationMaturity, decisionStatus);

    // Wave 3.12: Auto-verify opportunities on improvement. When the engine
    // detects an improvement on a finding linked to an opportunity that's
    // been marked as 'implemented', auto-advance to 'verified'.
    const finalOperationalStatus =
      category === 'opportunity' &&
      changeClass === 'improvement' &&
      operationalStatus === 'implemented'
        ? 'verified'
        : operationalStatus;

    return {
      id: action.action_key,
      title: action.title,
      description: action.description,
      root_cause: actionRcTitle,
      root_cause_key: rc?.root_cause_key ?? null,
      impact: impact ? { monthly_range: impact.range, midpoint: impact.midpoint } : null,
      confidence: action.confidence,
      confidence_tier: deriveConfidenceTier(action.confidence),
      cross_pack: action.cross_pack_impact > 1,
      priority_score: priorityScore,
      severity: action.severity,
      action_type: action.action_type,
      // Wave-22.6 review fix UC1 (P1.1) — inherit methodology from
      // the winning value case so MethodologyPopover can render on
      // /app/actions ImpactBadges.
      basis_type: methodology?.basis_type ?? null,
      cause: methodology?.cause ?? null,
      effect: methodology?.effect ?? null,
      category,
      operational_status: finalOperationalStatus,
      decision_status: decisionStatus,
      effort_hint: effortHint,
      // Phase 2.5: prefer the GlobalAction's carried-through fields
      // (set by the Action deriver when a catalog entry exists for
      // the source decision). Fall back to a catalog lookup by
      // action_key so actions whose deriver path doesn't populate
      // directly still get content.
      //
      // Wave 18s — when neither the carried-through value nor the
      // catalog has remediation_steps (which is the common case for
      // derived secondary actions, since their action_key strips to
      // a decision_key that almost never matches a catalog entry
      // keyed by inference_key), split the action title into 1–5
      // steps. The title is already locale-resolved at projection
      // time (engine.tr() translated it), so the resulting steps
      // inherit the user's locale automatically — no new i18n keys
      // needed. This lights up the drawer's "Como Corrigir" section
      // for every action that previously rendered nothing.
      ...(() => {
        // Wave 18t — prefer catalog lookup by inference_key (now that
        // secondaries carry their triggering inferences). Falls back to
        // the legacy action_key-based lookup for primary/verification
        // actions. If neither yields steps, the Wave 18s title splitter
        // produces locale-correct steps from the prose title.
        const inferenceEntry =
          action.inference_keys && action.inference_keys.length > 0
            ? action.inference_keys.map((k) => lookupRemediation(k)).find((e) => e != null) ?? null
            : null;
        const legacyEntry = inferenceEntry ?? lookupRemediationForAction(action.action_key);
        const tRemed =
          translations?.remediation && action.inference_keys
            ? action.inference_keys.map((k) => translatedRemediation(k, translations)).find((t) => t != null) ?? null
            : null;
        const carried =
          tRemed?.remediation_steps ??
          action.remediation_steps ??
          legacyEntry?.remediation_steps ??
          null;
        const remediation_steps =
          carried && carried.length > 0
            ? carried
            : splitTitleIntoSteps(action.title);
        return {
          remediation_steps,
          estimated_effort_hours:
            action.estimated_effort_hours ??
            legacyEntry?.estimated_effort_hours ??
            null,
          verification_strategy:
            action.verification_strategy ??
            legacyEntry?.verification_strategy ??
            null,
          verification_notes:
            tRemed?.verification_notes ??
            action.verification_notes ??
            legacyEntry?.verification_notes ??
            null,
          verification_eta_seconds:
            action.verification_eta_seconds ??
            legacyEntry?.verification_eta_seconds ??
            null,
        };
      })(),
      change_class: changeClass,
      verification_maturity: verificationMaturity,
      resolve_path: resolvePath,
      // Wave 3.12: Opportunity enrichment
      ...resolveOpportunityData(action.source_decisions, category, opportunityByDecisionRef),
      cluster_key: rc ? (clusterByRootCauseKey.has(rc.root_cause_key) ? rc.root_cause_key : null) : null,
      cluster_count: rc ? (clusterByRootCauseKey.get(rc.root_cause_key)?.count ?? null) : null,
      // Wave 7.2: Recovery fields — enriched by dashboard aggregator
      recovery_delta_cents: null,
      recovery_confidence: null,
      recovery_narrative: null,
      // Wave 15: findings that justify this action
      linked_findings: linkedFindings,
      // Wave 15.2: specific URLs where this action applies
      affected_surfaces: affectedSurfaces,
      // Wave 18t: triggering inference keys carried through from
      // the engine→deriver path. Empty for primary actions.
      inference_keys: action.inference_keys ?? [],
      // Wave 22.5 — aggregate surface_kind across the linked findings.
      // Cross-surface actions (touching public + authenticated findings)
      // surface as 'mixed' so the action drawer can render the right
      // badge ("affects both marketing site + app").
      surface_kind: (() => {
        const kinds = new Set<string>();
        for (const lf of linkedFindings) {
          const fp = findingByInferenceKey.get(lf.inference_key);
          if (fp?.surface_kind) kinds.add(fp.surface_kind);
        }
        if (kinds.size === 0) return null;
        if (kinds.size > 1) return 'mixed';
        if (kinds.has('mixed')) return 'mixed';
        return Array.from(kinds)[0] as 'public' | 'authenticated' | 'mixed' | 'unknown';
      })(),
    };
  });

  // ── Wave 4.7: Inject compound-finding actions ──
  if (result.composites?.compound_findings) {
    for (const cf of result.composites.compound_findings) {
      const compoundAction: ActionProjection = {
        id: cf.id,
        title: translations?.compound_type_titles?.[cf.compound_type] || COMPOUND_TYPE_TITLES[cf.compound_type] || cf.compound_type,
        description: cf.narrative,
        root_cause: null,
        root_cause_key: cf.compound_type,
        impact: {
          monthly_range: { min: Math.round(cf.combined_impact_cents * 0.7), max: cf.combined_impact_cents },
          midpoint: cf.combined_impact_cents,
        },
        confidence: cf.confidence === 'confirmed' ? 85 : cf.confidence === 'likely' ? 65 : 50,
        confidence_tier: deriveConfidenceTier(cf.confidence === 'confirmed' ? 85 : cf.confidence === 'likely' ? 65 : 50),
        cross_pack: true,
        priority_score: Math.round(cf.combined_impact_cents * 1.5), // compound boost
        severity: cf.severity,
        action_type: 'risk_mitigation',
        // Wave-22.6 review fix UC1 (P1.1) — compound actions don't
        // inherit from a single value case; the impact is summed
        // across multiple findings. basis_type set to null so the
        // ImpactBadge popover doesn't render misleading per-finding
        // methodology on an aggregate row.
        basis_type: null,
        cause: null,
        effect: null,
        category: 'incident',
        operational_status: null,
        decision_status: null,
        effort_hint: null,
        remediation_steps: cf.remediation_chain,
        estimated_effort_hours: null,
        verification_strategy: 'heuristic_recompute',
        verification_notes: COMPOUND_VERIFICATION_NOTE[resolveCatalogLocale(translations?.locale)],
        verification_eta_seconds: null,
        change_class: null,
        verification_maturity: null,
        resolve_path: 'fix',
        uplift_hypothesis: null,
        upside_score: null,
        value_case_basis: null,
        cluster_key: null,
        cluster_count: null,
        recovery_delta_cents: null,
        recovery_confidence: null,
        recovery_narrative: null,
        // Wave 15: compound actions link findings from their chain.
        // ChainLink.finding_key IS the inference_key — resolve to the
        // FindingProjection so the drawer shows them alongside the
        // ordered remediation chain.
        linked_findings: (() => {
          const out: ActionProjection['linked_findings'] = [];
          const seen = new Set<string>();
          for (const link of cf.chain ?? []) {
            const key = link?.finding_key;
            if (!key || seen.has(key)) continue;
            const fp = findingByInferenceKey.get(key);
            if (!fp) continue;
            seen.add(key);
            out.push({
              id: fp.id,
              inference_key: fp.inference_key,
              title: fp.title,
              severity: fp.severity,
              confidence_tier: fp.confidence_tier,
              pack_key: fp.workspace_refs?.[0]?.id ?? null,
            });
          }
          return out;
        })(),
        // The pages the linked findings were seen on, like every other
        // action. The compound's own list holds typical paths
        // ("/checkout, /pricing"), which this site may not have.
        affected_surfaces: [
          ...new Set(
            (cf.chain ?? [])
              .map((link) => findingByInferenceKey.get(link.finding_key)?.source_url)
              .filter((url): url is string => Boolean(url)),
          ),
        ],
        // Wave 18t: compound chains aggregate multiple inferences; carry
        // them so the projection layer can dedupe at dashboard sums.
        inference_keys: Array.isArray(cf.chain)
          ? cf.chain.map((c: { finding_key?: string }) => c.finding_key).filter((k: string | undefined): k is string => Boolean(k))
          : [],
        // Wave 22.5 — compound actions inherently span whatever surfaces
        // the chain links touch. Aggregate across the linked findings:
        // if the chain spans public + authenticated, surface_kind is
        // 'mixed' (the typical case for compound chains, which is
        // exactly the value-add of the compound view).
        surface_kind: (() => {
          const kinds = new Set<string>();
          for (const link of cf.chain ?? []) {
            const key = link?.finding_key;
            if (!key) continue;
            const fp = findingByInferenceKey.get(key);
            if (fp?.surface_kind) kinds.add(fp.surface_kind);
          }
          if (kinds.size === 0) return null;
          if (kinds.size > 1) return 'mixed';
          if (kinds.has('mixed')) return 'mixed';
          return Array.from(kinds)[0] as 'public' | 'authenticated' | 'mixed' | 'unknown';
        })(),
      };
      actions.push(compoundAction);
    }
  }

  // Sort: PRIMARY impact midpoint DESC, SECONDARY confidence DESC, TERTIARY severity
  const severityOrder: Record<string, number> = { critical: 4, high: 3, medium: 2, low: 1, none: 0 };
  actions.sort((a, b) => {
    const impactDiff = (b.impact?.midpoint || 0) - (a.impact?.midpoint || 0);
    if (impactDiff !== 0) return impactDiff;
    const confDiff = b.confidence - a.confidence;
    if (confDiff !== 0) return confDiff;
    return (severityOrder[b.severity] || 0) - (severityOrder[a.severity] || 0);
  });

  return actions;
}

// ──────────────────────────────────────────────
// Phase 1B UX: Action projection helpers
// ──────────────────────────────────────────────

function mapActionTypeToCategory(
  actionType: string,
): ActionProjection['category'] {
  switch (actionType) {
    case 'risk_mitigation': return 'incident';
    case 'opportunity_capture': return 'opportunity';
    case 'verification': return 'verification';
    case 'observation': return 'observation';
    default: return 'observation';
  }
}

function resolveDecisionStatus(
  sourceDecisions: string[],
  decisionsByRef: Map<string, { status: string; decision_key: string }>,
): string | null {
  for (const ref of sourceDecisions) {
    const d = decisionsByRef.get(ref);
    if (d) return d.status;
  }
  return null;
}

function resolveOperationalStatus(
  sourceDecisions: string[],
  category: ActionProjection['category'],
  opportunityByDecisionRef: Map<string, { status: string; uplift_hypothesis: string; upside_score: number; value_case_basis: string | null }>,
): string | null {
  // For opportunity actions, look up matching opportunity status
  if (category === 'opportunity') {
    for (const ref of sourceDecisions) {
      const opp = opportunityByDecisionRef.get(ref);
      if (opp) return opp.status;
    }
  }
  return null;
}

function resolveOpportunityData(
  sourceDecisions: string[],
  category: ActionProjection['category'],
  opportunityByDecisionRef: Map<string, { status: string; uplift_hypothesis: string; upside_score: number; value_case_basis: string | null }>,
): { uplift_hypothesis: string | null; upside_score: number | null; value_case_basis: 'data_driven' | 'heuristic' | 'mixed' | null } {
  if (category !== 'opportunity') return { uplift_hypothesis: null, upside_score: null, value_case_basis: null };
  for (const ref of sourceDecisions) {
    const opp = opportunityByDecisionRef.get(ref);
    if (opp) return {
      uplift_hypothesis: opp.uplift_hypothesis,
      upside_score: opp.upside_score,
      value_case_basis: (opp.value_case_basis as any) || null,
    };
  }
  return { uplift_hypothesis: null, upside_score: null, value_case_basis: null };
}

function resolveEffortHint(
  mergedFrom: string[],
  domainActionByRef: Map<string, { effort_hint: string | null }>,
): string | null {
  for (const ref of mergedFrom) {
    const da = domainActionByRef.get(ref);
    if (da?.effort_hint) return da.effort_hint;
  }
  return null;
}

function buildActionChangeClass(
  actionKey: string,
  result: MultiPackResult,
): ActionProjection['change_class'] {
  if (!result.change_report) return null;

  const report = result.change_report;

  for (const dc of report.regressions) {
    if (dc.decision_key.includes(actionKey) || actionKey.includes(dc.decision_key)) {
      return 'regression';
    }
  }
  for (const dc of report.improvements) {
    if (dc.decision_key.includes(actionKey) || actionKey.includes(dc.decision_key)) {
      return 'improvement';
    }
  }
  for (const dc of report.new_issues) {
    if (dc.decision_key.includes(actionKey) || actionKey.includes(dc.decision_key)) {
      return 'new_issue';
    }
  }
  for (const dc of report.resolved_issues) {
    if (dc.decision_key.includes(actionKey) || actionKey.includes(dc.decision_key)) {
      return 'resolved';
    }
  }
  for (const dc of report.stable_risks) {
    if (dc.decision_key.includes(actionKey) || actionKey.includes(dc.decision_key)) {
      return 'stable_risk';
    }
  }

  return null;
}

function buildActionVerificationMaturity(
  action: { source_decisions: string[] },
  decisionsByRef: Map<string, { status: string; decision_key: string }>,
): ActionProjection['verification_maturity'] {
  // Map the engine's decision status to the projection-layer
  // VerificationStage union (Wave 2.4 renamed for operator-facing clarity).
  //   'created'   → static_evidence       (real but not yet corroborated)
  //   'confirmed' → confirming            (browser run in progress)
  //   'resolved'  → confirmed             (browser corroborated in runtime)
  //   'stale'     → confirmation_expired  (was confirmed, now too old)
  //   'regressed' → evidence_weakened     (was confirmed, now weaker)
  for (const ref of action.source_decisions) {
    const d = decisionsByRef.get(ref);
    if (!d) continue;
    switch (d.status) {
      case 'created': return 'static_evidence';
      case 'confirmed': return 'confirming';
      case 'resolved': return 'confirmed';
      case 'stale': return 'confirmation_expired';
      case 'regressed': return 'evidence_weakened';
      default: return null;
    }
  }
  return null;
}

function deriveResolvePath(
  category: ActionProjection['category'],
  verificationMaturity: ActionProjection['verification_maturity'],
  decisionStatus: string | null,
): ActionProjection['resolve_path'] {
  if (category === 'incident') {
    if (verificationMaturity === 'confirmed' && decisionStatus === 'resolved') {
      return 'track';
    }
    return 'fix';
  }
  if (category === 'opportunity') return 'verify';
  if (category === 'verification') return 'verify';
  return null;
}

export function projectWorkspaces(
  result: MultiPackResult,
  allFindings?: FindingProjection[],
  translations?: EngineTranslations,
): WorkspaceProjection[] {
  const findings = allFindings || projectFindings(result, translations);
  const conflictReport = result.conflict_report;

  // Build coherence map from conflict report
  const coherenceByDecisionRef = buildCoherenceMap(conflictReport, result);

  // Phase 27: Build confidence narrative from profile/impact state
  const narrative = buildConfidenceNarrative(result, translations);

  // Phase 2 UX: Build workspace-level change summaries
  const changeReport = projectChangeReport(result, translations, translations?.locale);
  const changeSummaryMap = buildWorkspaceChangeSummaries(changeReport);

  const scaleFindings = findings.filter(f => f.pack === 'scale_readiness');
  const revenueFindings = findings.filter(f => f.pack === 'revenue_integrity');
  const chargebackFindings = findings.filter(f => f.pack === 'chargeback_resilience');
  const securityFindings = findings.filter(f => f.pack === 'money_moment_exposure');
  const copyAlignmentFindings = findings.filter(f => f.pack === 'copy_alignment');
  const channelIntegrityFindings = findings.filter(f => f.pack === 'channel_integrity');
  const discoverabilityFindings = findings.filter(f => f.pack === 'discoverability');
  const brandIntegrityFindings = findings.filter(f => f.pack === 'brand_integrity');
  const funnelJourneyFindings = findings.filter(f => f.pack === 'funnel_journey');
  const competitiveLensFindings = findings.filter(f => f.pack === 'competitive_lens');
  const saasFindings = findings.filter(f => f.pack === 'saas_growth_readiness');

  const wn = translations?.workspace_names;

  const workspaces: WorkspaceProjection[] = [
    buildWorkspaceProjection(
      'preflight', wn?.preflight ?? 'Preflight', 'preflight',
      'scale_readiness_pack',
      result.scale_readiness.decision.decision_key,
      result.scale_readiness.decision.decision_impact,
      scaleFindings,
      coherenceByDecisionRef.get(makeRef('decision', result.scale_readiness.decision.id)) || null,
      narrative,
      changeSummaryMap.get('scale_readiness_pack') ?? null,
    ),
    buildWorkspaceProjection(
      'revenue', wn?.revenue ?? 'Revenue Analysis', 'revenue',
      'revenue_integrity_pack',
      result.revenue_integrity.decision.decision_key,
      result.revenue_integrity.decision.decision_impact,
      revenueFindings,
      coherenceByDecisionRef.get(makeRef('decision', result.revenue_integrity.decision.id)) || null,
      narrative,
      changeSummaryMap.get('revenue_integrity_pack') ?? null,
    ),
    buildWorkspaceProjection(
      'chargeback', wn?.chargeback ?? 'Chargeback Analysis', 'chargeback',
      'chargeback_resilience_pack',
      result.chargeback_resilience.decision.decision_key,
      result.chargeback_resilience.decision.decision_impact,
      chargebackFindings,
      coherenceByDecisionRef.get(makeRef('decision', result.chargeback_resilience.decision.id)) || null,
      narrative,
      changeSummaryMap.get('chargeback_resilience_pack') ?? null,
    ),
    buildWorkspaceProjection(
      'security_posture', wn?.security_posture ?? 'Security Posture', 'security_posture',
      'money_moment_exposure_pack',
      result.money_moment_exposure.decision.decision_key,
      result.money_moment_exposure.decision.decision_impact,
      securityFindings,
      coherenceByDecisionRef.get(makeRef('decision', result.money_moment_exposure.decision.id)) || null,
      narrative,
      changeSummaryMap.get('money_moment_exposure_pack') ?? null,
    ),
  ];

  // Copy Alignment, Channel Integrity, Discoverability, and Brand
  // Integrity workspaces always render — even with zero findings — so
  // the user gets a visible state decision (e.g. "copy_aligned",
  // "brand_integrity_strong") instead of the workspace silently
  // disappearing. Empty findings + a state decision is meaningful UX:
  // "we looked, nothing to report". Hiding the workspace makes it
  // ambiguous whether the pack ran at all.
  workspaces.push(
    buildWorkspaceProjection(
      'copy_alignment', wn?.copy_alignment ?? 'Copy Alignment', 'copy_alignment',
      'copy_alignment_pack',
      result.copy_alignment.decision.decision_key,
      result.copy_alignment.decision.decision_impact,
      copyAlignmentFindings,
      coherenceByDecisionRef.get(makeRef('decision', result.copy_alignment.decision.id)) || null,
      narrative,
      changeSummaryMap.get('copy_alignment_pack') ?? null,
    ),
  );

  workspaces.push(
    buildWorkspaceProjection(
      'channel_integrity', wn?.channel_integrity ?? 'Channel Integrity', 'channel_integrity',
      'channel_integrity_pack',
      result.channel_integrity.decision.decision_key,
      result.channel_integrity.decision.decision_impact,
      channelIntegrityFindings,
      coherenceByDecisionRef.get(makeRef('decision', result.channel_integrity.decision.id)) || null,
      narrative,
      changeSummaryMap.get('channel_integrity_pack') ?? null,
    ),
  );

  workspaces.push(
    buildWorkspaceProjection(
      'discoverability', wn?.discoverability ?? 'Discoverability', 'discoverability',
      'discoverability_pack',
      result.discoverability.decision.decision_key,
      result.discoverability.decision.decision_impact,
      discoverabilityFindings,
      coherenceByDecisionRef.get(makeRef('decision', result.discoverability.decision.id)) || null,
      narrative,
      changeSummaryMap.get('discoverability_pack') ?? null,
    ),
  );

  workspaces.push(
    buildWorkspaceProjection(
      'brand_integrity', wn?.brand_integrity ?? 'Brand Integrity', 'brand_integrity',
      'brand_integrity_pack',
      result.brand_integrity.decision.decision_key,
      result.brand_integrity.decision.decision_impact,
      brandIntegrityFindings,
      coherenceByDecisionRef.get(makeRef('decision', result.brand_integrity.decision.id)) || null,
      narrative,
      changeSummaryMap.get('brand_integrity_pack') ?? null,
    ),
  );

  // Wave 20.6 — funnel_journey workspace.
  //
  // The funnel_journey pack tags ~30 inference keys (navigation_dead_ends,
  // decision_moment_anxiety, expansion_ceiling, post_purchase_abandonment,
  // consideration_friction, etc. — see INFERENCE_TO_PACK) but historically
  // had no workspace projection: findings were generated, paid for in CPU
  // + LLM cost, and went straight to /dev/null. The "workspace findings
  // sum equals total findings" test allow-listed this pack to keep CI
  // green, which was the signal the surface was missing.
  //
  // Unlike the other packs, funnel_journey has no pack-level decision in
  // MultiPackResult — there is no `result.funnel_journey.decision`. We
  // synthesize the workspace's decision_key + decision_impact from the
  // worst severity in the finding set, mirroring how the user perceives
  // it: many findings of low severity ≠ one finding of critical severity.
  // Always emits (even with zero findings) so the user sees a definitive
  // "we looked, nothing material" state.
  const severityRank: Record<string, number> = { critical: 4, high: 3, medium: 2, low: 1 };
  const worstFunnelSeverity = funnelJourneyFindings.reduce(
    (max, f) => Math.max(max, severityRank[f.severity] ?? 0),
    0,
  );
  const funnelDecisionKey =
    funnelJourneyFindings.length === 0
      ? 'funnel_journey_clear'
      : worstFunnelSeverity >= 3
        ? 'funnel_journey_friction_high'
        : worstFunnelSeverity >= 2
          ? 'funnel_journey_friction_moderate'
          : 'funnel_journey_friction_low';
  const funnelDecisionImpact =
    funnelJourneyFindings.length === 0
      ? 'No structural friction detected on the buyer journey today.'
      : worstFunnelSeverity >= 3
        ? 'Structural friction on the buyer journey is dropping conversion at material steps.'
        : 'Some friction on the buyer journey. Visible but not yet at material-impact levels.';
  workspaces.push(
    buildWorkspaceProjection(
      'funnel_journey', wn?.funnel_journey ?? 'Funnel Journey', 'funnel_journey',
      'funnel_journey_pack',
      funnelDecisionKey,
      funnelDecisionImpact,
      funnelJourneyFindings,
      null, // synthesized decision. No pack-level coherence to attach
      narrative,
      changeSummaryMap.get('funnel_journey_pack') ?? null,
    ),
  );

  // Wave 24 — competitive_lens workspace.
  //
  // No pack-level decision in MultiPackResult (same as funnel_journey
  // — competitive_lens is signal-driven, not decision-driven). Worst
  // finding severity synthesizes the workspace state. Always emits so
  // the user sees a definitive "we're watching the peer set" surface
  // even before any competitor is curated.
  const worstCompetitiveSeverity = competitiveLensFindings.reduce(
    (max, f) => Math.max(max, severityRank[f.severity] ?? 0),
    0,
  );
  const competitiveDecisionKey =
    competitiveLensFindings.length === 0
      ? 'competitive_lens_clear'
      : worstCompetitiveSeverity >= 3
        ? 'competitive_lens_pressure_high'
        : worstCompetitiveSeverity >= 2
          ? 'competitive_lens_pressure_moderate'
          : 'competitive_lens_pressure_low';
  const competitiveDecisionImpact =
    competitiveLensFindings.length === 0
      ? 'Nenhuma pressão competitiva material detectada no ciclo atual.'
      : worstCompetitiveSeverity >= 3
        ? 'Pressão competitiva alta. Diferenciação ou trust posture estão materialmente atrás do peer set.'
        : 'Pressão competitiva detectada. Diferenças vs peer set visíveis, ainda não em nível material.';
  workspaces.push(
    buildWorkspaceProjection(
      'competitive_lens', wn?.competitive_lens ?? 'Competitive Lens', 'competitive_lens',
      'competitive_lens_pack',
      competitiveDecisionKey,
      competitiveDecisionImpact,
      competitiveLensFindings,
      null, // synthesized decision. No pack-level coherence to attach
      narrative,
      changeSummaryMap.get('competitive_lens_pack') ?? null,
    ),
  );

  // Add SaaS workspace only if pack is eligible and has findings
  if (result.saas_growth_readiness && saasFindings.length > 0) {
    workspaces.push(
      buildWorkspaceProjection(
        'saas', wn?.saas ?? 'SaaS Growth', 'preflight' as any, // reuses preflight type for workspace
        'saas_growth_readiness_pack',
        result.saas_growth_readiness.decision.decision_key,
        result.saas_growth_readiness.decision.decision_impact,
        saasFindings,
        coherenceByDecisionRef.get(makeRef('decision', result.saas_growth_readiness.decision.id)) || null,
        narrative,
        changeSummaryMap.get('saas_growth_readiness_pack') ?? null,
      ),
    );
  }

  // ── Behavioral workspaces (pixel-dependent) ──
  //
  // Phase B: emit ALL 7 cards always, even when there's no pixel data.
  // The UI uses `pixel_status` to render greyed-out placeholders that
  // direct the user to install the snippet, plus a yellow banner above
  // the Behavioral category. This intentionally goes against the
  // "core" workspaces' filter-when-empty behavior because the missing
  // pixel data is a configuration step the user can act on, not a
  // genuinely empty state.
  const behavioralWorkspaceConfigs: { key: keyof typeof result.behavioral_packs; id: string; name: string; type: import('./types').WorkspaceProjectionType; packKey: string }[] = [
    { key: 'first_impression', id: 'first_impression', name: 'First Impression Revenue', type: 'first_impression', packKey: 'first_impression_revenue_pack' },
    { key: 'action_value', id: 'action_value', name: 'Action Value Map', type: 'action_value', packKey: 'action_value_map_pack' },
    { key: 'acquisition_integrity', id: 'acquisition_integrity', name: 'Acquisition Integrity', type: 'acquisition_integrity', packKey: 'acquisition_integrity_pack' },
    { key: 'mobile_revenue', id: 'mobile_revenue', name: 'Mobile Revenue Exposure', type: 'mobile_revenue', packKey: 'mobile_revenue_exposure_pack' },
    { key: 'friction_tax', id: 'friction_tax', name: 'Friction Tax', type: 'friction_tax', packKey: 'friction_tax_pack' },
    { key: 'trust_gap', id: 'trust_gap', name: 'Trust Revenue Gap', type: 'trust_gap', packKey: 'trust_revenue_gap_pack' },
    { key: 'path_efficiency', id: 'path_efficiency', name: 'Path to Purchase Efficiency', type: 'path_efficiency', packKey: 'path_efficiency_pack' },
  ];

  const BEHAVIORAL_PACK_FILTER: Record<string, string> = {
    first_impression_revenue_pack: 'first_impression_revenue',
    action_value_map_pack: 'action_value_map',
    acquisition_integrity_pack: 'acquisition_integrity',
    mobile_revenue_exposure_pack: 'mobile_revenue_exposure',
    friction_tax_pack: 'friction_tax',
    trust_revenue_gap_pack: 'trust_revenue_gap',
    path_efficiency_pack: 'path_efficiency',
  };

  // Derive pixel status from the pack-eligibility result. computePackEligibility
  // is called with the real behavioralContext from recompute.ts (Phase A.2),
  // so this is authoritative. The required threshold is hard-coded at 20
  // sessions to match isBehavioralPackEligible — if that constant ever
  // moves we should expose it from the eligibility module.
  const REQUIRED_SESSIONS = 20;
  const behavioralElig = result.pack_eligibility.behavioral_workspaces;
  // Reverse-engineer the current session count from the eligibility's
  // confidence (which is min(1, sessionCount/100)). Capped at 100 by the
  // eligibility helper, so we can't recover the exact number above 100,
  // but we can show "100+" via the "active" state which doesn't need it.
  const inferredSessionCount = Math.round(behavioralElig.confidence * 100);
  let pixelStatus: import('./types').PixelStatus;
  let pixelProgress: { current: number; required: number } | null = null;
  if (behavioralElig.eligible) {
    pixelStatus = 'active';
  } else if (behavioralElig.confidence > 0) {
    // confidence > 0 means hasBehavioralEvidence === true → snippet is
    // installed but the session count is below threshold.
    pixelStatus = 'collecting';
    pixelProgress = { current: inferredSessionCount, required: REQUIRED_SESSIONS };
  } else {
    pixelStatus = 'unconfigured';
  }

  for (const bwc of behavioralWorkspaceConfigs) {
    const pack = result.behavioral_packs?.[bwc.key] ?? null;
    const packFilter = BEHAVIORAL_PACK_FILTER[bwc.packKey];
    const packFindings = pack ? findings.filter(f => f.pack === packFilter) : [];

    // Resolve display strings — use the engine's decision when available,
    // fall back to neutral placeholders so the card renders cleanly even
    // when the pack didn't run (no pixel data → no decision).
    const translatedName = wn?.[bwc.id] ?? bwc.name;
    const decisionKey = pack?.decision.decision_key ?? `${bwc.id}_no_data`;
    const decisionImpact = pack?.decision.decision_impact ?? 'observe';
    const coherence = pack
      ? coherenceByDecisionRef.get(makeRef('decision', pack.decision.id)) || null
      : null;

    workspaces.push(
      buildWorkspaceProjection(
        bwc.id,
        translatedName,
        bwc.type,
        bwc.packKey,
        decisionKey,
        decisionImpact,
        packFindings,
        coherence,
        narrative,
        changeSummaryMap.get(bwc.packKey) ?? null,
        'behavioral',
        pixelStatus,
        pixelProgress,
      ),
    );
  }

  return workspaces;
}

// ──────────────────────────────────────────────
// Phase 2 UX: Workspace-level change summaries
// ──────────────────────────────────────────────

/** Map decision_key values to their owning pack_key. */
const DECISION_KEY_TO_PACK: Record<string, string> = {
  // Scale Readiness
  unsafe_to_scale_traffic: 'scale_readiness_pack',
  fix_before_scale: 'scale_readiness_pack',
  ready_with_risks: 'scale_readiness_pack',
  safe_to_scale: 'scale_readiness_pack',
  // Revenue Integrity
  revenue_leakage_detected: 'revenue_integrity_pack',
  revenue_at_risk: 'revenue_integrity_pack',
  revenue_path_fragile: 'revenue_integrity_pack',
  revenue_integrity_stable: 'revenue_integrity_pack',
  // Chargeback Resilience
  high_chargeback_risk: 'chargeback_resilience_pack',
  moderate_chargeback_risk: 'chargeback_resilience_pack',
  low_chargeback_risk: 'chargeback_resilience_pack',
  chargeback_resilience_strong: 'chargeback_resilience_pack',
  // Copy Alignment (Wave 3.10)
  copy_misaligned: 'copy_alignment_pack',
  copy_significant_gaps: 'copy_alignment_pack',
  copy_minor_gaps: 'copy_alignment_pack',
  copy_aligned: 'copy_alignment_pack',
  // SaaS Growth Readiness
  is_saas_growth_ready_result: 'saas_growth_readiness_pack',
  // Channel Integrity
  channel_integrity_critical: 'channel_integrity_pack',
  channel_integrity_elevated: 'channel_integrity_pack',
  channel_integrity_weak: 'channel_integrity_pack',
  channel_integrity_strong: 'channel_integrity_pack',
  is_channel_integrity_compromised_result: 'channel_integrity_pack',
  // Discoverability
  discoverability_critically_weak: 'discoverability_pack',
  discoverability_gaps_significant: 'discoverability_pack',
  discoverability_improvable: 'discoverability_pack',
  discoverability_adequate: 'discoverability_pack',
  // Brand Integrity
  brand_integrity_critical: 'brand_integrity_pack',
  brand_integrity_elevated: 'brand_integrity_pack',
  brand_integrity_weak: 'brand_integrity_pack',
  brand_integrity_strong: 'brand_integrity_pack',
  // Behavioral workspaces (pixel-dependent)
  first_session_conversion_critically_low: 'first_impression_revenue_pack',
  first_session_conversion_below_benchmark: 'first_impression_revenue_pack',
  first_session_conversion_improvable: 'first_impression_revenue_pack',
  first_session_conversion_healthy: 'first_impression_revenue_pack',
  actions_disconnected_from_revenue: 'action_value_map_pack',
  action_value_misaligned: 'action_value_map_pack',
  action_value_improvable: 'action_value_map_pack',
  action_value_aligned: 'action_value_map_pack',
  paid_traffic_wasted: 'acquisition_integrity_pack',
  paid_traffic_friction_high: 'acquisition_integrity_pack',
  paid_traffic_improvable: 'acquisition_integrity_pack',
  acquisition_integrity_strong: 'acquisition_integrity_pack',
  mobile_revenue_critically_exposed: 'mobile_revenue_exposure_pack',
  mobile_revenue_gap_significant: 'mobile_revenue_exposure_pack',
  mobile_revenue_gap_moderate: 'mobile_revenue_exposure_pack',
  mobile_experience_healthy: 'mobile_revenue_exposure_pack',
  friction_tax_critical: 'friction_tax_pack',
  friction_tax_elevated: 'friction_tax_pack',
  friction_tax_moderate: 'friction_tax_pack',
  friction_tax_low: 'friction_tax_pack',
  trust_gap_blocking_revenue: 'trust_revenue_gap_pack',
  trust_gap_significant: 'trust_revenue_gap_pack',
  trust_gap_moderate: 'trust_revenue_gap_pack',
  trust_confidence_strong: 'trust_revenue_gap_pack',
  path_critically_inefficient: 'path_efficiency_pack',
  path_inefficiency_high: 'path_efficiency_pack',
  path_improvable: 'path_efficiency_pack',
  path_efficiency_good: 'path_efficiency_pack',
  // Wave 3.3: Security posture
  security_posture_critical: 'money_moment_exposure_pack',
  security_posture_elevated: 'money_moment_exposure_pack',
  security_posture_weak: 'money_moment_exposure_pack',
  security_posture_adequate: 'money_moment_exposure_pack',
};

function resolvePackKeyForDecision(decisionKey: string): string | null {
  if (DECISION_KEY_TO_PACK[decisionKey]) return DECISION_KEY_TO_PACK[decisionKey];
  // Fallback: try suffix-based heuristic for dynamic question_key_result patterns
  if (decisionKey.includes('scale') || decisionKey.includes('preflight')) return 'scale_readiness_pack';
  if (decisionKey.includes('revenue')) return 'revenue_integrity_pack';
  if (decisionKey.includes('chargeback')) return 'chargeback_resilience_pack';
  if (decisionKey.includes('saas') || decisionKey.includes('growth')) return 'saas_growth_readiness_pack';
  if (decisionKey.includes('channel')) return 'channel_integrity_pack';
  if (decisionKey.includes('discoverability')) return 'discoverability_pack';
  if (decisionKey.includes('brand_integrity')) return 'brand_integrity_pack';
  if (decisionKey.includes('security_posture')) return 'money_moment_exposure_pack';
  return null;
}

function buildWorkspaceChangeSummaries(
  changeReport: ChangeReportProjection | null,
): Map<string, WorkspaceProjection['change_summary']> {
  const map = new Map<string, NonNullable<WorkspaceProjection['change_summary']>>();
  if (!changeReport) return map;

  const allChanges = [
    ...changeReport.regressions,
    ...changeReport.improvements,
    ...changeReport.new_issues,
    ...changeReport.resolved,
  ];

  // Accumulate counts per pack_key
  const accum = new Map<string, { regressions: number; improvements: number; resolved: number }>();

  for (const change of allChanges) {
    const packKey = resolvePackKeyForDecision(change.decision_key);
    if (!packKey) continue;

    if (!accum.has(packKey)) {
      accum.set(packKey, { regressions: 0, improvements: 0, resolved: 0 });
    }
    const counts = accum.get(packKey)!;

    if (change.change_class === 'regression') counts.regressions++;
    else if (change.change_class === 'improvement') counts.improvements++;
    else if (change.change_class === 'resolved') counts.resolved++;
    // new_issue is a special case — count as regression for trend purposes
    else if (change.change_class === 'new_issue') counts.regressions++;
  }

  for (const [packKey, counts] of accum) {
    let trend: 'improving' | 'degrading' | 'stable' | 'mixed';
    if (counts.regressions > 0 && counts.improvements === 0 && counts.resolved === 0) {
      trend = 'degrading';
    } else if (counts.regressions === 0 && (counts.improvements > 0 || counts.resolved > 0)) {
      trend = 'improving';
    } else if (counts.regressions > 0 && (counts.improvements > 0 || counts.resolved > 0)) {
      trend = 'mixed';
    } else {
      trend = 'stable';
    }

    map.set(packKey, {
      trend,
      regression_count: counts.regressions,
      improvement_count: counts.improvements,
      resolved_count: counts.resolved,
    });
  }

  return map;
}

// ──────────────────────────────────────────────
// Internal helpers
// ──────────────────────────────────────────────

// ── Polarity ──────────────────────────────────

function computePolarity(inf: Inference, vc: import('../impact').QuantifiedValueCase): 'negative' | 'positive' | 'neutral' {
  // If the inference indicates a problem, it's negative
  if (inf.conclusion_value === 'false' || inf.conclusion_value === 'none') return 'neutral';
  if (inf.severity_hint === null && inf.confidence < 40) return 'neutral';
  return 'negative'; // all value-case findings are issues by default
}

// ── Positive Findings ─────────────────────────

export const POSITIVE_CHECKS: { key: string; title: string; description: string; pack: string; check: (infs: Inference[], result: MultiPackResult) => boolean }[] = [
  // ── Commerce positive findings ──────────────────
  { key: 'strong_cta_clarity', title: 'Customers know exactly how to buy', pack: 'scale_readiness',
    description: 'Your buy button is clear and there is no competing call-to-action stealing attention. Visitors do not have to think twice about how to purchase.',
    check: (infs) => !infs.some(i => i.inference_key === 'unclear_conversion_intent') },
  { key: 'trust_continuity_good', title: 'Customers stay on your domain through checkout', pack: 'revenue_integrity',
    description: 'The buyer never gets bounced to a strange domain during payment. The whole flow happens where they expect it. No surprise redirects, no broken trust.',
    check: (infs) => !infs.some(i => i.inference_key === 'trust_boundary_crossed' || i.inference_key === 'trust_break_in_checkout') },
  { key: 'policy_coverage_complete', title: 'Your policies are in place and easy to find', pack: 'scale_readiness',
    description: 'Privacy, terms, and refund policies are visible and accessible. Buyers can find what they need before clicking buy. And that builds trust.',
    check: (infs) => !infs.some(i => i.inference_key === 'policy_gap') },
  { key: 'low_friction_checkout', title: 'Your purchase path runs clean', pack: 'revenue_integrity',
    description: 'No broken forms, no redirect chains, no slow pages between cart and confirmation. The buyer who wants to buy can actually buy.',
    check: (infs) => !infs.some(i => i.inference_key === 'friction_on_critical_path') },
  { key: 'measurement_covered', title: 'You can see what is happening in your funnel', pack: 'scale_readiness',
    description: 'Analytics are in place across the buying path. You can track where buyers come from, where they convert, and where they drop off.',
    check: (infs) => !infs.some(i => i.inference_key === 'measurement_coverage' && i.severity_hint === 'high') },
  { key: 'support_reachable', title: 'Customers can find you when they have a problem', pack: 'chargeback_resilience',
    description: 'Contact options are visible and reachable. When something goes wrong, the buyer talks to you instead of opening a chargeback.',
    check: (infs) => !infs.some(i => i.inference_key === 'support_unreachable') },
  // ── SaaS positive findings (Phase 30) ───────────
  { key: 'smooth_activation', title: 'New users can get to value fast', pack: 'saas_growth_readiness',
    description: 'Your onboarding shows clear next steps and does not pile complexity on day one. Users get to the "aha" moment without getting stuck.',
    check: (infs) => !infs.some(i => i.inference_key === 'activation_blocked' || i.inference_key === 'activation_friction_high' || i.inference_key === 'unclear_next_step') },
  { key: 'navigation_clean', title: 'Your app is easy to navigate', pack: 'saas_growth_readiness',
    description: 'Users can find features without getting lost in menus. Nothing is buried behind layers of nesting or hidden behind confusing labels.',
    check: (infs) => !infs.some(i => i.inference_key === 'navigation_overcomplex' || i.inference_key === 'feature_discovery_poor') },
  { key: 'upgrade_path_visible', title: 'Users can see how to upgrade and why', pack: 'saas_growth_readiness',
    description: 'Upgrade options are visible and explain what the user gets. People who want to pay you more can actually find the path to do so.',
    check: (infs) => !infs.some(i => i.inference_key === 'upgrade_invisible' || i.inference_key === 'upgrade_timing_wrong' || i.inference_key === 'no_expansion_path') },
  { key: 'empty_states_guided', title: 'New users are not left staring at blank screens', pack: 'saas_growth_readiness',
    description: 'Empty screens guide the user toward a first action. Sample data, suggestions, or clear next steps. No one opens your app and feels lost.',
    check: (infs) => !infs.some(i => i.inference_key === 'empty_state_without_guidance') },
];

function addPositiveFindings(findings: FindingProjection[], inferences: Inference[], result: MultiPackResult, translations?: EngineTranslations): void {
  // Only add positive findings if we have enough evidence to be meaningful
  if (inferences.length < 3) return;

  for (const check of POSITIVE_CHECKS) {
    if (check.check(inferences, result)) {
      // Check pack eligibility
      const packElig = result.pack_eligibility;
      let eligible = true;
      if (check.pack === 'revenue_integrity') eligible = packElig.revenue_integrity.eligible;
      if (check.pack === 'chargeback_resilience') eligible = packElig.chargeback_resilience.eligible;
      if (check.pack === 'saas_growth_readiness') eligible = packElig.saas_pack.eligible;
      if (check.pack === 'payment_health') eligible = packElig.payment_health.eligible;

      if (!eligible) continue;

      const pcTranslation = translations?.positive_checks?.[check.key];
      const title = pcTranslation?.title ?? check.title;
      const description = pcTranslation?.description ?? check.description;

      findings.push({
        id: `positive_${check.key}`,
        title,
        root_cause: null,
        // A positive check cites no evidence of its own: it is a
        // statement about the ABSENCE of problem inferences. So its
        // honest provenance is 'inference', not the 'crawler' of the
        // pages that happened to be fetched. Leaving these two null
        // was the gap that let strong_cta_clarity ship unclassified.
        origin: 'inference',
        claim_type: 'inference',
        severity: 'none',
        source_url: null,
        source_url_observed_at: null,
        data_freshness: 'unknown',
        confidence: 60,
        confidence_tier: 'medium',
        // Positive findings without a matching POSITIVE_IMPACT_BASELINES
        // entry still render here with zero monetary range — Phase 1.2
        // shipped a starter set of baselines covering the most common
        // controls (trust, policy, measurement, checkout integrity,
        // refund policy). Inferences outside that set emit retention
        // cases through the value_cases path; positive_checks is a
        // catalog of qualitative "health checks" separate from impact.
        impact: { monthly_range: { min: 0, max: 0 }, midpoint: 0, impact_type: 'none', percentage_delta: null, currency: 'USD', role: 'retention' },
        pack: check.pack,
        surface: '/',
        freshness: 'fresh',
        inference_key: check.key,
        reasoning: description,
        cause: title,
        effect: description,
        basis_type: 'heuristic',
        eligibility: { eligible: true, confidence: 1 },
        polarity: 'positive',
        truth_context: null,
        suppression_context: null,
        verification_maturity: null,
        verification_method: 'unknown',
        change_class: null,
        trend_pattern: null,
        trend_streak: null,
        // Wave 20.4 — positive findings flow through lifecycle too;
        // they typically stay 'created' since they're observations,
        // not problems with degradation patterns.
        status: 'created',
        status_changed_at: new Date().toISOString(),
        cycles_seen: 1,
        evidence_quality: null,
        // Positive findings skip remediation (nothing to fix) but
        // still get verification metadata from the catalog so users
        // can click "Verify this is still good" — Phase 2.5 authors
        // positive entries with verification_strategy + notes.
        remediation_steps: null,
        estimated_effort_hours: null,
        ...(() => {
          const entry = lookupRemediation(check.key);
          return {
            verification_strategy: entry?.verification_strategy ?? null,
            verification_notes: entry?.verification_notes ?? null,
            verification_eta_seconds: entry?.verification_eta_seconds ?? null,
          };
        })(),
        // Cross-references — populated later by enrichFindingsWithCrossRefs() in projectAll()
        workspace_refs: [],
        action_refs: [],
        opportunity_ref: null,
        // Wave 20.6 — positive findings don't currently participate in
        // compound chains (chains are wired for negative loss findings)
        // so the fields default to null. If/when positive controls start
        // chaining (e.g. a "trust posture intact + measurement complete"
        // virtuous chain), repeat the lookup here against the same
        // compoundChainByInfKey map.
        compound_chain_id: null,
        compound_chain_type: null,
        compound_chain_role: null,
        compound_chain_order: null,
        // Wave 22.5 — positive findings emitted from positive_checks
        // are heuristic / catalog-driven, not tied to a specific
        // inference. They default to 'public' (the marketing surface)
        // because that's where most positive controls — trust signals,
        // policy presence, measurement coverage — are evaluated. If
        // future health-check entries probe the authenticated app,
        // re-derive from the check definition.
        surface_kind: 'public',
      });
    }
  }
}

function buildWorkspaceProjection(
  id: string,
  name: string,
  type: WorkspaceProjectionType,
  packKey: string,
  decisionKey: string,
  decisionImpact: string,
  findings: FindingProjection[],
  coherence: WorkspaceCoherence | null = null,
  confidenceNarrative: ConfidenceNarrative | null = null,
  changeSummary: WorkspaceProjection['change_summary'] = null,
  // Phase B: category + pixel_status drive the UI grouping (Core / Behavioral)
  // and the greyed-out vs active rendering of behavioral cards.
  category: import('./types').WorkspaceCategory = 'core',
  pixelStatus: import('./types').PixelStatus | null = null,
  pixelProgress: { current: number; required: number } | null = null,
): WorkspaceProjection {
  let totalMin = 0;
  let totalMax = 0;
  let totalConf = 0;

  for (const f of findings) {
    totalMin += f.impact.monthly_range.min;
    totalMax += f.impact.monthly_range.max;
    totalConf += f.confidence;
  }

  const topIssues = findings
    .slice(0, 3)
    .map(f => f.title);

  return {
    id,
    name,
    type,
    pack_key: packKey,
    decision_key: decisionKey,
    decision_impact: decisionImpact,
    category,
    pixel_status: pixelStatus,
    pixel_progress: pixelProgress,
    summary: {
      total_loss_range: { min: Math.round(totalMin), max: Math.round(totalMax) },
      total_loss_mid: Math.round((totalMin + totalMax) / 2),
      top_issues: topIssues,
      confidence: findings.length > 0 ? Math.round(totalConf / findings.length) : 0,
      issue_count: findings.length,
      currency: 'USD',
    },
    findings,
    coherence,
    confidence_narrative: confidenceNarrative,
    change_summary: changeSummary,
  };
}

/**
 * Build coherence annotations per decision from the conflict report.
 */
function buildCoherenceMap(
  conflictReport: ConflictReport | undefined,
  result: MultiPackResult,
): Map<string, WorkspaceCoherence> {
  const map = new Map<string, WorkspaceCoherence>();
  if (!conflictReport) return map;

  const overallScore = conflictReport.resolved_decisions?.coherence_score ?? 100;

  for (const resolved of conflictReport.resolved_decisions?.decisions || []) {
    const annotations: string[] = [];

    // Find conflicts affecting this decision
    for (const conflict of conflictReport.conflicts) {
      if (conflict.decision_a_ref === resolved.decision_ref ||
          conflict.decision_b_ref === resolved.decision_ref) {
        if (conflict.resolution.user_facing_note) {
          annotations.push(conflict.resolution.user_facing_note);
        } else {
          annotations.push(conflict.description);
        }
      }
    }

    map.set(resolved.decision_ref, {
      coherence_score: overallScore,
      has_conflicts: resolved.conflict_refs.length > 0,
      conflict_annotations: annotations,
      suppressed: resolved.suppressed,
    });
  }

  return map;
}

interface RootCauseImpactEntry {
  range: { min: number; max: number };
  midpoint: number;
}

function computeRootCauseImpact(
  rootCauses: RootCause[],
  valueCases: QuantifiedValueCase[],
  inferences: Inference[],
): Map<string, RootCauseImpactEntry> {
  const result = new Map<string, RootCauseImpactEntry>();

  // Index value cases by inference_key
  const vcByKey = new Map<string, QuantifiedValueCase>();
  for (const vc of valueCases) {
    vcByKey.set(vc.inference_key, vc);
  }

  // Index inferences by id ref
  const infById = new Map<string, Inference>();
  for (const inf of inferences) {
    infById.set(makeRef('inference', inf.id), inf);
  }

  for (const rc of rootCauses) {
    let totalMin = 0;
    let totalMax = 0;

    for (const infRef of rc.contributing_inferences) {
      const inf = infById.get(infRef);
      if (!inf) continue;
      const vc = vcByKey.get(inf.inference_key);
      if (!vc) continue;
      totalMin += vc.estimated_impact.range.min;
      totalMax += vc.estimated_impact.range.max;
    }

    if (totalMin > 0 || totalMax > 0) {
      result.set(rc.root_cause_key, {
        range: { min: Math.round(totalMin), max: Math.round(totalMax) },
        midpoint: Math.round((totalMin + totalMax) / 2),
      });
    }
  }

  return result;
}

function mapSeverityFromInference(inf: Inference): string {
  const hint = inf.severity_hint;
  if (hint === 'high' || inf.conclusion_value === 'high' || inf.conclusion_value === 'weak') return 'high';
  if (hint === 'medium' || inf.conclusion_value === 'medium' || inf.conclusion_value === 'fragile') return 'medium';
  return 'low';
}

// ──────────────────────────────────────────────
// Phase 27: Truth context for findings
// ──────────────────────────────────────────────

function buildFindingTruthContext(
  inf: Inference,
  result: MultiPackResult,
): FindingTruthContext | null {
  if (!result.truth_consistency) return null;

  const consistencySummary = result.truth_consistency.consistency_summary;
  if (consistencySummary.harmonized_signals === 0) return null;

  // Check if any of the inference's backing signals had contradictions
  const backingSignalKeys = new Set<string>();
  for (const sigRef of inf.signal_refs) {
    // Extract signal key from ref if possible
    const sig = result.signals.find(s => makeRef('signal', s.id) === sigRef || s.id === sigRef);
    if (sig) backingSignalKeys.add(sig.signal_key);
  }

  let contradictionCount = 0;
  let totalDelta = 0;

  for (const annotated of result.truth_consistency.signals) {
    if (backingSignalKeys.has(annotated.signal_key) && annotated.truth_metadata?.harmonized) {
      contradictionCount += annotated.truth_metadata.contradiction_count;
      totalDelta += annotated.truth_metadata.truth_confidence_delta;
    }
  }

  if (contradictionCount === 0 && totalDelta === 0) return null;

  return {
    has_contradictions: contradictionCount > 0,
    contradiction_count: contradictionCount,
    truth_confidence_delta: totalDelta,
  };
}

// ──────────────────────────────────────────────
// Phase 27: Suppression context for findings
// ──────────────────────────────────────────────

function buildFindingSuppressionContext(
  inf: Inference,
  result: MultiPackResult,
): FindingSuppressionContext | null {
  if (!result.suppression_governance) return null;

  // Check if this inference's key matches any suppression explanation
  const matchingExplanation = result.suppression_governance.explanations.find(e =>
    inf.inference_key.includes(e.match_key) || e.match_key.includes(inf.inference_key),
  );

  if (!matchingExplanation) return null;

  return {
    is_suppressed: matchingExplanation.visibility !== 'visible',
    visibility: matchingExplanation.visibility,
    confidence_reduction: matchingExplanation.confidence_reduction,
    explanation: matchingExplanation.explanation,
  };
}

// ──────────────────────────────────────────────
// Phase 27: Confidence narrative — structural vs economic certainty
// ──────────────────────────────────────────────

function buildConfidenceNarrative(result: MultiPackResult, translations?: EngineTranslations): ConfidenceNarrative | null {
  // Structural confidence: based on evidence quality and truth consistency
  const avgEvidenceQuality = result.evidence_quality.length > 0
    ? result.evidence_quality.reduce((s, eq) => s + eq.composite_score, 0) / result.evidence_quality.length
    : 50;

  const structuralConf: 'high' | 'medium' | 'low' =
    avgEvidenceQuality >= 70 ? 'high' :
    avgEvidenceQuality >= 40 ? 'medium' : 'low';

  // Economic confidence: based on profile freshness and input quality
  const uncertaintyFactors: string[] = [];
  let economicConf: 'high' | 'medium' | 'low' = 'high';

  const cn = translations?.confidence_narrative;

  // Check profile freshness
  if (result.profile_freshness) {
    const pf = result.profile_freshness;
    if (!pf.is_fresh) {
      economicConf = pf.staleness_days > 90 ? 'low' : 'medium';
      const msg = cn?.profile_stale
        ? cn.profile_stale.replace('{days}', String(pf.staleness_days))
        : `Business profile is ${pf.staleness_days} days old`;
      uncertaintyFactors.push(msg);
    }
    if (pf.drift_detected) {
      if (economicConf === 'high') economicConf = 'medium';
      const msg = cn?.drift_detected
        ? cn.drift_detected.replace('{count}', String(pf.drift_signals.length))
        : `${pf.drift_signals.length} profile drift signal(s) detected`;
      uncertaintyFactors.push(msg);
    }
  }

  // Check if using fallback inputs
  const heuristicCount = result.impact.value_cases.filter(vc => vc.basis_type === 'heuristic').length;
  if (heuristicCount > 0) {
    if (economicConf === 'high') economicConf = 'medium';
    const msg = cn?.heuristic_basis
      ? cn.heuristic_basis.replace('{count}', String(heuristicCount))
      : `${heuristicCount} finding(s) using estimated business metrics`;
    uncertaintyFactors.push(msg);
  }

  // Check confidence audit
  if (result.confidence_audit && !result.confidence_audit.is_healthy) {
    if (economicConf === 'high') economicConf = 'medium';
    uncertaintyFactors.push(cn?.confidence_unhealthy ?? 'Confidence pipeline has integrity issues');
  }

  // Build narrative
  let narrative: string;
  if (structuralConf === 'high' && economicConf === 'high') {
    narrative = cn?.high_high ?? 'Analysis is structurally sound and economic estimates are well-calibrated.';
  } else if (structuralConf === 'high' && economicConf !== 'high') {
    narrative = cn?.high_not_high ?? ('Structural analysis is reliable, but economic estimates carry uncertainty. ' +
      'The issues identified are real; the dollar amounts should be treated as directional.');
  } else if (structuralConf !== 'high' && economicConf === 'high') {
    narrative = cn?.not_high_high ?? ('Economic data is strong but structural evidence could be stronger. ' +
      'Consider verification to strengthen confidence in the identified issues.');
  } else {
    narrative = cn?.low_low ?? ('Both structural evidence and economic data carry uncertainty. ' +
      'Findings are directional. Verify before taking action on specific dollar estimates.');
  }

  // Only return narrative if there's something meaningful to say
  if (structuralConf === 'high' && economicConf === 'high' && uncertaintyFactors.length === 0) {
    return null; // no narrative needed. Everything is high confidence
  }

  return {
    structural_confidence: structuralConf,
    economic_confidence: economicConf,
    narrative,
    uncertainty_factors: uncertaintyFactors,
  };
}

// ──────────────────────────────────────────────
// Phase 1C: Change report projection
// ──────────────────────────────────────────────

// Known static contributing-factor strings produced by the change-
// detection engine. Translated at projection time so the ChangeTimeline
// component renders localised text.
const CONTRIBUTING_FACTOR_TRANSLATIONS: Record<string, Record<string, string>> = {
  'First observation of this decision': {
    'pt-BR': 'Primeira observação desta decisão',
    es: 'Primera observación de esta decisión',
    de: 'Erste Beobachtung dieser Entscheidung',
  },
  'First observation from newly connected data source': {
    'pt-BR': 'Primeira observação de fonte de dados recém-conectada',
    es: 'Primera observación de fuente de datos recién conectada',
    de: 'Erste Beobachtung einer neu verbundenen Datenquelle',
  },
  'Issue no longer detected in current cycle': {
    'pt-BR': 'Problema não detectado mais no ciclo atual',
    es: 'Problema ya no detectado en el ciclo actual',
    de: 'Problem im aktuellen Zyklus nicht mehr erkannt',
  },
};

function translateContributingFactors(factors: string[], locale?: string): string[] {
  if (!locale || locale === 'en') return factors;
  return factors.map(f => CONTRIBUTING_FACTOR_TRANSLATIONS[f]?.[locale] ?? f);
}

/**
 * Wave 18c — last-resort humanizer for raw decision_keys. Used when a
 * pack's decision_key has no summaries translation entry. Strips the
 * `_result` suffix produced by the fallback branch of
 * resolveDecisionOutcome, replaces underscores with spaces, and
 * title-cases the result. Not as good as a real translation, but
 * infinitely more readable than `are_funnel_journey_issues_present_result`
 * showing up in a regression email.
 */
function humanizeDecisionKey(decisionKey: string): string {
  return decisionKey
    .replace(/_result$/, '')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function mapDecisionChange(dc: DecisionChange, translations?: EngineTranslations, locale?: string): DecisionChangeProjection {
  // Build a translated title from the summaries dictionary when available.
  // The raw dc.summary contains English text like "New: copy_misaligned
  // (severity: critical, impact: incident)" which shouldn't be rendered
  // directly in non-English locales.
  let title = dc.summary;
  const summaryTemplate = translations?.summaries?.[dc.decision_key];
  if (summaryTemplate) {
    // The summaries use ICU-style placeholders but here we only need
    // a short human-readable title, so strip the risk/confidence
    // interpolation tokens and use the leading sentence.
    title = summaryTemplate
      .replace(/\{risk_score\}/g, String(Math.abs(dc.risk_score_delta)))
      .replace(/\{confidence_score\}/g, String(Math.abs(dc.confidence_score_delta)))
      .replace(/\{decision_key\}/g, dc.decision_key);
    // Trim to the first sentence for brevity in the timeline
    const firstSentence = title.split('. ')[0];
    if (firstSentence) title = firstSentence;
  } else {
    // Wave 18c defense-in-depth — when a pack ships a question_key
    // without a matching entry in resolveDecisionOutcome (so the
    // decision_key falls through to `${questionKey}_result`) AND
    // without a summaries translation, the raw `dc.summary` would
    // surface in regression emails like:
    //   "are_funnel_journey_issues_present_result: regressed (risk +12, severity: significant)"
    // which is what havefunnels customers saw before this fix. Show
    // a humanized decision_key instead so the email is at least
    // readable: "Funnel Journey Issues Present Result".
    title = humanizeDecisionKey(dc.decision_key);
  }

  return {
    decision_key: dc.decision_key,
    title,
    change_class: dc.change_class,
    change_severity: dc.severity,
    risk_score_delta: dc.risk_score_delta,
    previous_severity: dc.severity_change?.from ?? null,
    current_severity: dc.severity_change?.to ?? null,
    previous_impact: dc.impact_change?.from ?? null,
    current_impact: dc.impact_change?.to ?? null,
    contributing_factors: translateContributingFactors(dc.contributing_factors, locale),
  };
}

export function projectChangeReport(result: MultiPackResult, translations?: EngineTranslations, locale?: string): ChangeReportProjection | null {
  if (!result.change_report) return null;

  const report = result.change_report;
  const summary = report.summary;

  const mapper = (dc: DecisionChange) => mapDecisionChange(dc, translations, locale);
  const regressions = report.regressions.map(mapper);
  const improvements = report.improvements.map(mapper);
  const newIssues = report.new_issues.map(mapper);
  const resolved = report.resolved_issues.map(mapper);

  return {
    headline: summary.headline,
    overall_trend: summary.overall_trend,
    regression_count: summary.regression_count,
    improvement_count: summary.improvement_count,
    new_issue_count: summary.new_issue_count,
    resolved_count: summary.resolved_count,
    stable_risk_count: summary.stable_risk_count,
    regressions,
    improvements,
    new_issues: newIssues,
    resolved,
    previous_cycle_ref: report.previous_cycle_ref,
    current_cycle_ref: report.current_cycle_ref,
    // Wave 7.1: Multi-cycle trend data — null at projection time,
    // enriched by the dashboard aggregator when snapshots are loaded
    multi_cycle_trend: null,
    trend_alerts_count: 0,
  };
}

// ──────────────────────────────────────────────
// Phase 27: System health indicators
// ──────────────────────────────────────────────

function buildSystemHealth(result: MultiPackResult): SystemHealthIndicators {
  return {
    confidence_healthy: result.confidence_audit?.is_healthy ?? true,
    behavior_valid: result.behavioral_validation?.all_passed ?? true,
    truth_consistent: result.truth_consistency?.fully_consistent ?? true,
    blind_spot_count: result.suppression_governance?.blind_spots.length ?? 0,
    change_trend: result.change_report?.summary.overall_trend ?? null,
  };
}

// ──────────────────────────────────────────────
// Phase 0 UX: Verification context for findings
// ──────────────────────────────────────────────

function buildFindingVerificationContext(
  inf: Inference,
  result: MultiPackResult,
): { maturity: FindingProjection['verification_maturity']; method: FindingProjection['verification_method'] } {
  // Determine verification method from evidence source kinds
  const backingEvidenceRefs = new Set(inf.evidence_refs);
  let hasBrowser = false;
  let hasStatic = false;

  for (const ev of result.signals) {
    const ref = makeRef('signal', ev.id);
    if (backingEvidenceRefs.has(ref) || backingEvidenceRefs.has(ev.id)) {
      // Check signal's backing evidence source kinds
      for (const evRef of ev.evidence_refs) {
        const evidenceId = evRef.replace('evidence:', '');
        // We don't have direct access to evidence objects here, but we can
        // infer from signal keys or the quality adjustments
        if (ev.signal_key.includes('browser_') || ev.signal_key.includes('authenticated_')) {
          hasBrowser = true;
        } else {
          hasStatic = true;
        }
      }
    }
  }

  // Also check from evidence quality data (source reliability correlates with method)
  const qualityData = result.evidence_quality;
  if (qualityData.length > 0) {
    for (const eq of qualityData) {
      if (eq.source_reliability >= 75) hasBrowser = true;
      if (eq.source_reliability < 60) hasStatic = true;
    }
  }

  let method: FindingProjection['verification_method'] = 'unknown';
  if (hasBrowser && hasStatic) method = 'mixed';
  else if (hasBrowser) method = 'browser_verified';
  else if (hasStatic) method = 'static_only';

  // Derive verification maturity from the method + inference state.
  // Static-only findings are "unverified" (awaiting browser/chat verification).
  // Browser-verified findings are "partially" verified (confirmed by Playwright).
  // Mixed evidence = "partially". UserAction-based verification upgrades
  // to "verified" happens at the DB level via the chat verify flow.
  let maturity: FindingProjection['verification_maturity'] = null;
  if (method === 'static_only') maturity = 'static_evidence';
  else if (method === 'browser_verified') maturity = 'partial_confirmation';
  else if (method === 'mixed') maturity = 'partial_confirmation';
  // 'unknown' method (positive findings, etc.) keeps null — they don't need verification

  return { maturity, method };
}

// ──────────────────────────────────────────────
// Phase 0 UX: Change class for findings
// ──────────────────────────────────────────────

function buildFindingChangeClass(
  inferenceKey: string,
  currentSeverity: string,
  result: MultiPackResult,
  previousByKey?: Map<string, { severity: string }>,
): FindingProjection['change_class'] {
  // Wave 18g — direct inference-level comparison. The previous
  // implementation matched the current finding's inferenceKey against
  // decision_keys in the change_report (e.g. "copy_misaligned",
  // "funnel_journey_critical_gaps"), but those are pack-level
  // outcomes one granularity above inferences. The substring match
  // almost never fired, so every Finding was persisted with
  // changeClass=null. Dashboard widgets ("O que mudou", Cycle Delta)
  // depend on this column and rendered empty as a result.
  //
  // The direct comparison is cheaper too — no decision_key string
  // games, just a Map lookup against the previous cycle's findings.
  if (previousByKey) {
    const prev = previousByKey.get(inferenceKey);
    if (!prev) return 'new_issue';
    const prevRank = SEVERITY_RANK[prev.severity] ?? 0;
    const currRank = SEVERITY_RANK[currentSeverity] ?? 0;
    if (currRank > prevRank) return 'regression';
    if (currRank < prevRank) return 'improvement';
    // Same severity — risky severities count as stable_risk so the
    // dashboard can flag persistent problems; benign ones stay null
    // so we don't fill the "stable" bucket with noise.
    return currRank >= 2 ? 'stable_risk' : null;
  }

  // No previous data — fall through to legacy decision-key match
  // for backwards compatibility on the very first cycle for an env
  // (loadLatestForEnvironment returns null) and during the migration
  // window when older cycles still have changeClass=null.
  if (!result.change_report) return null;
  const report = result.change_report;

  // Check regressions
  for (const dc of report.regressions) {
    if (dc.decision_key.includes(inferenceKey) || inferenceKey.includes(dc.decision_key)) {
      return 'regression';
    }
  }

  // Check improvements
  for (const dc of report.improvements) {
    if (dc.decision_key.includes(inferenceKey) || inferenceKey.includes(dc.decision_key)) {
      return 'improvement';
    }
  }

  // Check new issues
  for (const dc of report.new_issues) {
    if (dc.decision_key.includes(inferenceKey) || inferenceKey.includes(dc.decision_key)) {
      return 'new_issue';
    }
  }

  // Check resolved issues
  for (const dc of report.resolved_issues) {
    if (dc.decision_key.includes(inferenceKey) || inferenceKey.includes(dc.decision_key)) {
      return 'resolved';
    }
  }

  // Check stable risks
  for (const dc of report.stable_risks) {
    if (dc.decision_key.includes(inferenceKey) || inferenceKey.includes(dc.decision_key)) {
      return 'stable_risk';
    }
  }

  return null;
}

// ──────────────────────────────────────────────
// Phase 0 UX: Evidence quality for findings
// ──────────────────────────────────────────────

function buildFindingEvidenceQuality(
  inf: Inference,
  result: MultiPackResult,
): FindingProjection['evidence_quality'] {
  if (result.evidence_quality.length === 0) return null;

  // Collect quality scores for evidence backing this inference
  const backingEvidenceRefs = new Set(inf.evidence_refs);
  const matchingQuality = result.evidence_quality.filter(eq =>
    backingEvidenceRefs.has(eq.evidence_ref) ||
    backingEvidenceRefs.has(eq.evidence_ref.replace('evidence:', '')),
  );

  // If no direct matches, aggregate all evidence quality as a fallback
  const pool = matchingQuality.length > 0 ? matchingQuality : result.evidence_quality;

  if (pool.length === 0) return null;

  const avg = (arr: number[]) => Math.round(arr.reduce((s, v) => s + v, 0) / arr.length);

  return {
    source_reliability: avg(pool.map(eq => eq.source_reliability)),
    completeness: avg(pool.map(eq => eq.completeness)),
    recency: avg(pool.map(eq => eq.recency)),
    corroboration: avg(pool.map(eq => eq.corroboration)),
    composite: avg(pool.map(eq => eq.composite_score)),
  };
}

// ──────────────────────────────────────────────
// Wave 3.11: Perspective Grouping
// ──────────────────────────────────────────────

/**
 * Pack keys that belong to each perspective. A pack can appear in
 * multiple perspectives (panorama includes everything).
 */
const PERSPECTIVE_PACK_MAP: Record<string, Set<string>> = {
  receita: new Set([
    'scale_readiness_pack',
    'revenue_integrity_pack',
    'discoverability_pack',
    'first_impression_revenue_pack',
    'action_value_map_pack',
    'acquisition_integrity_pack',
    'friction_tax_pack',
    'path_efficiency_pack',
  ]),
  confianca: new Set([
    'chargeback_resilience_pack',
    'money_moment_exposure_pack',
    'trust_revenue_gap_pack',
    'channel_integrity_pack',
    'brand_integrity_pack',
  ]),
  comportamento: new Set([
    'mobile_revenue_exposure_pack',
    'first_impression_revenue_pack',
    'action_value_map_pack',
    'acquisition_integrity_pack',
    'friction_tax_pack',
    'trust_revenue_gap_pack',
    'path_efficiency_pack',
  ]),
  copy: new Set<string>(['copy_alignment_pack']), // also uses dynamic isCopyWorkspace check below
};

const PERSPECTIVE_NAMES: Record<string, string> = {
  panorama: 'Panorama',
  receita: 'Receita',
  confianca: 'Confiança',
  comportamento: 'Comportamento',
  copy: 'Copy',
};

function isCopyWorkspace(ws: WorkspaceProjection): boolean {
  // Pack keys containing 'copy' or enrichment-related findings
  if (ws.pack_key.includes('copy')) return true;
  return ws.findings.some(f =>
    f.inference_key.includes('copy') ||
    f.inference_key.includes('content_enrichment') ||
    f.pack.includes('copy'),
  );
}

function belongsToPerspective(ws: WorkspaceProjection, perspectiveId: string): boolean {
  if (perspectiveId === 'panorama') return true;
  if (perspectiveId === 'copy') return isCopyWorkspace(ws);
  const packSet = PERSPECTIVE_PACK_MAP[perspectiveId];
  return packSet ? packSet.has(ws.pack_key) : false;
}

function buildPerspectiveGroup(
  id: string,
  workspaces: WorkspaceProjection[],
): PerspectiveGroup {
  let totalMin = 0;
  let totalMax = 0;
  let findingCount = 0;
  let regressionCount = 0;
  let improvementCount = 0;
  let resolvedCount = 0;
  let positiveCheckCount = 0;

  for (const ws of workspaces) {
    totalMin += ws.summary.total_loss_range.min;
    totalMax += ws.summary.total_loss_range.max;
    findingCount += ws.findings.length;

    for (const f of ws.findings) {
      if (f.polarity === 'positive') {
        positiveCheckCount++;
      } else if (f.change_class === 'regression') {
        regressionCount++;
      } else if (f.change_class === 'improvement') {
        improvementCount++;
      } else if (f.change_class === 'resolved') {
        resolvedCount++;
      }
    }

    if (ws.change_summary) {
      regressionCount += ws.change_summary.regression_count;
      improvementCount += ws.change_summary.improvement_count;
      resolvedCount += ws.change_summary.resolved_count;
    }
  }

  return {
    id,
    name: PERSPECTIVE_NAMES[id] || id,
    workspaces,
    aggregate_loss_range: findingCount > 0 ? { min: totalMin, max: totalMax } : null,
    finding_count: findingCount,
    regression_count: regressionCount,
    improvement_count: improvementCount,
    resolved_count: resolvedCount,
    positive_check_count: positiveCheckCount,
  };
}

/**
 * Group workspace projections into the 5 redesigned perspectives.
 * Does NOT mutate the input array.
 */
// ──────────────────────────────────────────────
// Wave 20.6 — Compound chain grouping helper.
//
// UI consumers can call this on a FindingProjection list to get one
// row per compound chain (with its members as children) plus the
// remaining standalone findings. Lets a list view collapse "5 findings
// caused by trust_hesitation_revenue" into a single expandable group
// without the UI re-implementing the grouping logic per surface.
//
// Returns:
//   chains: one entry per compound_chain_id, with members sorted by
//           compound_chain_order (chain dependency sequence).
//   standalone: findings without any compound chain membership, in
//               the original input order.
// ──────────────────────────────────────────────
export interface CompoundChainGroup {
  chain_id: string;
  chain_type: string;
  members: FindingProjection[];
  /** Sum of monthly midpoint impact across members — for the group row preview. */
  combined_midpoint: number;
  /** Worst severity in the chain — drives the group row color. */
  worst_severity: string;
}

export function groupFindingsByCompoundChain(
  findings: FindingProjection[],
): { chains: CompoundChainGroup[]; standalone: FindingProjection[] } {
  const byChain = new Map<string, FindingProjection[]>();
  const standalone: FindingProjection[] = [];
  for (const f of findings) {
    if (f.compound_chain_id) {
      const arr = byChain.get(f.compound_chain_id);
      if (arr) arr.push(f);
      else byChain.set(f.compound_chain_id, [f]);
    } else {
      standalone.push(f);
    }
  }
  const severityRank: Record<string, number> = { critical: 4, high: 3, medium: 2, low: 1, none: 0 };
  const chains: CompoundChainGroup[] = [];
  for (const [chainId, members] of byChain) {
    // Sort members by the dependency order assigned in the source chain.
    // Same chain_id means same chain_type — pick from the first member.
    members.sort((a, b) => (a.compound_chain_order ?? 0) - (b.compound_chain_order ?? 0));
    const combined = members.reduce((s, f) => s + f.impact.midpoint, 0);
    const worst = members.reduce(
      (w, f) => severityRank[f.severity] > severityRank[w] ? f.severity : w,
      'none',
    );
    chains.push({
      chain_id: chainId,
      chain_type: members[0].compound_chain_type || 'unknown',
      members,
      combined_midpoint: combined,
      worst_severity: worst,
    });
  }
  // Sort chains by combined impact descending — biggest collapsed group
  // first, matching the rest of the surface's impact-first ordering.
  chains.sort((a, b) => b.combined_midpoint - a.combined_midpoint);
  return { chains, standalone };
}

export function groupByPerspective(
  workspaces: WorkspaceProjection[],
): PerspectiveGroup[] {
  const perspectiveIds = ['panorama', 'receita', 'confianca', 'comportamento', 'copy'];

  return perspectiveIds.map(pid => {
    const filtered = workspaces.filter(ws => belongsToPerspective(ws, pid));
    return buildPerspectiveGroup(pid, filtered);
  });
}

// ──────────────────────────────────────────────
// Wave 3.11: Revenue Map Aggregation
// ──────────────────────────────────────────────

/**
 * Map a pack string to the perspective it primarily belongs to.
 * Used by buildRevenueMap to aggregate value cases by perspective.
 */
function packToPerspective(pack: string): string {
  // Revenue perspective
  if (['scale_readiness', 'revenue_integrity', 'first_impression_revenue',
       'action_value_map', 'acquisition_integrity', 'friction_tax',
       'path_efficiency'].includes(pack)) {
    return 'receita';
  }
  // Trust perspective
  if (['chargeback_resilience', 'money_moment_exposure', 'trust_revenue_gap', 'channel_integrity', 'brand_integrity'].includes(pack)) {
    return 'confianca';
  }
  // Discoverability → panorama (growth/visibility)
  if (pack === 'discoverability') {
    return 'panorama';
  }
  // Behavior perspective
  if (['mobile_revenue_exposure'].includes(pack)) {
    return 'comportamento';
  }
  // Copy — enrichment-related
  if (pack.includes('copy') || pack.includes('content_enrichment')) {
    return 'copy';
  }
  // Default to panorama (catch-all)
  return 'panorama';
}

// NOTE: Currently unused — frontend derives equivalent data client-side from WorkspaceProjection[]
/**
 * Aggregate quantified value cases by perspective, producing a revenue
 * map suitable for the workspace redesign's Revenue Map lens.
 */
export function buildRevenueMap(
  valueCases: import('../impact').QuantifiedValueCase[],
): RevenueMapEntry[] {
  const accumulator = new Map<string, { min: number; max: number; count: number }>();

  for (const vc of valueCases) {
    const pack = INFERENCE_TO_PACK[vc.inference_key]
      || (vc.inference_key.startsWith('funnel_') ? 'funnel_integrity' : null)
      || 'unknown';
    const perspectiveId = packToPerspective(pack);

    if (!accumulator.has(perspectiveId)) {
      accumulator.set(perspectiveId, { min: 0, max: 0, count: 0 });
    }
    const entry = accumulator.get(perspectiveId)!;
    entry.min += vc.estimated_impact.range.min;
    entry.max += vc.estimated_impact.range.max;
    entry.count++;
  }

  const entries: RevenueMapEntry[] = [];

  for (const [perspectiveId, data] of accumulator) {
    entries.push({
      perspective_id: perspectiveId,
      label: PERSPECTIVE_NAMES[perspectiveId] || perspectiveId,
      total_min: Math.round(data.min),
      total_max: Math.round(data.max),
      midpoint: Math.round((data.min + data.max) / 2),
      case_count: data.count,
    });
  }

  // Sort by midpoint descending (highest impact first)
  entries.sort((a, b) => b.midpoint - a.midpoint);
  return entries;
}

// ──────────────────────────────────────────────
// Wave 3.11: Cycle Delta Lens
// ──────────────────────────────────────────────

/**
 * Map a decision_key to a perspective by resolving through the pack layer.
 */
function decisionKeyToPerspective(decisionKey: string): string {
  const packKey = resolvePackKeyForDecision(decisionKey);
  if (!packKey) return 'panorama';
  // Strip '_pack' suffix to get the pack name for perspective mapping
  const pack = packKey.replace(/_pack$/, '');
  return packToPerspective(pack);
}

// NOTE: Currently unused — frontend derives equivalent data client-side from WorkspaceProjection[]
/**
 * Group cycle-to-cycle changes by perspective, enabling the Cycle Delta
 * lens in the redesigned workspace UI.
 */
export function buildCycleDelta(
  changeReport: CycleChangeReport | null,
): CycleDeltaByPerspective[] {
  if (!changeReport) return [];

  const accumulator = new Map<string, {
    regressions: { inference_key: string; severity: string }[];
    improvements: { inference_key: string; severity: string }[];
    new_issues: string[];
    resolved: string[];
  }>();

  function ensurePerspective(pid: string) {
    if (!accumulator.has(pid)) {
      accumulator.set(pid, { regressions: [], improvements: [], new_issues: [], resolved: [] });
    }
    return accumulator.get(pid)!;
  }

  for (const dc of changeReport.regressions) {
    const pid = decisionKeyToPerspective(dc.decision_key);
    ensurePerspective(pid).regressions.push({
      inference_key: dc.decision_key,
      severity: dc.severity,
    });
  }

  for (const dc of changeReport.improvements) {
    const pid = decisionKeyToPerspective(dc.decision_key);
    ensurePerspective(pid).improvements.push({
      inference_key: dc.decision_key,
      severity: dc.severity,
    });
  }

  for (const dc of changeReport.new_issues) {
    const pid = decisionKeyToPerspective(dc.decision_key);
    ensurePerspective(pid).new_issues.push(dc.decision_key);
  }

  for (const dc of changeReport.resolved_issues) {
    const pid = decisionKeyToPerspective(dc.decision_key);
    ensurePerspective(pid).resolved.push(dc.decision_key);
  }

  const result: CycleDeltaByPerspective[] = [];
  for (const [pid, data] of accumulator) {
    result.push({ perspective_id: pid, ...data });
  }

  return result;
}

// ──────────────────────────────────────────────
// Wave 3.11: Bragging Rights Lens
// ──────────────────────────────────────────────

// NOTE: Currently unused — frontend derives equivalent data client-side from WorkspaceProjection[]
/**
 * Build the "bragging rights" view — positive achievements, resolved
 * issues, and improvements that users can celebrate.
 */
export function buildBraggingRights(
  findings: FindingProjection[],
  result: MultiPackResult,
): BraggingRights {
  const inferences = result.inferences;

  // Evaluate positive checks that pass
  const positiveChecks: { label: string; pack: string }[] = [];
  for (const check of POSITIVE_CHECKS) {
    if (check.check(inferences, result)) {
      positiveChecks.push({ label: check.title, pack: check.pack });
    }
  }

  // Count resolved from change_report
  const changeReport = result.change_report;
  const resolvedSinceLastCycle = changeReport
    ? changeReport.resolved_issues.length
    : 0;

  const improvementsCount = changeReport
    ? changeReport.improvements.length
    : 0;

  return {
    positive_checks: positiveChecks,
    resolved_since_last_cycle: resolvedSinceLastCycle,
    improvements_count: improvementsCount,
  };
}
