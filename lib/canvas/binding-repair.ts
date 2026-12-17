/**
 * File: binding-repair.ts
 * Description: Validates IDs, repairs container-text bindings, and applies LIS-based local fractional reindexing (full reindex explicit).
 * Connects to: element-validator.ts, element-normalizer.ts, scene-element-operations.ts, connector-binding-helper.ts
 */

import { generateNKeysBetween } from "fractional-indexing";
import {
  areStructuralRelationshipsValid,
  validateElementUniqueIds,
} from "./element-validator";

/**
 * Function: findStrictlyIncreasingAnchorIndices
 * Description: Computes indices forming the longest strictly ascending subsequence of existing fractional keys so untouched elements keep keys.
 * Connects to: assignLocalFractionalIndices
 */
function findStrictlyIncreasingAnchorIndices(elements: readonly any[]): Set<number> {
  const validPos: number[] = [];
  const tails: string[] = [];
  const tailIndices: number[] = [];
  const prev = new Array<number>(elements.length).fill(-1);

  for (let i = 0; i < elements.length; i++) {
    const key = elements[i]?.index;
    if (typeof key !== "string" || key.length === 0) continue;

    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (tails[mid] < key) lo = mid + 1;
      else hi = mid;
    }

    tails[lo] = key;
    tailIndices[lo] = i;
    prev[i] = lo > 0 ? tailIndices[lo - 1] : -1;
    validPos.push(i);
  }

  const anchors = new Set<number>();
  if (tailIndices.length === 0) return anchors;
  let curr = tailIndices[tailIndices.length - 1];
  while (curr !== -1) {
    anchors.add(curr);
    curr = prev[curr];
  }
  return anchors;
}

/**
 * Function: reindexAllElements
 * Description: Deliberate maintenance helper regenerating fresh balanced fractional indices across all elements.
 * Connects to: assignLocalFractionalIndices, scene-element-operations.ts
 */
export function reindexAllElements(elements: readonly any[]): any[] {
  if (!Array.isArray(elements) || elements.length === 0) return [];
  const keys = generateNKeysBetween(null, null, elements.length);
  return elements.map((el, idx) => ({ ...el, index: keys[idx] }));
}

function assignLocalFractionalIndices(ordered: any[]): any[] {
  const anchors = findStrictlyIncreasingAnchorIndices(ordered);
  if (anchors.size === ordered.length) return ordered;

  try {
    let i = 0;
    while (i < ordered.length) {
      if (anchors.has(i)) {
        i++;
        continue;
      }
      const leftAnchor = i - 1 >= 0 ? ordered[i - 1].index : null;
      let j = i;
      while (j < ordered.length && !anchors.has(j)) j++;
      const rightAnchor = j < ordered.length ? ordered[j].index : null;
      const gapKeys = generateNKeysBetween(leftAnchor, rightAnchor, j - i);
      for (let k = 0; k < gapKeys.length; k++) {
        ordered[i + k].index = gapKeys[k];
      }
      i = j;
    }
    return ordered;
  } catch {
    return reindexAllElements(ordered);
  }
}

/**
 * Function: repairBindings
 * Description: Enforces unique IDs, repairs container-text links/order when needed, and locally reindexes only affected gaps.
 * Connects to: element-normalizer.ts, scene-element-operations.ts, connector-binding-helper.ts, text-container-helper.ts
 */
export function repairBindings(elements: readonly any[], force = false): any[] {
  if (!Array.isArray(elements) || elements.length === 0) return [];

  const idError = validateElementUniqueIds(elements);
  if (idError) {
    throw new Error(idError);
  }

  if (!force && areStructuralRelationshipsValid(elements)) {
    return elements as any[];
  }

  const elementsMap = new Map<string, any>();
  for (const el of elements) {
    elementsMap.set(el.id, { ...el });
  }

  for (const el of elementsMap.values()) {
    if (Array.isArray(el.boundElements)) {
      el.boundElements = el.boundElements.filter((b: any) => {
        if (!b?.id) return false;
        const target = elementsMap.get(b.id);
        return target ? (b.type === "text" ? target.containerId === el.id : true) : false;
      });
    }
    if (el.type === "text" && el.containerId) {
      const container = elementsMap.get(el.containerId);
      if (!container || container.isDeleted) {
        el.containerId = null;
      } else {
        if (!Array.isArray(container.boundElements)) container.boundElements = [];
        if (!container.boundElements.some((b: any) => b.id === el.id)) {
          container.boundElements.push({ id: el.id, type: "text" });
        }
      }
    }
  }

  const visited = new Set<string>();
  const ordered: any[] = [];
  for (const el of elementsMap.values()) {
    if (visited.has(el.id)) continue;
    if (el.type === "text" && el.containerId && elementsMap.has(el.containerId) && !visited.has(el.containerId)) {
      continue;
    }
    visited.add(el.id);
    ordered.push(el);
    if (Array.isArray(el.boundElements)) {
      for (const b of el.boundElements) {
        if (b?.type === "text" && !visited.has(b.id)) {
          const textEl = elementsMap.get(b.id);
          if (textEl && textEl.containerId === el.id) {
            visited.add(textEl.id);
            ordered.push(textEl);
          }
        }
      }
    }
  }

  return assignLocalFractionalIndices(ordered);
}
