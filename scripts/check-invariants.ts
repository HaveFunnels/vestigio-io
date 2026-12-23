#!/usr/bin/env tsx
/**
 * check-invariants — guard against regressions that lint + typecheck miss.
 *
 * Each invariant is small, fast, and self-contained. Failures exit
 * non-zero with a clear diagnostic. Wire into `npm test` or `test-build`
 * so the next dev can't accidentally undo the constraints documented
 * in the Wave 20.6 post-mortem.
 */

import * as fs from "fs";
import * as path from "path";

const ROOT = path.resolve(__dirname, "..");

interface Invariant {
  name: string;
  check: () => string | null; // null = OK, string = failure reason
}

function walkDir(dir: string, predicate: (filePath: string) => boolean, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === ".next" || entry.name === "dist") continue;
      walkDir(full, predicate, out);
    } else if (predicate(full)) {
      out.push(full);
    }
  }
  return out;
}

const INVARIANTS: Invariant[] = [
  {
    name: "production audits run on the worker, never in the web server",
    check: () => {
      // On 2026-06-19 a log cleanup deleted the initRedis() call and
      // left its import. The web process then had no Redis for six
      // months, so every scheduled audit ran inside it, and on
      // 2026-12-22 those audits began freezing the site hourly.
      const boot = fs.readFileSync(path.join(ROOT, "src", "instrumentation-node.ts"), "utf8");
      if (!/await initRedis\(\)/.test(boot)) {
        return "src/instrumentation-node.ts imports initRedis but never awaits it";
      }
      // Any file that can start an audit after a failed enqueue has to
      // ask the policy first.
      const offenders = [path.join(ROOT, "src"), path.join(ROOT, "apps")]
        .flatMap((r) => walkDir(r, (f) => /\.tsx?$/.test(f) && !f.includes(".test.")))
        .filter((f) => {
          const src = fs.readFileSync(f, "utf8");
          return /enqueueAuditCycle\(/.test(src) && /runAuditCycle\(/.test(src) && !/inProcessFallbackAllowed\(\)/.test(src);
        })
        .map((f) => path.relative(ROOT, f));
      return offenders.length > 0
        ? `in-process audit fallback without inProcessFallbackAllowed(): ${offenders.join(", ")}`
        : null;
    },
  },
  {
    name: "no em-dash or interpunct in customer-visible prose",
    check: () => {
      // House style, stated more than once: no em-dashes. The LLM
      // prompts already forbid them ("travessão é tic de LLM"), so
      // generated prose was clean while HARDCODED strings kept
      // shipping them — "Seu funil, medido — sessões que chegaram em
      // cada etapa" is the one the founder quoted back.
      //
      // The interpunct is here for the same reason, stated the same
      // way: "parece gerado por IA". The plan used it 77 times, so
      // every metadata row read like one generated string. Separation
      // is now a hairline rule (components/strategy/Sep.tsx) and
      // joins are ordinary punctuation.
      //
      // Scoped to prose. A lone "—" is the conventional "no value"
      // glyph in a data cell, not punctuation, and the prompt rules
      // have to name the character in order to forbid it.
      const roots = [
        path.join(ROOT, "src", "components", "strategy"),
        path.join(ROOT, "src", "components", "console"),
        path.join(ROOT, "packages", "strategy-plan", "sections"),
        // src/app/app is where the pages themselves live, and it was
        // missing. Caught by writing "celular 71% . computador 92%"
        // into the new traffic page and having the invariant pass: the
        // rule covered the components a page composes and not the page.
        path.join(ROOT, "src", "app", "app"),
      ];
      const offenders: string[] = [];
      for (const root of roots) {
        for (const f of walkDir(root, (x) => /\.(ts|tsx)$/.test(x) && !/\.test\./.test(x))) {
          const rel = path.relative(ROOT, f);
          // mock-data is fixtures, never rendered to a customer.
          if (/mock-data/.test(rel)) continue;
          // /app/admin is the internal ops console. The rule is about
          // prose a CUSTOMER reads, and widening to it turned up 40-odd
          // hits in tooling nobody outside the company opens. Scoping
          // it out keeps the rule meaningful instead of noisy.
          if (/src\/app\/app\/admin\//.test(rel)) continue;
          const lines = fs.readFileSync(f, "utf8").split("\n");
          // Block-comment state, tracked across lines. Checking only
          // whether a line STARTS with a marker misses the
          // continuation lines of a /* ... */ or {/* ... */} block,
          // which is most of this codebase's commentary and produced
          // 50 false positives on the first run.
          let inBlock = false;
          lines.forEach((line, i) => {
            const opens = line.includes("/*");
            const closes = line.includes("*/");
            const wasInBlock = inBlock;
            if (opens && !closes) inBlock = true;
            else if (closes) inBlock = false;
            if (wasInBlock || opens) return;

            if (!line.includes("\u2014") && !line.includes("\u00b7")) return;
            // Strip a trailing line comment before judging: an em-dash
            // in "// 112 — a shorter, calmer funnel" is commentary,
            // not copy.
            const code = line.split("//")[0];
            if (!code.includes("\u2014") && !code.includes("\u00b7")) return;
            const t = code.trim();
            if (t.startsWith("*")) return;
            // A line that is nothing but the glyph is the "no value"
            // placeholder, rendered in a data cell.
            if (t === "\u2014" || t === "{\"\u2014\"}") return;
            // Tailwind arbitrary values legitimately contain the
            // interpunct inside bracket syntax, e.g. bg-red-500/[0.06].
            const stripped = code.replace(/\[[^\]]*\]/g, "");
            if (!stripped.includes("\u2014") && !stripped.includes("\u00b7")) return;
            // The prompt rules that forbid the character by naming it.
            if (/PROIBIDO|TRAVESS|forbidden/i.test(t)) return;
            // A lone glyph standing in for "no value".
            if (/["'\`>]\s*\u2014\s*["'\`<]/.test(t)) return;
            // The same allowance for the interpunct, plus the JSX form
            // `>` glyph `<`. Both are STRUCTURE: a divider between two
            // data cells, not punctuation inside a sentence. The plan
            // replaced those with components/strategy/Sep.tsx, and the
            // rule should name what it is actually against, which is
            // prose that reads as machine-written.
            if (/["'\`>]\s*\u00b7\s*["'\`<]/.test(t)) return;
            // A browser tab title. "Plano de Outubro . Vestigio" is the
            // conventional separator for a <title>, not a sentence.
            if (/document\.title\s*=/.test(t)) return;
            offenders.push(`${rel}:${i + 1}  ${t.slice(0, 90)}`);
          });
        }
      }
      // The pt-BR dictionary is customer-visible prose too, and until
      // now nothing checked it: this invariant walked .ts/.tsx only.
      // Ten engine reasoning_templates carried an em-dash, which is
      // the text the plan prints as a finding's reasoning. They
      // survived every pass of this rule because the rule could not
      // see them.
      //
      // Covers `engine` (the prose the plan prints: finding titles,
      // effects, actions, root-cause descriptions, reasoning
      // templates) and `console` (the dashboard's own copy). 286 + 114
      // strings carried the glyph and none were ever checked, because
      // this invariant walked .ts/.tsx only and the copy that reaches
      // the customer lives in JSON.
      //
      // Still excluded: `homepage` and `lp`, where the interpunct is a
      // typographic separator in attribution and metadata lines
      // ("Vestigio . analise do ciclo", "R$ 99/mes . Garantia 4x")
      // rather than punctuation in prose. Those are a design decision,
      // not a copy defect.
      const dictPath = path.join(ROOT, "dictionary", "pt-BR.json");
      if (fs.existsSync(dictPath)) {
        const walkJson = (node: unknown, at: string) => {
          if (typeof node === "string") {
            if (node.trim() === "\u2014") return;
            if (node.includes("\u2014") || node.includes("\u00b7")) {
              offenders.push(`dictionary/pt-BR.json ${at}  ${node.slice(0, 80)}`);
            }
          } else if (Array.isArray(node)) {
            node.forEach((v, i) => walkJson(v, `${at}[${i}]`));
          } else if (node && typeof node === "object") {
            for (const [k, v] of Object.entries(node)) {
              walkJson(v, at ? `${at}.${k}` : k);
            }
          }
        };
        const dict = JSON.parse(fs.readFileSync(dictPath, "utf8"));
        walkJson(dict?.engine ?? {}, "engine");
        walkJson(dict?.console ?? {}, "console");
      }
      if (offenders.length === 0) return null;
      return (
        `${offenders.length} em-dash/interpunct in customer-visible prose:\n  ` +
        offenders.slice(0, 15).join("\n  ")
      );
    },
  },
  {
    name: "reasoning templates never splice an untranslated slot value",
    check: () => {
      // `severity` arrives from the packs as 'high' / 'medium' /
      // 'critical'. 25 of the 38 reasoning templates interpolate it,
      // so a fully translated Portuguese template still rendered
      // "Severidade do vazamento de receita: high." The fix is a
      // value lookup (engine.reasoning_slot_values), and this keeps it
      // complete: any slot a template interpolates whose values are
      // known English tokens must have a translation for each one.
      const SEVERITY_TOKENS = ["critical", "high", "medium", "low", "none", "info"];
      const offenders: string[] = [];
      for (const loc of ["pt-BR", "es", "de"]) {
        const f = path.join(ROOT, "dictionary", `${loc}.json`);
        if (!fs.existsSync(f)) continue;
        const engine = JSON.parse(fs.readFileSync(f, "utf8")).engine ?? {};
        const templates: Record<string, string> = engine.reasoning_templates ?? {};
        const usesSeverity = Object.entries(templates).filter(([, v]) =>
          v.includes("{severity}"),
        );
        if (usesSeverity.length === 0) continue;
        const mapped: Record<string, string> =
          engine.reasoning_slot_values?.severity ?? {};
        const missing = SEVERITY_TOKENS.filter((t) => !mapped[t]);
        if (missing.length > 0) {
          offenders.push(
            `${loc}: ${usesSeverity.length} template(s) interpolate {severity} but ` +
              `reasoning_slot_values.severity lacks ${missing.join(", ")}`,
          );
        }
      }
      if (offenders.length === 0) return null;
      return (
        `untranslated slot values would reach the customer:\n  ` +
        offenders.join("\n  ") +
        `\n  Add the missing words under engine.reasoning_slot_values in each dictionary.`
      );
    },
  },
  {
    name: "every reasoning template interpolates a slot the pack emits",
    check: () => {
      // I shipped "principalmente entre {pairLabel}" to a paying
      // customer. The pack emits reasoning_slots: { severity, pair,
      // count }, so the slot is named `pair`; {pairLabel} matched
      // nothing and the literal brace text went into the document.
      // Three independent reviewers of that plan caught it, including
      // the least technical one.
      //
      // resolveReasoning substitutes only the keys present in
      // reasoning_slots, so any other placeholder survives into the
      // rendered prose. That makes a name mismatch invisible in code
      // review and visible to the customer, which is the wrong way
      // round.
      const packsDir = path.join(ROOT, "packages/inference/packs");
      const emitted = new Map<string, Set<string>>();
      for (const file of fs.readdirSync(packsDir)) {
        if (!file.endsWith(".ts") || file.includes(".test.")) continue;
        const src = fs.readFileSync(path.join(packsDir, file), "utf8");
        // Each createInference carries both the key and its slots.
        for (const m of src.matchAll(
          /inference_key:\s*'([a-z0-9_]+)'([\s\S]{0,4000}?)reasoning_slots:\s*\{([^}]*)\}/g,
        )) {
          const key = m[1];
          // Slot names are the object's own keys, before any colon.
          const names = [...m[3].matchAll(/([a-zA-Z_][a-zA-Z0-9_]*)\s*:/g)].map((x) => x[1]);
          const bare = [...m[3].matchAll(/(?:^|,)\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*(?=,|$)/g)].map(
            (x) => x[1],
          );
          const set = emitted.get(key) ?? new Set<string>();
          for (const n of [...names, ...bare]) set.add(n);
          emitted.set(key, set);
        }
      }
      if (emitted.size === 0) {
        return "could not parse any reasoning_slots out of packages/inference/packs";
      }

      const offenders: string[] = [];
      for (const loc of ["pt-BR", "es", "de"]) {
        const f = path.join(ROOT, "dictionary", `${loc}.json`);
        if (!fs.existsSync(f)) continue;
        const templates: Record<string, string> =
          JSON.parse(fs.readFileSync(f, "utf8")).engine?.reasoning_templates ?? {};
        for (const [key, tpl] of Object.entries(templates)) {
          const slots = emitted.get(key);
          // No slots parsed for this key means the engine interpolates
          // nothing, so a placeholder would also survive; but a key the
          // packs build dynamically has no literal to find, so only
          // check keys we positively know the slots for.
          if (!slots) continue;
          for (const m of tpl.matchAll(/\{([a-zA-Z_][a-zA-Z0-9_]*)\}/g)) {
            if (!slots.has(m[1])) {
              offenders.push(
                `${loc}: ${key} uses {${m[1]}}, pack emits ${[...slots].sort().join(", ")}`,
              );
            }
          }
        }
      }
      if (offenders.length === 0) return null;
      return (
        `${offenders.length} template placeholder(s) no pack fills:\n  ` +
        offenders.join("\n  ") +
        `\n  An unmatched placeholder renders as literal braces to the customer.`
      );
    },
  },
  {
    name: "every finding emission declares origin and claim_type",
    check: () => {
      // Measured on the customer's 2026-11-05 cycle: all 22 findings
      // carried origin=null and claimType=null. The columns existed and
      // the store persisted them; no emission path ever set them.
      //
      // That is not a cosmetic null. classifyClaim in the adaptive plan
      // reads exactly those two fields to separate a counted session
      // from a detector's guess, so its discriminator was dead and
      // every finding read as 'inference'. Two emission sites existed
      // and fixing only the first left strong_cta_clarity unclassified,
      // which is why this is enforced structurally instead of by
      // remembering.
      const f = path.join(ROOT, "packages/projections/engine.ts");
      const src = fs.readFileSync(f, "utf8");
      const offenders: string[] = [];
      let idx = 0;
      let seen = 0;
      while (true) {
        const at = src.indexOf("findings.push({", idx);
        if (at === -1) break;
        idx = at + 1;
        seen++;
        // Walk to the matching brace so nested objects do not end it early.
        let depth = 0;
        let end = at + "findings.push(".length;
        for (; end < src.length; end++) {
          if (src[end] === "{") depth++;
          else if (src[end] === "}") {
            depth--;
            if (depth === 0) break;
          }
        }
        const literal = src.slice(at, end);
        const line = src.slice(0, at).split("\n").length;
        for (const field of ["origin:", "claim_type:"]) {
          if (!literal.includes(field)) {
            offenders.push(`engine.ts:${line} omits ${field}`);
          }
        }
      }
      if (seen === 0) return "found no findings.push() site in engine.ts to check";
      if (offenders.length === 0) return null;
      return (
        `${offenders.length} finding emission(s) without provenance:\n  ` +
        offenders.join("\n  ") +
        `\n  Set origin (crawler|pixel|integration|inference) and claim_type.` +
        `\n  Derive from the cited evidence; a default is an invented provenance.`
      );
    },
  },
  {
    name: "every funnel stage and dynamic template has locale copy",
    check: () => {
      // The funnel keys the engine builds at runtime splice stage
      // names into four fields, and the names come from
      // engine.funnel_stage_names. funnel-resolver.ts defines 18
      // stage keys across its four business-model templates; the
      // pt-BR dictionary carried 4 of them. Everything else fell
      // through to `token.replace(/_/g, " ")`, so the customer's plan
      // read "Sem caminho de CTA: browse -> Decisao" and, after
      // cause/effect were localized, repeated the raw token in three
      // fields instead of one.
      const resolver = fs.readFileSync(
        path.join(ROOT, "packages/classification/funnel-resolver.ts"),
        "utf8",
      );
      const stageKeys = new Set<string>();
      for (const m of resolver.matchAll(
        /\{\s*key:\s*'([a-z_]+)',\s*label:\s*'[^']+'/g,
      )) {
        stageKeys.add(m[1]);
      }
      if (stageKeys.size === 0) {
        return "could not parse any stage key out of funnel-resolver.ts";
      }

      // Each dynamic section must cover every template name the
      // resolver can emit, or that locale silently serves English.
      const SECTIONS = [
        "dynamic_titles",
        "dynamic_causes",
        "dynamic_effects",
        "dynamic_reasoning",
      ];
      const TEMPLATES = [
        "funnel_missing_stage",
        "funnel_broken_path",
        "funnel_weak_connection",
        "funnel_dead_end_page",
      ];

      const offenders: string[] = [];
      for (const loc of ["pt-BR", "es", "de"]) {
        const f = path.join(ROOT, "dictionary", `${loc}.json`);
        if (!fs.existsSync(f)) continue;
        const engine = JSON.parse(fs.readFileSync(f, "utf8")).engine ?? {};
        const names: Record<string, string> = engine.funnel_stage_names ?? {};
        const missing = [...stageKeys].filter((k) => !names[k]).sort();
        if (missing.length > 0) {
          offenders.push(
            `${loc}: funnel_stage_names lacks ${missing.length} stage(s): ${missing.join(", ")}`,
          );
        }
        for (const section of SECTIONS) {
          const dict: Record<string, string> = engine[section] ?? {};
          const gaps = TEMPLATES.filter((t) => !dict[t]);
          if (gaps.length > 0) {
            offenders.push(`${loc}: ${section} lacks ${gaps.join(", ")}`);
          }
          // A translation that drops the placeholder renders a
          // sentence with no stage name in it, which reads as a
          // generic claim rather than a measurement.
          for (const t of TEMPLATES) {
            const v = dict[t];
            if (!v) continue;
            const needs =
              t === "funnel_missing_stage"
                ? ["{stage}"]
                : t === "funnel_dead_end_page"
                  ? []
                  : ["{from}", "{to}"];
            for (const ph of needs) {
              if (!v.includes(ph)) {
                offenders.push(`${loc}: ${section}.${t} dropped ${ph}`);
              }
            }
          }
        }
      }
      if (offenders.length === 0) return null;
      return (
        `untranslated funnel copy would reach the customer:\n  ` +
        offenders.join("\n  ") +
        `\n  Stage names go under engine.funnel_stage_names; templates under` +
        ` engine.dynamic_{titles,causes,effects,reasoning}.`
      );
    },
  },
  {
    name: "every NEXT_PUBLIC_* the code reads is a Dockerfile ARG",
    check: () => {
      // Next.js inlines NEXT_PUBLIC_* at BUILD time. A Dockerfile
      // build does not inherit the platform's service variables the
      // way a Nixpacks build does: each one must be declared as an
      // ARG for the platform to pass it in.
      //
      // Only DATABASE_URL and BUILD_DATABASE_URL were declared, so
      // every NEXT_PUBLIC_* compiled to `undefined` and shipped that
      // way. TurnstileWidget returns null on a falsy site key, so it
      // never rendered, never produced a token, and every
      // Turnstile-gated route rejected every request from 2026-07-05
      // to 2026-10-19: signup, password reset and the free audit.
      // Paddle's client token and price id were undefined by the same
      // mechanism, so the checkout could not open either.
      //
      // Nothing catches this but a browser. The server is healthy, the
      // build is green, the component mounts and renders nothing.
      const dockerfile = path.join(ROOT, "Dockerfile");
      if (!fs.existsSync(dockerfile)) return null;
      const docker = fs.readFileSync(dockerfile, "utf8");
      const declared = new Set(
        [...docker.matchAll(/^ARG\s+(NEXT_PUBLIC_[A-Z0-9_]+)/gm)].map((m) => m[1]),
      );

      const read = new Set<string>();
      for (const dir of ["src", "packages"]) {
        for (const f of walkDir(path.join(ROOT, dir), (x) => /\.(ts|tsx)$/.test(x))) {
          const text = fs.readFileSync(f, "utf8");
          for (const m of text.matchAll(/process\.env\.(NEXT_PUBLIC_[A-Z0-9_]+)/g)) {
            read.add(m[1]);
          }
        }
      }

      const missing = [...read].filter((v) => !declared.has(v)).sort();
      if (missing.length === 0) return null;
      return (
        `${missing.length} NEXT_PUBLIC_* variable(s) read by the code but not declared as ` +
        `an ARG in the Dockerfile, so they compile to undefined:\n  ` +
        missing.join("\n  ")
      );
    },
  },
  {
    name: "every external script host is allowed by the CSP",
    check: () => {
      // A script blocked by Content-Security-Policy fails in exactly
      // the way nothing catches: the server is fine, the build is
      // fine, the component renders, and the only evidence is a
      // console error in the visitor's browser.
      //
      // Turnstile shipped 2026-07-05 loading
      // challenges.cloudflare.com, which was never added to the
      // policy. The widget therefore never loaded, never produced a
      // token, and every Turnstile-verified route rejected every
      // request: signup, password reset AND the free audit. It took
      // until 2026-10-19 and a real browser to see it, because the
      // invariant that checks the token is SENT cannot know the thing
      // producing it never ran.
      const cfg = fs.readFileSync(path.join(ROOT, "next.config.js"), "utf8");
      const scriptSrc = [...cfg.matchAll(/"script-src ([^"]*)"/g)].map((m) => m[1]);
      if (scriptSrc.length === 0) return "no script-src directive found in next.config.js";

      const hosts = new Set<string>();
      for (const f of walkDir(path.join(ROOT, "src"), (x) => /\.(ts|tsx)$/.test(x))) {
        const text = fs.readFileSync(f, "utf8");
        // src={"https://..."} / src="https://..." on a script tag or
        // a next/script component.
        for (const m of text.matchAll(/src=\{?["'`](https:\/\/[^"'`\s]+)["'`]/g)) {
          try {
            hosts.add(new URL(m[1]).host);
          } catch {
            /* not a URL we can parse */
          }
        }
      }
      if (hosts.size === 0) return null;

      const allowed = (host: string, directive: string) =>
        // 'self' covers the app's own origins. They are listed rather
        // than inferred from the request, since this runs at build
        // time with no request to read.
        (directive.includes("'self'") && /(^|\.)vestigio\.io$/.test(host)) ||
        directive.split(/\s+/).some((token) => {
          const t = token.replace(/^https:\/\//, "");
          if (t === host) return true;
          if (t.startsWith("*.")) return host.endsWith(t.slice(1));
          return false;
        });

      const missing = [...hosts].filter((h) => !scriptSrc.every((d) => allowed(h, d)));
      if (missing.length === 0) return null;
      return (
        `${missing.length} script host(s) the app loads are not in every script-src ` +
        `directive, so the browser blocks them silently:\n  ` +
        missing.join("\n  ")
      );
    },
  },
  {
    name: "one session id across the funnel",
    check: () => {
      // The marketing tracker keyed events on "_vtg_sid" while the
      // audit funnel minted its own under "vestigio_lp_session", so
      // the two halves of the same visit carried different ids and
      // could not be joined. "Ad click → homepage → /audit → lead →
      // signup" was unqueryable, which is the only journey that tells
      // you whether ad spend worked.
      //
      // So the key lives in exactly one module and everyone else
      // imports the accessor.
      const files = [
        ...walkDir(path.join(ROOT, "src"), (f) => /\.(ts|tsx)$/.test(f) && !/\.test\./.test(f)),
      ];
      const owner = path.join(ROOT, "src", "libs", "marketing-session.ts");
      // The in-app tracker keeps its own id on purpose: its events are
      // post-auth and join to everything else through userId, which
      // signup.attempt records on success. The rule being enforced is
      // about the PRE-auth funnel, where there is no user yet and the
      // session id is the only key there is.
      const allowed = new Set([path.join(ROOT, "src", "hooks", "useProductTrack.tsx")]);
      const offenders: string[] = [];
      for (const f of files) {
        if (f === owner || allowed.has(f)) continue;
        const text = fs.readFileSync(f, "utf8");
        // A module that mints its own visit id, rather than reading the
        // shared one.
        if (/sessionStorage\.setItem\(\s*(SESSION_KEY|["'`][^"'`]*(sid|session)[^"'`]*["'`])/i.test(text)) {
          offenders.push(path.relative(ROOT, f));
        }
      }
      if (offenders.length === 0) return null;
      return (
        `${offenders.length} file(s) mint their own session id instead of ` +
        `importing getOrCreateSessionId from src/libs/marketing-session.ts:\n  ` +
        offenders.join("\n  ")
      );
    },
  },
  {
    name: "every Turnstile-gated route has a caller that sends the token",
    check: () => {
      // verifyTurnstile fails OPEN while TURNSTILE_SECRET_KEY is unset
      // and fails CLOSED the moment it is set. So a route can be added
      // to the gate, pass every test and every local run, and start
      // rejecting 100% of real traffic the day the secret lands in
      // production, with no error anywhere but a 400 the visitor sees.
      //
      // That happened. Turnstile shipped 2026-07-05; the signup form
      // and the password-reset form never sent a token. Signup was
      // dead from that day until 2026-10-16, and the only reason it
      // took three months to notice is that almost nobody tried. The
      // last user in the database predates the regression.
      //
      // So: a route that verifies a token must have a client that
      // sends one. Routes with no client caller at all are skipped,
      // since there is nothing to check against.
      const apiDir = path.join(ROOT, "src", "app", "api");
      const gated = walkDir(apiDir, (f) => /route\.tsx?$/.test(f)).filter((f) =>
        fs.readFileSync(f, "utf8").includes("verifyTurnstile"),
      );
      if (gated.length === 0) return null;

      const clientFiles = [
        ...walkDir(path.join(ROOT, "src", "components"), (f) => /\.tsx?$/.test(f)),
        ...walkDir(path.join(ROOT, "src", "app"), (f) => /\.tsx?$/.test(f) && !/\/route\.tsx?$/.test(f)),
      ].map((f) => {
        const raw = fs.readFileSync(f, "utf8");
        // Comments are stripped once, and the stripped text drives BOTH
        // "does this file call the route" and "does it send a token".
        // Using raw text for the first made TurnstileWidget.tsx look
        // like a caller of run-audit because its header comment names
        // the route.
        const code = raw
          .split("\n")
          .filter((line) => {
            const t = line.trim();
            return !(t.startsWith("//") || t.startsWith("*") || t.startsWith("/*"));
          })
          .join("\n");
        return { file: f, code };
      });

      const broken: string[] = [];
      for (const routeFile of gated) {
        // src/app/api/user/register/route.ts -> /api/user/register
        const urlPath =
          "/" +
          path
            .relative(path.join(ROOT, "src", "app"), path.dirname(routeFile))
            .split(path.sep)
            .join("/");
        // Dynamic segments are template holes in the caller
        // (`/api/lead/${leadId}/run-audit`), so each becomes a
        // wildcard. Truncating at the first segment instead would
        // reduce this route to "/api/lead" and match every file that
        // merely mentions a lead URL, which turns the whole check into
        // noise.
        const pattern = new RegExp(
          urlPath
            .split("/")
            .map((seg) =>
              /^\[.*\]$/.test(seg) ? "[^/\"'`\\s]+" : seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
            )
            .join("/"),
        );
        const callers = clientFiles.filter((c) => pattern.test(c.code));
        if (callers.length === 0) continue; // nothing calls it
        // The token must be SENT, not merely declared. Checking for
        // the identifier anywhere in the file is too weak: a form that
        // still holds `const [turnstileToken, setTurnstileToken] =
        // useState(...)` but no longer puts it in the request body
        // reads as fine and is just as broken. Comments and the
        // declaration itself are stripped before looking.
        // EVERY caller, not some. One correct form masking a broken
        // one is exactly how this regression would come back: the live
        // page works, a second form 400s, and the check stays green.
        const allSendToken = callers.every((c) => {
          // Declaring the token is not sending it: a form holding
          // `const [turnstileToken] = useState(...)` with nothing in
          // the request body reads as fine and is just as broken.
          const sending = c.code
            .split("\n")
            .filter((line) => !/useState|useRef|useImperativeHandle/.test(line))
            .join("\n");
          return sending.includes("turnstileToken");
        });
        if (!allSendToken) {
          broken.push(
            `${path.relative(ROOT, routeFile)} (callers: ${callers
              .map((c) => path.relative(ROOT, c.file))
              .join(", ")})`,
          );
        }
      }
      if (broken.length === 0) return null;
      return (
        `${broken.length} Turnstile-gated route(s) with a caller that never sends a token.\n  ` +
        broken.join("\n  ") +
        `\n  These return 400 for every visitor once TURNSTILE_SECRET_KEY is set.`
      );
    },
  },
  {
    name: "engine.ts stays orchestrator-only (< 200 lines)",
    check: () => {
      const enginePath = path.join(ROOT, "packages/inference/engine.ts");
      const lines = fs.readFileSync(enginePath, "utf-8").split("\n").length;
      if (lines > 200) {
        return `packages/inference/engine.ts has ${lines} lines (limit 200). ` +
          `Wave 20.6 carved the inference packs out into packages/inference/packs/. ` +
          `New inferences should land in a pack file, not in engine.ts.`;
      }
      return null;
    },
  },
  {
    name: "engine.ts contains no inline inferX functions",
    check: () => {
      const enginePath = path.join(ROOT, "packages/inference/engine.ts");
      const content = fs.readFileSync(enginePath, "utf-8");
      const match = content.match(/^function infer[A-Z]\w+/m);
      if (match) {
        return `packages/inference/engine.ts defines an inline ${match[0]} function. ` +
          `Move it into packages/inference/packs/<topic>.ts and import the pack here.`;
      }
      return null;
    },
  },
  {
    name: "prisma migration timestamps are monotonic and unique",
    check: () => {
      const dir = path.join(ROOT, "prisma/migrations");
      if (!fs.existsSync(dir)) return null;
      const entries = fs
        .readdirSync(dir, { withFileTypes: true })
        .filter(e => e.isDirectory() && /^\d{14}_/.test(e.name))
        .map(e => e.name);
      const timestamps = entries.map(n => n.slice(0, 14));
      const sorted = [...timestamps].sort();
      if (JSON.stringify(timestamps) !== JSON.stringify(sorted)) {
        return `prisma/migrations entries are not in chronological order. ` +
          `Rename out-of-order folders so their timestamps sort lexicographically — ` +
          `Prisma uses this order to apply migrations and a regression breaks deploys.`;
      }
      const seen = new Set<string>();
      for (const t of timestamps) {
        if (seen.has(t)) return `Migration timestamp ${t} appears twice. Each migration must use a unique YYYYMMDDHHMMSS prefix.`;
        seen.add(t);
      }
      return null;
    },
  },
  {
    name: "no test-helpers imported from src/ code",
    check: () => {
      // credits-test-helpers wipes data — runtime-guarded against
      // NODE_ENV=production, but a build-time check surfaces the bug
      // at the diff stage instead of the deploy.
      const srcDir = path.join(ROOT, "src");
      const offenders: string[] = [];
      const tsFiles = walkDir(srcDir, p => p.endsWith(".ts") || p.endsWith(".tsx"));
      for (const file of tsFiles) {
        const content = fs.readFileSync(file, "utf-8");
        if (/from\s+['"][^'"]*credits-test-helpers['"]/.test(content)) {
          offenders.push(path.relative(ROOT, file));
        }
      }
      if (offenders.length > 0) {
        return `src/ imports credits-test-helpers:\n  ${offenders.join("\n  ")}\n` +
          `Test helpers must never be imported from app code.`;
      }
      return null;
    },
  },
  {
    name: "every pack-emitted inference_key has an INFERENCE_TO_PACK entry",
    check: () => {
      const packsDir = path.join(ROOT, "packages/inference/packs");
      const emittedKeys = new Set<string>();
      for (const file of fs.readdirSync(packsDir)) {
        if (!file.endsWith(".ts")) continue;
        const content = fs.readFileSync(path.join(packsDir, file), "utf-8");
        for (const m of content.matchAll(/inference_key:\s*['"]([a-z0-9_]+)['"]/g)) {
          emittedKeys.add(m[1]);
        }
      }
      const mapFile = path.join(ROOT, "packages/projections/inference-to-pack.ts");
      if (!fs.existsSync(mapFile)) {
        return `packages/projections/inference-to-pack.ts missing.`;
      }
      const mapContent = fs.readFileSync(mapFile, "utf-8");
      const mapKeys = new Set<string>();
      for (const m of mapContent.matchAll(/^\s+([a-z0-9_]+):\s*['"][a-z_]+['"]/gm)) {
        mapKeys.add(m[1]);
      }
      const missing = [...emittedKeys].filter(k => !mapKeys.has(k));
      if (missing.length > 0) {
        return (
          `Pack-emitted inference keys missing from INFERENCE_TO_PACK:\n  ${missing.join("\n  ")}\n` +
          `Without a mapping the finding ends up orphaned (no workspace surfaces it). ` +
          `Add an entry in packages/projections/inference-to-pack.ts.`
        );
      }
      return null;
    },
  },
  {
    name: "inference-keys.ts is up-to-date with packs/*.ts",
    check: () => {
      const keysFile = path.join(ROOT, "packages/domain/inference-keys.ts");
      if (!fs.existsSync(keysFile)) {
        return `packages/domain/inference-keys.ts missing. Run: npm run codegen:inference-keys`;
      }
      const packsDir = path.join(ROOT, "packages/inference/packs");
      const emittedKeys = new Set<string>();
      for (const file of fs.readdirSync(packsDir)) {
        if (!file.endsWith(".ts")) continue;
        const content = fs.readFileSync(path.join(packsDir, file), "utf-8");
        for (const m of content.matchAll(/inference_key:\s*['"]([a-z0-9_]+)['"]/g)) {
          emittedKeys.add(m[1]);
        }
      }
      const generated = fs.readFileSync(keysFile, "utf-8");
      const generatedKeys = new Set<string>();
      for (const m of generated.matchAll(/:\s*'([a-z0-9_]+)'/g)) {
        generatedKeys.add(m[1]);
      }
      const missing = [...emittedKeys].filter(k => !generatedKeys.has(k));
      const extra = [...generatedKeys].filter(k => !emittedKeys.has(k));
      if (missing.length > 0 || extra.length > 0) {
        return (
          `Drift between pack files and inference-keys.ts.\n` +
          (missing.length ? `  Pack emits but key not in inference-keys.ts: ${missing.join(", ")}\n` : "") +
          (extra.length ? `  inference-keys.ts has key not emitted by any pack: ${extra.join(", ")}\n` : "") +
          `  Run: npm run codegen:inference-keys`
        );
      }
      return null;
    },
  },
  {
    name: "every Prisma model declares what bounds its growth",
    check: () => {
      // The Sept 2026 volume-full outage was not one runaway table. It
      // was the absence of any place that answered "what stops this from
      // growing forever?" for each model. Four tables had no prune at
      // all and nobody noticed until the database stopped booting.
      //
      // This invariant makes that question unskippable: a new model has
      // to be classified before the build passes. Classifying it as
      // ENTITY_BOUNDED is a fine answer — but it has to be a decision
      // someone made, with a reason, not an omission.
      const schema = fs.readFileSync(path.join(ROOT, "prisma/schema.prisma"), "utf-8");
      const models = [...schema.matchAll(/^model\s+(\w+)\s*\{/gm)].map((m) => m[1]);

      const policiesSrc = fs.readFileSync(
        path.join(ROOT, "src/libs/retention-policies.ts"),
        "utf-8",
      );
      // Deliberately textual rather than an import: this must keep
      // working even when the module fails to typecheck, which is
      // exactly when someone is mid-edit on the schema.
      const classified = new Set<string>();
      for (const m of policiesSrc.matchAll(/^\t\tmodel:\s*"(\w+)"/gm)) classified.add(m[1]);
      for (const m of policiesSrc.matchAll(/^\t(\w+):\s*$/gm)) classified.add(m[1]);
      for (const m of policiesSrc.matchAll(/^\t(\w+):\s*"/gm)) classified.add(m[1]);

      // A policy naming a field the model does not have would throw at
      // runtime, inside a catch, once an hour, forever — the same shape
      // of silent failure this whole file exists to prevent. Check the
      // field against the schema instead of finding out in production.
      const modelBlocks = new Map<string, string>();
      for (const m of schema.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) {
        modelBlocks.set(m[1], m[2]);
      }
      const badFields: string[] = [];
      const policyRe = /\{\s*model:\s*"(\w+)",\s*(?:column:\s*"(\w+)",\s*)?field:\s*"(\w+)"/g;
      for (const m of policiesSrc.matchAll(policyRe)) {
        const [, model, column, field] = m;
        const block = modelBlocks.get(model);
        if (!block) {
          badFields.push(`${model} (no such model)`);
          continue;
        }
        for (const col of [field, column].filter(Boolean) as string[]) {
          if (!new RegExp(`^\\s*${col}\\s`, "m").test(block)) {
            badFields.push(`${model}.${col}`);
          }
        }
      }
      if (badFields.length > 0) {
        return (
          `Retention policy references fields that do not exist: ${badFields.join(", ")}.\n` +
          `  Fix the field name in src/libs/retention-policies.ts — at runtime this\n` +
          `  would throw inside a catch once an hour and prune nothing.`
        );
      }

      const unclassified = models.filter((m) => !classified.has(m));
      if (unclassified.length > 0) {
        return (
          `${unclassified.length} model(s) have no declared growth bound: ${unclassified.join(", ")}.\n` +
          `  Add each one to src/libs/retention-policies.ts, in exactly one of:\n` +
          `    RETENTION_POLICIES  — grows with time, deleted on age\n` +
          `    NULLIFY_POLICIES    — row is kept, a fat column is blanked\n` +
          `    PRUNED_ELSEWHERE    — bounded by dedicated logic (cascade, per-plan window, ...)\n` +
          `    ENTITY_BOUNDED      — grows with customers/environments, not with time\n` +
          `  The test for ENTITY_BOUNDED is: does one environment running\n` +
          `  forever add rows forever? If yes, it needs a retention window.\n` +
          `  "It's small" is not a reason — RawBehavioralEvent was small once.`
        );
      }
      return null;
    },
  },
];

function main(): void {
  let failed = 0;
  for (const inv of INVARIANTS) {
    const fail = inv.check();
    if (fail) {
      console.error(`✖ ${inv.name}`);
      console.error(`  ${fail}\n`);
      failed++;
    } else {
      console.log(`✓ ${inv.name}`);
    }
  }
  if (failed > 0) {
    console.error(`\n${failed} invariant(s) violated.`);
    process.exit(1);
  }
  console.log(`\nAll ${INVARIANTS.length} invariants pass.`);
}

main();
