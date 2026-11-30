/** Disposable LRU storage. Oversized values remain usable without being retained. */
export class WeightedCache<T> {
  private readonly entries = new Map<string, { value: T; cost: number }>();
  private cost = 0;
  constructor(
    private readonly maximum: number,
    private readonly maximumEntries = Number.POSITIVE_INFINITY,
  ) {}
  get(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }
  set(key: string, value: T, cost: number): boolean {
    if (!Number.isSafeInteger(cost) || cost < 1 || cost > this.maximum || this.maximumEntries < 1) return false;
    this.delete(key);
    this.reserve(cost, 1);
    this.entries.set(key, { value, cost });
    this.cost += cost;
    return true;
  }
  private delete(key: string): void {
    const old = this.entries.get(key);
    if (!old) return;
    this.cost -= old.cost;
    this.entries.delete(key);
  }
  /** Reserve a complete batch before replacing entries or evicting older values. */
  setBatch(batch: ReadonlyMap<string, { value: T; cost: number }>): boolean {
    let cost = 0;
    for (const entry of batch.values()) {
      if (!Number.isSafeInteger(entry.cost) || entry.cost < 1) return false;
      cost += entry.cost;
    }
    if (cost > this.maximum || batch.size > this.maximumEntries) return false;
    for (const key of batch.keys()) this.delete(key);
    this.reserve(cost, batch.size);
    for (const [key, entry] of batch) this.entries.set(key, entry);
    this.cost += cost;
    return true;
  }
  private reserve(cost: number, count: number): void {
    while (this.cost + cost > this.maximum || this.entries.size + count > this.maximumEntries) {
      const first = this.entries.entries().next().value;
      if (!first) break;
      this.delete(first[0]);
    }
  }
  retain(keys: ReadonlySet<string>): void {
    for (const key of this.entries.keys()) if (!keys.has(key)) this.delete(key);
  }
  clear(): void {
    this.entries.clear();
    this.cost = 0;
  }
}
