import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/libs/auth";
import { resolveOrgContext } from "@/libs/resolve-org";
import { checkRateLimit } from "@/libs/limiter";

// ──────────────────────────────────────────────
// The customer's own answer to "which page sells what".
//
// The statement reads it back in /api/traffic-statement, which is the
// only place it is used.
// ──────────────────────────────────────────────

const MAX_NAME = 60;
const MAX_PATH = 500;
const MAX_PER_SAVE = 500;
const MAX_PER_ENVIRONMENT = 2000;

async function access() {
	const session = await getServerSession(authOptions);
	if (!session?.user) {
		return { denied: NextResponse.json({ message: "Unauthorized" }, { status: 401 }) };
	}
	const { envId } = await resolveOrgContext();
	if (!envId) {
		return { denied: NextResponse.json({ message: "no environment" }, { status: 404 }) };
	}
	return { envId };
}

/** Null when any entry is not one we could have offered. */
function readPages(body: unknown): Map<string, string> | null {
	const list = (body as { pages?: unknown } | null)?.pages;
	if (!Array.isArray(list) || list.length === 0 || list.length > MAX_PER_SAVE) return null;
	const out = new Map<string, string>();
	for (const entry of list) {
		const { path, product } = (entry ?? {}) as Record<string, unknown>;
		if (typeof path !== "string" || typeof product !== "string") return null;
		const name = product.replace(/\s+/g, " ").trim();
		if (!path.startsWith("/") || path.length > MAX_PATH || name.length > MAX_NAME) return null;
		out.set(path, name);
	}
	return out;
}

/** `{ pages: [{ path, product }] }`. An empty product means "not one". */
export async function POST(request: Request) {
	const limited = await checkRateLimit(60, 60_000);
	if (limited) return limited;
	const gate = await access();
	if ("denied" in gate) return gate.denied;
	const pages = readPages(await request.json().catch(() => null));
	if (!pages) return NextResponse.json({ message: "invalid pages" }, { status: 400 });

	const { envId } = gate;
	const { prisma } = await import("@/libs/prismaDb");
	try {
		const others = await prisma.trafficProductPage.count({
			where: { envId, path: { notIn: [...pages.keys()] } },
		});
		if (others + pages.size > MAX_PER_ENVIRONMENT) {
			return NextResponse.json({ message: "too many pages" }, { status: 400 });
		}
		await prisma.$transaction([
			prisma.trafficProductPage.deleteMany({
				where: { envId, path: { in: [...pages.keys()] } },
			}),
			prisma.trafficProductPage.createMany({
				data: [...pages].map(([path, product]) => ({ envId, path, product })),
			}),
		]);
		return NextResponse.json({ ok: true });
	} catch (err) {
		console.error("[traffic-products]", err);
		return NextResponse.json({ message: "Failed to save" }, { status: 500 });
	}
}

/** Back to what we suggest from the addresses. */
export async function DELETE() {
	const limited = await checkRateLimit(60, 60_000);
	if (limited) return limited;
	const gate = await access();
	if ("denied" in gate) return gate.denied;
	const { prisma } = await import("@/libs/prismaDb");
	await prisma.trafficProductPage.deleteMany({ where: { envId: gate.envId } });
	return NextResponse.json({ ok: true });
}
