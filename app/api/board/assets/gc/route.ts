/**
 * File: route.ts
 * Description: Triggers periodic mark-and-sweep asset garbage collection (global via CRON_SECRET or tenant-scoped for authenticated user).
 * Connects to: services/asset-gc.service.ts, lib/auth.ts
 */

import { NextRequest, NextResponse } from "next/server";
import { requireAuthUser } from "@/lib/auth";
import { assetGcService } from "@/services/asset-gc.service";

export async function POST(req: NextRequest) {
  try {
    const cronSecret = process.env.CRON_SECRET;
    const authHeader = req.headers.get("authorization");

    if (cronSecret && authHeader === `Bearer ${cronSecret}`) {
      const report = await assetGcService.runGarbageCollection();
      return NextResponse.json(
        { success: true, data: report },
        { status: 200 },
      );
    }

    const auth = await requireAuthUser();
    if (auth.errorResponse) return auth.errorResponse;

    const report = await assetGcService.runGarbageCollection({
      tenantId: auth.user.id,
    });
    return NextResponse.json({ success: true, data: report }, { status: 200 });
  } catch (error: unknown) {
    const message =
      error instanceof Error ? error.message : "Garbage collection failed";
    return NextResponse.json({ success: false, message }, { status: 500 });
  }
}
