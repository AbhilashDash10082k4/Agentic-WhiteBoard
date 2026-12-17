/**
 * File: whiteboard-ui-reducer.ts
 * Description: Explicit state reducer managing Whiteboard UI workflows (active tool, viewport, selection, and chat drawer).
 * Connects to: Whiteboard.tsx
 */

import type { SetStateAction } from "react";
import type { ChatMessage } from "@/components/workspace/ai-chat/ai-chat-types";

export interface WhiteboardUiState {
  activeTool: string;
  selectedElement: any | null;
  floatingPos: { x: number; y: number } | null;
  viewport: { scrollX: number; scrollY: number; zoom: number };
  chatMode: "closed" | "popover" | "sidebar";
  activeSidekick: string;
  messages: ChatMessage[];
}

export const INITIAL_WHITEBOARD_UI_STATE: WhiteboardUiState = {
  activeTool: "selection",
  selectedElement: null,
  floatingPos: null,
  viewport: { scrollX: 0, scrollY: 0, zoom: 1 },
  chatMode: "closed",
  activeSidekick: "general",
  messages: [],
};

export type WhiteboardUiAction =
  | { type: "TOOL_SELECTED"; tool: string }
  | {
      type: "VIEWPORT_CHANGED";
      viewport: { scrollX: number; scrollY: number; zoom: number };
    }
  | {
      type: "SELECTION_CHANGED";
      element: any;
      position: { x: number; y: number };
    }
  | { type: "SELECTION_CLEARED" }
  | { type: "CHAT_MODE_CHANGED"; mode: "closed" | "popover" | "sidebar" }
  | { type: "SIDEKICK_SELECTED"; sidekick: string }
  | { type: "MESSAGES_UPDATED"; updater: SetStateAction<ChatMessage[]> }
  | { type: "CHAT_RESET" }
  | { type: "MESSAGE_SENT"; message: ChatMessage };

/**
 * Function: whiteboardUiReducer
 * Description: Pure transition function enforcing bailed-out no-op checks to prevent redundant React re-renders.
 * Connects to: Whiteboard.tsx
 */
export function whiteboardUiReducer(
  state: WhiteboardUiState,
  action: WhiteboardUiAction,
): WhiteboardUiState {
  switch (action.type) {
    case "TOOL_SELECTED":
      return state.activeTool === action.tool
        ? state
        : { ...state, activeTool: action.tool };
    case "VIEWPORT_CHANGED": {
      const v = state.viewport;
      if (
        v.scrollX === action.viewport.scrollX &&
        v.scrollY === action.viewport.scrollY &&
        v.zoom === action.viewport.zoom
      ) {
        return state;
      }
      return { ...state, viewport: action.viewport };
    }
    case "SELECTION_CHANGED": {
      const prev = state.selectedElement;
      const el = action.element;
      const sameEl =
        prev &&
        prev.id === el.id &&
        prev.version === el.version &&
        prev.x === el.x &&
        prev.y === el.y &&
        prev.width === el.width &&
        prev.height === el.height;
      const prevPos = state.floatingPos;
      const samePos =
        prevPos &&
        prevPos.x === action.position.x &&
        prevPos.y === action.position.y;
      if (sameEl && samePos) return state;
      return {
        ...state,
        selectedElement: sameEl ? prev : { ...el },
        floatingPos: samePos ? prevPos : action.position,
      };
    }
    case "SELECTION_CLEARED":
      return state.selectedElement === null && state.floatingPos === null
        ? state
        : { ...state, selectedElement: null, floatingPos: null };
    case "CHAT_MODE_CHANGED":
      return state.chatMode === action.mode
        ? state
        : { ...state, chatMode: action.mode };
    case "SIDEKICK_SELECTED":
      return state.activeSidekick === action.sidekick
        ? state
        : { ...state, activeSidekick: action.sidekick };
    case "MESSAGES_UPDATED": {
      const next =
        typeof action.updater === "function"
          ? action.updater(state.messages)
          : action.updater;
      return { ...state, messages: next };
    }
    case "CHAT_RESET":
      return { ...state, messages: [], activeSidekick: "general" };
    case "MESSAGE_SENT":
      return {
        ...state,
        messages: [...state.messages, action.message],
        chatMode: "sidebar",
      };
    default:
      return state;
  }
}
