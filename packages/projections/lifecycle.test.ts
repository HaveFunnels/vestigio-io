import { describe, expect, it } from "vitest";
import { actionsOfCarried, addCarried } from "./carry-forward";
import { applyLifecycle, makeIdentityKey, type PriorFindingState } from "./lifecycle";
import { mergeDuplicates } from "./merge-duplicates";
import type { FindingProjection } from "./types";

const OLD = "2026-12-20T00:00:00.000Z";
const now = new Date("2027-01-02T00:00:00.000Z");

const finding = (key: string, over: Record<string, unknown> = {}) =>
	({
		id: `finding_${key}`,
		inference_key: key,
		title: key,
		surface: "/cart",
		polarity: "negative",
		severity: "high",
		confidence: 80,
		status: "created",
		status_changed_at: now.toISOString(),
		cycles_seen: 1,
		change_class: null,
		impact: { midpoint: 100, monthly_range: { min: 50, max: 150 } },
		action_refs: [],
		workspace_refs: [],
		...over,
	}) as unknown as FindingProjection;

const prior = (...findings: FindingProjection[]) =>
	new Map<string, PriorFindingState>(
		findings.map((f) => [
			makeIdentityKey(f),
			{
				inference_key: f.inference_key,
				surface: f.surface,
				status: f.status,
				cycles_seen: f.cycles_seen,
				confidence: f.confidence,
				projection: f,
			},
		]),
	);

const short = { comprehensive: false, now };
const whole = { comprehensive: true, now };

describe("a problem that is still there", () => {
	it("is the same one when the table had joined its pages", () => {
		const r = applyLifecycle(
			[finding("k", { surface: "/cart" })],
			prior(finding("k", { surface: "/cart, /pricing", cycles_seen: 2, status_changed_at: OLD })),
			whole,
		);
		expect(r.resolved).toEqual([]);
		expect(r.matched).toBe(1);
		expect(r.findings[0]).toMatchObject({ status: "confirmed", cycles_seen: 3 });
	});

	it("keeps the date it changed for the last time", () => {
		const r = applyLifecycle(
			[finding("k")],
			prior(finding("k", { status: "confirmed", cycles_seen: 5, status_changed_at: OLD })),
			whole,
		);
		expect(r.findings[0].status_changed_at).toBe(OLD);
	});

	it("is a regression only after a cycle saw it gone", () => {
		const r = applyLifecycle([finding("k")], prior(finding("k", { status: "resolved" })), short);
		expect(r.findings[0].status).toBe("regressed");
	});
});

describe("a problem that is not in this cycle", () => {
	const before = prior(
		finding("k", { status: "confirmed", cycles_seen: 4, status_changed_at: OLD, change_class: "new_issue" }),
	);

	it("is solved when the whole site was read", () => {
		const r = applyLifecycle([], before, whole);
		expect(r.carried).toEqual([]);
		expect(r.resolved[0]).toMatchObject({ status: "resolved", cycles_seen: 4 });
	});

	it("stays open, and is no news, when only a few pages were read", () => {
		const r = applyLifecycle([], before, short);
		expect(r.resolved).toEqual([]);
		expect(r.carried[0]).toMatchObject({
			status: "confirmed",
			cycles_seen: 4,
			status_changed_at: OLD,
			change_class: "stable_risk",
		});
	});

	it("leaves without a win when the detector takes it back", () => {
		const r = applyLifecycle([], before, { ...whole, outcomeFor: () => "withdrawn" });
		expect([...r.resolved, ...r.carried]).toEqual([]);
	});

	it("is not solved a second time", () => {
		const r = applyLifecycle([], prior(finding("k", { status: "resolved" })), whole);
		expect([...r.resolved, ...r.carried]).toEqual([]);
	});
});

describe("what a short cycle did not look at", () => {
	const ws = { id: "ws_1", name: "Revenue", type: "core" };
	const carried = finding("old", {
		impact: { midpoint: 300, monthly_range: { min: 200, max: 400 } },
		workspace_refs: [ws],
	});
	const action = (id: string, midpoint: number, ...inference_keys: string[]) =>
		({ id, inference_keys, confidence: 80, severity: "high", impact: { midpoint } }) as any;

	it("is written with its fix, its area and its money", () => {
		const fresh = finding("new", { workspace_refs: [ws] });
		const projections: any = {
			findings: [fresh],
			actions: [action("act_new", 100)],
			workspaces: [
				{ ...ws, findings: [fresh], summary: { currency: "BRL", issue_count: 1 } },
				{ id: "ws_2", findings: [], summary: { issue_count: 0 } },
			],
		};
		addCarried(projections, [carried], [action("act_old", 300)]);

		expect(projections.findings.map((f: any) => f.inference_key)).toEqual(["old", "new"]);
		expect(projections.actions.map((a: any) => a.id)).toEqual(["act_old", "act_new"]);
		expect(projections.workspaces[0].summary).toEqual({
			currency: "BRL",
			total_loss_range: { min: 250, max: 550 },
			total_loss_mid: 400,
			top_issues: ["old", "new"],
			confidence: 80,
			issue_count: 2,
		});
		expect(projections.workspaces[1].summary.issue_count).toBe(0);
	});

	it("brings back only the fixes that are missing and still needed", () => {
		const previous = [
			action("missing", 1, "old", "other"),
			action("same_id", 1, "old"),
			action("same_problem", 1, "old", "fresh"),
			action("half_solved", 1, "old", "gone"),
			action("unrelated", 1, "other"),
			action("routine", 1),
		];
		const now = [action("same_id", 1, "x"), action("renumbered", 1, "fresh", "old")];
		const back = actionsOfCarried([carried], [finding("gone")], now, previous);
		expect(back.map((a) => a.id)).toEqual(["missing"]);
	});
});

it("counts the same problem on two pages once, and names both", () => {
	const merged = mergeDuplicates(
		[finding("k", { surface: "/a" }), finding("k", { surface: "/b" }), finding("z")],
		(f) => f.id,
	);
	expect(merged.map((f) => f.surface)).toEqual(["/a, /b", "/cart"]);
});
