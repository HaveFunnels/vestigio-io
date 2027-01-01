import {
  Evidence,
  Signal,
  Inference,
  Decision,
  Action,
  RiskEvaluation,
  Scoping,
  Opportunity,
  SuppressionRule,
  BusinessProfile,
  IdGenerator,
  SignalCategory,
  makeRef,
} from '../domain';
import { buildGraph } from '../graph';
import { extractSignals, stampSignalSurfaceKinds } from '../signals';
import { createSignal } from '../signals/create';
import {
  computeInferences,
  stampInferenceSurfaceKinds,
  applySurfaceGate,
  computeSaasInferences,
  computeVerticalInferences,
  computeFunnelMomentInferences,
  computeExternalReconInferences,
  computeCrossPackSynthesis,
  computeFunnelGapInferences,
  computeCrossDomainInferences,
  computeSubdomainCrossDomainInferences,
  computeTripleSourceInferences,
  type FunnelGapInput,
} from '../inference';
import { produceDecision, DecisionResult } from '../decision';
import { INFERENCE_TO_PACK } from '../projections/inference-to-pack';
import { resolveDecisionConflicts, ConflictReport } from '../decision/conflict-resolver';
import { generateOpportunities, OpportunityGenerationResult } from '../decision/opportunity-gate';
import { deriveActions } from '../actions';
import { produceIntelligence, DecisionIntelligenceResult } from '../intelligence';
import { estimateImpact, summarizeImpact, QuantifiedValueCase, ImpactSummary, BusinessInputs, OperationalAmplifiers, FunnelStageMultipliers } from '../impact';
import { computeClassification, extractClassificationInput, ClassificationState } from '../classification';
import { computePackEligibility, PackEligibility } from '../classification/eligibility';
import { detectMaturityStage, MaturityStage } from '../classification/maturity';
import { extractSaasSignals } from '../signals/saas-signals';
import { assessAllEvidenceQuality, EvidenceQuality } from '../evidence/quality';
import { adjustConfidenceByQuality, QualityAdjustmentResult } from '../evidence/confidence-adjuster';
import { harmonizeSignals, HarmonizationResult } from '../truth';
import { guardTruthConsistency, TruthConsistencyResult, assertTruthResolved } from '../truth/consistency-guard';
import { applySuppressionEffects, SuppressionApplicationResult } from '../suppression';
import { computeSuppressionGovernance, SuppressionGovernanceResult } from '../suppression/governance';
import { detectChanges, CycleSnapshot, CycleChangeReport } from '../change-detection';
import {
  createVersionedSnapshot,
  VersionedSnapshot,
} from '../change-detection/snapshot-store';
import {
  evaluateProfileFreshness,
  profileConfidencePenalty,
  ProfileFreshnessCheck,
  ProfileDriftSignal,
} from '../domain/business-profile-lifecycle';
import { buildConfidenceAudit, ConfidenceIntegrityResult, ConfidenceAdjustment } from './confidence-audit';
import { validateBehavior, BehavioralValidationResult } from './behavioral-validation';
import type { EngineTranslations } from '../projections/types';
import {
  computeTrustSurfaceScore,
  TrustSurfaceScore,
  detectBlastRadiusRegression,
  BlastRadiusAlert,
  compressOpportunities,
  OpportunityCompressionResult,
  CompressibleFinding,
  detectCompoundFindings,
  buildCompoundInputs,
  CompoundFinding,
} from '../composites';
import {
  IntegrationSnapshot,
  CommerceContext,
  DataProvenance,
  reconcileIntegrations,
  RevenueRecoveryResult,
  computeRevenueRecovery,
} from '../integrations';

// Phase 29: Cross-layer penalty budget
// Maximum total confidence reduction across all penalty layers (suppression, profile, coherence).
// Confidence cannot drop below PENALTY_BUDGET_FLOOR fraction of its pre-penalty value.
const PENALTY_BUDGET_FLOOR = 0.40; // max 60% total reduction
import { createPreflightWorkspace, WorkspaceResult } from './workspace';
import { createRevenueWorkspace, RevenueWorkspaceResult } from './revenue-workspace';
import { createChargebackWorkspace, ChargebackWorkspaceResult } from './chargeback-workspace';
import { createSecurityWorkspace, SecurityWorkspaceResult } from './security-workspace';
import { createBehavioralWorkspace, BehavioralWorkspaceResult, BehavioralWorkspaceType } from './behavioral-workspace';
import { EvidenceType } from '../domain';

export interface RecomputeInput {
  evidence: Evidence[];
  scoping: Scoping;
  cycle_ref: string;
  root_domain: string;
  landing_url: string;
  question_key: string;
  conversion_proximity: number;
  is_production: boolean;
}

export interface GraphStats {
  total_nodes: number;
  total_edges: number;
  external_nodes: number;
  internal_nodes: number;
  node_types: Record<string, number>;
  edge_types: Record<string, number>;
}

export interface RecomputeResult {
  graph_stats: GraphStats;
  signals: Signal[];
  inferences: Inference[];
  decision: Decision;
  risk_evaluation: RiskEvaluation;
  actions: Action[];
  workspace: WorkspaceResult;
}

export function recompute(input: RecomputeInput): RecomputeResult {
  const {
    evidence, scoping, cycle_ref, root_domain, landing_url,
    question_key, conversion_proximity, is_production,
  } = input;

  const graph = buildGraph(evidence, root_domain, cycle_ref);
  const graphStats = summarizeGraph(graph);
  const signals = extractSignals(evidence, graph, scoping, cycle_ref);
  const inferences = computeInferences(signals, scoping, cycle_ref);

  const { decision, risk_evaluation }: DecisionResult = produceDecision({
    question_key, scoping, cycle_ref, signals, inferences,
    conversion_proximity, is_production,
  });

  const actions = deriveActions(decision);

  const workspace = createPreflightWorkspace(
    { name: `recompute_${root_domain}`, type: 'analysis', scoping, landing_url, cycle_ref },
    decision, actions, inferences,
  );

  return { graph_stats: graphStats, signals, inferences, decision, risk_evaluation, actions, workspace };
}

// ──────────────────────────────────────────────
// Multi-pack recomputation
// ──────────────────────────────────────────────

export interface MultiPackInput {
  evidence: Evidence[];
  scoping: Scoping;
  cycle_ref: string;
  root_domain: string;
  landing_url: string;
  conversion_proximity: number;
  is_production: boolean;
  business_inputs?: BusinessInputs | null;
  /** Onboarding-declared business model (prior, not truth) */
  onboarding_business_model?: string | null;
  /** Onboarding-declared conversion model (prior) */
  onboarding_conversion_model?: string | null;
  /** PV.3 — reconciled BusinessContext (perceived vertical + surfaces). When
   *  present, vertical-aware logic (vertical-inference dispatch) uses it instead
   *  of the onboarding prior. Set by the async caller via getBusinessContext;
   *  null → falls back to onboarding (behaviour-preserving). */
  business_context?: import('../perception/business-context').BusinessContext | null;

  /** Wave 27 (2026-06-24) — environment locale ('en' | 'pt-BR' | 'es' | 'de').
   *  Pairs with business_context.vertical to look up the peer-prevalence
   *  cohort (packages/signals/peer-prevalence.ts) that gates "missing pattern"
   *  inferences for non-US/EU markets. Null → no gating; the inference
   *  layer behaves as before (degrade-safe). Populated from Environment.locale
   *  at the cycle invocation point (run-cycle.ts). */
  env_locale?: string | null;

  // Phase 26: Systemic integration inputs
  /** Active suppression rules to apply to decisions */
  suppression_rules?: SuppressionRule[];
  /** Previous cycle snapshot for change detection */
  previous_snapshot?: CycleSnapshot | null;
  /** Current business profile for freshness/drift evaluation */
  business_profile?: BusinessProfile | null;
  /** Observed drift signals for business profile */
  profile_drift_signals?: ProfileDriftSignal[];
  /** Engine translations for i18n support */
  translations?: EngineTranslations;
  /** Integration snapshots from connected data sources */
  integration_snapshots?: IntegrationSnapshot[];
  /** Pre-computed signals from outside extractSignals (typically
   *  the static-check pass in workers/ingestion/stages/static-checks.ts).
   *  Wave 20.5: now merged into rawSignals BEFORE harmonize + quality-
   *  adjust, so they go through the same truth resolution as any other
   *  signal source. Prior to Wave 20.5 they bypassed harmonization,
   *  surfacing raw confidences and unreconciled contradictions to the
   *  inference engine — assertTruthResolved (now THROW mode) catches
   *  any future regression of this pattern. */
  additional_signals?: Signal[];
  /** Pre-computed inferences from external sources (funnel-gap, etc.) — merged into allInferences */
  additional_inferences?: Inference[];
  /** Multi-signal classified page types (URL → classifiedPageType string).
   *  Used by funnel-moment inference to bucket evidence by page type. */
  classified_pages?: Map<string, string>;
  /** Wave 20.3 — pre-computed classification from staged-pipeline.
   *  When provided, recompute reuses it instead of recomputing
   *  (which was wasteful — same inputs, same output). Falls back
   *  to in-recompute computation when absent so direct callers
   *  (tests, single-pack recompute) still work. */
  classification?: ClassificationState;
  /** ISO 4217 currency code for financial impact values (default: 'USD') */
  currency?: string;
  /** Funnel stage multipliers from User Journey Intelligence Layer.
   *  Maps surface paths → impact multiplier (checkout=2.5x, awareness=1.0x). */
  funnel_multipliers?: FunnelStageMultipliers;
  /** Wave 22.5 Tier 3 — env-specific Surface resolver built from
   *  prisma.surface.findMany declarations. Drives URL-based
   *  classification of evidence into surface kinds. When omitted, the
   *  engine falls back to the URL-substring heuristic in
   *  classifySurfaceByUrl (which treats unknown URLs as Public). */
  surface_resolver?: import("../domain").InferenceSurfaceResolver;
  /** Phase 4 follow-up — raw Surface declarations carried alongside
   *  surface_resolver so the worker_threads path can rebuild the
   *  resolver after structured-clone strips the function-bearing
   *  resolver. recompute-pool drops surface_resolver, the worker
   *  reads surface_declarations and calls buildSurfaceResolver. The
   *  in-process path ignores this field (resolver already present). */
  surface_declarations?: ReadonlyArray<{
    id: string;
    kind: string;
    urlPattern: string;
    label: string;
    authRequired: boolean;
    displayOrder: number;
  }>;
}

export interface MultiPackResult {
  graph_stats: GraphStats;
  signals: Signal[];
  inferences: Inference[];
  /**
   * Wave 15.2: Raw evidence array — needed by projection layer so it can
   * walk Inference.evidence_refs → Evidence.payload.url and produce
   * ActionProjection.affected_surfaces. Same shape as input.evidence.
   * Carries through unchanged from MultiPackInput.
   */
  evidence: Evidence[];
  scale_readiness: {
    decision: Decision;
    risk_evaluation: RiskEvaluation;
    actions: Action[];
    workspace: WorkspaceResult;
  };
  revenue_integrity: {
    decision: Decision;
    risk_evaluation: RiskEvaluation;
    actions: Action[];
    workspace: RevenueWorkspaceResult;
  };
  chargeback_resilience: {
    decision: Decision;
    risk_evaluation: RiskEvaluation;
    actions: Action[];
    workspace: ChargebackWorkspaceResult;
  };
  saas_growth_readiness: {
    decision: Decision;
    risk_evaluation: RiskEvaluation;
    actions: Action[];
    workspace: WorkspaceResult;
  } | null; // null when SaaS pack not eligible
  money_moment_exposure: {
    decision: Decision;
    risk_evaluation: RiskEvaluation;
    actions: Action[];
    workspace: SecurityWorkspaceResult;
  };
  copy_alignment: {
    decision: Decision;
    risk_evaluation: RiskEvaluation;
    actions: Action[];
    workspace: WorkspaceResult;
  };
  channel_integrity: {
    decision: Decision;
    risk_evaluation: RiskEvaluation;
    actions: Action[];
    workspace: WorkspaceResult;
  };
  discoverability: {
    decision: Decision;
    risk_evaluation: RiskEvaluation;
    actions: Action[];
    workspace: WorkspaceResult;
  };
  brand_integrity: {
    decision: Decision;
    risk_evaluation: RiskEvaluation;
    actions: Action[];
    workspace: WorkspaceResult;
  };
  payment_health: {
    decision: Decision;
    risk_evaluation: RiskEvaluation;
    actions: Action[];
    workspace: WorkspaceResult;
  } | null; // null when Stripe not connected
  intelligence: DecisionIntelligenceResult;
  impact: {
    value_cases: QuantifiedValueCase[];
    summary: ImpactSummary;
  };
  classification: ClassificationState;
  pack_eligibility: PackEligibility;
  // Phase 25: Systemic consistency layers
  conflict_report: ConflictReport;
  opportunities: OpportunityGenerationResult;
  evidence_quality: EvidenceQuality[];

  // Phase 26: Operationalized systemic layers
  /** Truth resolution applied to multi-source signals */
  truth_harmonization: HarmonizationResult | null;
  /** Truth consistency guard — contradiction metadata for explainability */
  truth_consistency: TruthConsistencyResult | null;
  /** Evidence quality → confidence adjustments */
  quality_adjustments: QualityAdjustmentResult | null;
  /** Suppression effects applied to decisions */
  suppression_result: SuppressionApplicationResult | null;
  /** Suppression governance — blind spots, escalations, explanations */
  suppression_governance: SuppressionGovernanceResult | null;
  /** Cycle-to-cycle change detection */
  change_report: CycleChangeReport | null;
  /** Versioned snapshot for persistence */
  current_snapshot: VersionedSnapshot | null;
  /** Business profile freshness evaluation */
  profile_freshness: ProfileFreshnessCheck | null;
  /** Confidence pipeline audit trail */
  confidence_audit: ConfidenceIntegrityResult | null;
  /** Behavioral validation results */
  behavioral_validation: BehavioralValidationResult | null;
  /** Wave 3.11: Maturity stage of this workspace */
  maturity_stage: MaturityStage;
  /** Behavioral workspaces (pixel-dependent) — null when no pixel data */
  behavioral_packs: {
    first_impression: { decision: Decision; risk_evaluation: RiskEvaluation; actions: Action[]; workspace: BehavioralWorkspaceResult } | null;
    action_value: { decision: Decision; risk_evaluation: RiskEvaluation; actions: Action[]; workspace: BehavioralWorkspaceResult } | null;
    acquisition_integrity: { decision: Decision; risk_evaluation: RiskEvaluation; actions: Action[]; workspace: BehavioralWorkspaceResult } | null;
    mobile_revenue: { decision: Decision; risk_evaluation: RiskEvaluation; actions: Action[]; workspace: BehavioralWorkspaceResult } | null;
    friction_tax: { decision: Decision; risk_evaluation: RiskEvaluation; actions: Action[]; workspace: BehavioralWorkspaceResult } | null;
    trust_gap: { decision: Decision; risk_evaluation: RiskEvaluation; actions: Action[]; workspace: BehavioralWorkspaceResult } | null;
    path_efficiency: { decision: Decision; risk_evaluation: RiskEvaluation; actions: Action[]; workspace: BehavioralWorkspaceResult } | null;
  };

  // Wave 3.4: Composite findings — enrichments computed after the core pipeline
  composites: {
    trust_surface_score: TrustSurfaceScore;
    blast_radius: BlastRadiusAlert;
    opportunity_compression: OpportunityCompressionResult;
    /** Wave 4.7: Cross-domain compound findings — causal chains spanning multiple packs */
    compound_findings: CompoundFinding[];
  } | null;

  // Integration data layer
  commerce_context: CommerceContext | null;
  data_provenance: DataProvenance | null;
  revenue_recovery: RevenueRecoveryResult | null;
}

/**
 * Underlying generator that produces the MultiPackResult in ~10 distinct
 * phases. The `yield` statements demarcate safe points where an async
 * orchestrator can hand control back to the event loop (setImmediate)
 * between phases, so long compute does not stall the audit-runner main
 * thread (healthcheck, queue polling, heal cron, parallel cycle slots).
 *
 * Sync API (`recomputeAll`) drains this generator synchronously — same
 * behaviour as before for tests + the legacy MCP fallback.
 *
 * Async API (`recomputeAllAsync`) drains it across event-loop ticks —
 * used by the audit-runner so a 60-120s recompute does not block other
 * work on the same Node process.
 */
function* recomputeAllGen(input: MultiPackInput): Generator<string, MultiPackResult, void> {
  const {
    evidence, scoping, cycle_ref, root_domain, landing_url,
    conversion_proximity, is_production, translations,
  } = input;

  // ─── Phase 26: Evidence quality assessment (early, feeds confidence) ───
  const evidenceQuality = assessAllEvidenceQuality(evidence);

  // ─── Early integration reconciliation — needed before signal extraction ───
  let commerceContext: CommerceContext | null = null;
  let dataProvenance: DataProvenance | null = null;
  let reconciledBusinessInputs: BusinessInputs | null = input.business_inputs || null;
  let reconciledAmplifiers: OperationalAmplifiers | undefined;

  const integrationSnapshots = input.integration_snapshots || [];
  if (integrationSnapshots.length > 0) {
    const businessModel = input.onboarding_business_model || 'ecommerce';
    const reconciliation = reconcileIntegrations(integrationSnapshots, businessModel);
    reconciledBusinessInputs = reconciliation.business_inputs;
    commerceContext = reconciliation.commerce_context;
    reconciledAmplifiers = reconciliation.amplifiers;
    dataProvenance = reconciliation.provenance;
  }

  yield "evidence_quality_and_integration"; // ── phase boundary

  // ─── Shared pipeline: graph + signals + inferences ───
  const graph = buildGraph(evidence, root_domain, cycle_ref, integrationSnapshots);
  const graphStats = summarizeGraph(graph);
  const rawSignals = extractSignals(evidence, graph, scoping, cycle_ref, commerceContext);

  // Wave 20.5 — pre-harmonize injection of caller-provided signals.
  // Static-check signals from run-cycle.ts arrive via additional_signals
  // and now flow through harmonize + quality-adjust like every other
  // signal source. Before Wave 20.5 they were merged AFTER harmonize
  // (line ~867, post-Wave-20.3 location), which let raw confidences
  // and unreconciled contradictions reach the inference engine. The
  // assertTruthResolved guard catches this category of bug as of
  // Wave 20.5 (THROW mode).
  if (input.additional_signals && input.additional_signals.length > 0) {
    rawSignals.push(...input.additional_signals);
  }

  // ── Wave 8.1 — MRR contraction (cycle-over-cycle from snapshot store) ──
  // Computed here (not inside extractSignals) because it requires the
  // previous_snapshot's `mrr_available` numeric_value as a baseline,
  // which extractSignals doesn't have access to. First-ever audits
  // (no previous_snapshot) are no-ops — the signal only fires when
  // we have a prior MRR reading to compare against.
  if (
    commerceContext?.mrr != null &&
    commerceContext.mrr > 0 &&
    input.previous_snapshot?.signals
  ) {
    const priorMrrSignal = input.previous_snapshot.signals.find(
      (s) => s.signal_key === 'mrr_available',
    );
    const priorMrr = priorMrrSignal?.numeric_value ?? null;
    if (priorMrr != null && priorMrr > 0) {
      const delta = (commerceContext.mrr - priorMrr) / priorMrr;
      if (delta < -0.05) {
        const severity =
          delta < -0.15 ? 'high' : delta < -0.10 ? 'medium' : 'low';
        rawSignals.push(
          createSignal({
            signal_key: 'mrr_contraction_detected',
            category: SignalCategory.Commerce,
            attribute: 'commerce.mrr_delta',
            value: severity,
            numeric_value: Math.round(delta * 100), // negative integer percent
            confidence: 95,
            scoping,
            cycle_ref,
            ids: new IdGenerator('sig'),
            evidence_refs: [],
            description: `MRR contracted from $${priorMrr.toLocaleString()}/mo to $${Math.round(commerceContext.mrr).toLocaleString()}/mo — a ${(delta * 100).toFixed(1)}% decline cycle-over-cycle. Without intervention, the trend compounds across renewals: dunning-recoverable failures, voluntary cancels, and downgrades all stack into MRR erosion that's harder to reverse than to prevent.`,
          }),
        );
      }
    }
  }

  yield "graph_and_signals"; // ── phase boundary

  // Wave 20.6 — SaaS signal extraction moved pre-harmonize.
  //
  // Previously `extractSaasSignals` ran below the eligibility check
  // (~line 683) and the result was merged into the inference call as
  // `signals`, which bypassed harmonizeSignals +
  // guardTruthConsistency + assertTruthResolved. Any signal injection
  // bug on the SaaS path was silently undetectable.
  //
  // We extract here unconditionally — the function is a no-op when the
  // env has no SaaS-specific evidence (it filters to AuthenticatedPageView
  // / ActivationStepObserved / etc.). For non-SaaS envs this adds zero
  // cost. For SaaS envs, the signals now participate in truth resolution
  // like every other signal source, so the THROW guard below catches
  // any future merge-pattern bypass.
  const saasSignals: Signal[] = extractSaasSignals(evidence, scoping, cycle_ref);
  const allRawSignalsRaw = saasSignals.length > 0 ? [...rawSignals, ...saasSignals] : rawSignals;

  // ─── Wave 22.5 — surface_kind stamping ───
  // Every signal whose extractor didn't already set surface_kind gets
  // it filled in here based on the surfaces of the evidence rows the
  // signal cites. SaaS signals are already stamped (Authenticated) so
  // the preserveExisting flag (default true) means they pass through
  // unchanged. Truth harmonization + the consistency guard see the
  // stamped signals so the field flows into inferences too.
  //
  // Tier 3: when the caller supplies a Surface resolver (built from
  // prisma.surface.findMany for this env), URL-based classification
  // consults operator-declared patterns. Without a resolver, the
  // hardcoded URL-substring heuristic in classifySurfaceByUrl is the
  // fallback.
  const allRawSignals = stampSignalSurfaceKinds(allRawSignalsRaw, evidence, {
    resolver: input.surface_resolver,
  });

  // ─── Phase 26: Truth resolution — harmonize multi-source signals ───
  const truthHarmonization = harmonizeSignals(allRawSignals, evidence);

  // ─── Phase 27: Truth consistency guard — attach contradiction metadata ───
  const truthConsistency = guardTruthConsistency(truthHarmonization);

  // ─── Phase 26: Evidence quality → confidence adjustment ───
  // Use guard-annotated signals so truth_metadata flows through to the
  // assertTruthResolved THROW guard below. The earlier comment claimed
  // the consistency guard was "observational, not mutating" — it does
  // annotate signals with truth_metadata, which the THROW guard requires.
  const qualityAdjustment = adjustConfidenceByQuality(truthConsistency.signals, evidenceQuality);
  const signals = qualityAdjustment.signals;

  // Wave 20.5 + 20.6 — Truth-resolved guard in THROW mode on the main
  // inference path. The static-checks bypass that motivated WARN mode
  // (Wave 20.2) is fixed: additional_signals AND saasSignals are now
  // merged pre-harmonize, so every signal entering the inference path
  // carries truth_metadata. Any future signal injection that bypasses
  // harmonize will trip this guard immediately and name the offending
  // signal_key.
  assertTruthResolved(signals, 'throw');

  // ─── Inferences from quality-adjusted, truth-resolved signals ───
  // Wave 22.5: core inferences are stamped immediately so the per-pack
  // decision step (which reads `inferences` directly) sees surface_kind
  // on every inference it sorts. The OTHER inference sources (SaaS,
  // vertical, funnel-moment, etc.) are stamped together at the merge
  // point below (see preCompoundInferences) so the final allInferences
  // array is fully surface-annotated.
  const inferences = stampInferenceSurfaceKinds(
    computeInferences(signals, scoping, cycle_ref),
    signals,
  );

  yield "core_inferences"; // ── phase boundary: heaviest single step

  // Wave 15.4 — pre-filter inferences per pack before each decision so
  // builders only see inferences that actually belong to their pack.
  // Without this, buildBrandIntegrityActions (etc.) saw the GLOBAL
  // inferences list and `has(key)` checks broadcast actions even when
  // the underlying inference was actually in a different pack — e.g. a
  // brand_integrity action emitting Trustpilot/Reclame Aqui/UDRP
  // secondaries while the only linked finding was `trust_boundary_crossed`
  // (which lives in scale_readiness pack).
  const forPack = (packName: string): Inference[] =>
    inferences.filter(i => INFERENCE_TO_PACK[i.inference_key] === packName);

  // Scale readiness decision
  const scaleResult: DecisionResult = produceDecision({
    question_key: 'is_it_safe_to_scale_traffic',
    scoping, cycle_ref, signals,
    inferences: forPack('scale_readiness'),
    conversion_proximity, is_production, translations,
  });
  const scaleActions = deriveActions(scaleResult.decision);
  const scaleWorkspace = createPreflightWorkspace(
    { name: 'Preflight', type: 'analysis', scoping, landing_url, cycle_ref },
    scaleResult.decision, scaleActions, inferences,
  );

  // Revenue integrity decision
  const revenueResult: DecisionResult = produceDecision({
    question_key: 'is_there_revenue_leakage_in_high_intent_paths',
    scoping, cycle_ref, signals,
    inferences: forPack('revenue_integrity'),
    conversion_proximity, is_production, translations,
  });
  const revenueActions = deriveActions(revenueResult.decision);
  const revenueWorkspace = createRevenueWorkspace(
    { name: 'Revenue Analysis', scoping, landing_url, cycle_ref },
    revenueResult.decision, revenueActions, inferences,
  );

  // Chargeback resilience decision
  const chargebackResult: DecisionResult = produceDecision({
    question_key: 'is_chargeback_pressure_elevated',
    scoping, cycle_ref, signals,
    inferences: forPack('chargeback_resilience'),
    conversion_proximity, is_production, translations,
  });
  const chargebackActions = deriveActions(chargebackResult.decision);
  const chargebackWorkspace = createChargebackWorkspace(
    { name: 'Chargeback Analysis', scoping, landing_url, cycle_ref },
    chargebackResult.decision, chargebackActions, inferences,
  );

  // Wave 3.3: Security posture decision
  const securityResult: DecisionResult = produceDecision({
    question_key: 'is_visible_security_posture_creating_financial_risk',
    scoping, cycle_ref, signals,
    inferences: forPack('money_moment_exposure'),
    conversion_proximity, is_production, translations,
  });
  const securityActions = deriveActions(securityResult.decision);
  const securityWorkspace = createSecurityWorkspace(
    { name: 'Security Posture', scoping, landing_url, cycle_ref },
    securityResult.decision, securityActions, inferences,
  );

  // Wave 3.10: Copy alignment decision
  const copyAlignmentResult: DecisionResult = produceDecision({
    question_key: 'is_copy_aligned_with_commercial_intent',
    scoping, cycle_ref, signals,
    inferences: forPack('copy_alignment'),
    conversion_proximity, is_production, translations,
  });
  const copyAlignmentActions = deriveActions(copyAlignmentResult.decision);
  const copyAlignmentWorkspace = createPreflightWorkspace(
    { name: 'Copy Alignment', type: 'analysis', scoping, landing_url, cycle_ref },
    copyAlignmentResult.decision, copyAlignmentActions, inferences,
  );

  // Channel Integrity decision
  const channelIntegrityResult: DecisionResult = produceDecision({
    question_key: 'is_channel_integrity_compromised',
    scoping, cycle_ref, signals,
    inferences: forPack('channel_integrity'),
    conversion_proximity, is_production, translations,
  });
  const channelIntegrityActions = deriveActions(channelIntegrityResult.decision);
  const channelIntegrityWorkspace = createPreflightWorkspace(
    { name: 'Channel Integrity', type: 'analysis', scoping, landing_url, cycle_ref },
    channelIntegrityResult.decision, channelIntegrityActions, inferences,
  );

  // Discoverability decision
  const discoverabilityResult: DecisionResult = produceDecision({
    question_key: 'is_discoverability_limiting_growth',
    scoping, cycle_ref, signals,
    inferences: forPack('discoverability'),
    conversion_proximity, is_production, translations,
  });
  const discoverabilityActions = deriveActions(discoverabilityResult.decision);
  const discoverabilityWorkspace = createPreflightWorkspace(
    { name: 'Discoverability', type: 'analysis', scoping, landing_url, cycle_ref },
    discoverabilityResult.decision, discoverabilityActions, inferences,
  );

  // Brand Integrity decision
  const brandIntegrityResult: DecisionResult = produceDecision({
    question_key: 'is_brand_integrity_at_risk',
    scoping, cycle_ref, signals,
    inferences: forPack('brand_integrity'),
    conversion_proximity, is_production, translations,
  });
  const brandIntegrityActions = deriveActions(brandIntegrityResult.decision);
  const brandIntegrityWorkspace = createPreflightWorkspace(
    { name: 'Brand Integrity', type: 'analysis', scoping, landing_url, cycle_ref },
    brandIntegrityResult.decision, brandIntegrityActions, inferences,
  );

  yield "per_pack_decisions"; // ── phase boundary: 8 packs scale → brand_integrity

  // Wave 8.1: Payment Health decision (gated on Stripe integration data)
  let paymentHealthPack: MultiPackResult['payment_health'] = null;
  if (commerceContext?.failed_payment_rate != null || commerceContext?.subscriber_churn_rate != null) {
    const paymentHealthResult: DecisionResult = produceDecision({
      question_key: 'is_payment_health_creating_revenue_risk',
      scoping, cycle_ref, signals,
      inferences: forPack('payment_health'),
      conversion_proximity, is_production, translations,
    });
    const paymentHealthActions = deriveActions(paymentHealthResult.decision);
    const paymentHealthWorkspace = createPreflightWorkspace(
      { name: 'Payment Health', type: 'analysis', scoping, landing_url, cycle_ref },
      paymentHealthResult.decision, paymentHealthActions, inferences,
    );
    paymentHealthPack = {
      decision: paymentHealthResult.decision,
      risk_evaluation: paymentHealthResult.risk_evaluation,
      actions: paymentHealthActions,
      workspace: paymentHealthWorkspace,
    };
  }

  // Wave 8.3: Content Freshness decision (always eligible — crawl evidence only)
  const contentFreshnessInferences = inferences.filter(inf =>
    ['commercial_page_stale', 'pricing_page_outdated', 'social_proof_expired', 'content_decay_progression'].includes(inf.inference_key),
  );
  let contentFreshnessPack: { decision: any; risk_evaluation: any; actions: any; workspace: any } | null = null;
  if (contentFreshnessInferences.length > 0) {
    const contentFreshnessResult: DecisionResult = produceDecision({
      question_key: 'is_stale_content_eroding_trust_and_visibility',
      scoping, cycle_ref, signals, inferences,
      conversion_proximity, is_production, translations,
    });
    const contentFreshnessActions = deriveActions(contentFreshnessResult.decision);
    const contentFreshnessWorkspace = createPreflightWorkspace(
      { name: 'Content Freshness', type: 'analysis', scoping, landing_url, cycle_ref },
      contentFreshnessResult.decision, contentFreshnessActions, inferences,
    );
    contentFreshnessPack = {
      decision: contentFreshnessResult.decision,
      risk_evaluation: contentFreshnessResult.risk_evaluation,
      actions: contentFreshnessActions,
      workspace: contentFreshnessWorkspace,
    };
  }

  // Classification — probabilistic business model + surface hypotheses.
  // Wave 20.3 — if the orchestrator pre-computed classification (the
  // staged-pipeline already does, since it needs the result for its
  // emit events), reuse it instead of recomputing. Same inputs, same
  // output — was just redundant CPU + risk of mismatch.
  const classification = input.classification ?? (() => {
    const classInput = extractClassificationInput(
      evidence,
      input.onboarding_business_model || null,
      input.onboarding_conversion_model || null,
    );
    return computeClassification(classInput);
  })();

  // Detect behavioral evidence + session count for the eligibility gate.
  // The pack-eligibility result drives both the projection layer's
  // "is this pack greyed out?" path and the UI's pixel_status badge.
  // We accept either flavor of behavioral evidence (env-level
  // BehavioralSessionPayload or cohort-level BehavioralCohortPayload)
  // because Wave 0.3 emits both — see apps/audit-runner/process-behavioral.ts.
  let behavioralSessionCount = 0;
  let hasBehavioralEvidence = false;
  for (const e of evidence) {
    if (e.evidence_type !== EvidenceType.BehavioralSession) continue;
    const p = e.payload as { type?: string; session_count?: number; total_session_count?: number };
    if (p.type === 'behavioral_cohort' && typeof p.total_session_count === 'number') {
      behavioralSessionCount = Math.max(behavioralSessionCount, p.total_session_count);
      hasBehavioralEvidence = true;
    } else if (typeof p.session_count === 'number') {
      behavioralSessionCount = Math.max(behavioralSessionCount, p.session_count);
      hasBehavioralEvidence = true;
    }
  }

  // Detect Stripe integration data for payment_health eligibility
  const hasStripeData = commerceContext != null && (
    commerceContext.failed_payment_rate != null ||
    commerceContext.subscriber_churn_rate != null
  );

  const packEligibility = computePackEligibility(classification, null, null, {
    hasBehavioralEvidence,
    sessionCount: behavioralSessionCount,
  }, {
    hasStripeData,
  });

  // SaaS growth readiness (only if eligible)
  //
  // Wave 20.6: saasSignals are already extracted pre-harmonize (see top
  // of the function) and folded into `signals`. We no longer extract or
  // merge here — the saas_pack.eligible gate decides whether to compute
  // SaaS-specific inferences with the already-harmonized signal set.
  let saasGrowthReadiness: MultiPackResult['saas_growth_readiness'] = null;
  let saasInferences: Inference[] = [];

  if (packEligibility.saas_pack.eligible) {
    // Wave 22.5: SaaS inferences are produced from Authenticated-only
    // signals by construction (computeSaasInferences only looks at
    // SaaS-specific evidence types). Stamp surface_kind here so the
    // per-pack decision below sees the right surface — the final
    // merge-stamp would be too late.
    saasInferences = stampInferenceSurfaceKinds(
      computeSaasInferences(signals, scoping, cycle_ref),
      signals,
    );

    if (saasInferences.length > 0) {
      // Pack-pure inferences: SaaS-only inferences plus any
      // inferences mapped explicitly to saas_growth_readiness pack.
      const allCombined = [...inferences, ...saasInferences];
      const saasPackInferences = allCombined.filter(
        i => INFERENCE_TO_PACK[i.inference_key] === 'saas_growth_readiness',
      );
      const saasResult: DecisionResult = produceDecision({
        question_key: 'is_saas_growth_ready',
        scoping, cycle_ref, signals: signals,
        inferences: saasPackInferences,
        conversion_proximity, is_production, translations,
      });
      const saasActions = deriveActions(saasResult.decision);
      const saasWorkspace = createPreflightWorkspace(
        { name: 'SaaS Growth', type: 'analysis', scoping, landing_url, cycle_ref },
        saasResult.decision, saasActions, [...inferences, ...saasInferences],
      );
      saasGrowthReadiness = {
        decision: saasResult.decision,
        risk_evaluation: saasResult.risk_evaluation,
        actions: saasActions,
        workspace: saasWorkspace,
      };
    }
  }

  // ─── Behavioral workspaces (pixel-dependent) ───
  const BEHAVIORAL_QUESTIONS: { type: BehavioralWorkspaceType; question_key: string; name: string; pack: string }[] = [
    { type: 'first_impression', question_key: 'is_first_session_conversion_leaking', name: 'First Impression Revenue', pack: 'first_impression_revenue' },
    { type: 'action_value', question_key: 'are_user_actions_driving_revenue', name: 'Action Value Map', pack: 'action_value_map' },
    { type: 'acquisition_integrity', question_key: 'is_paid_traffic_reaching_conversion', name: 'Acquisition Integrity', pack: 'acquisition_integrity' },
    { type: 'mobile_revenue', question_key: 'is_mobile_experience_costing_revenue', name: 'Mobile Revenue Exposure', pack: 'mobile_revenue_exposure' },
    { type: 'friction_tax', question_key: 'how_much_does_ux_friction_cost', name: 'Friction Tax', pack: 'friction_tax' },
    { type: 'trust_gap', question_key: 'is_trust_deficit_blocking_revenue', name: 'Trust Revenue Gap', pack: 'trust_revenue_gap' },
    { type: 'path_efficiency', question_key: 'are_visitors_on_shortest_conversion_path', name: 'Path to Purchase Efficiency', pack: 'path_efficiency' },
  ];

  const behavioralPacks: MultiPackResult['behavioral_packs'] = {
    first_impression: null,
    action_value: null,
    acquisition_integrity: null,
    mobile_revenue: null,
    friction_tax: null,
    trust_gap: null,
    path_efficiency: null,
  };

  // Check for behavioral evidence with sufficient sessions
  const hasBehavioralData = evidence.some(e => {
    if (e.evidence_type !== EvidenceType.BehavioralSession) return false;
    const p = e.payload as any;
    return (p.session_count >= 20) || (p.type === 'behavioral_cohort' && p.total_session_count >= 20);
  });

  if (hasBehavioralData) {
    for (const bq of BEHAVIORAL_QUESTIONS) {
      const bResult: DecisionResult = produceDecision({
        question_key: bq.question_key,
        scoping, cycle_ref, signals,
        inferences: forPack(bq.pack),
        conversion_proximity, is_production, translations,
      });
      const bActions = deriveActions(bResult.decision);
      const bWorkspace = createBehavioralWorkspace(
        bq.type,
        { name: bq.name, scoping, landing_url, cycle_ref },
        bResult.decision, bActions, inferences,
        translations?.behavioral_issues,
      );
      (behavioralPacks as any)[bq.type] = {
        decision: bResult.decision,
        risk_evaluation: bResult.risk_evaluation,
        actions: bActions,
        workspace: bWorkspace,
      };
    }
  }

  yield "behavioral_packs"; // ── phase boundary: 7 behavioral decisions

  // Vertical-specific inferences (gated by businessModel + peer-prevalence
  // cohort when env_locale is known — see packages/signals/peer-prevalence.ts).
  const verticalInferences = computeVerticalInferences(
    signals,
    scoping,
    cycle_ref,
    // PV.3 — dispatch on the reconciled perceived vertical when available,
    // else the onboarding prior. So a perceived clinic gets clinic findings
    // even if onboarding said something else.
    input.business_context?.vertical ?? input.onboarding_business_model ?? null,
    evidence,
    // PV.6 keystone — perceived surfaces for purpose-based detector targeting.
    input.business_context,
    // Wave 27 (2026-06-24) — env locale plumbing for peer-prevalence gating.
    input.env_locale ?? null,
  );

  // If vertical inferences fired, produce a decision for them
  let verticalDecisionResult: DecisionResult | null = null;
  if (verticalInferences.length > 0) {
    verticalDecisionResult = produceDecision({
      question_key: 'are_vertical_specific_issues_present',
      scoping, cycle_ref,
      signals: signals,
      inferences: [...inferences, ...saasInferences, ...verticalInferences],
      conversion_proximity, is_production, translations,
    });
  }

  // Funnel-moment inferences (buyer journey analysis, gated by businessModel)
  const funnelMomentInferences = computeFunnelMomentInferences(
    signals,
    scoping,
    cycle_ref,
    input.onboarding_business_model || null,
    evidence,
    input.classified_pages,
  );

  // Wave 12 — Brand Echo inferences (off-site reconnaissance).
  // Reads OffSiteRecon signals produced earlier in extractSignals.
  // Wave 13 — also passes prior-cycle signals (from previous_snapshot)
  // so trajectory inferences (score-up/score-down, new/lost citation)
  // can fire. First-ever audits have no prior snapshot → trajectory is
  // a no-op and only state-of-now inferences emit.
  const allSignalsForRecon = signals;
  const reconByKey = new Map<string, typeof signals[number]>();
  for (const s of allSignalsForRecon) reconByKey.set(s.signal_key, s);
  let priorReconByKey: Map<string, typeof signals[number]> | undefined;
  if (input.previous_snapshot?.signals && input.previous_snapshot.signals.length > 0) {
    priorReconByKey = new Map();
    for (const s of input.previous_snapshot.signals) {
      // Only carry off_site.* signals into trajectory — keeps the map
      // small and avoids accidental cross-domain key collisions.
      if (s.signal_key.startsWith('off_site.')) {
        priorReconByKey.set(s.signal_key, s);
      }
    }
  }
  const externalReconInferences = computeExternalReconInferences({
    first: (attr) => allSignalsForRecon.find((s) => s.attribute === attr),
    byKey: reconByKey,
    scoping,
    cycle_ref,
    ids: new IdGenerator('inf'),
    business_model: input.onboarding_business_model || null,
    prior_cycle_signals_by_key: priorReconByKey,
  });

  // Produce a decision for funnel-moment findings so they get actions derived
  let funnelJourneyDecisionResult: DecisionResult | null = null;
  if (funnelMomentInferences.length > 0) {
    funnelJourneyDecisionResult = produceDecision({
      question_key: 'are_funnel_journey_issues_present',
      scoping, cycle_ref,
      signals: signals,
      inferences: [...inferences, ...funnelMomentInferences],
      conversion_proximity, is_production, translations,
    });
  }

  // Wave 9: Subdomain discovery cross-domain inferences
  const subdomainInferences = computeSubdomainCrossDomainInferences(evidence, scoping, cycle_ref);

  // Cross-domain inferences (Static + LLM correlation)
  const crossDomainInferences = computeCrossDomainInferences(signals, [...inferences, ...saasInferences, ...verticalInferences, ...funnelMomentInferences], scoping, cycle_ref, evidence);

  // Wave 20.2 — Triple-source inferences (Static + Browser + LLM
  // correlation). 7 inference functions (brand_trust_cliff_at_payment,
  // ad_landing_experience_disconnect, checkout_form_mobile_hostile,
  // pricing_page_complexity_paralysis, support_promise_impossible_to_
  // fulfill, trust_journey_inconsistency, multilingual_conversion_leak)
  // were defined and fully wired downstream (root-causes, projections,
  // remediation, decision/engine references) but had no call site —
  // the 2026-04 cross-domain comment about "absorbing into heuristic
  // fallback" was aspirational and the migration never happened. The
  // 7 dormant features start firing here. See ENGINE_MAP.md dead-code
  // item #1 verdict flip.
  const tripleSourceInferences = computeTripleSourceInferences(signals, scoping, cycle_ref, evidence);

  // Wave 14 — Cross-pack synthesis. Runs LAST after every per-pack
  // engine has produced its findings; looks for combinations across
  // packs and emits compound insights. The combined inference array
  // (including external recon, SaaS, behavioral, etc.) is the input.
  //
  // Wave 22.5: stamp surface_kind across the merged set so any source
  // that didn't get stamped at production time (SaaS, vertical,
  // funnel-moment, external-recon, subdomain, cross-domain,
  // triple-source, caller-supplied additional inferences) inherits its
  // surface from the cited signals. The stamper preserves existing
  // surface_kind values, so the core `inferences` array (already
  // stamped at its production point) is a no-op pass.
  //
  // Then apply the surface gate (warn mode during the migration
  // window — logs + flags rejections without dropping). Flipping to
  // throw mode is a one-line config change once we've observed a few
  // cycles of warn-mode telemetry on real customer data.
  const stampedMerged = stampInferenceSurfaceKinds(
    [
      ...inferences,
      ...saasInferences,
      ...verticalInferences,
      ...funnelMomentInferences,
      ...externalReconInferences,
      ...subdomainInferences,
      ...crossDomainInferences,
      ...tripleSourceInferences,
      ...(input.additional_inferences || []),
    ],
    signals,
  );
  const gateMode = (process.env.SURFACE_GATE_MODE === 'throw' ? 'throw' : 'warn') as 'warn' | 'throw';
  const preCompoundInferences = applySurfaceGate(stampedMerged, gateMode).kept;
  const compoundInferences = computeCrossPackSynthesis({
    inferences: preCompoundInferences,
    scoping,
    cycle_ref,
    ids: new IdGenerator('compound'),
  });

  yield "cross_domain_compound_inferences"; // ── phase boundary

  // Merge SaaS signals into main arrays. Wave 20.5: additional_signals
  // (typically static-check signals) are now injected pre-harmonize at
  // line ~382 so they participate in truth resolution + quality
  // adjustment. They no longer need to be merged here.
  const allSignals = signals;
  const allInferences = [...preCompoundInferences, ...compoundInferences];

  // Collect all decisions and risk evaluations
  let allDecisions = [scaleResult.decision, revenueResult.decision, chargebackResult.decision, securityResult.decision, copyAlignmentResult.decision, channelIntegrityResult.decision, discoverabilityResult.decision, brandIntegrityResult.decision];
  let allRiskEvals = [scaleResult.risk_evaluation, revenueResult.risk_evaluation, chargebackResult.risk_evaluation, securityResult.risk_evaluation, copyAlignmentResult.risk_evaluation, channelIntegrityResult.risk_evaluation, discoverabilityResult.risk_evaluation, brandIntegrityResult.risk_evaluation];
  // Wave 8.1: Include payment_health in decision arrays
  if (paymentHealthPack) {
    allDecisions.push(paymentHealthPack.decision);
    allRiskEvals.push(paymentHealthPack.risk_evaluation);
  }
  // Wave 8.3: Include content_freshness in decision arrays
  if (contentFreshnessPack) {
    allDecisions.push(contentFreshnessPack.decision);
    allRiskEvals.push(contentFreshnessPack.risk_evaluation);
  }
  if (saasGrowthReadiness) {
    allDecisions.push(saasGrowthReadiness.decision);
    allRiskEvals.push(saasGrowthReadiness.risk_evaluation);
  }
  if (verticalDecisionResult) {
    allDecisions.push(verticalDecisionResult.decision);
    allRiskEvals.push(verticalDecisionResult.risk_evaluation);
  }
  if (funnelJourneyDecisionResult) {
    allDecisions.push(funnelJourneyDecisionResult.decision);
    allRiskEvals.push(funnelJourneyDecisionResult.risk_evaluation);
  }
  // Add behavioral workspace decisions
  for (const bp of Object.values(behavioralPacks)) {
    if (bp) {
      allDecisions.push(bp.decision);
      allRiskEvals.push(bp.risk_evaluation);
    }
  }

  // ─── Phase 29: Instrumented confidence adjustment tracking ───
  const instrumentedAdjustments: ConfidenceAdjustment[] = [];

  // Capture pre-penalty confidence for penalty budget enforcement
  const prePenaltyConfidence = new Map<string, number>();
  for (const d of allDecisions) {
    prePenaltyConfidence.set(makeRef('decision', d.id), d.confidence_score);
  }

  // ─── Phase 26: Suppression effects → confidence adjustment ───
  let suppressionResult: SuppressionApplicationResult | null = null;
  const suppressionRules = input.suppression_rules || [];
  if (suppressionRules.length > 0) {
    // Snapshot before suppression for instrumentation
    const preSuppressionConf = new Map(allDecisions.map(d => [makeRef('decision', d.id), d.confidence_score]));

    suppressionResult = applySuppressionEffects(allDecisions, allRiskEvals, suppressionRules);
    allDecisions = suppressionResult.decisions;
    allRiskEvals = suppressionResult.risk_evaluations;

    // Record instrumented suppression adjustments
    for (const d of allDecisions) {
      const ref = makeRef('decision', d.id);
      const before = preSuppressionConf.get(ref) ?? d.confidence_score;
      if (before !== d.confidence_score) {
        const wasCapped = d.confidence_score === 5 && (before - d.confidence_score) < (before - 5);
        instrumentedAdjustments.push({
          layer: 'suppression',
          subject_type: 'decision',
          subject_ref: ref,
          adjustment_type: 'penalty',
          value: d.confidence_score - before,
          before,
          after: d.confidence_score,
          reason: `Suppression reduced confidence by ${before - d.confidence_score} points.`,
          capped: d.confidence_score === 5,
          cap_type: d.confidence_score === 5 ? 'floor' : null,
        });
      }
    }
  }

  // ─── Phase 27: Suppression governance — blind spots, escalations ───
  let suppressionGovernance: SuppressionGovernanceResult | null = null;
  if (suppressionResult) {
    suppressionGovernance = computeSuppressionGovernance(
      suppressionResult, allDecisions, suppressionRules,
    );
  }

  // ─── Phase 26+29: Business profile freshness → graduated confidence penalty ───
  let profileFreshness: ProfileFreshnessCheck | null = null;
  let profilePenalty = 1.0;
  if (input.business_profile) {
    const driftSignals = input.profile_drift_signals || [];
    profileFreshness = evaluateProfileFreshness(input.business_profile, driftSignals);
    profilePenalty = profileConfidencePenalty(profileFreshness);

    // Phase 29: Apply graduated profile penalty directly (no dead zone cap)
    if (profilePenalty < 1.0) {
      allDecisions = allDecisions.map(d => {
        const ref = makeRef('decision', d.id);
        const before = d.confidence_score;
        const after = Math.max(5, Math.round(before * profilePenalty));
        if (before !== after) {
          instrumentedAdjustments.push({
            layer: 'profile_freshness',
            subject_type: 'decision',
            subject_ref: ref,
            adjustment_type: 'multiplier',
            value: after - before,
            before,
            after,
            reason: `Profile ${profileFreshness!.staleness_days}d old` +
              (profileFreshness!.drift_detected ? ` + ${profileFreshness!.drift_signals.length} drift signal(s)` : '') +
              `. Penalty: ${profilePenalty}x.`,
            capped: after === 5,
            cap_type: after === 5 ? 'floor' : null,
          });
        }
        return { ...d, confidence_score: after };
      });
      allRiskEvals = allRiskEvals.map(r => {
        const before = r.confidence_score;
        const after = Math.max(5, Math.round(before * profilePenalty));
        return {
          ...r,
          confidence_score: after,
          rationale: {
            ...r.rationale,
            penalties: [
              ...r.rationale.penalties,
              {
                type: 'business_context' as const,
                description: `Business profile is ${profileFreshness!.staleness_days} days old. ` +
                  `Decision confidence reduced by ${Math.round((1 - profilePenalty) * 100)}% (${profilePenalty}x multiplier).`,
                adjustment: after - before,
              },
            ],
          },
        };
      });
    }
  }

  yield "suppression_penalties"; // ── phase boundary

  // Intelligence layer — populated here, called AFTER all penalties below (E7 fix).
  const actionsByDecision = new Map<string, Action[]>();
  actionsByDecision.set(makeRef('decision', allDecisions[0].id), scaleActions);
  actionsByDecision.set(makeRef('decision', allDecisions[1].id), revenueActions);
  actionsByDecision.set(makeRef('decision', allDecisions[2].id), chargebackActions);
  actionsByDecision.set(makeRef('decision', allDecisions[3].id), securityActions);
  actionsByDecision.set(makeRef('decision', allDecisions[4].id), copyAlignmentActions);
  actionsByDecision.set(makeRef('decision', allDecisions[5].id), channelIntegrityActions);
  actionsByDecision.set(makeRef('decision', allDecisions[6].id), discoverabilityActions);
  actionsByDecision.set(makeRef('decision', allDecisions[7].id), brandIntegrityActions);
  // Wave 8.1: payment_health actions (index 8 when present, pushing SaaS to 9)
  let nextDecisionIdx = 8;
  if (paymentHealthPack) {
    actionsByDecision.set(makeRef('decision', allDecisions[nextDecisionIdx].id), paymentHealthPack.actions);
    nextDecisionIdx++;
  }
  // Wave 8.3: content_freshness actions
  if (contentFreshnessPack) {
    actionsByDecision.set(makeRef('decision', allDecisions[nextDecisionIdx].id), contentFreshnessPack.actions);
    nextDecisionIdx++;
  }
  if (saasGrowthReadiness && allDecisions.length > nextDecisionIdx) {
    actionsByDecision.set(makeRef('decision', allDecisions[nextDecisionIdx].id), saasGrowthReadiness.actions);
  }

  // Impact estimation — with profile freshness penalty and reconciled inputs/amplifiers
  const resolvedCurrency = input.currency || 'USD';
  const valueCases = estimateImpact(allInferences, reconciledBusinessInputs, profilePenalty, reconciledAmplifiers, resolvedCurrency, input.funnel_multipliers);
  const impactSummary = summarizeImpact(valueCases, resolvedCurrency);

  // Phase 25: Decision conflict resolution
  const conflictReport = resolveDecisionConflicts(allDecisions);

  // ─── Phase 29: Coherence consequences — graduated penalty for incoherence ───
  const coherenceScore = conflictReport.resolved_decisions?.coherence_score ?? 100;
  if (coherenceScore < 70) {
    // Phase 29: Lowered floor from 0.85 to 0.65 for meaningful severe-incoherence penalties
    const coherencePenalty = Math.max(0.65, coherenceScore / 100);
    allDecisions = allDecisions.map(d => {
      const resolved = conflictReport.resolved_decisions?.decisions.find(
        rd => rd.decision_ref === makeRef('decision', d.id),
      );
      // Only penalize decisions involved in conflicts, but NOT winners of precedence-resolved conflicts.
      // A decision that won every precedence conflict it's involved in should not be penalized for incoherence.
      const decisionRef = makeRef('decision', d.id);
      const isWinnerInAllConflicts = resolved && resolved.conflict_refs.length > 0 &&
        conflictReport.conflicts
          .filter(c => c.decision_a_ref === decisionRef || c.decision_b_ref === decisionRef)
          .every(c => {
            if (c.resolution.method !== 'precedence') return false; // non-precedence conflicts still get penalty
            return c.resolution.winning_decision_ref === decisionRef;
          });
      if (resolved && resolved.conflict_refs.length > 0 && !isWinnerInAllConflicts) {
        const ref = makeRef('decision', d.id);
        const before = d.confidence_score;
        const after = Math.max(5, Math.round(before * coherencePenalty));
        if (before !== after) {
          instrumentedAdjustments.push({
            layer: 'coherence',
            subject_type: 'decision',
            subject_ref: ref,
            adjustment_type: 'multiplier',
            value: after - before,
            before,
            after,
            reason: `Coherence score ${coherenceScore}/100. Penalty: ${coherencePenalty}x (applied to conflicting decisions only).`,
            capped: after === 5,
            cap_type: after === 5 ? 'floor' : null,
          });
        }
        return { ...d, confidence_score: after };
      }
      return d;
    });
  }

  // ─── Phase 29: Cross-layer penalty budget enforcement ───
  // Prevent combined penalties (suppression + profile + coherence) from exceeding
  // the budget limit. Each decision's confidence cannot drop below PENALTY_BUDGET_FLOOR
  // of its pre-penalty value.
  allDecisions = allDecisions.map(d => {
    const ref = makeRef('decision', d.id);
    const original = prePenaltyConfidence.get(ref);
    if (original === undefined || original === d.confidence_score) return d;

    const budgetFloor = Math.max(5, Math.round(original * PENALTY_BUDGET_FLOOR));
    if (d.confidence_score < budgetFloor) {
      instrumentedAdjustments.push({
        layer: 'penalty_budget',
        subject_type: 'decision',
        subject_ref: ref,
        adjustment_type: 'budget_cap',
        value: budgetFloor - d.confidence_score,
        before: d.confidence_score,
        after: budgetFloor,
        reason: `Cross-layer penalty budget: total reduction capped at ${Math.round((1 - PENALTY_BUDGET_FLOOR) * 100)}%. ` +
          `Original: ${original}, uncapped: ${d.confidence_score}, budget floor: ${budgetFloor}.`,
        capped: true,
        cap_type: 'budget',
      });
      return { ...d, confidence_score: budgetFloor };
    }
    return d;
  });

  // Apply penalty budget to risk evaluations as well
  allRiskEvals = allRiskEvals.map((r, i) => {
    const d = allDecisions[i];
    if (!d) return r;
    // Risk evals track the matching decision's confidence
    const ref = makeRef('decision', d.id);
    const original = prePenaltyConfidence.get(ref);
    if (original === undefined) return r;
    const budgetFloor = Math.max(5, Math.round(original * PENALTY_BUDGET_FLOOR));
    if (r.confidence_score < budgetFloor) {
      return { ...r, confidence_score: budgetFloor };
    }
    return r;
  });

  // ─── E7 fix: Remove actions from decisions whose confidence dropped below threshold ───
  // All penalties (suppression, profile, coherence, budget) are now applied.
  // Filter out actions from severely penalized decisions before intelligence engine.
  const MIN_CONFIDENCE_FOR_ACTIONS = 20;
  for (const [ref] of actionsByDecision) {
    const decision = allDecisions.find(d => makeRef('decision', d.id) === ref);
    if (decision && decision.confidence_score < MIN_CONFIDENCE_FOR_ACTIONS) {
      actionsByDecision.delete(ref);
    }
  }

  const intelligence = produceIntelligence({
    inferences: allInferences,
    decisions: allDecisions,
    actions_by_decision: actionsByDecision,
    translations,
  });

  // Phase 25: Rigorous opportunity generation with gates
  const opportunityResult = generateOpportunities(
    allDecisions, allInferences, valueCases, scoping, cycle_ref,
  );

  // ─── Phase 26+27: Change detection — always produce a snapshot ───
  let changeReport: CycleChangeReport | null = null;

  // Wave 7.11: Collect source_kinds from evidence for source expansion detection
  const evidenceSourceKinds = new Set<string>();
  for (const ev of evidence) {
    if (ev.source_kind) evidenceSourceKinds.add(ev.source_kind);
  }

  const cycleSnapshot: CycleSnapshot = {
    cycle_ref,
    decisions: allDecisions,
    signals: allSignals,
    source_kinds: [...evidenceSourceKinds],
  };
  if (input.previous_snapshot) {
    changeReport = detectChanges(input.previous_snapshot, cycleSnapshot);
  }

  // ─── Integration: Revenue recovery estimation ───
  let revenueRecovery: RevenueRecoveryResult | null = null;
  if (changeReport && (reconciledBusinessInputs?.monthly_revenue ?? 0) > 0 && dataProvenance) {
    // Resolved findings from change detection
    const resolvedFindings = changeReport.resolved_issues.map(ri => {
      // Find matching value case for impact range
      const vc = valueCases.find(v => v.inference_key === ri.decision_key);
      return {
        key: ri.decision_key,
        cycle_ref: ri.previous_cycle_ref,
        impact_range: vc
          ? { min: vc.estimated_impact.range.min, max: vc.estimated_impact.range.max }
          : { min: 0, max: 0 },
      };
    });

    if (resolvedFindings.length > 0 && input.previous_snapshot) {
      // Previous revenue is approximated from the previous cycle's business inputs
      // In a real implementation this would come from stored integration snapshots
      const previousRevenue = input.business_inputs?.monthly_revenue ?? null;
      revenueRecovery = computeRevenueRecovery(
        resolvedFindings,
        reconciledBusinessInputs!.monthly_revenue,
        previousRevenue,
        dataProvenance.monthly_revenue_source || 'unknown',
      );
    }
  }

  // ─── Phase 30B: Inject regression inference from change detection ───
  // Regressions are composite interpretations of cycle-to-cycle state,
  // injected as inferences so they flow canonically through impact/projections.
  // Wave 7.11: Filter out regressions caused by data source expansion (false regressions).
  if (changeReport && changeReport.regressions.length > 0) {
    const materialRegressions = changeReport.regressions.filter(
      r => (r.severity === 'notable' || r.severity === 'significant' || r.severity === 'critical')
        && r.reason !== 'data_source_expanded',
    );
    if (materialRegressions.length > 0) {
      const regressedKeys = materialRegressions.map(r => r.decision_key);
      const worstSeverity = materialRegressions.some(r => r.severity === 'critical' || r.severity === 'significant') ? 'high' : 'medium';
      const now = new Date();
      const regressionInference: Inference = {
        id: `inf_regression_${cycle_ref}`,
        inference_key: 'revenue_path_regressed',
        category: 'revenue_path' as any,
        scoping,
        cycle_ref,
        freshness: { observed_at: now, fresh_until: new Date(now.getTime() + 86400000), freshness_state: 'fresh' as any, staleness_reason: null },
        conclusion: 'revenue_path_regressed',
        conclusion_value: worstSeverity,
        severity_hint: worstSeverity,
        confidence: 75,
        signal_refs: [],
        evidence_refs: [],
        reasoning: `${materialRegressions.length} material regression(s) detected since last audit. Worsened decisions: ${regressedKeys.slice(0, 3).join(', ')}. This is a confirmed degradation of a previously better state.`,
        reasoning_slots: { count: materialRegressions.length },
        description: null,
        created_at: now,
        updated_at: now,
      };
      allInferences.push(regressionInference);
    }
  }

  // ─── Phase 27: Create versioned snapshot for persistence ───
  const versionedSnapshot = createVersionedSnapshot(
    cycle_ref,
    scoping.workspace_ref,
    scoping.environment_ref,
    allDecisions,
    allSignals,
  );

  // ─── Wave 3.11: Maturity stage detection ───
  const resolvedCount = changeReport ? changeReport.resolved_issues.length : 0;
  const hasIntegrations = evidence.some(
    e => e.evidence_type === EvidenceType.IntegrationSnapshot ||
         (e.evidence_type as string) === 'shopify_store_metrics',
  );
  const maturityStage = detectMaturityStage({
    evidence,
    pack_eligibility: packEligibility,
    cycle_count: input.previous_snapshot ? 2 : 1, // at least 2 if we have a previous snapshot
    resolved_count: resolvedCount,
    has_integrations: hasIntegrations,
  });

  yield "intelligence_layer"; // ── phase boundary

  // Reassemble pack results with possibly-adjusted decisions and risk evaluations
  const assembledResult: MultiPackResult = {
    graph_stats: graphStats,
    signals: allSignals,
    inferences: allInferences,
    evidence: input.evidence,
    scale_readiness: {
      decision: allDecisions[0],
      risk_evaluation: allRiskEvals[0],
      actions: scaleActions,
      workspace: scaleWorkspace,
    },
    revenue_integrity: {
      decision: allDecisions[1],
      risk_evaluation: allRiskEvals[1],
      actions: revenueActions,
      workspace: revenueWorkspace,
    },
    chargeback_resilience: {
      decision: allDecisions[2],
      risk_evaluation: allRiskEvals[2],
      actions: chargebackActions,
      workspace: chargebackWorkspace,
    },
    money_moment_exposure: {
      decision: allDecisions[3],
      risk_evaluation: allRiskEvals[3],
      actions: securityActions,
      workspace: securityWorkspace,
    },
    copy_alignment: {
      decision: allDecisions[4],
      risk_evaluation: allRiskEvals[4],
      actions: copyAlignmentActions,
      workspace: copyAlignmentWorkspace,
    },
    channel_integrity: {
      decision: allDecisions[5],
      risk_evaluation: allRiskEvals[5],
      actions: channelIntegrityActions,
      workspace: channelIntegrityWorkspace,
    },
    discoverability: {
      decision: allDecisions[6],
      risk_evaluation: allRiskEvals[6],
      actions: discoverabilityActions,
      workspace: discoverabilityWorkspace,
    },
    brand_integrity: {
      decision: allDecisions[7],
      risk_evaluation: allRiskEvals[7],
      actions: brandIntegrityActions,
      workspace: brandIntegrityWorkspace,
    },
    // Wave 8.1: Payment Health (index 8 when present, null when Stripe not connected)
    payment_health: paymentHealthPack ? {
      decision: allDecisions[8] || paymentHealthPack.decision,
      risk_evaluation: allRiskEvals[8] || paymentHealthPack.risk_evaluation,
      actions: paymentHealthPack.actions,
      workspace: paymentHealthPack.workspace,
    } : null,
    saas_growth_readiness: saasGrowthReadiness ? {
      decision: allDecisions[paymentHealthPack ? 9 : 8] || saasGrowthReadiness.decision,
      risk_evaluation: allRiskEvals[paymentHealthPack ? 9 : 8] || saasGrowthReadiness.risk_evaluation,
      actions: saasGrowthReadiness.actions,
      workspace: saasGrowthReadiness.workspace,
    } : null,
    intelligence,
    impact: {
      value_cases: valueCases,
      summary: impactSummary,
    },
    classification,
    pack_eligibility: packEligibility,
    conflict_report: conflictReport,
    opportunities: opportunityResult,
    evidence_quality: evidenceQuality,

    // Phase 26: Operationalized systemic layers
    truth_harmonization: truthHarmonization,
    truth_consistency: truthConsistency,
    quality_adjustments: qualityAdjustment,
    suppression_result: suppressionResult,
    suppression_governance: suppressionGovernance,
    change_report: changeReport,
    current_snapshot: versionedSnapshot,
    profile_freshness: profileFreshness,

    // Phase 27: Confidence audit and behavioral validation (computed post-assembly)
    confidence_audit: null,       // set below
    behavioral_validation: null,  // set below
    // Wave 3.11: Maturity stage
    maturity_stage: maturityStage,
    behavioral_packs: behavioralPacks,

    // Wave 3.4: Composite findings (computed post-assembly)
    composites: null,

    // Integration data layer
    commerce_context: commerceContext,
    data_provenance: dataProvenance,
    revenue_recovery: revenueRecovery,
  };

  // ─── Phase 29: Confidence audit — instrumented with real before/after values ───
  assembledResult.confidence_audit = buildConfidenceAudit(assembledResult, instrumentedAdjustments);

  // ─── Phase 27: Behavioral validation — edge case checks ───
  assembledResult.behavioral_validation = validateBehavior(assembledResult, assembledResult.confidence_audit);

  // ─── Wave 3.4: Composite findings — enrich from completed pipeline results ───
  const trustSurfaceScore = computeTrustSurfaceScore(allInferences);
  const blastRadius = detectBlastRadiusRegression(changeReport);

  // Build CompressibleFinding[] from value cases (available without circular dep on projections)
  const compressibleFindings: CompressibleFinding[] = valueCases.map(vc => ({
    inference_key: vc.inference_key,
    impact_range: { min: vc.estimated_impact.range.min, max: vc.estimated_impact.range.max },
  }));
  const opportunityCompression = compressOpportunities(compressibleFindings);

  // Wave 4.7: Cross-domain compound findings detection
  const compoundInputs = buildCompoundInputs(allInferences, valueCases, translations);

  // Wave 7.11 Bug B: Extract behavioral context from evidence for compound findings.
  // This upgrades compound findings like `ad_promise_reality_behavior` from 'heuristic'
  // to 'confirmed' confidence when behavioral data is available.
  let behavioralContext: { bounce_rate: number; avg_session_duration: number } | null = null;
  for (const e of evidence) {
    if (e.evidence_type !== EvidenceType.BehavioralSession) continue;
    const payload = e.payload as { type?: string; checkout_reached_rate?: number; avg_session_duration_ms?: number };
    if (payload.type === 'behavioral_cohort') continue; // use env-level payload
    behavioralContext = {
      bounce_rate: (1 - (payload.checkout_reached_rate || 0)) * 100,
      avg_session_duration: (payload.avg_session_duration_ms || 0) / 1000,
    };
    break;
  }

  const compoundFindings = detectCompoundFindings(
    compoundInputs, commerceContext, behavioralContext, translations?.locale,
  );

  assembledResult.composites = {
    trust_surface_score: trustSurfaceScore,
    blast_radius: blastRadius,
    opportunity_compression: opportunityCompression,
    compound_findings: compoundFindings,
  };

  return assembledResult;
}

/**
 * Sync drain of `recomputeAllGen`. Preserves the original synchronous
 * API for tests, the legacy MCP fallback, and any caller that runs
 * outside of a hot-path event loop. Behaviourally identical to the
 * pre-yieldable function — yields are no-ops in this drainer.
 */
export function recomputeAll(input: MultiPackInput): MultiPackResult {
  const gen = recomputeAllGen(input);
  while (true) {
    const step = gen.next();
    if (step.done) return step.value;
  }
}

/**
 * Async drain of `recomputeAllGen`. Awaits `setImmediate` between phase
 * yields so the event loop can serve other work (healthchecks, queue
 * polling, the heal cron, the second concurrent cycle slot) during a
 * long recompute. Used by the audit-runner; total wall time per cycle
 * is roughly unchanged but the worker process stays responsive.
 *
 * Emits an OpenTelemetry span per phase boundary. Each yield value
 * names the phase that just finished; we measure wall-clock duration
 * between yields and emit `recompute.<phase>` spans nested under the
 * caller's active span (so the parent cycle trace contains a clean
 * breakdown).
 *
 * Importing `@opentelemetry/api` is lazy + best-effort so the function
 * still works on machines where OTel isn't installed (e.g. tests).
 */
/**
 * Wave 22 Fase B — optional callback fired at every phase boundary.
 * Receives the yield value (phase name) + monotonic ms duration of
 * the PREVIOUS phase. Used by the audit-runner to persist phase
 * transitions on AuditCycle so the dashboard SSE stream can render
 * fine-grained progress. Errors inside onPhase are swallowed — the
 * engine must never crash because a side-channel logger failed.
 */
export type RecomputePhaseHandler = (
  phase: string,
  prevPhaseDurationMs: number,
) => void | Promise<void>;

export async function recomputeAllAsync(
  input: MultiPackInput,
  onPhase?: RecomputePhaseHandler,
): Promise<MultiPackResult> {
  // Best-effort tracer acquisition. When OTel isn't present (tests,
  // legacy environments), we get a no-op tracer and the rest of the
  // code path is unaffected.
  let tracer: { startSpan: (name: string, opts: { startTime: number }) => { end: (endTime: number) => void } } | null = null;
  try {
    const api = await import("@opentelemetry/api");
    const realTracer = api.trace.getTracer("vestigio.workspace.recompute");
    tracer = {
      startSpan(name, opts) {
        const s = realTracer.startSpan(name, { startTime: opts.startTime });
        return { end: (endTime: number) => s.end(endTime) };
      },
    };
  } catch {
    // OTel not available — spans become no-ops.
  }

  const gen = recomputeAllGen(input);
  let phaseStart = Date.now();
  while (true) {
    const step = gen.next();
    const now = Date.now();
    const phaseName = step.done ? "final_assembly" : step.value;
    const prevPhaseDurationMs = now - phaseStart;

    if (tracer) {
      // Phase name comes from the yield value (or "final_assembly" for
      // the implicit phase that runs after the last yield).
      tracer
        .startSpan(`recompute.${phaseName}`, { startTime: phaseStart })
        .end(now);
    }

    // Wave 22 Fase B — fire the phase callback BEFORE we hand control
    // back to the event loop, so the audit-runner can persist progress
    // on the AuditCycle row in lock-step with the engine. Errors are
    // swallowed: a failed UPDATE must NOT crash the cycle.
    if (onPhase) {
      try {
        await Promise.resolve(onPhase(phaseName, prevPhaseDurationMs));
      } catch (err) {
        console.error("[recompute] onPhase callback threw (ignored):", err);
      }
    }

    if (step.done) return step.value;

    phaseStart = now;
    // setImmediate (not queueMicrotask) so I/O callbacks get a turn.
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

function summarizeGraph(graph: ReturnType<typeof buildGraph>): GraphStats {
  let externalNodes = 0;
  let internalNodes = 0;
  const nodeTypes: Record<string, number> = {};
  const edgeTypes: Record<string, number> = {};

  for (const node of graph.nodes.values()) {
    if (node.is_external) externalNodes++;
    else internalNodes++;
    nodeTypes[node.node_type] = (nodeTypes[node.node_type] || 0) + 1;
  }

  for (const edge of graph.edges) {
    edgeTypes[edge.edge_type] = (edgeTypes[edge.edge_type] || 0) + 1;
  }

  return {
    total_nodes: graph.nodes.size,
    total_edges: graph.edges.length,
    external_nodes: externalNodes,
    internal_nodes: internalNodes,
    node_types: nodeTypes,
    edge_types: edgeTypes,
  };
}
