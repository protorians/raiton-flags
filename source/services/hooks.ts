import type {Exposure, FlagsComplianceEvidence, FlagsModuleHooks} from "../types.ts"

/** Registry of optional ecosystem hooks. Hooks never replace core logic. */
export class FlagsHookRegistry {
  private readonly hooks = new Set<FlagsModuleHooks>()

  register(hooks: FlagsModuleHooks): () => void {
    this.hooks.add(hooks)
    return () => this.hooks.delete(hooks)
  }

  list(): FlagsModuleHooks[] {
    return [...this.hooks]
  }

  async encrypt(value: unknown, input: {tenantId?: string | null; purpose: string}): Promise<unknown> {
    let current = value
    for (const hook of this.hooks) {
      if (hook.vault?.encrypt) current = await hook.vault.encrypt(current, input)
    }
    return current
  }

  async sign(value: unknown): Promise<string | null> {
    let signature: string | null = null
    for (const hook of this.hooks) {
      if (hook.vault?.sign) signature = await hook.vault.sign(value)
    }
    return signature
  }

  async evidence(entry: FlagsComplianceEvidence): Promise<void> {
    for (const hook of this.hooks) await hook.compliance?.evidence?.(entry)
  }

  async exportExposures(exposures: Exposure[]): Promise<void> {
    for (const hook of this.hooks) await hook.analytics?.exportExposures?.(exposures)
  }

  agentResources(): unknown[] {
    const resources: unknown[] = []
    for (const hook of this.hooks) {
      const provided = hook.agents?.resources?.()
      if (Array.isArray(provided)) resources.push(...provided)
    }
    return resources
  }
}
