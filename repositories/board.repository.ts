/**
 * File: board.repository.ts
 * Description: Persistence repository querying boards by stable userId, atomic OCC boardData updates, and separate board assets.
 * Connects to: db/index.ts, db/schema.ts, services/board.service.ts
 */

import {
  db,
  boards,
  boardData,
  boardAssets,
  boardSnapshots,
  boardAssetReferences,
  type NewBoard,
  type Board,
  type BoardData,
} from "@/db";
import { eq, desc, sql, and } from "drizzle-orm";

export class BoardRepository {
  // Verify board ownership using stable numeric userId foreign key
  async findBoardOwnedByUser(
    boardId: string,
    userId: string,
  ): Promise<Board | null> {
    const records = await db
      .select()
      .from(boards)
      .where(and(eq(boards.boardId, boardId), eq(boards.userId, userId)))
      .limit(1);

    return records[0] ?? null;
  }

  // Create board row only when missing; never overwrite board name or canvas updatedAt
  async upsertBoard(data: NewBoard): Promise<Board> {
    const inserted = await db
      .insert(boards)
      .values(data)
      .onConflictDoNothing({ target: boards.boardId })
      .returning();

    if (inserted[0]) return inserted[0];

    const existing = await this.findBoardById(data.boardId);
    if (!existing) {
      throw new Error(`Board ${data.boardId} not found after conflict`);
    }
    return existing;
  }

  // Find board by its unique public boardId
  async findBoardById(boardId: string): Promise<Board | null> {
    const records = await db
      .select()
      .from(boards)
      .where(eq(boards.boardId, boardId))
      .limit(1);

    return records[0] ?? null;
  }

  // Find all boards owned by stable userId, ordered by latest canvas edit first
  async findBoardsByUserId(
    userId: string,
    starredOnly = false,
  ): Promise<(Board & { updatedAt?: Date | null })[]> {
    const conditions = starredOnly
      ? and(eq(boards.userId, userId), eq(boards.isStarred, true))
      : eq(boards.userId, userId);

    const records = await db
      .select({
        id: boards.id,
        boardId: boards.boardId,
        name: boards.name,
        userId: boards.userId,
        createdBy: boards.createdBy,
        isStarred: boards.isStarred,
        createdAt: boards.createdAt,
        updatedAt: boardData.updatedAt,
      })
      .from(boards)
      .leftJoin(boardData, eq(boards.boardId, boardData.projectId))
      .where(conditions)
      .orderBy(desc(sql`COALESCE(${boardData.updatedAt}, ${boards.createdAt})`));

    return records.map((r) => ({
      ...r,
      updatedAt: r.updatedAt ?? r.createdAt,
    }));
  }

  // Rename board atomically enforcing userId ownership in one query
  async renameBoard(
    boardId: string,
    name: string,
    userId: string,
  ): Promise<Board | null> {
    const updated = await db
      .update(boards)
      .set({ name })
      .where(and(eq(boards.boardId, boardId), eq(boards.userId, userId)))
      .returning();
    return updated[0] ?? null;
  }

  // Toggle star state atomically enforcing userId ownership in one query
  async toggleStar(
    boardId: string,
    isStarred: boolean,
    userId: string,
  ): Promise<Board | null> {
    const updated = await db
      .update(boards)
      .set({ isStarred })
      .where(and(eq(boards.boardId, boardId), eq(boards.userId, userId)))
      .returning();
    return updated[0] ?? null;
  }

  // Atomically delete board and dependent rows in one Neon HTTP batch transaction
  async deleteBoard(boardId: string, userId: string): Promise<boolean> {
    const owned = await this.findBoardOwnedByUser(boardId, userId);
    if (!owned) return false;

    const [, , , , deleted] = await db.batch([
      db
        .delete(boardAssetReferences)
        .where(eq(boardAssetReferences.boardId, boardId)),
      db.delete(boardSnapshots).where(eq(boardSnapshots.boardId, boardId)),
      db.delete(boardAssets).where(eq(boardAssets.boardId, boardId)),
      db.delete(boardData).where(eq(boardData.projectId, boardId)),
      db
        .delete(boards)
        .where(and(eq(boards.boardId, boardId), eq(boards.userId, userId)))
        .returning(),
    ]);
    return deleted.length > 0;
  }

  // Find canvas elements, appState, and legacy files for a board
  async findBoardDataByBoardId(boardId: string): Promise<BoardData | null> {
    const records = await db
      .select()
      .from(boardData)
      .where(eq(boardData.projectId, boardId))
      .limit(1);

    return records[0] ?? null;
  }

  // Fetch all known binary file IDs from asset references, legacy assets, and legacy boardData JSON
  async findKnownFileIds(boardId: string): Promise<Set<string>> {
    const [refRows, legacyAssetRows, dataRow] = await Promise.all([
      db
        .selectDistinct({ fileId: boardAssetReferences.fileId })
        .from(boardAssetReferences)
        .where(eq(boardAssetReferences.boardId, boardId)),
      db
        .select({ fileId: boardAssets.fileId })
        .from(boardAssets)
        .where(eq(boardAssets.boardId, boardId)),
      this.findBoardDataByBoardId(boardId),
    ]);

    const ids = new Set<string>([
      ...refRows.map((r) => r.fileId),
      ...legacyAssetRows.map((r) => r.fileId),
    ]);
    const legacyFiles = dataRow?.files as Record<string, unknown> | null;
    if (legacyFiles && typeof legacyFiles === "object") {
      for (const k of Object.keys(legacyFiles)) ids.add(k);
    }
    return ids;
  }

  // Load separately stored binary assets resolved through board references and legacy rows
  async findBoardAssets(
    boardId: string,
  ): Promise<Record<string, { id: string; mimeType: string; dataURL: string; created: number }>> {
    const [refAssets, directRows] = await Promise.all([
      db
        .select({
          fileId: boardAssetReferences.fileId,
          mimeType: boardAssets.mimeType,
          dataUrl: boardAssets.dataUrl,
          createdAt: boardAssets.createdAt,
        })
        .from(boardAssetReferences)
        .innerJoin(boardAssets, eq(boardAssetReferences.assetId, boardAssets.id))
        .where(eq(boardAssetReferences.boardId, boardId)),
      db.select().from(boardAssets).where(eq(boardAssets.boardId, boardId)),
    ]);

    const map: Record<string, { id: string; mimeType: string; dataURL: string; created: number }> = {};
    for (const row of directRows) {
      map[row.fileId] = {
        id: row.fileId,
        mimeType: row.mimeType,
        dataURL: row.dataUrl,
        created: row.createdAt ? row.createdAt.getTime() : Date.now(),
      };
    }
    for (const row of refAssets) {
      map[row.fileId] = {
        id: row.fileId,
        mimeType: row.mimeType,
        dataURL: row.dataUrl,
        created: row.createdAt ? row.createdAt.getTime() : Date.now(),
      };
    }
    return map;
  }

  // Persist board theme preference independently without touching geometry version/elements
  async upsertBoardTheme(
    boardId: string,
    theme: "light" | "dark",
  ): Promise<BoardData> {
    const updated = await db
      .update(boardData)
      .set({
        appState: sql`COALESCE(${boardData.appState}, '{}'::jsonb) || jsonb_build_object('theme', ${theme}::text)`,
      })
      .where(eq(boardData.projectId, boardId))
      .returning();

    if (updated[0]) return updated[0];

    const inserted = await db
      .insert(boardData)
      .values({
        projectId: boardId,
        appState: { theme },
        elements: [],
        version: 1,
      })
      .onConflictDoUpdate({
        target: boardData.projectId,
        set: {
          appState: sql`COALESCE(${boardData.appState}, '{}'::jsonb) || jsonb_build_object('theme', ${theme}::text)`,
        },
      })
      .returning();

    return inserted[0];
  }

  // Atomic OCC upsert: single conditional UPDATE first (merging saved theme), safe INSERT on first creation
  async upsertBoardData(data: {
    projectId: string;
    elements?: unknown;
    appState?: Record<string, unknown>;
    clientVersion?: number;
  }): Promise<{ record: BoardData; conflict: boolean }> {
    const setPayload: {
      elements?: unknown;
      appState?: unknown;
      version: ReturnType<typeof sql<number>>;
      updatedAt: ReturnType<typeof sql<Date>>;
    } = {
      version: sql`${boardData.version} + 1`,
      updatedAt: sql`NOW()`,
    };
    if (data.elements !== undefined) setPayload.elements = data.elements;
    if (data.appState !== undefined) {
      // Preserve previously stored theme while updating canvas viewBackgroundColor / gridSize
      const patchJson = JSON.stringify(data.appState);
      setPayload.appState = sql`COALESCE(${boardData.appState}, '{}'::jsonb) || ${patchJson}::jsonb`;
    }

    const whereClause =
      data.clientVersion !== undefined
        ? and(
            eq(boardData.projectId, data.projectId),
            eq(boardData.version, data.clientVersion),
          )
        : eq(boardData.projectId, data.projectId);

    const updated = await db
      .update(boardData)
      .set(setPayload)
      .where(whereClause)
      .returning();

    if (updated[0]) {
      return { record: updated[0], conflict: false };
    }

    const existing = await this.findBoardDataByBoardId(data.projectId);
    if (existing) {
      return { record: existing, conflict: true };
    }

    const inserted = await db
      .insert(boardData)
      .values({
        projectId: data.projectId,
        elements: data.elements ?? null,
        appState: data.appState ?? null,
        version: 1,
      })
      .onConflictDoNothing({ target: boardData.projectId })
      .returning();

    if (inserted[0]) {
      return { record: inserted[0], conflict: false };
    }

    const raced = await this.findBoardDataByBoardId(data.projectId);
    if (!raced) {
      throw new Error(`Board data missing for project ${data.projectId}`);
    }
    return { record: raced, conflict: true };
  }
}

export const boardRepository = new BoardRepository();
