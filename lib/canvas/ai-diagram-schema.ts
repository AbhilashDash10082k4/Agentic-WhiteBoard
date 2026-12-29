/**
 * File: lib/canvas/ai-diagram-schema.ts
 * Purpose: Strict Zod validation schema and parser for AI-generated diagram elements.
 * Connections:
 *   - Consumed by `services/ai.service.ts` before positioning or returning generated elements.
 *   - Consumed by `controllers/ai.controller.ts` to map `InvalidGeneratedDiagramError` to HTTP 400.
 * Functions:
 *   - InvalidGeneratedDiagramError: Typed error thrown when LLM output fails JSON or schema checks.
 *   - GeneratedDiagramOutputSchema: Strict bounded Zod schema for supported Excalidraw element skeletons.
 *   - parseAndValidateGeneratedElements: Parses raw LLM JSON and validates element count, types, and bounds.
 */
import { z } from "zod";

export const MAX_GENERATED_ELEMENTS = 200;

export class InvalidGeneratedDiagramError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidGeneratedDiagramError";
  }
}

const finiteCoord = z.number().finite().min(-50000).max(50000);
const finiteSize = z.number().finite().min(0).max(20000);
const pointTuple = z.tuple([finiteCoord, finiteCoord]);

export const GeneratedElementSchema = z
  .object({
    type: z.enum(["rectangle", "ellipse", "diamond", "arrow", "line", "text"]),
    id: z.string().min(1).max(128).optional(),
    x: finiteCoord,
    y: finiteCoord,
    width: finiteSize.optional(),
    height: finiteSize.optional(),
    text: z.string().max(4000).optional(),
    label: z
      .object({
        text: z.string().min(1).max(4000),
        fontSize: z.number().finite().min(6).max(200).optional(),
        textAlign: z.enum(["left", "center", "right"]).optional(),
        verticalAlign: z.enum(["top", "middle", "bottom"]).optional(),
      })
      .strict()
      .optional(),
    points: z.array(pointTuple).min(2).max(100).optional(),
    strokeColor: z.string().max(64).optional(),
    backgroundColor: z.string().max(64).optional(),
    fillStyle: z.enum(["hachure", "cross-hatch", "solid", "zigzag"]).optional(),
    strokeWidth: z.number().finite().min(0.5).max(32).optional(),
    strokeStyle: z.enum(["solid", "dashed", "dotted"]).optional(),
    roughness: z.number().finite().min(0).max(4).optional(),
    roundness: z
      .object({ type: z.number().int().min(1).max(3) })
      .strict()
      .nullable()
      .optional(),
    opacity: z.number().finite().min(0).max(100).optional(),
    fontSize: z.number().finite().min(6).max(200).optional(),
    startArrowhead: z.string().max(32).nullable().optional(),
    endArrowhead: z.string().max(32).nullable().optional(),
    start: z.object({ id: z.string().min(1).max(128) }).strict().optional(),
    end: z.object({ id: z.string().min(1).max(128) }).strict().optional(),
  })
  .strict();

export const GeneratedDiagramOutputSchema = z
  .array(GeneratedElementSchema)
  .min(1)
  .max(MAX_GENERATED_ELEMENTS);

export type GeneratedElementInput = z.infer<typeof GeneratedElementSchema>;

function stripMarkdownJsonFence(rawText: string): string {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

// Parse LLM JSON output and enforce bounded element schema before scene injection.
export function parseAndValidateGeneratedElements(
  rawJsonText: string
): GeneratedElementInput[] {
  const cleaned = stripMarkdownJsonFence(rawJsonText);
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new InvalidGeneratedDiagramError("AI output is not valid JSON.");
  }

  const candidate =
    parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? "elements" in parsed
        ? (parsed as { elements: unknown }).elements
        : "diagram" in parsed
          ? (parsed as { diagram: unknown }).diagram
          : parsed
      : parsed;

  const result = GeneratedDiagramOutputSchema.safeParse(candidate);
  if (!result.success) {
    const issue = result.error.issues[0];
    const path = issue?.path?.join(".") || "root";
    throw new InvalidGeneratedDiagramError(
      `Invalid AI diagram structure at ${path}: ${issue?.message ?? "schema check failed"}`
    );
  }

  return result.data;
}
