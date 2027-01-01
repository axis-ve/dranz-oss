import { isSecretName, redactSecrets } from "@dranz-oss/handoff/context";
import { stepTarget } from "@dranz-oss/protocol";

const MAX_DETAIL_CHARS = 200;
const MAX_TEXT_CHARS = 4_000;
const MAX_INPUT_CHARS = 32_000;

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** The value without secrets, also when only the field's name shows that it is one. */
function clean(value: unknown, key = ""): unknown {
  if (typeof value === "string") {
    if (value && isSecretName(key)) return "[REDACTED:secret-field]";
    return clip(redactSecrets(value).text, MAX_TEXT_CHARS);
  }
  if (Array.isArray(value)) return value.map((v) => clean(v, key));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clean(v, k)]));
  return value;
}

/** What a tool was given, fit to keep: one line that says it, and the input with secrets removed and long text cut. */
export function recordToolInput(input: unknown, folder?: string): { detail?: string; input?: unknown } {
  const cleaned = clean(input);
  const detail = clip(stepTarget(cleaned, folder) ?? "", MAX_DETAIL_CHARS);
  const size = JSON.stringify(cleaned)?.length ?? 0;
  return { ...(detail ? { detail } : {}), ...(size > 2 && size <= MAX_INPUT_CHARS ? { input: cleaned } : {}) };
}
