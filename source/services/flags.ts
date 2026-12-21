import {randomUUID} from "node:crypto"
import type {
  Flag,
  FlagInput,
  FlagStatus,
  FlagType,
  FlagUpdateInput,
  FlagsAdapter,
  FlagsConfig,
  FlagsEmitter,
  FlagsOperationContext,
  Variant,
  VariantInput,
} from "../types.ts"
import {FLAGS_ERRORS, FlagsError} from "../errors.ts"
import {validateFlagValue} from "../config.ts"
import type {FlagsAuditService} from "./audit.ts"
import type {FlagsHookRegistry} from "./hooks.ts"
import {assertRecordTenant, ensureCapability, eventContextOf, scopeTenant} from "./tenancy.ts"

const FLAG_TYPES: readonly FlagType[] = ["boolean", "string", "number", "json"]
const KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/

export interface FlagServiceDeps {
  audit: FlagsAuditService
  hooks: FlagsHookRegistry
  now: () => number
  emit: FlagsEmitter
  invalidate: (flagKey: string) => void
}

/** Typed flag management: validation, variants, versioning, audit and events. */
export class FlagService {
  constructor(
    private readonly adapter: FlagsAdapter,
    private readonly config: FlagsConfig,
    private readonly deps: FlagServiceDeps,
  ) {}

  private iso(): string {
    return new Date(this.deps.now()).toISOString()
  }

  private validateVariants(type: FlagType, input: VariantInput[] | undefined, flagKey: string): VariantInput[] {
    const variants = input ?? []
    if (!Array.isArray(variants)) {
      throw new FlagsError(FLAGS_ERRORS.FLAG_INVALID, {field: "variants"})
    }
    if (variants.length > this.config.flags.maxVariants) {
      throw new FlagsError(FLAGS_ERRORS.QUOTA_EXCEEDED, {
        dimension: "maxVariants",
        limit: this.config.flags.maxVariants,
        flagKey,
      })
    }
    const seen = new Set<string>()
    for (const variant of variants) {
      if (!variant || typeof variant.key !== "string" || !variant.key.trim()) {
        throw new FlagsError(FLAGS_ERRORS.FLAG_INVALID, {field: "variants.key"})
      }
      if (seen.has(variant.key)) {
        throw new FlagsError(FLAGS_ERRORS.FLAG_INVALID, {field: "variants.key", key: variant.key})
      }
      seen.add(variant.key)
      if (variant.value === undefined) {
        throw new FlagsError(FLAGS_ERRORS.FLAG_INVALID, {field: "variants.value", key: variant.key})
      }
      validateFlagValue(type, variant.value, `variants.${variant.key}.value`)
      if (variant.weight !== undefined && (!Number.isFinite(variant.weight) || variant.weight < 0 || variant.weight > 100)) {
        throw new FlagsError(FLAGS_ERRORS.FLAG_INVALID, {field: "variants.weight", key: variant.key})
      }
    }
    return variants
  }

  private async findAccessible(keyOrId: string, context: FlagsOperationContext): Promise<Flag | null> {
    const byId = await this.adapter.collections.flags.findById(keyOrId)
    if (byId) {
      assertRecordTenant(this.config, byId, context)
      return byId
    }
    const matches = await this.adapter.collections.flags.findMany({key: keyOrId})
    if (!matches.length) return null
    const tenant = scopeTenant(this.config, context)
    let selected: Flag | undefined
    if (this.config.multiTenant) {
      selected = matches.find(flag => flag.tenantId === tenant)
    } else if (tenant) {
      selected = matches.find(flag => flag.tenantId === tenant) ?? matches.find(flag => flag.tenantId == null)
    } else {
      selected = matches.find(flag => flag.tenantId == null) ?? (matches.length === 1 ? matches[0] : undefined)
    }
    if (!selected) {
      throw new FlagsError(FLAGS_ERRORS.TENANT_FORBIDDEN, {reason: "foreign-tenant"})
    }
    assertRecordTenant(this.config, selected, context)
    return selected
  }

  private async requireFlag(keyOrId: string, context: FlagsOperationContext): Promise<Flag> {
    const flag = await this.findAccessible(keyOrId, context)
    if (!flag) throw new FlagsError(FLAGS_ERRORS.FLAG_NOT_FOUND, {flag: keyOrId})
    return flag
  }

  private async saveVariants(flag: Flag, input: VariantInput[], timestamp: string): Promise<void> {
    const existing = await this.adapter.collections.variants.findMany({flagKey: flag.key})
    for (const variant of existing.filter(item => item.tenantId === flag.tenantId)) {
      await this.adapter.collections.variants.delete(variant.id)
    }
    for (const variant of input) {
      await this.adapter.collections.variants.create({
        id: randomUUID(),
        tenantId: flag.tenantId ?? null,
        flagKey: flag.key,
        key: variant.key,
        name: variant.name,
        description: variant.description,
        value: variant.value,
        weight: variant.weight,
        enabled: variant.enabled ?? true,
        createdAt: timestamp,
        updatedAt: timestamp,
      })
    }
  }

  async create(input: FlagInput, context: FlagsOperationContext = {}): Promise<Flag> {
    ensureCapability(this.config, "targeting")
    const key = String(input.key ?? "").trim()
    if (!key || !KEY_PATTERN.test(key)) {
      throw new FlagsError(FLAGS_ERRORS.FLAG_INVALID, {field: "key", key: input.key})
    }
    const type = (input.type ?? "boolean") as FlagType
    if (!FLAG_TYPES.includes(type)) {
      throw new FlagsError(FLAGS_ERRORS.FLAG_INVALID, {field: "type", type})
    }
    const owner = input.owner?.trim() || (this.config.flags.requireOwner ? "" : "system")
    if (!owner) {
      throw new FlagsError(FLAGS_ERRORS.FLAG_INVALID, {field: "owner", hint: "Le propriétaire est requis."})
    }
    const tenantId = scopeTenant(this.config, context, input.tenantId)
    const duplicate = (await this.adapter.collections.flags.findMany({key})).find(flag => (flag.tenantId ?? null) === tenantId)
    if (duplicate) {
      throw new FlagsError(FLAGS_ERRORS.FLAG_CONFLICT, {key, tenantId})
    }
    const total = await this.adapter.collections.flags.count()
    if (total >= this.config.quotas.maxFlags) {
      throw new FlagsError(FLAGS_ERRORS.QUOTA_EXCEEDED, {dimension: "maxFlags", limit: this.config.quotas.maxFlags})
    }
    const perTenantLimit = this.config.quotas.maxFlagsPerTenant
    if (perTenantLimit !== null) {
      const tenantCount = await this.adapter.collections.flags.count({tenantId})
      if (tenantCount >= perTenantLimit) {
        throw new FlagsError(FLAGS_ERRORS.QUOTA_EXCEEDED, {dimension: "maxFlagsPerTenant", limit: perTenantLimit, tenantId})
      }
    }
    const defaultValue = input.defaultValue === undefined ? this.config.flags.defaultFallback[type] : input.defaultValue
    const fallbackValue = input.fallbackValue === undefined ? this.config.flags.defaultFallback[type] : input.fallbackValue
    validateFlagValue(type, defaultValue, "defaultValue")
    validateFlagValue(type, fallbackValue, "fallbackValue")
    const variants = this.validateVariants(type, input.variants, key)
    if (input.defaultVariantKey && !variants.some(variant => variant.key === input.defaultVariantKey)) {
      throw new FlagsError(FLAGS_ERRORS.FLAG_INVALID, {field: "defaultVariantKey", hint: "Variante par défaut inconnue."})
    }
    const timestamp = this.iso()
    const variantKeys = variants.map(variant => variant.key)
    let signature: string | null = null
    if (this.deps.hooks.list().some(hook => hook.vault?.sign)) {
      signature = await this.deps.hooks.sign({key, type, version: 1, defaultValue, status: input.status ?? "active"})
    }
    const flag = await this.adapter.transaction(async tx => {
      const created = await tx.collections.flags.create({
        id: randomUUID(),
        tenantId,
        key,
        name: input.name,
        description: input.description,
        type,
        status: (input.status ?? "active") as FlagStatus,
        owner,
        defaultValue,
        fallbackValue,
        variantKeys,
        defaultVariantKey: input.defaultVariantKey ?? null,
        version: 1,
        createdBy: context.actorId ?? null,
        updatedBy: context.actorId ?? null,
        metadata: input.metadata,
        signature,
        createdAt: timestamp,
        updatedAt: timestamp,
      })
      await this.saveVariants(created, variants, timestamp)
      return created
    })
    await this.deps.audit.record({
      action: "flag.create",
      resource: "flag",
      resourceId: flag.id,
      detail: {key, type, version: flag.version, status: flag.status},
      context,
      tenantId,
    })
    await this.deps.emit("FlagCreated", {
      flagId: flag.id,
      key: flag.key,
      type: flag.type,
      version: flag.version,
      owner: flag.owner,
      status: flag.status,
    }, eventContextOf(context, tenantId))
    this.deps.invalidate(flag.key)
    return flag
  }

  async update(keyOrId: string, patch: FlagUpdateInput, context: FlagsOperationContext = {}): Promise<Flag> {
    ensureCapability(this.config, "targeting")
    const current = await this.requireFlag(keyOrId, context)
    const type = current.type
    const defaultValue = patch.defaultValue === undefined ? current.defaultValue : patch.defaultValue
    const fallbackValue = patch.fallbackValue === undefined ? current.fallbackValue : patch.fallbackValue
    validateFlagValue(type, defaultValue, "defaultValue")
    validateFlagValue(type, fallbackValue, "fallbackValue")
    const variants = patch.variants === undefined
      ? null
      : this.validateVariants(type, patch.variants, current.key)
    const defaultVariantKey = patch.defaultVariantKey === undefined ? current.defaultVariantKey ?? null : patch.defaultVariantKey
    const availableVariantKeys = variants ? variants.map(variant => variant.key) : current.variantKeys
    if (defaultVariantKey && !availableVariantKeys.includes(defaultVariantKey)) {
      throw new FlagsError(FLAGS_ERRORS.FLAG_INVALID, {field: "defaultVariantKey", hint: "Variante par défaut inconnue."})
    }
    if (patch.owner !== undefined && !patch.owner.trim() && this.config.flags.requireOwner) {
      throw new FlagsError(FLAGS_ERRORS.FLAG_INVALID, {field: "owner"})
    }
    const timestamp = this.iso()
    const nextVersion = current.version + 1
    let signature = current.signature ?? null
    if (this.deps.hooks.list().some(hook => hook.vault?.sign)) {
      signature = await this.deps.hooks.sign({
        key: current.key,
        type,
        version: nextVersion,
        defaultValue,
        status: patch.status ?? current.status,
      })
    }
    const updated = await this.adapter.transaction(async tx => {
      const saved = await tx.collections.flags.update(current.id, {
        name: patch.name ?? current.name,
        description: patch.description ?? current.description,
        status: patch.status ?? current.status,
        owner: patch.owner ?? current.owner,
        defaultValue,
        fallbackValue,
        variantKeys: availableVariantKeys,
        defaultVariantKey,
        metadata: patch.metadata ?? current.metadata,
        version: nextVersion,
        updatedBy: context.actorId ?? null,
        signature,
        updatedAt: timestamp,
      })
      if (!saved) throw new FlagsError(FLAGS_ERRORS.FLAG_NOT_FOUND, {flag: keyOrId})
      if (variants) await this.saveVariants(saved, variants, timestamp)
      return saved
    })
    await this.deps.audit.record({
      action: "flag.update",
      resource: "flag",
      resourceId: updated.id,
      detail: {key: updated.key, version: updated.version, changed: Object.keys(patch)},
      context,
      tenantId: updated.tenantId ?? null,
    })
    await this.deps.emit("FlagUpdated", {
      flagId: updated.id,
      key: updated.key,
      version: updated.version,
      status: updated.status,
    }, eventContextOf(context, updated.tenantId ?? null))
    this.deps.invalidate(updated.key)
    return updated
  }

  async delete(keyOrId: string, context: FlagsOperationContext = {}): Promise<{deleted: boolean; flagKey: string; flagId: string}> {
    ensureCapability(this.config, "targeting")
    const flag = await this.requireFlag(keyOrId, context)
    await this.adapter.transaction(async tx => {
      const variants = await tx.collections.variants.findMany({flagKey: flag.key})
      for (const variant of variants.filter(item => item.tenantId === flag.tenantId)) {
        await tx.collections.variants.delete(variant.id)
      }
      const rules = await tx.collections.rules.findMany({flagKey: flag.key})
      for (const rule of rules.filter(item => item.tenantId === flag.tenantId)) {
        await tx.collections.rules.delete(rule.id)
      }
      const rollouts = await tx.collections.rollouts.findMany({flagKey: flag.key})
      for (const rollout of rollouts.filter(item => item.tenantId === flag.tenantId)) {
        await tx.collections.rollouts.delete(rollout.id)
      }
      const killSwitches = await tx.collections.killSwitches.findMany({flagKey: flag.key})
      for (const killSwitch of killSwitches.filter(item => item.tenantId === flag.tenantId)) {
        await tx.collections.killSwitches.delete(killSwitch.id)
      }
      await tx.collections.flags.delete(flag.id)
    })
    await this.deps.audit.record({
      action: "flag.delete",
      resource: "flag",
      resourceId: flag.id,
      detail: {key: flag.key, version: flag.version},
      context,
      tenantId: flag.tenantId ?? null,
    })
    await this.deps.emit("FlagDeleted", {
      flagId: flag.id,
      key: flag.key,
      version: flag.version,
    }, eventContextOf(context, flag.tenantId ?? null))
    this.deps.invalidate(flag.key)
    return {deleted: true, flagKey: flag.key, flagId: flag.id}
  }

  async get(keyOrId: string, context: FlagsOperationContext = {}): Promise<Flag> {
    return this.requireFlag(keyOrId, context)
  }

  async find(keyOrId: string, context: FlagsOperationContext = {}): Promise<Flag | null> {
    return this.findAccessible(keyOrId, context)
  }

  async list(
    context: FlagsOperationContext = {},
    filter: {status?: FlagStatus; type?: FlagType; search?: string} = {},
  ): Promise<Flag[]> {
    const tenantId = scopeTenant(this.config, context)
    const search = filter.search?.toLowerCase()
    return (await this.adapter.collections.flags.findMany({tenantId}))
      .filter(flag => {
        if (filter.status && flag.status !== filter.status) return false
        if (filter.type && flag.type !== filter.type) return false
        if (search && !`${flag.key} ${flag.name ?? ""} ${flag.description ?? ""} ${flag.owner}`.toLowerCase().includes(search)) return false
        return true
      })
      .sort((left, right) => left.key.localeCompare(right.key))
  }

  async variants(keyOrId: string, context: FlagsOperationContext = {}): Promise<Variant[]> {
    const flag = await this.requireFlag(keyOrId, context)
    return (await this.adapter.collections.variants.findMany({flagKey: flag.key}))
      .filter(variant => (variant.tenantId ?? null) === (flag.tenantId ?? null))
      .sort((left, right) => left.key.localeCompare(right.key))
  }
}
