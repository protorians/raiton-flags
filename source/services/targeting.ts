import {randomUUID} from "node:crypto"
import type {
  FlagsAdapter,
  FlagsConfig,
  FlagsEmitter,
  FlagsOperationContext,
  RuleCondition,
  RuleOperator,
  Segment,
  SegmentInput,
  TargetingRule,
  RuleInput,
} from "../types.ts"
import {FLAGS_ERRORS, FlagsError} from "../errors.ts"
import {validateConditions, validateRuleCondition} from "../config.ts"
import type {FlagsAuditService} from "./audit.ts"
import {assertRecordTenant, ensureCapability, eventContextOf, scopeTenant} from "./tenancy.ts"

export interface TargetingServiceDeps {
  audit: FlagsAuditService
  now: () => number
  emit: FlagsEmitter
  invalidate: (flagKey: string) => void
  invalidateAll?: () => void
}

function looseEqual(actual: unknown, expected: unknown): boolean {
  if (actual === expected) return true
  if (actual === null || actual === undefined || expected === null || expected === undefined) return false
  if (typeof actual === "object" || typeof expected === "object") {
    try {
      return JSON.stringify(actual) === JSON.stringify(expected)
    } catch {
      return false
    }
  }
  return String(actual) === String(expected)
}

export function actualValue(condition: RuleCondition, context: FlagsOperationContext & {
  userId?: string | null
  organizationId?: string | null
  subjectId?: string | null
  attributes?: Record<string, unknown>
}): unknown {
  switch (condition.attribute) {
    case "userId":
      return context.userId ?? null
    case "organizationId":
      return context.organizationId ?? null
    case "tenantId":
      return context.tenantId ?? null
    case "subjectId":
      return context.subjectId ?? context.userId ?? null
    case "actorId":
      return context.actorId ?? null
    default: {
      const attribute = condition.attribute.startsWith("attributes.")
        ? condition.attribute.slice("attributes.".length)
        : condition.attribute
      const direct = context.attributes?.[attribute]
      if (direct !== undefined) return direct
      // Support nested attribute paths such as plan.tier.
      return attribute.split(".").reduce<unknown>((value, key) => {
        if (value && typeof value === "object") return (value as Record<string, unknown>)[key]
        return undefined
      }, context.attributes)
    }
  }
}

/** Evaluate a single operator. Throws FLAGS_RULE_INVALID for unsafe regex. */
export function evaluateOperator(actual: unknown, condition: RuleCondition): boolean {
  const operator = condition.operator as RuleOperator
  const value = condition.value
  const list = Array.isArray(condition.values)
    ? condition.values
    : Array.isArray(value)
      ? value
      : value !== undefined
        ? [value]
        : []
  switch (operator) {
    case "eq":
      return looseEqual(actual, value)
    case "neq":
      return !looseEqual(actual, value)
    case "in":
      return list.some(item => looseEqual(actual, item))
    case "not_in":
      return !list.some(item => looseEqual(actual, item))
    case "contains":
      if (Array.isArray(actual)) return actual.some(item => list.some(expected => looseEqual(item, expected)))
      return typeof actual === "string" && value !== undefined && actual.includes(String(value))
    case "starts_with":
      return typeof actual === "string" && value !== undefined && actual.startsWith(String(value))
    case "ends_with":
      return typeof actual === "string" && value !== undefined && actual.endsWith(String(value))
    case "gt":
    case "gte":
    case "lt":
    case "lte": {
      const left = Number(actual)
      const right = Number(value)
      if (!Number.isFinite(left) || !Number.isFinite(right)) return false
      if (operator === "gt") return left > right
      if (operator === "gte") return left >= right
      if (operator === "lt") return left < right
      return left <= right
    }
    case "exists":
      return actual !== undefined && actual !== null && actual !== ""
    case "not_exists":
      return actual === undefined || actual === null || actual === ""
    case "regex": {
      const pattern = String(value ?? "")
      if (pattern.length > 512 || /\([^)]*[+*][^)]*\)[+*{]/.test(pattern)) {
        throw new FlagsError(FLAGS_ERRORS.RULE_INVALID, {field: "operator", hint: "Expression régulière invalide ou risquée."})
      }
      let regex: RegExp
      try {
        regex = new RegExp(pattern, "u")
      } catch {
        throw new FlagsError(FLAGS_ERRORS.RULE_INVALID, {field: "operator", hint: "Expression régulière invalide."})
      }
      return actual !== undefined && actual !== null && regex.test(String(actual))
    }
    default:
      throw new FlagsError(FLAGS_ERRORS.RULE_INVALID, {field: "operator", hint: `Opérateur inconnu: ${String(condition.operator)}`})
  }
}

export function conditionMatches(
  condition: RuleCondition,
  context: Parameters<typeof actualValue>[1],
  membership: (segmentKey: string) => boolean,
): boolean {
  const attribute = condition.attribute
  if (attribute === "segment" || attribute === "segments") {
    const keys = (Array.isArray(condition.values)
      ? condition.values
      : Array.isArray(condition.value)
        ? condition.value
        : condition.value !== undefined
          ? [condition.value]
          : []).map(String)
    if (keys.length === 0) return false
    if (condition.operator === "not_in" || condition.operator === "neq") {
      return keys.every(key => !membership(key))
    }
    return keys.some(key => membership(key))
  }
  return evaluateOperator(actualValue(condition, context), condition)
}

type ConditionContext = Parameters<typeof actualValue>[1]

/** Targeting rules and segments with deterministic priority evaluation. */
export class TargetingService {
  constructor(
    private readonly adapter: FlagsAdapter,
    private readonly config: FlagsConfig,
    private readonly deps: TargetingServiceDeps,
  ) {}

  private iso(): string {
    return new Date(this.deps.now()).toISOString()
  }

  private async validateFlagExists(flagKey: string, tenantId: string | null, context: FlagsOperationContext): Promise<void> {
    const matches = await this.adapter.collections.flags.findMany({key: flagKey})
    const flag = this.config.multiTenant
      ? matches.find(item => item.tenantId === tenantId)
      : matches.find(item => item.tenantId === tenantId) ?? matches.find(item => item.tenantId == null)
    if (!flag) {
      throw new FlagsError(FLAGS_ERRORS.FLAG_NOT_FOUND, {flag: flagKey})
    }
    assertRecordTenant(this.config, flag, context)
  }

  // -------------------------------------------------------------------------
  // Rules
  // -------------------------------------------------------------------------

  async createRule(input: RuleInput, context: FlagsOperationContext = {}): Promise<TargetingRule> {
    ensureCapability(this.config, "targeting")
    if (!input.flagKey || !String(input.flagKey).trim()) {
      throw new FlagsError(FLAGS_ERRORS.RULE_INVALID, {field: "flagKey"})
    }
    const tenantId = scopeTenant(this.config, context, input.tenantId)
    await this.validateFlagExists(input.flagKey, tenantId, context)
    const conditions = input.conditions ?? []
    validateConditions(conditions)
    const segmentKeys = Array.isArray(input.segmentKeys) ? input.segmentKeys.map(String) : []
    if (segmentKeys.some(key => !key.trim())) {
      throw new FlagsError(FLAGS_ERRORS.RULE_INVALID, {field: "segmentKeys"})
    }
    const flags = await this.adapter.collections.flags.findMany({key: input.flagKey})
    const flag = flags.find(item => (item.tenantId ?? null) === tenantId)
    if (input.variantKey && flag && !flag.variantKeys.includes(input.variantKey)) {
      throw new FlagsError(FLAGS_ERRORS.RULE_INVALID, {field: "variantKey", variant: input.variantKey})
    }
    const ruleCount = (await this.adapter.collections.rules.findMany({flagKey: input.flagKey, tenantId})).length
    if (ruleCount >= this.config.flags.maxRulesPerFlag) {
      throw new FlagsError(FLAGS_ERRORS.QUOTA_EXCEEDED, {
        dimension: "maxRulesPerFlag",
        limit: this.config.flags.maxRulesPerFlag,
      })
    }
    const priority = input.priority === undefined ? 100 : Number(input.priority)
    if (!Number.isFinite(priority)) {
      throw new FlagsError(FLAGS_ERRORS.RULE_INVALID, {field: "priority"})
    }
    const timestamp = this.iso()
    const rule = await this.adapter.collections.rules.create({
      id: randomUUID(),
      tenantId,
      flagKey: input.flagKey,
      name: input.name,
      priority,
      enabled: input.enabled ?? true,
      combinator: input.combinator ?? "all",
      conditions,
      segmentKeys,
      variantKey: input.variantKey ?? null,
      value: input.value,
      hasValue: input.hasValue ?? input.value !== undefined,
      createdAt: timestamp,
      updatedAt: timestamp,
    })
    await this.deps.audit.record({
      action: "rule.create",
      resource: "targeting_rule",
      resourceId: rule.id,
      detail: {flagKey: rule.flagKey, priority: rule.priority},
      context,
      tenantId,
    })
    await this.deps.emit("RuleUpdated", {
      flagKey: rule.flagKey,
      ruleId: rule.id,
      operation: "create",
      priority: rule.priority,
    }, eventContextOf(context, tenantId))
    this.deps.invalidate(rule.flagKey)
    return rule
  }

  async updateRule(id: string, patch: Partial<RuleInput>, context: FlagsOperationContext = {}): Promise<TargetingRule> {
    ensureCapability(this.config, "targeting")
    const current = await this.adapter.collections.rules.findById(id)
    if (!current) throw new FlagsError(FLAGS_ERRORS.RULE_NOT_FOUND, {ruleId: id})
    assertRecordTenant(this.config, current, context)
    const conditions = patch.conditions ?? current.conditions
    validateConditions(conditions)
    if (patch.priority !== undefined && !Number.isFinite(patch.priority)) {
      throw new FlagsError(FLAGS_ERRORS.RULE_INVALID, {field: "priority"})
    }
    const updated = await this.adapter.collections.rules.update(current.id, {
      name: patch.name ?? current.name,
      priority: patch.priority ?? current.priority,
      enabled: patch.enabled ?? current.enabled,
      combinator: patch.combinator ?? current.combinator,
      conditions,
      segmentKeys: patch.segmentKeys ?? current.segmentKeys,
      variantKey: patch.variantKey === undefined ? current.variantKey : patch.variantKey,
      value: patch.value === undefined ? current.value : patch.value,
      hasValue: patch.hasValue ?? (patch.value !== undefined ? true : current.hasValue),
      updatedAt: this.iso(),
    })
    if (!updated) throw new FlagsError(FLAGS_ERRORS.RULE_NOT_FOUND, {ruleId: id})
    await this.deps.audit.record({
      action: "rule.update",
      resource: "targeting_rule",
      resourceId: updated.id,
      detail: {flagKey: updated.flagKey, changed: Object.keys(patch)},
      context,
      tenantId: updated.tenantId ?? null,
    })
    await this.deps.emit("RuleUpdated", {
      flagKey: updated.flagKey,
      ruleId: updated.id,
      operation: "update",
      priority: updated.priority,
    }, eventContextOf(context, updated.tenantId ?? null))
    this.deps.invalidate(updated.flagKey)
    return updated
  }

  async deleteRule(id: string, context: FlagsOperationContext = {}): Promise<{deleted: boolean; ruleId: string}> {
    ensureCapability(this.config, "targeting")
    const current = await this.adapter.collections.rules.findById(id)
    if (!current) throw new FlagsError(FLAGS_ERRORS.RULE_NOT_FOUND, {ruleId: id})
    assertRecordTenant(this.config, current, context)
    await this.adapter.collections.rules.delete(id)
    await this.deps.audit.record({
      action: "rule.delete",
      resource: "targeting_rule",
      resourceId: id,
      detail: {flagKey: current.flagKey},
      context,
      tenantId: current.tenantId ?? null,
    })
    await this.deps.emit("RuleUpdated", {
      flagKey: current.flagKey,
      ruleId: id,
      operation: "delete",
      priority: current.priority,
    }, eventContextOf(context, current.tenantId ?? null))
    this.deps.invalidate(current.flagKey)
    return {deleted: true, ruleId: id}
  }

  async getRule(id: string, context: FlagsOperationContext = {}): Promise<TargetingRule> {
    const rule = await this.adapter.collections.rules.findById(id)
    if (!rule) throw new FlagsError(FLAGS_ERRORS.RULE_NOT_FOUND, {ruleId: id})
    assertRecordTenant(this.config, rule, context)
    return rule
  }

  async listRules(
    flagKey: string,
    context: FlagsOperationContext = {},
    filter: {enabled?: boolean} = {},
  ): Promise<TargetingRule[]> {
    const tenantId = scopeTenant(this.config, context)
    return (await this.adapter.collections.rules.findMany({flagKey, tenantId}))
      .filter(rule => filter.enabled === undefined || rule.enabled === filter.enabled)
      .sort((left, right) => {
        if (left.priority !== right.priority) return left.priority - right.priority
        return left.createdAt.localeCompare(right.createdAt)
      })
  }

  // -------------------------------------------------------------------------
  // Segments
  // -------------------------------------------------------------------------

  async createSegment(input: SegmentInput, context: FlagsOperationContext = {}): Promise<Segment> {
    ensureCapability(this.config, "targeting")
    const key = String(input.key ?? "").trim()
    if (!key) throw new FlagsError(FLAGS_ERRORS.SEGMENT_INVALID, {field: "key"})
    const rules = input.rules ?? []
    validateConditions(rules, "rules")
    const tenantId = scopeTenant(this.config, context, input.tenantId)
    const duplicate = (await this.adapter.collections.segments.findMany({key})).find(segment => (segment.tenantId ?? null) === tenantId)
    if (duplicate) throw new FlagsError(FLAGS_ERRORS.SEGMENT_CONFLICT, {key, tenantId})
    const total = await this.adapter.collections.segments.count({tenantId})
    if (total >= this.config.quotas.maxSegments) {
      throw new FlagsError(FLAGS_ERRORS.QUOTA_EXCEEDED, {dimension: "maxSegments", limit: this.config.quotas.maxSegments})
    }
    const timestamp = this.iso()
    const segment = await this.adapter.collections.segments.create({
      id: randomUUID(),
      tenantId,
      key,
      name: input.name,
      description: input.description,
      combinator: input.combinator ?? "all",
      rules,
      version: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
    })
    this.deps.invalidateAll?.()
    await this.deps.audit.record({
      action: "segment.create",
      resource: "segment",
      resourceId: segment.id,
      detail: {key: segment.key, version: segment.version},
      context,
      tenantId,
    })
    return segment
  }

  async updateSegment(idOrKey: string, patch: Partial<SegmentInput>, context: FlagsOperationContext = {}): Promise<Segment> {
    ensureCapability(this.config, "targeting")
    const current = await this.resolveSegment(idOrKey, context)
    const rules = patch.rules ?? current.rules
    validateConditions(rules, "rules")
    const updated = await this.adapter.collections.segments.update(current.id, {
      name: patch.name ?? current.name,
      description: patch.description ?? current.description,
      combinator: patch.combinator ?? current.combinator,
      rules,
      version: current.version + 1,
      updatedAt: this.iso(),
    })
    if (!updated) throw new FlagsError(FLAGS_ERRORS.SEGMENT_NOT_FOUND, {segment: idOrKey})
    this.deps.invalidateAll?.()
    await this.deps.audit.record({
      action: "segment.update",
      resource: "segment",
      resourceId: updated.id,
      detail: {key: updated.key, version: updated.version},
      context,
      tenantId: updated.tenantId ?? null,
    })
    return updated
  }

  async deleteSegment(idOrKey: string, context: FlagsOperationContext = {}): Promise<{deleted: boolean; segmentKey: string}> {
    ensureCapability(this.config, "targeting")
    const current = await this.resolveSegment(idOrKey, context)
    await this.adapter.collections.segments.delete(current.id)
    this.deps.invalidateAll?.()
    await this.deps.audit.record({
      action: "segment.delete",
      resource: "segment",
      resourceId: current.id,
      detail: {key: current.key},
      context,
      tenantId: current.tenantId ?? null,
    })
    return {deleted: true, segmentKey: current.key}
  }

  private async resolveSegment(idOrKey: string, context: FlagsOperationContext): Promise<Segment> {
    const byId = await this.adapter.collections.segments.findById(idOrKey)
    if (byId) {
      assertRecordTenant(this.config, byId, context)
      return byId
    }
    const tenantId = scopeTenant(this.config, context)
    const matches = await this.adapter.collections.segments.findMany({key: idOrKey})
    const selected = matches.find(segment => (segment.tenantId ?? null) === tenantId)
      ?? (this.config.multiTenant ? undefined : matches.find(segment => segment.tenantId == null))
    if (!selected) throw new FlagsError(FLAGS_ERRORS.SEGMENT_NOT_FOUND, {segment: idOrKey})
    assertRecordTenant(this.config, selected, context)
    return selected
  }

  async getSegment(idOrKey: string, context: FlagsOperationContext = {}): Promise<Segment> {
    return this.resolveSegment(idOrKey, context)
  }

  async listSegments(context: FlagsOperationContext = {}): Promise<Segment[]> {
    const tenantId = scopeTenant(this.config, context)
    return (await this.adapter.collections.segments.findMany({tenantId}))
      .sort((left, right) => left.key.localeCompare(right.key))
  }

  // -------------------------------------------------------------------------
  // Evaluation
  // -------------------------------------------------------------------------

  private async findSegment(key: string, tenantId: string | null): Promise<Segment | null> {
    const matches = await this.adapter.collections.segments.findMany({key})
    const exact = matches.find(segment => (segment.tenantId ?? null) === tenantId)
    if (exact) return exact
    if (!this.config.multiTenant) return matches.find(segment => segment.tenantId == null) ?? null
    return null
  }

  async isMember(
    segmentKey: string,
    context: ConditionContext,
    tenantId: string | null = null,
    seen: Set<string> = new Set(),
  ): Promise<boolean> {
    if (!segmentKey || seen.has(segmentKey)) return false
    const segment = await this.findSegment(segmentKey, tenantId)
    if (!segment) return false
    const nextSeen = new Set(seen)
    nextSeen.add(segmentKey)
    return this.conditionsMatch(segment.rules, segment.combinator, context, tenantId, nextSeen)
  }

  async conditionsMatch(
    conditions: RuleCondition[],
    combinator: "all" | "any",
    context: ConditionContext,
    tenantId: string | null,
    seen: Set<string> = new Set(),
  ): Promise<boolean> {
    if (!Array.isArray(conditions) || conditions.length === 0) return true
    const results: boolean[] = []
    for (const condition of conditions) {
      results.push(conditionMatches(condition, context, key => {
        // Membership is async; handled in the dedicated async path below.
        return false
      }))
      if (condition.attribute === "segment" || condition.attribute === "segments") {
        const keys = (Array.isArray(condition.values)
          ? condition.values
          : Array.isArray(condition.value)
            ? condition.value
            : condition.value !== undefined
              ? [condition.value]
              : []).map(String)
        const membership: boolean[] = []
        for (const key of keys) {
          membership.push(await this.isMember(key, context, tenantId, seen))
        }
        const any = membership.some(Boolean)
        results[results.length - 1] = condition.operator === "not_in" || condition.operator === "neq"
          ? membership.every(value => !value)
          : any
      }
    }
    return combinator === "any" ? results.some(Boolean) : results.every(Boolean)
  }

  async matchRules(
    flagKey: string,
    tenantId: string | null,
    context: ConditionContext,
  ): Promise<{rule: TargetingRule; reason: "rule" | "segment"} | null> {
    const rules = (await this.adapter.collections.rules.findMany({flagKey, tenantId}))
      .filter(rule => rule.enabled)
      .sort((left, right) => {
        if (left.priority !== right.priority) return left.priority - right.priority
        return left.createdAt.localeCompare(right.createdAt)
      })
    for (const rule of rules) {
      let matched = true
      if (rule.segmentKeys.length > 0) {
        let anySegment = false
        for (const key of rule.segmentKeys) {
          if (await this.isMember(key, context, tenantId)) {
            anySegment = true
            break
          }
        }
        if (!anySegment) matched = false
      }
      if (matched) {
        matched = await this.conditionsMatch(rule.conditions, rule.combinator, context, tenantId)
      }
      if (matched) {
        const segmentOnly = rule.segmentKeys.length > 0 && rule.conditions.length === 0
        const segmentCondition = rule.conditions.some(condition =>
          condition.attribute === "segment" || condition.attribute === "segments",
        )
        return {
          rule,
          reason: segmentOnly || (segmentCondition && rule.conditions.every(condition =>
            condition.attribute === "segment" || condition.attribute === "segments",
          )) ? "segment" : "rule",
        }
      }
    }
    return null
  }
}
