import type { PrismaClient } from "@prisma/client";
import { decryptConfig, encryptConfig } from "@/libs/integration-crypto";
import { metaSyncMetadata } from "../../packages/integrations/ad-spend-summary";
import { pollMetaAdsData, type MetaAdsPollResult } from "../../workers/meta-ads/poller";

/**
 * Reads a connected Meta account and stores what came back.
 *
 * One path for the nightly cycle, the "sync now" button and the first read
 * right after connecting. They used to be three, and the button never
 * renewed the token while the cycle never kept the campaigns.
 */
export async function syncMetaAdsConnection(
	prisma: PrismaClient,
	connection: {
		id: string;
		environmentId: string;
		config: string;
		syncMetadata: string | null;
	},
): Promise<MetaAdsPollResult> {
	const config = decryptConfig(connection.config);
	const firstVisit = await prisma.behavioralSessionAggregate.findFirst({
		where: { envId: connection.environmentId },
		orderBy: { startedAt: "asc" },
		select: { startedAt: true },
	});

	const result = await pollMetaAdsData({
		access_token: config.access_token,
		ad_account_id: config.ad_account_id,
		token_issued_at: config.token_issued_at ? Number(config.token_issued_at) : undefined,
		token_expires_in_sec: config.token_expires_in_sec
			? Number(config.token_expires_in_sec)
			: undefined,
		pixel_since: firstVisit?.startedAt ?? null,
	});

	const token = result.refreshed_token ?? null;
	const issuedAt = token?.token_issued_at ?? Number(config.token_issued_at);
	const expiresIn = token?.token_expires_in_sec ?? Number(config.token_expires_in_sec);
	const tokenExpiresAt = issuedAt && expiresIn ? issuedAt + expiresIn * 1000 : null;

	await prisma.integrationConnection.update({
		where: { id: connection.id },
		data: {
			...(token
				? {
						config: encryptConfig({
							...config,
							access_token: token.access_token,
							token_issued_at: String(token.token_issued_at),
							token_expires_in_sec: String(token.token_expires_in_sec),
						}),
					}
				: {}),
			// Only a refused token needs a person. "error" takes the account
			// out of the nightly cycle, so one timeout used to end the
			// integration for good.
			status: result.auth_failed ? "error" : "connected",
			syncError: result.errors.find((e) => !e.startsWith("token_refresh_warning:")) ?? null,
			...(result.failed
				? {}
				: {
						lastSyncedAt: new Date(),
						syncMetadata: metaSyncMetadata(
							connection.syncMetadata,
							result.data,
							tokenExpiresAt,
						),
					}),
		},
	});
	return result;
}

/** First read right after connecting, so the numbers do not wait for the
 *  nightly cycle. Nobody waits for it, and a failure is retried there. */
export function syncMetaAdsInBackground(
	prisma: PrismaClient,
	connection: Parameters<typeof syncMetaAdsConnection>[1],
): void {
	void syncMetaAdsConnection(prisma, connection).catch((err) =>
		console.error("[meta-ads-sync] first read failed", err),
	);
}
