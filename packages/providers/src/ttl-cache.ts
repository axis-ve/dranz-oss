/** Small in-memory cache with a fixed TTL and optional stale peek. */
export class TtlCache<T> {
  private entry?: { value: T; at: number };
  constructor(private readonly ttlMs: number) {}
  get(): T | undefined { return this.entry && Date.now() - this.entry.at < this.ttlMs ? this.entry.value : undefined; }
  age(): number { return this.entry ? Date.now() - this.entry.at : Infinity; }
  peek(): T | undefined { return this.entry?.value; }
  /** `age` keeps the clock of what is only partly new. */
  set(value: T, age = 0): T { this.entry = { value, at: Date.now() - age }; return value; }
  clear(): void { this.entry = undefined; }
}
