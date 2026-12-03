import { NextRequest, NextResponse } from "next/server";
import { requireAuthUser } from "@/lib/auth";
import { boardService, BoardService } from "@/services/board.service";

// Controller controlling request input, auth extraction, and response output
export class BoardController {
  constructor(private readonly service: BoardService = boardService) {}

  // Handle POST /api/board (save / update board)
  async handleSaveBoard(req: NextRequest): Promise<NextResponse> {
    try {
      const auth = await requireAuthUser();
      if (auth.errorResponse) return auth.errorResponse;
      const { user } = auth;

      let body: { name?: string; boardId?: string } = {};
      try {
        body = await req.json();
      } catch {
        // Fallback to empty body
      }

      const savedBoard = await this.service.saveBoard({
        email: user.email,
        name: body.name,
        boardId: body.boardId,
      });

      return NextResponse.json(
        { success: true, data: savedBoard },
        { status: 200 },
      );
    } catch (error: unknown) {
      const message =
        error instanceof Error ? error.message : "Internal Server Error";
      const status = message === "Board not found" ? 404 : 500;
      return NextResponse.json({ success: false, message }, { status });
    }
  }

  // Handle GET /api/board or GET /api/board?boardId=...
  async handleGetBoard(req: NextRequest): Promise<NextResponse> {
    try {
      const { searchParams } = new URL(req.url);
      const boardId = searchParams.get("boardId");

      // Case 1: Specific board requested
      if (boardId) {
        const board = await this.service.getBoardById(boardId);
        if (!board) {
          return NextResponse.json(
            { success: false, message: "Board not found" },
            { status: 404 },
          );
        }
        return NextResponse.json(
          { success: true, data: board },
          { status: 200 },
        );
      }

      // Case 2: List all boards for the authenticated user (or starred only)
      const auth = await requireAuthUser();
      if (auth.errorResponse) return auth.errorResponse;
      const { user } = auth;

      const isStarred = searchParams.get("starred") === "true";
      const userBoards = isStarred
        ? await this.service.getStarredBoards(user.email)
        : await this.service.getUserBoards(user.email);
      return NextResponse.json(
        { success: true, data: userBoards },
        { status: 200 },
      );
    } catch (error: unknown) {
      const message =
        error instanceof Error ? error.message : "Internal Server Error";
      const status = message === "Board not found" ? 404 : 500;
      return NextResponse.json({ success: false, message }, { status });
    }
  }

  // Handle DELETE /api/board?boardId=...
  async handleDeleteBoard(req: NextRequest): Promise<NextResponse> {
    try {
      const auth = await requireAuthUser();
      if (auth.errorResponse) return auth.errorResponse;
      const { user } = auth;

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

      await this.service.deleteBoard(boardId, user.email);
      return NextResponse.json(
        { success: true, message: "Board deleted successfully" },
        { status: 200 },
      );
    } catch (error: unknown) {
      const message =
        error instanceof Error ? error.message : "Internal Server Error";
      const status = message === "Board not found" ? 404 : 500;
      return NextResponse.json({ success: false, message }, { status });
    }
  }

  // Handle PATCH /api/board (rename or toggle star)
  async handlePatchBoard(req: NextRequest): Promise<NextResponse> {
    try {
      const auth = await requireAuthUser();
      if (auth.errorResponse) return auth.errorResponse;
      const { user } = auth;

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
          user.email,
        );
      }
      if (typeof body.isStarred === "boolean") {
        updatedBoard = await this.service.toggleStar(
          body.boardId,
          body.isStarred,
          user.email,
        );
      }

      return NextResponse.json(
        { success: true, data: updatedBoard },
        { status: 200 },
      );
    } catch (error: unknown) {
      const message =
        error instanceof Error ? error.message : "Internal Server Error";
      const status = message === "Board not found" ? 404 : 500;
      return NextResponse.json({ success: false, message }, { status });
    }
  }

  // Handle POST /api/board/data (save/upsert canvas elements, appState, files)
  async handleSaveBoardData(req: NextRequest): Promise<NextResponse> {
    try {
      const auth = await requireAuthUser();
      if (auth.errorResponse) return auth.errorResponse;
      const { user } = auth;

      const body = await req.json();
      if (!body.boardId) {
        return NextResponse.json(
          { success: false, message: "Missing required boardId in body" },
          { status: 400 },
        );
      }

      const savedData = await this.service.saveBoardData({
        email: user.email,
        boardId: body.boardId,
        elements: body.elements,
        appState: body.appState,
        files: body.files,
        version: body.version,
      });

      return NextResponse.json(
        { success: true, data: savedData },
        { status: 200 },
      );
    } catch (error: unknown) {
      console.error("BoardController.handleSaveBoardData error:", error);
      if (error instanceof Error && error.message === "OCC_CONFLICT_DETECTED") {
        return NextResponse.json(
          {
            success: false,
            conflict: true,
            message:
              "Concurrent edit conflict: newer version exists on server.",
          },
          { status: 409 },
        );
      }

      const message =
        error instanceof Error ? error.message : "Internal Server Error";
      return NextResponse.json({ success: false, message }, { status: 500 });
    }
  }

  // Handle GET /api/board/data?boardId=...
  async handleGetBoardData(req: NextRequest): Promise<NextResponse> {
    try {
      const auth = await requireAuthUser();
      if (auth.errorResponse) return auth.errorResponse;
      const { user } = auth;
      const { searchParams } = new URL(req.url);
      const boardId = searchParams.get("boardId");

      if (!boardId) {
        return NextResponse.json(
          { success: false, message: "Missing required boardId query param" },
          { status: 400 },
        );
      }

      const data = await this.service.getBoardDataByBoardId(boardId);
      return NextResponse.json({ success: true, data }, { status: 200 });
    } catch (error: unknown) {
      const message =
        error instanceof Error ? error.message : "Internal Server Error";
      const status = message === "Board not found" ? 404 : 500;
      return NextResponse.json({ success: false, message }, { status });
    }
  }
}

export const boardController = new BoardController();
