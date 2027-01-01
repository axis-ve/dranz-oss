import { remoteHostOf, type PrivacyTier, type ProviderAdapter, type ProviderId, type ProviderModelInfo, type ProviderPrivacyContext, type ProviderStatus } from "@dranz-oss/protocol";
import { TtlCache } from "./ttl-cache.js";

/** What a provider says about itself. One whose check goes wrong is not available, and the others still are. */
async function probed(adapter: ProviderAdapter, opts?: { forceRefresh?: boolean }): Promise<ProviderStatus> {
  try {
    return await adapter.probe(opts);
  } catch (err) {
    const { id, label, capabilities } = adapter;
    return { id, label, available: false, billingKind: capabilities.billingKind, capabilities, models: [], reason: err instanceof Error ? err.message : String(err) };
  }
}

/** The providers an app has set up, and what they last said about themselves. */
export class ProviderRegistry {
  private readonly adapters = new Map<ProviderId, ProviderAdapter>();
  private readonly probeCache = new TtlCache<ProviderStatus[]>(60_000);
  private readonly recheckMs = 2_000;
  private probeInFlight?: Promise<ProviderStatus[]>;

  register(adapter: ProviderAdapter): void {
    this.adapters.set(adapter.id, adapter);
    this.probeCache.clear();
    this.probeInFlight = undefined;
  }

  unregister(id: ProviderId): boolean {
    const removed = this.adapters.delete(id);
    if (removed) {
      this.probeCache.clear();
      this.probeInFlight = undefined;
    }
    return removed;
  }

  get(id: ProviderId): ProviderAdapter | undefined {
    return this.adapters.get(id);
  }

  require(id: ProviderId): ProviderAdapter {
    const adapter = this.adapters.get(id);
    if (!adapter) {
      throw new Error(`Provider adapter not registered: ${id}`);
    }
    return adapter;
  }

  list(): ProviderAdapter[] {
    return Array.from(this.adapters.values());
  }

  /** What the last check said, however old. Never waits for a provider. */
  lastStatus(id: ProviderId): ProviderStatus | undefined {
    return this.probeCache.peek()?.find((s) => s.id === id);
  }

  /** Privacy context for a provider, combining live probe metadata with adapter properties so cold caches fail closed. */
  privacyContextFor(id: ProviderId, model?: string): ProviderPrivacyContext {
    const adapter = this.adapters.get(id) as
      | (ProviderAdapter & { endpoint?: string; isCustomEndpoint?: boolean; privacyTier?: PrivacyTier })
      | undefined;
    const status = this.lastStatus(id);
    const endpoint = status?.endpoint ?? adapter?.endpoint;
    const isCustomEndpoint = status?.isCustomEndpoint ?? adapter?.isCustomEndpoint;
    const privacyTier = status?.privacyTier ?? adapter?.privacyTier;
    const zeroNetwork = status?.capabilities?.zeroNetwork ?? adapter?.capabilities.zeroNetwork;
    const remoteHost = remoteHostOf(id, status?.models, model);
    return {
      ...(zeroNetwork !== undefined ? { localOnly: zeroNetwork } : {}),
      ...(endpoint ? { endpoint } : {}),
      ...(isCustomEndpoint !== undefined ? { isCustomEndpoint } : {}),
      ...(privacyTier ? { privacyTier } : {}),
      ...(remoteHost ? { remoteHost } : {}),
    };
  }

  /** One provider's status, without waiting for the others. */
  async status(id: ProviderId): Promise<ProviderStatus | undefined> {
    const adapter = this.adapters.get(id);
    const fresh = this.probeCache.get()?.find((s) => s.id === id);
    return fresh && !fresh.modelsError ? fresh : adapter && probed(adapter);
  }

  async probeAll(opts: { forceRefresh?: boolean } = {}): Promise<ProviderStatus[]> {
    const known = opts.forceRefresh ? undefined : this.probeCache.get();
    const age = known ? this.probeCache.age() : 0;
    // "Not running" is what people fix next, so that answer is asked again. The good ones are kept.
    const good = (id: ProviderId) => known?.find((s) => s.id === id && s.available && !s.modelsError);
    if (known && (age < this.recheckMs || this.list().every((a) => good(a.id)))) return known;
    if (this.probeInFlight) {
      return this.probeInFlight;
    }
    const started = Date.now();
    const run = Promise.all(this.list().map((a) => good(a.id) ?? probed(a, opts)))
      .then((statuses) => {
        if (this.probeInFlight === run) {
          this.probeCache.set(statuses, known?.some((s) => good(s.id)) ? age + Date.now() - started : 0);
        }
        return statuses;
      })
      .finally(() => {
        if (this.probeInFlight === run) {
          this.probeInFlight = undefined;
        }
      });
    this.probeInFlight = run;
    return run;
  }
}

/** The live row for a model name, which may be an alias or the exact model behind one. */
export function findModel(status: ProviderStatus | undefined, model: string): ProviderModelInfo | undefined {
  return status?.models.find((m) => m.id === model) ?? status?.models.find((m) => m.resolvesTo === model);
}
