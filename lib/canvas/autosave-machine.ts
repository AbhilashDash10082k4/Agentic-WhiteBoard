/**
 * File: autosave-machine.ts
 * Description: XState v5 autosave state machine with serialized coalescing and explicit conflict fetch/merge/overwrite/recovery states.
 * Connects to: hooks/use-canvas-autosave.ts, conflict-merge.ts, element-normalizer.ts, canvas-signature.ts
 */

import { setup, assign, fromPromise } from "xstate";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type {
  BinaryFiles,
  ExcalidrawInitialDataState,
} from "@excalidraw/excalidraw/types";
import {
  filterPersistableElements,
  sanitizeAppState,
} from "./element-normalizer";
import { getCanvasSignature } from "./canvas-signature";
import {
  analyzeAndMergeCanvasConflict,
  type ConflictResolutionPayload,
} from "./conflict-merge";

export interface ImmutableCanvasSnapshot {
  readonly elements: readonly ExcalidrawElement[];
  readonly appState: Record<string, unknown>;
  readonly files: BinaryFiles;
  readonly signature: string;
}

export interface LoadedBoardPayload {
  initialData: ExcalidrawInitialDataState | null;
  version: number;
  lastSavedSig: string;
  hydratedFiles: BinaryFiles;
}

export interface SaveSnapshotInput {
  snapshot: ImmutableCanvasSnapshot;
  version: number;
}

export interface SaveSnapshotResult {
  version: number;
  savedSig: string;
  savedFiles: BinaryFiles;
}

export interface AutosaveContext {
  boardId: string;
  initialData: ExcalidrawInitialDataState | null;
  hydratedFiles: BinaryFiles;
  version: number;
  lastSavedSig: string;
  latestSnapshot: ImmutableCanvasSnapshot | null;
  activeRequestSig: string | null;
  conflictData: ConflictResolutionPayload | null;
  errorMessage: string | null;
  saveStatus: "idle" | "saving" | "saved";
}

export type AutosaveEvent =
  | { type: "CANVAS_CHANGED"; snapshot: ImmutableCanvasSnapshot }
  | { type: "FLUSH" }
  | { type: "RETRY" }
  | { type: "RESOLVE_KEEP_LOCAL" }
  | { type: "RESOLVE_USE_SERVER" }
  | { type: "RESOLVE_MERGE" }
  | { type: "RESET_STATUS" };

/**
 * Function: createImmutableCanvasSnapshot
 * Description: Captures elements, sanitized appState, and authoritative scene files together as one immutable save snapshot.
 * Connects to: hooks/use-canvas-autosave.ts, autosave-machine.ts
 */
export function createImmutableCanvasSnapshot(
  elements: readonly ExcalidrawElement[],
  appState: unknown,
  authoritativeFiles: BinaryFiles,
): ImmutableCanvasSnapshot {
  const persistableElements = Object.freeze([
    ...filterPersistableElements(elements),
  ]) as readonly ExcalidrawElement[];
  const safeAppState = Object.freeze(sanitizeAppState(appState, false));
  const filesSnapshot = Object.freeze({ ...(authoritativeFiles || {}) });
  const signature = getCanvasSignature(
    persistableElements,
    safeAppState,
    filesSnapshot,
  );

  return Object.freeze({
    elements: persistableElements,
    appState: safeAppState,
    files: filesSnapshot,
    signature,
  });
}

export interface AutosaveActors {
  loadBoard: (boardId: string) => Promise<LoadedBoardPayload>;
  saveSnapshot: (input: SaveSnapshotInput) => Promise<SaveSnapshotResult>;
  onApplyResolvedScene?: (
    elements: readonly ExcalidrawElement[],
    appState: Record<string, unknown>,
    files: BinaryFiles,
  ) => void;
  onConflict?: () => void;
  onSaveError?: (message: string) => void;
  onLoadError?: (message: string) => void;
}

/**
 * Function: createAutosaveMachine
 * Description: Builds XState v5 autosave workflow supporting conflict diffing, live edit retention, merge, overwrite, and recovery.
 * Connects to: hooks/use-canvas-autosave.ts
 */
export function createAutosaveMachine(boardId: string, actors: AutosaveActors) {
  return setup({
    types: {
      context: {} as AutosaveContext,
      events: {} as AutosaveEvent,
    },
    delays: {
      DEBOUNCE_DELAY: 1200,
      RETRY_DELAY: 5000,
    },
    guards: {
      isDirty: ({ context, event }) =>
        event.type === "CANVAS_CHANGED" &&
        event.snapshot.signature !== context.lastSavedSig,
      matchesLastSavedSig: ({ context, event }) =>
        event.type === "CANVAS_CHANGED" &&
        event.snapshot.signature === context.lastSavedSig,
      hasPendingSnapshot: ({ context }) =>
        Boolean(
          context.latestSnapshot &&
            context.latestSnapshot.signature !== context.activeRequestSig,
        ),
      isConflictError: ({ event }) =>
        Boolean((event as { error?: { isConflict?: boolean } }).error?.isConflict),
    },
    actions: {
      storeLatestSnapshot: assign({
        latestSnapshot: ({ event, context }) =>
          event.type === "CANVAS_CHANGED"
            ? event.snapshot
            : context.latestSnapshot,
      }),
      refreshConflictSummary: assign(({ context, event }) => {
        if (!context.conflictData || event.type !== "CANVAS_CHANGED") return {};
        return {
          conflictData: analyzeAndMergeCanvasConflict(
            event.snapshot,
            context.conflictData.serverPayload,
          ),
        };
      }),
      recordLoadSuccess: assign(({ event }) => {
        const output = (event as unknown as { output: LoadedBoardPayload }).output;
        return {
          initialData: output.initialData,
          version: output.version,
          lastSavedSig: output.lastSavedSig,
          hydratedFiles: output.hydratedFiles,
          latestSnapshot: null,
          conflictData: null,
          errorMessage: null,
          saveStatus: "idle" as const,
        };
      }),
      recordLoadError: assign(({ event }) => {
        const err = (event as { error?: Error }).error;
        const message = err?.message || "Failed to load board data";
        actors.onLoadError?.(message);
        return { errorMessage: message, saveStatus: "idle" as const };
      }),
      recordConflictServerFetch: assign(({ event, context }) => {
        const serverPayload = (event as unknown as { output: LoadedBoardPayload })
          .output;
        return {
          conflictData: analyzeAndMergeCanvasConflict(
            context.latestSnapshot,
            serverPayload,
          ),
          errorMessage: null,
        };
      }),
      applyKeepLocalResolution: assign(({ context }) => ({
        version:
          context.conflictData?.summary.serverVersion ?? context.version,
        conflictData: null,
        errorMessage: null,
      })),
      applyMergeResolution: assign(({ context }) => {
        const c = context.conflictData;
        if (!c) return {};
        const mergedSnapshot = createImmutableCanvasSnapshot(
          c.mergedElements,
          context.latestSnapshot?.appState ??
            c.serverPayload.initialData?.appState ??
            {},
          c.mergedFiles,
        );
        actors.onApplyResolvedScene?.(
          mergedSnapshot.elements,
          mergedSnapshot.appState,
          mergedSnapshot.files,
        );
        return {
          version: c.summary.serverVersion,
          latestSnapshot: mergedSnapshot,
          conflictData: null,
          errorMessage: null,
        };
      }),
      applyUseServerResolution: assign(({ context }) => {
        const c = context.conflictData;
        if (!c) return {};
        const serverElements = (c.serverPayload.initialData?.elements ||
          []) as ExcalidrawElement[];
        const serverAppState = (c.serverPayload.initialData?.appState ||
          {}) as Record<string, unknown>;
        actors.onApplyResolvedScene?.(
          serverElements,
          serverAppState,
          c.serverPayload.hydratedFiles,
        );
        return {
          initialData: c.serverPayload.initialData,
          version: c.summary.serverVersion,
          lastSavedSig: c.serverPayload.lastSavedSig,
          hydratedFiles: c.serverPayload.hydratedFiles,
          latestSnapshot: null,
          conflictData: null,
          errorMessage: null,
          saveStatus: "idle" as const,
        };
      }),
      prepareSave: assign({
        activeRequestSig: ({ context }) =>
          context.latestSnapshot?.signature ?? null,
        saveStatus: "saving" as const,
        errorMessage: null,
      }),
      recordSaveSuccess: assign(({ event, context }) => {
        const output = (event as unknown as { output: SaveSnapshotResult }).output;
        return {
          version: output.version,
          lastSavedSig: output.savedSig,
          hydratedFiles: output.savedFiles,
          activeRequestSig: null,
          errorMessage: null,
          saveStatus:
            context.latestSnapshot &&
            context.latestSnapshot.signature !== output.savedSig
              ? ("saving" as const)
              : ("saved" as const),
        };
      }),
      recordSaveError: assign(({ event }) => {
        const err = (
          event as { error?: { message?: string; isConflict?: boolean } }
        ).error;
        const message = err?.message || "Could not auto-save canvas changes.";
        if (err?.isConflict) actors.onConflict?.();
        else actors.onSaveError?.(message);
        return {
          errorMessage: message,
          activeRequestSig: null,
          saveStatus: "idle" as const,
        };
      }),
      clearSaveStatus: assign({ saveStatus: "idle" as const }),
    },
    actors: {
      loadBoard: fromPromise(async ({ input }: { input: string }) =>
        actors.loadBoard(input),
      ),
      saveSnapshot: fromPromise(async ({ input }: { input: SaveSnapshotInput }) =>
        actors.saveSnapshot(input),
      ),
    },
  }).createMachine({
    id: `canvasAutosave-${boardId}`,
    initial: "loading",
    context: {
      boardId,
      initialData: null,
      hydratedFiles: {},
      version: 1,
      lastSavedSig: "",
      latestSnapshot: null,
      activeRequestSig: null,
      conflictData: null,
      errorMessage: null,
      saveStatus: "idle",
    },
    on: { RESET_STATUS: { actions: "clearSaveStatus" } },
    states: {
      loading: {
        invoke: {
          src: "loadBoard",
          input: ({ context }) => context.boardId,
          onDone: { target: "clean", actions: "recordLoadSuccess" },
          onError: { target: "loadError", actions: "recordLoadError" },
        },
      },
      loadError: { on: { RETRY: "loading" } },
      clean: {
        on: {
          CANVAS_CHANGED: {
            guard: "isDirty",
            target: "scheduled",
            actions: "storeLatestSnapshot",
          },
          FLUSH: {
            guard: ({ context }) =>
              Boolean(
                context.latestSnapshot &&
                  context.latestSnapshot.signature !== context.lastSavedSig,
              ),
            target: "saving",
          },
          RETRY: "loading",
        },
      },
      scheduled: {
        after: { DEBOUNCE_DELAY: "saving" },
        on: {
          CANVAS_CHANGED: [
            {
              guard: "matchesLastSavedSig",
              target: "clean",
              actions: "storeLatestSnapshot",
            },
            {
              target: "scheduled",
              reenter: true,
              actions: "storeLatestSnapshot",
            },
          ],
          FLUSH: "saving",
          RETRY: "loading",
        },
      },
      saving: {
        initial: "inFlight",
        entry: "prepareSave",
        invoke: {
          src: "saveSnapshot",
          input: ({ context }) => ({
            snapshot: context.latestSnapshot!,
            version: context.version,
          }),
          onDone: [
            {
              guard: "hasPendingSnapshot",
              target: "saving",
              reenter: true,
              actions: "recordSaveSuccess",
            },
            { target: "clean", actions: "recordSaveSuccess" },
          ],
          onError: [
            {
              guard: "isConflictError",
              target: "conflict",
              actions: "recordSaveError",
            },
            { target: "saveError", actions: "recordSaveError" },
          ],
        },
        states: {
          inFlight: {
            on: {
              CANVAS_CHANGED: {
                target: "pendingChanges",
                actions: "storeLatestSnapshot",
              },
            },
          },
          pendingChanges: {
            on: { CANVAS_CHANGED: { actions: "storeLatestSnapshot" } },
          },
        },
      },
      conflict: {
        initial: "loadingServer",
        on: {
          CANVAS_CHANGED: {
            actions: ["storeLatestSnapshot", "refreshConflictSummary"],
          },
        },
        states: {
          loadingServer: {
            invoke: {
              src: "loadBoard",
              input: ({ context }) => context.boardId,
              onDone: {
                target: "awaitingDecision",
                actions: "recordConflictServerFetch",
              },
              onError: { target: "#canvasAutosave-" + boardId + ".loadError", actions: "recordLoadError" },
            },
          },
          awaitingDecision: {
            on: {
              RESOLVE_KEEP_LOCAL: {
                target: "#canvasAutosave-" + boardId + ".saving",
                actions: "applyKeepLocalResolution",
              },
              RESOLVE_MERGE: {
                target: "#canvasAutosave-" + boardId + ".saving",
                actions: "applyMergeResolution",
              },
              RESOLVE_USE_SERVER: {
                target: "#canvasAutosave-" + boardId + ".clean",
                actions: "applyUseServerResolution",
              },
              RETRY: "loadingServer",
            },
          },
        },
      },
      saveError: {
        after: { RETRY_DELAY: "scheduled" },
        on: {
          CANVAS_CHANGED: { target: "scheduled", actions: "storeLatestSnapshot" },
          FLUSH: "saving",
          RETRY: "loading",
        },
      },
    },
  });
}
