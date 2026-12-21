import fs from "node:fs"
import path from "node:path"
import {randomUUID} from "node:crypto"
import {CONTRACT_VERSION, normalizeCapability, resolveFlagsConfig} from "./config.ts"
import type {
  CapabilityId,
  EvaluationResult,
  FlagsAdapter,
  FlagsConfig,
  FlagsConfigInput,
  FlagsEmitter,
  FlagsEventContext,
  FlagsHealthCheck,
  FlagsHealthReport,
  FlagsModuleHooks,
} from "./types.ts"
import {FLAGS_ERRORS, FlagsError} from "./errors.ts"
import {MemoryFlagsAdapter, validateFlagsAdapter} from "./adapters/memory.ts"
import {EvaluationCache} from "./services/cache.ts"
import {FlagsAuditService} from "./services/audit.ts"
import {FlagService} from "./services/flags.ts"
import {TargetingService} from "./services/targeting.ts"
import {RolloutService, effectivePercentage} from "./services/rollout.ts"
import {KillSwitchService} from "./services/killswitch.ts"
import {ExperimentService} from "./services/experiments.ts"
import {EvaluationService} from "./services/evaluation.ts"
import {FlagsHookRegistry} from "./services/hooks.ts"

export const PERSISTENCE_MANIFEST = "raiton-flags.persistence.json"

let providedAdapter: FlagsAdapter | (() => FlagsAdapter) | null = null

export function setFlagsAdapter(adapter: FlagsAdapter | (() => FlagsAdapter) | null): void {
  providedAdapter = adapter
}

export function getFlagsAdapter(): FlagsAdapter {
  if (!providedAdapter) return new MemoryFlagsAdapter()
  return typeof providedAdapter === "function" ? providedAdapter() : providedAdapter
}

export function getProvidedFlagsAdapter(): FlagsAdapter | null {
  if (!providedAdapter) return null
  return typeof providedAdapter === "function" ? providedAdapter() : providedAdapter
}

const SENSITIVE_KEY = /(secret|password|passwd|token|authorization|cookie|apikey|api_key|privatekey|private_key|signingkey|encryptionkey|credential)/i

/** Recursively redact values under secret-like keys before publication. */
export function sanitizeEventPayload<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map(item => sanitizeEventPayload(item)) as unknown as T
  }
  if (value && typeof value === "object") {
    const result: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY.test(key)) {
        result[key] = "[REDACTED]"
      } else {
        result[key] = sanitizeEventPayload(entry)
      }
    }
    return result as T
  }
  return value
}

export function pendingMigrationsFor(config: FlagsConfig, workdir = process.cwd()): string[] {
  const orm = config.persistence.orm
  if (!orm) return []
  const manifestPath = path.join(workdir, PERSISTENCE_MANIFEST)
  if (!fs.existsSync(manifestPath)) return [`${orm}:initial`]
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8"))
    const recorded = new Set<string>(Array.isArray(manifest.capabilities) ? manifest.capabilities.map(String) : [])
    const missing = config.capabilities.filter(capability => !recorded.has(capability))
    return missing.map(capability => `${orm}:${capability}`)
  } catch {
    return [`${orm}:invalid-manifest`]
  }
}

export type FlagsListener = (
  name: string,
  payload: Record<string, unknown>,
  context?: FlagsEventContext,
) => void | Promise<void>

export type FlagsEventSink = (
  name: string,
  payload: Record<string, unknown>,
  context?: FlagsEventContext,
) => Promise<void>

export interface FlagsKernelOptions {
  adapter: FlagsAdapter
  now?: () => number
  emit?: FlagsEventSink
  pendingMigrations?: string[]
  workdir?: string
}

/** Process-wide runtime used by CQRS handlers, HTTP controllers, MCP and CLI. */
export class FlagsRuntime {
  private static currentKernel: FlagsKernel | null = null

  static use(kernel: FlagsKernel | null): void {
    FlagsRuntime.currentKernel = kernel
  }

  static get current(): FlagsKernel | null {
    return FlagsRuntime.currentKernel
  }

  static require(): FlagsKernel {
    if (!FlagsRuntime.currentKernel) {
      throw new FlagsError(FLAGS_ERRORS.ADAPTER_MISSING, {
        hint: "Configurez FlagsPlugin ou appelez FlagsRuntime.use(kernel).",
      })
    }
    return FlagsRuntime.currentKernel
  }

  static reset(): void {
    FlagsRuntime.currentKernel = null
  }
}

export class FlagsKernel {
  readonly config: FlagsConfig
  readonly adapter: FlagsAdapter
  readonly hooks: FlagsHookRegistry
  readonly audit: FlagsAuditService
  readonly cache: EvaluationCache<EvaluationResult>
  readonly flags: FlagService
  readonly targeting: TargetingService
  readonly rollouts: RolloutService
  readonly killSwitches: KillSwitchService
  readonly experiments: ExperimentService
  readonly evaluation: EvaluationService
  readonly workdir: string

  private readonly now: () => number
  private readonly listeners = new Map<string, Set<FlagsListener>>()
  private readonly sink?: FlagsEventSink
  private readonly migrationsOverride?: string[]

  constructor(config: FlagsConfig, options: FlagsKernelOptions) {
    validateFlagsAdapter(options.adapter)
    this.config = config
    this.adapter = options.adapter
    this.now = options.now ?? (() => Date.now())
    this.sink = options.emit
    this.migrationsOverride = options.pendingMigrations
    this.workdir = options.workdir ?? process.cwd()
    this.validateAdapterCapabilities()

    this.hooks = new FlagsHookRegistry()
    const emit: FlagsEmitter = (name, payload, context) => this.emit(name, payload, context)
    this.audit = new FlagsAuditService(this.adapter, this.now, this.hooks, emit)
    this.cache = new EvaluationCache<EvaluationResult>({
      enabled: config.cache.enabled,
      ttlSeconds: config.cache.ttlSeconds,
      maxEntries: config.cache.maxEntries,
      now: this.now,
    })
    const invalidate = (flagKey: string) => {
      this.cache.deleteByFlag(flagKey)
    }
    this.flags = new FlagService(this.adapter, config, {
      audit: this.audit,
      hooks: this.hooks,
      now: this.now,
      emit,
      invalidate,
    })
    this.targeting = new TargetingService(this.adapter, config, {
      audit: this.audit,
      now: this.now,
      emit,
      invalidate,
      invalidateAll: () => this.cache.clear(),
    })
    const isMember = (segmentKey: string, context: Record<string, unknown>, tenantId: string | null) =>
      this.targeting.isMember(segmentKey, context as any, tenantId)
    this.rollouts = new RolloutService(this.adapter, config, {
      audit: this.audit,
      now: this.now,
      emit,
      invalidate,
      isMember,
    })
    this.killSwitches = new KillSwitchService(this.adapter, config, {
      audit: this.audit,
      now: this.now,
      emit,
      invalidate,
      isMember,
    })
    this.experiments = new ExperimentService(this.adapter, config, {
      audit: this.audit,
      hooks: this.hooks,
      now: this.now,
      emit,
      invalidate,
      rollouts: this.rollouts,
    })
    this.evaluation = new EvaluationService(this.adapter, config, {
      cache: this.cache,
      targeting: this.targeting,
      rollouts: this.rollouts,
      killSwitches: this.killSwitches,
      experiments: this.experiments,
      now: this.now,
      emit,
    })
  }

  private validateAdapterCapabilities(): void {
    const supported = new Set<string>()
    for (const capability of this.adapter.capabilities ?? []) {
      try {
        supported.add(normalizeCapability(capability))
      } catch {
        // Unknown adapter capability names are ignored, never trusted.
      }
    }
    for (const capability of this.config.capabilities) {
      if (!supported.has(capability)) {
        throw new FlagsError(FLAGS_ERRORS.ADAPTER_INCOMPLETE, {
          adapter: this.adapter.name,
          capability,
          supported: [...supported],
          hint: `L'adaptateur "${this.adapter.name}" ne déclare pas la capacité "${capability}".`,
        })
      }
    }
  }

  async initialize(): Promise<this> {
    await this.emit("FlagsInstallationCompleted", {
      mode: this.config.multiTenant ? "multi" : "single",
      capabilities: this.config.capabilities,
      adapter: this.adapter.name,
      contractVersion: CONTRACT_VERSION,
    }, {})
    return this
  }

  on(name: string, listener: FlagsListener): () => void {
    const listeners = this.listeners.get(name) ?? new Set<FlagsListener>()
    listeners.add(listener)
    this.listeners.set(name, listeners)
    return () => listeners.delete(listener)
  }

  registerHooks(hooks: FlagsModuleHooks): () => void {
    return this.hooks.register(hooks)
  }

  async emit(name: string, payload: Record<string, unknown>, context?: FlagsEventContext): Promise<void> {
    const sanitized = sanitizeEventPayload(payload)
    const envelope: Record<string, unknown> = {
      eventId: randomUUID(),
      occurredAt: new Date(this.now()).toISOString(),
      tenantId: context?.tenantId ?? null,
      actorId: context?.actorId ?? null,
      correlationId: context?.correlationId ?? null,
      ...sanitized,
    }
    for (const listener of this.listeners.get(name) ?? []) {
      await listener(name, envelope, context)
    }
    if (this.sink) await this.sink(name, envelope, context)
  }

  async health(): Promise<FlagsHealthReport> {
    const collections = this.adapter.collections
    const [
      flags, variants, rules, segments, rollouts, killSwitches, experiments, assignments, exposures, audits,
    ] = await Promise.all([
      collections.flags.findMany(),
      collections.variants.findMany(),
      collections.rules.findMany(),
      collections.segments.findMany(),
      collections.rollouts.findMany(),
      collections.killSwitches.findMany(),
      collections.experiments.findMany(),
      collections.assignments.findMany(),
      collections.exposures.findMany(),
      collections.audits.findMany(),
    ])
    const checks: FlagsHealthCheck[] = []

    checks.push({
      name: "adapter",
      status: this.adapter.name && this.adapter.version ? "pass" : "fail",
      message: `Adaptateur ${this.adapter.name || "inconnu"} (${this.adapter.version || "sans version"})`,
      remediation: this.adapter.name && this.adapter.version
        ? undefined
        : "Configurez un adaptateur complet via flags.adapter ou setFlagsAdapter().",
    })

    for (const capability of this.config.capabilities) {
      const supported = this.adapter.capabilities.some(value => {
        try {
          return normalizeCapability(value) === capability
        } catch {
          return false
        }
      })
      checks.push({
        name: `capability:${capability}`,
        status: supported ? "pass" : "fail",
        message: supported
          ? `Capacité ${capability} active`
          : `Capacité ${capability} non prise en charge par l'adaptateur`,
        remediation: supported
          ? undefined
          : "Régénérez l'adaptateur pour cette capacité ou désactivez-la.",
      })
    }

    checks.push({
      name: "flags",
      status: "pass",
      message: `${flags.length} flag(s), ${variants.length} variante(s), ${rules.length} règle(s), ${segments.length} segment(s)`,
    })

    if (this.config.capabilities.includes("kill-switch")) {
      const active = killSwitches.filter(item => item.active).length
      checks.push({
        name: "kill-switches",
        status: active > 0 ? "warn" : "pass",
        message: active > 0 ? `${active} kill switch actif(s)` : "Aucun kill switch actif",
        remediation: active > 0
          ? "Vérifiez les désactivations en cours avec `raiton flags kill --action list --json`."
          : undefined,
      })
    }

    if (this.config.capabilities.includes("rollout")) {
      const now = this.now()
      const due = rollouts.filter(rollout =>
        rollout.enabled
        && rollout.status === "active"
        && rollout.steps.length > 0
        && effectivePercentage(rollout, now, this.config.rollout) > rollout.percentage,
      ).length
      checks.push({
        name: "rollout",
        status: due > 0 ? "warn" : "pass",
        message: due > 0 ? `${due} rollout(s) avec palier à avancer` : `${rollouts.length} rollout(s) à jour`,
        remediation: due > 0
          ? "Exécutez `raiton flags rollout --action advance` ou le job flags.rollout.advance."
          : undefined,
      })
    }

    if (this.config.capabilities.includes("experiments")) {
      const running = experiments.filter(experiment => experiment.status === "running").length
      const violated = experiments.filter(experiment => experiment.stoppedReason?.startsWith("guardrail:")).length
      checks.push({
        name: "experiments",
        status: violated > 0 ? "warn" : "pass",
        message: violated > 0
          ? `${violated} expérimentation(s) arrêtée(s) par garde-fou (${running} en cours)`
          : `${running} expérimentation(s) en cours sur ${experiments.length}`,
        remediation: violated > 0
          ? "Consultez `raiton flags experiment --action results --key <clé>` avant de décider."
          : undefined,
      })
    }

    checks.push({
      name: "cache",
      status: this.config.cache.enabled ? "pass" : "warn",
      message: this.config.cache.enabled
        ? `Cache local borné (${this.cache.size}/${this.config.cache.maxEntries}, TTL ${this.config.cache.ttlSeconds}s)`
        : "Cache local désactivé",
      remediation: this.config.cache.enabled ? undefined : "Activez cache.enabled pour borner les lectures locales.",
    })

    const pending = this.migrationsOverride ?? pendingMigrationsFor(this.config, this.workdir)
    checks.push({
      name: "migrations",
      status: pending.length === 0 ? "pass" : "warn",
      message: pending.length === 0
        ? "Aucune migration en attente"
        : `${pending.length} migration(s) en attente: ${pending.join(", ")}`,
      remediation: pending.length === 0
        ? undefined
        : `Exécutez \`raiton flags generate --orm ${this.config.persistence.orm ?? "generic"} --dialect ${this.config.persistence.dialect}\` (aucune application automatique en production).`,
    })

    const status = checks.some(check => check.status === "fail")
      ? "unhealthy"
      : checks.some(check => check.status === "warn")
        ? "degraded"
        : "healthy"

    return {
      status,
      adapter: this.adapter.name,
      adapterVersion: this.adapter.version,
      mode: this.config.multiTenant ? "multi" : "single",
      capabilities: [...this.config.capabilities],
      contractVersion: CONTRACT_VERSION,
      migrations: {applied: 0, pending},
      counts: {
        flags: flags.length,
        variants: variants.length,
        rules: rules.length,
        segments: segments.length,
        rollouts: rollouts.length,
        killSwitches: killSwitches.length,
        experiments: experiments.length,
        assignments: assignments.length,
        exposures: exposures.length,
        audits: audits.length,
      },
      cache: {
        enabled: this.config.cache.enabled,
        ttlSeconds: this.config.cache.ttlSeconds,
        maxEntries: this.config.cache.maxEntries,
        size: this.cache.size,
      },
      checks,
    }
  }
}

export interface CreateFlagsKernelOptions {
  adapter?: FlagsAdapter
  now?: () => number
  emit?: FlagsEventSink
  pendingMigrations?: string[]
  workdir?: string
}

export async function createFlagsKernel(
  input: FlagsConfigInput = {},
  options: CreateFlagsKernelOptions = {},
): Promise<FlagsKernel> {
  const config = resolveFlagsConfig(input)
  if (!options.adapter) {
    throw new FlagsError(FLAGS_ERRORS.ADAPTER_MISSING, {
      hint: "Passez MemoryFlagsAdapter ou un adaptateur ORM généré.",
    })
  }
  const kernel = new FlagsKernel(config, {
    adapter: options.adapter,
    now: options.now,
    emit: options.emit,
    pendingMigrations: options.pendingMigrations,
    workdir: options.workdir,
  })
  return kernel.initialize()
}

export function capabilityEnabled(kernel: FlagsKernel, capability: CapabilityId): boolean {
  return kernel.config.capabilities.includes(capability)
}
