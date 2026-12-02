/**
 * File: element-validator.ts
 * Description: Validates incoming canvas element payloads and structural container-text binding invariants.
 * Connects to: binding-repair.ts, element-normalizer.ts, board.service.ts
 */

export interface ElementValidationResult {
  valid: boolean;
  elements: any[];
  error?: string;
}

/**
 * Function: validateElements
 * Description: Validates that an element payload is an array of valid element objects without browser/React dependencies.
 * Connects to: element-normalizer.ts, board.service.ts
 */
export function validateElements(input: unknown): ElementValidationResult {
  if (input === undefined || input === null) {
    return { valid: true, elements: [] };
  }
  if (!Array.isArray(input)) {
    return { valid: false, elements: [], error: "Elements payload must be an array" };
  }

  const validElements: any[] = [];
  for (let i = 0; i < input.length; i++) {
    const item = input[i];
    if (item !== null && typeof item === "object" && !Array.isArray(item)) {
      validElements.push(item);
    }
  }

  return { valid: true, elements: validElements };
}

/**
 * Function: areStructuralRelationshipsValid
 * Description: Fast O(N) check verifying container-text bindings, element ordering, and strictly ascending fractional indices.
 * Connects to: binding-repair.ts
 */
export function areStructuralRelationshipsValid(
  elements: readonly any[],
): boolean {
  if (!Array.isArray(elements) || elements.length <= 1) return true;

  const idToIndexMap = new Map<string, number>();
  for (let i = 0; i < elements.length; i++) {
    const el = elements[i];
    if (!el?.id || !el.index) return false;
    idToIndexMap.set(el.id, i);

    if (i > 0 && elements[i - 1].index >= el.index) {
      return false;
    }
  }

  for (let i = 0; i < elements.length; i++) {
    const el = elements[i];
    if (!el || el.isDeleted) continue;

    if (Array.isArray(el.boundElements)) {
      for (const b of el.boundElements) {
        if (b?.type === "text") {
          const targetPos = idToIndexMap.get(b.id);
          if (targetPos === undefined || targetPos <= i) return false;
          if (elements[targetPos].containerId !== el.id) return false;
        }
      }
    }

    if (el.type === "text" && el.containerId) {
      const containerPos = idToIndexMap.get(el.containerId);
      if (containerPos === undefined || containerPos >= i) return false;
      const containerEl = elements[containerPos];
      if (
        !Array.isArray(containerEl.boundElements) ||
        !containerEl.boundElements.some((b: any) => b.id === el.id)
      ) {
        return false;
      }
    }
  }

  return true;
}
