import "reflect-metadata"
import {MemoryFlagsAdapter} from "../source/adapters/memory.ts"
import {createFlagsKernel, FlagsKernel, FlagsRuntime} from "../source/kernel.ts"
import type {FlagsAdapter, FlagsConfigInput, FlagsOperationContext} from "../source/types.ts"

process.env.FLAGS_SIGNING_KEY = process.env.FLAGS_SIGNING_KEY ?? "test-flags-signing-key"
process.env.FLAGS_ENCRYPTION_KEY = process.env.FLAGS_ENCRYPTION_KEY ?? "test-flags-encryption-key"

export const ALL_CAPABILITIES = [
  "foundation",
  "targeting",
  "rollout",
  "kill-switch",
  "ab-testing",
  "experiments",
] as const

export interface TestClock {
  value: number
  now: () => number
  advance: (seconds: number) => void
  advanceMs: (ms: number) => void
}

export function createClock(start = Date.parse("2026-01-01T00:00:00.000Z")): TestClock {
  const clock: TestClock = {
    value: start,
    now: () => clock.value,
    advance: (seconds: number) => {
      clock.value += seconds * 1000
    },
    advanceMs: (ms: number) => {
      clock.value += ms
    },
  }
  return clock
}

export function opContext(overrides: FlagsOperationContext = {}): FlagsOperationContext {
  return {
    actorId: "actor-1",
    tenantId: null,
    correlationId: "corr-1",
    ...overrides,
  }
}

export interface KernelHarness {
  kernel: FlagsKernel
  adapter: FlagsAdapter
  clock: TestClock
}

export async function makeKernel(
  input: FlagsConfigInput = {},
  options: {adapter?: FlagsAdapter; clock?: TestClock; pendingMigrations?: string[]} = {},
): Promise<KernelHarness> {
  FlagsRuntime.reset()
  const clock = options.clock ?? createClock()
  const adapter = options.adapter ?? new MemoryFlagsAdapter({now: clock.now})
  const kernel = await createFlagsKernel(
    {capabilities: [...ALL_CAPABILITIES], ...input},
    {adapter, now: clock.now, pendingMigrations: options.pendingMigrations},
  )
  FlagsRuntime.use(kernel)
  return {kernel, adapter, clock}
}

export async function seedFlag(
  kernel: FlagsKernel,
  input: {
    key?: string
    type?: "boolean" | "string" | "number" | "json"
    defaultValue?: unknown
    fallbackValue?: unknown
    variants?: Array<{key: string; value: unknown; weight?: number; enabled?: boolean}>
    owner?: string
    tenantId?: string | null
  } = {},
) {
  return kernel.flags.create({
    key: input.key ?? "new-checkout",
    type: input.type ?? "boolean",
    defaultValue: input.defaultValue === undefined ? false : input.defaultValue,
    fallbackValue: input.fallbackValue,
    variants: input.variants,
    owner: input.owner ?? "team-flags",
    tenantId: input.tenantId,
    description: "Test flag",
  }, {actorId: "tester", tenantId: input.tenantId ?? null, correlationId: "seed"})
}

export function clean(): void {
  FlagsRuntime.reset()
}
