import {
  CAPABILITIES,
  type Assignment,
  type Audit,
  type BaseRecord,
  type CapabilityId,
  type Exposure,
  type Experiment,
  type Flag,
  type FlagsAdapter,
  type FlagsCollections,
  type KillSwitch,
  type Repository,
  type RepositoryQuery,
  type Rollout,
  type Segment,
  type TargetingRule,
  type Variant,
} from "../types.ts"
import {FLAGS_ERRORS, FlagsError} from "../errors.ts"

type Data<T extends BaseRecord> = Omit<T, "id" | "createdAt" | "updatedAt"> & Partial<Pick<T, "id" | "createdAt" | "updatedAt">>

function clone<T>(value: T): T {
  if (typeof structuredClone === "function") return structuredClone(value)
  return JSON.parse(JSON.stringify(value))
}

function matches<T extends BaseRecord>(record: T, where?: Partial<T>): boolean {
  if (!where) return true
  for (const [key, expected] of Object.entries(where)) {
    if (expected === undefined) continue
    const actual = (record as any)[key]
    if (expected && typeof expected === "object") {
      if (JSON.stringify(actual) !== JSON.stringify(expected)) return false
    } else if (actual !== expected) {
      return false
    }
  }
  return true
}

function compareRecords<T extends BaseRecord>(left: T, right: T, orderBy?: string): number {
  if (!orderBy) return 0
  const a = (left as any)[orderBy]
  const b = (right as any)[orderBy]
  if (a === b) return 0
  return a > b ? 1 : -1
}

/** Dependency-free repository implementing the ORM-agnostic contract. */
export class MemoryRepository<T extends BaseRecord> implements Repository<T> {
  private readonly records = new Map<string, T>()

  constructor(private readonly now: () => number = () => Date.now()) {}

  async findById(id: string): Promise<T | null> {
    const record = this.records.get(id)
    return record ? clone(record) : null
  }

  async findOne(where: Partial<T>): Promise<T | null> {
    for (const record of this.records.values()) {
      if (matches(record, where)) return clone(record)
    }
    return null
  }

  async findMany(where?: Partial<T>, query: RepositoryQuery = {}): Promise<T[]> {
    let items = [...this.records.values()].filter(record => matches(record, where))
    if (query.orderBy) {
      const direction = query.order === "desc" ? -1 : 1
      items = items.sort((left, right) => direction * compareRecords(left, right, query.orderBy!))
    }
    const offset = Math.max(0, query.offset ?? 0)
    const limit = query.limit === undefined ? items.length : Math.max(0, query.limit)
    return items.slice(offset, offset + limit).map(clone)
  }

  async count(where?: Partial<T>): Promise<number> {
    return [...this.records.values()].filter(record => matches(record, where)).length
  }

  async create(data: Data<T>): Promise<T> {
    const timestamp = new Date(this.now()).toISOString()
    const record = {
      ...clone(data),
      id: data.id ?? crypto.randomUUID(),
      createdAt: data.createdAt ?? timestamp,
      updatedAt: data.updatedAt ?? timestamp,
    } as T
    this.records.set(record.id, record)
    return clone(record)
  }

  async update(id: string, patch: Partial<T>): Promise<T | null> {
    const current = this.records.get(id)
    if (!current) return null
    const next = {
      ...current,
      ...clone(patch),
      id,
      createdAt: current.createdAt,
      updatedAt: new Date(this.now()).toISOString(),
    } as T
    this.records.set(id, next)
    return clone(next)
  }

  async delete(id: string): Promise<boolean> {
    return this.records.delete(id)
  }

  async clear(): Promise<void> {
    this.records.clear()
  }

  snapshot(): Map<string, T> {
    return new Map([...this.records].map(([id, record]) => [id, clone(record)]))
  }

  restore(snapshot: Map<string, T>): void {
    this.records.clear()
    for (const [id, record] of snapshot) this.records.set(id, clone(record))
  }
}

export interface MemoryFlagsAdapterOptions {
  now?: () => number
  capabilities?: readonly CapabilityId[]
  version?: string
}

/**
 * In-memory adapter for tests, demos and agent evaluations. All collections
 * share the same transaction snapshot so a failure rolls every write back.
 */
export class MemoryFlagsAdapter implements FlagsAdapter {
  readonly name = "memory"
  readonly version: string
  readonly capabilities: readonly string[]
  readonly collections: FlagsCollections

  private readonly repositories: Array<MemoryRepository<any>>
  private queue: Promise<unknown> = Promise.resolve()

  constructor(options: MemoryFlagsAdapterOptions = {}) {
    const now = options.now ?? (() => Date.now())
    this.version = options.version ?? "0.1.0-beta.2"
    this.capabilities = [...(options.capabilities ?? CAPABILITIES)]
    this.collections = {
      flags: new MemoryRepository<Flag>(now),
      variants: new MemoryRepository<Variant>(now),
      rules: new MemoryRepository<TargetingRule>(now),
      segments: new MemoryRepository<Segment>(now),
      rollouts: new MemoryRepository<Rollout>(now),
      killSwitches: new MemoryRepository<KillSwitch>(now),
      experiments: new MemoryRepository<Experiment>(now),
      assignments: new MemoryRepository<Assignment>(now),
      exposures: new MemoryRepository<Exposure>(now),
      audits: new MemoryRepository<Audit>(now),
    }
    this.repositories = Object.values(this.collections) as Array<MemoryRepository<any>>
  }

  /**
   * Serialized transaction. Snapshots are restored when the callback throws;
   * nested transactions are serialized by a promise queue.
   */
  async transaction<T>(fn: (adapter: FlagsAdapter) => Promise<T>): Promise<T> {
    const run = async (): Promise<T> => {
      const snapshots = this.repositories.map(repository => repository.snapshot())
      try {
        return await fn(this)
      } catch (error) {
        this.repositories.forEach((repository, index) => repository.restore(snapshots[index]))
        throw error
      }
    }
    const next = this.queue.then(run, run)
    this.queue = next.then(() => undefined, () => undefined)
    return next
  }
}

export const FLAGS_COLLECTION_NAMES: readonly (keyof FlagsCollections)[] = [
  "flags",
  "variants",
  "rules",
  "segments",
  "rollouts",
  "killSwitches",
  "experiments",
  "assignments",
  "exposures",
  "audits",
]

const REPOSITORY_METHODS = [
  "findById",
  "findOne",
  "findMany",
  "count",
  "create",
  "update",
  "delete",
  "clear",
] as const

/**
 * Fail-closed adapter validation: an incomplete adapter is refused before the
 * first request and every missing operation is named.
 */
export function validateFlagsAdapter(adapter: unknown): asserts adapter is FlagsAdapter {
  if (!adapter || typeof adapter !== "object") {
    throw new FlagsError(FLAGS_ERRORS.ADAPTER_MISSING, {
      hint: "Fournissez un adaptateur via flags.adapter, setFlagsAdapter() ou MemoryFlagsAdapter.",
    })
  }
  const candidate = adapter as Record<string, any>
  const missing: string[] = []
  if (typeof candidate.name !== "string" || !candidate.name) missing.push("name")
  if (typeof candidate.version !== "string" || !candidate.version) missing.push("version")
  if (!Array.isArray(candidate.capabilities)) missing.push("capabilities")
  if (typeof candidate.transaction !== "function") missing.push("transaction")
  const collections = candidate.collections
  if (!collections || typeof collections !== "object") {
    for (const collection of FLAGS_COLLECTION_NAMES) {
      for (const method of REPOSITORY_METHODS) missing.push(`collections.${collection}.${method}`)
    }
  } else {
    for (const collection of FLAGS_COLLECTION_NAMES) {
      const repository = collections[collection]
      if (!repository || typeof repository !== "object") {
        for (const method of REPOSITORY_METHODS) missing.push(`collections.${collection}.${method}`)
        continue
      }
      for (const method of REPOSITORY_METHODS) {
        if (typeof repository[method] !== "function") missing.push(`collections.${collection}.${method}`)
      }
    }
  }
  if (missing.length) {
    throw new FlagsError(FLAGS_ERRORS.ADAPTER_INCOMPLETE, {
      adapter: typeof candidate.name === "string" ? candidate.name : "unknown",
      missing,
      hint: `Implémentez les opérations manquantes: ${missing.join(", ")}.`,
    })
  }
}
