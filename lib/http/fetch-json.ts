/**
 * File: lib/http/fetch-json.ts
 * Purpose: Thin native fetch wrapper throwing typed HttpError on non-2xx responses with JSON parsing.
 * Connections:
 *   - Used by client hooks/components (`hooks/use-canvas-autosave.ts`, `hooks/use-diagram-generator.ts`, `app/provider.tsx`, `components/workspace/*`, `components/dashboard/*`).
 * Functions:
 *   - HttpError: Error subclass exposing HTTP `status` and parsed response `data`.
 *   - requestJson / httpGet / httpPost / httpPatch / httpDelete: JSON request helpers over native `fetch`.
 */

export class HttpError extends Error {
  readonly status: number;
  readonly data: unknown;

  constructor(message: string, status: number, data: unknown) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.data = data;
  }
}

export async function requestJson<T = any>(
  method: string,
  url: string,
  body?: unknown,
  options?: { keepalive?: boolean },
): Promise<T> {
  const res = await fetch(url, {
    method,
    cache: "no-store",
    keepalive: options?.keepalive,
    headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }

  if (!res.ok) {
    const serverMsg =
      parsed && typeof parsed === "object" && "message" in parsed
        ? String((parsed as { message: unknown }).message)
        : undefined;
    throw new HttpError(serverMsg || res.statusText || `HTTP ${res.status}`, res.status, parsed);
  }

  return parsed as T;
}

export const httpGet = <T = any>(url: string) => requestJson<T>("GET", url);
export const httpPost = <T = any>(url: string, body?: unknown, options?: { keepalive?: boolean }) =>
  requestJson<T>("POST", url, body, options);
export const httpPatch = <T = any>(url: string, body?: unknown) => requestJson<T>("PATCH", url, body);
export const httpDelete = <T = any>(url: string) => requestJson<T>("DELETE", url);
