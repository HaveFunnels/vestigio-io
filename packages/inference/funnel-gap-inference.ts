// ──────────────────────────────────────────────
// Funnel Gap Inference — Detects missing/weak connections between funnel stages
//
// Uses the classified page inventory + surface relations to identify:
//   1. Missing stages — business model expects a stage that has no pages
//   2. Broken paths — stage X exists but has no CTA-weight link to stage X+1
//   3. Weak connections — link exists but is nav/footer only (weight < 0.3)
//   4. Dead-end commercial pages — commercial page with no outbound CTA to next stage
//
// ── What a missing link proves ───────────────
//
// Only that there is no link. A product page sells through an "add to
// cart" button, a cart through a form, a checkout through a payment
// provider on another host; none of those is an <a> we can follow. Read
// as "no way forward", they told two stores that 31 of their product
// pages were dead ends while people were buying on them.
//
// So the verdict needs all of this, and anything less is silence:
//   - the page moves people on by LINK (home, landing, blog, pricing…),
//     not by action (product, cart, checkout, signup…)
//   - its links were read in this cycle
//   - it has no button, form or link to another site, any of which may
//     be the next step
//   - the cycle read the whole site
// ──────────────────────────────────────────────

import type { Inference, Signal, Scoping } from '../domain';
import { modelFitsPages, type FunnelStageDefinition } from '../classification/funnel-resolver';
import type { AbsenceOutcome } from '../projections/lifecycle';

// ── Types ──

interface GapPage {
  url: string;
  path: string;
  classifiedPageType: string;
  title: string | null;
  /** The address answers today. A page that is gone has no next step to
   *  judge, and one that failed to load is not a missing stage. */
  live: boolean;
}

export interface FunnelGapInput {
  /** Classified pages with their types and URLs */
  pages: GapPage[];
  /** Links seen in THIS cycle, with edge score metadata */
  relations: Array<{
    sourceUrl: string;
    targetUrl: string;
    linkWeight: number;
    linkIntent: string;
  }>;
  /** Pages read in this cycle that offer a next step we cannot follow:
   *  a button, a form that is not a search, a link to another site. */
  pagesWithOtherExits: Iterable<string>;
  /** The cycle read the whole site (cold/full). */
  comprehensive: boolean;
  /** Resolved funnel model stages */
  stages: FunnelStageDefinition[];
  /** Business model type */
  modelType: string;
  /** Evidence for signal construction */
  scoping: Scoping;
  cycleRef: string;
}

export interface FunnelGapResult {
  signals: Signal[];
  inferences: Inference[];
  /** What it means that a funnel problem from the last cycle is not in
   *  this one. Undefined for problems of other detectors. */
  outcomeFor: (prior: { inference_key: string; reasoning_slots?: unknown }) => AbsenceOutcome | undefined;
}

// ── What each page type can prove ──

/** People leave these pages by following a link. */
const LINK_LED = new Set(['homepage', 'landing', 'blog', 'features', 'about', 'pricing']);

/** Reached by acting, not by browsing: the crawler may simply not get there. */
const NOT_ALWAYS_REACHABLE = new Set([
  'cart', 'checkout', 'signup', 'account', 'thank_you', 'onboarding',
]);

const FUNNEL_GAP_KEY = /^funnel_(missing_stage_|broken_path_|weak_connection_|dead_end_page$)/;
const PATHS_SHOWN = 3;

// ── Core Logic ──

/** The detector had nothing to say, or could not run: what it said before stands. */
export function funnelGapNotRun(): FunnelGapResult {
  return {
    signals: [],
    inferences: [],
    outcomeFor: (prior) => (FUNNEL_GAP_KEY.test(prior.inference_key) ? 'unseen' : undefined),
  };
}

export function computeFunnelGapInferences(input: FunnelGapInput): FunnelGapResult {
  const signals: Signal[] = [];
  const inferences: Inference[] = [];
  const stages = [...input.stages].sort((a, b) => a.order - b.order);

  // Problems we looked for, with full proof, and did not find.
  const cleared = new Set<string>();
  // Problems that could be judged, just not by a partial reading.
  const judgeable = new Set<string>();

  const outcomeFor: FunnelGapResult['outcomeFor'] = (prior) => {
    const key = prior.inference_key;
    if (!FUNNEL_GAP_KEY.test(key)) return undefined;
    // Written by the version that read a missing link as a dead end.
    if (key === 'funnel_dead_end_page' && !prior.reasoning_slots) return 'withdrawn';
    if (cleared.has(key)) return 'cleared';
    return !input.comprehensive && judgeable.has(key) ? 'unseen' : 'withdrawn';
  };

  if (stages.length < 2 || input.pages.length === 0) return { signals, inferences, outcomeFor };

  // Build lookup: which pages exist per stage
  const livePages = new Map<string, GapPage[]>();
  const allPages = new Map<string, GapPage[]>();
  for (const page of input.pages) {
    // page belongs to first matching stage
    const stage = stages.find((s) => s.pageTypes.includes(page.classifiedPageType as any));
    if (!stage) continue;
    push(allPages, stage.key, page);
    if (page.live) push(livePages, stage.key, page);
  }

  const linksFrom = new Map<string, Map<string, number>>(); // source → target → best weight
  for (const rel of input.relations) {
    const source = addressOf(rel.sourceUrl);
    const target = addressOf(rel.targetUrl);
    const targets = linksFrom.get(source) ?? new Map<string, number>();
    targets.set(target, Math.max(targets.get(target) ?? 0, rel.linkWeight));
    linksFrom.set(source, targets);
  }
  const otherExits = new Set([...input.pagesWithOtherExits].map(addressOf));

  /** Best link from the page to any of the targets: null when there is none. */
  const bestLink = (page: GapPage, targets: GapPage[]): number | null => {
    const links = linksFrom.get(addressOf(page.url));
    if (!links) return null;
    const weights = targets
      .map((t) => links.get(addressOf(t.url)))
      .filter((w): w is number => w !== undefined);
    return weights.length > 0 ? Math.max(...weights) : null;
  };
  /** The page was read, and links are the only way out of it. */
  const linksTellAll = (page: GapPage): boolean => {
    const address = addressOf(page.url);
    return linksFrom.has(address) && !otherExits.has(address);
  };

  const emit = (args: {
    id: string;
    key: string;
    conclusion: string;
    severity: 'critical' | 'high' | 'medium';
    confidence: number;
    payload: Record<string, unknown>;
    scoping?: Scoping;
    reasoning: string;
    slots?: Record<string, string | number>;
  }): void => {
    const scoping = args.scoping ?? input.scoping;
    signals.push({
      id: `funnel_gap_${args.id}`,
      signal_type: 'funnel_gap',
      source: 'classification',
      payload: args.payload,
      scoping,
      cycle_ref: input.cycleRef,
      confidence: args.confidence,
    } as any);
    inferences.push({
      id: `inf_funnel_gap_${args.id}`,
      inference_key: args.key,
      category: 'funnel_integrity',
      scoping,
      cycle_ref: input.cycleRef,
      freshness: { state: 'fresh', age_seconds: 0 },
      conclusion: args.conclusion,
      conclusion_value: 'true',
      severity_hint: args.severity,
      confidence: args.confidence,
      signal_refs: [`signal:funnel_gap_${args.id}`],
      reasoning: args.reasoning,
      ...(args.slots ? { reasoning_slots: args.slots } : {}),
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    } as any);
  };

  // 1. Missing stage detection
  const pageTypes = new Set(input.pages.map((p) => p.classifiedPageType));
  const modelFits = modelFitsPages(input.modelType, pageTypes as any);
  for (const stage of stages) {
    if (!modelFits || stage.pageTypes.some((t) => NOT_ALWAYS_REACHABLE.has(t))) continue;
    const key = `funnel_missing_stage_${stage.key}`;
    judgeable.add(key);
    if (!input.comprehensive) continue;
    if (livePages.has(stage.key)) {
      cleared.add(key);
    } else if (!allPages.has(stage.key)) {
      emit({
        id: `missing_stage_${stage.key}`,
        key,
        conclusion: 'funnel_stage_missing',
        severity: 'high',
        confidence: 75,
        payload: { gapType: 'missing_stage', stageKey: stage.key, stageLabel: stage.label, modelType: input.modelType },
        reasoning: `The ${input.modelType} funnel expects a "${stage.label}" stage, but no pages were classified as ${stage.pageTypes.join('/')}. Visitors cannot progress through this stage.`,
      });
    }
  }

  // 2. Broken/weak path detection (between consecutive stages)
  for (let i = 0; i < stages.length - 1; i++) {
    const from = stages[i];
    const to = stages[i + 1];
    const sources = livePages.get(from.key) ?? [];
    const targets = livePages.get(to.key) ?? [];
    if (sources.length === 0 || targets.length === 0) continue; // already caught by missing stage
    if (!sources.every((p) => LINK_LED.has(p.classifiedPageType))) continue;

    const pair = `${from.key}_to_${to.key}`;
    const keys = { broken: `funnel_broken_path_${pair}`, weak: `funnel_weak_connection_${pair}` };
    judgeable.add(keys.broken).add(keys.weak);
    if (!input.comprehensive) continue;

    const best = Math.max(-1, ...sources.map((p) => bestLink(p, targets) ?? -1));
    if (best >= CTA_WEIGHT) {
      cleared.add(keys.broken).add(keys.weak);
      continue;
    }
    if (best >= 0) cleared.add(keys.broken);
    if (!sources.every(linksTellAll)) continue;

    const weak = best >= 0;
    const gapType = weak ? 'weak_connection' : 'broken_path';
    emit({
      id: `${gapType}_${pair}`,
      key: weak ? keys.weak : keys.broken,
      conclusion: `funnel_path_${gapType}`,
      severity: weak ? 'medium' : 'critical',
      confidence: 80,
      payload: {
        gapType,
        fromStage: from.key,
        toStage: to.key,
        fromLabel: from.label,
        toLabel: to.label,
        modelType: input.modelType,
      },
      reasoning: weak
        ? `The "${from.label}" stage links to "${to.label}" only via navigation/footer links (no CTA). Visitors must actively search for the next step instead of being guided there.`
        : `The "${from.label}" stage has NO link to the "${to.label}" stage. Visitors cannot progress from ${from.label} to ${to.label} without manually navigating.`,
    });
  }

  // 3. Dead-end commercial pages (pages with no outbound CTA to any later
  // stage). One problem with the list of pages in it, never one per page:
  // the fix is the same, and so is the money at stake.
  const deadEnds: GapPage[] = []; // shallowest stage first
  let judged = 0;
  let linkLedPages = 0;
  for (let i = 0; i < stages.length - 1; i++) {
    const later = stages.slice(i + 1).flatMap((s) => livePages.get(s.key) ?? []);
    if (later.length === 0) continue;
    for (const page of livePages.get(stages[i].key) ?? []) {
      if (!LINK_LED.has(page.classifiedPageType)) continue;
      linkLedPages++;
      if ((bestLink(page, later) ?? 0) >= CTA_WEIGHT) judged++;
      else if (linksTellAll(page)) {
        judged++;
        deadEnds.push(page);
      }
    }
  }
  if (linkLedPages > 0) judgeable.add('funnel_dead_end_page');
  if (input.comprehensive && deadEnds.length > 0) {
    const closestToPurchase = [...deadEnds].reverse();
    const pages = closestToPurchase.slice(0, PATHS_SHOWN).map((p) => p.path).join(', ');
    emit({
      id: 'dead_end',
      key: 'funnel_dead_end_page',
      conclusion: 'funnel_dead_end',
      severity: 'medium',
      confidence: 70,
      payload: { gapType: 'dead_end', pagePaths: closestToPurchase.map((p) => p.path) },
      scoping: { ...input.scoping, path_scope: closestToPurchase[0].path },
      reasoning: `${deadEnds.length} page(s) have no link, button or form leading to a later funnel stage: ${pages}.`,
      slots: { count: deadEnds.length, pages },
    });
  } else if (input.comprehensive && linkLedPages > 0 && judged === linkLedPages) {
    cleared.add('funnel_dead_end_page');
  }

  return { signals, inferences, outcomeFor };
}

/** Links below this weight are menu or footer, not an invitation to go on. */
const CTA_WEIGHT = 0.3;

function push<T>(map: Map<string, T[]>, key: string, value: T): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/** Same page, however it was written: no query, hash or trailing slash. */
function addressOf(url: string): string {
  try {
    const u = new URL(url);
    return `${u.host.replace(/^www\./, '')}${u.pathname.replace(/\/+$/, '')}`.toLowerCase();
  } catch {
    return url.replace(/[?#].*$/, '').replace(/\/+$/, '').toLowerCase();
  }
}

// ── Reading a cycle's evidence ──

/** Pages of this cycle with a next step that is not a link we can follow. */
export function pagesWithOtherExits(
  evidence: Array<{ evidence_type: string; payload: unknown }>,
): Set<string> {
  const out = new Set<string>();
  for (const e of evidence) {
    const p = (typeof e.payload === 'string' ? safeParse(e.payload) : e.payload) as Record<string, any> | null;
    if (!p) continue;
    if (e.evidence_type === 'copy_elements' && p.url && p.cta_texts?.length > 0) out.add(p.url);
    if (e.evidence_type === 'page_content' && p.url && p.external_link_count > 0) out.add(p.url);
    if (e.evidence_type === 'form' && p.page_url && !isSearchForm(p)) out.add(p.page_url);
  }
  return out;
}

function isSearchForm(form: Record<string, any>): boolean {
  const fields: string[] = Array.isArray(form.field_names) ? form.field_names : [];
  return /search|busca|buscar|suche/i.test(form.action ?? '') || fields.some((f) => /^(q|s|search|query)$/i.test(f));
}

function safeParse(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
