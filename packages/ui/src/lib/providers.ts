import type { ExecutionLocationMeta, ProviderId, ProviderStatus } from "@dranz-oss/protocol";

const LOOPBACK_IPV4_RE =
  /^127\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;

/** Parses the hostname from an HTTP(S) endpoint URL, if valid. */
export function endpointHostname(endpoint?: string): string | undefined {
  if (!endpoint) return undefined;
  try {
    const url = new URL(endpoint);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    return url.hostname.toLowerCase();
  } catch {
    return undefined;
  }
}

/** True only when an HTTPS endpoint points at Venice's own API host (`api.venice.ai` or `*.venice.ai`). */
export function isOfficialVeniceEndpoint(endpoint?: string): boolean {
  if (!endpoint) return false;
  try {
    const url = new URL(endpoint);
    if (url.protocol !== "https:") return false;
    const host = url.hostname.toLowerCase();
    return host === "api.venice.ai" || host === "venice.ai" || host.endsWith(".venice.ai");
  } catch {
    return false;
  }
}

function isLoopbackHost(host?: string): boolean {
  if (!host) return false;
  const bare = host.replace(/^\[|\]$/g, "").toLowerCase();
  return bare === "localhost" || bare === "::1" || LOOPBACK_IPV4_RE.test(bare);
}

/**
 * True ONLY for genuine Venice (`provider === "venice"` backed by Venice itself, never a custom
 * OpenAI-compatible server riding in the `venice` slot).
 */
export function isGenuineVenice(info: {
  id: ProviderId;
  label?: string;
  endpoint?: string;
  isCustomEndpoint?: boolean;
}): boolean {
  if (info.id !== "venice") return false;
  if (info.isCustomEndpoint) return false;
  if (info.label && info.label.trim().toLowerCase() !== "venice") return false;
  if (info.endpoint && !isOfficialVeniceEndpoint(info.endpoint)) {
    return false;
  }
  return true;
}

/** True when someone else's server answers in this provider's place, whether or not the caller said so. */
export function isCustomServer(info: Parameters<typeof isGenuineVenice>[0]): boolean {
  return Boolean(info.isCustomEndpoint) || (info.id === "venice" && !isGenuineVenice(info));
}

/** True when this provider runs locally without network access. */
export function isLocalProvider(status: Pick<ProviderStatus, "billingKind" | "capabilities" | "endpoint">): boolean {
  if (status.capabilities?.zeroNetwork === false) return false;
  if (status.endpoint && !isLoopbackHost(endpointHostname(status.endpoint))) return false;
  return status.capabilities?.zeroNetwork === true || status.billingKind === "local_free";
}

const SHORT_LABELS: Partial<Record<ProviderId, string>> = {
  venice: "Venice",
  claude: "Claude",
  codex: "Codex",
  agy: "Antigravity",
  grok: "Grok Build",
  ollama: "Ollama",
  lmstudio: "LM Studio",
};

/** A provider's name, short enough for a row. */
export function providerShortLabel(provider: ProviderId): string {
  return SHORT_LABELS[provider] ?? String(provider);
}

const TAKEN_LABELS = /\b(?:venice|ollama|lm\s*studio)\b/i;
const CLAIMS_LOCAL = /\b(?:this\s+computer|local)\b/i;
const INVISIBLE_CHARS = /[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0\uFFF9-\uFFFB\u{E0000}-\u{E01EF}]/gu;

/**
 * Honest display name for a `ProviderStatus`.
 * Custom OpenAI-compatible servers show their own configured name or hostname — never "Venice" or misleading local labels.
 */
export function providerDisplayName(
  status: Pick<ProviderStatus, "id" | "label" | "endpoint" | "isCustomEndpoint" | "isCustomAcp">,
): string {
  if (isCustomServer(status)) {
    const cleaned = status.label?.replace(INVISIBLE_CHARS, "").trim();
    const here = isLoopbackHost(endpointHostname(status.endpoint));
    if (cleaned && !TAKEN_LABELS.test(cleaned) && (here || !CLAIMS_LOCAL.test(cleaned))) return cleaned;
    return endpointHostname(status.endpoint) ?? "Custom server";
  }
  if (status.isCustomAcp) {
    return status.label?.trim() || providerShortLabel(status.id);
  }
  const builtIn = providerShortLabel(status.id);
  return builtIn === String(status.id) ? (status.label?.trim() || builtIn) : builtIn;
}

export type RouteKind = "local" | "private" | "external";

const LOCAL_PROVIDERS = new Set<ProviderId>(["ollama", "lmstudio"]);

/** Where a request to this provider is handled. Say it in words, never with a status colour. */
export function routeKindForProvider(
  provider: ProviderId,
  status?: Pick<ProviderStatus, "id" | "label" | "endpoint" | "isCustomEndpoint" | "billingKind" | "capabilities">,
): RouteKind {
  if (status) {
    if (isLocalProvider(status)) return "local";
    if (isGenuineVenice(status)) return "private";
    if (status.isCustomEndpoint || provider === "venice" || status.capabilities?.zeroNetwork === false) return "external";
  }
  return LOCAL_PROVIDERS.has(provider) ? "local" : provider === "venice" ? "private" : "external";
}

const ROUTE_TRUTH: Partial<Record<ProviderId, string>> = {
  ollama: "On this computer",
  lmstudio: "On this computer",
  venice: "Venice · private",
  claude: "Claude subscription · external",
  codex: "Codex subscription · external",
  agy: "Antigravity subscription · external",
  grok: "Grok subscription · external",
};

/** The same in words a person can read, with who pays. Never puts Venice's privacy label on a custom server. */
export function routeTruthLabel(
  provider: ProviderId,
  status?: Pick<ProviderStatus, "id" | "label" | "endpoint" | "isCustomEndpoint" | "isCustomAcp" | "billingKind" | "capabilities">,
): string {
  if (status && isCustomServer({ ...status, id: provider })) {
    const name = providerDisplayName(status);
    if (isLocalProvider(status)) return `On this computer · ${name}`;
    const host = endpointHostname(status.endpoint);
    return host && host !== name.toLowerCase() ? `${name} (${host}) · external` : `${name} · external`;
  }
  if (ROUTE_TRUTH[provider]) return ROUTE_TRUTH[provider]!;
  const name = status ? providerDisplayName(status) : providerShortLabel(provider);
  if (status && isLocalProvider(status)) return `On this computer · ${name}`;
  return status?.isCustomAcp ? `${name} · ACP agent` : `${name} · external`;
}

/** Who is behind an address everyone reaches the same way. Any other address is shown as it is. */
const COMPANIES: Record<string, string> = { "api.anthropic.com": "Anthropic", "api.openai.com": "OpenAI", "generativelanguage.googleapis.com": "Google", "api.x.ai": "xAI" };

/** Short, always-visible badge text for where a turn or tool step ran. */
export function executionLocationLabel(meta: ExecutionLocationMeta): string {
  if (meta.executionLocation === "local") {
    return `On this computer · ${meta.providerLabel}`;
  }
  if (meta.executionLocation === "venice") {
    return "Sent to Venice";
  }
  const target = (meta.endpointHost && COMPANIES[meta.endpointHost]) || meta.endpointHost || meta.providerLabel;
  return `Sent to ${target}`;
}
