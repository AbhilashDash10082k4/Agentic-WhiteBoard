/**
 * File: diagram-generator-machine.ts
 * Description: XState v5 state machine coordinating async AI diagram generation transitions and error handling.
 * Connects to: hooks/use-diagram-generator.ts
 */

import { setup, assign, fromPromise } from "xstate";
import { HttpError } from "@/lib/http/fetch-json";

function extractDiagramError(err: unknown): string {
  if (err instanceof HttpError) {
    const payload =
      err.data && typeof err.data === "object"
        ? (err.data as { message?: string; code?: string; correlationId?: string })
        : undefined;
    const msg = payload?.message || err.message || "AI generation failed.";
    const ref = payload?.correlationId ? `ref:${payload.correlationId.slice(0, 8)}` : undefined;
    const meta = [payload?.code, ref].filter(Boolean).join(", ");
    return meta ? `[${meta}] ${msg}` : msg;
  }
  return err instanceof Error ? err.message : "Unknown generation error.";
}

export interface GenerateDiagramParams {
  diagramType: string;
  prompt: string;
  apiKey?: string;
  provider?: string;
  credentialId?: string;
}

export interface DiagramGeneratorContext {
  pendingParams: GenerateDiagramParams | null;
  lastGeneratedTitle: string | null;
  errorMessage: string | null;
}

export type DiagramGeneratorEvent = {
  type: "GENERATE";
  params: GenerateDiagramParams;
};

/**
 * Function: createDiagramGeneratorMachine
 * Description: Builds an XState v5 machine enforcing mutually exclusive idle/generating states for AI workflows.
 * Connects to: hooks/use-diagram-generator.ts
 */
export function createDiagramGeneratorMachine(
  executor: (params: GenerateDiagramParams) => Promise<string>,
  callbacks: {
    onStart?: (params: GenerateDiagramParams) => void;
    onSuccess?: (title: string) => void;
    onError?: (message: string) => void;
  },
) {
  return setup({
    types: {
      context: {} as DiagramGeneratorContext,
      events: {} as DiagramGeneratorEvent,
    },
    actors: {
      generateActor: fromPromise(async ({ input }: { input: GenerateDiagramParams }) =>
        executor(input),
      ),
    },
    actions: {
      startGeneration: assign(({ event }) => {
        if (event.type !== "GENERATE") return {};
        callbacks.onStart?.(event.params);
        return { pendingParams: event.params, errorMessage: null };
      }),
      recordSuccess: assign(({ event }) => {
        const title =
          (event as unknown as { output: string }).output || "Diagram";
        callbacks.onSuccess?.(title);
        return {
          pendingParams: null,
          lastGeneratedTitle: title,
          errorMessage: null,
        };
      }),
      recordError: assign(({ event }) => {
        const message = extractDiagramError((event as { error?: unknown }).error);
        callbacks.onError?.(message);
        return { pendingParams: null, errorMessage: message };
      }),
    },
  }).createMachine({
    id: "diagramGenerator",
    initial: "idle",
    context: {
      pendingParams: null,
      lastGeneratedTitle: null,
      errorMessage: null,
    },
    states: {
      idle: {
        on: {
          GENERATE: {
            target: "generating",
            actions: "startGeneration",
          },
        },
      },
      generating: {
        invoke: {
          src: "generateActor",
          input: ({ context }) => context.pendingParams!,
          onDone: { target: "idle", actions: "recordSuccess" },
          onError: { target: "idle", actions: "recordError" },
        },
      },
    },
  });
}
