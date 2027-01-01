import { IntlMessageFormat } from 'intl-messageformat';
import type { ReasoningPart, ReasoningSlots } from '../domain';
import type { EngineTranslations } from './types';

// ──────────────────────────────────────────────
// The explanation under a problem's title.
//
// A pack writes `reasoning` in one language, at the moment it runs. The
// person reading may use another, and may change it later. So the pack
// also stores what varied (`reasoning_slots`) and the sentence lives in
// the dictionary, one per language, in ICU format.
//
// The rule that matters here: a sentence is either complete or not shown.
// Anything missing (no text for the key, a number the old cycle never
// stored, an unknown part) returns null and the caller keeps the text
// that was stored with the finding. A raw "{count}" never leaves here.
// ──────────────────────────────────────────────

/** Keys built at run time share one text, stored under `<family>_*`. */
function templateFor(
  key: string,
  templates: Record<string, string> | undefined,
): string | null {
  if (!templates) return null;
  if (templates[key]) return templates[key];
  for (let cut = key.lastIndexOf('_'); cut > 0; cut = key.lastIndexOf('_', cut - 1)) {
    const family = templates[`${key.slice(0, cut)}_*`];
    if (family) return family;
  }
  return null;
}

const compiled = new Map<string, IntlMessageFormat>();

function format(
  template: string,
  locale: string,
  values: Record<string, string | number>,
): string | null {
  try {
    const id = `${locale}\n${template}`;
    let message = compiled.get(id);
    if (!message) {
      message = new IntlMessageFormat(template, locale, undefined, { ignoreTag: true });
      compiled.set(id, message);
    }
    return String(message.format(values));
  } catch {
    // A value the template needs is not there.
    return null;
  }
}

/** "the checkout leaves your domain; 3 forms do not work" */
function joinParts(
  parts: ReasoningPart[],
  translations: EngineTranslations | undefined,
  locale: string,
): string | null {
  const texts: string[] = [];
  for (const { part, n } of parts) {
    const template = translations?.reasoning_parts?.[part];
    const text = template && format(template, locale, n === undefined ? {} : { n });
    if (!text) return null;
    if (!texts.includes(text)) texts.push(text);
  }
  return texts.join('; ');
}

export function renderReasoning(
  inferenceKey: string,
  slots: ReasoningSlots | null | undefined,
  translations?: EngineTranslations,
): string | null {
  const template = templateFor(inferenceKey, translations?.reasoning_templates);
  if (!template) return null;
  const locale = translations?.locale ?? 'en';

  const values: Record<string, string | number> = {};
  for (const [name, value] of Object.entries(slots ?? {})) {
    if (typeof value === 'number') {
      values[name] = value;
      continue;
    }
    const text = Array.isArray(value) ? joinParts(value, translations, locale) : value;
    // Left out on purpose: a template that needs it will refuse to build.
    if (text === null) continue;
    values[name] = text;
    values[`has_${name}`] = text ? 'yes' : 'no';
  }
  return format(template, locale, values);
}
