import type { FindingProjection } from "./types";

const SEVERITY_RANK: Record<string, number> = {
	critical: 4,
	high: 3,
	medium: 2,
	low: 1,
	none: 0,
};

/**
 * Collapse findings that share a key into one. Two entries under one
 * key are the same problem to every screen that lists or links to it,
 * and its money would be summed twice.
 *
 * Strategy: keep the highest-severity finding (ties: highest
 * confidence). Merge distinct surfaces from all duplicates into a
 * single comma-separated string so the row records every place the
 * issue was detected.
 */
export function mergeDuplicates(
	findings: FindingProjection[],
	keyOf: (f: FindingProjection) => string,
): FindingProjection[] {
	const byKey = new Map<string, FindingProjection>();
	const surfacesByKey = new Map<string, Set<string>>();

	for (const f of findings) {
		const key = keyOf(f);
		// Track unique surfaces seen for this key.
		const surfaces = surfacesByKey.get(key) ?? new Set<string>();
		if (f.surface) {
			for (const s of f.surface.split(",").map((x) => x.trim())) {
				if (s) surfaces.add(s);
			}
		}
		surfacesByKey.set(key, surfaces);

		const existing = byKey.get(key);
		if (!existing) {
			byKey.set(key, f);
			continue;
		}
		const newRank = SEVERITY_RANK[f.severity] ?? 0;
		const oldRank = SEVERITY_RANK[existing.severity] ?? 0;
		if (newRank > oldRank) {
			byKey.set(key, f);
		} else if (newRank === oldRank && f.confidence > existing.confidence) {
			byKey.set(key, f);
		}
	}

	const out: FindingProjection[] = [];
	for (const [key, winner] of byKey) {
		const surfaces = surfacesByKey.get(key);
		if (surfaces && surfaces.size > 1) {
			out.push({ ...winner, surface: Array.from(surfaces).join(", ") });
		} else {
			out.push(winner);
		}
	}
	return out;
}
