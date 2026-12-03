/**
 * File: use-diagram-generator.ts
 * Description: Coordinates AI diagram generation workflow (API + Excalidraw placement) separately from UI state updates.
 * Connects to: ai-canvas-generator.ts, Whiteboard.tsx, /api/ai/generate
 */

"use client";

import axios from "axios";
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
  Dispatch,
  RefObject,
  SetStateAction,
  useCallback,
  useState,
} from "react";

export interface GenerateDiagramParams {
  diagramType: string;
  prompt: string;
  apiKey?: string;
  provider?: string;
  credentialId?: string;
}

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
 * Description: React UI hook managing loading state, chat messages, and toast notifications for AI diagram generation.
 * Connects to: Whiteboard.tsx
 */
export function useDiagramGenerator(
  excalidrawAPIRef: RefObject<any>,
  setMessages: Dispatch<SetStateAction<ChatMessage[]>>,
) {
  const [isGenerating, setIsGenerating] = useState(false);

  const handleGenerateDiagram = useCallback(
    async (params: GenerateDiagramParams) => {
      const api = excalidrawAPIRef.current;
      if (!api) return;

      setIsGenerating(true);
      setMessages((prev) => [
        ...prev,
        {
          id: crypto.randomUUID(),
          role: "user",
          content: `Generate ${params.diagramType}: ${params.prompt}`,
          timestamp: new Date(),
        },
      ]);

      try {
        const generatedTitle = await runDiagramGenerationWorkflow(api, params);
        setMessages((prev) => [
          ...prev,
          {
            id: crypto.randomUUID(),
            role: "assistant",
            content: `Successfully generated ${generatedTitle} on canvas.`,
            timestamp: new Date(),
          },
        ]);
        toast({
          title: "Diagram Generated",
          description: `Generated ${generatedTitle} on canvas.`,
          variant: "success",
        });
      } catch (err: any) {
        const errorMsg =
          err?.response?.data?.message || err?.message || "Generation failed";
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
      } finally {
        setIsGenerating(false);
      }
    },
    [excalidrawAPIRef, setMessages],
  );

  return { isGenerating, handleGenerateDiagram };
}
