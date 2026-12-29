/**
 * File: services/ai.service.ts
 * Purpose: Provider-routed AI diagram generation service with bounded upstream calls, safe telemetry, and strict schema validation.
 * Connections:
 *   - Uses `components/workspace/ai-chat/ai-prompt-configs.ts` for prompt templates.
 *   - Uses `services/credential.service.ts` for decrypted Vault key and stored provider.
 *   - Uses `lib/security/upstream-fetch.ts` and `lib/security/safe-logger.ts` for timeouts, limits, and secret-free logs.
 *   - Uses `lib/canvas/ai-diagram-schema.ts` for strict generated element validation.
 * Functions:
 *   - UnsupportedProviderError: Rejected unknown/misconfigured AI provider.
 *   - AIService.generateDiagram: Executes provider adapter with correlation ID, validates output, returns skeletons.
 */
import {
  DIAGRAM_PROMPT_CONFIGS,
  getDiagramPromptConfig,
} from "@/components/workspace/ai-chat/ai-prompt-configs";
import {
  InvalidGeneratedDiagramError,
  parseAndValidateGeneratedElements,
  type GeneratedElementInput,
} from "@/lib/canvas/ai-diagram-schema";
import { logStructured } from "@/lib/security/safe-logger";
import {
  fetchJsonWithLimits,
  getProviderErrorCode,
  UpstreamProviderError,
} from "@/lib/security/upstream-fetch";
import { credentialService } from "@/services/credential.service";

export { InvalidGeneratedDiagramError, UpstreamProviderError };

export class UnsupportedProviderError extends Error {
  readonly code = "UNSUPPORTED_PROVIDER";
  constructor(provider: string) {
    super(`Unsupported AI provider: "${provider}".`);
    this.name = "UnsupportedProviderError";
  }
}

export interface GenerateDiagramDTO {
  apiKey?: string;
  credentialId?: string;
  userId?: string;
  provider?: string;
  prompt: string;
  diagramType: string;
  position?: { x: number; y: number };
  correlationId?: string;
}

export interface GeneratedDiagramResponse {
  elements: Record<string, unknown>[];
  title?: string;
}

interface AdapterCallInput {
  provider: string;
  apiKey: string;
  systemPrompt: string;
  userPrompt: string;
  endpointUrl?: string;
  organizationId?: string;
}

type ProviderAdapter = (input: AdapterCallInput) => Promise<string>;

interface OpenAICompatibleConfig {
  label: string;
  defaultEndpoint: string;
  defaultModel: string;
  supportsResponseFormat?: boolean;
}

function normalizeHttpsEndpoint(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new UnsupportedProviderError("custom (invalid endpoint URL)");
  }
  if (parsed.protocol !== "https:") {
    throw new UnsupportedProviderError("custom (endpoint URL must use https)");
  }
  const normalized = parsed.toString().replace(/\/+$/, "");
  return normalized.endsWith("/chat/completions") ? normalized : `${normalized}/chat/completions`;
}

function buildOpenAICompatibleAdapter(cfg: OpenAICompatibleConfig): ProviderAdapter {
  return async ({ provider, apiKey, systemPrompt, userPrompt, endpointUrl, organizationId }) => {
    const targetUrl = endpointUrl ? normalizeHttpsEndpoint(endpointUrl) : cfg.defaultEndpoint;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey.trim()}`,
    };
    if (organizationId?.trim()) {
      headers["OpenAI-Organization"] = organizationId.trim();
    }

    const payload: Record<string, unknown> = {
      model: cfg.defaultModel,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
      temperature: 0.2,
    };
    if (cfg.supportsResponseFormat) {
      payload.response_format = { type: "json_object" };
    }

    const data = await fetchJsonWithLimits(
      targetUrl,
      { method: "POST", headers, body: JSON.stringify(payload) },
      { provider, label: cfg.label },
    );
    const messageContent = data?.choices?.[0]?.message?.content;
    if (typeof messageContent !== "string" || !messageContent.trim()) {
      throw new UpstreamProviderError({ code: getProviderErrorCode(provider), provider, message: `${cfg.label} API returned an empty response.` });
    }
    return messageContent;
  };
}

async function callGemini({ provider, apiKey, systemPrompt, userPrompt }: AdapterCallInput): Promise<string> {
  const url = "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent";
  const data = await fetchJsonWithLimits(
    url,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey.trim() },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: `${systemPrompt}\n\nUSER REQUEST: ${userPrompt}` }] }],
        generationConfig: { responseMimeType: "application/json", temperature: 0.2 },
      }),
    },
    { provider, label: "Gemini" },
  );

  const candidateText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (typeof candidateText !== "string" || !candidateText.trim()) {
    throw new UpstreamProviderError({ code: getProviderErrorCode(provider), provider, message: "Gemini API returned an empty response." });
  }
  return candidateText;
}

async function callAnthropic({ provider, apiKey, systemPrompt, userPrompt }: AdapterCallInput): Promise<string> {
  const data = await fetchJsonWithLimits(
    "https://api.anthropic.com/v1/messages",
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": apiKey.trim(), "anthropic-version": "2023-06-01" },
      body: JSON.stringify({
        model: "claude-3-5-haiku-latest",
        max_tokens: 4096,
        temperature: 0.2,
        system: systemPrompt,
        messages: [{ role: "user", content: userPrompt }],
      }),
    },
    { provider, label: "Anthropic" },
  );

  const textBlock = Array.isArray(data?.content)
    ? data.content.find((b: { type?: string; text?: string }) => b?.type === "text" && typeof b.text === "string")
    : null;
  if (!textBlock?.text?.trim()) {
    throw new UpstreamProviderError({ code: getProviderErrorCode(provider), provider, message: "Anthropic API returned an empty response." });
  }
  return textBlock.text;
}

export const PROVIDER_ADAPTERS: Record<string, ProviderAdapter> = {
  google: callGemini,
  gemini: callGemini,
  anthropic: callAnthropic,
  openai: buildOpenAICompatibleAdapter({
    label: "OpenAI",
    defaultEndpoint: "https://api.openai.com/v1/chat/completions",
    defaultModel: "gpt-4o-mini",
    supportsResponseFormat: true,
  }),
  groq: buildOpenAICompatibleAdapter({
    label: "Groq",
    defaultEndpoint: "https://api.groq.com/openai/v1/chat/completions",
    defaultModel: "llama-3.3-70b-versatile",
    supportsResponseFormat: true,
  }),
  mistral: buildOpenAICompatibleAdapter({
    label: "Mistral",
    defaultEndpoint: "https://api.mistral.ai/v1/chat/completions",
    defaultModel: "mistral-small-latest",
    supportsResponseFormat: true,
  }),
  deepseek: buildOpenAICompatibleAdapter({
    label: "DeepSeek",
    defaultEndpoint: "https://api.deepseek.com/chat/completions",
    defaultModel: "deepseek-chat",
    supportsResponseFormat: true,
  }),
  openrouter: buildOpenAICompatibleAdapter({
    label: "OpenRouter",
    defaultEndpoint: "https://openrouter.ai/api/v1/chat/completions",
    defaultModel: "openai/gpt-4o-mini",
  }),
  custom: async (input) => {
    if (!input.endpointUrl?.trim()) {
      throw new UnsupportedProviderError("custom (missing endpointUrl)");
    }
    return buildOpenAICompatibleAdapter({
      label: "Custom OpenAI-Compatible",
      defaultEndpoint: input.endpointUrl,
      defaultModel: "gpt-4o-mini",
    })(input);
  },
};

function toExcalidrawSkeletons(validated: GeneratedElementInput[]): Record<string, unknown>[] {
  return validated.map((el, i) => ({
    ...el,
    id: el.id ?? `ai-${Date.now()}-${i}`,
    width: el.width ?? 220,
    height: el.height ?? 100,
    strokeColor: el.strokeColor ?? "#2563eb",
    backgroundColor: el.backgroundColor ?? "#eff6ff",
    fillStyle: el.fillStyle ?? "solid",
    strokeWidth: el.strokeWidth ?? 2,
    strokeStyle: el.strokeStyle ?? "solid",
    roughness: el.roughness ?? 1,
    roundness: el.roundness ?? { type: 3 },
    label: el.label ?? (el.text ? { text: el.text, fontSize: el.fontSize ?? 14 } : undefined),
  }));
}

export class AIService {
  async generateDiagram(dto: GenerateDiagramDTO): Promise<GeneratedDiagramResponse> {
    let resolvedKey = dto.apiKey?.trim();
    let resolvedProvider = (dto.provider || "").trim().toLowerCase();
    let endpointUrl: string | undefined;
    let organizationId: string | undefined;

    if (dto.credentialId) {
      if (!dto.userId) throw new Error("Authenticated user is required for Credential Vault access.");
      const cred = await credentialService.getDecryptedCredential(dto.credentialId, dto.userId);
      resolvedKey = cred.apiKey;
      resolvedProvider = cred.provider.trim().toLowerCase();
      endpointUrl = cred.endpointUrl;
      organizationId = cred.organizationId;
    } else if (!resolvedProvider) {
      resolvedProvider = "google";
    }

    if (!resolvedKey) {
      throw new Error("API key is required. Please provide an API key or select a Credential Vault key.");
    }
    const adapter = PROVIDER_ADAPTERS[resolvedProvider];
    if (!adapter) {
      throw new UnsupportedProviderError(resolvedProvider || "unknown");
    }

    const config = getDiagramPromptConfig(dto.diagramType) || DIAGRAM_PROMPT_CONFIGS["generate-diagram"];
    const startX = dto.position?.x ?? 200;
    const startY = dto.position?.y ?? 150;
    const systemInstruction = `${config.systemPrompt}
CRITICAL REQUIREMENTS:
1. Generate valid JSON array of Excalidraw element skeleton objects compatible with convertToExcalidrawElements.
2. Output ONLY the JSON array (or an object with an "elements" array property). No markdown, no commentary.
3. Base coordinates: place starting elements near X: ${startX}, Y: ${startY}.
4. Element types allowed: "rectangle", "ellipse", "diamond", "arrow", "line", "text".
5. Every shape should have type, x, y, width, height, strokeColor, backgroundColor, fillStyle ("solid"|"hachure"), strokeWidth, label { text, fontSize, textAlign, verticalAlign }.
6. Arrows must include points array, e.g. points: [[0, 0], [dx, dy]].`;

    const startedAt = Date.now();
    const rawJsonText = await adapter({
      provider: resolvedProvider,
      apiKey: resolvedKey,
      systemPrompt: systemInstruction,
      userPrompt: dto.prompt.trim(),
      endpointUrl,
      organizationId,
    });

    const validated = parseAndValidateGeneratedElements(rawJsonText);
    logStructured("info", "ai.provider.complete", {
      correlationId: dto.correlationId,
      provider: resolvedProvider,
      durationMs: Date.now() - startedAt,
      elementCount: validated.length,
    });
    return { elements: toExcalidrawSkeletons(validated), title: config.name };
  }
}

export const aiService = new AIService();
