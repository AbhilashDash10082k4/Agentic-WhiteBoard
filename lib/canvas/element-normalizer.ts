/**
 * File: element-normalizer.ts
 * Description: Pure element sanitization and structural normalization shared between canvas UI hooks and backend services.
 * Connects to: element-validator.ts, binding-repair.ts, use-canvas-autosave.ts, board.service.ts
 */

import { validateElements } from "./element-validator";
import { repairBindings } from "./binding-repair";

/**
 * Function: sanitizeElement
 * Description: Normalizes an individual element's array fields, linear points fallback, and boolean deletion flag.
 * Connects to: normalizeElements
 */
export function sanitizeElement(el: any): any {
  const isLinear = el.type === "arrow" || el.type === "line";
  return {
    ...el,
    groupIds: Array.isArray(el.groupIds) ? el.groupIds : [],
    boundElements: Array.isArray(el.boundElements) ? el.boundElements : [],
    points:
      isLinear && Array.isArray(el.points) && el.points.length > 0
        ? el.points
        : isLinear
          ? [
              [0, 0],
              [0, 0],
            ]
          : el.points,
    isDeleted: Boolean(el.isDeleted),
  };
}

/**
 * Function: normalizeElements
 * Description: Validates and safely normalizes an array of canvas elements without triggering binding repair.
 * Connects to: sanitizeElements, board.service.ts
 */
export function normalizeElements(elements: unknown): any[] {
  const { valid, elements: validElements } = validateElements(elements);
  if (!valid) return [];
  return validElements.map(sanitizeElement);
}

/**
 * Function: sanitizeElements
 * Description: Normalizes incoming canvas elements and repairs broken bindings/fractional indices when needed.
 * Connects to: use-canvas-autosave.ts, board.service.ts
 */
export function sanitizeElements(elements: unknown): any[] {
  const normalized = normalizeElements(elements);
  return repairBindings(normalized);
}

/**
 * Function: extractSafeAppState
 * Description: Extracts only serializable persisted canvas appState properties shared by client hashing and server persistence.
 * Connects to: canvas-signature.ts, board.service.ts
 */
export function extractSafeAppState(
  appState: unknown,
): Record<string, unknown> {
  if (!appState || typeof appState !== "object") return {};
  const raw = appState as Record<string, unknown>;
  return {
    viewBackgroundColor: raw.viewBackgroundColor ?? null,
    gridSize: raw.gridSize ?? null,
    theme: raw.theme ?? null,
    scrollX: raw.scrollX ?? 0,
    scrollY: raw.scrollY ?? 0,
    zoom: raw.zoom ?? null,
  };
}
