import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { notifyOrganization, notifyUser, prisma } = vi.hoisted(() => ({
	notifyOrganization: vi.fn(),
	notifyUser: vi.fn(),
	prisma: {
		membership: { findFirst: vi.fn(async () => ({ organizationId: "org_1" })) },
		user: { findUnique: vi.fn(async () => ({ locale: "pt-BR" })), findMany: vi.fn(async () => []) },
		notificationLog: { findFirst: vi.fn(async () => null) },
		environment: { findMany: vi.fn(async () => []) },
		userAction: {
			findMany: vi.fn(async () => [
				{
					id: "act_1",
					findingId: "f_1",
					baselineImpactMidpoint: 100,
					baselineCycleRef: "audit_cycle:old",
					title: "Frete escondido",
					createdByUserId: "u_1",
				},
			]),
			update: vi.fn(async () => ({})),
		},
		finding: {
			findMany: vi.fn(async ({ where }: any) => {
				if (where.id) return [{ id: "f_1", inferenceKey: "k", createdAt: new Date(2027, 0, 1) }];
				if (where.inferenceKey) {
					return [{ inferenceKey: "k", status: "resolved", changeClass: null, createdAt: new Date(2027, 0, 2) }];
				}
				return [];
			}),
		},
	},
}));

vi.mock("@/libs/prismaDb", () => ({ prisma }));
vi.mock("./prismaDb", () => ({ prisma }));
vi.mock("@prisma/client", () => ({
	PrismaClient: class {
		constructor() {
			return prisma;
		}
	},
}));
vi.mock("@/libs/notifications", () => ({
	notifyOrganization,
	notifyUser,
	renderBrandedEmail: () => "<p/>",
	escapeHtml: (s: string) => s,
}));

import { runAttributionConfirmation } from "./attribution-confirmation";
import { sendDailyDigests } from "./cycle-digest";
import {
	triggerIncidentNotifications,
	triggerRegressionNotifications,
} from "./notification-triggers";
import { runMonthlyValueCaughtPass } from "./value-caught-monthly";

const finding = { id: "f_1", title: "Checkout quebrado", severity: "critical", inference_key: "k" };
const incident = () =>
	triggerIncidentNotifications({ userId: "u_1", domain: "loja.com", findings: [finding] });
const regression = () =>
	triggerRegressionNotifications({ userId: "u_1", domain: "loja.com", regressions: [finding] });
const attribution = () =>
	runAttributionConfirmation({
		cycleId: "new",
		environmentId: "env_1",
		cycleRef: "audit_cycle:new",
		organizationId: "org_1",
		domain: "loja.com",
	});

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllEnvs());

describe("the old engine's emails", () => {
	it("send nothing by default", async () => {
		vi.stubEnv("OLD_ENGINE_EMAILS_ENABLED", "");
		await incident();
		await regression();
		await sendDailyDigests();
		await runMonthlyValueCaughtPass(new Date(2027, 0, 2));
		await attribution();
		expect(notifyOrganization).not.toHaveBeenCalled();
		expect(notifyUser).not.toHaveBeenCalled();
		// Neither cron so much as looks for environments to write to.
		expect(prisma.environment.findMany).not.toHaveBeenCalled();
	});

	it("still records a confirmed fix, it just does not write about it", async () => {
		vi.stubEnv("OLD_ENGINE_EMAILS_ENABLED", "");
		const r = await attribution();
		expect(r.confirmed).toBe(1);
		expect(prisma.userAction.update).toHaveBeenCalledOnce();
	});

	it("come back with the variable, so the silence above is the gate", async () => {
		vi.stubEnv("OLD_ENGINE_EMAILS_ENABLED", "true");
		await incident();
		await regression();
		await attribution();
		expect(notifyOrganization).toHaveBeenCalledTimes(3);
		await sendDailyDigests();
		await runMonthlyValueCaughtPass(new Date(2027, 0, 2));
		expect(prisma.environment.findMany).toHaveBeenCalledTimes(2);
	});

	it("do not take the weekly traffic alert down with them", () => {
		const src = readFileSync(join(process.cwd(), "src/libs/traffic-move-alert.ts"), "utf8");
		expect(src).not.toContain("old-engine-emails");
		expect(src).toContain('event: "regression"');
	});
});
