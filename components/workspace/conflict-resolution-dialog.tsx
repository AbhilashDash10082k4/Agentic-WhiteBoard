/**
 * File: conflict-resolution-dialog.tsx
 * Description: Explicit UI prompt for resolving concurrent version conflicts (merge, overwrite local, or recover server state).
 * Connects to: Whiteboard.tsx, use-canvas-autosave.ts, conflict-merge.ts
 */

"use client";

import * as React from "react";
import { AlertTriangle, GitMerge, Upload, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ConflictSummary } from "@/lib/canvas/conflict-merge";

interface ConflictResolutionDialogProps {
  conflict: ConflictSummary | null;
  isFetchingServer?: boolean;
  onMerge: () => void;
  onKeepLocal: () => void;
  onUseServer: () => void;
}

/**
 * Function: ConflictResolutionDialog
 * Description: Renders an explicit non-dismissible action card whenever optimistic concurrency conflict requires user decision.
 * Connects to: Whiteboard.tsx
 */
export function ConflictResolutionDialog({
  conflict,
  isFetchingServer = false,
  onMerge,
  onKeepLocal,
  onUseServer,
}: ConflictResolutionDialogProps) {
  if (!conflict && !isFetchingServer) return null;

  return (
    <div className="fixed bottom-16 right-4 z-50 w-96 rounded-2xl border border-amber-500/40 bg-background/95 p-4 shadow-2xl backdrop-blur-xl animate-in fade-in slide-in-from-bottom-2">
      <div className="flex items-start gap-2.5">
        <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full bg-amber-500/15 text-amber-500">
          <AlertTriangle className="size-4" />
        </div>
        <div className="space-y-1 text-xs">
          <h4 className="font-semibold text-foreground">
            Sync conflict (server v{conflict?.serverVersion ?? "..."})
          </h4>
          {isFetchingServer || !conflict ? (
            <p className="text-muted-foreground">
              Fetching latest server version to compare changes...
            </p>
          ) : (
            <p className="text-muted-foreground">
              {conflict.localOnlyCount} local, {conflict.serverOnlyCount} server,{" "}
              {conflict.conflictingCount} overlapping edit(s). Choose how to
              proceed:
            </p>
          )}
        </div>
      </div>

      {conflict && !isFetchingServer && (
        <div className="mt-3 flex flex-col gap-1.5">
          <Button
            size="sm"
            variant={conflict.hasCollisions ? "outline" : "default"}
            onClick={onMerge}
            className="h-8 justify-start gap-2 text-xs cursor-pointer"
          >
            <GitMerge className="size-3.5" />
            <span>
              {conflict.hasCollisions
                ? "Merge (keep my edits on overlaps)"
                : "Merge changes cleanly"}
            </span>
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={onKeepLocal}
            className="h-8 justify-start gap-2 text-xs cursor-pointer"
          >
            <Upload className="size-3.5" />
            <span>Overwrite server with my canvas</span>
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={onUseServer}
            className="h-8 justify-start gap-2 text-xs text-destructive hover:text-destructive cursor-pointer"
          >
            <RotateCcw className="size-3.5" />
            <span>Discard local edits &amp; load server</span>
          </Button>
        </div>
      )}
    </div>
  );
}
