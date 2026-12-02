/**
 * File: canvas-signature.ts
 * Description: Computes deterministic content-hashed canvas signatures covering all persisted elements, files, and appState fields.
 * Connects to: element-normalizer.ts, use-canvas-autosave.ts
 */

import { extractSafeAppState } from "./element-normalizer";

/**
 * Function: hashString
 * Description: Computes a deterministic 64-bit dual FNV-1a digest for fixed-size canonical state comparison.
 * Connects to: getCanvasSignature
 */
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

/**
 * Function: canonicalSerialize
 * Description: Deterministically serializes objects/arrays with sorted keys and omits undefined values for stable hashing.
 * Connects to: getCanvasSignature
 */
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
 * Description: Builds a complete content signature from all persisted element properties, file identity/content, and persisted appState fields.
 * Connects to: use-canvas-autosave.ts
 */
export function getCanvasSignature(
  elements: readonly any[],
  appState: any,
  files?: Record<string, any>,
): string {
  const safeElements = Array.isArray(elements) ? elements : [];
  const elementsHash = hashString(canonicalSerialize(safeElements));

  const safeAppState = extractSafeAppState(appState);
  const appStateHash = hashString(canonicalSerialize(safeAppState));

  const fileKeys = files ? Object.keys(files).sort() : [];
  const fileManifest = fileKeys
    .map((id) => {
      const f = files?.[id];
      const contentHash =
        typeof f?.dataURL === "string" ? hashString(f.dataURL) : "";
      return `${id}:${f?.id ?? ""}:${f?.mimeType ?? ""}:${f?.created ?? ""}:${f?.lastRetrieved ?? ""}:${f?.version ?? ""}:${contentHash}`;
    })
    .join("|");
  const filesHash = hashString(fileManifest);

  return `v2:${safeElements.length}:${elementsHash}|${appStateHash}|${fileKeys.length}:${filesHash}`;
}
