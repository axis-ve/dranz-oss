import type { z } from "zod";

/**
 * Extracts a valid JSON object string from raw model output, checking fenced
 * markdown JSON blocks first, then direct JSON parsing, then the outermost `{...}` slice.
 */
export function extractFirstJsonObject(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;

  const candidates: string[] = [];
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) {
    candidates.push(fenced[1].trim());
  }
  candidates.push(trimmed);

  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    const sliced = trimmed.slice(firstBrace, lastBrace + 1);
    if (sliced !== trimmed) {
      candidates.push(sliced);
    }
  }

  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        return candidate;
      }
    } catch {
      // Try next candidate
    }
  }
  return undefined;
}

/**
 * Parses a JSON object from raw model output and validates it with a Zod schema.
 */
export function parseJsonWithSchema<T>(raw: string, schema: z.ZodType<T>): T | undefined {
  const jsonText = extractFirstJsonObject(raw);
  if (!jsonText) return undefined;
  try {
    const result = schema.safeParse(JSON.parse(jsonText));
    return result.success ? result.data : undefined;
  } catch {
    return undefined;
  }
}
