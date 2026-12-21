import {createHash, randomUUID} from "node:crypto"
import type {
  Assignment,
  DecideInput,
  DecisionRecord,
  EvaluationContext,
  Exposure,
  Experiment,
  ExperimentInput,
  ExperimentResults,
  ExperimentVariant,
  ExperimentVariantResult,
  FlagsAdapter,
  FlagsConfig,
  FlagsEmitter,
  FlagsOperationContext,
  Flag,
  Guardrail,
  MetricEvent,
} from "../types.ts"
import {FLAGS_ERRORS, FlagsError} from "../errors.ts"
import {validateAllocation} from "../config.ts"
import type {FlagsAuditService} from "./audit.ts"
import type {FlagsHookRegistry} from "./hooks.ts"
import type {RolloutService} from "./rollout.ts"
import {subjectKeyOf} from "./rollout.ts"
import {assertRecordTenant, ensureCapability, eventContextOf, scopeTenant} from "./tenancy.ts"

export interface ExperimentServiceDeps {
  audit: FlagsAuditService
  hooks: FlagsHookRegistry
  now: () => number
  emit: FlagsEmitter
  invalidate: (flagKey: string) => void
  rollouts: RolloutService
}

/** Inverse standard normal CDF (Acklam approximation), deterministic. */
export function normalQuantile(p: number): number {
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239]
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1]
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783]
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416]
  const pLow = 0.02425
  const pHigh = 1 - pLow
  if (p <= 0) return -Infinity
  if (p >= 1) return Infinity
  if (p < pLow) {
    const q = Math.sqrt(-2 * Math.log(p))
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5])
      / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
  }
  if (p > pHigh) {
    const q = Math.sqrt(-2 * Math.log(1 - p))
    return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5])
      / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
  }
  const q = p - 0.5
  const r = q * q
  return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q
    / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1)
}

export function zScoreForConfidence(level: number): number {
  return normalQuantile(1 - (1 - level) / 2)
}

/** Wilson score interval for a binomial proportion. */
export function wilsonInterval(successes: number, trials: number, confidenceLevel: number): [number, number] {
  const z = zScoreForConfidence(confidenceLevel)
  if (trials <= 0) return [0, 1]
  const p = Math.min(1, Math.max(0, successes / trials))
  const z2 = z * z
  const denominator = 1 + z2 / trials
  const center = (p + z2 / (2 * trials)) / denominator
  const margin = (z * Math.sqrt((p * (1 - p)) / trials + z2 / (4 * trials * trials))) / denominator
  return [Math.max(0, center - margin), Math.min(1, center + margin)]
}

export function pickVariant(experimentKey: string, subjectKey: string, variants: ExperimentVariant[]): string {
  const total = variants.reduce((sum, variant) => sum + variant.weight, 0)
  if (total <= 0) {
    throw new FlagsError(FLAGS_ERRORS.EXPERIMENT_INVALID, {
      field: "variants",
      hint: "Aucune variante n'a de poids positif.",
    })
  }
  const hash = createHash("sha256").update(`${experimentKey}:${subjectKey}`).digest()
  const point = (hash.readUInt32BE(0) / 0x1_0000_0000) * total
  let cumulative = 0
  for (const variant of variants) {
    cumulative += variant.weight
    if (point < cumulative) return variant.key
  }
  return variants[variants.length - 1].key
}

export class ExperimentService {
  constructor(
    private readonly adapter: FlagsAdapter,
    private readonly config: FlagsConfig,
    private readonly deps: ExperimentServiceDeps,
  ) {}

  private iso(): string {
    return new Date(this.deps.now()).toISOString()
  }

  private async findAccessible(idOrKey: string, context: FlagsOperationContext): Promise<Experiment> {
    const byId = await this.adapter.collections.experiments.findById(idOrKey)
    if (byId) {
      assertRecordTenant(this.config, byId, context)
      return byId
    }
    const matches = await this.adapter.collections.experiments.findMany({key: idOrKey})
    const tenantId = scopeTenant(this.config, context)
    const selected = this.config.multiTenant
      ? matches.find(item => item.tenantId === tenantId)
      : matches.find(item => item.tenantId === tenantId) ?? matches.find(item => item.tenantId == null) ?? (matches.length === 1 ? matches[0] : undefined)
    if (!selected) {
      if (matches.length > 0) throw new FlagsError(FLAGS_ERRORS.TENANT_FORBIDDEN, {reason: "foreign-tenant"})
      throw new FlagsError(FLAGS_ERRORS.EXPERIMENT_NOT_FOUND, {experiment: idOrKey})
    }
    assertRecordTenant(this.config, selected, context)
    return selected
  }

  private validateGuardrails(guardrails: Guardrail[] | undefined): Guardrail[] {
    const list = guardrails ?? []
    if (!Array.isArray(list)) {
      throw new FlagsError(FLAGS_ERRORS.EXPERIMENT_INVALID, {field: "guardrails"})
    }
    for (const guardrail of list) {
      if (!guardrail || typeof guardrail !== "object") {
        throw new FlagsError(FLAGS_ERRORS.EXPERIMENT_INVALID, {field: "guardrails"})
      }
      if (guardrail.metric !== undefined && !String(guardrail.metric).trim()) {
        throw new FlagsError(FLAGS_ERRORS.EXPERIMENT_INVALID, {field: "guardrails.metric"})
      }
      if (guardrail.minConversionRate !== undefined
        && (!Number.isFinite(guardrail.minConversionRate) || guardrail.minConversionRate < 0 || guardrail.minConversionRate > 1)) {
        throw new FlagsError(FLAGS_ERRORS.EXPERIMENT_INVALID, {field: "guardrails.minConversionRate"})
      }
      if (guardrail.maxDropPercent !== undefined
        && (!Number.isFinite(guardrail.maxDropPercent) || guardrail.maxDropPercent < 0 || guardrail.maxDropPercent > 100)) {
        throw new FlagsError(FLAGS_ERRORS.EXPERIMENT_INVALID, {field: "guardrails.maxDropPercent"})
      }
      if (guardrail.minConversionRate === undefined && guardrail.maxDropPercent === undefined) {
        throw new FlagsError(FLAGS_ERRORS.EXPERIMENT_INVALID, {
          field: "guardrails",
          hint: "Chaque garde-fou exige minConversionRate ou maxDropPercent.",
        })
      }
    }
    return list.map(guardrail => ({...guardrail}))
  }

  private validateMetrics(input: ExperimentInput["metrics"]): Experiment["metrics"] {
    const defaultMetric = this.config.experiments.conversions.primaryMetric
    const metrics = input ?? [{key: defaultMetric, name: defaultMetric, isPrimary: true}]
    if (!Array.isArray(metrics) || metrics.length === 0) {
      throw new FlagsError(FLAGS_ERRORS.EXPERIMENT_INVALID, {field: "metrics"})
    }
    const seen = new Set<string>()
    for (const metric of metrics) {
      if (!metric || typeof metric.key !== "string" || !metric.key.trim()) {
        throw new FlagsError(FLAGS_ERRORS.EXPERIMENT_INVALID, {field: "metrics.key"})
      }
      if (seen.has(metric.key)) {
        throw new FlagsError(FLAGS_ERRORS.EXPERIMENT_INVALID, {field: "metrics.key", key: metric.key})
      }
      seen.add(metric.key)
    }
    if (!metrics.some(metric => metric.isPrimary)) metrics[0].isPrimary = true
    return metrics.map(metric => ({...metric}))
  }

  async create(input: ExperimentInput, context: FlagsOperationContext = {}): Promise<Experiment> {
    ensureCapability(this.config, "experiments")
    const key = String(input.key ?? "").trim()
    if (!key) throw new FlagsError(FLAGS_ERRORS.EXPERIMENT_INVALID, {field: "key"})
    if (!input.flagKey || !String(input.flagKey).trim()) {
      throw new FlagsError(FLAGS_ERRORS.EXPERIMENT_INVALID, {field: "flagKey"})
    }
    validateAllocation(input.variants ?? [])
    const guardrails = this.validateGuardrails(input.guardrails)
    const metrics = this.validateMetrics(input.metrics)
    const tenantId = scopeTenant(this.config, context, input.tenantId)
    const flags = await this.adapter.collections.flags.findMany({key: input.flagKey})
    const flag = flags.find(item => (item.tenantId ?? null) === tenantId)
      ?? (this.config.multiTenant ? undefined : flags.find(item => item.tenantId == null))
    if (!flag) throw new FlagsError(FLAGS_ERRORS.FLAG_NOT_FOUND, {flag: input.flagKey})
    assertRecordTenant(this.config, flag, context)
    const duplicate = (await this.adapter.collections.experiments.findMany({key}))
      .find(experiment => (experiment.tenantId ?? null) === tenantId)
    if (duplicate) throw new FlagsError(FLAGS_ERRORS.EXPERIMENT_CONFLICT, {key, tenantId})
    const total = await this.adapter.collections.experiments.count({tenantId})
    if (total >= this.config.quotas.maxExperiments) {
      throw new FlagsError(FLAGS_ERRORS.QUOTA_EXCEEDED, {
        dimension: "maxExperiments",
        limit: this.config.quotas.maxExperiments,
      })
    }
    const timestamp = this.iso()
    const experiment = await this.adapter.collections.experiments.create({
      id: randomUUID(),
      tenantId,
      key,
      name: input.name,
      hypothesis: input.hypothesis,
      flagKey: input.flagKey,
      status: "draft",
      variants: input.variants.map(variant => ({...variant})),
      metrics,
      guardrails,
      metricEvents: [],
      pulledVariants: [],
      version: 1,
      decision: null,
      createdAt: timestamp,
      updatedAt: timestamp,
    })
    await this.deps.audit.record({
      action: "experiment.create",
      resource: "experiment",
      resourceId: experiment.id,
      detail: {key: experiment.key, flagKey: experiment.flagKey, variants: experiment.variants.map(variant => variant.key)},
      context,
      tenantId,
    })
    return experiment
  }

  async start(idOrKey: string, context: FlagsOperationContext = {}): Promise<Experiment> {
    ensureCapability(this.config, "experiments")
    const experiment = await this.findAccessible(idOrKey, context)
    if (experiment.status !== "draft") {
      throw new FlagsError(FLAGS_ERRORS.EXPERIMENT_STATE, {experiment: experiment.key, status: experiment.status})
    }
    const timestamp = this.iso()
    const updated = (await this.adapter.collections.experiments.update(experiment.id, {
      status: "running",
      startedAt: timestamp,
      version: experiment.version + 1,
      updatedAt: timestamp,
    }))!
    await this.deps.audit.record({
      action: "experiment.start",
      resource: "experiment",
      resourceId: updated.id,
      detail: {key: updated.key, version: updated.version},
      context,
      tenantId: updated.tenantId ?? null,
    })
    await this.deps.emit("ExperimentStarted", {
      experimentId: updated.id,
      key: updated.key,
      flagKey: updated.flagKey,
      variants: updated.variants.map(variant => variant.key),
      version: updated.version,
    }, eventContextOf(context, updated.tenantId ?? null))
    this.deps.invalidate(updated.flagKey)
    return updated
  }

  async stop(idOrKey: string, reason = "manual", context: FlagsOperationContext = {}): Promise<Experiment> {
    ensureCapability(this.config, "experiments")
    const experiment = await this.findAccessible(idOrKey, context)
    if (experiment.status === "stopped" || experiment.status === "decided") {
      throw new FlagsError(FLAGS_ERRORS.EXPERIMENT_STATE, {experiment: experiment.key, status: experiment.status})
    }
    const timestamp = this.iso()
    const updated = (await this.adapter.collections.experiments.update(experiment.id, {
      status: "stopped",
      stoppedAt: timestamp,
      stoppedReason: reason,
      version: experiment.version + 1,
      updatedAt: timestamp,
    }))!
    await this.deps.audit.record({
      action: "experiment.stop",
      resource: "experiment",
      resourceId: updated.id,
      detail: {key: updated.key, reason},
      context,
      tenantId: updated.tenantId ?? null,
    })
    await this.deps.emit("ExperimentStopped", {
      experimentId: updated.id,
      key: updated.key,
      flagKey: updated.flagKey,
      reason,
      version: updated.version,
    }, eventContextOf(context, updated.tenantId ?? null))
    this.deps.invalidate(updated.flagKey)
    return updated
  }

  async recordMetrics(
    idOrKey: string,
    events: MetricEvent[],
    context: FlagsOperationContext = {},
  ): Promise<{experiment: Experiment; results: ExperimentResults; guardrailViolated: boolean; stopped: boolean}> {
    ensureCapability(this.config, "experiments")
    const experiment = await this.findAccessible(idOrKey, context)
    if (experiment.status === "draft" || experiment.status === "decided") {
      throw new FlagsError(FLAGS_ERRORS.EXPERIMENT_STATE, {experiment: experiment.key, status: experiment.status})
    }
    if (!Array.isArray(events)) {
      throw new FlagsError(FLAGS_ERRORS.EXPERIMENT_INVALID, {field: "events"})
    }
    const metrics = new Set(experiment.metrics.map(metric => metric.key))
    const primary = experiment.metrics.find(metric => metric.isPrimary)?.key ?? experiment.metrics[0]?.key ?? this.config.experiments.conversions.primaryMetric
    const timestamp = this.iso()
    const appended: MetricEvent[] = []
    for (const event of events) {
      if (!event || typeof event !== "object") {
        throw new FlagsError(FLAGS_ERRORS.EXPERIMENT_INVALID, {field: "events"})
      }
      if (!experiment.variants.some(variant => variant.key === event.variantKey)) {
        throw new FlagsError(FLAGS_ERRORS.EXPERIMENT_INVALID, {field: "events.variantKey", variant: event.variantKey})
      }
      const metric = event.metric || primary
      if (!metrics.has(metric)) {
        throw new FlagsError(FLAGS_ERRORS.EXPERIMENT_INVALID, {field: "events.metric", metric})
      }
      const value = event.value === undefined ? 1 : Number(event.value)
      if (!Number.isFinite(value)) {
        throw new FlagsError(FLAGS_ERRORS.EXPERIMENT_INVALID, {field: "events.value"})
      }
      appended.push({
        subjectId: event.subjectId,
        subjectKey: event.subjectKey,
        variantKey: event.variantKey,
        metric,
        value,
        at: event.at ?? timestamp,
      })
    }
    let updated = (await this.adapter.collections.experiments.update(experiment.id, {
      metricEvents: [...experiment.metricEvents, ...appended],
      version: experiment.version + 1,
      updatedAt: timestamp,
    }))!
    await this.deps.audit.record({
      action: "experiment.metrics",
      resource: "experiment",
      resourceId: updated.id,
      detail: {key: updated.key, ingested: appended.length},
      context,
      tenantId: updated.tenantId ?? null,
    })

    let results = await this.computeResults(updated)
    let stopped = false
    const violations = results.guardrails.filter(entry => entry.violated)
    if (violations.length > 0) {
      for (const violation of violations) {
        await this.deps.emit("GuardrailViolated", {
          experimentId: updated.id,
          experimentKey: updated.key,
          flagKey: updated.flagKey,
          guardrail: violation.guardrail.metric ?? results.metric,
          variantKey: violation.variantKey ?? null,
          detail: violation.detail ?? null,
        }, eventContextOf(context, updated.tenantId ?? null))
      }
      if (this.config.experiments.guardrails.enabled && this.config.experiments.guardrails.autoStop) {
        const pulled = [...new Set(violations.map(entry => entry.variantKey).filter((key): key is string => Boolean(key)))]
        const variants = await this.adapter.collections.variants.findMany({flagKey: updated.flagKey})
        for (const key of pulled) {
          const variant = variants.find(item =>
            item.key === key && (item.tenantId ?? null) === (updated.tenantId ?? null),
          )
          if (variant) {
            await this.adapter.collections.variants.update(variant.id, {enabled: false, updatedAt: timestamp})
          }
        }
        updated = (await this.adapter.collections.experiments.update(updated.id, {
          status: "stopped",
          stoppedAt: timestamp,
          stoppedReason: `guardrail:${violations[0].guardrail.metric ?? results.metric}`,
          pulledVariants: [...new Set([...updated.pulledVariants, ...pulled])],
          version: updated.version + 1,
          updatedAt: timestamp,
        }))!
        stopped = true
        results = await this.computeResults(updated)
        await this.deps.audit.record({
          action: "experiment.guardrail",
          resource: "experiment",
          resourceId: updated.id,
          detail: {key: updated.key, pulledVariants: pulled, guardrail: violations[0].guardrail.metric ?? results.metric},
          context,
          tenantId: updated.tenantId ?? null,
        })
        await this.deps.emit("ExperimentStopped", {
          experimentId: updated.id,
          key: updated.key,
          flagKey: updated.flagKey,
          reason: updated.stoppedReason ?? "guardrail",
          version: updated.version,
        }, eventContextOf(context, updated.tenantId ?? null))
        this.deps.invalidate(updated.flagKey)
      }
    }
    return {experiment: updated, results, guardrailViolated: violations.length > 0, stopped}
  }

  private async computeResults(experiment: Experiment): Promise<ExperimentResults> {
    const confidenceLevel = this.config.experiments.defaultConfidenceLevel
    const primary = experiment.metrics.find(metric => metric.isPrimary)?.key ?? experiment.metrics[0]?.key ?? this.config.experiments.conversions.primaryMetric
    const exposures = (await this.adapter.collections.exposures.findMany({experimentId: experiment.id}))
    const exposedSubjects = new Map<string, Set<string>>()
    for (const variant of experiment.variants) exposedSubjects.set(variant.key, new Set())
    for (const exposure of exposures) {
      if (!exposedSubjects.has(exposure.variantKey)) exposedSubjects.set(exposure.variantKey, new Set())
      exposedSubjects.get(exposure.variantKey)!.add(exposure.subjectKey)
    }
    const conversionsFor = (metric: string, variantKey: string): number => experiment.metricEvents
      .filter(event => event.metric === metric && event.variantKey === variantKey)
      .reduce((sum, event) => sum + (event.value ?? 1), 0)
    const rateFor = (metric: string, variantKey: string): {exposures: number; conversions: number; rate: number} => {
      const count = exposedSubjects.get(variantKey)?.size ?? 0
      const conversions = conversionsFor(metric, variantKey)
      const rate = count > 0 ? conversions / count : 0
      return {exposures: count, conversions, rate}
    }
    const controlVariant = experiment.variants[0]?.key ?? ""
    const control = rateFor(primary, controlVariant)
    const variants: ExperimentVariantResult[] = experiment.variants.map(variant => {
      const stats = rateFor(primary, variant.key)
      const ci = wilsonInterval(stats.conversions, stats.exposures, confidenceLevel)
      const isControl = variant.key === controlVariant
      const lift = isControl || control.rate <= 0 ? null : (stats.rate - control.rate) / control.rate
      return {
        variantKey: variant.key,
        exposures: stats.exposures,
        conversions: stats.conversions,
        conversionRate: stats.rate,
        confidenceInterval: ci,
        liftVsControl: lift,
      }
    })
    const guardrails: ExperimentResults["guardrails"] = []
    for (const guardrail of experiment.guardrails) {
      const metric = guardrail.metric ?? primary
      const controlStats = rateFor(metric, controlVariant)
      for (const variant of experiment.variants) {
        if (variant.key === controlVariant) continue
        const stats = rateFor(metric, variant.key)
        let violated = false
        let detail: string | undefined
        if (guardrail.minConversionRate !== undefined && stats.rate < guardrail.minConversionRate) {
          violated = true
          detail = `Taux de conversion ${stats.rate.toFixed(4)} inférieur au minimum ${guardrail.minConversionRate}.`
        }
        if (guardrail.maxDropPercent !== undefined && controlStats.rate > 0) {
          const drop = ((controlStats.rate - stats.rate) / controlStats.rate) * 100
          if (drop > guardrail.maxDropPercent) {
            violated = true
            detail = `Baisse de ${drop.toFixed(2)}% supérieure au maximum ${guardrail.maxDropPercent}%.`
          }
        }
        guardrails.push({guardrail, violated, variantKey: variant.key, detail})
      }
    }
    return {
      experimentId: experiment.id,
      experimentKey: experiment.key,
      status: experiment.status,
      metric: primary,
      confidenceLevel,
      variants,
      controlVariant,
      guardrails,
      guardrailViolated: guardrails.some(entry => entry.violated),
    }
  }

  async results(idOrKey: string, context: FlagsOperationContext = {}): Promise<ExperimentResults> {
    ensureCapability(this.config, "experiments")
    const experiment = await this.findAccessible(idOrKey, context)
    return this.computeResults(experiment)
  }

  async list(
    context: FlagsOperationContext = {},
    filter: {status?: string; flagKey?: string} = {},
  ): Promise<Experiment[]> {
    ensureCapability(this.config, "experiments")
    const tenantId = scopeTenant(this.config, context)
    return (await this.adapter.collections.experiments.findMany({tenantId}))
      .filter(experiment => {
        if (filter.status && experiment.status !== filter.status) return false
        if (filter.flagKey && experiment.flagKey !== filter.flagKey) return false
        return true
      })
      .sort((left, right) => left.key.localeCompare(right.key))
  }

  async get(idOrKey: string, context: FlagsOperationContext = {}): Promise<Experiment> {
    ensureCapability(this.config, "experiments")
    return this.findAccessible(idOrKey, context)
  }

  async decide(idOrKey: string, input: DecideInput, context: FlagsOperationContext = {}): Promise<Experiment> {
    ensureCapability(this.config, "experiments")
    const experiment = await this.findAccessible(idOrKey, context)
    if (experiment.status === "draft" || experiment.status === "decided") {
      throw new FlagsError(FLAGS_ERRORS.EXPERIMENT_STATE, {experiment: experiment.key, status: experiment.status})
    }
    if (!input?.winningVariant || !experiment.variants.some(variant => variant.key === input.winningVariant)) {
      throw new FlagsError(FLAGS_ERRORS.EXPERIMENT_INVALID, {field: "winningVariant", variant: input?.winningVariant})
    }
    const promote = Boolean(input.promote)
    let rolloutId: string | null = null
    if (promote) {
      ensureCapability(this.config, "rollout")
      const rollout = await this.deps.rollouts.set({
        flagKey: experiment.flagKey,
        percentage: 100,
        variantKey: input.winningVariant,
        enabled: true,
        status: "active",
        tenantId: experiment.tenantId ?? undefined,
      }, context)
      rolloutId = rollout.id
    }
    const timestamp = this.iso()
    const traceId = randomUUID()
    let signature: string | null = null
    if (this.deps.hooks.list().some(hook => hook.vault?.sign)) {
      signature = await this.deps.hooks.sign({
        experimentKey: experiment.key,
        winningVariant: input.winningVariant,
        traceId,
      })
    }
    const decision: DecisionRecord = {
      winningVariant: input.winningVariant,
      rationale: input.rationale,
      decidedBy: input.actorId ?? context.actorId ?? null,
      decidedAt: timestamp,
      promoted: promote,
      rolloutId,
      traceId,
      signature,
    }
    const updated = (await this.adapter.collections.experiments.update(experiment.id, {
      status: "decided",
      decision,
      stoppedAt: experiment.stoppedAt ?? timestamp,
      version: experiment.version + 1,
      updatedAt: timestamp,
    }))!
    await this.deps.audit.record({
      action: "experiment.decide",
      resource: "experiment",
      resourceId: updated.id,
      detail: {
        key: updated.key,
        winningVariant: decision.winningVariant,
        promoted: promote,
        rolloutId,
        traceId,
      },
      context,
      tenantId: updated.tenantId ?? null,
    })
    await this.deps.emit("DecisionRecorded", {
      experimentId: updated.id,
      key: updated.key,
      flagKey: updated.flagKey,
      winningVariant: decision.winningVariant,
      promoted: promote,
      rolloutId,
      traceId,
      signature,
    }, eventContextOf(context, updated.tenantId ?? null))
    this.deps.invalidate(updated.flagKey)
    return updated
  }

  // -------------------------------------------------------------------------
  // A/B assignments and exposures
  // -------------------------------------------------------------------------

  async assign(
    experiment: Experiment,
    subjectKey: string,
    subjectId: string | null,
    context: FlagsOperationContext,
  ): Promise<{assignment: Assignment; created: boolean}> {
    const existing = await this.adapter.collections.assignments.findOne({
      experimentId: experiment.id,
      subjectKey,
    })
    if (existing) return {assignment: existing, created: false}
    if (experiment.status !== "running") {
      throw new FlagsError(FLAGS_ERRORS.EXPERIMENT_STATE, {experiment: experiment.key, status: experiment.status})
    }
    const variantKey = pickVariant(experiment.key, subjectKey, experiment.variants)
    const timestamp = this.iso()
    const assignment = await this.adapter.collections.assignments.create({
      id: randomUUID(),
      tenantId: experiment.tenantId ?? null,
      experimentId: experiment.id,
      experimentKey: experiment.key,
      flagKey: experiment.flagKey,
      subjectKey,
      subjectId,
      variantKey,
      version: experiment.version,
      assignedAt: timestamp,
      context: {
        tenantId: context.tenantId ?? null,
        correlationId: context.correlationId ?? null,
      },
      createdAt: timestamp,
      updatedAt: timestamp,
    })
    await this.deps.emit("AssignmentCreated", {
      assignmentId: assignment.id,
      experimentId: experiment.id,
      experimentKey: experiment.key,
      flagKey: experiment.flagKey,
      variantKey: assignment.variantKey,
      version: assignment.version,
    }, eventContextOf(context, assignment.tenantId ?? null))
    return {assignment, created: true}
  }

  async evaluateFlagExperiment(
    flag: Flag,
    context: EvaluationContext,
  ): Promise<{experiment: Experiment; assignment: Assignment; variantKey: string; value: unknown} | null> {
    if (!this.config.capabilities.includes("ab-testing") || !this.config.capabilities.includes("experiments")) {
      return null
    }
    const tenantId = flag.tenantId ?? null
    const experiments = (await this.adapter.collections.experiments.findMany({flagKey: flag.key, tenantId}))
      .filter(experiment => experiment.status === "running")
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
    if (experiments.length === 0) return null
    const experiment = experiments[0]
    const subjectKey = subjectKeyOf(context)
    if (!context.userId && !context.organizationId && !context.subjectId) return null
    const {assignment} = await this.assign(experiment, subjectKey, context.subjectId ?? context.userId ?? null, {
      actorId: context.actorId ?? null,
      tenantId: context.tenantId ?? null,
      correlationId: context.correlationId ?? null,
    })
    const variants = await this.adapter.collections.variants.findMany({flagKey: flag.key})
    const variant = variants.find(item =>
      item.key === assignment.variantKey
      && (item.tenantId ?? null) === tenantId
      && item.enabled,
    )
    const pulled = experiment.pulledVariants.includes(assignment.variantKey)
    if (pulled) return null
    return {
      experiment,
      assignment,
      variantKey: assignment.variantKey,
      value: variant ? variant.value : flag.defaultValue,
    }
  }

  async recordExposure(
    input: {
      flagKey: string
      variantKey: string
      subjectKey: string
      subjectId?: string | null
      context: Record<string, unknown>
      reason: string
      flagVersion: number
      value: unknown
      anonymous: boolean
      experimentId?: string | null
      experimentKey?: string | null
      tenantId?: string | null
    },
    context: FlagsOperationContext = {},
  ): Promise<Exposure> {
    ensureCapability(this.config, "ab-testing")
    const tenantId = input.tenantId ?? context.tenantId ?? null
    const total = await this.adapter.collections.exposures.count()
    if (total >= this.config.quotas.maxExposures) {
      throw new FlagsError(FLAGS_ERRORS.QUOTA_EXCEEDED, {
        dimension: "maxExposures",
        limit: this.config.quotas.maxExposures,
      })
    }
    let storedContext: Record<string, unknown> = {...input.context}
    if (this.deps.hooks.list().some(hook => hook.vault?.encrypt)) {
      const encrypted = await this.deps.hooks.encrypt(input.context, {tenantId, purpose: "flags.exposure"})
      storedContext = encrypted && typeof encrypted === "object" && !Array.isArray(encrypted)
        ? encrypted as Record<string, unknown>
        : {ciphertext: encrypted}
    }
    const timestamp = this.iso()
    const exposure = await this.adapter.collections.exposures.create({
      id: randomUUID(),
      tenantId,
      experimentId: input.experimentId ?? null,
      experimentKey: input.experimentKey ?? null,
      flagKey: input.flagKey,
      variantKey: input.variantKey,
      subjectKey: input.subjectKey,
      subjectId: input.subjectId ?? null,
      context: storedContext,
      reason: input.reason,
      flagVersion: input.flagVersion,
      value: input.value,
      anonymous: input.anonymous,
      createdAt: timestamp,
      updatedAt: timestamp,
    })
    await this.deps.emit("ExposureRecorded", {
      exposureId: exposure.id,
      flagKey: exposure.flagKey,
      variantKey: exposure.variantKey,
      reason: exposure.reason,
      flagVersion: exposure.flagVersion,
      experimentId: exposure.experimentId ?? null,
      experimentKey: exposure.experimentKey ?? null,
    }, eventContextOf(context, tenantId))
    try {
      await this.deps.hooks.exportExposures([exposure])
    } catch {
      // Consumer failures are retried by the host queue (outbox/DLQ); the
      // exposure itself is already persisted and must not fail evaluation.
    }
    return exposure
  }

  async listAssignments(
    context: FlagsOperationContext = {},
    filter: {experimentId?: string; experimentKey?: string; flagKey?: string; limit?: number} = {},
  ): Promise<Assignment[]> {
    ensureCapability(this.config, "ab-testing")
    const tenantId = scopeTenant(this.config, context)
    const items = (await this.adapter.collections.assignments.findMany({tenantId})).filter(assignment => {
      if (filter.experimentId && assignment.experimentId !== filter.experimentId) return false
      if (filter.experimentKey && assignment.experimentKey !== filter.experimentKey) return false
      if (filter.flagKey && assignment.flagKey !== filter.flagKey) return false
      return true
    }).sort((left, right) => left.assignedAt.localeCompare(right.assignedAt))
    return filter.limit && filter.limit > 0 ? items.slice(0, filter.limit) : items
  }

  async listExposures(
    context: FlagsOperationContext = {},
    filter: {experimentId?: string; experimentKey?: string; flagKey?: string; subjectKey?: string; limit?: number} = {},
  ): Promise<Exposure[]> {
    ensureCapability(this.config, "ab-testing")
    const tenantId = scopeTenant(this.config, context)
    const items = (await this.adapter.collections.exposures.findMany({tenantId})).filter(exposure => {
      if (filter.experimentId && exposure.experimentId !== filter.experimentId) return false
      if (filter.experimentKey && exposure.experimentKey !== filter.experimentKey) return false
      if (filter.flagKey && exposure.flagKey !== filter.flagKey) return false
      if (filter.subjectKey && exposure.subjectKey !== filter.subjectKey) return false
      return true
    }).sort((left, right) => left.createdAt.localeCompare(right.createdAt))
    if (filter.limit && filter.limit > 0) return items.slice(-filter.limit)
    return items
  }
}
