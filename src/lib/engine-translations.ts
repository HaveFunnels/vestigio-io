import { SUPPORTED_LOCALES } from "@/i18n/supported-locales";
import { resolveCurrentLocale } from "@/i18n/resolve-locale";
import { integrations } from "../../integrations.config";
import type { EngineTranslations } from "../../packages/projections/types";

/**
 * Loads engine translations for an explicit locale string. Use this from
 * worker / background contexts where there's no request cookie to read.
 *
 * Why this exists: the audit-runner persists Finding rows with the title
 * and description text already resolved to a single language. If the
 * worker can't see the org owner's locale it falls back to English and
 * that English text gets written to the database — defeating i18n
 * everywhere downstream. Pass the owner's `User.locale` here so the
 * findings land in the right language at write-time.
 */
export function loadEngineTranslationsForLocale(locale: string | null | undefined): EngineTranslations | undefined {
  if (!integrations.isI18nEnabled) return undefined;
  // No locale means English, as everywhere else in the product.
  const wanted = locale || "en";
  if (!SUPPORTED_LOCALES.includes(wanted)) return undefined;

  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const path = require("node:path");
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require("node:fs");
    const filePath = path.join(process.cwd(), "dictionary", `${wanted}.json`);
    const raw = fs.readFileSync(filePath, "utf-8");
    const dict = JSON.parse(raw);
    const engine = dict.engine as EngineTranslations | undefined;
    if (!engine) return undefined;
    // The engine's own literals are the English text, except for the fix
    // steps: REMEDIATION_CATALOG is written in Portuguese. English accounts
    // take those from the dictionary and everything else from the code.
    if (wanted === "en") {
      return { remediation: engine.remediation, locale: "en" } as EngineTranslations;
    }
    engine.locale = wanted;
    return engine;
  } catch {
    return undefined;
  }
}

/**
 * Loads the engine translations for the current request locale.
 *
 * Priority chain (handled by resolveCurrentLocale):
 *   1. Authenticated user's DB locale (User.locale via JWT) — wins so a
 *      stale cookie can't force English on a pt-BR profile.
 *   2. Locale cookie — covers anonymous visitors.
 *   3. Default "en".
 *
 * Returns undefined if i18n is disabled. For English it carries only the fix
 * steps (every other engine text already defaults to an English literal).
 */
export async function loadEngineTranslations(): Promise<EngineTranslations | undefined> {
  if (!integrations.isI18nEnabled) return undefined;
  const locale = await resolveCurrentLocale();
  return loadEngineTranslationsForLocale(locale);
}
