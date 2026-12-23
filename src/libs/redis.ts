// ──────────────────────────────────────────────
// Redis Client Singleton
//
// Uses dynamic import to avoid bundling ioredis
// (which depends on Node.js builtins: stream, crypto, dns, net)
// into the client-side webpack bundle.
//
// Graceful: returns null if REDIS_URL is not set
// or if the connection fails. Callers must always
// handle the null case.
//
// Never throws. Never crashes the app. But it does say so: a
// configured Redis that cannot be reached is logged, because for six
// months of 2026 the web process ran without a connection, every
// audit silently fell back to running inside the web server, and no
// line anywhere mentioned Redis.
// ──────────────────────────────────────────────

interface RedisState {
  client: any;
  initPromise: Promise<any> | null;
  /** Epoch ms of the last failed connect; 0 when none. */
  failedAt: number;
  lastErrorLogAt: number;
}

// Held on globalThis, not in module scope. Next bundles this module
// into more than one chunk (instrumentation and route handlers are
// separate layers), so a module-level singleton connected at boot is
// invisible to the API routes.
const globalForRedis = globalThis as unknown as { __vestigioRedis?: RedisState };
const state: RedisState = (globalForRedis.__vestigioRedis ??= {
  client: null,
  initPromise: null,
  failedAt: 0,
  lastErrorLogAt: 0,
});

/** After a failed connect, wait this long before trying again. A
 *  failure used to be permanent for the life of the process. */
const RECONNECT_COOLDOWN_MS = 10_000;
const ERROR_LOG_INTERVAL_MS = 60_000;

function logRedisError(message: string): void {
  const now = Date.now();
  if (now - state.lastErrorLogAt < ERROR_LOG_INTERVAL_MS) return;
  state.lastErrorLogAt = now;
  console.error(`[Redis] ${message}`);
}

async function createRedisClient(): Promise<any> {
  const url = process.env.REDIS_URL;
  if (!url) return null;

  try {
    const { default: Redis } = await import("ioredis");
    const client = new Redis(url, {
      maxRetriesPerRequest: 3,
      connectTimeout: 5_000,
      lazyConnect: true,
      // Never give up: commands still fail fast through
      // maxRetriesPerRequest, but the client has to come back on its
      // own once Redis does.
      retryStrategy(times: number) {
        return Math.min(times * 200, 5_000);
      },
      reconnectOnError(err: Error) {
        const targetErrors = ["READONLY", "ECONNRESET", "ETIMEDOUT"];
        return targetErrors.some((e) => err.message.includes(e));
      },
    });

    client.on("error", (err: Error) => logRedisError(err.message));

    try {
      await client.connect();
    } catch (err) {
      client.disconnect();
      throw err;
    }
    state.failedAt = 0;
    return client;
  } catch (err) {
    logRedisError(
      `connect failed: ${err instanceof Error ? err.message : "unknown"}`,
    );
    state.failedAt = Date.now();
    return null;
  }
}

/**
 * Get Redis client. Returns null if unavailable.
 * First call initializes the connection asynchronously.
 */
export async function getRedisAsync(): Promise<any> {
  if (state.client) return state.client;
  if (state.initPromise) return state.initPromise;
  if (state.failedAt && Date.now() - state.failedAt < RECONNECT_COOLDOWN_MS) {
    return null;
  }

  state.initPromise = createRedisClient().then((client) => {
    state.client = client;
    state.initPromise = null;
    return client;
  });
  return state.initPromise;
}

/**
 * Get Redis client synchronously. Returns null if not yet connected.
 * Use getRedisAsync() when possible.
 */
export function getRedis(): any {
  return state.client;
}

/**
 * Initialize Redis (call once at startup). Returns whether it connected.
 */
export async function initRedis(): Promise<boolean> {
  return !!(await getRedisAsync());
}

/**
 * Check if Redis is available and connected.
 */
export function isRedisAvailable(): boolean {
  if (!state.client) return false;
  return state.client.status === "ready" || state.client.status === "connect";
}

/**
 * Check if REDIS_URL is configured (even if not yet connected).
 */
export function isRedisConfigured(): boolean {
  return !!process.env.REDIS_URL;
}

/**
 * Safely execute a Redis command. Returns null on any error.
 */
export async function safeRedisCall<T>(
  fn: (client: any) => Promise<T>,
): Promise<T | null> {
  const client = await getRedisAsync();
  if (!client) return null;
  try {
    return await fn(client);
  } catch (err) {
    console.warn(
      `[Redis] Command failed: ${err instanceof Error ? err.message : "unknown"}`,
    );
    return null;
  }
}

/**
 * Disconnect Redis client.
 */
export function disconnectRedis(): void {
  if (state.client) {
    state.client.disconnect();
    state.client = null;
  }
  state.initPromise = null;
  state.failedAt = 0;
}

export function resetRedisState(): void {
  disconnectRedis();
}
