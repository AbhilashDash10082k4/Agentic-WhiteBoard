/**
 * File: use-diagram-generator.ts
 * Description: XState-driven AI diagram generation hook orchestrating workflow transitions, chat updates, and toast alerts.
 * Connects to: lib/canvas/diagram-generator-machine.ts, ai-canvas-generator.ts, Whiteboard.tsx, /api/ai/generate
 */

"use client";

import { HttpError, httpPost } from "@/lib/http/fetch-json";
import { createActor } from "xstate";
import { toast } from "@/hooks/use-toast";
import { ChatMessage } from "@/components/workspace/ai-chat/ai-chat-types";
import {
  getRightmostPlacementPosition,
  appendElementsToCanvas,
  replacePlaceholderWithGeneratedElements,
  createAIGenerationPlaceholderElements,
  convertToElements,
} from "@/components/workspace/ai-chat/ai-canvas-generator";
import {
  createDiagramGeneratorMachine,
  type GenerateDiagramParams,
} from "@/lib/canvas/diagram-generator-machine";
import {
  Dispatch,
  RefObject,
  SetStateAction,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

export type { GenerateDiagramParams };

/**
 * Function: getApiError
 * Description: Extracts user-facing API message, error code, and correlation ID from HttpError or generic Error.
 * Connects to: runDiagramGenerationWorkflow, lib/canvas/diagram-generator-machine.ts
 */
export function getApiError(error: unknown): string {
  if (error instanceof HttpError) {
    const payload =
      error.data && typeof error.data === "object"
        ? (error.data as { message?: string; code?: string; correlationId?: string })
        : undefined;
    const msg = payload?.message || error.message || "AI generation failed.";
    const ref = payload?.correlationId ? `ref:${payload.correlationId.slice(0, 8)}` : undefined;
    const meta = [payload?.code, ref].filter(Boolean).join(", ");
    return meta ? `[${meta}] ${msg}` : msg;
  }
  return error instanceof Error ? error.message : "Unknown generation error.";
}

/**
 * Function: runDiagramGenerationWorkflow
 * Description: Executes canvas placeholder placement, backend AI diagram request, Excalidraw conversion, and error cleanup.
 * Connects to: useDiagramGenerator, /api/ai/generate
 */
async function runDiagramGenerationWorkflow(
  api: any,
  params: GenerateDiagramParams,
): Promise<string> {
  const { diagramType, prompt, apiKey, provider = "google", credentialId } =
    params;

  const existing = api.getSceneElementsIncludingDeleted();
  const pos = getRightmostPlacementPosition(existing, 80);

  const placeholderElements = await createAIGenerationPlaceholderElements(
    pos.x,
    pos.y,
    `Generating ${diagramType}`,
  );
  const placeholderIds = new Set(
    placeholderElements.map((el: any) => el?.id).filter(Boolean),
  );
  const placeholderId = placeholderElements[0]?.id ?? "";
  appendElementsToCanvas(api, placeholderElements);

  try {
    const res = await httpPost<{
      success?: boolean;
      message?: string;
      data?: { elements?: Record<string, unknown>[]; title?: string };
    }>("/api/ai/generate", {
      apiKey,
      credentialId,
      provider,
      prompt,
      diagramType,
      position: pos,
    });

    const diagramPayload = res?.data;
    if (!res?.success || !diagramPayload?.elements) {
      throw new Error(res?.message || "Failed to generate diagram.");
    }

    const converted = await convertToElements(diagramPayload.elements);
    replacePlaceholderWithGeneratedElements(api, placeholderId, converted);
    return diagramPayload.title || diagramType;
  } catch (error: unknown) {
    const current = api.getSceneElementsIncludingDeleted?.() || [];
    api.updateScene({
      elements: current.filter((el: any) => !placeholderIds.has(el?.id)),
    });
    throw new Error(getApiError(error));
  }
}

/**
 * Function: useDiagramGenerator
 * Description: Subscribes to XState diagramGeneratorMachine exposing isGenerating and handleGenerateDiagram.
 * Connects to: Whiteboard.tsx
 */
export function useDiagramGenerator(
  excalidrawAPIRef: RefObject<any>,
  setMessages: Dispatch<SetStateAction<ChatMessage[]>>,
) {
  const machine = useMemo(
    () =>
      createDiagramGeneratorMachine(
        async (params) => {
          const api = excalidrawAPIRef.current;
          if (!api) throw new Error("Canvas API not ready");
          return runDiagramGenerationWorkflow(api, params);
        },
        {
          onStart: (params) =>
            setMessages((prev) => [
              ...prev,
              {
                id: crypto.randomUUID(),
                role: "user",
                content: `Generate ${params.diagramType}: ${params.prompt}`,
                timestamp: new Date(),
              },
            ]),
          onSuccess: (title) => {
            setMessages((prev) => [
              ...prev,
              {
                id: crypto.randomUUID(),
                role: "assistant",
                content: `Successfully generated ${title} on canvas.`,
                timestamp: new Date(),
              },
            ]);
            toast({
              title: "Diagram Generated",
              description: `Generated ${title} on canvas.`,
              variant: "success",
            });
          },
          onError: (errorMsg) => {
            setMessages((prev) => [
              ...prev,
              {
                id: crypto.randomUUID(),
                role: "assistant",
                content: `Error: ${errorMsg}`,
                timestamp: new Date(),
              },
            ]);
            toast({
              title: "Generation Error",
              description: errorMsg,
              variant: "destructive",
            });
          },
        },
      ),
    [excalidrawAPIRef, setMessages],
  );

  const actorRef = useRef<ReturnType<typeof createActor<typeof machine>> | null>(
    null,
  );
  const [isGenerating, setIsGenerating] = useState(false);

  useEffect(() => {
    const actor = createActor(machine);
    actorRef.current = actor;
    const sub = actor.subscribe((snap) =>
      setIsGenerating(snap.matches("generating")),
    );
    actor.start();
    return () => {
      sub.unsubscribe();
      actor.stop();
      if (actorRef.current === actor) actorRef.current = null;
    };
  }, [machine]);

  const handleGenerateDiagram = useCallback(
    (params: GenerateDiagramParams) => {
      if (!excalidrawAPIRef.current) return;
      actorRef.current?.send({ type: "GENERATE", params });
    },
    [excalidrawAPIRef],
  );

  return { isGenerating, handleGenerateDiagram };
}
