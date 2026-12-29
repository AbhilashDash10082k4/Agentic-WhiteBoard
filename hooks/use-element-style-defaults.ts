/**
 * File: use-element-style-defaults.ts
 * Description: Reducer-backed hook persisting workspace element style defaults and syncing them to Excalidraw appState.
 * Connects to: Whiteboard.tsx, FloatingToolBar.tsx, CanvasToolbar.tsx
 */

"use client";

import { useCallback, useEffect, useReducer, useRef } from "react";

export interface ElementStyleRecord {
  strokeColor?: string;
  backgroundColor?: string;
  fillStyle?: string;
  strokeWidth?: number;
  strokeStyle?: string;
  roughness?: number;
  roundness?: any;
  startArrowhead?: string | null;
  endArrowhead?: string | null;
  fontFamily?: number;
  fontSize?: number;
  textAlign?: string;
  opacity?: number;
}

export interface WorkspaceStyleDefaults {
  global: ElementStyleRecord;
  byType: Record<string, ElementStyleRecord>;
}

const STYLE_TO_APP_STATE_MAP: Record<keyof ElementStyleRecord, string> = {
  strokeColor: "currentItemStrokeColor",
  backgroundColor: "currentItemBackgroundColor",
  fillStyle: "currentItemFillStyle",
  strokeWidth: "currentItemStrokeWidth",
  strokeStyle: "currentItemStrokeStyle",
  roughness: "currentItemRoughness",
  roundness: "currentItemRoundness",
  startArrowhead: "currentItemStartArrowhead",
  endArrowhead: "currentItemEndArrowhead",
  fontFamily: "currentItemFontFamily",
  fontSize: "currentItemFontSize",
  textAlign: "currentItemTextAlign",
  opacity: "currentItemOpacity",
};

const STYLE_KEYS = Object.keys(
  STYLE_TO_APP_STATE_MAP,
) as (keyof ElementStyleRecord)[];

type StyleDefaultsAction =
  | { type: "LOADED"; defaults: WorkspaceStyleDefaults }
  | {
      type: "STYLE_RECORDED";
      elementType: string;
      updates: ElementStyleRecord;
    };

const GLOBAL_EXCLUDED_KEYS = new Set<keyof ElementStyleRecord>([
  "roundness",
  "startArrowhead",
  "endArrowhead",
]);

const CURVY_SHAPE_TYPES = new Set(["rectangle", "diamond", "ellipse", "sticky"]);

function stripGlobalExcluded(styles: ElementStyleRecord): ElementStyleRecord {
  const next: ElementStyleRecord = {};
  for (const key of STYLE_KEYS) {
    if (!GLOBAL_EXCLUDED_KEYS.has(key) && styles[key] !== undefined) {
      next[key] = styles[key];
    }
  }
  return next;
}

function styleDefaultsReducer(
  state: WorkspaceStyleDefaults,
  action: StyleDefaultsAction,
): WorkspaceStyleDefaults {
  switch (action.type) {
    case "LOADED":
      return action.defaults;
    case "STYLE_RECORDED": {
      const typeKey = action.elementType || "general";
      const globalUpdates = stripGlobalExcluded(action.updates);
      return {
        global: { ...state.global, ...globalUpdates },
        byType: {
          ...state.byType,
          [typeKey]: {
            ...(state.byType[typeKey] || {}),
            ...action.updates,
          },
        },
      };
    }
    default:
      return state;
  }
}

function getStorageKey(boardId: string): string {
  return `agentic_whiteboard_style_defaults_${boardId || "default"}`;
}

export function loadStyleDefaults(boardId: string): WorkspaceStyleDefaults {
  if (typeof window === "undefined") return { global: {}, byType: {} };
  try {
    const raw = localStorage.getItem(getStorageKey(boardId));
    if (!raw) return { global: {}, byType: {} };
    const parsed = JSON.parse(raw);
    return {
      global: stripGlobalExcluded(parsed?.global || {}),
      byType: parsed?.byType || {},
    };
  } catch {
    return { global: {}, byType: {} };
  }
}

export function saveStyleDefaults(
  boardId: string,
  defaults: WorkspaceStyleDefaults,
): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(getStorageKey(boardId), JSON.stringify(defaults));
  } catch {
    // Ignore storage quota errors
  }
}

export function applyStylesToExcalidraw(
  excalidrawAPI: any,
  styles: ElementStyleRecord,
): void {
  if (!excalidrawAPI || !styles) return;

  const appStateUpdates: Record<string, any> = {};
  for (const key of STYLE_KEYS) {
    if (styles[key] !== undefined) {
      if (key === "roundness") {
        appStateUpdates[STYLE_TO_APP_STATE_MAP[key]] =
          styles.roundness === null
            ? "sharp"
            : typeof styles.roundness === "string"
              ? styles.roundness
              : "round";
      } else {
        appStateUpdates[STYLE_TO_APP_STATE_MAP[key]] = styles[key];
      }
    }
  }

  if (Object.keys(appStateUpdates).length > 0) {
    excalidrawAPI.updateScene({ appState: appStateUpdates });
  }
}

/**
 * Function: useElementStyleDefaults
 * Description: Manages workspace element style defaults with an explicit reducer, persisting changes per board.
 * Connects to: Whiteboard.tsx, FloatingToolBar.tsx
 */
export function useElementStyleDefaults(boardId: string, excalidrawAPI: any) {
  const [defaults, dispatch] = useReducer(styleDefaultsReducer, {
    global: {},
    byType: {},
  });
  const defaultsRef = useRef(defaults);
  defaultsRef.current = defaults;

  useEffect(() => {
    dispatch({ type: "LOADED", defaults: loadStyleDefaults(boardId) });
  }, [boardId]);

  useEffect(() => {
    if (!excalidrawAPI) return;
    const initial = {
      ...stripGlobalExcluded(defaultsRef.current.global),
      ...(defaultsRef.current.byType.rectangle || {}),
    };
    if (initial.roundness === undefined) initial.roundness = "round";
    applyStylesToExcalidraw(excalidrawAPI, initial);
  }, [excalidrawAPI]);

  const recordStyleChange = useCallback(
    (elementType: string, updates: Record<string, any>) => {
      const filtered: ElementStyleRecord = {};
      let hasStyleKey = false;
      for (const key of STYLE_KEYS) {
        if (updates[key] !== undefined) {
          filtered[key] = updates[key];
          hasStyleKey = true;
        }
      }
      if (!hasStyleKey) return;

      const nextState = styleDefaultsReducer(defaultsRef.current, {
        type: "STYLE_RECORDED",
        elementType,
        updates: filtered,
      });
      defaultsRef.current = nextState;
      dispatch({ type: "STYLE_RECORDED", elementType, updates: filtered });
      saveStyleDefaults(boardId, nextState);

      if (excalidrawAPI) {
        const toSync =
          elementType === "arrow" || elementType === "line"
            ? stripGlobalExcluded(filtered)
            : filtered;
        applyStylesToExcalidraw(excalidrawAPI, toSync);
      }
    },
    [boardId, excalidrawAPI],
  );

  const applyToolDefaults = useCallback(
    (toolType: string) => {
      if (!excalidrawAPI) return;
      const typeDefaults = defaultsRef.current.byType[toolType] || {};
      const merged: ElementStyleRecord = {
        ...stripGlobalExcluded(defaultsRef.current.global),
        ...typeDefaults,
      };
      if (CURVY_SHAPE_TYPES.has(toolType) && typeDefaults.roundness === undefined) {
        merged.roundness = "round";
      }
      if (Object.keys(merged).length > 0) {
        applyStylesToExcalidraw(excalidrawAPI, merged);
      }
    },
    [excalidrawAPI],
  );

  const getDefaultsForType = useCallback(
    (elementType: string): ElementStyleRecord => ({
      ...defaultsRef.current.global,
      ...(defaultsRef.current.byType[elementType] || {}),
    }),
    [],
  );

  return {
    recordStyleChange,
    applyToolDefaults,
    getDefaultsForType,
  };
}
