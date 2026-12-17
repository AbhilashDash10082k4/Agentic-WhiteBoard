/**
 * File: asset-gc.repository.ts
 * Description: Tenant-scoped asset deduplication, snapshot manifest tracking, and periodic mark-and-sweep GC with 5-day grace window.
 * Connects to: db/index.ts, db/schema.ts, services/asset-gc.service.ts, repositories/board.repository.ts
 */

import crypto from "node:crypto";
import {
  db,
  boardAssets,
  boardAssetReferences,
  boardSnapshots,
} from "@/db";
import { and, desc, eq, inArray, isNotNull, isNull, lt, notInArray, sql } from "drizzle-orm";

export const DEFAULT_GC_GRACE_DAYS = 5;
export const RETAINED_SNAPSHOT_LIMIT = 20;

export interface MarkAndSweepReport {
  markedCount: number;
  restoredCount: number;
  sweptCount: number;
  sweptStorageKeys: string[];
}

export class AssetGcRepository {
  // Tenant-scoped sha256 deduplication preventing cross-tenant existence leakage
  async upsertTenantAssets(
    tenantId: number,
    boardId: string,
    files: Record<string, { id: string; mimeType: string; dataURL: string }>,
  ): Promise<string[]> {
    const entries = Object.values(files);
    if (entries.length === 0) return [];

    const uploadedIds: string[] = [];
    for (const file of entries) {
      const sha256 = crypto.createHash("sha256").update(file.dataURL).digest("hex");
      const byteSize = Buffer.byteLength(file.dataURL, "utf8");
      const storageKey = `tenants/${tenantId}/assets/${sha256}`;

      const upserted = await db
        .insert(boardAssets)
        .values({
          tenantId,
          boardId,
          fileId: file.id,
          storageKey,
          sha256,
          byteSize,
          mimeType: file.mimeType,
          dataUrl: file.dataURL,
          deletedAt: null,
        })
        .onConflictDoUpdate({
          target: [boardAssets.tenantId, boardAssets.sha256],
          set: {
            mimeType: file.mimeType,
            deletedAt: null,
            updatedAt: sql`NOW()`,
          },
        })
        .returning({ id: boardAssets.id });

      const assetId = upserted[0]?.id;
      if (assetId) {
        // Provisional pending reference protects fresh uploads before snapshot lands
        await db
          .insert(boardAssetReferences)
          .values({
            assetId,
            boardId,
            fileId: file.id,
            elementId: "__pending__",
            snapshotVersion: 0,
            isActive: true,
          })
          .onConflictDoNothing();
      }
      uploadedIds.push(file.id);
    }
    return uploadedIds;
  }

  // Record snapshot manifest + active image references, keeping retained undo history intact
  async recordSnapshotManifest(
    boardId: string,
    version: number,
    elements: unknown,
  ): Promise<void> {
    if (!Array.isArray(elements)) return;

    const imageRefs: { elementId: string; fileId: string }[] = [];
    const uniqueFileIds = new Set<string>();
    for (const el of elements) {
      if (el?.type === "image" && !el.isDeleted && typeof el.fileId === "string" && el.fileId) {
        imageRefs.push({ elementId: el.id, fileId: el.fileId });
        uniqueFileIds.add(el.fileId);
      }
    }

    const fileIdList = Array.from(uniqueFileIds);
    await db
      .insert(boardSnapshots)
      .values({
        boardId,
        version,
        storageKey: `boards/${boardId}/snapshots/v${version}`,
        assetFileIds: fileIdList,
      })
      .onConflictDoUpdate({
        target: [boardSnapshots.boardId, boardSnapshots.version],
        set: { assetFileIds: fileIdList },
      });

    // Deactivate prior active markers for superseded snapshots before recording current ones
    await db
      .update(boardAssetReferences)
      .set({ isActive: false })
      .where(
        and(
          eq(boardAssetReferences.boardId, boardId),
          eq(boardAssetReferences.isActive, true),
        ),
      );

    if (imageRefs.length > 0) {
      const knownRefs = await db
        .select({
          fileId: boardAssetReferences.fileId,
          assetId: boardAssetReferences.assetId,
        })
        .from(boardAssetReferences)
        .where(
          and(
            eq(boardAssetReferences.boardId, boardId),
            inArray(boardAssetReferences.fileId, fileIdList),
          ),
        );

      const fileToAsset = new Map<string, number>();
      for (const r of knownRefs) fileToAsset.set(r.fileId, r.assetId);

      for (const ref of imageRefs) {
        const assetId = fileToAsset.get(ref.fileId);
        if (!assetId) continue;
        await db
          .insert(boardAssetReferences)
          .values({
            assetId,
            boardId,
            fileId: ref.fileId,
            elementId: ref.elementId,
            snapshotVersion: version,
            isActive: true,
          })
          .onConflictDoUpdate({
            target: [
              boardAssetReferences.boardId,
              boardAssetReferences.fileId,
              boardAssetReferences.elementId,
              boardAssetReferences.snapshotVersion,
            ],
            set: { isActive: true },
          });
      }
    }

    // Prune manifests older than both retention count AND 5-day undo window
    const retained = await db
      .select({ version: boardSnapshots.version })
      .from(boardSnapshots)
      .where(eq(boardSnapshots.boardId, boardId))
      .orderBy(desc(boardSnapshots.version))
      .limit(RETAINED_SNAPSHOT_LIMIT);

    const minRetainedVersion =
      retained.length > 0 ? retained[retained.length - 1].version : version;
    const cutoff = new Date(Date.now() - DEFAULT_GC_GRACE_DAYS * 86_400_000);

    await db
      .delete(boardSnapshots)
      .where(
        and(
          eq(boardSnapshots.boardId, boardId),
          lt(boardSnapshots.version, minRetainedVersion),
          lt(boardSnapshots.createdAt, cutoff),
        ),
      );
  }

  // Periodic mark-and-sweep across active refs + retained snapshot manifests with 5-day grace period
  async runMarkAndSweepGC(
    tenantId?: number,
    graceDays = DEFAULT_GC_GRACE_DAYS,
  ): Promise<MarkAndSweepReport> {
    const scopeFilter =
      tenantId !== undefined ? eq(boardAssets.tenantId, tenantId) : undefined;
    const graceCutoff = new Date(Date.now() - graceDays * 86_400_000);
    const recentUploadCutoff = new Date(Date.now() - 3_600_000);

    // Build authoritative live asset ID set from active refs + retained snapshots
    const liveRefRows = await db
      .selectDistinct({ assetId: boardAssetReferences.assetId })
      .from(boardAssetReferences)
      .leftJoin(
        boardSnapshots,
        and(
          eq(boardSnapshots.boardId, boardAssetReferences.boardId),
          eq(boardSnapshots.version, boardAssetReferences.snapshotVersion),
        ),
      )
      .where(
        sql`${boardAssetReferences.isActive} = true OR ${boardSnapshots.id} IS NOT NULL`,
      );

    const freshUploads = await db
      .select({ id: boardAssets.id })
      .from(boardAssets)
      .where(
        scopeFilter
          ? and(scopeFilter, sql`${boardAssets.updatedAt} >= ${recentUploadCutoff}`)
          : sql`${boardAssets.updatedAt} >= ${recentUploadCutoff}`,
      );

    const referencedIds = Array.from(
      new Set([
        ...liveRefRows.map((r) => r.assetId),
        ...freshUploads.map((r) => r.id),
      ]),
    );

    // 1. Recheck candidates & restore any asset now referenced by a snapshot/undo
    let restoredCount = 0;
    if (referencedIds.length > 0) {
      const restored = await db
        .update(boardAssets)
        .set({ deletedAt: null })
        .where(
          scopeFilter
            ? and(scopeFilter, isNotNull(boardAssets.deletedAt), inArray(boardAssets.id, referencedIds))
            : and(isNotNull(boardAssets.deletedAt), inArray(boardAssets.id, referencedIds)),
        )
        .returning({ id: boardAssets.id });
      restoredCount = restored.length;
    }

    // 2. Sweep candidates past 5-day grace period
    const expiredCondition =
      referencedIds.length > 0
        ? and(
            isNotNull(boardAssets.deletedAt),
            lt(boardAssets.deletedAt, graceCutoff),
            notInArray(boardAssets.id, referencedIds),
          )
        : and(isNotNull(boardAssets.deletedAt), lt(boardAssets.deletedAt, graceCutoff));

    const swept = await db
      .delete(boardAssets)
      .where(scopeFilter ? and(scopeFilter, expiredCondition) : expiredCondition)
      .returning({ storageKey: boardAssets.storageKey });

    // 3. Mark newly unreferenced active assets with soft-delete timestamp
    const unreferencedCondition =
      referencedIds.length > 0
        ? and(isNull(boardAssets.deletedAt), notInArray(boardAssets.id, referencedIds))
        : isNull(boardAssets.deletedAt);

    const marked = await db
      .update(boardAssets)
      .set({ deletedAt: new Date() })
      .where(scopeFilter ? and(scopeFilter, unreferencedCondition) : unreferencedCondition)
      .returning({ id: boardAssets.id });

    return {
      markedCount: marked.length,
      restoredCount,
      sweptCount: swept.length,
      sweptStorageKeys: swept.map((s) => s.storageKey || "").filter(Boolean),
    };
  }
}

export const assetGcRepository = new AssetGcRepository();
