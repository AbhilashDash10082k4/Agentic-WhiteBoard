/**
 * File: use-canvas-autosave.ts
 * Description: Hook bridging Excalidraw scene snapshots to the XState autosave machine, asset uploads, and theme updates.
 * Connects to: Whiteboard.tsx, lib/canvas/autosave-machine.ts, lib/canvas/element-normalizer.ts, /api/board/data, /api/board/assets
 */

"use client";

import axios from "axios";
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
 * Description: Drives board hydration, authoritative immutable snapshot saving via XState, asset uploads, and theme saves.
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

      const res = await axios.post("/api/board/assets", { boardId, files: pending });
      if (res.data?.success) {
        for (const id of pendingIds) uploadedFileIdsRef.current.add(id);
      }
    },
    [boardId],
  );

  const machine = useMemo(
    () =>
      createAutosaveMachine(boardId, {
        loadBoard: async (id) => {
          isInitialLoadRef.current = true;
          try {
            const res = await axios.get<{ success?: boolean; data?: BoardDataResponse }>(
              `/api/board/data?boardId=${id}`,
            );
            const payload = res.data?.data;
            if (!res.data?.success || !payload) {
              return {
                initialData: null,
                version: 1,
                lastSavedSig: "",
                hydratedFiles: {},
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

            if (excalidrawAPIRef.current) {
              const currentAppState = excalidrawAPIRef.current.getAppState();
              excalidrawAPIRef.current.updateScene({
                elements: sanitized,
                appState: { ...currentAppState, ...(initialAppState as Partial<AppState>) },
              });
              if (Object.keys(loadedFiles).length > 0 && typeof excalidrawAPIRef.current.addFiles === "function") {
                excalidrawAPIRef.current.addFiles(Object.values(loadedFiles) as BinaryFileData[]);
              }
            }

            return {
              initialData: { elements: sanitized, appState: initialAppState, files: loadedFiles },
              version: payload.version ?? 1,
              lastSavedSig: sig,
              hydratedFiles: loadedFiles,
            };
          } finally {
            setTimeout(() => {
              isInitialLoadRef.current = false;
            }, 1000);
          }
        },
        saveSnapshot: async ({ snapshot, version }) => {
          await uploadMissingAssets(snapshot.files);
          const res = await axios
            .post<{ success?: boolean; data?: BoardDataResponse }>("/api/board/data", {
              boardId,
              schemaVersion: 2,
              version,
              elements: snapshot.elements,
              appState: snapshot.appState,
            })
            .catch((err: unknown) => {
              const status = axios.isAxiosError(err) ? err.response?.status : undefined;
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
            version: res.data?.data?.version ?? version + 1,
            savedSig: snapshot.signature,
            savedFiles: snapshot.files,
          };
        },
        onConflict: () =>
          toast({ title: "Sync Conflict", description: "Newer version on server.", variant: "destructive" }),
        onSaveError: (msg) =>
          toast({ title: "Save failed", description: msg, variant: "destructive" }),
        onLoadError: (msg) => toast({ title: "Failed to load board", description: msg }),
      }),
    [boardId, uploadMissingAssets],
  );

  const actorRef = useRef<ReturnType<typeof createActor<typeof machine>> | null>(
    null,
  );
  const [machineView, setMachineView] = useState<{
    isLoading: boolean;
    loadError: string | null;
    context: AutosaveContext;
  }>(() => ({
    isLoading: true,
    loadError: null,
    context: {
      boardId,
      initialData: null,
      hydratedFiles: {},
      version: 1,
      lastSavedSig: "",
      latestSnapshot: null,
      activeRequestSig: null,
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
        context: snap.context,
      });
      if (snap.matches("clean") && snap.context.saveStatus === "saved") {
        setTimeout(() => actor.send({ type: "RESET_STATUS" }), 2500);
      }
    });
    actor.start();
    return () => {
      sub.unsubscribe();
      actor.stop();
      if (actorRef.current === actor) actorRef.current = null;
    };
  }, [machine]);

  const scheduleAutoSave = useCallback(
    (
      elements: readonly ExcalidrawElement[],
      appState: AppState,
      files: BinaryFiles,
    ) => {
      if (isInitialLoadRef.current || !boardId || !actorRef.current) return;
      // Single authoritative file source from live Excalidraw scene; never merge older snapshot maps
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
        await axios.patch("/api/board/data", { boardId, theme });
      } catch (err) {
        console.error("[useCanvasAutoSave] Theme save failed:", err);
      }
    },
    [boardId],
  );

  const retryLoad = useCallback(() => {
    actorRef.current?.send({ type: "RETRY" });
  }, []);

  return {
    mounted: !machineView.isLoading,
    isLoading: machineView.isLoading,
    loadError: machineView.loadError,
    retryLoad,
    initialData: machineView.context.initialData,
    saveStatus: machineView.context.saveStatus,
    filesRef,
    excalidrawAPIRef,
    scheduleAutoSave,
    saveThemeChange,
  };
}
