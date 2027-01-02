import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/libs/auth";
import { prisma } from "@/libs/prismaDb";
import { withErrorTracking } from "@/libs/error-tracker";
import { encryptConfig } from "@/libs/integration-crypto";
import { syncMetaAdsInBackground } from "@/libs/meta-ads-sync";
import { verifyMetaAdsConnection } from "../../../../workers/meta-ads/poller";
import { verifyGoogleAdsConnection } from "../../../../workers/google-ads/poller";
import { verifyStripeConnection } from "../../../../workers/stripe/poller";
import { z } from "zod";
import { blockIfImpersonating } from "@/libs/impersonation-guard";

// ──────────────────────────────────────────────
// Integrations — POST (connect) + GET (list) + DELETE (disconnect)
// ──────────────────────────────────────────────

const SUPPORTED_PROVIDERS = ["shopify", "nuvemshop", "stripe", "meta_ads", "google_ads"] as const;

// ── Authorization helper ─────────────────────

async function verifyEnvironmentAccess(
  userId: string,
  environmentId: string,
): Promise<{ ok: boolean; message: string; organizationId?: string }> {
  const environment = await prisma.environment.findUnique({
    where: { id: environmentId },
    select: { organizationId: true },
  });

  if (!environment) {
    return { ok: false, message: "Environment not found" };
  }

  const membership = await prisma.membership.findUnique({
    where: {
      userId_organizationId: {
        userId,
        organizationId: environment.organizationId,
      },
    },
  });

  if (!membership) {
    return { ok: false, message: "You do not have access to this environment" };
  }

  return { ok: true, message: "OK", organizationId: environment.organizationId };
}

// ── Shopify connection verification ──────────

async function verifyShopifyConnection(config: Record<string, string>): Promise<{ ok: boolean; error?: string }> {
  const { store_url, access_token } = config;

  if (!store_url || !access_token) {
    return { ok: false, error: "store_url and access_token are required for Shopify" };
  }

  // Normalize store URL: ensure it has the myshopify.com domain format
  const normalizedUrl = store_url.replace(/\/+$/, "");
  const shopUrl = `${normalizedUrl}/admin/api/2024-01/shop.json`;

  try {
    const res = await fetch(shopUrl, {
      method: "GET",
      headers: {
        "X-Shopify-Access-Token": access_token,
        "Content-Type": "application/json",
      },
      signal: AbortSignal.timeout(10_000),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => "");
      if (res.status === 401 || res.status === 403) {
        return { ok: false, error: "Invalid Shopify access token" };
      }
      return { ok: false, error: `Shopify API returned ${res.status}: ${body.slice(0, 200)}` };
    }

    return { ok: true };
  } catch (err: any) {
    if (err.name === "TimeoutError" || err.name === "AbortError") {
      return { ok: false, error: "Shopify API request timed out" };
    }
    return { ok: false, error: `Failed to reach Shopify: ${err.message}` };
  }
}

// ── Nuvemshop connection verification ────────

async function verifyNuvemshopConnection(config: Record<string, string>): Promise<{ ok: boolean; error?: string }> {
  const { store_id, access_token } = config;

  if (!store_id || !access_token) {
    return { ok: false, error: "store_id and access_token are required for Nuvemshop" };
  }

  const storeUrl = `https://api.nuvemshop.com.br/v1/${store_id}/store`;

  try {
    const res = await fetch(storeUrl, {
      method: "GET",
      headers: {
        "Authentication": `bearer ${access_token}`,
        "User-Agent": "Vestigio (support@vestigio.io)",
        "Content-Type": "application/json",
      },
      signal: AbortSignal.timeout(10_000),
    });

    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        return { ok: false, error: "Token de acesso Nuvemshop inválido" };
      }
      return { ok: false, error: `Nuvemshop API retornou ${res.status}` };
    }

    return { ok: true };
  } catch (err: any) {
    if (err.name === "TimeoutError" || err.name === "AbortError") {
      return { ok: false, error: "Nuvemshop API request timed out" };
    }
    return { ok: false, error: `Falha ao conectar com Nuvemshop: ${err.message}` };
  }
}

// ── Meta Ads connection verification ─────────

async function verifyMetaAdsConnectionWrapper(
  config: Record<string, string>,
): Promise<{ ok: boolean; error?: string }> {
  const { access_token, ad_account_id } = config;

  if (!access_token || !ad_account_id) {
    return {
      ok: false,
      error: "access_token and ad_account_id are required for Meta Ads",
    };
  }

  return verifyMetaAdsConnection({ access_token, ad_account_id });
}

// ── Google Ads connection verification ───────

async function verifyGoogleAdsConnectionWrapper(
  config: Record<string, string>,
): Promise<{ ok: boolean; error?: string }> {
  const required = [
    "developer_token",
    "client_id",
    "client_secret",
    "refresh_token",
    "customer_id",
  ];
  for (const key of required) {
    if (!config[key]) {
      return { ok: false, error: `${key} is required for Google Ads` };
    }
  }

  return verifyGoogleAdsConnection({
    developer_token: config.developer_token,
    client_id: config.client_id,
    client_secret: config.client_secret,
    refresh_token: config.refresh_token,
    customer_id: config.customer_id,
    login_customer_id: config.login_customer_id || undefined,
  });
}

// ── Stripe connection verification ──────────

async function verifyStripeConnectionWrapper(
  config: Record<string, string>,
): Promise<{ ok: boolean; error?: string }> {
  const { access_token, stripe_user_id } = config;

  if (!access_token || !stripe_user_id) {
    return {
      ok: false,
      error: "access_token and stripe_user_id are required for Stripe",
    };
  }

  return verifyStripeConnection({ access_token, stripe_user_id });
}

// ── Schemas ──────────────────────────────────

const connectSchema = z.object({
  environmentId: z.string().min(1),
  provider: z.enum(SUPPORTED_PROVIDERS),
  config: z.record(z.string(), z.string()).refine(
    (val) => Object.keys(val).length > 0,
    { message: "config must contain at least one key" },
  ),
});

const disconnectSchema = z.object({
  environmentId: z.string().min(1),
  provider: z.enum(SUPPORTED_PROVIDERS),
});

// ── POST — Connect an integration ────────────

export const POST = withErrorTracking(async function POST(request: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user) {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  }

  const userId = (session.user as any).id;
  if (!userId) {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  }

  const body = await request.json();
  const res = connectSchema.safeParse(body);

  if (!res.success) {
    return NextResponse.json(
      { message: "Invalid payload", errors: res.error.flatten().fieldErrors },
      { status: 400 },
    );
  }

  const { environmentId, provider, config } = res.data;

  const accessCheck = await verifyEnvironmentAccess(userId, environmentId);
  if (!accessCheck.ok) {
    return NextResponse.json({ message: accessCheck.message }, { status: 403 });
  }

  // Encrypt the credentials
  const encryptedConfig = encryptConfig(config);

  // Upsert the integration connection
  const connection = await prisma.integrationConnection.upsert({
    where: {
      environmentId_provider: { environmentId, provider },
    },
    update: {
      config: encryptedConfig,
      status: "pending",
      syncError: null,
    },
    create: {
      environmentId,
      provider,
      config: encryptedConfig,
      status: "pending",
    },
  });

  // Verify connection for supported providers
  let verificationResult: { ok: boolean; error?: string } = { ok: true };

  if (provider === "shopify") {
    verificationResult = await verifyShopifyConnection(config);
  } else if (provider === "nuvemshop") {
    verificationResult = await verifyNuvemshopConnection(config);
  } else if (provider === "meta_ads") {
    verificationResult = await verifyMetaAdsConnectionWrapper(config);
  } else if (provider === "google_ads") {
    verificationResult = await verifyGoogleAdsConnectionWrapper(config);
  } else if (provider === "stripe") {
    verificationResult = await verifyStripeConnectionWrapper(config);
  }

  // Update status based on verification
  const updatedConnection = await prisma.integrationConnection.update({
    where: { id: connection.id },
    data: {
      status: verificationResult.ok ? "connected" : "error",
      syncError: verificationResult.ok ? null : verificationResult.error,
    },
  });

  if (provider === "meta_ads" && verificationResult.ok) {
    syncMetaAdsInBackground(prisma, updatedConnection);
  }

  return NextResponse.json(
    {
      status: updatedConnection.status,
      provider: updatedConnection.provider,
      installed_at: updatedConnection.installedAt,
      ...(updatedConnection.syncError ? { message: updatedConnection.syncError } : {}),
    },
    { status: verificationResult.ok ? 201 : 200 },
  );
}, { endpoint: "/api/integrations", method: "POST" });

/** A week without a single visit means the code left the site. */
const PIXEL_SILENT_MS = 7 * 24 * 60 * 60 * 1000;

/** Newest visit the pixel sent: raw events are only kept until they are
 *  grouped into visits, so both places are looked at. */
async function lastPixelVisit(envId: string): Promise<Date | null> {
  const newest = {
    where: { envId },
    orderBy: { receivedAt: "desc" as const },
    select: { receivedAt: true },
  };
  const [event, visit] = await Promise.all([
    prisma.rawBehavioralEvent.findFirst(newest),
    prisma.behavioralSessionAggregate.findFirst(newest),
  ]);
  const times = [event, visit].flatMap((r) => (r ? [r.receivedAt.getTime()] : []));
  return times.length ? new Date(Math.max(...times)) : null;
}

function tokenLife(syncMetadata: string | null) {
  try {
    const meta = JSON.parse(syncMetadata || "{}");
    return { tokenType: meta.token_type ?? null, tokenExpiresAt: meta.token_expires_at ?? null };
  } catch {
    return {};
  }
}

// ── GET — List integrations ──────────────────

export const GET = withErrorTracking(async function GET(request: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user) {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  }

  const userId = (session.user as any).id;
  if (!userId) {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const environmentId = searchParams.get("environment_id");

  if (!environmentId) {
    return NextResponse.json({ message: "environment_id query param is required" }, { status: 400 });
  }

  const accessCheck = await verifyEnvironmentAccess(userId, environmentId);
  if (!accessCheck.ok) {
    return NextResponse.json({ message: accessCheck.message }, { status: 403 });
  }

  const [integrations, pixelLastVisit] = await Promise.all([
    prisma.integrationConnection.findMany({
      where: { environmentId },
      orderBy: { createdAt: "desc" },
    }),
    lastPixelVisit(environmentId),
  ]);

  return NextResponse.json({
    integrations: [
      ...integrations.map((ic) => ({
        id: ic.id,
        provider: ic.provider,
        status: ic.status,
        syncError: ic.syncError,
        installedAt: ic.installedAt,
        lastSyncedAt: ic.lastSyncedAt,
        createdAt: ic.createdAt,
        ...(ic.provider === "meta_ads" ? tokenLife(ic.syncMetadata) : {}),
        // NEVER return decrypted config/tokens
      })),
      // The pixel has no connection row: it is connected when visits arrive.
      ...(pixelLastVisit
        ? [{
            provider: "pixel",
            status: Date.now() - pixelLastVisit.getTime() < PIXEL_SILENT_MS ? "connected" : "error",
            lastSyncedAt: pixelLastVisit,
          }]
        : []),
    ],
  });
}, { endpoint: "/api/integrations", method: "GET" });

// ── DELETE — Disconnect an integration ───────

export const DELETE = withErrorTracking(async function DELETE(request: Request) {
  const impersonationBlock = await blockIfImpersonating();
  if (impersonationBlock) return impersonationBlock;

  const session = await getServerSession(authOptions);
  if (!session?.user) {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  }

  const userId = (session.user as any).id;
  if (!userId) {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  }

  const body = await request.json();
  const res = disconnectSchema.safeParse(body);

  if (!res.success) {
    return NextResponse.json(
      { message: "Invalid payload", errors: res.error.flatten().fieldErrors },
      { status: 400 },
    );
  }

  const { environmentId, provider } = res.data;

  const accessCheck = await verifyEnvironmentAccess(userId, environmentId);
  if (!accessCheck.ok) {
    return NextResponse.json({ message: accessCheck.message }, { status: 403 });
  }

  const existing = await prisma.integrationConnection.findUnique({
    where: { environmentId_provider: { environmentId, provider } },
  });

  if (!existing) {
    return NextResponse.json({ message: "Integration not found" }, { status: 404 });
  }

  // Best-effort vendor-side revoke BEFORE clearing local state. If
  // this fails we still complete the local disconnect (the operator
  // clicked "disconnect" and expects the button to work), but log
  // the residual "still valid at vendor" state so ops can retry.
  // See src/libs/integration-revoke.ts for per-provider mechanics.
  const { revokeAtProvider } = await import("@/libs/integration-revoke");
  const revoke = await revokeAtProvider(provider, existing.config || "");
  if (!revoke.ok) {
    console.warn(
      `[integrations/disconnect] provider revoke failed provider=${provider} env=${environmentId} reason=${revoke.reason ?? "unknown"} attempted=${revoke.attempted}`,
    );
  }

  await prisma.integrationConnection.update({
    where: { id: existing.id },
    data: {
      status: "disconnected",
      config: "", // clear encrypted credentials
      syncError: null,
    },
  });

  return NextResponse.json({
    message: "Integration disconnected",
    vendorRevoke: revoke,
  });
}, { endpoint: "/api/integrations", method: "DELETE" });
