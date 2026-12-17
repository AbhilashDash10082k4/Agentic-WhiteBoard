/**
 * File: use-diagram-generator.ts
 * Description: XState-driven AI diagram generation hook orchestrating workflow transitions, chat updates, and toast alerts.
 * Connects to: lib/canvas/diagram-generator-machine.ts, ai-canvas-generator.ts, Whiteboard.tsx, /api/ai/generate
 */

"use client";

import axios from "axios";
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
 * Function: runDiagramGenerationWorkflow
 * Description: Executes canvas placeholder placement, backend AI diagram request, Excalidraw conversion, and canvas replacement.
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

  const placeholderId = `ai-placeholder-${Date.now()}`;
  const placeholderElements = await createAIGenerationPlaceholderElements(
    pos.x,
    pos.y,
    `Generating ${diagramType}`,
  );
  appendElementsToCanvas(api, placeholderElements);

  const res = await axios.post("/api/ai/generate", {
    apiKey,
    credentialId,
    provider,
    prompt,
    diagramType,
    position: pos,
  });

  const diagramPayload = res.data?.data;
  if (!res.data?.success || !diagramPayload?.elements) {
    throw new Error(res.data?.message || "Failed to generate diagram.");
  }

  const converted = await convertToElements(diagramPayload.elements);
  replacePlaceholderWithGeneratedElements(api, placeholderId, converted);
  return diagramPayload.title || diagramType;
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
