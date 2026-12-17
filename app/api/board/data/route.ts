/**
 * File: route.ts
 * Description: Next.js API route handlers for saving canvas state, fetching state, and persisting theme updates.
 * Connects to: controllers/board.controller.ts
 */

import { NextRequest } from "next/server";
import { boardController } from "@/controllers/board.controller";

export async function POST(req: NextRequest) {
  return boardController.handleSaveBoardData(req);
}

export async function PATCH(req: NextRequest) {
  return boardController.handlePatchBoardTheme(req);
}

export async function GET(req: NextRequest) {
  return boardController.handleGetBoardData(req);
}
