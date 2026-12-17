/**
 * File: canvas-signature.ts
 * Description: Computes deterministic checksum for persistable elements (geometry/style/text), file IDs, and canvas settings (excluding zoom/scroll/theme/placeholders).
 * Connects to: element-normalizer.ts, use-canvas-autosave.ts
 */

import {
  filterPersistableElements,
  sanitizeAppState,
} from "./element-normalizer";

function hashString(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= (c + i) & 0xffff;
    h2 = Math.imul(h2, 0x01000193);
  }
  return `${(h1 >>> 0).toString(36)}_${(h2 >>> 0).toString(36)}`;
}

function canonicalSerialize(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalSerialize(item)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalSerialize(obj[k])}`).join(",")}}`;
}

/**
 * Function: getCanvasSignature
 * Description: Generates content hash over persistable elements, canvas background/grid, and binary asset keys without zoom/scroll/theme/selection noise.
 * Connects to: use-canvas-autosave.ts
 */
export function getCanvasSignature(
  elements: readonly any[],
  appState: any,
  files?: Record<string, any>,
): string {
  const persistable = filterPersistableElements(elements);
  const elementsHash = hashString(canonicalSerialize(persistable));

  // Theme saves separately when toggled; scroll/zoom/selection are never persisted
  const safeAppState = sanitizeAppState(appState, false);
  const appStateHash = hashString(canonicalSerialize(safeAppState));

  const fileKeys = files ? Object.keys(files).sort() : [];
  const fileManifest = fileKeys
    .map((id) => {
      const f = files?.[id];
      const contentHash =
        typeof f?.dataURL === "string" ? hashString(f.dataURL) : "";
      return `${id}:${f?.id ?? ""}:${f?.mimeType ?? ""}:${f?.created ?? ""}:${contentHash}`;
    })
    .join("|");
  const filesHash = hashString(fileManifest);

  return `v3:${persistable.length}:${elementsHash}|${appStateHash}|${fileKeys.length}:${filesHash}`;
}
