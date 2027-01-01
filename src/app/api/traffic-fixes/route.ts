import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/libs/auth";
import { resolveOrgContext } from "@/libs/resolve-org";
import { checkRateLimit } from "@/libs/limiter";
import { getScreenshotUrl, r2Configured } from "@/libs/r2-screenshots";

// ──────────────────────────────────────────────
// The other half of a verdict: the picture of the page, the text to
// paste, "fiz isso", and what happened after.
//
// Apart from /api/traffic-statement so a slow picture never holds the
// numbers back.
// ──────────────────────────────────────────────

/** What the row says in the table. The screen reads the dimension and
 *  the verdict beside it, and shows console.traffic.log instead. */
const DONE: Record<string, string> = {
	"page:corrigir": "Página corrigida",
	"page:anuncio_errado": "Anúncios trocados",
	"campaign:cortar": "Campanha desligada",
	"campaign:corrigir": "Campanha corrigida",
	"campaign:medicao_suspeita": "Medição corrigida",
	"placement:desligar": "Posicionamento desligado",
	"placement:conferir": "Posicionamento alterado",
};

async function access() {
	const session = await getServerSession(authOptions);
	if (!session?.user) {
		return { denied: NextResponse.json({ message: "Unauthorized" }, { status: 401 }) };
	}
	const { envId } = await resolveOrgContext();
	if (!envId) {
		return { denied: NextResponse.json({ message: "no environment" }, { status: 404 }) };
	}
	return { envId, who: session.user.email ?? null };
}

export async function GET() {
	const gate = await access();
	if ("denied" in gate) return gate.denied;
	const { envId } = gate;

	const { prisma } = await import("@/libs/prismaDb");
	const { readMarkedFixes } = await import(
		"../../../../packages/strategy-plan/sections/traffic-fixes"
	);
	const [shots, fixes] = await Promise.all([
		prisma.paidPageCapture.findMany({
			where: { envId },
			orderBy: { capturedAt: "desc" },
			take: 200,
		}),
		readMarkedFixes(prisma, envId),
	]);

	const sign = async (s: (typeof shots)[number] | undefined) =>
		s && r2Configured()
			? {
					url: await getScreenshotUrl(s.r2Key),
					width: s.width,
					height: s.height,
					capturedOn: s.capturedAt.toISOString().slice(0, 10),
				}
			: null;

	const latest = new Map<string, (typeof shots)[number]>();
	for (const s of shots) if (!latest.has(s.path)) latest.set(s.path, s);

	return NextResponse.json({
		pages: await Promise.all(
			[...latest.values()].map(async (s) => ({
				path: s.path,
				shot: await sign(s),
				facts: s.factsJson,
				copy: s.copyJson,
			})),
		),
		fixes: await Promise.all(
			fixes.map(async (f) => {
				// The day itself could be either version of the page, so it
				// is neither picture.
				const day = (s: (typeof shots)[number]) => s.capturedAt.toISOString().slice(0, 10);
				const own = f.dimension === "page" ? shots.filter((s) => s.path === f.key) : [];
				return {
					...f,
					before: await sign(own.find((s) => day(s) < f.happenedOn)),
					after: await sign(own.find((s) => day(s) > f.happenedOn)),
				};
			}),
		),
	});
}

export async function POST(request: Request) {
	const limited = await checkRateLimit(60, 60_000);
	if (limited) return limited;
	const gate = await access();
	if ("denied" in gate) return gate.denied;

	const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
	const dimension = typeof body?.dimension === "string" ? body.dimension : "";
	const key = typeof body?.key === "string" ? body.key : "";
	if (!dimension || !key) {
		return NextResponse.json({ message: "dimension and key are required" }, { status: 400 });
	}

	const today = new Date().toISOString().slice(0, 10);
	const day = typeof body?.happenedOn === "string" ? body.happenedOn : today;
	const happenedOn = new Date(`${day}T00:00:00.000Z`);
	if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(happenedOn.getTime())) {
		return NextResponse.json({ message: "invalid date" }, { status: 400 });
	}
	// One day of slack: east of UTC, their today is already tomorrow here.
	if (happenedOn.getTime() > Date.now() + 86400000) {
		return NextResponse.json({ message: "date is in the future" }, { status: 400 });
	}

	const { prisma } = await import("@/libs/prismaDb");
	// Only something we actually recommended can be marked, and its name
	// and verdict come from our record, never from the request.
	const verdict = await prisma.trafficVerdict.findFirst({
		where: { envId: gate.envId, dimension, key },
		orderBy: { issuedAt: "desc" },
		select: { label: true, verdict: true },
	});
	if (!verdict) {
		return NextResponse.json({ message: "no such recommendation" }, { status: 404 });
	}

	try {
		// A second click is the same fix, not another one, for as long as
		// the first is still waiting for its before and after.
		await prisma.$executeRawUnsafe(
			`INSERT INTO "TrafficChange"
			 ("id","envId","happenedOn","what","scope","who","verdictDimension","verdictKey","verdict")
			 SELECT gen_random_uuid()::text,$1,$2::date,$3,$4,$5,$6,$7,$8
			 WHERE NOT EXISTS (
			   SELECT 1 FROM "TrafficChange"
			   WHERE "envId" = $1 AND "verdictDimension" = $6 AND "verdictKey" = $7
			     AND ("happenedOn" >= CURRENT_DATE - 21 OR "happenedOn" = $2::date))`,
			gate.envId,
			// The day as text: a Date is shifted into the database's
			// timezone on the way in, and can land on the day before.
			day,
			DONE[`${dimension}:${verdict.verdict}`] ?? "Recomendação seguida",
			verdict.label ?? key,
			gate.who,
			dimension,
			key,
			verdict.verdict,
		);
		return NextResponse.json({ ok: true });
	} catch (err) {
		console.error("[traffic-fixes]", err);
		return NextResponse.json({ message: "Failed to save" }, { status: 500 });
	}
}

export async function DELETE(request: Request) {
	const gate = await access();
	if ("denied" in gate) return gate.denied;
	const id = new URL(request.url).searchParams.get("id") ?? "";
	const { prisma } = await import("@/libs/prismaDb");
	// Only marks made with the button. What someone typed in the log is
	// not ours to remove from here.
	const { count } = await prisma.trafficChange.deleteMany({
		where: { id, envId: gate.envId, verdictKey: { not: null } },
	});
	return NextResponse.json({ ok: count > 0 }, { status: count > 0 ? 200 : 404 });
}
