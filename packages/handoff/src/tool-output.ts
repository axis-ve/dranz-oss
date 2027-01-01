import { stripVTControlCharacters } from "node:util";
import { redactSecrets } from "./dlp.js";

export const ERROR_LINE_RE =
  /^(?:[A-Za-z_]*Error|AssertionError|FAIL\b|FATAL\b|panic:|error(?:\s+TS\d+)?(?:\[E\d+\])?:|×\s+|✕\s+|✗\s+|ENOENT\b|EACCES\b|EPERM\b|ECONNREFUSED\b)/i;
export const STACK_FRAME_RE =
  /^(?:at\s+|File\s+"[^"]+",\s+line\s+\d+|Traceback\s+\(most recent call last\):$|Node\.js\s+v\d+|[\s^~|]+$)/i;
export const EXIT_ONLY_RE = /^\[?exit code[:\s]+-?\d+\]?$/i;

export function cleanToolText(text: string, redact: boolean): string {
  const stripped = stripVTControlCharacters(text);
  return redact ? redactSecrets(stripped).text : stripped;
}

export function capLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, Math.max(0, max - 1))}…` : flat;
}

export function parseJsonObject(raw: unknown): Record<string, unknown> | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{")) return undefined;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

export function firstNonEmptyString(...values: unknown[]): string | undefined {
  return values.find((v): v is string => typeof v === "string" && v.trim().length > 0);
}

export function toolNameFromPayload(payload: Record<string, unknown>): string {
  return firstNonEmptyString(payload.name, payload.toolName, payload.tool)?.trim() ?? "";
}

export function toolInputObject(payload: Record<string, unknown>): Record<string, unknown> | undefined {
  return payload.input && typeof payload.input === "object" && !Array.isArray(payload.input)
    ? (payload.input as Record<string, unknown>)
    : undefined;
}

export function isRefusedToolPayload(
  payload: Record<string, unknown>,
  parsed?: Record<string, unknown>,
): boolean {
  return Boolean(payload.denied === true || payload.refusedBy || parsed?.denied === true || parsed?.refusedBy);
}
