import {createHash} from "node:crypto"
import type {
  EvaluationContext,
  EvaluationReason,
  EvaluationResult,
  Experiment,
  Flag,
  FlagsAdapter,
  FlagsConfig,
  FlagsEmitter,
  FlagsOperationContext,
  Variant,
} from "../types.ts"
import {FLAGS_ERRORS, FlagsError, isFlagsError} from "../errors.ts"
import {validateFlagValue} from "../config.ts"
import type {EvaluationCache} from "./cache.ts"
import type {ExperimentService} from "./experiments.ts"
import type {KillSwitchService} from "./killswitch.ts"
import type {RolloutService} from "./rollout.ts"
import {subjectKeyOf} from "./rollout.ts"
import type {TargetingService} from "./targeting.ts"
import {evaluationTenant, eventContextOf} from "./tenancy.ts"

export interface EvaluationServiceDeps {
  cache: EvaluationCache<EvaluationResult>
  targeting: TargetingService
  rollouts: RolloutService
  killSwitches: KillSwitchService
  experiments: ExperimentService
  now: () => number
  emit: FlagsEmitter
}

export interface EvaluateBatchItem {
  flagKey: string
  context?: EvaluationContext
}

function stableContextHash(context: EvaluationContext): string {
  const attributes = context.attributes ?? {}
  const ordered = Object.fromEntries(Object.entries(attributes).sort(([left], [right]) => left.localeCompare(right)))
  const payload = {
    userId: context.userId ?? null,
    organizationId: context.organizationId ?? null,
    subjectId: context.subjectId ?? null,
    tenantId: context.tenantId ?? null,
    attributes: ordered,
  }
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex").slice(0, 16)
}

export class EvaluationService {
  constructor(
    private readonly adapter: FlagsAdapter,
    private readonly config: FlagsConfig,
    private readonly deps: EvaluationServiceDeps,
  ) {}

  get cache(): EvaluationCache<EvaluationResult> {
    return this.deps.cache
  }

  invalidate(flagKey: string): void {
    this.deps.cache.deleteByFlag(flagKey)
  }

  private async loadFlag(flagKey: string, tenantId: string | null): Promise<Flag | null> {
    const matches = await this.adapter.collections.flags.findMany({key: flagKey})
    if (matches.length === 0) return null
    if (this.config.multiTenant) {
      return matches.find(flag => flag.tenantId === tenantId) ?? null
    }
    if (tenantId) {
      return matches.find(flag => flag.tenantId === tenantId)
        ?? matches.find(flag => flag.tenantId == null)
        ?? null
    }
    return matches.find(flag => flag.tenantId == null) ?? (matches.length === 1 ? matches[0] : null)
  }

  private async findVariant(flag: Flag, key: string): Promise<Variant | null> {
    const variants = await this.adapter.collections.variants.findMany({flagKey: flag.key, key})
    return variants.find(variant => (variant.tenantId ?? null) === (flag.tenantId ?? null)) ?? null
  }

  private safeResult(
    flag: Flag | null,
    flagKey: string,
    context: EvaluationContext,
    tenantId: string | null,
    subjectKey: string,
    anonymous: boolean,
    reason: EvaluationReason,
  ): EvaluationResult {
    const value = flag ? flag.fallbackValue : this.config.flags.defaultFallback.boolean
    return {
      flagKey,
      variantKey: "fallback",
      value,
      enabled: false,
      reason,
      flagVersion: flag?.version ?? 0,
      anonymous,
      cached: false,
      anomaly: true,
      tenantId,
      subjectKey,
      exposureId: null,
    }
  }

  private async resolveFlag(
    flag: Flag,
    context: EvaluationContext,
    tenantId: string | null,
    subjectKey: string,
    anonymous: boolean,
  ): Promise<EvaluationResult & {experiment?: Experiment}> {
    const base = {
      flagKey: flag.key,
      flagVersion: flag.version,
      anonymous,
      cached: false,
      anomaly: false,
      tenantId,
      subjectKey,
      exposureId: null as string | null,
    }
    const resourceTenant = flag.tenantId ?? null
    const conditionContext = {
      userId: context.userId ?? null,
      organizationId: context.organizationId ?? null,
      tenantId: context.tenantId ?? tenantId,
      subjectId: context.subjectId ?? context.userId ?? null,
      actorId: context.actorId ?? null,
      attributes: context.attributes ?? {},
    }
    const enabledFor = (value: unknown): boolean => typeof value === "boolean" ? value : true

    // 1. Kill switch always wins.
    if (this.config.capabilities.includes("kill-switch")) {
      const killSwitch = await this.deps.killSwitches.matchActive(flag.key, resourceTenant, conditionContext)
      if (killSwitch) {
        return {
          ...base,
          variantKey: "disabled",
          value: flag.fallbackValue,
          enabled: false,
          reason: "kill-switch",
        }
      }
    }

    // 2. Targeting rules and segments by priority.
    if (this.config.capabilities.includes("targeting")) {
      const matched = await this.deps.targeting.matchRules(flag.key, resourceTenant, conditionContext)
      if (matched) {
        const rule = matched.rule
        let variantKey = flag.defaultVariantKey ?? "default"
        let value: unknown = flag.defaultValue
        if (rule.variantKey) {
          const variant = await this.findVariant(flag, rule.variantKey)
          if (!variant || !variant.enabled) {
            throw new FlagsError(FLAGS_ERRORS.RULE_INVALID, {
              field: "variantKey",
              variant: rule.variantKey,
              hint: "Variante ciblée introuvable ou désactivée.",
            })
          }
          variantKey = variant.key
          value = variant.value
        } else if (rule.hasValue || rule.value !== undefined) {
          validateFlagValue(flag.type, rule.value, "rule.value")
          value = rule.value
        } else if (flag.defaultVariantKey) {
          const variant = await this.findVariant(flag, flag.defaultVariantKey)
          if (variant) value = variant.value
        }
        return {
          ...base,
          variantKey,
          value,
          enabled: enabledFor(value),
          reason: matched.reason,
        }
      }
    }

    // 3. Running A/B experiment assignment.
    if (this.config.capabilities.includes("ab-testing") && this.config.capabilities.includes("experiments")) {
      const assigned = await this.deps.experiments.evaluateFlagExperiment(flag, context)
      if (assigned) {
        return {
          ...base,
          variantKey: assigned.variantKey,
          value: assigned.value,
          enabled: enabledFor(assigned.value),
          reason: "experiment",
          experimentKey: assigned.experiment.key,
          experiment: assigned.experiment,
        }
      }
    }

    // 4. Progressive rollout with deterministic bucketing.
    if (this.config.capabilities.includes("rollout")) {
      const rollout = await this.deps.rollouts.applicable(flag.key, resourceTenant, conditionContext)
      if (rollout) {
        const decision = this.deps.rollouts.evaluate(rollout, flag.key, subjectKey)
        if (decision.included) {
          let variantKey = rollout.variantKey ?? flag.defaultVariantKey ?? "default"
          let value: unknown = flag.defaultValue
          if (rollout.variantKey) {
            const variant = await this.findVariant(flag, rollout.variantKey)
            if (!variant || !variant.enabled) {
              throw new FlagsError(FLAGS_ERRORS.ROLLOUT_INVALID, {
                field: "variantKey",
                variant: rollout.variantKey,
                hint: "Variante de rollout introuvable ou désactivée.",
              })
            }
            value = variant.value
          } else if (flag.defaultVariantKey) {
            const variant = await this.findVariant(flag, flag.defaultVariantKey)
            if (variant) {
              value = variant.value
              variantKey = variant.key
            }
          }
          return {
            ...base,
            variantKey,
            value,
            enabled: enabledFor(value),
            reason: "rollout",
          }
        }
      }
    }

    // 5. Safe default value.
    let variantKey = flag.defaultVariantKey ?? "default"
    let value: unknown = flag.defaultValue
    if (flag.defaultVariantKey) {
      const variant = await this.findVariant(flag, flag.defaultVariantKey)
      if (variant) {
        value = variant.value
        variantKey = variant.key
      }
    }
    return {
      ...base,
      variantKey,
      value,
      enabled: enabledFor(value),
      reason: "default",
    }
  }

  async evaluate(
    flagKey: string,
    context: EvaluationContext = {},
    operationContext: FlagsOperationContext = {},
  ): Promise<EvaluationResult> {
    const tenantId = evaluationTenant(this.config, context)
    const subjectKey = subjectKeyOf(context)
    const anonymous = !context.userId && !context.organizationId && !context.subjectId
    const cacheKey = `${tenantId ?? ""}|${flagKey}|${subjectKey}|${stableContextHash(context)}`
    const cacheEnabled = this.config.cache.enabled
    const stale = cacheEnabled ? this.deps.cache.peek(cacheKey) : undefined
    if (cacheEnabled) {
      const cached = this.deps.cache.get(cacheKey)
      if (cached) return {...cached, cached: true}
    }

    let flag: Flag | null
    try {
      flag = await this.loadFlag(flagKey, tenantId)
    } catch {
      const previous = cacheEnabled ? (this.deps.cache.peek(cacheKey) ?? stale) : undefined
      await this.deps.emit("EvaluationFallback", {
        flagKey,
        reason: "adapter-unavailable",
        cached: Boolean(previous),
      }, eventContextOf(operationContext, tenantId))
      if (previous) return {...previous, cached: true, anomaly: true}
      return this.safeResult(null, flagKey, context, tenantId, subjectKey, anonymous, "fallback-error")
    }

    if (!flag || flag.status !== "active") {
      await this.deps.emit("EvaluationFallback", {
        flagKey,
        reason: flag ? "flag-archived" : "flag-not-found",
        cached: false,
      }, eventContextOf(operationContext, tenantId))
      const fallback = this.safeResult(flag, flagKey, context, tenantId, subjectKey, anonymous, "fallback-error")
      if (cacheEnabled) this.deps.cache.set(cacheKey, {...fallback, flagVersion: flag?.version ?? 0})
      return fallback
    }

    try {
      const resolved = await this.resolveFlag(flag, context, tenantId, subjectKey, anonymous)
      const experiment = resolved.experiment
      const {experiment: _experiment, ...result} = resolved
      if (this.config.capabilities.includes("ab-testing")) {
        const exposure = await this.deps.experiments.recordExposure({
          flagKey,
          variantKey: result.variantKey,
          subjectKey,
          subjectId: context.subjectId ?? context.userId ?? null,
          context: {
            userId: context.userId ?? null,
            organizationId: context.organizationId ?? null,
            tenantId: context.tenantId ?? null,
            attributes: context.attributes ?? {},
          },
          reason: result.reason,
          flagVersion: result.flagVersion,
          value: result.value,
          anonymous,
          experimentId: experiment?.id ?? null,
          experimentKey: experiment?.key ?? null,
          tenantId,
        }, operationContext)
        result.exposureId = exposure.id
      }
      const toCache: EvaluationResult = {...result, cached: false, exposureId: null}
      if (cacheEnabled) this.deps.cache.set(cacheKey, toCache)
      return result
    } catch (error) {
      if (isFlagsError(error) && error.code === FLAGS_ERRORS.QUOTA_EXCEEDED.code) throw error
      const reason = error instanceof Error && error.message ? error.message : "evaluation-error"
      await this.deps.emit("EvaluationFallback", {
        flagKey,
        reason: "evaluation-error",
        code: isFlagsError(error) ? error.code : null,
        detail: reason,
      }, eventContextOf(operationContext, tenantId))
      const fallback = this.safeResult(flag, flagKey, context, tenantId, subjectKey, anonymous, "fallback-error")
      if (cacheEnabled) this.deps.cache.set(cacheKey, fallback)
      return fallback
    }
  }

  async evaluateMany(
    input: EvaluateBatchItem[] | {flagKeys?: string[]; items?: EvaluateBatchItem[]; context?: EvaluationContext},
    operationContext: FlagsOperationContext = {},
  ): Promise<EvaluationResult[]> {
    const items: EvaluateBatchItem[] = Array.isArray(input)
      ? input
      : Array.isArray(input.items)
        ? input.items
        : (input.flagKeys ?? []).map(flagKey => ({flagKey, context: input.context}))
    const results: EvaluationResult[] = []
    for (const item of items) {
      results.push(await this.evaluate(item.flagKey, item.context ?? {}, operationContext))
    }
    return results
  }
}
