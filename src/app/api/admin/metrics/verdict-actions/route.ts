import { withErrorTracking } from "@/libs/error-tracker";
import { prisma } from "@/libs/prismaDb";
import { requireAdmin } from "@/libs/require-admin";
import { NextResponse } from "next/server";
import { countVerdictsActedOn } from "../../../../../../packages/strategy-plan/sections/traffic-fixes";

// GET /api/admin/metrics/verdict-actions
// How many of our recommendations became an action. The one number.
export const GET = withErrorTracking(
	async function GET() {
		const gate = await requireAdmin();
		if (gate.denied) return gate.denied;
		return NextResponse.json(await countVerdictsActedOn(prisma));
	},
	{ endpoint: "/api/admin/metrics/verdict-actions", method: "GET" },
);
