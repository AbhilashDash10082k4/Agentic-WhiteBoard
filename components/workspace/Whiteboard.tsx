/**
 * File: Whiteboard.tsx
 * Description: Core whiteboard workspace wiring Excalidraw canvas, reducer-managed UI state, XState autosave/AI, and overlays.
 * Connects to: whiteboard-ui-reducer.ts, FloatingToolBar.tsx, magnetic-connector-overlay.tsx, use-canvas-autosave.ts, scene-element-operations.ts
 */

"use client";

import dynamic from "next/dynamic";
import { Loader2, Check, AlertCircle, RefreshCw } from "lucide-react";
import { useTheme } from "next-themes";
import { Button } from "@/components/ui/button";
import { CanvasToolbar } from "@/components/workspace/canvas-toolbar";
import { CanvasBottomBar } from "@/components/workspace/canvas-bottom-bar";
import { FloatingToolBar } from "@/components/workspace/FloatingToolBar";
import { MagneticConnectorOverlay } from "@/components/workspace/magnetic-connector-overlay";
import { StickyNotePlacementOverlay } from "@/components/workspace/sticky-note-overlay";
import { ConflictResolutionDialog } from "@/components/workspace/conflict-resolution-dialog";
import { AIChatPopover } from "@/components/workspace/ai-chat/ai-chat-popover";
import { AIChatSidebar } from "@/components/workspace/ai-chat/ai-chat-sidebar";
import { ChatMessage } from "@/components/workspace/ai-chat/ai-chat-types";
import { ensureShapeTextContainer } from "./text-container-helper";
import {
  repairSceneStructure,
  computeCenteredViewportForElements,
} from "./scene-element-operations";
import { useCanvasAutoSave } from "@/hooks/use-canvas-autosave";
import { useDiagramGenerator } from "../../hooks/use-diagram-generator";
import { useElementStyleDefaults } from "@/hooks/use-element-style-defaults";
import {
  getSingleSelectedElement,
  getFloatingToolbarPosition,
} from "./selection-helper";
import {
  whiteboardUiReducer,
  INITIAL_WHITEBOARD_UI_STATE,
} from "./whiteboard-ui-reducer";
import "@excalidraw/excalidraw/index.css";
import "./whiteboard.css";
import { SetStateAction, useCallback, useEffect, useReducer, useRef, useState } from "react";

const Excalidraw = dynamic(
  async () => (await import("@excalidraw/excalidraw")).Excalidraw,
  {
    ssr: false,
    loading: () => (
      <div className="flex size-full items-center justify-center bg-muted/10">
        <Loader2 className="size-6 animate-spin text-muted-foreground" />
      </div>
    ),
  },
);

const UI_OPTIONS = {
  canvasActions: {
    loadScene: false,
    export: { saveFileToDisk: true },
    saveAsImage: true,
  },
};

interface WhiteboardProps {
  boardId: string;
  isSidebarOpen?: boolean;
}

export function Whiteboard({
  boardId,
  isSidebarOpen = false,
}: WhiteboardProps) {
  const {
    mounted,
    initialData,
    saveStatus,
    filesRef,
    excalidrawAPIRef,
    scheduleAutoSave,
    saveThemeChange,
    loadError,
    isLoading,
    isInConflict,
    isFetchingConflict,
    conflictSummary,
    retryLoad,
    resolveKeepLocal,
    resolveUseServer,
    resolveMerge,
  } = useCanvasAutoSave(boardId);

  const [apiReady, setApiReady] = useState<any>(null);
  const [uiState, dispatchUi] = useReducer(
    whiteboardUiReducer,
    INITIAL_WHITEBOARD_UI_STATE,
  );

  const { recordStyleChange, applyToolDefaults, getDefaultsForType } = useElementStyleDefaults(
    boardId,
    apiReady,
  );
  const isStickyToolRef = useRef(false);
  isStickyToolRef.current = uiState.activeTool === "sticky";

  const setMessages = useCallback((updater: SetStateAction<ChatMessage[]>) => {
    dispatchUi({ type: "MESSAGES_UPDATED", updater });
  }, []);

  const { isGenerating, handleGenerateDiagram } = useDiagramGenerator(
    excalidrawAPIRef,
    setMessages,
  );

  const { resolvedTheme } = useTheme();

  useEffect(() => {
    if (uiState.chatMode === "closed") return;
    const handleClickOutside = (e: MouseEvent | PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target?.closest("[data-ai-chat-container]") ||
        target?.closest("[data-ai-bottom-bar]")
      ) {
        return;
      }
      dispatchUi({ type: "CHAT_MODE_CHANGED", mode: "closed" });
    };
    window.addEventListener("pointerdown", handleClickOutside);
    return () => window.removeEventListener("pointerdown", handleClickOutside);
  }, [uiState.chatMode]);

  useEffect(() => {
    const onDblClick = () => {
      const api = excalidrawAPIRef.current;
      if (!api) return;
      const shape = getSingleSelectedElement(
        api.getSceneElements?.() || [],
        api.getAppState?.(),
      );
      if (shape && ["rectangle", "diamond", "ellipse"].includes(shape.type)) {
        ensureShapeTextContainer(shape, api);
      }
    };
    window.addEventListener("dblclick", onDblClick);
    return () => window.removeEventListener("dblclick", onDblClick);
  }, [excalidrawAPIRef]);

  const handleExcalidrawAPI = useCallback(
    (api: any) => {
      excalidrawAPIRef.current = api;
      setApiReady((prev: any) => (prev === api ? prev : api));
    },
    [excalidrawAPIRef],
  );

  // Run initial viewport centering, structure check, and file hydration after Excalidraw mounts
  useEffect(() => {
    if (!apiReady) return;
    try {
      const currentElements =
        apiReady.getSceneElementsIncludingDeleted?.() || [];
      const appState = apiReady.getAppState?.();
      const centeredViewport = computeCenteredViewportForElements(
        currentElements,
        appState?.width || (typeof window !== "undefined" ? window.innerWidth : 1280),
        appState?.height || (typeof window !== "undefined" ? window.innerHeight : 720),
      );
      if (currentElements.length > 0) {
        apiReady.updateScene({
          elements: repairSceneStructure(currentElements),
          appState: centeredViewport,
        });
      } else {
        apiReady.updateScene({ appState: centeredViewport });
      }
    } catch {
      // ignore
    }
    if (
      filesRef.current &&
      Object.keys(filesRef.current).length > 0 &&
      typeof apiReady.addFiles === "function"
    ) {
      apiReady.addFiles(Object.values(filesRef.current));
    }
  }, [apiReady, filesRef]);

  useEffect(() => {
    if (apiReady && resolvedTheme) {
      const target = resolvedTheme === "dark" ? "dark" : "light";
      if (apiReady.getAppState()?.theme !== target) {
        apiReady.updateScene({ appState: { theme: target } });
        void saveThemeChange(target);
      }
    }
  }, [apiReady, resolvedTheme, saveThemeChange]);

  const updateZoom = useCallback(
    (delta: number | null) => {
      const api = excalidrawAPIRef.current;
      if (!api) return;
      const current = api.getAppState()?.zoom?.value ?? 1;
      const value =
        delta === null ? 1 : Math.min(3, Math.max(0.1, current + delta));
      api.updateScene({ appState: { zoom: { value } } as any });
    },
    [excalidrawAPIRef],
  );

  const handleCanvasChange = useCallback(
    (elements: readonly any[], appState: any, files: any) => {
      if (!elements || !Array.isArray(elements)) return;
      if (appState?.activeTool?.type && !(isStickyToolRef.current && appState.activeTool.type === "selection")) {
        dispatchUi({ type: "TOOL_SELECTED", tool: appState.activeTool.type });
      }
      dispatchUi({
        type: "VIEWPORT_CHANGED",
        viewport: {
          scrollX: appState?.scrollX ?? 0,
          scrollY: appState?.scrollY ?? 0,
          zoom: appState?.zoom?.value ?? 1,
        },
      });
      const el = getSingleSelectedElement(elements, appState);
      if (el) {
        dispatchUi({
          type: "SELECTION_CHANGED",
          element: el,
          position: getFloatingToolbarPosition(el, appState),
        });
      } else {
        dispatchUi({ type: "SELECTION_CLEARED" });
      }
      scheduleAutoSave(elements, appState, files);
    },
    [scheduleAutoSave],
  );

  if (loadError && !initialData) {
    return (
      <div className="flex size-full flex-col items-center justify-center gap-4 bg-muted/10 p-6 text-center">
        <div className="flex size-12 items-center justify-center rounded-full bg-destructive/10 text-destructive">
          <AlertCircle className="size-6" />
        </div>
        <div className="space-y-1">
          <h3 className="text-base font-semibold text-foreground">
            Failed to load canvas
          </h3>
          <p className="max-w-sm text-sm text-muted-foreground">{loadError}</p>
        </div>
        <Button onClick={retryLoad} variant="outline" className="gap-2" disabled={isLoading}>
          <RefreshCw className={`size-4 ${isLoading ? "animate-spin" : ""}`} />
          Retry loading
        </Button>
      </div>
    );
  }

  if (!mounted || isLoading) {
    return (
      <div className="flex size-full items-center justify-center bg-muted/10">
        <Loader2 className="size-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="relative size-full pt-14 bg-background overflow-hidden">
      <CanvasToolbar
        excalidrawAPI={apiReady}
        activeTool={uiState.activeTool}
        isSidebarOpen={isSidebarOpen}
        onSelectTool={(toolId) => {
          dispatchUi({ type: "TOOL_SELECTED", tool: toolId });
          if (toolId !== "sticky") applyToolDefaults(toolId);
        }}
      />

      <AIChatPopover
        isOpen={uiState.chatMode === "popover"}
        activeSidekick={uiState.activeSidekick}
        onSelectSidekick={(sidekick) =>
          dispatchUi({ type: "SIDEKICK_SELECTED", sidekick })
        }
        onOpenSidePanel={() =>
          dispatchUi({ type: "CHAT_MODE_CHANGED", mode: "sidebar" })
        }
        onClose={() => dispatchUi({ type: "CHAT_MODE_CHANGED", mode: "closed" })}
        onSendMessage={(text) =>
          dispatchUi({
            type: "MESSAGE_SENT",
            message: {
              id: crypto.randomUUID(),
              role: "user",
              content: text,
              timestamp: new Date(),
            },
          })
        }
        onGenerateDiagram={handleGenerateDiagram}
        isGenerating={isGenerating}
      />

      <AIChatSidebar
        isOpen={uiState.chatMode === "sidebar"}
        messages={uiState.messages}
        activeSidekick={uiState.activeSidekick}
        onSelectSidekick={(sidekick) =>
          dispatchUi({ type: "SIDEKICK_SELECTED", sidekick })
        }
        onRestorePopover={() =>
          dispatchUi({ type: "CHAT_MODE_CHANGED", mode: "popover" })
        }
        onClose={() => dispatchUi({ type: "CHAT_MODE_CHANGED", mode: "closed" })}
        onSendMessage={(text) =>
          dispatchUi({
            type: "MESSAGE_SENT",
            message: {
              id: crypto.randomUUID(),
              role: "user",
              content: text,
              timestamp: new Date(),
            },
          })
        }
        onNewChat={() => dispatchUi({ type: "CHAT_RESET" })}
        onGenerateDiagram={handleGenerateDiagram}
        isGenerating={isGenerating}
      />

      <CanvasBottomBar
        zoom={Math.round(uiState.viewport.zoom * 100)}
        isSidebarOpen={isSidebarOpen}
        isRightSidebarOpen={uiState.chatMode === "sidebar"}
        isChatOpen={uiState.chatMode !== "closed"}
        onOpenChat={() =>
          dispatchUi({ type: "CHAT_MODE_CHANGED", mode: "popover" })
        }
        onZoomIn={() => updateZoom(0.1)}
        onZoomOut={() => updateZoom(-0.1)}
        onResetZoom={() => updateZoom(null)}
      />

      <div className="absolute right-4 bottom-16 z-20 pointer-events-none">
        {saveStatus === "saving" && (
          <div className="flex items-center gap-1.5 rounded-full border border-border/80 bg-background/90 px-3 py-1 text-[11px] font-medium text-muted-foreground shadow-xs backdrop-blur-md">
            <Loader2 className="size-3 animate-spin text-amber-500" />
            <span>Saving canvas...</span>
          </div>
        )}
        {saveStatus === "saved" && (
          <div className="flex items-center gap-1.5 rounded-full border border-border/80 bg-background/90 px-3 py-1 text-[11px] font-medium text-muted-foreground shadow-xs backdrop-blur-md">
            <Check className="size-3 text-emerald-500" />
            <span>All changes saved</span>
          </div>
        )}
      </div>

      <div className="relative size-full overflow-hidden">
        <MagneticConnectorOverlay
          selectedElement={uiState.selectedElement}
          excalidrawAPI={apiReady}
          viewport={uiState.viewport}
        />
        <StickyNotePlacementOverlay
          active={uiState.activeTool === "sticky"}
          excalidrawAPI={apiReady}
          viewport={uiState.viewport}
          theme={resolvedTheme === "dark" ? "dark" : "light"}
          styleDefaults={getDefaultsForType("sticky")}
          onActivate={() => {
            dispatchUi({ type: "TOOL_SELECTED", tool: "sticky" });
            apiReady?.setActiveTool?.({ type: "selection" });
          }}
          onDone={() => dispatchUi({ type: "TOOL_SELECTED", tool: "selection" })}
        />
        <Excalidraw
          theme={resolvedTheme === "dark" ? "dark" : "light"}
          initialData={initialData}
          onChange={handleCanvasChange}
          excalidrawAPI={handleExcalidrawAPI}
          UIOptions={UI_OPTIONS}
        />
      </div>

      <FloatingToolBar
        selectedElement={uiState.selectedElement}
        position={uiState.floatingPos}
        excalidrawAPI={apiReady}
        onStyleChange={(elType, updates) =>
          recordStyleChange(
            uiState.selectedElement?.customData?.stickyNote ? "sticky" : elType,
            updates,
          )
        }
        onClose={() => dispatchUi({ type: "SELECTION_CLEARED" })}
      />

      {isInConflict && (
        <ConflictResolutionDialog
          conflict={conflictSummary}
          isFetchingServer={isFetchingConflict}
          onMerge={resolveMerge}
          onKeepLocal={resolveKeepLocal}
          onUseServer={resolveUseServer}
        />
      )}
    </div>
  );
}
