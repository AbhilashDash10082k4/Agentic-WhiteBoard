/**
 * File: floating-arrow-options.tsx
 * Description: Arrow-specific toolbar controls for arrow type (sharp/curved/elbowed) and start/end arrowheads.
 * Connects to: floating-toolbar-options.tsx
 */

"use client";

import * as React from "react";
import { cn } from "@/lib/utils";

const ARROWHEAD_OPTIONS = [
  { label: "None", val: "" },
  { label: "Arrow", val: "arrow" },
  { label: "Triangle", val: "triangle" },
  { label: "Triangle Outline", val: "triangle_outline" },
  { label: "Dot", val: "dot" },
  { label: "Circle", val: "circle" },
  { label: "Circle Outline", val: "circle_outline" },
  { label: "Diamond", val: "diamond" },
  { label: "Bar", val: "bar" },
] as const;

function buildElbowPoints(points: readonly number[][]): number[][] {
  if (!Array.isArray(points) || points.length < 2) {
    return [[0, 0], [50, 0], [50, 50], [100, 50]];
  }
  const start = points[0];
  const end = points[points.length - 1];
  if (Math.abs(end[0] - start[0]) >= Math.abs(end[1] - start[1])) {
    const midX = Math.round((start[0] + end[0]) / 2);
    return [start, [midX, start[1]], [midX, end[1]], end];
  }
  const midY = Math.round((start[1] + end[1]) / 2);
  return [start, [start[0], midY], [end[0], midY], end];
}

function getArrowStyleUpdates(
  el: any,
  kind: "sharp" | "round" | "elbow",
): Record<string, any> {
  const pts =
    Array.isArray(el.points) && el.points.length >= 2
      ? el.points
      : [[0, 0], [100, 0]];
  if (kind === "elbow") {
    return {
      elbowed: true,
      roundness: null,
      fixedSegments: null,
      startIsSpecial: null,
      endIsSpecial: null,
      points: buildElbowPoints(pts),
    };
  }
  const endpoints =
    el.elbowed && pts.length > 2 ? [pts[0], pts[pts.length - 1]] : pts;
  return {
    elbowed: false,
    roundness: kind === "round" ? { type: 2 } : null,
    fixedSegments: null,
    points: endpoints,
  };
}

interface FloatingArrowOptionsProps {
  selectedElement: any;
  onUpdateElement: (updates: Record<string, any>) => void;
}

/**
 * Function: FloatingArrowOptions
 * Description: Renders Arrow Type selector (Sharp, Curved, Elbow) and Start/End Arrowhead dropdowns.
 * Connects to: floating-toolbar-options.tsx
 */
export function FloatingArrowOptions({
  selectedElement,
  onUpdateElement,
}: FloatingArrowOptionsProps) {
  const currentArrowType: "sharp" | "round" | "elbow" = selectedElement.elbowed
    ? "elbow"
    : selectedElement.roundness
      ? "round"
      : "sharp";

  const handleArrowTypeSelect = (kind: "sharp" | "round" | "elbow") => {
    try {
      const h = (window as any)?.h;
      if (h?.app?.actionManager?.actions?.changeArrowType) {
        h.app.actionManager.executeAction(
          h.app.actionManager.actions.changeArrowType,
          "ui",
          kind,
        );
        return;
      }
    } catch {
      // Fallback outside dev hook
    }
    onUpdateElement(getArrowStyleUpdates(selectedElement, kind));
  };

  return (
    <>
      <div>
        <span className="text-[11px] font-semibold text-muted-foreground block mb-1.5">
          Arrow Type
        </span>
        <div className="grid grid-cols-3 gap-1 rounded-xl bg-muted/60 p-1">
          {[
            { label: "Sharp", val: "sharp" as const },
            { label: "Curved", val: "round" as const },
            { label: "Elbow", val: "elbow" as const },
          ].map((t) => (
            <button
              key={t.val}
              onClick={() => handleArrowTypeSelect(t.val)}
              className={cn(
                "h-7 rounded-lg text-[11px] font-medium cursor-pointer",
                currentArrowType === t.val
                  ? "bg-background text-foreground shadow-xs font-bold"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div>
          <span className="text-[11px] font-semibold text-muted-foreground block mb-1.5">
            Start Head
          </span>
          <select
            value={selectedElement.startArrowhead ?? ""}
            onChange={(e) =>
              onUpdateElement({ startArrowhead: e.target.value || null })
            }
            className="h-8 w-full rounded-xl border border-border bg-background px-2 text-xs font-medium cursor-pointer"
          >
            {ARROWHEAD_OPTIONS.map((opt) => (
              <option key={opt.val || "none"} value={opt.val}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <span className="text-[11px] font-semibold text-muted-foreground block mb-1.5">
            End Head
          </span>
          <select
            value={selectedElement.endArrowhead ?? ""}
            onChange={(e) =>
              onUpdateElement({ endArrowhead: e.target.value || null })
            }
            className="h-8 w-full rounded-xl border border-border bg-background px-2 text-xs font-medium cursor-pointer"
          >
            {ARROWHEAD_OPTIONS.map((opt) => (
              <option key={opt.val || "none"} value={opt.val}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
      </div>
    </>
  );
}
