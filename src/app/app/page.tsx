import { redirect } from "next/navigation";

// /app lands on the Extrato, which is the product.
//
// It used to land on the current month's Strategy Plan. That plan is
// retired (V1_PLAN_ENABLED is off), so from December on the front door
// opened onto a document that nothing would ever finish writing: every
// login, every email link and every payment confirmation ended on a
// skeleton that said the plan was being prepared.
//
// No ?env= in the URL. The Extrato reads the environment through
// resolveOrgContext, which already falls back from a stale cookie to
// an environment the user can see.
export default function AppRootPage() {
	redirect("/app/traffic");
}
