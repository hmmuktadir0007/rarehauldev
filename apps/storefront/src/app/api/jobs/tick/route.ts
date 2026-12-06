/**
 * GET /api/jobs/tick — one-minute background job (spec §9).
 * Protected by a shared secret: the caller must send
 * `x-rarehaul-job-key` matching env JOB_TICK_KEY (production cron
 * calls this every minute). Releases expired reservations and flips
 * due scheduled publishes; both are idempotent, so a double call is
 * harmless. `published` counts the scheduled products flipped by
 * this call.
 */
import { NextResponse } from "next/server";
import { prisma } from "@ecommerce/db/client";
import { releaseExpiredReservations, runPendingOrderJobs } from "@ecommerce/db/orders";
import { runPendingSourceImportJobs } from "@ecommerce/db/source-imports";

export const runtime = "nodejs";

export async function GET(req: Request) {
  const key = process.env.JOB_TICK_KEY;
  if (!key) {
    return NextResponse.json(
      { error: "JOB_TICK_KEY is not configured on the server" },
      { status: 503 }
    );
  }
  const sent = req.headers.get("x-rarehaul-job-key") ?? "";
  if (sent !== key) {
    return NextResponse.json({ error: "Invalid job key" }, { status: 401 });
  }
  const now = new Date();
  const dueBefore = await prisma.product.count({
    where: { status: "draft", scheduledPublishAt: { lte: now } },
  });
  const released = await releaseExpiredReservations(now);
  await runPendingOrderJobs();
  // Source imports (Phase 7): picks up jobs whose retry delay has
  // passed and any job left "uploaded" by a previous pass. Idempotent.
  await runPendingSourceImportJobs();
  const dueAfter = await prisma.product.count({
    where: { status: "draft", scheduledPublishAt: { lte: now } },
  });
  return NextResponse.json({ released, published: Math.max(0, dueBefore - dueAfter) });
}
