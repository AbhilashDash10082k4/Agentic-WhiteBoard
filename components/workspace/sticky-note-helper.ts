/**
 * File: components/workspace/sticky-note-helper.ts
 * Purpose: Builds and inserts native Excalidraw sticky-note containers with bound editable text and warm defaults.
 * Connects to: sticky-note-overlay.tsx, ai-canvas-generator.ts, scene-element-operations.ts, use-element-style-defaults.ts
 * Functions:
 *   - createStickyNoteOnCanvas: Creates sticky rectangle + bound text, repairs bindings, and activates inline editing.
 */

import { convertToElements } from "./ai-chat/ai-canvas-generator";
import { updateElementBindings } from "./scene-element-operations";
import type { ElementStyleRecord } from "@/hooks/use-element-style-defaults";

export const STICKY_DEFAULT_SIZE = 220;

interface CreateStickyNoteParams {
  api: any;
  bounds: { x: number; y: number; width: number; height: number };
  theme: "light" | "dark";
  defaults?: ElementStyleRecord;
}

// Format day+month footer hint like "27 Dec" if user prefers clean empty note header.
function getDefaultStickyLabel(): string {
  return "Note";
}

// Create rounded amber sticky note container + bound text and enter Excalidraw inline text edit mode.
export async function createStickyNoteOnCanvas({
  api,
  bounds,
  theme,
  defaults = {},
}: CreateStickyNoteParams): Promise<void> {
  if (!api) return;

  const stickyId = `sticky-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const isDark = theme === "dark";

  const skeleton = {
    type: "rectangle",
    id: stickyId,
    x: bounds.x,
    y: bounds.y,
    width: Math.max(120, bounds.width),
    height: Math.max(120, bounds.height),
    strokeColor: defaults.strokeColor ?? (isDark ? "#92600a" : "#eab308"),
    backgroundColor: defaults.backgroundColor ?? (isDark ? "#5c3b09" : "#fef08a"),
    fillStyle: defaults.fillStyle ?? "solid",
    strokeWidth: defaults.strokeWidth ?? 1,
    strokeStyle: defaults.strokeStyle ?? "solid",
    roughness: defaults.roughness ?? 0,
    opacity: defaults.opacity ?? 100,
    roundness: defaults.roundness ?? { type: 3 },
    customData: { stickyNote: true },
    label: {
      text: getDefaultStickyLabel(),
      fontSize: defaults.fontSize ?? 18,
      fontFamily: defaults.fontFamily ?? 1,
      textAlign: (defaults.textAlign as "left" | "center" | "right") ?? "center",
      verticalAlign: "middle",
    },
  };

  const converted = await convertToElements([skeleton], { regenerateIds: false });
  const existing = api.getSceneElementsIncludingDeleted?.() || [];
  updateElementBindings(api, [...existing, ...converted], {
    activeTool: { type: "selection" },
    selectedElementIds: { [stickyId]: true },
  });

  const childText = converted.find(
    (el: any) => el?.type === "text" && el?.containerId === stickyId,
  );
  if (childText) {
    setTimeout(() => {
      api.updateScene({
        appState: {
          editingElement: childText,
          selectedElementIds: { [stickyId]: true },
        },
      });
    }, 40);
  }
}
