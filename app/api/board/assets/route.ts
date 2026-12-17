/**
 * File: route.ts
 * Description: Dedicated API route for uploading binary image/canvas assets separately from canvas geometry saves.
 * Connects to: controllers/board.controller.ts
 */

import { NextRequest } from "next/server";
import { boardController } from "@/controllers/board.controller";

export async function POST(req: NextRequest) {
  return boardController.handleUploadBoardAssets(req);
}
