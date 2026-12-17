/**
 * File: element-validator.ts
 * Description: Version-aware strict schema validator for canvas elements, IDs, nesting depth, ranges, and binary files.
 * Connects to: element-normalizer.ts, binding-repair.ts, board.service.ts, board.controller.ts
 */

export const CANVAS_LIMITS = {
  MAX_ELEMENTS: 5000,
  MAX_ID_LENGTH: 128,
  MAX_TEXT_LENGTH: 50_000,
  MAX_POINTS: 10_000,
  MAX_GROUP_IDS: 32,
  MAX_BOUND_ELEMENTS: 256,
  MAX_CUSTOM_DATA_BYTES: 4096,
  MAX_NESTED_DEPTH: 4,
  MIN_COORD: -1_000_000,
  MAX_COORD: 1_000_000,
  MAX_DIMENSION: 1_000_000,
  MAX_FILES: 200,
  MAX_FILE_DATA_URL_BYTES: 5 * 1024 * 1024,
} as const;

export const SUPPORTED_ELEMENT_TYPES = new Set([
  "rectangle",
  "diamond",
  "ellipse",
  "text",
  "arrow",
  "line",
  "freedraw",
  "image",
  "frame",
  "selection",
  "embeddable",
  "iframe",
  "magicframe",
]);

export const SUPPORTED_SCHEMA_VERSIONS = new Set([1, 2]);

export interface ElementValidationOptions {
  schemaVersion?: number;
  knownFileIds?: ReadonlySet<string>;
}

export interface ElementValidationResult {
  valid: boolean;
  elements: any[];
  error?: string;
}

export interface FileValidationResult {
  valid: boolean;
  files: Record<string, { id: string; mimeType: string; dataURL: string; created: number }>;
  error?: string;
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return val !== null && typeof val === "object" && !Array.isArray(val);
}

function isFiniteInRange(val: unknown, min: number, max: number): val is number {
  return typeof val === "number" && Number.isFinite(val) && val >= min && val <= max;
}

function exceedsMaxDepth(val: unknown, maxDepth: number, depth = 0): boolean {
  if (depth > maxDepth) return true;
  if (val === null || typeof val !== "object") return false;
  const children = Array.isArray(val) ? val : Object.values(val);
  for (let i = 0; i < children.length; i++) {
    if (exceedsMaxDepth(children[i], maxDepth, depth + 1)) return true;
  }
  return false;
}

/**
 * Function: isTemporaryAIPlaceholder
 * Description: Identifies transient AI loading placeholder shapes that must never be persisted to backend storage.
 * Connects to: element-normalizer.ts, canvas-signature.ts, use-canvas-autosave.ts
 */
export function isTemporaryAIPlaceholder(el: unknown): boolean {
  if (!isPlainObject(el)) return false;
  if (typeof el.id === "string" && el.id.startsWith("ai-placeholder-")) return true;
  return isPlainObject(el.customData) && el.customData.isTemporaryPlaceholder === true;
}

/**
 * Function: validateElementUniqueIds
 * Description: Rejects null entries, missing/empty/oversized IDs, and duplicate element IDs before binding repair.
 * Connects to: validateElements, binding-repair.ts
 */
export function validateElementUniqueIds(elements: readonly any[]): string | null {
  const seenIds = new Set<string>();
  for (let i = 0; i < elements.length; i++) {
    const el = elements[i];
    if (!isPlainObject(el)) return `Element at index ${i} must be an object`;
    if (typeof el.id !== "string" || el.id.trim().length === 0 || el.id.length > CANVAS_LIMITS.MAX_ID_LENGTH) {
      return `Invalid or missing element ID at index ${i}`;
    }
    if (seenIds.has(el.id)) return `Duplicate element ID: ${el.id}`;
    seenIds.add(el.id);
  }
  return null;
}

/**
 * Function: validateElements
 * Description: Enforces version-aware schema rules, ID uniqueness, types, bounds, nesting depth, and file refs.
 * Connects to: element-normalizer.ts, board.service.ts
 */
export function validateElements(
  input: unknown,
  options: ElementValidationOptions = {},
): ElementValidationResult {
  const version = options.schemaVersion ?? 2;
  if (!SUPPORTED_SCHEMA_VERSIONS.has(version)) {
    return { valid: false, elements: [], error: `Unsupported canvas schema version: ${version}` };
  }
  if (input === undefined || input === null) return { valid: true, elements: [] };
  if (!Array.isArray(input)) return { valid: false, elements: [], error: "Elements payload must be an array" };
  if (input.length > CANVAS_LIMITS.MAX_ELEMENTS) {
    return { valid: false, elements: [], error: `Element count exceeds limit (${CANVAS_LIMITS.MAX_ELEMENTS})` };
  }

  const idError = validateElementUniqueIds(input);
  if (idError) return { valid: false, elements: [], error: idError };

  for (let i = 0; i < input.length; i++) {
    const el = input[i] as Record<string, unknown>;
    if (typeof el.type !== "string" || !SUPPORTED_ELEMENT_TYPES.has(el.type)) {
      return { valid: false, elements: [], error: `Unsupported element type at ${el.id}` };
    }
    if (
      !isFiniteInRange(el.x, CANVAS_LIMITS.MIN_COORD, CANVAS_LIMITS.MAX_COORD) ||
      !isFiniteInRange(el.y, CANVAS_LIMITS.MIN_COORD, CANVAS_LIMITS.MAX_COORD) ||
      !isFiniteInRange(el.width, -CANVAS_LIMITS.MAX_DIMENSION, CANVAS_LIMITS.MAX_DIMENSION) ||
      !isFiniteInRange(el.height, -CANVAS_LIMITS.MAX_DIMENSION, CANVAS_LIMITS.MAX_DIMENSION)
    ) {
      return { valid: false, elements: [], error: `Invalid coordinates or dimensions for ${el.id}` };
    }
    if (el.angle !== undefined && !isFiniteInRange(el.angle, -100, 100)) {
      return { valid: false, elements: [], error: `Invalid angle for ${el.id}` };
    }
    if (el.opacity !== undefined && !isFiniteInRange(el.opacity, 0, 100)) {
      return { valid: false, elements: [], error: `Invalid opacity for ${el.id}` };
    }
    if (el.strokeWidth !== undefined && !isFiniteInRange(el.strokeWidth, 0, 100)) {
      return { valid: false, elements: [], error: `Invalid strokeWidth for ${el.id}` };
    }
    if (el.type === "text") {
      if (typeof el.text !== "string" || el.text.length > CANVAS_LIMITS.MAX_TEXT_LENGTH) {
        return { valid: false, elements: [], error: `Invalid text content for ${el.id}` };
      }
      if (el.originalText !== undefined && (typeof el.originalText !== "string" || el.originalText.length > CANVAS_LIMITS.MAX_TEXT_LENGTH)) {
        return { valid: false, elements: [], error: `Invalid originalText for ${el.id}` };
      }
    }
    if ((el.type === "arrow" || el.type === "line" || el.type === "freedraw") && el.points !== undefined) {
      if (!Array.isArray(el.points) || el.points.length > CANVAS_LIMITS.MAX_POINTS) {
        return { valid: false, elements: [], error: `Invalid points array for ${el.id}` };
      }
      for (const pt of el.points) {
        if (!Array.isArray(pt) || pt.length < 2 || !isFiniteInRange(pt[0], CANVAS_LIMITS.MIN_COORD, CANVAS_LIMITS.MAX_COORD) || !isFiniteInRange(pt[1], CANVAS_LIMITS.MIN_COORD, CANVAS_LIMITS.MAX_COORD)) {
          return { valid: false, elements: [], error: `Invalid point entry for ${el.id}` };
        }
      }
    }
    if (el.type === "image") {
      if (typeof el.fileId !== "string" || el.fileId.length === 0 || el.fileId.length > CANVAS_LIMITS.MAX_ID_LENGTH) {
        return { valid: false, elements: [], error: `Invalid image fileId for ${el.id}` };
      }
      if (!el.isDeleted && options.knownFileIds && !options.knownFileIds.has(el.fileId)) {
        return { valid: false, elements: [], error: `Missing asset reference ${el.fileId} for image ${el.id}` };
      }
    }
    if (el.groupIds !== undefined && (!Array.isArray(el.groupIds) || el.groupIds.length > CANVAS_LIMITS.MAX_GROUP_IDS)) {
      return { valid: false, elements: [], error: `Invalid groupIds for ${el.id}` };
    }
    if (el.boundElements !== undefined && el.boundElements !== null && (!Array.isArray(el.boundElements) || el.boundElements.length > CANVAS_LIMITS.MAX_BOUND_ELEMENTS)) {
      return { valid: false, elements: [], error: `Invalid boundElements for ${el.id}` };
    }
    if (el.customData !== undefined && (!isPlainObject(el.customData) || exceedsMaxDepth(el.customData, CANVAS_LIMITS.MAX_NESTED_DEPTH) || JSON.stringify(el.customData).length > CANVAS_LIMITS.MAX_CUSTOM_DATA_BYTES)) {
      return { valid: false, elements: [], error: `Invalid or oversized customData for ${el.id}` };
    }
  }

  return { valid: true, elements: input };
}

/**
 * Function: validateFiles
 * Description: Independently validates uploaded or referenced binary image asset payloads.
 * Connects to: board.service.ts, app/api/board/assets/route.ts
 */
export function validateFiles(input: unknown): FileValidationResult {
  if (!isPlainObject(input)) return { valid: false, files: {}, error: "Files payload must be an object" };
  const entries = Object.entries(input);
  if (entries.length > CANVAS_LIMITS.MAX_FILES) {
    return { valid: false, files: {}, error: `Too many files (max ${CANVAS_LIMITS.MAX_FILES})` };
  }

  const normalized: FileValidationResult["files"] = {};
  for (const [key, raw] of entries) {
    if (!key || key.length > CANVAS_LIMITS.MAX_ID_LENGTH || !isPlainObject(raw)) {
      return { valid: false, files: {}, error: `Invalid file entry: ${key}` };
    }
    if (typeof raw.mimeType !== "string" || !raw.mimeType.includes("/")) {
      return { valid: false, files: {}, error: `Invalid mimeType for file ${key}` };
    }
    if (typeof raw.dataURL !== "string" || !raw.dataURL.startsWith("data:") || raw.dataURL.length > CANVAS_LIMITS.MAX_FILE_DATA_URL_BYTES) {
      return { valid: false, files: {}, error: `Invalid or oversized dataURL for file ${key}` };
    }
    normalized[key] = {
      id: typeof raw.id === "string" && raw.id ? raw.id : key,
      mimeType: raw.mimeType,
      dataURL: raw.dataURL,
      created: typeof raw.created === "number" && Number.isFinite(raw.created) ? raw.created : Date.now(),
    };
  }
  return { valid: true, files: normalized };
}

/**
 * Function: areStructuralRelationshipsValid
 * Description: Fast O(N) check verifying container-text bindings, element ordering, and strictly ascending fractional indices.
 * Connects to: binding-repair.ts
 */
export function areStructuralRelationshipsValid(elements: readonly any[]): boolean {
  if (!Array.isArray(elements) || elements.length <= 1) return true;
  const idToIndexMap = new Map<string, number>();

  for (let i = 0; i < elements.length; i++) {
    const el = elements[i];
    if (!el?.id || !el.index || idToIndexMap.has(el.id)) return false;
    idToIndexMap.set(el.id, i);
    if (i > 0 && elements[i - 1].index >= el.index) return false;
  }

  for (let i = 0; i < elements.length; i++) {
    const el = elements[i];
    if (!el || el.isDeleted) continue;
    if (Array.isArray(el.boundElements)) {
      for (const b of el.boundElements) {
        if (b?.type === "text") {
          const targetPos = idToIndexMap.get(b.id);
          if (targetPos === undefined || targetPos <= i || elements[targetPos].containerId !== el.id) return false;
        }
      }
    }
    if (el.type === "text" && el.containerId) {
      const containerPos = idToIndexMap.get(el.containerId);
      if (containerPos === undefined || containerPos >= i) return false;
      const containerEl = elements[containerPos];
      if (!Array.isArray(containerEl.boundElements) || !containerEl.boundElements.some((b: any) => b.id === el.id)) {
        return false;
      }
    }
  }
  return true;
}
