import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const connect = vi.fn();
vi.mock("ioredis", () => ({
	default: class {
		status = "ready";
		on() {}
		disconnect() {}
		connect = connect;
	},
}));

describe("redis singleton", () => {
	beforeEach(() => {
		vi.resetModules();
		vi.useFakeTimers();
		vi.spyOn(console, "error").mockImplementation(() => {});
		delete (globalThis as any).__vestigioRedis;
		process.env.REDIS_URL = "redis://x";
		connect.mockReset();
	});
	afterEach(() => {
		vi.useRealTimers();
		delete process.env.REDIS_URL;
	});

	it("is shared by separately bundled copies of the module", async () => {
		connect.mockResolvedValue(undefined);
		const boot = await import("./redis");
		await boot.initRedis();
		vi.resetModules();
		const route = await import("./redis");
		expect(route.getRedis()).not.toBeNull();
	});

	it("retries after a failed connect instead of giving up for good", async () => {
		connect.mockRejectedValueOnce(new Error("ENOTFOUND")).mockResolvedValue(undefined);
		const r = await import("./redis");
		expect(await r.initRedis()).toBe(false);
		expect(await r.getRedisAsync()).toBeNull();
		vi.advanceTimersByTime(11_000);
		expect(await r.getRedisAsync()).not.toBeNull();
	});
});
