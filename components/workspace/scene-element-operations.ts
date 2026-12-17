/**
 * File: scene-element-operations.ts
 * Description: Separated canvas scene mutation helpers ensuring style/geometry edits bypass binding repair while structural edits repair locally.
 * Connects to: FloatingToolBar.tsx, Whiteboard.tsx, lib/canvas/binding-repair.ts
 */

import { repairBindings } from "@/lib/canvas/binding-repair";

/**
 * Function: updateElementStyle
 * Description: Applies style or metadata updates to an element (and optional bound text) without invoking structural binding repair.
 * Connects to: FloatingToolBar.tsx
 */
export function updateElementStyle(
  api: any,
  elementId: string,
  updates: Record<string, any>,
  extraTargetIds: string[] = [],
): void {
  if (!api) return;
  const targets = new Set([elementId, ...extraTargetIds]);
  const all = api.getSceneElementsIncludingDeleted?.() || [];
  const next = all.map((el: any) =>
    targets.has(el?.id)
      ? {
          ...el,
          ...updates,
          version: (el.version || 0) + 1,
          versionNonce: Math.floor(Math.random() * 2000000000),
        }
      : el,
  );
  api.updateScene({ elements: next });
}

/**
 * Function: updateElementGeometry
 * Description: Applies coordinate, dimension, angle, or point updates without invoking structural binding repair.
 * Connects to: Whiteboard.tsx
 */
export function updateElementGeometry(
  api: any,
  elementId: string,
  geometry: Record<string, any>,
): void {
  updateElementStyle(api, elementId, geometry);
}

/**
 * Function: repairSceneStructure
 * Description: Runs binding verification and local fractional reindexing (or full maintenance reindex when forced).
 * Connects to: Whiteboard.tsx, updateElementBindings
 */
export function repairSceneStructure(
  elements: readonly any[],
  forceFullReindex = false,
): any[] {
  return repairBindings(elements, forceFullReindex);
}

/**
 * Function: updateElementBindings
 * Description: Applies structural changes (add/delete/reorder bound shapes) and runs local binding repair before updating scene.
 * Connects to: FloatingToolBar.tsx
 */
export function updateElementBindings(
  api: any,
  nextElements: readonly any[],
  appStateUpdates?: Record<string, any>,
): void {
  if (!api) return;
  const repaired = repairSceneStructure(nextElements);
  api.updateScene({
    elements: repaired,
    ...(appStateUpdates ? { appState: appStateUpdates } : {}),
  });
}

/**
 * Function: computeCenteredViewportForElements
 * Description: Calculates scrollX and scrollY to center active elements inside viewport at 100% default zoom.
 * Connects to: Whiteboard.tsx
 */
export function computeCenteredViewportForElements(
  elements: readonly any[],
  viewportWidth: number,
  viewportHeight: number,
): { scrollX: number; scrollY: number; zoom: { value: 1 } } {
  const active = (elements || []).filter((el) => el && !el.isDeleted);
  if (active.length === 0 || viewportWidth <= 0 || viewportHeight <= 0) {
    return { scrollX: 0, scrollY: 0, zoom: { value: 1 } };
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const el of active) {
    const x1 = el.x ?? 0;
    const y1 = el.y ?? 0;
    const x2 = x1 + (el.width ?? 0);
    const y2 = y1 + (el.height ?? 0);
    minX = Math.min(minX, x1, x2);
    maxX = Math.max(maxX, x1, x2);
    minY = Math.min(minY, y1, y2);
    maxY = Math.max(maxY, y1, y2);
  }

  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;

  return {
    scrollX: Math.round(viewportWidth / 2 - centerX),
    scrollY: Math.round(viewportHeight / 2 - centerY),
    zoom: { value: 1 },
  };
}
