/**
 * File: board.service.ts
 * Description: Business logic layer enforcing numeric userId ownership, strict schema validation, asset uploads, and canvas persistence.
 * Connects to: board.repository.ts, board.controller.ts, lib/auth.ts, lib/canvas/element-validator.ts, lib/canvas/element-normalizer.ts
 */

import {
  boardRepository,
  BoardRepository,
} from "@/repositories/board.repository";
import {
  assetGcRepository,
  AssetGcRepository,
} from "@/repositories/asset-gc.repository";
import { type Board, type BoardData } from "@/db";
import { ForbiddenError, NotFoundError } from "@/lib/auth";
import {
  validateElements,
  validateFiles,
} from "@/lib/canvas/element-validator";
import {
  filterPersistableElements,
  sanitizeElements,
  sanitizeAppState,
} from "@/lib/canvas/element-normalizer";

export interface CreateBoardDTO {
  userId: number;
  name?: string;
  boardId?: string;
}

export interface SaveBoardDataDTO {
  userId: number;
  boardId: string;
  elements?: unknown;
  appState?: unknown;
  schemaVersion?: number;
  version?: number;
}

export class BoardService {
  constructor(
    private readonly repository: BoardRepository = boardRepository,
    private readonly assetGc: AssetGcRepository = assetGcRepository,
  ) {}

  // Ensure existing board belongs to userId, or create when brand new
  private async ensureBoardOwnedOrCreate(
    boardId: string,
    userId: number,
    defaultName = "Untitled",
  ): Promise<Board> {
    const owned = await this.repository.findBoardOwnedByUser(boardId, userId);
    if (owned) return owned;

    const existing = await this.repository.findBoardById(boardId);
    if (existing) {
      throw new ForbiddenError("Forbidden: you do not own this board");
    }

    const created = await this.repository.upsertBoard({
      boardId,
      name: defaultName,
      userId,
    });
    if (created.userId !== userId) {
      throw new ForbiddenError("Forbidden: you do not own this board");
    }
    return created;
  }

  // Enforce strict userId ownership for existing-board reads and mutations
  private async requireOwnedBoard(
    boardId: string,
    userId: number,
  ): Promise<Board> {
    const owned = await this.repository.findBoardOwnedByUser(boardId, userId);
    if (owned) return owned;

    const existing = await this.repository.findBoardById(boardId);
    if (!existing) throw new NotFoundError("Board not found");
    throw new ForbiddenError("Forbidden: you do not own this board");
  }

  // Create board with trusted userId and fallback title
  async saveBoard(dto: CreateBoardDTO): Promise<Board> {
    const publicBoardId = dto.boardId?.trim() || crypto.randomUUID();
    const boardTitle = dto.name?.trim() || "Untitled";
    return this.ensureBoardOwnedOrCreate(publicBoardId, dto.userId, boardTitle);
  }

  // Retrieve single board only if owned by userId (retains service boundary)
  async getBoardById(boardId: string, userId: number): Promise<Board | null> {
    if (!boardId) return null;
    const owned = await this.repository.findBoardOwnedByUser(boardId, userId);
    if (owned) return owned;

    const existing = await this.repository.findBoardById(boardId);
    if (existing)
      throw new ForbiddenError("Forbidden: you do not own this board");
    return null;
  }

  async getUserBoards(
    userId: number,
  ): Promise<(Board & { updatedAt?: Date | null })[]> {
    return this.repository.findBoardsByUserId(userId, false);
  }

  async getStarredBoards(
    userId: number,
  ): Promise<(Board & { updatedAt?: Date | null })[]> {
    return this.repository.findBoardsByUserId(userId, true);
  }

  async renameBoard(
    boardId: string,
    name: string,
    userId: number,
  ): Promise<Board> {
    const updated = await this.repository.renameBoard(
      boardId,
      name.trim() || "Untitled",
      userId,
    );
    if (updated) return updated;
    await this.requireOwnedBoard(boardId, userId);
    throw new Error("Failed to rename board");
  }

  async toggleStar(
    boardId: string,
    isStarred: boolean,
    userId: number,
  ): Promise<Board> {
    const updated = await this.repository.toggleStar(
      boardId,
      isStarred,
      userId,
    );
    if (updated) return updated;
    await this.requireOwnedBoard(boardId, userId);
    throw new Error("Failed to update star");
  }

  async deleteBoard(boardId: string, userId: number): Promise<boolean> {
    await this.requireOwnedBoard(boardId, userId);
    return this.repository.deleteBoard(boardId, userId);
  }

  // Validate elements strictly (rejecting invalid IDs/bounds/placeholders), normalize, and save atomically
  async saveBoardData(dto: SaveBoardDataDTO): Promise<BoardData> {
    if (!dto.boardId) {
      throw new Error("boardId is required to save canvas data");
    }

    await this.ensureBoardOwnedOrCreate(dto.boardId, dto.userId);

    const safeAppState =
      dto.appState && typeof dto.appState === "object"
        ? sanitizeAppState(dto.appState, false)
        : undefined;

    let elementsPayload: unknown = undefined;
    if (dto.elements !== undefined) {
      const filtered = Array.isArray(dto.elements)
        ? filterPersistableElements(dto.elements)
        : dto.elements;
      const knownFileIds = await this.repository.findKnownFileIds(dto.boardId);
      const validation = validateElements(filtered, {
        schemaVersion: dto.schemaVersion,
        knownFileIds,
      });
      if (!validation.valid) {
        throw new Error(`INVALID_CANVAS_PAYLOAD: ${validation.error}`);
      }
      elementsPayload = sanitizeElements(validation.elements, {
        schemaVersion: dto.schemaVersion,
        knownFileIds,
      });
    }

    const result = await this.repository.upsertBoardData({
      projectId: dto.boardId,
      elements: elementsPayload,
      appState: safeAppState,
      clientVersion: dto.version,
    });

    if (result.conflict) {
      throw new Error("OCC_CONFLICT_DETECTED");
    }

    if (elementsPayload !== undefined) {
      await this.assetGc.recordSnapshotManifest(
        dto.boardId,
        result.record.version,
        elementsPayload,
      );
    }

    return result.record;
  }

  // Upload image/binary assets with tenant-scoped sha256 deduplication
  async saveBoardAssets(
    userId: number,
    boardId: string,
    files: unknown,
  ): Promise<string[]> {
    if (!boardId) throw new Error("boardId is required");
    await this.ensureBoardOwnedOrCreate(boardId, userId);

    const validation = validateFiles(files);
    if (!validation.valid) {
      throw new Error(`INVALID_CANVAS_PAYLOAD: ${validation.error}`);
    }
    return this.assetGc.upsertTenantAssets(userId, boardId, validation.files);
  }

  // Persist theme preference only when changed
  async saveBoardTheme(
    userId: number,
    boardId: string,
    theme: "light" | "dark",
  ): Promise<BoardData> {
    if (!boardId) throw new Error("boardId is required");
    await this.ensureBoardOwnedOrCreate(boardId, userId);
    return this.repository.upsertBoardTheme(boardId, theme);
  }

  // Load board canvas data and merge separately stored binary assets
  async getBoardDataByBoardId(
    boardId: string,
    userId: number,
  ): Promise<(BoardData & { files: Record<string, unknown> }) | null> {
    if (!boardId) return null;
    const owned = await this.repository.findBoardOwnedByUser(boardId, userId);
    if (!owned) {
      const existing = await this.repository.findBoardById(boardId);
      if (existing)
        throw new ForbiddenError("Forbidden: you do not own this board");
      return null;
    }

    const [data, assets] = await Promise.all([
      this.repository.findBoardDataByBoardId(boardId),
      this.repository.findBoardAssets(boardId),
    ]);

    if (!data) return null;

    const mergedFiles = {
      ...((data.files as Record<string, unknown>) || {}),
      ...assets,
    };

    return {
      ...data,
      files: mergedFiles,
    };
  }
}

export const boardService = new BoardService();
