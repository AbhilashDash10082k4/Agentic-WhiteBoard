/**
 * File: components/workspace/sticky-note-overlay.tsx
 * Purpose: Handles `N` keyboard shortcut and click/drag sticky note placement overlay on the Excalidraw canvas.
 * Connects to: Whiteboard.tsx, sticky-note-helper.ts, use-element-style-defaults.ts
 * Functions:
 *   - StickyNotePlacementOverlay: Registers shortcut listener and renders active crosshair placement layer.
 */

"use client";

import * as React from "react";
import { STICKY_DEFAULT_SIZE, createStickyNoteOnCanvas } from "./sticky-note-helper";
import type { ElementStyleRecord } from "@/hooks/use-element-style-defaults";

interface StickyNotePlacementOverlayProps {
  active: boolean;
  excalidrawAPI: any;
  viewport: { scrollX: number; scrollY: number; zoom: number };
  theme: "light" | "dark";
  styleDefaults?: ElementStyleRecord;
  onActivate: () => void;
  onDone: () => void;
}

interface DragState {
  startX: number;
  startY: number;
  curX: number;
  curY: number;
}

function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
}

export function StickyNotePlacementOverlay({
  active,
  excalidrawAPI,
  viewport,
  theme,
  styleDefaults,
  onActivate,
  onDone,
}: StickyNotePlacementOverlayProps) {
  const overlayRef = React.useRef<HTMLDivElement | null>(null);
  const [drag, setDrag] = React.useState<DragState | null>(null);

  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && active) {
        setDrag(null);
        onDone();
        return;
      }
      if (
        (e.key === "n" || e.key === "N") &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !isEditableTarget(e.target)
      ) {
        if (excalidrawAPI?.getAppState?.()?.editingElement) return;
        e.preventDefault();
        onActivate();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, excalidrawAPI, onActivate, onDone]);

  if (!active) return null;

  const toScene = (clientX: number, clientY: number) => {
    const rect = overlayRef.current?.getBoundingClientRect();
    const relX = clientX - (rect?.left ?? 0);
    const relY = clientY - (rect?.top ?? 0);
    const zoom = viewport.zoom || 1;
    return {
      screenX: relX,
      screenY: relY,
      sceneX: relX / zoom - (viewport.scrollX ?? 0),
      sceneY: relY / zoom - (viewport.scrollY ?? 0),
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const pt = toScene(e.clientX, e.clientY);
    setDrag({ startX: pt.screenX, startY: pt.screenY, curX: pt.screenX, curY: pt.screenY });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drag) return;
    const pt = toScene(e.clientX, e.clientY);
    setDrag((prev) => (prev ? { ...prev, curX: pt.screenX, curY: pt.screenY } : null));
  };

  const handlePointerUp = async (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drag) return;
    const currentDrag = drag;
    setDrag(null);
    const rect = overlayRef.current?.getBoundingClientRect();
    const zoom = viewport.zoom || 1;
    const dx = Math.abs(currentDrag.curX - currentDrag.startX);
    const dy = Math.abs(currentDrag.curY - currentDrag.startY);

    let bounds: { x: number; y: number; width: number; height: number };
    if (dx >= 24 && dy >= 24) {
      const left = Math.min(currentDrag.startX, currentDrag.curX);
      const top = Math.min(currentDrag.startY, currentDrag.curY);
      bounds = {
        x: left / zoom - (viewport.scrollX ?? 0),
        y: top / zoom - (viewport.scrollY ?? 0),
        width: dx / zoom,
        height: dy / zoom,
      };
    } else {
      const centerSceneX = currentDrag.curX / zoom - (viewport.scrollX ?? 0);
      const centerSceneY = currentDrag.curY / zoom - (viewport.scrollY ?? 0);
      bounds = {
        x: centerSceneX - STICKY_DEFAULT_SIZE / 2,
        y: centerSceneY - STICKY_DEFAULT_SIZE / 2,
        width: STICKY_DEFAULT_SIZE,
        height: STICKY_DEFAULT_SIZE,
      };
    }
    void rect;
    await createStickyNoteOnCanvas({
      api: excalidrawAPI,
      bounds,
      theme,
      defaults: styleDefaults,
    });
    onDone();
  };

  const previewLeft = drag ? Math.min(drag.startX, drag.curX) : 0;
  const previewTop = drag ? Math.min(drag.startY, drag.curY) : 0;
  const previewW = drag ? Math.abs(drag.curX - drag.startX) : 0;
  const previewH = drag ? Math.abs(drag.curY - drag.startY) : 0;

  return (
    <div
      ref={overlayRef}
      data-testid="sticky-note-placement-overlay"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      className="absolute inset-0 z-20 cursor-crosshair"
      title="Click or drag to place Sticky Note (Esc to cancel)"
    >
      {drag && previewW >= 12 && previewH >= 12 && (
        <div
          className="pointer-events-none absolute rounded-lg border-2 border-dashed border-amber-500 bg-amber-400/20"
          style={{ left: previewLeft, top: previewTop, width: previewW, height: previewH }}
        />
      )}
    </div>
  );
}
