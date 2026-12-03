/**
 * File: board.service.ts
 * Description: Business logic layer for board creation, metadata updates, and validated canvas persistence.
 * Connects to: board.repository.ts, board.controller.ts, lib/canvas/element-validator.ts, lib/canvas/element-normalizer.ts
 */

import {
  boardRepository,
  BoardRepository,
} from "@/repositories/board.repository";
import { type Board, type BoardData } from "@/db";
import { validateElements } from "@/lib/canvas/element-validator";
import {
  sanitizeElements,
  sanitizeAppState,
} from "@/lib/canvas/element-normalizer";

export interface CreateBoardDTO {
  email: string;
  name?: string;
  boardId?: string;
}

export interface SaveBoardDataDTO {
  email: string;
  boardId: string;
  elements?: unknown;
  appState?: unknown;
  files?: unknown;
  version?: number;
}

// Service containing core business logic for board creation, updates, and canvas data
export class BoardService {
  constructor(private readonly repository: BoardRepository = boardRepository) {}

  // Save or update board with business defaults and user association
  async saveBoard(dto: CreateBoardDTO): Promise<Board> {
    if (!dto.email) {
      throw new Error("User email is required to create a board");
    }

    // Resolve user to link foreign key if registered
    const user = await this.repository.findUserByEmail(dto.email);

    // Business defaults: auto-generate UUID and fallback title
    const publicBoardId = dto.boardId?.trim() || crypto.randomUUID();
    const boardTitle = dto.name?.trim() || "Untitled";

    // Persist or update via repository layer
    const savedBoard = await this.repository.upsertBoard({
      boardId: publicBoardId,
      name: boardTitle,
      userId: user ? user.id : null,
      createdBy: dto.email,
    });

    return savedBoard;
  }

  // Retrieve existing board by ID
  async getBoardById(boardId: string): Promise<Board | null> {
    if (!boardId) return null;
    return this.repository.findBoardById(boardId);
  }

  // Retrieve all boards for an authenticated user, latest edited first
  async getUserBoards(
    email: string,
  ): Promise<(Board & { updatedAt?: Date | null })[]> {
    if (!email) return [];
    return this.repository.findBoardsByUserEmail(email, false);
  }

  // Retrieve starred boards for user
  async getStarredBoards(
    email: string,
  ): Promise<(Board & { updatedAt?: Date | null })[]> {
    if (!email) return [];
    return this.repository.findBoardsByUserEmail(email, true);
  }

  // Centralized authorization check distinguishing missing boards from forbidden access
  private async throwUnauthorizedOrMissing(
    boardId: string,
    action: string,
  ): Promise<never> {
    const existing = await this.repository.findBoardById(boardId);
    if (!existing) throw new Error("Board not found");
    throw new Error(`Unauthorized to ${action} this board`);
  }

  // Rename board atomically checking ownership in one update path
  async renameBoard(
    boardId: string,
    name: string,
    email: string,
  ): Promise<Board> {
    const updated = await this.repository.renameBoard(
      boardId,
      name.trim() || "Untitled",
      email,
    );
    if (updated) return updated;
    return this.throwUnauthorizedOrMissing(boardId, "rename");
  }

  // Toggle starred status atomically checking ownership in one update path
  async toggleStar(
    boardId: string,
    isStarred: boolean,
    email: string,
  ): Promise<Board> {
    const updated = await this.repository.toggleStar(boardId, isStarred, email);
    if (updated) return updated;
    return this.throwUnauthorizedOrMissing(boardId, "modify");
  }

  // Delete board delegating ownership + deletion to repository without double fetch
  async deleteBoard(boardId: string, email: string): Promise<boolean> {
    return this.repository.deleteBoard(boardId, email);
  }

  // Save or update canvas data using atomic OCC; create parent board only on first insert
  async saveBoardData(dto: SaveBoardDataDTO): Promise<BoardData> {
    if (!dto.boardId) {
      throw new Error("boardId is required to save canvas data");
    }

    const safeAppState =
      dto.appState && typeof dto.appState === "object"
        ? sanitizeAppState(dto.appState)
        : dto.appState;

    let elementsPayload: unknown = undefined;
    if (dto.elements !== undefined) {
      const validation = validateElements(dto.elements);
      if (!validation.valid) {
        throw new Error(validation.error || "Invalid elements payload");
      }
      elementsPayload = sanitizeElements(validation.elements);
    }

    const result = await this.repository.upsertBoardData({
      projectId: dto.boardId,
      elements: elementsPayload,
      appState: safeAppState,
      files: dto.files,
      clientVersion: dto.version,
      ensureParentBoard: async () => {
        const board = await this.repository.findBoardById(dto.boardId);
        if (board) return;
        const user = dto.email
          ? await this.repository.findUserByEmail(dto.email)
          : null;
        await this.repository.upsertBoard({
          boardId: dto.boardId,
          name: "Untitled",
          userId: user ? user.id : null,
          createdBy: dto.email || null,
        });
      },
    });

    if (result.conflict) {
      throw new Error("OCC_CONFLICT_DETECTED");
    }

    return result.record;
  }

  // Retrieve canvas data by boardId
  async getBoardDataByBoardId(boardId: string): Promise<BoardData | null> {
    if (!boardId) return null;
    return this.repository.findBoardDataByBoardId(boardId);
  }
}

export const boardService = new BoardService();
