/**
 * File: board.controller.ts
 * Description: Next.js API controller authenticating Clerk users once, passing trusted userId to BoardService, and mapping errors to HTTP status codes.
 * Connects to: board.service.ts, lib/auth.ts, app/api/board/route.ts, app/api/board/data/route.ts, app/api/board/assets/route.ts
 */

import { NextRequest, NextResponse } from "next/server";
import { ForbiddenError, NotFoundError, requireAuthUser } from "@/lib/auth";
import { boardService, BoardService } from "@/services/board.service";

export class BoardController {
  constructor(private readonly service: BoardService = boardService) {}

  private errorResponse(error: unknown, logContext?: string): NextResponse {
    if (logContext) console.error(logContext, error);
    if (error instanceof ForbiddenError) {
      return NextResponse.json(
        { success: false, message: error.message },
        { status: 403 },
      );
    }
    if (error instanceof NotFoundError) {
      return NextResponse.json(
        { success: false, message: error.message },
        { status: 404 },
      );
    }
    if (error instanceof Error && error.message === "OCC_CONFLICT_DETECTED") {
      return NextResponse.json(
        {
          success: false,
          conflict: true,
          message: "Concurrent edit conflict: newer version exists on server.",
        },
        { status: 409 },
      );
    }
    if (
      error instanceof Error &&
      error.message.startsWith("INVALID_CANVAS_PAYLOAD:")
    ) {
      return NextResponse.json(
        {
          success: false,
          message: error.message.replace("INVALID_CANVAS_PAYLOAD: ", ""),
        },
        { status: 400 },
      );
    }

    const message =
      error instanceof Error ? error.message : "Internal Server Error";
    return NextResponse.json({ success: false, message }, { status: 500 });
  }

  async handleSaveBoard(req: NextRequest): Promise<NextResponse> {
    try {
      const auth = await requireAuthUser();
      if (auth.errorResponse) return auth.errorResponse;

      let body: { name?: string; boardId?: string } = {};
      try {
        body = await req.json();
      } catch {
        // Fallback to empty body
      }

      const savedBoard = await this.service.saveBoard({
        userId: auth.user.id,
        name: body.name,
        boardId: body.boardId,
      });

      return NextResponse.json(
        { success: true, data: savedBoard },
        { status: 200 },
      );
    } catch (error: unknown) {
      return this.errorResponse(error);
    }
  }

  async handleGetBoard(req: NextRequest): Promise<NextResponse> {
    try {
      const auth = await requireAuthUser();
      if (auth.errorResponse) return auth.errorResponse;

      const { searchParams } = new URL(req.url);
      const boardId = searchParams.get("boardId");

      if (boardId) {
        const board = await this.service.getBoardById(boardId, auth.user.id);
        if (!board) {
          return NextResponse.json(
            { success: false, message: "Board not found" },
            { status: 404 },
          );
        }
        return NextResponse.json({ success: true, data: board }, { status: 200 });
      }

      const isStarred = searchParams.get("starred") === "true";
      const userBoards = isStarred
        ? await this.service.getStarredBoards(auth.user.id)
        : await this.service.getUserBoards(auth.user.id);
      return NextResponse.json(
        { success: true, data: userBoards },
        { status: 200 },
      );
    } catch (error: unknown) {
      return this.errorResponse(error);
    }
  }

  async handleDeleteBoard(req: NextRequest): Promise<NextResponse> {
    try {
      const auth = await requireAuthUser();
      if (auth.errorResponse) return auth.errorResponse;

      const { searchParams } = new URL(req.url);
      let boardId = searchParams.get("boardId");
      if (!boardId) {
        try {
          const body = await req.json();
          boardId = body.boardId;
        } catch {}
      }

      if (!boardId) {
        return NextResponse.json(
          { success: false, message: "Missing boardId" },
          { status: 400 },
        );
      }

      await this.service.deleteBoard(boardId, auth.user.id);
      return NextResponse.json(
        { success: true, message: "Board deleted successfully" },
        { status: 200 },
      );
    } catch (error: unknown) {
      return this.errorResponse(error);
    }
  }

  async handlePatchBoard(req: NextRequest): Promise<NextResponse> {
    try {
      const auth = await requireAuthUser();
      if (auth.errorResponse) return auth.errorResponse;

      const body = await req.json();
      if (!body.boardId) {
        return NextResponse.json(
          { success: false, message: "Missing boardId" },
          { status: 400 },
        );
      }

      let updatedBoard = null;
      if (typeof body.name === "string") {
        updatedBoard = await this.service.renameBoard(
          body.boardId,
          body.name,
          auth.user.id,
        );
      }
      if (typeof body.isStarred === "boolean") {
        updatedBoard = await this.service.toggleStar(
          body.boardId,
          body.isStarred,
          auth.user.id,
        );
      }

      return NextResponse.json(
        { success: true, data: updatedBoard },
        { status: 200 },
      );
    } catch (error: unknown) {
      return this.errorResponse(error);
    }
  }

  async handleSaveBoardData(req: NextRequest): Promise<NextResponse> {
    try {
      const auth = await requireAuthUser();
      if (auth.errorResponse) return auth.errorResponse;

      const body = await req.json();
      if (!body.boardId) {
        return NextResponse.json(
          { success: false, message: "Missing required boardId in body" },
          { status: 400 },
        );
      }

      const savedData = await this.service.saveBoardData({
        userId: auth.user.id,
        boardId: body.boardId,
        elements: body.elements,
        appState: body.appState,
        schemaVersion: body.schemaVersion,
        version: body.version,
      });

      return NextResponse.json(
        { success: true, data: savedData },
        { status: 200 },
      );
    } catch (error: unknown) {
      return this.errorResponse(
        error,
        "BoardController.handleSaveBoardData error:",
      );
    }
  }

  // Handle PATCH /api/board/data for explicit theme changes only
  async handlePatchBoardTheme(req: NextRequest): Promise<NextResponse> {
    try {
      const auth = await requireAuthUser();
      if (auth.errorResponse) return auth.errorResponse;

      const body = await req.json();
      if (
        !body.boardId ||
        (body.theme !== "light" && body.theme !== "dark")
      ) {
        return NextResponse.json(
          { success: false, message: "Valid boardId and theme required" },
          { status: 400 },
        );
      }

      const updated = await this.service.saveBoardTheme(
        auth.user.id,
        body.boardId,
        body.theme,
      );
      return NextResponse.json({ success: true, data: updated }, { status: 200 });
    } catch (error: unknown) {
      return this.errorResponse(error);
    }
  }

  // Handle POST /api/board/assets for separate image/binary file uploads
  async handleUploadBoardAssets(req: NextRequest): Promise<NextResponse> {
    try {
      const auth = await requireAuthUser();
      if (auth.errorResponse) return auth.errorResponse;

      const body = await req.json();
      if (!body.boardId || !body.files) {
        return NextResponse.json(
          { success: false, message: "boardId and files are required" },
          { status: 400 },
        );
      }

      const uploadedIds = await this.service.saveBoardAssets(
        auth.user.id,
        body.boardId,
        body.files,
      );
      return NextResponse.json(
        { success: true, data: { fileIds: uploadedIds } },
        { status: 200 },
      );
    } catch (error: unknown) {
      return this.errorResponse(error);
    }
  }

  async handleGetBoardData(req: NextRequest): Promise<NextResponse> {
    try {
      const auth = await requireAuthUser();
      if (auth.errorResponse) return auth.errorResponse;

      const { searchParams } = new URL(req.url);
      const boardId = searchParams.get("boardId");
      if (!boardId) {
        return NextResponse.json(
          { success: false, message: "Missing required boardId query param" },
          { status: 400 },
        );
      }

      const data = await this.service.getBoardDataByBoardId(
        boardId,
        auth.user.id,
      );
      return NextResponse.json(
        { success: true, data },
        {
          status: 200,
          headers: {
            "Cache-Control": "no-store, no-cache, must-revalidate, private",
            Pragma: "no-cache",
          },
        },
      );
    } catch (error: unknown) {
      return this.errorResponse(error);
    }
  }
}

export const boardController = new BoardController();
