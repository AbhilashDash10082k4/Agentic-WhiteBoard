/**
 * File: lib/security/safe-logger.ts
 * Purpose: Secret-redacting structured JSON logger for backend AI operations.
 * Connections:
 *   - Used by `lib/security/upstream-fetch.ts`, `services/ai.service.ts`, and `controllers/ai.controller.ts`.
 * Functions:
 *   - redactSecrets: Masks API keys, Bearer tokens, and query-string keys in logs and error strings.
 *   - logStructured: Emits single-line JSON telemetry without exposing credentials or raw keys.
 */
import "server-only";

const SECRET_PATTERNS: [RegExp, string][] = [
  [/([?&]key=)[^&\s"']+/gi, "$1[REDACTED]"],
  [/(Bearer\s+)[A-Za-z0-9._\-]+/gi, "$1[REDACTED]"],
  [/\b(sk-(?:proj-|ant-|or-)?[A-Za-z0-9_\-]{10,})\b/g, "[REDACTED_KEY]"],
  [/\b(AIza[A-Za-z0-9_\-]{16,})\b/g, "[REDACTED_KEY]"],
  [/\b(gsk_[A-Za-z0-9_\-]{12,})\b/g, "[REDACTED_KEY]"],
  [/("(?:apiKey|x-api-key|x-goog-api-key|Authorization)"\s*:\s*")[^"]+"/gi, '$1[REDACTED]"'],
];

const BLOCKED_LOG_KEYS = new Set(["apiKey", "dek", "plaintextDek", "encryptedPayload", "config", "secret"]);

export function redactSecrets(input: string): string {
  let out = input;
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

function sanitizeFields(fields: Record<string, unknown>): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(fields)) {
    if (BLOCKED_LOG_KEYS.has(key)) {
      safe[key] = "[REDACTED]";
    } else if (typeof val === "string") {
      safe[key] = redactSecrets(val);
    } else {
      safe[key] = val;
    }
  }
  return safe;
}

export function logStructured(
  level: "info" | "warn" | "error",
  event: string,
  fields: Record<string, unknown>,
): void {
  const payload = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    event,
    ...sanitizeFields(fields),
  });
  if (level === "error") console.error(payload);
  else if (level === "warn") console.warn(payload);
  else console.info(payload);
}
