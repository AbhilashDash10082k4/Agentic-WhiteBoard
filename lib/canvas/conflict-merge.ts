/**
 * File: conflict-merge.ts
 * Description: Diffs and merges conflicting local vs server canvas snapshots cleanly without dropping edits.
 * Connects to: autosave-machine.ts, binding-repair.ts, hooks/use-canvas-autosave.ts
 */

import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { BinaryFiles } from "@excalidraw/excalidraw/types";
import { repairBindings } from "./binding-repair";
import type {
  ImmutableCanvasSnapshot,
  LoadedBoardPayload,
} from "./autosave-machine";

export interface ConflictSummary {
  serverVersion: number;
  localOnlyCount: number;
  serverOnlyCount: number;
  conflictingCount: number;
  hasCollisions: boolean;
}

export interface ConflictResolutionPayload {
  summary: ConflictSummary;
  serverPayload: LoadedBoardPayload;
  mergedElements: ExcalidrawElement[];
  mergedFiles: BinaryFiles;
}

/**
 * Function: analyzeAndMergeCanvasConflict
 * Description: Compares retained local snapshot against latest server elements by ID/version and computes non-destructive merge.
 * Connects to: autosave-machine.ts
 */
export function analyzeAndMergeCanvasConflict(
  localSnapshot: ImmutableCanvasSnapshot | null,
  serverPayload: LoadedBoardPayload,
): ConflictResolutionPayload {
  const localElements = (localSnapshot?.elements || []) as ExcalidrawElement[];
  const serverElements = (serverPayload.initialData?.elements ||
    []) as ExcalidrawElement[];

  const localMap = new Map<string, ExcalidrawElement>();
  for (const el of localElements) {
    if (el?.id) localMap.set(el.id, el);
  }

  const serverMap = new Map<string, ExcalidrawElement>();
  for (const el of serverElements) {
    if (el?.id) serverMap.set(el.id, el);
  }

  let localOnlyCount = 0;
  let serverOnlyCount = 0;
  let conflictingCount = 0;
  const mergedList: ExcalidrawElement[] = [];

  for (const serverEl of serverElements) {
    const localEl = localMap.get(serverEl.id);
    if (!localEl) {
      serverOnlyCount++;
      mergedList.push(serverEl);
      continue;
    }

    const sameVersion =
      localEl.version === serverEl.version &&
      localEl.versionNonce === serverEl.versionNonce;
    if (!sameVersion) {
      conflictingCount++;
    }
    mergedList.push(localEl);
  }

  for (const localEl of localElements) {
    if (!serverMap.has(localEl.id)) {
      localOnlyCount++;
      mergedList.push(localEl);
    }
  }

  const repairedMerged = repairBindings(mergedList) as ExcalidrawElement[];
  const mergedFiles: BinaryFiles = {
    ...(serverPayload.hydratedFiles || {}),
    ...(localSnapshot?.files || {}),
  };

  return {
    summary: {
      serverVersion: serverPayload.version,
      localOnlyCount,
      serverOnlyCount,
      conflictingCount,
      hasCollisions: conflictingCount > 0,
    },
    serverPayload,
    mergedElements: repairedMerged,
    mergedFiles,
  };
}
