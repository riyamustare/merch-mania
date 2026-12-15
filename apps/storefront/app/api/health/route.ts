import { createPublicClient } from "@ecom/db/server";
import { connection } from "next/server";

/**
 * Liveness + dependency check for load balancers / uptime monitors.
 * Returns 503 if Postgres (via PostgREST) is unreachable.
 */
export async function GET() {
  await connection(); // always live, never prerendered
  const started = performance.now();
  try {
    const { error } = await createPublicClient().from("store_settings").select("id").limit(1);
    if (error) throw new Error(error.message);
    return Response.json(
      { status: "ok", app: process.env.APP_NAME, db: "ok", latencyMs: Math.round(performance.now() - started) },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (err) {
    console.error("health check failed", err);
    return Response.json({ status: "degraded", db: "unreachable" }, { status: 503, headers: { "cache-control": "no-store" } });
  }
}
