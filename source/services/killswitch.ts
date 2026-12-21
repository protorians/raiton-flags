import {randomUUID} from "node:crypto"
import type {
  FlagsAdapter,
  FlagsConfig,
  FlagsEmitter,
  FlagsOperationContext,
  KillSwitch,
  KillSwitchInput,
  KillSwitchScope,
} from "../types.ts"
import {FLAGS_ERRORS, FlagsError} from "../errors.ts"
import type {FlagsAuditService} from "./audit.ts"
import {assertRecordTenant, ensureCapability, eventContextOf, scopeTenant} from "./tenancy.ts"

const SCOPES: readonly KillSwitchScope[] = ["global", "tenant", "user", "organization", "segment"]

export interface KillSwitchServiceDeps {
  audit: FlagsAuditService
  now: () => number
  emit: FlagsEmitter
  invalidate: (flagKey: string) => void
  isMember?: (segmentKey: string, context: Record<string, unknown>, tenantId: string | null) => Promise<boolean>
}

export class KillSwitchService {
  constructor(
    private readonly adapter: FlagsAdapter,
    private readonly config: FlagsConfig,
    private readonly deps: KillSwitchServiceDeps,
  ) {}

  private iso(): string {
    return new Date(this.deps.now()).toISOString()
  }

  private normalizeInput(input: KillSwitchInput, context: FlagsOperationContext) {
    if (!input.flagKey || !String(input.flagKey).trim()) {
      throw new FlagsError(FLAGS_ERRORS.KILL_SWITCH_INVALID, {field: "flagKey"})
    }
    const scope = (input.scope ?? "global") as KillSwitchScope
    if (!SCOPES.includes(scope)) {
      throw new FlagsError(FLAGS_ERRORS.KILL_SWITCH_INVALID, {field: "scope", allowed: SCOPES})
    }
    const scopeId = input.scopeId?.trim() || null
    if (scope !== "global" && !scopeId) {
      throw new FlagsError(FLAGS_ERRORS.KILL_SWITCH_INVALID, {
        field: "scopeId",
        hint: `Un identifiant de périmètre est requis pour le scope "${scope}".`,
      })
    }
    if (scope === "global" && scopeId) {
      throw new FlagsError(FLAGS_ERRORS.KILL_SWITCH_INVALID, {
        field: "scopeId",
        hint: "Le scope global ne prend pas de scopeId.",
      })
    }
    const tenantId = scopeTenant(this.config, context, input.tenantId)
    return {flagKey: input.flagKey, scope, scopeId, tenantId, reason: input.reason ?? null}
  }

  private async requireFlagExists(flagKey: string, tenantId: string | null): Promise<void> {
    const matches = await this.adapter.collections.flags.findMany({key: flagKey})
    const flag = matches.find(item => (item.tenantId ?? null) === tenantId)
      ?? (this.config.multiTenant ? undefined : matches.find(item => item.tenantId == null))
    if (!flag) throw new FlagsError(FLAGS_ERRORS.FLAG_NOT_FOUND, {flag: flagKey})
  }

  async activate(input: KillSwitchInput, context: FlagsOperationContext = {}): Promise<KillSwitch> {
    ensureCapability(this.config, "kill-switch")
    const normalized = this.normalizeInput(input, context)
    await this.requireFlagExists(normalized.flagKey, normalized.tenantId)
    const timestamp = this.iso()
    const existing = (await this.adapter.collections.killSwitches.findMany({
      flagKey: normalized.flagKey,
      tenantId: normalized.tenantId,
      scope: normalized.scope,
    })).find(item => (item.scopeId ?? null) === normalized.scopeId)
    let killSwitch: KillSwitch
    if (existing) {
      killSwitch = (await this.adapter.collections.killSwitches.update(existing.id, {
        active: true,
        reason: normalized.reason,
        activatedBy: context.actorId ?? null,
        activatedAt: timestamp,
        deactivatedAt: null,
        updatedAt: timestamp,
      }))!
    } else {
      killSwitch = await this.adapter.collections.killSwitches.create({
        id: randomUUID(),
        tenantId: normalized.tenantId,
        flagKey: normalized.flagKey,
        scope: normalized.scope,
        scopeId: normalized.scopeId,
        active: true,
        reason: normalized.reason,
        activatedBy: context.actorId ?? null,
        activatedAt: timestamp,
        deactivatedAt: null,
        createdAt: timestamp,
        updatedAt: timestamp,
      })
    }
    await this.deps.audit.record({
      action: "kill-switch.activate",
      resource: "kill_switch",
      resourceId: killSwitch.id,
      detail: {
        flagKey: killSwitch.flagKey,
        scope: killSwitch.scope,
        scopeId: killSwitch.scopeId ?? null,
        reason: killSwitch.reason ?? null,
      },
      context,
      tenantId: killSwitch.tenantId ?? null,
    })
    await this.deps.emit("KillSwitchActivated", {
      killSwitchId: killSwitch.id,
      flagKey: killSwitch.flagKey,
      scope: killSwitch.scope,
      scopeId: killSwitch.scopeId ?? null,
      reason: killSwitch.reason ?? null,
    }, eventContextOf(context, killSwitch.tenantId ?? null))
    this.deps.invalidate(killSwitch.flagKey)
    return killSwitch
  }

  async deactivate(idOrInput: string | KillSwitchInput, context: FlagsOperationContext = {}): Promise<KillSwitch> {
    ensureCapability(this.config, "kill-switch")
    let current: KillSwitch | null
    if (typeof idOrInput === "string") {
      current = await this.adapter.collections.killSwitches.findById(idOrInput)
      if (!current) throw new FlagsError(FLAGS_ERRORS.KILL_SWITCH_NOT_FOUND, {killSwitchId: idOrInput})
      assertRecordTenant(this.config, current, context)
    } else {
      const normalized = this.normalizeInput(idOrInput, context)
      const scopeId = normalized.scopeId
      current = (await this.adapter.collections.killSwitches.findMany({
        flagKey: normalized.flagKey,
        tenantId: normalized.tenantId,
        scope: normalized.scope,
      })).find(item => (item.scopeId ?? null) === scopeId && item.active) ?? null
      if (!current) {
        throw new FlagsError(FLAGS_ERRORS.KILL_SWITCH_NOT_FOUND, {
          flagKey: normalized.flagKey,
          scope: normalized.scope,
          scopeId,
        })
      }
    }
    const timestamp = this.iso()
    const updated = (await this.adapter.collections.killSwitches.update(current.id, {
      active: false,
      deactivatedAt: timestamp,
      updatedAt: timestamp,
    }))!
    await this.deps.audit.record({
      action: "kill-switch.deactivate",
      resource: "kill_switch",
      resourceId: updated.id,
      detail: {
        flagKey: updated.flagKey,
        scope: updated.scope,
        scopeId: updated.scopeId ?? null,
      },
      context,
      tenantId: updated.tenantId ?? null,
    })
    await this.deps.emit("KillSwitchDeactivated", {
      killSwitchId: updated.id,
      flagKey: updated.flagKey,
      scope: updated.scope,
      scopeId: updated.scopeId ?? null,
    }, eventContextOf(context, updated.tenantId ?? null))
    this.deps.invalidate(updated.flagKey)
    return updated
  }

  async list(
    context: FlagsOperationContext = {},
    filter: {flagKey?: string; active?: boolean; scope?: KillSwitchScope} = {},
  ): Promise<KillSwitch[]> {
    ensureCapability(this.config, "kill-switch")
    const tenantId = scopeTenant(this.config, context)
    return (await this.adapter.collections.killSwitches.findMany({tenantId}))
      .filter(item => {
        if (filter.flagKey && item.flagKey !== filter.flagKey) return false
        if (filter.active !== undefined && item.active !== filter.active) return false
        if (filter.scope && item.scope !== filter.scope) return false
        return true
      })
      .sort((left, right) => `${left.flagKey}:${left.scope}:${left.scopeId ?? ""}`.localeCompare(`${right.flagKey}:${right.scope}:${right.scopeId ?? ""}`))
  }

  async get(id: string, context: FlagsOperationContext = {}): Promise<KillSwitch> {
    ensureCapability(this.config, "kill-switch")
    const killSwitch = await this.adapter.collections.killSwitches.findById(id)
    if (!killSwitch) throw new FlagsError(FLAGS_ERRORS.KILL_SWITCH_NOT_FOUND, {killSwitchId: id})
    assertRecordTenant(this.config, killSwitch, context)
    return killSwitch
  }

  /** Find an active kill switch matching the evaluation context. */
  async matchActive(
    flagKey: string,
    tenantId: string | null,
    context: {
      userId?: string | null
      organizationId?: string | null
      tenantId?: string | null
      subjectId?: string | null
      attributes?: Record<string, unknown>
    },
  ): Promise<KillSwitch | null> {
    if (!this.config.capabilities.includes("kill-switch")) return null
    const switches = (await this.adapter.collections.killSwitches.findMany({flagKey, tenantId, active: true}))
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
    for (const killSwitch of switches) {
      switch (killSwitch.scope) {
        case "global":
          return killSwitch
        case "tenant":
          if (killSwitch.scopeId && killSwitch.scopeId === (context.tenantId ?? tenantId)) return killSwitch
          break
        case "user":
          if (killSwitch.scopeId && (killSwitch.scopeId === context.userId || killSwitch.scopeId === context.subjectId)) return killSwitch
          break
        case "organization":
          if (killSwitch.scopeId && killSwitch.scopeId === context.organizationId) return killSwitch
          break
        case "segment":
          if (killSwitch.scopeId && this.deps.isMember
            && await this.deps.isMember(killSwitch.scopeId, context as Record<string, unknown>, tenantId)) {
            return killSwitch
          }
          break
      }
    }
    return null
  }
}
