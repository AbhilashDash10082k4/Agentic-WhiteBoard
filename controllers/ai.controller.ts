/**
 * File: controllers/ai.controller.ts
 * Purpose: HTTP boundary for AI diagram generation with correlation IDs, structured logs, rate limits, and error separation.
 * Connections:
 *   - Uses `lib/auth.ts` (`requireAuthUser`), `lib/security/rate-limit.ts`, and `lib/security/safe-logger.ts`.
 *   - Delegates execution to `services/ai.service.ts`.
 * Functions:
 *   - AIController.handleGenerateDiagram: Authenticates, validates limits/body, tracks correlation ID, maps upstream vs internal errors.
 */
import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAuthUser } from "@/lib/auth";
import { checkRateLimit } from "@/lib/security/rate-limit";
import { logStructured } from "@/lib/security/safe-logger";
import {
  aiService,
  AIService,
  InvalidGeneratedDiagramError,
  UnsupportedProviderError,
  UpstreamProviderError,
} from "@/services/ai.service";

const MAX_REQUEST_BYTES = 32_768;
const MAX_PROMPT_LENGTH = 4000;
const RATE_LIMIT_MAX_REQUESTS = 15;
const RATE_LIMIT_WINDOW_MS = 60_000;

const GenerateRequestSchema = z
  .object({
    apiKey: z.string().max(512).optional(),
    credentialId: z.string().min(1).max(128).optional(),
    provider: z.string().max(32).optional(),
    prompt: z
      .string()
      .trim()
      .min(1, "Missing prompt. Please enter a description of what to generate.")
      .max(MAX_PROMPT_LENGTH, `Prompt cannot exceed ${MAX_PROMPT_LENGTH} characters.`),
    diagramType: z.string().min(1).max(64).optional(),
    position: z
      .object({
        x: z.number().finite().min(-100000).max(100000),
        y: z.number().finite().min(-100000).max(100000),
      })
      .optional(),
  })
  .refine(
    (val) => Boolean(val.credentialId || (val.apiKey && val.apiKey.trim().length > 0)),
    { message: "Missing API key. Please provide an API key or select a stored credential." }
  );

function jsonError(
  status: number,
  correlationId: string,
  opts: { code: string; errorCategory: "validation" | "auth" | "rate_limit" | "upstream" | "internal"; message: string; provider?: string; headers?: Record<string, string> },
): NextResponse {
  return NextResponse.json(
    {
      success: false,
      code: opts.code,
      errorCategory: opts.errorCategory,
      provider: opts.provider,
      correlationId,
      message: opts.message,
    },
    { status, headers: { "x-correlation-id": correlationId, ...(opts.headers || {}) } },
  );
}

export class AIController {
  constructor(private readonly service: AIService = aiService) {}

  async handleGenerateDiagram(request: NextRequest): Promise<NextResponse> {
    const correlationId = request.headers.get("x-correlation-id")?.trim() || crypto.randomUUID();
    const startedAt = Date.now();
    let userId: string | undefined;

    try {
      const auth = await requireAuthUser();
      if (auth.errorResponse) {
        auth.errorResponse.headers.set("x-correlation-id", correlationId);
        return auth.errorResponse;
      }
      userId = auth.user.id;

      const declaredSize = Number(request.headers.get("content-length") ?? "0");
      if (Number.isFinite(declaredSize) && declaredSize > MAX_REQUEST_BYTES) {
        return jsonError(413, correlationId, {
          code: "PAYLOAD_TOO_LARGE",
          errorCategory: "validation",
          message: "Request payload too large.",
        });
      }

      const rawBody = await request.text();
      if (Buffer.byteLength(rawBody, "utf8") > MAX_REQUEST_BYTES) {
        return jsonError(413, correlationId, {
          code: "PAYLOAD_TOO_LARGE",
          errorCategory: "validation",
          message: "Request payload too large.",
        });
      }

      const rate = checkRateLimit(`ai:generate:${userId}`, RATE_LIMIT_MAX_REQUESTS, RATE_LIMIT_WINDOW_MS);
      if (!rate.allowed) {
        logStructured("warn", "ai.generate.rate_limited", { correlationId, userId });
        return jsonError(429, correlationId, {
          code: "RATE_LIMIT_EXCEEDED",
          errorCategory: "rate_limit",
          message: "Too many AI generation requests. Please try again shortly.",
          headers: { "Retry-After": String(rate.retryAfterSeconds) },
        });
      }

      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawBody);
      } catch {
        return jsonError(400, correlationId, {
          code: "INVALID_JSON",
          errorCategory: "validation",
          message: "Invalid JSON request body.",
        });
      }

      const parsedBody = GenerateRequestSchema.safeParse(parsedJson);
      if (!parsedBody.success) {
        return jsonError(400, correlationId, {
          code: "VALIDATION_ERROR",
          errorCategory: "validation",
          message: parsedBody.error.issues[0]?.message ?? "Invalid request.",
        });
      }

      const { apiKey, credentialId, provider, prompt, diagramType, position } = parsedBody.data;
      logStructured("info", "ai.generate.start", {
        correlationId,
        userId,
        diagramType: diagramType || "generate-diagram",
        hasCredentialId: Boolean(credentialId),
        requestedProvider: provider?.trim().toLowerCase() || (credentialId ? "vault" : "google"),
        promptLength: prompt.length,
      });

      const result = await this.service.generateDiagram({
        apiKey: apiKey?.trim(),
        credentialId,
        userId,
        provider: provider?.trim().toLowerCase(),
        prompt,
        diagramType: diagramType || "generate-diagram",
        position,
        correlationId,
      });

      return NextResponse.json(
        { success: true, correlationId, data: result },
        { status: 200, headers: { "x-correlation-id": correlationId } },
      );
    } catch (error: unknown) {
      const durationMs = Date.now() - startedAt;
      if (error instanceof UpstreamProviderError) {
        logStructured("warn", "ai.generate.upstream_error", {
          correlationId,
          userId,
          durationMs,
          provider: error.provider,
          code: error.code,
          upstreamStatus: error.upstreamStatus,
        });
        return jsonError(error.httpStatus, correlationId, {
          code: error.code,
          errorCategory: "upstream",
          provider: error.provider,
          message: error.message,
        });
      }
      if (error instanceof UnsupportedProviderError || error instanceof InvalidGeneratedDiagramError) {
        const code = error instanceof UnsupportedProviderError ? error.code : "INVALID_DIAGRAM_OUTPUT";
        logStructured("warn", "ai.generate.validation_error", { correlationId, userId, durationMs, code });
        return jsonError(400, correlationId, {
          code,
          errorCategory: "validation",
          message: error.message,
        });
      }
      const message = error instanceof Error ? error.message : "Internal Server Error";
      if (message.includes("not found or unauthorized")) {
        logStructured("warn", "ai.generate.credential_not_found", { correlationId, userId, durationMs });
        return jsonError(404, correlationId, {
          code: "CREDENTIAL_NOT_FOUND",
          errorCategory: "auth",
          message,
        });
      }
      logStructured("error", "ai.generate.internal_error", { correlationId, userId, durationMs, message });
      return jsonError(500, correlationId, {
        code: "INTERNAL_ERROR",
        errorCategory: "internal",
        message: "Internal error during diagram generation.",
      });
    }
  }
}

export const aiController = new AIController();
