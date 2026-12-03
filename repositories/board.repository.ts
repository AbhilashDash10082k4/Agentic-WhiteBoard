/**
 * File: board.repository.ts
 * Description: Data access repository handling database operations for boards and board canvas data via Drizzle ORM.
 * Connects to: db/index.ts, db/schema.ts, services/board.service.ts
 */

import {
  db,
  boards,
  users,
  boardData,
  type NewBoard,
  type Board,
  type User,
  type BoardData,
} from "@/db";
import { eq, desc, sql, and, or, isNull } from "drizzle-orm";

/**
 * Function: BoardRepository
 * Description: Encapsulates all persistence queries for user boards and canvas state without runtime schema alteration.
 * Connects to: board.service.ts
 */
export class BoardRepository {
  // Find user by unique email address
  async findUserByEmail(email: string): Promise<User | null> {
    const records = await db
      .select()
      .from(users)
      .where(eq(users.email, email))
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

  // Find all boards owned by user email, ordered by latest edited first
  async findBoardsByUserEmail(
    email: string,
    starredOnly = false,
  ): Promise<(Board & { updatedAt?: Date | null })[]> {
    const conditions = starredOnly
      ? and(eq(boards.createdBy, email), eq(boards.isStarred, true))
      : eq(boards.createdBy, email);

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

  // Rename board atomically enforcing optional ownership email in single query
  async renameBoard(
    boardId: string,
    name: string,
    ownerEmail?: string,
  ): Promise<Board | null> {
    const condition = ownerEmail
      ? and(
          eq(boards.boardId, boardId),
          or(eq(boards.createdBy, ownerEmail), isNull(boards.createdBy)),
        )
      : eq(boards.boardId, boardId);

    const updated = await db
      .update(boards)
      .set({ name })
      .where(condition)
      .returning();
    return updated[0] ?? null;
  }

  // Toggle star state atomically enforcing optional ownership email in single query
  async toggleStar(
    boardId: string,
    isStarred: boolean,
    ownerEmail?: string,
  ): Promise<Board | null> {
    const condition = ownerEmail
      ? and(
          eq(boards.boardId, boardId),
          or(eq(boards.createdBy, ownerEmail), isNull(boards.createdBy)),
        )
      : eq(boards.boardId, boardId);

    const updated = await db
      .update(boards)
      .set({ isStarred })
      .where(condition)
      .returning();
    return updated[0] ?? null;
  }

  // Delete board record and associated canvas data atomically enforcing ownership
  async deleteBoard(boardId: string, ownerEmail?: string): Promise<boolean> {
    if (ownerEmail) {
      const board = await this.findBoardById(boardId);
      if (!board) throw new Error("Board not found");
      if (board.createdBy && board.createdBy !== ownerEmail) {
        throw new Error("Unauthorized to delete this board");
      }
    }
    try {
      await db.delete(boardData).where(eq(boardData.projectId, boardId));
    } catch {
      // Ignore if no boardData row
    }
    const deleted = await db
      .delete(boards)
      .where(eq(boards.boardId, boardId))
      .returning();
    return deleted.length > 0;
  }

  // Find canvas elements, appState, and files for a board
  async findBoardDataByBoardId(boardId: string): Promise<BoardData | null> {
    const records = await db
      .select()
      .from(boardData)
      .where(eq(boardData.projectId, boardId))
      .limit(1);

    return records[0] ?? null;
  }

  // Atomic OCC upsert: single conditional UPDATE first, conflict-safe INSERT only when missing
  async upsertBoardData(data: {
    projectId: string;
    elements?: unknown;
    appState?: unknown;
    files?: unknown;
    clientVersion?: number;
    ensureParentBoard?: () => Promise<void>;
  }): Promise<{ record: BoardData; conflict: boolean }> {
    const setPayload: {
      elements?: unknown;
      appState?: unknown;
      files?: unknown;
      version: ReturnType<typeof sql<number>>;
      updatedAt: ReturnType<typeof sql<Date>>;
    } = {
      version: sql`${boardData.version} + 1`,
      updatedAt: sql`NOW()`,
    };
    if (data.elements !== undefined) setPayload.elements = data.elements;
    if (data.appState !== undefined) setPayload.appState = data.appState;
    if (data.files !== undefined) setPayload.files = data.files;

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

    // No row returned: either version mismatch (OCC conflict) or first-time save
    const existing = await this.findBoardDataByBoardId(data.projectId);
    if (existing) {
      return { record: existing, conflict: true };
    }

    if (data.ensureParentBoard) {
      await data.ensureParentBoard();
    }

    const inserted = await db
      .insert(boardData)
      .values({
        projectId: data.projectId,
        elements: data.elements ?? null,
        appState: data.appState ?? null,
        files: data.files ?? null,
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
