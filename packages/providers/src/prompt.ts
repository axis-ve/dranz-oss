import { isSecretName, redactSecrets, renderTurns } from "@dranz-oss/handoff/context";
import type {
  ExecutionLocationMeta,
  ProviderAdapter,
  ProviderCapabilities,
  ProviderTurnCallbacks,
  ProviderTurnRequest,
  ProviderTurnResult,
} from "@dranz-oss/protocol";

/** Cloud models receive redacted prompts and tool outputs; local-only (`zeroNetwork`) models do not. */
export function shouldRedactForCloud(capabilities: Pick<ProviderCapabilities, "zeroNetwork">): boolean {
  return !capabilities.zeroNetwork;
}

/** Redacts secrets from the text fields of a turn request before it leaves this computer. */
export function scrubTurnRequestForCloud(req: ProviderTurnRequest, redact = true): ProviderTurnRequest {
  if (!redact) return req;
  const scrub = (text: string) => redactSecrets(text).text;
  return {
    ...req,
    prompt: scrub(req.prompt),
    ...(req.systemPrompt !== undefined ? { systemPrompt: scrub(req.systemPrompt) } : {}),
    ...(req.turnContext !== undefined ? { turnContext: scrub(req.turnContext) } : {}),
    ...(req.history ? { history: req.history.map((turn) => ({ ...turn, content: scrub(turn.content) })) } : {}),
  };
}

const JSON_SECRET_PLACEHOLDER =
  /^(?:\[REDACTED:[\w-]+\]|\$\{?[A-Za-z_]\w*\}?|%\w+%|<[^<>\s]+>|[*.•]+|(?:your|my|example|sample|dummy|changeme|replace|redacted|hidden|none|null|undefined|true|false|string|number|integer|boolean|object|array)(?:[-_\s]+(?:your|my|example|sample|dummy|changeme|replace|redacted|hidden|key|secret|token|password|here|value))*)$/i;

const HIDDEN_FIELD = "[REDACTED:secret-field]";

interface JsonVisitor {
  open: (offset: number, list: boolean) => void;
  close: () => void;
  property?: (name: string, offset: number, length: number) => void;
  value: (value: unknown, offset: number, length: number) => void;
}

const JSON_WORD = /[^\s,\]}]+/y;

function endOfJsonString(json: string, start: number): number {
  for (let end = json.indexOf('"', start + 1); ; end = json.indexOf('"', end + 1)) {
    let slashes = 0;
    while (json[end - 1 - slashes] === "\\") slashes++;
    if (slashes % 2 === 0) return end + 1;
  }
}

/**
 * Says where everything stands in a text that `JSON.parse` has accepted, which keeps no positions itself. Our own, because
 * `jsonc-parser` looks up its files while it runs and so breaks every app that packs its server into one file.
 */
function walkJson(json: string, visitor: JsonVisitor): void {
  const lists: boolean[] = [];
  let atName = false;
  for (let i = 0; i < json.length; ) {
    const char = json[i]!;
    if (char === "{" || char === "[") {
      lists.push(char === "[");
      atName = char === "{";
      visitor.open(i++, char === "[");
    } else if (char === "}" || char === "]") {
      lists.pop();
      visitor.close();
      i++;
    } else if (char === ",") {
      atName = !lists.at(-1);
      i++;
    } else if (/[\s:]/.test(char)) {
      i++;
    } else {
      let end = i;
      if (char === '"') end = endOfJsonString(json, i);
      else {
        JSON_WORD.lastIndex = i;
        end = i + JSON_WORD.exec(json)![0].length;
      }
      const value: unknown = JSON.parse(json.slice(i, end));
      if (atName) visitor.property?.(value as string, i, end - i);
      else visitor.value(value, i, end - i);
      atName = false;
      i = end;
    }
  }
}

function scrubJsonString(value: string, secretField: boolean): string {
  if (secretField) {
    // The whole value, or a secret found in the middle would leave its start and end.
    if (value.trim().length > 0 && !JSON_SECRET_PLACEHOLDER.test(value.trim())) return HIDDEN_FIELD;
  } else {
    // A file or a tool's own answer inside the answer, such as the `content` of a JSON file.
    const nested = scrubJson(value);
    if (nested !== undefined) return nested;
  }
  return redactSecrets(value).text;
}

/**
 * Objects in which one field says that another is private, by where they start: `{"name":"DB_PASSWORD","value":"…"}`, and a
 * Kubernetes Secret, where everything under `data` is.
 */
function privateByItsNeighbor(json: string): Map<number, RegExp> {
  const found = new Map<number, RegExp>();
  if (!/"(?:value|default|kind)"/i.test(json)) return found;
  const open: number[] = [];
  let key = "";
  walkJson(json, {
    open: (offset, list) => { open.push(list ? -1 : offset); },
    close: () => { open.pop(); },
    property: (name) => { key = name; },
    value: (value) => {
      if (typeof value !== "string") return;
      if (/^(?:name|key|variable)$/i.test(key) && isSecretName(value)) found.set(open.at(-1)!, /^(?:value|default)$/i);
      else if (key === "kind" && value === "Secret") found.set(open.at(-1)!, /^(?:data|stringData)$/);
    },
  });
  return found;
}

/**
 * Takes the secrets out of a JSON text and leaves every other character as it is, so a file keeps its lines and a model
 * can still quote from it. Returns nothing when the text is not a JSON object or list.
 */
function scrubJson(json: string): string | undefined {
  if (!/^\s*[{[]/.test(json)) return undefined;
  const outer = [false];
  const neighbors: Array<RegExp | undefined> = [];
  let privateFields = new Map<number, RegExp>();
  let key = "", out = "", copied = 0;
  const secretField = () => outer.at(-1)! || (key !== "" && (isSecretName(key) || Boolean(neighbors.at(-1)?.test(key))));
  const put = (value: unknown, safe: unknown, offset: number, length: number) => {
    if (safe === value) return;
    out += json.slice(copied, offset) + JSON.stringify(safe);
    copied = offset + length;
  };
  const enter = (offset: number) => { outer.push(secretField()); neighbors.push(privateFields.get(offset)); key = ""; };
  const leave = () => { outer.pop(); neighbors.pop(); key = ""; };
  try {
    JSON.parse(json);
    privateFields = privateByItsNeighbor(json);
    walkJson(json, {
      open: enter, close: leave,
      property: (name, offset, length) => { put(name, redactSecrets(name).text, offset, length); key = name; },
      value: (value, offset, length) =>
        put(value, typeof value === "string" ? scrubJsonString(value, secretField()) : value !== null && secretField() ? HIDDEN_FIELD : value, offset, length),
    });
  } catch {
    return undefined;
  }
  return out + json.slice(copied);
}

/**
 * Redacts secrets from a tool's output before sending it to a cloud model. In JSON the values are looked at one by one,
 * so line breaks and quotes in them are read as what they are and the output stays valid.
 */
export function redactToolOutputForCloud(output: string): string {
  if (!output) return output;
  return scrubJson(output) ?? redactSecrets(output).text;
}

/** One turn as a single text, for agents that take a prompt instead of a list of messages. */
export function composePrompt(req: ProviderTurnRequest, opts: { withSystemPrompt?: boolean } = {}): string {
  return [
    ...(opts.withSystemPrompt && req.systemPrompt ? [req.systemPrompt] : []),
    ...(req.history?.length
      ? [`${req.sessionId ? "This happened in the conversation since your last reply" : "The conversation so far"}:\n${renderTurns(req.history)}`]
      : []),
    ...(req.turnContext ? [req.turnContext] : []),
    req.prompt,
  ].join("\n\n");
}

/** One turn as chat messages. `user` turns the user's text into what the server expects, for example with images. */
export function chatMessages(req: ProviderTurnRequest, user: (text: string) => Record<string, unknown>): Array<Record<string, unknown>> {
  return [
    ...(req.systemPrompt ? [{ role: "system", content: req.systemPrompt }] : []),
    ...(req.history ?? []).map((t) => ({ role: t.role === "user" ? "user" : "assistant", content: t.content })),
    { role: "user", ...user(req.turnContext ? `${req.turnContext}\n\n${req.prompt}` : req.prompt) },
  ];
}

/** Fills missing execution-location fields from a fallback metadata object. */
export function mergeLocation(part: Partial<ExecutionLocationMeta>, fallback: ExecutionLocationMeta): ExecutionLocationMeta {
  const endpointHost = part.endpointHost ?? fallback.endpointHost;
  return {
    executionLocation: part.executionLocation ?? fallback.executionLocation,
    providerLabel: part.providerLabel ?? fallback.providerLabel,
    ...(endpointHost ? { endpointHost } : {}),
  };
}

/**
 * Runs one tool-free turn on `adapter`, redacting secrets when the model leaves this computer. Codex and the ACP agents
 * can't switch their own tools off, so whatever they ask for is refused, whatever mode the thread is in.
 */
export function runToollessTurn(
  adapter: ProviderAdapter,
  req: Omit<ProviderTurnRequest, "enableTools">,
  callbacks?: ProviderTurnCallbacks,
): Promise<ProviderTurnResult> {
  return adapter.runTurn(
    scrubTurnRequestForCloud(
      { temperature: 0.2, ...req, enableTools: false, permissionMode: "ask", mcpServers: [] },
      shouldRedactForCloud(adapter.capabilities),
    ),
    { ...callbacks, onPermissionRequest: async () => ({ approved: false, refusedBy: "rules", reason: "Only text is wanted here." }) },
  );
}
