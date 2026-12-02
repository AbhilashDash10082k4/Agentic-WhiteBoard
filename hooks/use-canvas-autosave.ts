/**
 * File: use-canvas-autosave.ts
 * Description: Hook orchestrating canvas initial loading, error handling with retries, signature-based autosaving, and optimistic concurrency.
 * Connects to: Whiteboard.tsx, lib/canvas/element-normalizer.ts, lib/canvas/canvas-signature.ts, /api/board/data
 */

"use client";

import axios from "axios";
import { toast } from "@/hooks/use-toast";
import { sanitizeElements } from "@/lib/canvas/element-normalizer";
import { getCanvasSignature } from "@/lib/canvas/canvas-signature";
import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Function: useCanvasAutoSave
 * Description: Loads initial board data with explicit error tracking, exposes retry mechanism, and throttles canvas changes to save endpoint.
 * Connects to: Whiteboard.tsx
 */
export function useCanvasAutoSave(boardId: string) {
  const [mounted, setMounted] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [initialData, setInitialData] = useState<any>(null);
  const [saveStatus, setSaveStatus] = useState<"idle" | "saving" | "saved">(
    "idle",
  );

  const excalidrawAPIRef = useRef<any>(null);
  const filesRef = useRef<Record<string, any>>({});
  const saveTimerRef = useRef<NodeJS.Timeout | null>(null);
  const statusResetTimerRef = useRef<NodeJS.Timeout | null>(null);
  const currentVersionRef = useRef<number>(1);
  const lastSavedSigRef = useRef<string>("");
  const latestDataRef = useRef<any>(null);
  const isInitialLoadRef = useRef(true);
  const isSavingRef = useRef(false);
  const hasPendingChangesRef = useRef(false);

  const getMergedFiles = useCallback((extraFiles?: Record<string, any>) => {
    const sceneFiles = excalidrawAPIRef.current?.getFiles
      ? excalidrawAPIRef.current.getFiles()
      : {};
    return {
      ...filesRef.current,
      ...sceneFiles,
      ...(extraFiles || {}),
    };
  }, []);

  // Serialized, coalescing save coordinator preventing concurrent requests and stale-version races
  const saveCanvasChanges = useCallback(async () => {
    if (!latestDataRef.current || !boardId) return;

    if (isSavingRef.current) {
      hasPendingChangesRef.current = true;
      return;
    }

    const snapshot = latestDataRef.current;
    const allFiles = getMergedFiles(snapshot.files);
    const requestSig = getCanvasSignature(
      snapshot.elements,
      snapshot.appState,
      allFiles,
    );
    if (requestSig === lastSavedSigRef.current) {
      hasPendingChangesRef.current = false;
      return;
    }

    if (statusResetTimerRef.current) {
      clearTimeout(statusResetTimerRef.current);
      statusResetTimerRef.current = null;
    }

    isSavingRef.current = true;
    hasPendingChangesRef.current = false;
    setSaveStatus("saving");

    let succeeded = false;
    let shouldFlushNext = false;

    try {
      const res = await axios.post("/api/board/data", {
        boardId,
        version: currentVersionRef.current,
        elements: snapshot.elements,
        appState: snapshot.appState,
        files: allFiles,
      });

      if (res.data?.success && res.data?.data) {
        currentVersionRef.current =
          res.data.data.version ?? currentVersionRef.current + 1;
        lastSavedSigRef.current = requestSig;
        filesRef.current = allFiles;
        succeeded = true;

        const latest = latestDataRef.current;
        const latestFiles = latest ? getMergedFiles(latest.files) : allFiles;
        const latestSig = latest
          ? getCanvasSignature(latest.elements, latest.appState, latestFiles)
          : requestSig;
        shouldFlushNext =
          hasPendingChangesRef.current || latestSig !== requestSig;
      }
    } catch (error: any) {
      setSaveStatus("idle");
      toast({
        title:
          error?.response?.status === 409 ? "Sync Conflict" : "Save failed",
        description:
          error?.response?.status === 409
            ? "Newer version on server."
            : "Could not auto-save canvas changes.",
        variant: "destructive",
      });
    } finally {
      isSavingRef.current = false;
      if (succeeded && shouldFlushNext) {
        hasPendingChangesRef.current = false;
        void saveCanvasChanges();
      } else if (succeeded) {
        setSaveStatus("saved");
        statusResetTimerRef.current = setTimeout(
          () => setSaveStatus("idle"),
          2500,
        );
      } else {
        hasPendingChangesRef.current = false;
      }
    }
  }, [boardId, getMergedFiles]);

  const scheduleAutoSave = useCallback(
    (elements: readonly any[], appState: any, files: any) => {
      if (isInitialLoadRef.current) return;

      const mergedFiles = getMergedFiles(files);
      filesRef.current = mergedFiles;
      latestDataRef.current = { elements, appState, files: mergedFiles };

      const currentSig = getCanvasSignature(elements, appState, mergedFiles);
      if (currentSig === lastSavedSigRef.current) {
        if (saveTimerRef.current) {
          clearTimeout(saveTimerRef.current);
          saveTimerRef.current = null;
        }
        return;
      }

      if (isSavingRef.current) {
        hasPendingChangesRef.current = true;
        if (saveTimerRef.current) {
          clearTimeout(saveTimerRef.current);
          saveTimerRef.current = null;
        }
        return;
      }

      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = setTimeout(() => {
        saveTimerRef.current = null;
        void saveCanvasChanges();
      }, 5000);
    },
    [getMergedFiles, saveCanvasChanges],
  );

  const loadBoardData = useCallback(async () => {
    if (!boardId) return;
    setLoadError(null);
    setIsLoading(true);

    try {
      const res = await axios.get(`/api/board/data?boardId=${boardId}`);
      if (res.data?.success && res.data?.data) {
        const { elements, appState, files, version } = res.data.data;
        if (version) currentVersionRef.current = version;

        const loadedFiles = files && typeof files === "object" ? files : {};
        filesRef.current = { ...loadedFiles };

        if (elements || appState || Object.keys(loadedFiles).length > 0) {
          const sanitized = sanitizeElements(elements);
          setInitialData({
            elements: sanitized,
            appState: appState || {},
            files: loadedFiles,
          });
          lastSavedSigRef.current = getCanvasSignature(
            sanitized,
            appState || {},
            loadedFiles,
          );

          if (excalidrawAPIRef.current) {
            excalidrawAPIRef.current.updateScene({
              elements: sanitized,
              appState: appState || {},
            });
            if (
              Object.keys(loadedFiles).length > 0 &&
              typeof excalidrawAPIRef.current.addFiles === "function"
            ) {
              excalidrawAPIRef.current.addFiles(Object.values(loadedFiles));
            }
          }
        }
      }
    } catch (err: any) {
      const message =
        err?.response?.data?.message ||
        err?.message ||
        "Failed to load board data";
      console.error(
        `[useCanvasAutoSave] Initial board loading failed for board ${boardId}:`,
        err,
      );
      setLoadError(message);
      toast({
        title: "Failed to load board",
        description: message,
      });
    } finally {
      setIsLoading(false);
      setMounted(true);
      setTimeout(() => {
        isInitialLoadRef.current = false;
      }, 1000);
    }
  }, [boardId]);

  const retryLoad = useCallback(() => {
    isInitialLoadRef.current = true;
    loadBoardData();
  }, [loadBoardData]);

  useEffect(() => {
    loadBoardData();
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      if (statusResetTimerRef.current) clearTimeout(statusResetTimerRef.current);
    };
  }, [loadBoardData]);

  return {
    mounted,
    isLoading,
    loadError,
    retryLoad,
    initialData,
    saveStatus,
    filesRef,
    excalidrawAPIRef,
    scheduleAutoSave,
  };
}
