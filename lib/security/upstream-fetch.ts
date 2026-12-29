/**
 * File: lib/security/upstream-fetch.ts
 * Purpose: Timeout- and size-bounded HTTP JSON fetcher mapping upstream failures to provider-specific error codes.
 * Connections:
 *   - Uses `lib/security/safe-logger.ts` (`redactSecrets`).
 *   - Consumed by `services/ai.service.ts` and mapped by `controllers/ai.controller.ts`.
 * Functions:
 *   - UpstreamProviderError: Typed error distinguishing upstream failures/timeouts from internal server bugs.
 *   - getProviderErrorCode: Maps provider IDs to deterministic `PROVIDER_*` error codes.
 *   - fetchJsonWithLimits: Executes `fetch` with timeout abort, byte-stream cap, and secret scrubbing.
 */
import "server-only";
import { redactSecrets } from "@/lib/security/safe-logger";

export const DEFAULT_UPSTREAM_TIMEOUT_MS = 30_000;
export const MAX_UPSTREAM_RESPONSE_BYTES = 512 * 1024;

const PROVIDER_ERROR_CODES: Record<string, string> = {
  openai: "PROVIDER_OPENAI_ERROR",
  anthropic: "PROVIDER_ANTHROPIC_ERROR",
  google: "PROVIDER_GOOGLE_ERROR",
  gemini: "PROVIDER_GOOGLE_ERROR",
  groq: "PROVIDER_GROQ_ERROR",
  mistral: "PROVIDER_MISTRAL_ERROR",
  deepseek: "PROVIDER_DEEPSEEK_ERROR",
  openrouter: "PROVIDER_OPENROUTER_ERROR",
  custom: "PROVIDER_CUSTOM_ERROR",
};

export function getProviderErrorCode(provider: string): string {
  return PROVIDER_ERROR_CODES[provider.toLowerCase()] ?? "PROVIDER_UPSTREAM_ERROR";
}

export class UpstreamProviderError extends Error {
  readonly code: string;
  readonly provider: string;
  readonly httpStatus: number;
  readonly upstreamStatus?: number;

  constructor(opts: {
    code: string;
    provider: string;
    message: string;
    httpStatus?: number;
    upstreamStatus?: number;
  }) {
    super(redactSecrets(opts.message));
    this.name = "UpstreamProviderError";
    this.code = opts.code;
    this.provider = opts.provider;
    this.httpStatus = opts.httpStatus ?? 502;
    this.upstreamStatus = opts.upstreamStatus;
  }
}

async function readBodyBounded(res: Response, maxBytes: number, provider: string): Promise<string> {
  const declared = Number(res.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new UpstreamProviderError({
      code: "PROVIDER_RESPONSE_TOO_LARGE",
      provider,
      httpStatus: 502,
      message: `${provider} response exceeded ${maxBytes} byte limit.`,
    });
  }

  if (!res.body) {
    const text = await res.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      throw new UpstreamProviderError({
        code: "PROVIDER_RESPONSE_TOO_LARGE",
        provider,
        httpStatus: 502,
        message: `${provider} response exceeded ${maxBytes} byte limit.`,
      });
    }
    return text;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new UpstreamProviderError({
            code: "PROVIDER_RESPONSE_TOO_LARGE",
            provider,
            httpStatus: 502,
            message: `${provider} response exceeded ${maxBytes} byte limit.`,
          });
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }

  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString("utf8");
}

export async function fetchJsonWithLimits<T = any>(
  url: string,
  init: RequestInit,
  opts: {
    provider: string;
    label: string;
    timeoutMs?: number;
    maxBytes?: number;
  },
): Promise<T> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_UPSTREAM_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? MAX_UPSTREAM_RESPONSE_BYTES;

  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err: unknown) {
    const isTimeout =
      err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    throw new UpstreamProviderError({
      code: isTimeout ? "PROVIDER_TIMEOUT" : "PROVIDER_NETWORK_ERROR",
      provider: opts.provider,
      httpStatus: isTimeout ? 504 : 502,
      message: isTimeout
        ? `${opts.label} request timed out after ${timeoutMs}ms.`
        : `${opts.label} upstream network failure.`,
    });
  }

  const bodyText = await readBodyBounded(res, maxBytes, opts.provider);
  if (!res.ok) {
    const preview = redactSecrets(bodyText).replace(/\s+/g, " ").slice(0, 180);
    throw new UpstreamProviderError({
      code: getProviderErrorCode(opts.provider),
      provider: opts.provider,
      httpStatus: res.status === 429 ? 429 : 502,
      upstreamStatus: res.status,
      message: `${opts.label} API error (${res.status}): ${preview || res.statusText}`,
    });
  }

  try {
    return JSON.parse(bodyText) as T;
  } catch {
    throw new UpstreamProviderError({
      code: getProviderErrorCode(opts.provider),
      provider: opts.provider,
      httpStatus: 502,
      message: `${opts.label} returned non-JSON response.`,
    });
  }
}
