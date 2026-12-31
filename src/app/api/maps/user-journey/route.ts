import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/libs/auth";
import { resolveOrgContext } from "@/libs/resolve-org";
import { isDemoOrgCtx } from "@/lib/demo-account";
import { deserializeStageDefinitions, buildStageOrderMap, type FunnelStageDefinition } from "../../../../../packages/classification";
import type {
	MapDefinition,
	MapNode,
	MapEdge,
	MapEdgeType,
	MapNodeType,
} from "../../../../../packages/maps";
import { applyDagreLayout } from "../../../../../packages/maps";

/**
 * GET /api/maps/user-journey — Authenticated.
 * Generates a User Journey MapDefinition from inventory + surface relations.
 *
 * Mode 1 (Inferred): Uses crawled page inventory and surface relations
 *   to build the commercial path. No percentages — just the path.
 *
 * Mode 2 (Pixel-enhanced): When behavioral session data exists,
 *   adds real conversion rates and dropoff percentages.
 */
// Filters accepted by the journey API. "any" / "all_time" encode the
// "no filter" state so the client can always send a value instead of
// branching on undefined. The page-stage filters map to the same stage
// keys used by the commercial funnel layout below.
const JOURNEY_STAGE_KEYS = [
  "any",
  "homepage",
  "landing",
  "category",
  "product",
  "pricing",
  "cart",
  "checkout",
  "thank_you",
] as const;
type JourneyStageKey = (typeof JOURNEY_STAGE_KEYS)[number];
const JOURNEY_RANGE_KEYS = ["7d", "30d", "90d", "all_time"] as const;
type JourneyRangeKey = (typeof JOURNEY_RANGE_KEYS)[number];

interface JourneyFilters {
  start: JourneyStageKey;
  end: JourneyStageKey;
  range: JourneyRangeKey;
}

function parseFilters(url: URL): JourneyFilters {
  const raw = (key: string) => url.searchParams.get(key) || "";
  const pickStage = (v: string): JourneyStageKey =>
    (JOURNEY_STAGE_KEYS as readonly string[]).includes(v)
      ? (v as JourneyStageKey)
      : "any";
  const pickRange = (v: string): JourneyRangeKey =>
    (JOURNEY_RANGE_KEYS as readonly string[]).includes(v)
      ? (v as JourneyRangeKey)
      : "30d";
  return {
    start: pickStage(raw("start")),
    end: pickStage(raw("end")),
    range: pickRange(raw("range")),
  };
}

export async function GET(request: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user) {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  }

  const filters = parseFilters(new URL(request.url));

  // Resolve org context BEFORE prisma import — the demo org has no
  // backing DB rows, so a prisma failure must not block the synthetic
  // journey from being returned.
  const orgCtx = await resolveOrgContext();

  if (!orgCtx.orgId) {
    return NextResponse.json({ map: null });
  }

  if (isDemoOrgCtx(orgCtx)) {
    return NextResponse.json({ map: buildDemoJourneyMap(filters) });
  }

  try {
    const { prisma } = await import("@/libs/prismaDb");

    // Use the org context's envId (already respects active_env cookie
    // via resolveOrgContext). Prior code did an independent
    // environment.findFirst that ignored the cookie — M2 H4.
    if (!orgCtx.envId) {
      return NextResponse.json({ map: null });
    }
    const env = { id: orgCtx.envId };

    // Fetch page inventory (including multi-signal classification fields)
    // A page that does not answer is not part of a journey.
    //
    // The inventory contains URLs the crawler GUESSES — common cart
    // and checkout paths in pt/es/en — so a store that does not use
    // them keeps 404 rows. On Casa Montelle that is 11 of 62 pages,
    // and two of them (/carrinho and /payment, both 404) are typed
    // `checkout`. They were drawn as checkout-stage nodes AND counted
    // into stageCounts, so they corrupted the percentages as well as
    // the picture. "Several pages on the map that don't exist on the
    // domain" was the report; this is why.
    //
    // removedAt is excluded for the same reason: a page the inventory
    // has retired is not somewhere a visitor can be.
    const pages = await prisma.pageInventoryItem.findMany({
      where: {
        environmentRef: env.id,
        removedAt: null,
        OR: [{ statusCode: null }, { statusCode: { lt: 400 } }],
      },
      select: {
        id: true,
        normalizedUrl: true,
        path: true,
        pageType: true,
        classifiedPageType: true,
        classificationConfidence: true,
        title: true,
        statusCode: true,
        tier: true,
        priority: true,
      },
    });

    if (pages.length === 0) {
      return NextResponse.json({ map: null });
    }

    // Resolve the Website record for this environment — SurfaceRelation
    // is keyed by websiteRef (Website.id), NOT by environmentRef.
    const website = await prisma.website.findFirst({
      where: { environmentRef: env.id },
      select: { id: true },
    });

    // Fetch surface relations with metadata (edge scores)
    const relations = website
      ? await prisma.surfaceRelation.findMany({
          where: {
            websiteRef: website.id,
            relationType: { in: ["anchor", "form_action", "redirect", "runtime_navigation", "runtime_checkout_handoff"] },
            isSameDomain: true,
          },
          select: {
            sourceUrl: true,
            targetUrl: true,
            relationType: true,
            confidence: true,
            metadata: true,
          },
        })
      : [];

    // Load the funnel model (from classification layer) or fall back to hardcoded
    const funnelModelRow = await prisma.funnelModel.findUnique({
      where: { environmentRef: env.id },
    });

    let stageOrder: Record<string, number>;
    let commercialTypes: Set<string>;
    let funnelStages: FunnelStageDefinition[] | null = null;

    if (funnelModelRow) {
      funnelStages = deserializeStageDefinitions(funnelModelRow.stageDefinitions);
      stageOrder = buildStageOrderMap({ modelType: funnelModelRow.modelType, stages: funnelStages, commercialPageTypes: new Set() });
      commercialTypes = new Set<string>();
      for (const stage of funnelStages) {
        for (const pt of stage.pageTypes) commercialTypes.add(pt);
      }
    } else {
      // Fallback: hardcoded ecommerce stages (backward-compatible)
      stageOrder = {
        homepage: 0, landing: 1, category: 2, product: 3, pricing: 3,
        cart: 4, checkout: 5, login: 5, account: 6, thank_you: 7,
      };
      commercialTypes = new Set(["checkout", "cart", "product", "pricing", "landing", "homepage", "features", "signup", "demo"]);
    }

    // Resolve effective page type: prefer classifiedPageType over regex-only pageType
    const getEffectiveType = (p: typeof pages[0]): string =>
      p.classifiedPageType || p.pageType?.toLowerCase() || "other";

    // Build page lookup
    const pageByUrl = new Map<string, typeof pages[0]>();
    const pageByPath = new Map<string, typeof pages[0]>();
    for (const p of pages) {
      pageByUrl.set(p.normalizedUrl, p);
      pageByPath.set(p.path || p.normalizedUrl, p);
    }

    // Classify pages by commercial importance using the funnel model
    const commercialPages = pages.filter((p) => commercialTypes.has(getEffectiveType(p)));

    const sortedCommercial = [...commercialPages]
      .sort((a, b) => (stageOrder[getEffectiveType(a)] ?? 99) - (stageOrder[getEffectiveType(b)] ?? 99));

    // Apply start/end filters
    const startStage =
      filters.start === "any" ? -Infinity : (stageOrder[filters.start] ?? -Infinity);
    const endStage =
      filters.end === "any" ? Infinity : (stageOrder[filters.end] ?? Infinity);
    const journeyPages = sortedCommercial.filter((p) => {
      const stage = stageOrder[getEffectiveType(p)] ?? 99;
      return stage >= startStage && stage <= endStage;
    });

    // Also include important non-commercial pages that appear in relations
    const supportPages = pages.filter((p) =>
      ["support", "policy", "blog", "contact", "about"].includes(getEffectiveType(p)) && p.tier !== "excluded"
    ).slice(0, 5);

    // Build nodes (positions computed by dagre after all nodes+edges are ready)
    const allJourneyPages = [...journeyPages, ...supportPages];
    const usedPageIds = new Set<string>();

    const nodes: MapNode[] = [];

    // Commercial pages
    for (const page of journeyPages) {
      if (usedPageIds.has(page.id)) continue;
      usedPageIds.add(page.id);
      const pageType = getEffectiveType(page);

      const nodeType: MapNodeType = commercialTypes.has(pageType)
        ? "journey_commercial"
        : "journey_support";
      // Resolve stage key + label for lane grouping
      const stageNum = stageOrder[pageType] ?? 99;
      const matchedStage = funnelStages?.find(s => s.pageTypes.includes(pageType as any));

      nodes.push({
        id: `page_${page.id}`,
        type: nodeType,
        label: page.title || page.path || page.normalizedUrl,
        severity: null,
        impact: null,
        pack: null,
        metadata: {
          pageType,
          path: page.path,
          url: page.normalizedUrl,
          statusCode: page.statusCode,
          tier: page.tier,
          stage: stageNum,
          stageKey: matchedStage?.key ?? 'other',
          stageLabel: matchedStage?.label ?? 'Other',
          stageColor: matchedStage?.color ?? 'zinc',
          classificationConfidence: (page as any).classificationConfidence ?? 0,
        },
        position: { x: 0, y: 0 },
      });
    }

    // Support pages
    for (const page of supportPages) {
      if (usedPageIds.has(page.id)) continue;
      usedPageIds.add(page.id);

      nodes.push({
        id: `page_${page.id}`,
        type: "journey_support",
        label: page.title || page.path || page.normalizedUrl,
        severity: null,
        impact: null,
        pack: null,
        metadata: {
          pageType: page.pageType?.toLowerCase() || "other",
          path: page.path,
          url: page.normalizedUrl,
          statusCode: page.statusCode,
          tier: page.tier,
        },
        position: { x: 0, y: 0 }, // dagre will compute
      });
    }

    // Build edges from surface relations (filtered by edge quality score)
    const nodeIdByUrl = new Map<string, string>();
    for (const page of allJourneyPages) {
      if (usedPageIds.has(page.id)) {
        nodeIdByUrl.set(page.normalizedUrl, `page_${page.id}`);
        if (page.path) nodeIdByUrl.set(page.path, `page_${page.id}`);
      }
    }

    const edgeSet = new Set<string>();
    const edges: MapEdge[] = [];

    for (const rel of relations) {
      // Filter by edge weight: skip low-quality links (nav/footer/utility)
      let linkWeight = 0.5; // default for unscored edges
      try {
        const meta = typeof rel.metadata === 'string' ? JSON.parse(rel.metadata) : rel.metadata;
        if (meta && typeof meta.linkWeight === 'number') {
          linkWeight = meta.linkWeight;
        }
      } catch { /* invalid JSON — use default */ }

      if (linkWeight < 0.3) continue; // skip footer/nav/utility links

      const sourceId = nodeIdByUrl.get(rel.sourceUrl) || nodeIdByUrl.get((() => { try { return new URL(rel.sourceUrl).pathname; } catch { return ''; } })());
      const targetId = nodeIdByUrl.get(rel.targetUrl) || nodeIdByUrl.get((() => { try { return new URL(rel.targetUrl).pathname; } catch { return ''; } })());

      if (sourceId && targetId && sourceId !== targetId) {
        const edgeKey = `${sourceId}->${targetId}`;
        if (edgeSet.has(edgeKey)) continue;

        // Eliminate bidirectional edges (cycles) — keep only the forward direction
        // (lower stage → higher stage). If both A→B and B→A exist, the reverse
        // one creates visual clutter and confuses the funnel flow.
        const reverseKey = `${targetId}->${sourceId}`;
        if (edgeSet.has(reverseKey)) continue;

        edgeSet.add(edgeKey);

        const edgeType: MapEdgeType =
          rel.relationType === "redirect" ? "redirect" : "transition";
        edges.push({
          id: `edge_${edges.length}`,
          source: sourceId,
          target: targetId,
          type: edgeType,
          label: null,
          metadata: { linkWeight, linkIntent: (() => { try { const m = typeof rel.metadata === 'string' ? JSON.parse(rel.metadata) : rel.metadata; return m?.linkIntent ?? 'unknown'; } catch { return 'unknown'; } })() },
        });
      }
    }

    // Ensure funnel continuity: for each pair of consecutive stages, if no
    // forward edge connects them, add an inferred sequential edge.
    // This prevents stages from being visually disconnected (e.g., pricing
    // with no CTA to checkout still shows the expected funnel flow).
    {
      const commercialNodes = nodes
        .filter((n) => n.type === "journey_commercial")
        .sort((a, b) => ((a.metadata.stage as number) ?? 99) - ((b.metadata.stage as number) ?? 99));

      // Group by stage
      const byStage = new Map<number, typeof commercialNodes>();
      for (const n of commercialNodes) {
        const stage = (n.metadata.stage as number) ?? 99;
        let list = byStage.get(stage);
        if (!list) { list = []; byStage.set(stage, list); }
        list.push(n);
      }
      const stageNums = [...byStage.keys()].sort((a, b) => a - b);

      // Build set of existing forward edges (source stage < target stage)
      const existingForwardPairs = new Set<string>();
      for (const e of edges) {
        const srcNode = nodes.find(n => n.id === e.source);
        const tgtNode = nodes.find(n => n.id === e.target);
        if (srcNode && tgtNode) {
          const srcStage = (srcNode.metadata.stage as number) ?? 99;
          const tgtStage = (tgtNode.metadata.stage as number) ?? 99;
          if (tgtStage > srcStage) {
            existingForwardPairs.add(`${srcStage}->${tgtStage}`);
          }
        }
      }

      // Add inferred edges between consecutive stages that lack connection
      for (let i = 0; i < stageNums.length - 1; i++) {
        const fromStage = stageNums[i];
        const toStage = stageNums[i + 1];
        if (existingForwardPairs.has(`${fromStage}->${toStage}`)) continue;

        // Pick the first node in each stage as representative
        const fromNode = byStage.get(fromStage)?.[0];
        const toNode = byStage.get(toStage)?.[0];
        if (fromNode && toNode) {
          edges.push({
            id: `edge_inferred_${fromStage}_${toStage}`,
            source: fromNode.id,
            target: toNode.id,
            type: "transition",
            label: null,
            metadata: { linkWeight: 0.3, linkIntent: 'inferred' },
          });
        }
      }
    }

    // ── Mode 2: pixel-enhanced ──
    //
    // When the env has behavioral data, enrich the structural map with
    // real funnel metrics: per-node conversion %, per-edge keep-rate %,
    // and drop-off + "other events" pseudo-nodes. Falls through silently
    // when no data exists (keeps mode: "inferred").
    const rangeHours: Record<string, number> = {
      "7d": 7 * 24,
      "30d": 30 * 24,
      "90d": 90 * 24,
      all_time: 30 * 24,
    };
    const windowMs = (rangeHours[filters.range] ?? 30 * 24) * 60 * 60 * 1000;
    const since = new Date(Date.now() - windowMs);
    let mode: "inferred" | "pixel-enhanced" = "inferred";

    try {
      // Reads pre-aggregated sessions, not raw events (Wave: storage).
      // The map only needs the SET of stages each session touched — the
      // per-edge keep-rate comes from stage COUNTS, not from ordered
      // transitions — so the aggregate's deduped `urls` array is exactly
      // the input. This is a reader that used to force 90-day raw
      // retention (its "90d" range); it no longer reads raw at all.
      const aggRows = await prisma.behavioralSessionAggregate.findMany({
        where: { envId: env.id, startedAt: { gte: since } },
        select: { sessionId: true, urls: true },
        // Newest first: without an order the cap drops the latest days.
        orderBy: { startedAt: "desc" },
        take: 200_000,
      });

      if (aggRows.length > 0) {
        // Group by session and resolve each URL to a stage.
        const sessionsStages = new Map<string, Set<number>>();
        for (const row of aggRows) {
          let urls: string[] = [];
          try { urls = JSON.parse(row.urls) as string[]; } catch { continue; }
          for (const url of urls) {
            let pt: string | null = null;
            try {
              const pathname = new URL(url).pathname;
              const page = pageByUrl.get(url) || pageByPath.get(pathname);
              pt = page ? getEffectiveType(page) : null;
            } catch { /* malformed URL */ }
            if (!pt) continue;
            const stage = stageOrder[pt];
            if (stage === undefined) continue;
            if (stage < startStage || stage > endStage) continue;
            let set = sessionsStages.get(row.sessionId);
            if (!set) {
              set = new Set();
              sessionsStages.set(row.sessionId, set);
            }
            set.add(stage);
          }
        }

        const totalSessions = sessionsStages.size;
        if (totalSessions >= 5) {
          mode = "pixel-enhanced";

          // Per-stage counts
          const stageCounts = new Map<number, number>();
          for (const stages of sessionsStages.values()) {
            for (const s of stages) {
              stageCounts.set(s, (stageCounts.get(s) ?? 0) + 1);
            }
          }

          // Compute anchor (first visible stage count for relative %)
          const commercialNodes = nodes
            .filter((n) => n.type === "journey_commercial")
            .sort((a, b) => ((a.metadata.stage as number) ?? 99) - ((b.metadata.stage as number) ?? 99));
          const anchorStage = (commercialNodes[0]?.metadata.stage as number) ?? 0;
          const anchorCount = Math.max(1, stageCounts.get(anchorStage) ?? totalSessions);

          // Enrich nodes with conversion rate
          for (const node of nodes) {
            if (node.type !== "journey_commercial") continue;
            const stage = node.metadata.stage as number;
            const count = stageCounts.get(stage) ?? 0;
            node.metadata.conversionRate = Math.round((count / anchorCount) * 100);
          }

          // Enrich edges with keep-rate label
          for (const edge of edges) {
            if (edge.type !== "transition") continue;
            const srcNode = nodes.find((n) => n.id === edge.source);
            const tgtNode = nodes.find((n) => n.id === edge.target);
            if (!srcNode || !tgtNode) continue;
            // Keep-rate from COUNTS, not from a ratio of two
            // percentages.
            //
            // conversionRate is already a percentage of the anchor
            // stage, so dividing one by the other and multiplying by
            // 100 compounds the scaling: a source at 2% and a target
            // at 51% produced "2555%", which is what the customer
            // saw.
            //
            // Clamped at 100 because this funnel is not monotonic by
            // nature — the NX4 checkout goes product -> /c/ directly,
            // so a later stage can legitimately hold more sessions
            // than an earlier one. behavioral-measurement.ts already
            // solved this for the plan's funnel by counting a
            // session's FURTHEST stage; the map never got that fix.
            // Clamping is the honest minimum: a keep-rate above 100%
            // is not a measurement, it is an artefact of stages that
            // can be skipped.
            const srcCount = stageCounts.get(srcNode.metadata.stage as number) ?? 0;
            const tgtCount = stageCounts.get(tgtNode.metadata.stage as number) ?? 0;
            if (srcCount > 0) {
              const keepPct = Math.min(100, Math.round((tgtCount / srcCount) * 100));
              edge.label = `${keepPct}%`;
            }
          }

          // Insert pseudo-nodes between consecutive commercial steps
          for (let i = 0; i < commercialNodes.length - 1; i++) {
            const prevRate = (commercialNodes[i].metadata.conversionRate as number) ?? 0;
            const nextRate = (commercialNodes[i + 1].metadata.conversionRate as number) ?? 0;
            const dropoff = Math.max(0, prevRate - nextRate);
            if (dropoff <= 0) continue;
            const otherShare = Math.round(dropoff * 0.6);
            const dropShare = Math.max(0, dropoff - otherShare);

            if (otherShare > 0) {
              nodes.push({
                id: `other_${i}`,
                type: "journey_other_events",
                label: "Other events",
                severity: null,
                impact: null,
                pack: null,
                metadata: { pseudo: true, kind: "other_events", conversionRate: otherShare },
                position: { x: 0, y: 0 }, // dagre will compute
              });
              edges.push({
                id: `edge_other_${i}`,
                source: commercialNodes[i].id,
                target: `other_${i}`,
                type: "contributes_to",
                label: null,
              });
            }
            if (dropShare > 0) {
              nodes.push({
                id: `drop_${i}`,
                type: "journey_dropoff",
                label: "Drop-off",
                severity: null,
                impact: null,
                pack: null,
                metadata: { pseudo: true, kind: "dropoff", conversionRate: dropShare },
                position: { x: 0, y: 0 }, // dagre will compute
              });
              edges.push({
                id: `edge_drop_${i}`,
                source: commercialNodes[i].id,
                target: `drop_${i}`,
                type: "contributes_to",
                label: null,
              });
            }
          }
        }
      }
    } catch (err) {
    }

    // Wave 7.10: Apply dagre layout to compute optimal positions.
    // LR direction creates the horizontal funnel flow naturally.
    if (nodes.length > 0) {
      applyDagreLayout(nodes, edges, { direction: "LR", rankSeparation: 300 });
    }

    // Legend is derived from what's actually in the map. We include every
    // commercial page-type swatch we emitted plus support if present, and
    // transition/redirect edge entries only if we actually drew any.
    const hasSupport = nodes.some((n) => n.type === "journey_support");
    const journeyPageTypes = new Set(
      nodes
        .filter((n) => n.type === "journey_commercial")
        .map((n) => (n.metadata.pageType as string) || ""),
    );
    const legendSwatchByPageType: Record<string, string> = {
      homepage: "journey_homepage",
      landing: "journey_homepage",
      product: "journey_product",
      category: "journey_product",
      pricing: "journey_pricing",
      cart: "journey_cart",
      checkout: "journey_checkout",
      thank_you: "journey_confirmation",
    };
    const legendLabelKeyByPageType: Record<string, string> = {
      homepage: "journey_homepage",
      landing: "journey_homepage",
      product: "journey_product",
      category: "journey_product",
      pricing: "journey_pricing",
      cart: "journey_cart",
      checkout: "journey_checkout",
      thank_you: "journey_confirmation",
    };
    const seenSwatches = new Set<string>();
    const legendNodes: { labelKey: string; swatch: string }[] = [];
    for (const pageType of journeyPageTypes) {
      const swatch = legendSwatchByPageType[pageType];
      const labelKey = legendLabelKeyByPageType[pageType];
      if (swatch && labelKey && !seenSwatches.has(swatch)) {
        seenSwatches.add(swatch);
        legendNodes.push({ labelKey, swatch });
      }
    }
    if (nodes.some((n) => n.type === "journey_other_events")) {
      legendNodes.push({ labelKey: "journey_other_events", swatch: "journey_other_events" });
    }
    if (nodes.some((n) => n.type === "journey_dropoff")) {
      legendNodes.push({ labelKey: "journey_dropoff", swatch: "journey_dropoff" });
    }
    if (hasSupport) {
      legendNodes.push({ labelKey: "journey_support", swatch: "journey_support" });
    }

    const hasTransition = edges.some((e) => e.type === "transition");
    const hasRedirect = edges.some((e) => e.type === "redirect");
    const legendEdges: { labelKey: string; swatch: string }[] = [];
    if (hasTransition) legendEdges.push({ labelKey: "transition", swatch: "transition" });
    if (hasRedirect) legendEdges.push({ labelKey: "redirect", swatch: "redirect" });

    const map: MapDefinition & { metadata?: Record<string, unknown> } = {
      id: "user_journey",
      name: "User Journey",
      type: "user_journey",
      nodes,
      edges,
      legend: {
        nodes: legendNodes as MapDefinition["legend"]["nodes"],
        edges: legendEdges as MapDefinition["legend"]["edges"],
      },
      metadata: {
        mode,
        pageCount: pages.length,
        relationCount: relations.length,
        filters,
        modelType: funnelModelRow?.modelType ?? 'ecommerce',
        funnelStages: funnelStages?.map(s => ({ key: s.key, label: s.label, order: s.order })) ?? null,
      },
    };

    return NextResponse.json({ map });
  } catch (err) {
    console.error("[User Journey API]", err);
    return NextResponse.json({ map: null });
  }
}

// ──────────────────────────────────────────────
// Demo journey — synthetic, representative of a small ecommerce site.
// Kept in-route (not in a seed script) because the demo org is a fake
// context that has no backing Prisma rows at all (see resolve-org.ts).
// ──────────────────────────────────────────────

function buildDemoJourneyMap(
  filters: JourneyFilters,
): MapDefinition & { metadata: Record<string, unknown> } {
  // Stage key → display order. Matches the live-flow stageOrder so
  // filter semantics are identical across demo + real data.
  const demoStageOrder: Record<string, number> = {
    homepage: 0,
    landing: 1,
    category: 2,
    product: 3,
    pricing: 3,
    cart: 4,
    checkout: 5,
    thank_you: 7,
  };

  // Full funnel. Conversion rates are synthetic but proportioned to
  // match how a real ecommerce funnel shapes up — each step carries
  // forward ~half the volume of the previous one.
  const fullFunnel: Array<{
    id: string;
    pageType: string;
    label: string;
    path: string;
    /** % of the initial cohort that reaches this step */
    conversionRate: number;
  }> = [
    { id: "home", pageType: "homepage", label: "Homepage", path: "/", conversionRate: 100 },
    { id: "product", pageType: "product", label: "Product Detail", path: "/products/sample", conversionRate: 62 },
    { id: "pricing", pageType: "pricing", label: "Pricing", path: "/pricing", conversionRate: 38 },
    { id: "cart", pageType: "cart", label: "Cart", path: "/cart", conversionRate: 21 },
    { id: "checkout", pageType: "checkout", label: "Checkout", path: "/checkout", conversionRate: 14 },
    { id: "confirmation", pageType: "thank_you", label: "Confirmation", path: "/thank-you", conversionRate: 9 },
  ];

  const startStage =
    filters.start === "any" ? -Infinity : (demoStageOrder[filters.start] ?? -Infinity);
  const endStage =
    filters.end === "any" ? Infinity : (demoStageOrder[filters.end] ?? Infinity);
  const commercial = fullFunnel.filter((p) => {
    const stage = demoStageOrder[p.pageType] ?? 99;
    return stage >= startStage && stage <= endStage;
  });

  // Reprojection: re-index conversion so the first visible step is 100%
  // and subsequent rates are relative to it. Keeps the visual in sync
  // with what "Starting at X" means to the user.
  const anchor = commercial[0]?.conversionRate ?? 100;
  const commercialAdjusted = commercial.map((p) => ({
    ...p,
    conversionRateOfVisible: Math.round((p.conversionRate / anchor) * 100),
  }));

  const support: Array<{ id: string; pageType: string; label: string; path: string }> = [
    { id: "help", pageType: "support", label: "Help Center", path: "/help" },
    { id: "refunds", pageType: "policy", label: "Refund Policy", path: "/policies/refunds" },
  ];

  const nodes: MapNode[] = [];

  const DEMO_STAGE_META: Record<string, { stageKey: string; stageLabel: string; stageColor: string }> = {
    homepage: { stageKey: "awareness", stageLabel: "Awareness", stageColor: "blue" },
    landing:  { stageKey: "awareness", stageLabel: "Awareness", stageColor: "blue" },
    product:  { stageKey: "browse",    stageLabel: "Browse",    stageColor: "violet" },
    category: { stageKey: "browse",    stageLabel: "Browse",    stageColor: "violet" },
    pricing:  { stageKey: "decision",  stageLabel: "Decision",  stageColor: "amber" },
    cart:     { stageKey: "decision",  stageLabel: "Decision",  stageColor: "amber" },
    checkout: { stageKey: "purchase",  stageLabel: "Purchase",  stageColor: "red" },
    thank_you:{ stageKey: "purchase",  stageLabel: "Purchase",  stageColor: "red" },
  };

  commercialAdjusted.forEach((p, idx) => {
    const stageMeta = DEMO_STAGE_META[p.pageType] || { stageKey: "other", stageLabel: "Other", stageColor: "zinc" };
    nodes.push({
      id: `demo_${p.id}`,
      type: "journey_commercial",
      label: p.label,
      severity: null,
      impact: null,
      pack: null,
      metadata: {
        pageType: p.pageType,
        path: p.path,
        url: `https://shop.com${p.path}`,
        statusCode: 200,
        tier: "core",
        stage: demoStageOrder[p.pageType] ?? idx,
        stageKey: stageMeta.stageKey,
        stageLabel: stageMeta.stageLabel,
        stageColor: stageMeta.stageColor,
        conversionRate: p.conversionRateOfVisible,
      },
      position: { x: 0, y: 0 },
    });
  });

  // "Other events" + "Drop-off" pseudo-nodes between each pair of
  // consecutive commercial steps (Amplitude-style hatched boxes).
  // These communicate where traffic goes that ISN'T continuing on
  // the happy path. Only emitted when we have ≥2 steps visible.
  for (let i = 0; i < commercialAdjusted.length - 1; i++) {
    const prev = commercialAdjusted[i];
    const next = commercialAdjusted[i + 1];
    // Drop-off: users that didn't continue to the next step
    const dropoff = Math.max(0, prev.conversionRateOfVisible - next.conversionRateOfVisible);
    // Split the drop-off into "explored other things" (~⅔) and
    // "left the site" (~⅓) so both pseudo-nodes have something
    // to show. This mirrors how Amplitude presents the same slice.
    const otherShare = Math.round(dropoff * 0.6);
    const dropShare = Math.max(0, dropoff - otherShare);

    if (otherShare > 0) {
      nodes.push({
        id: `demo_other_${i}`,
        type: "journey_other_events",
        label: "Other events",
        severity: null,
        impact: null,
        pack: null,
        metadata: {
          pseudo: true,
          kind: "other_events",
          conversionRate: otherShare,
        },
        position: { x: 0, y: 0 }, // dagre will compute
      });
    }

    if (dropShare > 0) {
      nodes.push({
        id: `demo_drop_${i}`,
        type: "journey_dropoff",
        label: "Drop-off",
        severity: null,
        impact: null,
        pack: null,
        metadata: {
          pseudo: true,
          kind: "dropoff",
          conversionRate: dropShare,
        },
        position: { x: 0, y: 0 }, // dagre will compute
      });
    }
  }

  support.forEach((p, idx) => {
    nodes.push({
      id: `demo_${p.id}`,
      type: "journey_support",
      label: p.label,
      severity: null,
      impact: null,
      pack: null,
      metadata: {
        pageType: p.pageType,
        path: p.path,
        url: `https://shop.com${p.path}`,
        statusCode: 200,
        tier: "extended",
      },
      position: { x: 0, y: 0 }, // dagre will compute
    });
  });

  const edges: MapEdge[] = [];
  for (let i = 0; i < commercialAdjusted.length - 1; i++) {
    const prev = commercialAdjusted[i];
    const next = commercialAdjusted[i + 1];
    const keep = prev.conversionRateOfVisible > 0
      ? Math.round((next.conversionRateOfVisible / prev.conversionRateOfVisible) * 100)
      : 0;
    edges.push({
      id: `demo_edge_${i}`,
      source: `demo_${prev.id}`,
      target: `demo_${next.id}`,
      type: "transition",
      label: `${keep}%`,
    });
    // Edge from the commercial node to its "Other events" + "Drop-off"
    // pseudo-nodes, so the visual reads as a proper Sankey-style fork.
    if (nodes.some((n) => n.id === `demo_other_${i}`)) {
      edges.push({
        id: `demo_edge_other_${i}`,
        source: `demo_${prev.id}`,
        target: `demo_other_${i}`,
        type: "contributes_to",
        label: null,
      });
    }
    if (nodes.some((n) => n.id === `demo_drop_${i}`)) {
      edges.push({
        id: `demo_edge_drop_${i}`,
        source: `demo_${prev.id}`,
        target: `demo_drop_${i}`,
        type: "contributes_to",
        label: null,
      });
    }
  }

  // One redirect link to exercise the new edge type — only when both
  // endpoints are still in the filtered set.
  const hasPricing = commercialAdjusted.some((p) => p.id === "pricing");
  const hasCheckout = commercialAdjusted.some((p) => p.id === "checkout");
  if (hasPricing && hasCheckout) {
    edges.push({
      id: "demo_edge_redirect",
      source: "demo_pricing",
      target: "demo_checkout",
      type: "redirect",
      label: null,
    });
  }

  const legendNodes: { labelKey: string; swatch: string }[] = [];
  const swatchByPageType: Record<string, string> = {
    homepage: "journey_homepage",
    product: "journey_product",
    pricing: "journey_pricing",
    cart: "journey_cart",
    checkout: "journey_checkout",
    thank_you: "journey_confirmation",
  };
  const seen = new Set<string>();
  for (const p of commercialAdjusted) {
    const swatch = swatchByPageType[p.pageType];
    if (swatch && !seen.has(swatch)) {
      seen.add(swatch);
      legendNodes.push({ labelKey: swatch, swatch });
    }
  }
  if (nodes.some((n) => n.type === "journey_other_events")) {
    legendNodes.push({ labelKey: "journey_other_events", swatch: "journey_other_events" });
  }
  if (nodes.some((n) => n.type === "journey_dropoff")) {
    legendNodes.push({ labelKey: "journey_dropoff", swatch: "journey_dropoff" });
  }
  if (nodes.some((n) => n.type === "journey_support")) {
    legendNodes.push({ labelKey: "journey_support", swatch: "journey_support" });
  }

  const legendEdges: { labelKey: string; swatch: string }[] = [];
  if (edges.some((e) => e.type === "transition")) {
    legendEdges.push({ labelKey: "transition", swatch: "transition" });
  }
  if (edges.some((e) => e.type === "redirect")) {
    legendEdges.push({ labelKey: "redirect", swatch: "redirect" });
  }

  // Wave 7.10: Apply dagre for optimal layout
  if (nodes.length > 0) {
    applyDagreLayout(nodes, edges, { direction: "LR", rankSeparation: 300 });
  }

  return {
    id: "user_journey",
    name: "User Journey",
    type: "user_journey",
    nodes,
    edges,
    legend: {
      nodes: legendNodes as MapDefinition["legend"]["nodes"],
      edges: legendEdges as MapDefinition["legend"]["edges"],
    },
    metadata: {
      mode: "demo",
      pageCount: commercialAdjusted.length + support.length,
      relationCount: edges.length,
      filters,
    },
  };
}
