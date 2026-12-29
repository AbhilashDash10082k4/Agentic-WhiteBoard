/**
 * File: use-canvas-autosave.ts
 * Description: Hook bridging Excalidraw snapshots to XState autosave machine, asset uploads, theme saves, and conflict recovery.
 * Connects to: Whiteboard.tsx, lib/canvas/autosave-machine.ts, lib/canvas/conflict-merge.ts, /api/board/data, /api/board/assets
 */

"use client";

import { HttpError, httpGet, httpPatch, httpPost } from "@/lib/http/fetch-json";
import { createActor } from "xstate";
import { toast } from "@/hooks/use-toast";
import {
  sanitizeAppState,
  sanitizeElements,
} from "@/lib/canvas/element-normalizer";
import { getCanvasSignature } from "@/lib/canvas/canvas-signature";
import {
  createAutosaveMachine,
  createImmutableCanvasSnapshot,
  type AutosaveContext,
} from "@/lib/canvas/autosave-machine";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type {
  AppState,
  BinaryFileData,
  BinaryFiles,
  ExcalidrawImperativeAPI,
  ExcalidrawInitialDataState,
} from "@excalidraw/excalidraw/types";

interface BoardDataResponse {
  elements?: ExcalidrawElement[];
  appState?: ExcalidrawInitialDataState["appState"];
  files?: BinaryFiles;
  version?: number;
}

/**
 * Function: useCanvasAutoSave
 * Description: Drives board hydration, XState autosave + conflict resolution actions, asset upload, and theme saves.
 * Connects to: Whiteboard.tsx
 */
export function useCanvasAutoSave(boardId: string) {
  const excalidrawAPIRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const filesRef = useRef<BinaryFiles>({});
  const uploadedFileIdsRef = useRef<Set<string>>(new Set());
  const isInitialLoadRef = useRef(true);

  const uploadMissingAssets = useCallback(
    async (files: BinaryFiles) => {
      if (!boardId || !files) return;
      const pending: BinaryFiles = {};
      for (const [id, file] of Object.entries(files)) {
        if (file && !uploadedFileIdsRef.current.has(id)) {
          pending[id] = file;
        }
      }
      const pendingIds = Object.keys(pending);
      if (pendingIds.length === 0) return;

      const res = await httpPost<{ success?: boolean }>("/api/board/assets", {
        boardId,
        files: pending,
      });
      if (res?.success) {
        for (const id of pendingIds) uploadedFileIdsRef.current.add(id);
      }
    },
    [boardId],
  );

  const fetchBoardFromServer = useCallback(
    async (id: string) => {
      const res = await httpGet<{ success?: boolean; data?: BoardDataResponse }>(
        `/api/board/data?boardId=${id}`,
      );
      const payload = res?.data;
      if (!res?.success || !payload) {
        return {
          initialData: null,
          version: 1,
          lastSavedSig: "",
          hydratedFiles: {} as BinaryFiles,
        };
      }

      const loadedFiles: BinaryFiles =
        payload.files && typeof payload.files === "object" ? payload.files : {};
      filesRef.current = loadedFiles;
      uploadedFileIdsRef.current = new Set(Object.keys(loadedFiles));

      const sanitized = sanitizeElements(payload.elements, {
        knownFileIds: uploadedFileIdsRef.current,
      }) as ExcalidrawElement[];
      const initialAppState: ExcalidrawInitialDataState["appState"] = {
        ...sanitizeAppState(payload.appState, true),
        zoom: { value: 1 as any },
      };
      const sig = getCanvasSignature(sanitized, initialAppState, loadedFiles);

      return {
        initialData: { elements: sanitized, appState: initialAppState, files: loadedFiles },
        version: payload.version ?? 1,
        lastSavedSig: sig,
        hydratedFiles: loadedFiles,
      };
    },
    [],
  );

  const applySceneToEditor = useCallback(
    (
      elements: readonly ExcalidrawElement[],
      appStatePatch: Record<string, unknown>,
      files: BinaryFiles,
    ) => {
      const api = excalidrawAPIRef.current;
      if (!api) return;
      isInitialLoadRef.current = true;
      const currentAppState = api.getAppState();
      api.updateScene({
        elements,
        appState: { ...currentAppState, ...(appStatePatch as Partial<AppState>) },
      });
      if (Object.keys(files).length > 0 && typeof api.addFiles === "function") {
        api.addFiles(Object.values(files) as BinaryFileData[]);
      }
      setTimeout(() => {
        isInitialLoadRef.current = false;
      }, 300);
    },
    [],
  );

  const machine = useMemo(
    () =>
      createAutosaveMachine(boardId, {
        loadBoard: async (id) => {
          isInitialLoadRef.current = true;
          try {
            const loaded = await fetchBoardFromServer(id);
            if (loaded.initialData && excalidrawAPIRef.current) {
              applySceneToEditor(
                (loaded.initialData.elements || []) as ExcalidrawElement[],
                (loaded.initialData.appState || {}) as Record<string, unknown>,
                loaded.hydratedFiles,
              );
            }
            return loaded;
          } finally {
            setTimeout(() => {
              isInitialLoadRef.current = false;
            }, 150);
          }
        },
        onApplyResolvedScene: applySceneToEditor,
        saveSnapshot: async ({ snapshot, version }) => {
          await uploadMissingAssets(snapshot.files);
          const res = await httpPost<{ success?: boolean; data?: BoardDataResponse }>(
            "/api/board/data",
            {
              boardId,
              schemaVersion: 2,
              version,
              elements: snapshot.elements,
              appState: snapshot.appState,
            },
          ).catch((err: unknown) => {
            const status = err instanceof HttpError ? err.status : undefined;
            throw Object.assign(
              new Error(
                status === 409
                  ? "Newer version on server."
                  : "Could not auto-save canvas changes.",
              ),
              { isConflict: status === 409 },
            );
          });

          filesRef.current = snapshot.files;
          return {
            version: res?.data?.version ?? version + 1,
            savedSig: snapshot.signature,
            savedFiles: snapshot.files,
          };
        },
        onConflict: () =>
          toast({
            title: "Sync Conflict",
            description: "Another version exists on server. Choose how to resolve.",
            variant: "destructive",
          }),
        onSaveError: (msg) =>
          toast({ title: "Save failed", description: msg, variant: "destructive" }),
        onLoadError: (msg) => toast({ title: "Failed to load board", description: msg }),
      }),
    [applySceneToEditor, boardId, fetchBoardFromServer, uploadMissingAssets],
  );

  const actorRef = useRef<ReturnType<typeof createActor<typeof machine>> | null>(
    null,
  );
  const [machineView, setMachineView] = useState<{
    isLoading: boolean;
    loadError: string | null;
    isInConflict: boolean;
    isFetchingConflict: boolean;
    context: AutosaveContext;
  }>(() => ({
    isLoading: true,
    loadError: null,
    isInConflict: false,
    isFetchingConflict: false,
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
  }));

  useEffect(() => {
    const actor = createActor(machine);
    actorRef.current = actor;
    const sub = actor.subscribe((snap) => {
      setMachineView({
        isLoading: snap.matches("loading"),
        loadError: snap.matches("loadError") ? snap.context.errorMessage : null,
        isInConflict: snap.matches("conflict"),
        isFetchingConflict: snap.matches({ conflict: "loadingServer" }),
        context: snap.context,
      });
      if (snap.matches("clean") && snap.context.saveStatus === "saved") {
        setTimeout(() => actor.send({ type: "RESET_STATUS" }), 2500);
      }
    });
    const flushPendingBeforeUnload = () => {
      const ctx = actor.getSnapshot().context;
      const pending = ctx.latestSnapshot;
      if (
        !boardId ||
        !pending ||
        pending.signature === ctx.lastSavedSig ||
        actor.getSnapshot().matches("conflict")
      ) {
        return;
      }
      void httpPost(
        "/api/board/data",
        {
          boardId,
          schemaVersion: 2,
          version: ctx.version,
          elements: pending.elements,
          appState: pending.appState,
        },
        { keepalive: true },
      ).catch(() => {});
    };

    window.addEventListener("pagehide", flushPendingBeforeUnload);
    actor.start();
    return () => {
      window.removeEventListener("pagehide", flushPendingBeforeUnload);
      sub.unsubscribe();
      actor.stop();
      if (actorRef.current === actor) actorRef.current = null;
    };
  }, [boardId, machine]);

  const scheduleAutoSave = useCallback(
    (
      elements: readonly ExcalidrawElement[],
      appState: AppState,
      files: BinaryFiles,
    ) => {
      if (isInitialLoadRef.current || !boardId || !actorRef.current) return;
      const authoritativeFiles =
        excalidrawAPIRef.current?.getFiles?.() ?? files ?? {};
      const snapshot = createImmutableCanvasSnapshot(
        elements,
        appState,
        authoritativeFiles,
      );
      actorRef.current.send({ type: "CANVAS_CHANGED", snapshot });
    },
    [boardId],
  );

  const saveThemeChange = useCallback(
    async (theme: "light" | "dark") => {
      if (!boardId || isInitialLoadRef.current) return;
      try {
        await httpPatch("/api/board/data", { boardId, theme });
      } catch (err) {
        console.error("[useCanvasAutoSave] Theme save failed:", err);
      }
    },
    [boardId],
  );

  const retryLoad = useCallback(() => actorRef.current?.send({ type: "RETRY" }), []);
  const resolveKeepLocal = useCallback(
    () => actorRef.current?.send({ type: "RESOLVE_KEEP_LOCAL" }),
    [],
  );
  const resolveUseServer = useCallback(
    () => actorRef.current?.send({ type: "RESOLVE_USE_SERVER" }),
    [],
  );
  const resolveMerge = useCallback(
    () => actorRef.current?.send({ type: "RESOLVE_MERGE" }),
    [],
  );

  return {
    mounted: !machineView.isLoading,
    isLoading: machineView.isLoading,
    loadError: machineView.loadError,
    isInConflict: machineView.isInConflict,
    isFetchingConflict: machineView.isFetchingConflict,
    conflictSummary: machineView.context.conflictData?.summary ?? null,
    retryLoad,
    resolveKeepLocal,
    resolveUseServer,
    resolveMerge,
    initialData: machineView.context.initialData,
    saveStatus: machineView.context.saveStatus,
    filesRef,
    excalidrawAPIRef,
    scheduleAutoSave,
    saveThemeChange,
  };
}
