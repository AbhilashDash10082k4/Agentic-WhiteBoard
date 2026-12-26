/**
 * File: element-normalizer.ts
 * Description: Allowlist element normalization, Validate->Normalize->Repair pipeline, temporary AI filter, and appState sanitization.
 * Connects to: element-validator.ts, binding-repair.ts, canvas-signature.ts, use-canvas-autosave.ts, board.service.ts
 */

import {
  CANVAS_LIMITS,
  isTemporaryAIPlaceholder,
  validateElements,
  type ElementValidationOptions,
} from "./element-validator";
import { repairBindings } from "./binding-repair";

function pickFinite(val: unknown, fallback: number): number {
  return typeof val === "number" && Number.isFinite(val) ? val : fallback;
}

function sanitizeCustomData(raw: unknown): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const serialized = JSON.stringify(raw);
  if (serialized.length > CANVAS_LIMITS.MAX_CUSTOM_DATA_BYTES) return undefined;
  return JSON.parse(serialized) as Record<string, unknown>;
}

/**
 * Function: sanitizeElement
 * Description: Builds an allowlisted element record for supported Excalidraw types without blindly spreading arbitrary fields.
 * Connects to: normalizeElements
 */
export function sanitizeElement(el: Record<string, any>): Record<string, any> {
  const base: Record<string, any> = {
    id: el.id,
    type: el.type,
    x: pickFinite(el.x, 0),
    y: pickFinite(el.y, 0),
    width: pickFinite(el.width, 0),
    height: pickFinite(el.height, 0),
    angle: pickFinite(el.angle, 0),
    strokeColor: typeof el.strokeColor === "string" ? el.strokeColor : "#1e1e1e",
    backgroundColor: typeof el.backgroundColor === "string" ? el.backgroundColor : "transparent",
    fillStyle: typeof el.fillStyle === "string" ? el.fillStyle : "solid",
    strokeWidth: pickFinite(el.strokeWidth, 2),
    strokeStyle: typeof el.strokeStyle === "string" ? el.strokeStyle : "solid",
    roughness: pickFinite(el.roughness, 1),
    opacity: pickFinite(el.opacity, 100),
    roundness: el.roundness ?? null,
    seed: pickFinite(el.seed, 1),
    version: pickFinite(el.version, 1),
    versionNonce: pickFinite(el.versionNonce, 0),
    index: typeof el.index === "string" ? el.index : null,
    isDeleted: Boolean(el.isDeleted),
    groupIds: Array.isArray(el.groupIds) ? el.groupIds.filter((g) => typeof g === "string") : [],
    frameId: typeof el.frameId === "string" ? el.frameId : null,
    boundElements: Array.isArray(el.boundElements)
      ? el.boundElements.filter((b) => b && typeof b.id === "string" && (b.type === "arrow" || b.type === "text")).map((b) => ({ id: b.id, type: b.type }))
      : [],
    updated: pickFinite(el.updated, Date.now()),
    link: typeof el.link === "string" ? el.link : null,
    locked: Boolean(el.locked),
  };

  const safeCustom = sanitizeCustomData(el.customData);
  if (safeCustom) base.customData = safeCustom;

  if (el.type === "text") {
    base.text = typeof el.text === "string" ? el.text : "";
    base.fontSize = pickFinite(el.fontSize, 20);
    base.fontFamily = pickFinite(el.fontFamily, 1);
    base.textAlign = typeof el.textAlign === "string" ? el.textAlign : "left";
    base.verticalAlign = typeof el.verticalAlign === "string" ? el.verticalAlign : "top";
    base.containerId = typeof el.containerId === "string" ? el.containerId : null;
    base.originalText = typeof el.originalText === "string" ? el.originalText : base.text;
    base.autoResize = el.autoResize !== false;
    base.lineHeight = pickFinite(el.lineHeight, 1.25);
  } else if (el.type === "arrow" || el.type === "line") {
    base.points = Array.isArray(el.points) && el.points.length > 0 ? el.points : [[0, 0], [0, 0]];
    base.lastCommittedPoint = el.lastCommittedPoint ?? null;
    base.startBinding = el.startBinding ?? null;
    base.endBinding = el.endBinding ?? null;
    base.startArrowhead = el.startArrowhead ?? null;
    base.endArrowhead = el.endArrowhead ?? (el.type === "arrow" ? "arrow" : null);
    if (typeof el.elbowed === "boolean") {
      base.elbowed = el.elbowed;
      if (el.elbowed) {
        if (Array.isArray(el.fixedSegments) || el.fixedSegments === null) {
          base.fixedSegments = el.fixedSegments;
        }
        if (typeof el.startIsSpecial === "boolean" || el.startIsSpecial === null) {
          base.startIsSpecial = el.startIsSpecial;
        }
        if (typeof el.endIsSpecial === "boolean" || el.endIsSpecial === null) {
          base.endIsSpecial = el.endIsSpecial;
        }
      }
    }
  } else if (el.type === "freedraw") {
    base.points = Array.isArray(el.points) && el.points.length > 0 ? el.points : [[0, 0]];
    base.pressures = Array.isArray(el.pressures) ? el.pressures : [];
    base.simulatePressure = el.simulatePressure !== false;
    base.lastCommittedPoint = el.lastCommittedPoint ?? null;
  } else if (el.type === "image") {
    base.fileId = typeof el.fileId === "string" ? el.fileId : null;
    base.status = typeof el.status === "string" ? el.status : "saved";
    base.scale = Array.isArray(el.scale) && el.scale.length === 2 ? el.scale : [1, 1];
    base.crop = el.crop ?? null;
  } else if (el.type === "frame" || el.type === "magicframe") {
    base.name = typeof el.name === "string" ? el.name : null;
  }

  return base;
}

/**
 * Function: filterPersistableElements
 * Description: Excludes transient UI-only AI placeholder elements prior to hashing and persistence.
 * Connects to: canvas-signature.ts, use-canvas-autosave.ts, sanitizeElements
 */
export function filterPersistableElements(elements: readonly any[]): any[] {
  if (!Array.isArray(elements)) return [];
  return elements.filter((el) => el && !isTemporaryAIPlaceholder(el));
}

/**
 * Function: normalizeElements
 * Description: Validates first, then normalizes each validated element via allowlist field picking.
 * Connects to: sanitizeElements
 */
export function normalizeElements(
  elements: unknown,
  options: ElementValidationOptions = {},
): any[] {
  const { valid, elements: validElements, error } = validateElements(elements, options);
  if (!valid) {
    throw new Error(error || "Invalid elements payload");
  }
  return validElements.map(sanitizeElement);
}

/**
 * Function: sanitizeElements
 * Description: Runs strict pipeline: validate first, allowlist-normalize second, repair bindings third.
 * Connects to: use-canvas-autosave.ts, board.service.ts
 */
export function sanitizeElements(
  elements: unknown,
  options: ElementValidationOptions = {},
): any[] {
  const normalized = normalizeElements(elements, options);
  return repairBindings(normalized);
}

/**
 * Function: sanitizeAppState
 * Description: Preserves only board canvas settings (background, grid, optional theme); strips scroll, zoom, selection, hover, pointer.
 * Connects to: canvas-signature.ts, board.service.ts
 */
export function sanitizeAppState(
  appState: unknown,
  includeTheme = false,
): Record<string, unknown> {
  if (!appState || typeof appState !== "object") return {};
  const raw = appState as Record<string, unknown>;
  const safe: Record<string, unknown> = {
    viewBackgroundColor: raw.viewBackgroundColor ?? null,
    gridSize: raw.gridSize ?? null,
  };
  if (includeTheme && (raw.theme === "light" || raw.theme === "dark")) {
    safe.theme = raw.theme;
  }
  return safe;
}
