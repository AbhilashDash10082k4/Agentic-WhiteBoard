/**
 * File: binding-repair.ts
 * Description: Repairs container-text two-way bindings, element ordering, and fractional indices only when structural invariants break.
 * Connects to: element-validator.ts, element-normalizer.ts, Whiteboard.tsx, FloatingToolBar.tsx, connector-binding-helper.ts, text-container-helper.ts
 */

import { generateNKeysBetween } from "fractional-indexing";
import { areStructuralRelationshipsValid } from "./element-validator";

/**
 * Function: repairBindings
 * Description: Re-links container and bound text elements in ascending fractional index order when structure is invalid or forced.
 * Connects to: element-normalizer.ts, Whiteboard.tsx, FloatingToolBar.tsx, connector-binding-helper.ts, text-container-helper.ts
 */
export function repairBindings(elements: readonly any[], force = false): any[] {
  if (!Array.isArray(elements) || elements.length === 0) return [];

  if (!force && areStructuralRelationshipsValid(elements)) {
    return elements as any[];
  }

  const elementsMap = new Map<string, any>();
  for (const el of elements) {
    if (el?.id) {
      elementsMap.set(el.id, { ...el });
    }
  }

  for (const el of elementsMap.values()) {
    if (Array.isArray(el.boundElements)) {
      el.boundElements = el.boundElements.filter((b: any) => {
        if (!b?.id) return false;
        const target = elementsMap.get(b.id);
        if (!target) return false;
        return b.type === "text" ? target.containerId === el.id : true;
      });
    }

    if (el.type === "text" && el.containerId) {
      const container = elementsMap.get(el.containerId);
      if (!container || container.isDeleted) {
        el.containerId = null;
      } else {
        if (!Array.isArray(container.boundElements)) {
          container.boundElements = [];
        }
        if (!container.boundElements.some((b: any) => b.id === el.id)) {
          container.boundElements.push({ id: el.id, type: "text" });
        }
      }
    }
  }

  const visited = new Set<string>();
  const ordered: any[] = [];

  for (const el of elements) {
    if (!el?.id || visited.has(el.id)) continue;

    if (
      el.type === "text" &&
      el.containerId &&
      elementsMap.has(el.containerId) &&
      !visited.has(el.containerId)
    ) {
      continue;
    }

    visited.add(el.id);
    const current = elementsMap.get(el.id);
    ordered.push(current);

    if (Array.isArray(current.boundElements)) {
      for (const b of current.boundElements) {
        if (b?.type === "text" && elementsMap.has(b.id) && !visited.has(b.id)) {
          const textEl = elementsMap.get(b.id);
          if (textEl && textEl.containerId === current.id) {
            visited.add(textEl.id);
            ordered.push(textEl);
          }
        }
      }
    }
  }

  for (const el of elementsMap.values()) {
    if (!visited.has(el.id)) {
      visited.add(el.id);
      ordered.push(el);
    }
  }

  const keys = generateNKeysBetween(null, null, ordered.length);
  return ordered.map((el, idx) => ({
    ...el,
    index: keys[idx],
  }));
}
