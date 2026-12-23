import fs from "node:fs"
import path from "node:path"
import {MemoryFlagsAdapter} from "../adapters/memory.ts"
import {FlagsKernel, FlagsRuntime, createFlagsKernel} from "../kernel.ts"
import {
  CAPABILITY_DEFINITIONS,
  type ExperimentMetricDefinition,
  type RolloutStep,
  IMPLEMENTED_CAPABILITIES,
  type CapabilityId,
  type FlagType,
  type FlagsConfigInput,
  type Guardrail,
} from "../types.ts"
import {
  CONFIG_FILE,
  PRESETS,
  loadProjectConfig,
  presetConfig,
  resolveFlagsConfig,
  writeProjectConfig,
  type Preset,
} from "../config.ts"
import {planPersistence, writePersistence, type Dialect, type Orm} from "../persistence/generator.ts"
import {FLAGS_ERRORS, FlagsError, toFlagsError} from "../errors.ts"

export const CLI_MANIFEST_FILE = "raiton-flags.persistence.json"

export interface CliResult {
  code: number
  message?: string
  data?: unknown
}

function splitList(value: unknown): string[] | undefined {
  if (Array.isArray(value)) return value.map(String)
  if (typeof value !== "string" || !value.trim()) return undefined
  return value.split(",").map(item => item.trim()).filter(Boolean)
}

function parseJsonOption<T>(value: unknown, field: string): T | undefined {
  if (value === undefined || value === null || value === "") return undefined
  if (typeof value !== "string") return value as T
  try {
    return JSON.parse(value) as T
  } catch {
    throw new FlagsError(FLAGS_ERRORS.VALIDATION_FAILED, {
      field,
      hint: `La valeur de --${field} doit être un JSON valide.`,
    })
  }
}

function parseTypedValue(type: FlagType, raw: unknown): unknown {
  if (raw === undefined) return undefined
  if (typeof raw !== "string") return raw
  switch (type) {
    case "boolean":
      return raw === "true" || raw === "1"
    case "number": {
      const value = Number(raw)
      if (!Number.isFinite(value)) {
        throw new FlagsError(FLAGS_ERRORS.VALIDATION_FAILED, {field: "value", hint: "Nombre attendu."})
      }
      return value
    }
    case "json":
      try {
        return JSON.parse(raw)
      } catch {
        throw new FlagsError(FLAGS_ERRORS.VALIDATION_FAILED, {field: "value", hint: "JSON attendu."})
      }
    default:
      return raw
  }
}

function boolOption(value: unknown): boolean {
  return value === true || value === "true" || value === "1"
}

function failure(error: unknown): CliResult {
  const normalized = toFlagsError(error)
  return {
    code: normalized.status >= 500 ? 2 : 1,
    message: `${normalized.code}: ${normalized.message}`,
    data: normalized.toJSON(),
  }
}

function writeManifest(
  workdir: string,
  input: {orm: string; dialect: string; capabilities: string[]},
): string {
  const file = path.join(workdir, CLI_MANIFEST_FILE)
  fs.writeFileSync(file, `${JSON.stringify({
    schemaVersion: 1,
    generatorVersion: "0.1.0-beta.2",
    ...input,
    generatedAt: new Date().toISOString(),
  }, null, 2)}\n`, "utf-8")
  return file
}

export class FlagsCliService {
  private cachedKernel: FlagsKernel | null = null

  constructor(private readonly workdir: string = process.cwd()) {}

  private async input(): Promise<FlagsConfigInput> {
    return loadProjectConfig(this.workdir)
  }

  reset(): void {
    this.cachedKernel = null
    FlagsRuntime.reset()
  }

  async kernel(input?: FlagsConfigInput): Promise<FlagsKernel> {
    if (!input && this.cachedKernel) {
      FlagsRuntime.use(this.cachedKernel)
      return this.cachedKernel
    }
    const kernel = await createFlagsKernel(input ?? await this.input(), {adapter: new MemoryFlagsAdapter(), workdir: this.workdir})
    this.cachedKernel = kernel
    FlagsRuntime.use(kernel)
    return kernel
  }

  private context(options: Record<string, any>, extra: Record<string, any> = {}) {
    return {
      actorId: options.actor ?? "cli",
      tenantId: options.tenant ? String(options.tenant) : null,
      correlationId: options.correlationId ? String(options.correlationId) : null,
      ...extra,
    }
  }

  async init(options: Record<string, any> = {}): Promise<CliResult> {
    try {
      const preset = (options.preset ?? "local") as Preset
      if (!PRESETS.includes(preset)) {
        throw new FlagsError(FLAGS_ERRORS.CONFIG_INVALID, {field: "preset", value: preset, allowed: PRESETS})
      }
      const capabilities = splitList(options.capabilities)
      const multiTenant = options.multiTenant === true || options.mode === "multi"
      const input: FlagsConfigInput = {
        ...presetConfig(preset),
        ...(capabilities ? {capabilities: capabilities as CapabilityId[]} : {}),
        ...(options.mode ? {multiTenant} : {}),
        ...(options.mode === "single" ? {multiTenant: false} : {}),
        ...(options.orm || options.dialect || options.directory
          ? {
              persistence: {
                ...(options.orm ? {orm: String(options.orm) as Orm} : {}),
                ...(options.dialect ? {dialect: String(options.dialect) as Dialect} : {}),
                ...(options.directory ? {directory: String(options.directory)} : {}),
              },
            }
          : {}),
      }
      const config = resolveFlagsConfig(input)
      const target = path.resolve(this.workdir, CONFIG_FILE)
      if (fs.existsSync(target) && !options.force) {
        throw new FlagsError(FLAGS_ERRORS.CONFIG_INVALID, {
          file: CONFIG_FILE,
          hint: "Utilisez --force pour remplacer la configuration existante.",
        })
      }
      const files: string[] = []
      if (!options.dryRun) {
        files.push(writeProjectConfig(this.workdir, config))
        if (options.orm || config.persistence.orm) {
          const plan = planPersistence({
            orm: (options.orm as Orm | undefined) ?? config.persistence.orm,
            dialect: (options.dialect as Dialect | undefined) ?? config.persistence.dialect,
            directory: options.directory ? String(options.directory) : config.persistence.directory,
            tablePrefix: config.persistence.tablePrefix,
          })
          files.push(...writePersistence(plan, this.workdir))
          files.push(writeManifest(this.workdir, {
            orm: plan.orm,
            dialect: plan.dialect,
            capabilities: config.capabilities,
          }))
        }
      }
      this.reset()
      return {
        code: 0,
        message: options.dryRun
          ? `Configuration prête (${config.capabilities.join(", ")}), aucune écriture.`
          : `@raiton/flags initialisé : ${config.capabilities.join(", ")}.`,
        data: {
          config: CONFIG_FILE,
          capabilities: config.capabilities,
          multiTenant: config.multiTenant,
          adapter: options.adapter ?? "memory",
          orm: config.persistence.orm,
          files: options.dryRun ? [] : files,
          dryRun: Boolean(options.dryRun),
        },
      }
    } catch (error) {
      return failure(error)
    }
  }

  async doctor(_options: Record<string, any> = {}): Promise<CliResult> {
    try {
      const kernel = await this.kernel()
      const health = await kernel.health()
      const failed = health.checks.filter(check => check.status === "fail")
      return {
        code: failed.length === 0 ? 0 : 2,
        message: failed.length === 0
          ? `Feature flags sains (${health.adapter}, ${health.counts.flags} flag(s), ${health.counts.killSwitches} kill switch(es)).`
          : `Diagnostic en échec : ${failed.map(check => check.name).join(", ")}.`,
        data: health,
      }
    } catch (error) {
      return failure(error)
    }
  }

  async capabilities(_options: Record<string, any> = {}): Promise<CliResult> {
    try {
      const config = resolveFlagsConfig(await this.input())
      const enabled = new Set(config.capabilities)
      const data = CAPABILITY_DEFINITIONS.map(definition => ({
        id: definition.id,
        code: definition.code,
        label: definition.label,
        requires: definition.requires,
        implemented: IMPLEMENTED_CAPABILITIES.includes(definition.id),
        enabled: enabled.has(definition.id),
        mcpTools: definition.mcpTools,
        events: definition.events,
      }))
      return {code: 0, data}
    } catch (error) {
      return failure(error)
    }
  }

  async flag(options: Record<string, any> = {}): Promise<CliResult> {
    try {
      const action = String(options.action ?? "list").toLowerCase()
      const kernel = await this.kernel()
      const ctx = this.context(options)
      const key = options.key ? String(options.key) : undefined
      if (action === "list") {
        const data = await kernel.flags.list(ctx, {
          ...(options.status ? {status: options.status} : {}),
          ...(options.type ? {type: options.type} : {}),
          ...(options.search ? {search: options.search} : {}),
        })
        return {code: 0, data}
      }
      if (!key) throw new FlagsError(FLAGS_ERRORS.FLAG_NOT_FOUND, {field: "key", hint: "Passez --key <clé>."})
      if (action === "get") {
        return {code: 0, data: await kernel.flags.get(key, ctx)}
      }
      if (action === "create") {
        const type = (options.type ?? "boolean") as FlagType
        if (boolOption(options.dryRun)) {
          return {code: 0, message: `Simulation : création du flag ${key} (${type}).`, data: {dryRun: true, action, key, type}}
        }
        const created = await kernel.flags.create({
          key,
          name: options.name ? String(options.name) : undefined,
          description: options.description ? String(options.description) : undefined,
          type,
          owner: options.owner ? String(options.owner) : "cli",
          defaultValue: parseTypedValue(type, options.defaultValue),
          fallbackValue: parseTypedValue(type, options.fallbackValue),
          variants: parseJsonOption(options.variants, "variants"),
          defaultVariantKey: options.defaultVariantKey ?? null,
          tenantId: options.tenant ? String(options.tenant) : undefined,
        }, ctx)
        return {code: 0, message: `Flag ${created.key} créé (v${created.version}).`, data: created}
      }
      if (action === "update") {
        const current = await kernel.flags.get(key, ctx)
        const patch: Record<string, unknown> = {}
        if (options.name !== undefined) patch.name = String(options.name)
        if (options.description !== undefined) patch.description = String(options.description)
        if (options.owner !== undefined) patch.owner = String(options.owner)
        if (options.status !== undefined) patch.status = options.status
        if (options.defaultValue !== undefined) patch.defaultValue = parseTypedValue(current.type, options.defaultValue)
        if (options.fallbackValue !== undefined) patch.fallbackValue = parseTypedValue(current.type, options.fallbackValue)
        if (options.variants !== undefined) patch.variants = parseJsonOption(options.variants, "variants")
        if (options.defaultVariantKey !== undefined) patch.defaultVariantKey = options.defaultVariantKey
        if (boolOption(options.dryRun)) {
          return {code: 0, message: `Simulation : mise à jour du flag ${key}.`, data: {dryRun: true, action, key, patch}}
        }
        const updated = await kernel.flags.update(key, patch, ctx)
        return {code: 0, message: `Flag ${updated.key} mis à jour (v${updated.version}).`, data: updated}
      }
      if (action === "delete") {
        if (boolOption(options.dryRun)) {
          return {code: 0, message: `Simulation : suppression du flag ${key}.`, data: {dryRun: true, action, key}}
        }
        if (!boolOption(options.yes) && !boolOption(options.force)) {
          throw new FlagsError(FLAGS_ERRORS.CONFIRMATION_REQUIRED, {
            action: "flag.delete",
            flagKey: key,
            hint: "Utilisez --yes ou --force pour confirmer la suppression.",
          })
        }
        const deleted = await kernel.flags.delete(key, ctx)
        return {code: 0, message: `Flag ${deleted.flagKey} supprimé.`, data: deleted}
      }
      throw new FlagsError(FLAGS_ERRORS.VALIDATION_FAILED, {
        field: "action",
        value: action,
        allowed: ["list", "get", "create", "update", "delete"],
      })
    } catch (error) {
      return failure(error)
    }
  }

  async evaluate(options: Record<string, any> = {}): Promise<CliResult> {
    try {
      const flagKey = options.flag ?? options.key ?? options.flagKey
      if (!flagKey) throw new FlagsError(FLAGS_ERRORS.FLAG_NOT_FOUND, {field: "flag", hint: "Passez --flag <clé>."})
      const kernel = await this.kernel()
      const attributes = parseJsonOption<Record<string, unknown>>(options.attributes, "attributes") ?? {}
      const result = await kernel.evaluation.evaluate(String(flagKey), {
        userId: options.user ? String(options.user) : undefined,
        organizationId: options.organization ? String(options.organization) : undefined,
        subjectId: options.subject ? String(options.subject) : undefined,
        attributes,
        tenantId: options.tenant ? String(options.tenant) : null,
        actorId: "cli",
      }, this.context(options))
      return {
        code: 0,
        message: `${result.flagKey} => ${result.variantKey} (${result.reason})`,
        data: result,
      }
    } catch (error) {
      return failure(error)
    }
  }

  async rollout(options: Record<string, any> = {}): Promise<CliResult> {
    try {
      const action = String(options.action ?? "list").toLowerCase()
      const kernel = await this.kernel()
      const ctx = this.context(options)
      if (action === "list") {
        return {
          code: 0,
          data: await kernel.rollouts.list(ctx, {
            ...(options.flag ? {flagKey: String(options.flag)} : {}),
            ...(options.status ? {status: String(options.status)} : {}),
          }),
        }
      }
      if (action === "set") {
        const flagKey = options.flag ?? options.flagKey
        if (!flagKey) throw new FlagsError(FLAGS_ERRORS.ROLLOUT_INVALID, {field: "flag"})
        const input = {
          flagKey: String(flagKey),
          percentage: Number(options.percentage ?? 0),
          steps: parseJsonOption<RolloutStep[]>(options.steps, "steps"),
          salt: options.salt ? String(options.salt) : undefined,
          variantKey: options.variant ?? options.variantKey ?? null,
          segmentKey: options.segment ?? options.segmentKey ?? null,
          tenantId: options.tenant ? String(options.tenant) : undefined,
        }
        if (boolOption(options.dryRun)) {
          return {code: 0, message: `Simulation : rollout ${input.percentage}% pour ${input.flagKey}.`, data: {dryRun: true, action, ...input}}
        }
        const rollout = await kernel.rollouts.set(input, ctx)
        return {code: 0, message: `Rollout ${rollout.flagKey} réglé à ${rollout.percentage}%.`, data: rollout}
      }
      if (action === "advance") {
        const id = options.id ?? options.flag ?? options.flagKey
        if (!id) throw new FlagsError(FLAGS_ERRORS.ROLLOUT_NOT_FOUND, {field: "id"})
        const result = await kernel.rollouts.advance(String(id), ctx)
        return {code: 0, message: `Rollout avancé à ${result.percentage}%.`, data: result}
      }
      if (action === "delete") {
        if (!boolOption(options.yes) && !boolOption(options.force)) {
          throw new FlagsError(FLAGS_ERRORS.CONFIRMATION_REQUIRED, {
            action: "rollout.delete",
            hint: "Utilisez --yes ou --force pour confirmer.",
          })
        }
        const id = options.id
        if (!id) throw new FlagsError(FLAGS_ERRORS.ROLLOUT_NOT_FOUND, {field: "id"})
        const deleted = await kernel.rollouts.delete(String(id), ctx)
        return {code: 0, message: `Rollout ${deleted.rolloutId} supprimé.`, data: deleted}
      }
      throw new FlagsError(FLAGS_ERRORS.VALIDATION_FAILED, {field: "action", value: action})
    } catch (error) {
      return failure(error)
    }
  }

  async kill(options: Record<string, any> = {}): Promise<CliResult> {
    try {
      const action = String(options.action ?? "list").toLowerCase()
      const kernel = await this.kernel()
      const ctx = this.context(options)
      if (action === "list") {
        return {
          code: 0,
          data: await kernel.killSwitches.list(ctx, {
            ...(options.flag ? {flagKey: String(options.flag)} : {}),
            ...(options.scope ? {scope: options.scope} : {}),
          }),
        }
      }
      if (action === "activate" || action === "kill") {
        const flagKey = options.flag ?? options.flagKey
        if (!flagKey) throw new FlagsError(FLAGS_ERRORS.KILL_SWITCH_INVALID, {field: "flag"})
        const input = {
          flagKey: String(flagKey),
          scope: options.scope ? String(options.scope) : "global",
          scopeId: options.scopeId ?? options.scope_id ?? null,
          reason: options.reason ? String(options.reason) : "cli",
          tenantId: options.tenant ? String(options.tenant) : undefined,
        }
        if (boolOption(options.dryRun)) {
          return {code: 0, message: `Simulation : kill switch ${input.scope} pour ${input.flagKey}.`, data: {dryRun: true, action, ...input}}
        }
        if (!boolOption(options.yes) && !boolOption(options.force)) {
          throw new FlagsError(FLAGS_ERRORS.CONFIRMATION_REQUIRED, {
            action: "kill-switch.activate",
            flagKey,
            hint: "Utilisez --yes ou --force pour confirmer le kill switch.",
          })
        }
        const killSwitch = await kernel.killSwitches.activate(input as any, ctx)
        return {code: 0, message: `Kill switch activé pour ${killSwitch.flagKey} (${killSwitch.scope}).`, data: killSwitch}
      }
      if (action === "deactivate" || action === "restore") {
        const id = options.id ?? options.killSwitchId
        if (id) {
          const killSwitch = await kernel.killSwitches.deactivate(String(id), ctx)
          return {code: 0, message: `Kill switch ${killSwitch.id} désactivé.`, data: killSwitch}
        }
        const flagKey = options.flag ?? options.flagKey
        if (!flagKey) throw new FlagsError(FLAGS_ERRORS.KILL_SWITCH_INVALID, {field: "flag"})
        const killSwitch = await kernel.killSwitches.deactivate({
          flagKey: String(flagKey),
          scope: options.scope ? String(options.scope) : "global",
          scopeId: options.scopeId ?? options.scope_id ?? null,
          tenantId: options.tenant ? String(options.tenant) : undefined,
        } as any, ctx)
        return {code: 0, message: `Kill switch désactivé pour ${killSwitch.flagKey}.`, data: killSwitch}
      }
      throw new FlagsError(FLAGS_ERRORS.VALIDATION_FAILED, {
        field: "action",
        value: action,
        allowed: ["list", "activate", "deactivate"],
      })
    } catch (error) {
      return failure(error)
    }
  }

  async segment(options: Record<string, any> = {}): Promise<CliResult> {
    try {
      const action = String(options.action ?? "list").toLowerCase()
      const kernel = await this.kernel()
      const ctx = this.context(options)
      if (action === "list") return {code: 0, data: await kernel.targeting.listSegments(ctx)}
      if (action === "get") {
        if (!options.id && !options.key) throw new FlagsError(FLAGS_ERRORS.SEGMENT_NOT_FOUND, {field: "key"})
        return {code: 0, data: await kernel.targeting.getSegment(String(options.id ?? options.key), ctx)}
      }
      if (action === "create") {
        const segment = await kernel.targeting.createSegment({
          key: String(options.key ?? ""),
          name: options.name ? String(options.name) : undefined,
          description: options.description ? String(options.description) : undefined,
          combinator: options.combinator,
          rules: parseJsonOption(options.rules, "rules") ?? [],
          tenantId: options.tenant ? String(options.tenant) : undefined,
        }, ctx)
        return {code: 0, message: `Segment ${segment.key} créé (v${segment.version}).`, data: segment}
      }
      if (action === "update") {
        const id = options.id ?? options.key
        if (!id) throw new FlagsError(FLAGS_ERRORS.SEGMENT_NOT_FOUND, {field: "id"})
        const patch: Record<string, unknown> = {}
        if (options.name !== undefined) patch.name = String(options.name)
        if (options.description !== undefined) patch.description = String(options.description)
        if (options.combinator !== undefined) patch.combinator = options.combinator
        if (options.rules !== undefined) patch.rules = parseJsonOption(options.rules, "rules")
        const updated = await kernel.targeting.updateSegment(String(id), patch, ctx)
        return {code: 0, message: `Segment ${updated.key} mis à jour (v${updated.version}).`, data: updated}
      }
      if (action === "delete") {
        if (!boolOption(options.yes) && !boolOption(options.force)) {
          throw new FlagsError(FLAGS_ERRORS.CONFIRMATION_REQUIRED, {
            action: "segment.delete",
            hint: "Utilisez --yes ou --force pour confirmer.",
          })
        }
        const id = options.id ?? options.key
        if (!id) throw new FlagsError(FLAGS_ERRORS.SEGMENT_NOT_FOUND, {field: "id"})
        const deleted = await kernel.targeting.deleteSegment(String(id), ctx)
        return {code: 0, message: `Segment ${deleted.segmentKey} supprimé.`, data: deleted}
      }
      throw new FlagsError(FLAGS_ERRORS.VALIDATION_FAILED, {field: "action", value: action})
    } catch (error) {
      return failure(error)
    }
  }

  async experiment(options: Record<string, any> = {}): Promise<CliResult> {
    try {
      const action = String(options.action ?? "list").toLowerCase()
      const kernel = await this.kernel()
      const ctx = this.context(options)
      if (action === "list") {
        return {
          code: 0,
          data: await kernel.experiments.list(ctx, {
            ...(options.flag ? {flagKey: String(options.flag)} : {}),
            ...(options.status ? {status: String(options.status)} : {}),
          }),
        }
      }
      if (action === "create") {
        let variants = parseJsonOption<any[]>(options.variants, "variants")
        if (!variants) {
          const keys = splitList(options.variants) ?? []
          const weights = splitList(options.weights)?.map(Number)
          if (keys.length === 0) {
            throw new FlagsError(FLAGS_ERRORS.EXPERIMENT_INVALID, {field: "variants", hint: "Passez --variants <json|clé1,clé2>."})
          }
          variants = keys.map((variantKey, index) => ({
            key: variantKey,
            weight: weights?.[index] ?? (keys.length === 2 ? (index === 0 ? 50 : 50) : Number((100 / keys.length).toFixed(2))),
          }))
          if (weights) {
            // Ensure exact sum when weights were provided.
          } else {
            const sum = variants.reduce((total, item) => total + item.weight, 0)
            if (Math.abs(sum - 100) > 1e-6) variants[variants.length - 1].weight += 100 - sum
          }
        }
        const input = {
          key: String(options.key ?? ""),
          flagKey: String(options.flag ?? options.flagKey ?? ""),
          name: options.name ? String(options.name) : undefined,
          hypothesis: options.hypothesis ? String(options.hypothesis) : undefined,
          variants,
          metrics: parseJsonOption<ExperimentMetricDefinition[]>(options.metrics, "metrics"),
          guardrails: parseJsonOption<Guardrail[]>(options.guardrails, "guardrails"),
          tenantId: options.tenant ? String(options.tenant) : undefined,
        }
        if (boolOption(options.dryRun)) {
          return {code: 0, message: `Simulation : expérimentation ${input.key}.`, data: {dryRun: true, action, ...input}}
        }
        const experiment = await kernel.experiments.create(input, ctx)
        return {code: 0, message: `Expérimentation ${experiment.key} créée.`, data: experiment}
      }
      const target = options.id ?? options.key
      if (!target) throw new FlagsError(FLAGS_ERRORS.EXPERIMENT_NOT_FOUND, {field: "id"})
      if (action === "get") {
        return {code: 0, data: await kernel.experiments.get(String(target), ctx)}
      }
      if (action === "start") {
        const started = await kernel.experiments.start(String(target), ctx)
        return {code: 0, message: `Expérimentation ${started.key} démarrée.`, data: started}
      }
      if (action === "stop") {
        if (boolOption(options.dryRun)) {
          return {code: 0, message: `Simulation : arrêt de l'expérimentation ${target}.`, data: {dryRun: true, action, id: target}}
        }
        if (!boolOption(options.yes) && !boolOption(options.force)) {
          throw new FlagsError(FLAGS_ERRORS.CONFIRMATION_REQUIRED, {
            action: "experiment.stop",
            hint: "Utilisez --yes ou --force pour arrêter l'expérimentation.",
          })
        }
        const stopped = await kernel.experiments.stop(String(target), options.reason ? String(options.reason) : "cli", ctx)
        return {code: 0, message: `Expérimentation ${stopped.key} arrêtée.`, data: stopped}
      }
      if (action === "metrics") {
        const events = parseJsonOption(options.events, "events")
        if (!Array.isArray(events)) {
          throw new FlagsError(FLAGS_ERRORS.EXPERIMENT_INVALID, {field: "events", hint: "Passez --events <json>."})
        }
        const result = await kernel.experiments.recordMetrics(String(target), events, ctx)
        return {code: 0, message: `Métriques ingérées pour ${result.experiment.key}.`, data: result}
      }
      if (action === "results") {
        return {code: 0, data: await kernel.experiments.results(String(target), ctx)}
      }
      if (action === "decide") {
        if (!options.winningVariant) {
          throw new FlagsError(FLAGS_ERRORS.EXPERIMENT_INVALID, {field: "winningVariant"})
        }
        const decided = await kernel.experiments.decide(String(target), {
          winningVariant: String(options.winningVariant),
          rationale: options.rationale ? String(options.rationale) : undefined,
          promote: boolOption(options.promote),
          actorId: "cli",
        }, ctx)
        return {code: 0, message: `Décision enregistrée pour ${decided.key}.`, data: decided}
      }
      throw new FlagsError(FLAGS_ERRORS.VALIDATION_FAILED, {field: "action", value: action})
    } catch (error) {
      return failure(error)
    }
  }

  async generate(options: Record<string, any> = {}): Promise<CliResult> {
    try {
      const plan = planPersistence({
        orm: options.orm as Orm | undefined,
        dialect: options.dialect as Dialect | undefined,
        directory: options.out ? String(options.out) : undefined,
        tablePrefix: options.prefix ? String(options.prefix) : undefined,
      })
      if (boolOption(options.dryRun)) {
        return {
          code: 0,
          message: `Plan ${plan.orm}/${plan.dialect} prêt.`,
          data: {
            orm: plan.orm,
            dialect: plan.dialect,
            directory: plan.directory,
            entities: plan.entities.map(entity => entity.entity),
            files: Object.keys(plan.files),
            dryRun: true,
          },
        }
      }
      const files = writePersistence(plan, this.workdir)
      let config: ReturnType<typeof resolveFlagsConfig> | null = null
      try {
        config = resolveFlagsConfig(await this.input())
      } catch {
        config = null
      }
      let manifest: string | null = null
      if (config) {
        manifest = writeManifest(this.workdir, {
          orm: String(options.orm ?? plan.orm),
          dialect: plan.dialect,
          capabilities: config.capabilities,
        })
      }
      return {
        code: 0,
        message: `${files.length} fichier(s) généré(s).`,
        data: {
          orm: plan.orm,
          dialect: plan.dialect,
          directory: plan.directory,
          entities: plan.entities.map(entity => entity.entity),
          files,
          manifest,
        },
      }
    } catch (error) {
      return failure(error)
    }
  }
}
