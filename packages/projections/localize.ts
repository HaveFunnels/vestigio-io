import { IMPACT_BASELINES } from '../impact/baselines';
import {
  INFERENCE_TITLES,
  POSITIVE_CHECKS,
  resolveDynamicText,
  resolveParameterizedTitle,
  translatedRemediation,
} from './engine';
import { INFERENCE_TO_ROOT_CAUSE } from '../intelligence/root-causes';
import { renderReasoning } from './reasoning-text';
import { lookupRemediation } from './remediation-catalog';
import type { EngineTranslations, FindingProjection } from './types';

// ──────────────────────────────────────────────
// Stored findings, in the language of whoever is reading.
//
// A cycle writes its texts in the account's language on the day it runs.
// People change language, and a cycle can be a week old, so the screen
// writes them again from the codes that never change. Each text falls
// back to the stored one on its own: a mixed finding is better than a
// missing sentence, and the next cycle settles it.
// ──────────────────────────────────────────────

/** The Portuguese of the fix steps lives in the code, not in the dictionary. */
function fixFor(key: string, tr: EngineTranslations) {
  return translatedRemediation(key, tr) ?? (tr.locale === 'pt-BR' ? lookupRemediation(key) : undefined);
}

/** Two titles carry a value of their own; the same value is a slot. */
function titleWithValue(f: FindingProjection, title: string, tr: EngineTranslations): string {
  const slots = f.reasoning_slots;
  const value =
    f.inference_key === 'sensitive_input_abandonment' && slots?.field
      ? `:${slots.field}`
      : f.inference_key === 'surface_oscillation_before_dropoff' && slots?.surface_a && slots.surface_b
        ? `:${slots.surface_a}:${slots.surface_b}`
        : null;
  return value ? resolveParameterizedTitle(f.inference_key, value, title, tr) : title;
}

function localizeFinding(f: FindingProjection, tr: EngineTranslations): FindingProjection {
  const key = f.inference_key;
  const english = tr.locale === 'en';

  const check = POSITIVE_CHECKS.find((c) => c.key === key);
  if (check && f.polarity === 'positive') {
    const text = english ? check : tr.positive_checks?.[key];
    if (!text) return f;
    return {
      ...f,
      title: text.title,
      cause: text.title,
      effect: text.description,
      reasoning: text.description,
      verification_notes:
        fixFor(key, tr)?.verification_notes ?? f.verification_notes,
    };
  }

  // The English of these three lives in the code, not in the dictionary.
  const title = english ? INFERENCE_TITLES[key] : tr.inference_titles?.[key];
  const cause = english ? IMPACT_BASELINES[key]?.cause : tr.inference_causes?.[key];
  const effect = english ? IMPACT_BASELINES[key]?.effect : tr.inference_effects?.[key];
  const fix = fixFor(key, tr);
  const rootCause = f.root_cause_key ?? (f.root_cause ? INFERENCE_TO_ROOT_CAUSE[key]?.root_cause_key : undefined);
  return {
    ...f,
    title: titleWithValue(f, title ?? resolveDynamicText(key, 'dynamic_titles', tr) ?? cause ?? f.title, tr),
    cause: cause ?? resolveDynamicText(key, 'dynamic_causes', tr) ?? f.cause,
    effect: effect ?? resolveDynamicText(key, 'dynamic_effects', tr) ?? f.effect,
    root_cause: (rootCause && tr.root_cause_titles?.[rootCause]) || f.root_cause,
    reasoning:
      renderReasoning(key, f.reasoning_slots, tr) ??
      resolveDynamicText(key, 'dynamic_reasoning', tr) ??
      f.reasoning,
    remediation_steps: f.remediation_steps && (fix?.remediation_steps ?? f.remediation_steps),
    verification_notes: f.verification_notes && (fix?.verification_notes ?? f.verification_notes),
    workspace_refs: f.workspace_refs?.map((w) => ({ ...w, name: tr.workspace_names?.[w.type] ?? w.name })),
  };
}

export function localizeFindings(
  findings: FindingProjection[],
  translations: EngineTranslations | undefined,
): FindingProjection[] {
  if (!translations) return findings;
  return findings.map((f) => localizeFinding(f, translations));
}
