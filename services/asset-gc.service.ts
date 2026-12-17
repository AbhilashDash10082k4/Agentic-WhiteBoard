/**
 * File: asset-gc.service.ts
 * Description: Orchestrates tenant-scoped periodic mark-and-sweep garbage collection for board binary assets.
 * Connects to: repositories/asset-gc.repository.ts, app/api/board/assets/gc/route.ts
 */

import {
  assetGcRepository,
  AssetGcRepository,
  DEFAULT_GC_GRACE_DAYS,
  type MarkAndSweepReport,
} from "@/repositories/asset-gc.repository";

export class AssetGcService {
  constructor(private readonly repository: AssetGcRepository = assetGcRepository) {}

  async runGarbageCollection(options?: {
    tenantId?: number;
    graceDays?: number;
  }): Promise<MarkAndSweepReport> {
    const graceDays =
      options?.graceDays && options.graceDays > 0
        ? options.graceDays
        : DEFAULT_GC_GRACE_DAYS;
    return this.repository.runMarkAndSweepGC(options?.tenantId, graceDays);
  }
}

export const assetGcService = new AssetGcService();
