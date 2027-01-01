import type { DatabaseSync } from "node:sqlite";
import { isLoopbackUrl, isOfficialVeniceEndpoint, type MemoryRecord, type MemoryScope, type PrivacyTier } from "@dranz-oss/protocol";
import { IN_USE, SELECT_MEMORY, toMemory, visibleTo, type Row } from "./rows.js";

/** Turns text into dense vectors for hybrid semantic recall. */
export interface EmbeddingProvider {
  readonly model: string;
  readonly zeroNetwork?: boolean;
  /** The server's address. Without one, a thread kept to Venice and this computer does not use it. */
  readonly endpoint?: string;
  embed(texts: string[]): Promise<number[][]>;
}

export interface OpenAiEmbeddingOptions {
  baseUrl: string;
  apiKey?: string;
  model: string;
  headers?: Record<string, string>;
  fetchImpl?: typeof fetch;
}

export interface OllamaEmbeddingOptions {
  endpoint?: string;
  model: string;
  fetchImpl?: typeof fetch;
}

/** Whether text under a privacy setting may go to this embedding server. */
export function mayEmbed(provider: EmbeddingProvider, tier: PrivacyTier | undefined): boolean {
  const isActuallyLocal = Boolean(provider.zeroNetwork) && (!provider.endpoint || isLoopbackUrl(provider.endpoint));
  if (isActuallyLocal || tier === undefined || tier === "team_subscriptions") return true;
  return tier === "venice_plus_local" && isOfficialVeniceEndpoint(provider.endpoint);
}

function l2Normalize(vec: readonly number[]): Float32Array {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) sumSq += vec[i]! * vec[i]!;
  const inv = sumSq > 0 ? 1 / Math.sqrt(sumSq) : 0;
  return Float32Array.from(vec, (v) => v * inv);
}

/** L2-normalizes a vector and packs it into a compact little-endian Float32 byte buffer. */
export function packFloat32(vec: number[]): Uint8Array {
  const normalized = l2Normalize(vec);
  const bytes = new Uint8Array(normalized.length * 4);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < normalized.length; i++) view.setFloat32(i * 4, normalized[i]!, true);
  return bytes;
}

/** Unpacks a packed Float32 buffer back into a `Float32Array`. */
export function unpackFloat32(buf: Uint8Array): Float32Array {
  if (buf.byteLength % 4 !== 0) throw new Error("Invalid Float32 embedding buffer.");
  const count = buf.byteLength / 4;
  const out = new Float32Array(count);
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  for (let i = 0; i < count; i++) out[i] = view.getFloat32(i * 4, true);
  return out;
}

/** Dot product of two L2-normalized vectors (equal to cosine similarity). */
export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  const len = Math.min(a.length, b.length);
  let sum = 0;
  for (let i = 0; i < len; i++) sum += a[i]! * b[i]!;
  return sum;
}

/** Stores or replaces the normalized Float32 vector for one memory. */
export function saveMemoryEmbedding(
  db: DatabaseSync, memoryId: string, model: string, vector: number[], updatedAt = new Date().toISOString(),
): void {
  if (vector.length === 0) throw new Error("Embedding vector must not be empty.");
  db.prepare(
    `INSERT INTO memory_embeddings (memory_id, model, dims, vector, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(memory_id) DO UPDATE SET model = excluded.model, dims = excluded.dims, vector = excluded.vector, updated_at = excluded.updated_at`,
  ).run(memoryId, model, vector.length, packFloat32(vector), updatedAt);
}

/** Notes in use that this model has not read yet: all of them when search by meaning was just switched on, or its model changed. */
export function memoriesWithoutEmbedding(db: DatabaseSync, model: string, nowIso = new Date().toISOString()): MemoryRecord[] {
  return (db
    .prepare(`${SELECT_MEMORY} FROM memory_nodes n LEFT JOIN memory_embeddings e ON e.memory_id = n.id AND e.model = ? WHERE e.memory_id IS NULL AND ${IN_USE} ORDER BY n.seq DESC`)
    .all(model, nowIso) as Row[]).map(toMemory);
}

/** Scans stored embeddings for visible memories, returning the highest cosine matches. Vectors of two models never compare, even at one length. */
export function searchByEmbedding(
  db: DatabaseSync,
  queryVector: number[],
  opts: { model?: string; projectId?: string; scope?: MemoryScope; includeHistory?: boolean; nowIso: string; limit?: number; minSimilarity?: number; /** Only notes at least halfway from the average note to the closest one. */ standOut?: boolean },
): Array<{ id: string; similarity: number }> {
  if (queryVector.length === 0) return [];
  const q = l2Normalize(queryVector);
  if (!q.some(Boolean)) return [];

  const visible = visibleTo(opts.projectId, opts.scope);
  const inUse = opts.includeHistory ? { sql: "n.status != 'quarantined'", params: [] } : { sql: IN_USE, params: [opts.nowIso] };
  const rows = db
    .prepare(`SELECT e.memory_id AS id, e.vector AS vector FROM memory_embeddings e JOIN memory_nodes n ON n.id = e.memory_id WHERE e.dims = ? AND (? IS NULL OR e.model = ?) AND ${inUse.sql} AND ${visible.sql}`)
    .all(queryVector.length, opts.model ?? null, opts.model ?? null, ...inUse.params, ...visible.params) as Array<{ id: string; vector: Uint8Array }>;

  const minSim = opts.minSimilarity ?? 0.15;
  let total = 0;
  const scored: Array<{ id: string; similarity: number }> = [];
  for (const row of rows) {
    const similarity = cosineSimilarity(q, unpackFloat32(row.vector instanceof Uint8Array ? row.vector : new Uint8Array(row.vector)));
    total += similarity;
    if (similarity > minSim) scored.push({ id: row.id, similarity });
  }
  scored.sort((a, b) => b.similarity - a.similarity);
  const floor = opts.standOut && scored.length > 0 ? (total / rows.length + scored[0]!.similarity) / 2 : -1;
  return scored.filter((s) => s.similarity >= floor).slice(0, Math.min(100, Math.max(1, opts.limit ?? 30)));
}

const EMBED_TIMEOUT_MS = 15_000;

function createHttpEmbeddingProvider(opts: {
  endpoint: string; model: string; headers?: Record<string, string>; fetchImpl?: typeof fetch;
  errorLabel: string; parse: (json: unknown) => number[][];
}): EmbeddingProvider {
  const runFetch = opts.fetchImpl ?? fetch;
  const zeroNetwork = isLoopbackUrl(opts.endpoint);
  return {
    model: opts.model,
    zeroNetwork,
    endpoint: opts.endpoint,
    async embed(texts: string[]): Promise<number[][]> {
      if (texts.length === 0) return [];
      const res = await runFetch(opts.endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...opts.headers },
        body: JSON.stringify({ model: opts.model, input: texts }),
        // A stuck server must not hold a message back. Recall then goes by words alone.
        signal: AbortSignal.timeout(EMBED_TIMEOUT_MS),
        ...(zeroNetwork ? { redirect: "error" as const } : {}),
      });
      if (!res.ok) throw new Error(`${opts.errorLabel} (${res.status}): ${await res.text()}`);
      return opts.parse(await res.json());
    },
  };
}

/** Creates an `EmbeddingProvider` backed by any OpenAI-compatible `/embeddings` HTTP endpoint. */
export function createOpenAiEmbeddingProvider(opts: OpenAiEmbeddingOptions): EmbeddingProvider {
  return createHttpEmbeddingProvider({
    endpoint: `${opts.baseUrl.replace(/\/+$/, "")}/embeddings`,
    model: opts.model,
    headers: { ...opts.headers, ...(opts.apiKey ? { Authorization: `Bearer ${opts.apiKey}` } : {}) },
    fetchImpl: opts.fetchImpl,
    errorLabel: "Embedding request failed",
    parse: (json) => [...((json as { data?: Array<{ index: number; embedding: number[] }> }).data ?? [])].sort((a, b) => a.index - b.index).map((item) => item.embedding),
  });
}

/** Creates an `EmbeddingProvider` backed by a local Ollama `/api/embed` endpoint. */
export function createOllamaEmbeddingProvider(opts: OllamaEmbeddingOptions): EmbeddingProvider {
  return createHttpEmbeddingProvider({
    endpoint: `${(opts.endpoint ?? "http://127.0.0.1:11434").replace(/\/+$/, "")}/api/embed`,
    model: opts.model,
    fetchImpl: opts.fetchImpl,
    errorLabel: "Ollama embed request failed",
    parse: (json) => (json as { embeddings?: number[][] }).embeddings ?? [],
  });
}
