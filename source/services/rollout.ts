import {createHash, randomUUID} from "node:crypto"
import type {
  FlagsAdapter,
  FlagsConfig,
  FlagsEmitter,
  FlagsOperationContext,
  Rollout,
  RolloutInput,
  RolloutStep,
} from "../types.ts"
import {FLAGS_ERRORS, FlagsError} from "../errors.ts"
import type {FlagsAuditService} from "./audit.ts"
import {assertRecordTenant, ensureCapability, eventContextOf, scopeTenant} from "./tenancy.ts"

export interface RolloutServiceDeps {
  audit: FlagsAuditService
  now: () => number
  emit: FlagsEmitter
  invalidate: (flagKey: string) => void
  isMember?: (segmentKey: string, context: Record<string, unknown>, tenantId: string | null) => Promise<boolean>
}

/** Deterministic bucket in [0, 100): hash(flagKey + subjectKey + salt). */
export function stableBucket(flagKey: string, subjectKey: string, salt = "raiton-flags"): number {
  const hash = createHash("sha256").update(`${flagKey}:${subjectKey}:${salt}`).digest()
  const value = hash.readUInt32BE(0)
  return (value / 0x1_0000_0000) * 100
}

export function subjectKeyOf(context: {
  userId?: string | null
  organizationId?: string | null
  subjectId?: string | null
  tenantId?: string | null
}): string {
  return context.userId?.trim()
    || context.organizationId?.trim()
    || context.subjectId?.trim()
    || context.tenantId?.trim()
    || "anonymous"
}

export function scheduleStepTime(rollout: Pick<Rollout, "startedAt">, step: RolloutStep): number | null {
  if (step.at) {
    const parsed = Date.parse(step.at)
    return Number.isFinite(parsed) ? parsed : null
  }
  if (step.afterSeconds !== undefined && rollout.startedAt) {
    const started = Date.parse(rollout.startedAt)
    if (Number.isFinite(started)) return started + step.afterSeconds * 1_000
  }
  return null
}

/** Effective percentage at a given time. Increasing percentages are monotonic. */
export function effectivePercentage(
  rollout: Pick<Rollout, "percentage" | "steps" | "startedAt">,
  now: number,
  bounds: {minPercentage: number; maxPercentage: number} = {minPercentage: 0, maxPercentage: 100},
): number {
  let percentage = rollout.percentage
  for (const step of rollout.steps ?? []) {
    const at = scheduleStepTime(rollout, step)
    if (at !== null && at <= now) {
      percentage = Math.max(percentage, step.percentage)
    }
  }
  return Math.min(bounds.maxPercentage, Math.max(bounds.minPercentage, percentage))
}

export class RolloutService {
  constructor(
    private readonly adapter: FlagsAdapter,
    private readonly config: FlagsConfig,
    private readonly deps: RolloutServiceDeps,
  ) {}

  private iso(): string {
    return new Date(this.deps.now()).toISOString()
  }

  private validateSteps(steps: RolloutStep[] | undefined): RolloutStep[] {
    const list = steps ?? []
    if (!Array.isArray(list)) {
      throw new FlagsError(FLAGS_ERRORS.ROLLOUT_INVALID, {field: "steps"})
    }
    if (list.length > this.config.rollout.maxSteps) {
      throw new FlagsError(FLAGS_ERRORS.ROLLOUT_INVALID, {
        field: "steps",
        limit: this.config.rollout.maxSteps,
      })
    }
    const normalized: RolloutStep[] = []
    for (const step of list) {
      if (!step || !Number.isFinite(step.percentage)) {
        throw new FlagsError(FLAGS_ERRORS.ROLLOUT_INVALID, {field: "steps.percentage"})
      }
      if (step.percentage < this.config.rollout.minPercentage || step.percentage > this.config.rollout.maxPercentage) {
        throw new FlagsError(FLAGS_ERRORS.ROLLOUT_INVALID, {field: "steps.percentage", value: step.percentage})
      }
      if (step.at !== undefined && !Number.isFinite(Date.parse(step.at))) {
        throw new FlagsError(FLAGS_ERRORS.ROLLOUT_INVALID, {field: "steps.at", value: step.at})
      }
      if (step.afterSeconds !== undefined && (!Number.isFinite(step.afterSeconds) || step.afterSeconds < 0)) {
        throw new FlagsError(FLAGS_ERRORS.ROLLOUT_INVALID, {field: "steps.afterSeconds", value: step.afterSeconds})
      }
      if (step.at === undefined && step.afterSeconds === undefined) {
        throw new FlagsError(FLAGS_ERRORS.ROLLOUT_INVALID, {
          field: "steps",
          hint: "Chaque palier exige at ou afterSeconds.",
        })
      }
      normalized.push({...step})
    }
    return normalized
  }

  private validatePercentage(percentage: number): void {
    if (!Number.isFinite(percentage)
      || percentage < this.config.rollout.minPercentage
      || percentage > this.config.rollout.maxPercentage) {
      throw new FlagsError(FLAGS_ERRORS.ROLLOUT_INVALID, {
        field: "percentage",
        value: percentage,
        min: this.config.rollout.minPercentage,
        max: this.config.rollout.maxPercentage,
      })
    }
  }

  private async findAccessible(idOrFlagKey: string, context: FlagsOperationContext): Promise<Rollout> {
    const byId = await this.adapter.collections.rollouts.findById(idOrFlagKey)
    if (byId) {
      assertRecordTenant(this.config, byId, context)
      return byId
    }
    const tenantId = scopeTenant(this.config, context)
    const matches = await this.adapter.collections.rollouts.findMany({flagKey: idOrFlagKey, tenantId})
    const selected = matches.find(rollout => !rollout.segmentKey)
    if (!selected) throw new FlagsError(FLAGS_ERRORS.ROLLOUT_NOT_FOUND, {rollout: idOrFlagKey})
    return selected
  }

  async set(input: RolloutInput, context: FlagsOperationContext = {}): Promise<Rollout> {
    ensureCapability(this.config, "rollout")
    if (!input.flagKey || !String(input.flagKey).trim()) {
      throw new FlagsError(FLAGS_ERRORS.ROLLOUT_INVALID, {field: "flagKey"})
    }
    this.validatePercentage(input.percentage)
    const steps = this.validateSteps(input.steps)
    const tenantId = scopeTenant(this.config, context, input.tenantId)
    const flagMatches = await this.adapter.collections.flags.findMany({key: input.flagKey})
    const flag = flagMatches.find(item => (item.tenantId ?? null) === tenantId)
      ?? (this.config.multiTenant ? undefined : flagMatches.find(item => item.tenantId == null))
    if (!flag) throw new FlagsError(FLAGS_ERRORS.FLAG_NOT_FOUND, {flag: input.flagKey})
    assertRecordTenant(this.config, flag, context)
    const segmentKey = input.segmentKey?.trim() || null
    if (segmentKey) {
      const segments = await this.adapter.collections.segments.findMany({key: segmentKey})
      if (!segments.some(segment => (segment.tenantId ?? null) === tenantId)) {
        throw new FlagsError(FLAGS_ERRORS.ROLLOUT_INVALID, {field: "segmentKey", segment: segmentKey})
      }
    }
    if (input.variantKey && !flag.variantKeys.includes(input.variantKey)) {
      throw new FlagsError(FLAGS_ERRORS.ROLLOUT_INVALID, {field: "variantKey", variant: input.variantKey})
    }
    const salt = input.salt?.trim() || this.config.rollout.defaultSalt
    const status = input.status ?? "active"
    if (!["active", "paused", "stopped"].includes(status)) {
      throw new FlagsError(FLAGS_ERRORS.ROLLOUT_INVALID, {field: "status", value: status})
    }
    const timestamp = this.iso()
    const existing = (await this.adapter.collections.rollouts.findMany({flagKey: input.flagKey, tenantId}))
      .find(rollout => (rollout.segmentKey ?? null) === segmentKey)
    let rollout: Rollout
    if (existing) {
      const updated = await this.adapter.collections.rollouts.update(existing.id, {
        percentage: input.percentage,
        steps,
        salt,
        variantKey: input.variantKey === undefined ? existing.variantKey : input.variantKey,
        enabled: input.enabled ?? existing.enabled,
        status,
        currentStep: existing.currentStep,
        updatedAt: timestamp,
      })
      rollout = updated!
    } else {
      rollout = await this.adapter.collections.rollouts.create({
        id: randomUUID(),
        tenantId,
        flagKey: input.flagKey,
        segmentKey,
        enabled: input.enabled ?? true,
        status,
        percentage: input.percentage,
        steps,
        currentStep: 0,
        salt,
        variantKey: input.variantKey ?? null,
        startedAt: timestamp,
        createdAt: timestamp,
        updatedAt: timestamp,
      })
    }
    await this.deps.audit.record({
      action: "rollout.set",
      resource: "rollout",
      resourceId: rollout.id,
      detail: {
        flagKey: rollout.flagKey,
        percentage: rollout.percentage,
        steps: rollout.steps.length,
        segmentKey: rollout.segmentKey ?? null,
        status: rollout.status,
      },
      context,
      tenantId,
    })
    await this.deps.emit("RolloutChanged", {
      rolloutId: rollout.id,
      flagKey: rollout.flagKey,
      percentage: rollout.percentage,
      previousPercentage: existing?.percentage ?? null,
      status: rollout.status,
      segmentKey: rollout.segmentKey ?? null,
    }, eventContextOf(context, tenantId))
    this.deps.invalidate(rollout.flagKey)
    return rollout
  }

  async advance(idOrKey: string, context: FlagsOperationContext = {}): Promise<{rollout: Rollout; changed: boolean; percentage: number}> {
    ensureCapability(this.config, "rollout")
    const rollout = await this.findAccessible(idOrKey, context)
    const now = this.deps.now()
    const percentage = effectivePercentage(rollout, now, this.config.rollout)
    const changed = percentage > rollout.percentage
    let updated = rollout
    if (changed) {
      const reached = rollout.steps.filter(step => {
        const at = scheduleStepTime(rollout, step)
        return at !== null && at <= now
      }).length
      updated = (await this.adapter.collections.rollouts.update(rollout.id, {
        percentage,
        currentStep: Math.max(rollout.currentStep, reached),
        updatedAt: this.iso(),
      }))!
      await this.deps.audit.record({
        action: "rollout.advance",
        resource: "rollout",
        resourceId: updated.id,
        detail: {flagKey: updated.flagKey, previousPercentage: rollout.percentage, percentage},
        context,
        tenantId: updated.tenantId ?? null,
      })
      await this.deps.emit("RolloutChanged", {
        rolloutId: updated.id,
        flagKey: updated.flagKey,
        percentage,
        previousPercentage: rollout.percentage,
        status: updated.status,
        operation: "advance",
      }, eventContextOf(context, updated.tenantId ?? null))
      this.deps.invalidate(updated.flagKey)
    }
    return {rollout: updated, changed, percentage}
  }

  async advanceDue(context: FlagsOperationContext = {}): Promise<Array<{rollout: Rollout; changed: boolean; percentage: number}>> {
    ensureCapability(this.config, "rollout")
    const tenantId = scopeTenant(this.config, context)
    const rollouts = await this.adapter.collections.rollouts.findMany({tenantId})
    const results: Array<{rollout: Rollout; changed: boolean; percentage: number}> = []
    for (const rollout of rollouts) {
      if (!rollout.enabled || rollout.status !== "active" || rollout.steps.length === 0) continue
      results.push(await this.advance(rollout.id, context))
    }
    return results
  }

  async list(
    context: FlagsOperationContext = {},
    filter: {flagKey?: string; status?: string} = {},
  ): Promise<Rollout[]> {
    ensureCapability(this.config, "rollout")
    const tenantId = scopeTenant(this.config, context)
    return (await this.adapter.collections.rollouts.findMany({tenantId}))
      .filter(rollout => {
        if (filter.flagKey && rollout.flagKey !== filter.flagKey) return false
        if (filter.status && rollout.status !== filter.status) return false
        return true
      })
      .sort((left, right) => `${left.flagKey}:${left.segmentKey ?? ""}`.localeCompare(`${right.flagKey}:${right.segmentKey ?? ""}`))
  }

  async get(idOrKey: string, context: FlagsOperationContext = {}): Promise<Rollout> {
    ensureCapability(this.config, "rollout")
    return this.findAccessible(idOrKey, context)
  }

  async delete(id: string, context: FlagsOperationContext = {}): Promise<{deleted: boolean; rolloutId: string}> {
    ensureCapability(this.config, "rollout")
    const rollout = await this.findAccessible(id, context)
    await this.adapter.collections.rollouts.delete(rollout.id)
    await this.deps.audit.record({
      action: "rollout.delete",
      resource: "rollout",
      resourceId: rollout.id,
      detail: {flagKey: rollout.flagKey},
      context,
      tenantId: rollout.tenantId ?? null,
    })
    this.deps.invalidate(rollout.flagKey)
    return {deleted: true, rolloutId: rollout.id}
  }

  /** Pick the most specific active rollout applicable to the evaluation context. */
  async applicable(
    flagKey: string,
    tenantId: string | null,
    context: Parameters<typeof subjectKeyOf>[0] & {attributes?: Record<string, unknown>},
  ): Promise<Rollout | null> {
    if (!this.config.capabilities.includes("rollout")) return null
    const rollouts = (await this.adapter.collections.rollouts.findMany({flagKey, tenantId}))
      .filter(rollout => rollout.enabled && rollout.status === "active")
      .sort((left, right) => {
        const leftScore = left.segmentKey ? 2 : 1
        const rightScore = right.segmentKey ? 2 : 1
        if (leftScore !== rightScore) return rightScore - leftScore
        return left.createdAt.localeCompare(right.createdAt)
      })
    for (const rollout of rollouts) {
      if (!rollout.segmentKey) return rollout
      if (this.deps.isMember && await this.deps.isMember(rollout.segmentKey, context as Record<string, unknown>, tenantId)) {
        return rollout
      }
    }
    return null
  }

  evaluate(rollout: Rollout, flagKey: string, subjectKey: string): {included: boolean; percentage: number; bucket: number} {
    const percentage = effectivePercentage(rollout, this.deps.now(), this.config.rollout)
    const bucket = stableBucket(flagKey, subjectKey, rollout.salt)
    return {included: bucket < percentage, percentage, bucket}
  }
}
