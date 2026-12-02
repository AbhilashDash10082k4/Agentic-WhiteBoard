/**
 * File: selection-helper.ts
 * Description: Centralized utilities for extracting and querying selected canvas element IDs and objects from Excalidraw appState.
 * Connects to: Whiteboard.tsx, magnetic-connector-overlay.tsx
 */

/**
 * Function: getSelectedElementIds
 * Description: Extracts array of active selected element IDs from Excalidraw appState.
 * Connects to: Whiteboard.tsx, magnetic-connector-overlay.tsx
 */
export function getSelectedElementIds(appState: any): string[] {
  if (!appState?.selectedElementIds) return [];
  return Object.keys(appState.selectedElementIds).filter((id) =>
    Boolean(appState.selectedElementIds[id]),
  );
}

/**
 * Function: getSingleSelectedElement
 * Description: Returns the uniquely selected non-deleted element, or null if zero or multiple elements are selected.
 * Connects to: Whiteboard.tsx, magnetic-connector-overlay.tsx
 */
export function getSingleSelectedElement(
  elements: readonly any[],
  appState: any,
): any | null {
  const ids = getSelectedElementIds(appState);
  if (ids.length !== 1 || !Array.isArray(elements)) return null;
  return elements.find((el) => el && !el.isDeleted && el.id === ids[0]) ?? null;
}

/**
 * Function: getSelectedElements
 * Description: Returns array of all active non-deleted elements currently selected.
 * Connects to: Whiteboard.tsx
 */
export function getSelectedElements(
  elements: readonly any[],
  appState: any,
): any[] {
  const ids = new Set(getSelectedElementIds(appState));
  if (ids.size === 0 || !Array.isArray(elements)) return [];
  return elements.filter((el) => el && !el.isDeleted && ids.has(el.id));
}

/**
 * Function: isElementSelected
 * Description: Checks if a specific element ID is marked as selected in appState.
 * Connects to: Whiteboard.tsx, magnetic-connector-overlay.tsx
 */
export function isElementSelected(elementId: string, appState: any): boolean {
  return Boolean(appState?.selectedElementIds?.[elementId]);
}
