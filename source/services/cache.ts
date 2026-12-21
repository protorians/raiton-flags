export interface CacheOptions {
  enabled: boolean
  ttlSeconds: number
  maxEntries: number
  now?: () => number
}

interface CacheEntry<V> {
  value: V
  expiresAt: number
  sequence: number
}

/**
 * Bounded TTL cache with deterministic clock injection. Eviction removes the
 * oldest inserted entry when the size limit is reached.
 */
export class EvaluationCache<V> {
  private readonly entries = new Map<string, CacheEntry<V>>()
  private sequence = 0

  constructor(private readonly options: CacheOptions) {}

  private get ttlMs(): number {
    return Math.max(0, this.options.ttlSeconds) * 1_000
  }

  private get now(): number {
    return (this.options.now ?? (() => Date.now()))()
  }

  get enabled(): boolean {
    return this.options.enabled
  }

  get maxEntries(): number {
    return this.options.maxEntries
  }

  get ttlSeconds(): number {
    return this.options.ttlSeconds
  }

  get size(): number {
    this.purgeExpired()
    return this.entries.size
  }

  get(key: string): V | undefined {
    if (!this.options.enabled) return undefined
    const entry = this.entries.get(key)
    if (!entry) return undefined
    if (entry.expiresAt <= this.now) {
      this.entries.delete(key)
      return undefined
    }
    return entry.value
  }

  /** Read an entry even if its TTL expired, used when the adapter is down. */
  peek(key: string): V | undefined {
    return this.entries.get(key)?.value
  }

  set(key: string, value: V): void {
    if (!this.options.enabled || this.options.maxEntries <= 0) return
    this.purgeExpired()
    if (this.entries.has(key)) this.entries.delete(key)
    while (this.entries.size >= this.options.maxEntries) {
      const oldestKey = this.entries.keys().next().value as string | undefined
      if (oldestKey === undefined) break
      this.entries.delete(oldestKey)
    }
    this.entries.set(key, {
      value,
      expiresAt: this.now + this.ttlMs,
      sequence: ++this.sequence,
    })
  }

  delete(key: string): boolean {
    return this.entries.delete(key)
  }

  deleteByFlag(flagKey: string): number {
    let removed = 0
    for (const key of [...this.entries.keys()]) {
      const parts = key.split("|")
      if (parts[1] === flagKey) {
        this.entries.delete(key)
        removed++
      }
    }
    return removed
  }

  clear(): void {
    this.entries.clear()
  }

  private purgeExpired(): void {
    const now = this.now
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt <= now) this.entries.delete(key)
    }
  }
}
