import "reflect-metadata"
import fs from "node:fs"
import path from "node:path"
import {pathToFileURL} from "node:url"
import {Plugin} from "raiton/framework"
import {Application, EventBus, RaitonConfig} from "raiton/core"
import type {PluginScope} from "raiton/core"
import type {
  FlagsAdapter,
  FlagsConfigInput,
  FlagsHealthReport,
  FlagsModuleHooks,
} from "./types.ts"
import {
  loadProjectConfig,
  resolveFlagsConfig,
  validateFlagsSecrets,
} from "./config.ts"
import {MemoryFlagsAdapter} from "./adapters/memory.ts"
import {FLAGS_EVENTS} from "./events.ts"
import {FLAGS_ERRORS, FlagsError} from "./errors.ts"
import {
  FlagsKernel,
  FlagsRuntime,
  getProvidedFlagsAdapter,
  pendingMigrationsFor,
} from "./kernel.ts"
import {CONTRACT_VERSION} from "./config.ts"

let lastKernel: FlagsKernel | null = null
const configuredScopes = new WeakSet<object>()

export function getFlagsKernel(): FlagsKernel | null {
  return FlagsRuntime.current ?? lastKernel
}

async function moduleConfig(project: Record<string, any>): Promise<FlagsConfigInput> {
  const flags = project.flags ?? {}
  const nested = flags.module ?? project.flagsModule ?? {}
  if (flags.adapter && typeof flags.adapter === "object" && flags.adapter.collections) {
    const {setFlagsAdapter} = await import("./kernel.ts")
    setFlagsAdapter(flags.adapter as FlagsAdapter)
  }
  let fileConfig: FlagsConfigInput | null = null
  try {
    fileConfig = await loadProjectConfig(process.cwd())
  } catch {
    fileConfig = null
  }
  return {...(fileConfig ?? {}), ...nested} as FlagsConfigInput
}

async function generatedAdapter(
  config: ReturnType<typeof resolveFlagsConfig>,
  project: Record<string, any>,
): Promise<FlagsAdapter | undefined> {
  if (getProvidedFlagsAdapter()) return undefined
  const orm = config.persistence.orm
  if (!orm) return undefined
  const candidates = [
    path.join("source", "flags", "persistence", String(orm), "adapter.ts"),
    path.join(config.persistence.directory, "flags", "persistence", String(orm), "adapter.ts"),
    path.join(config.persistence.directory, "adapter.ts"),
  ]
  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue
    try {
      const module = await import(pathToFileURL(path.resolve(candidate)).href)
      const factoryName = Object.keys(module).find(key => /^create.*FlagsAdapter$/.test(key))
      const token = (typeof project.orm === "string" ? project.orm : project.orm?.token) ?? orm
      const provider = Application.container.get(token) as any
      const db = provider?.db ?? provider?.client ?? provider?.connection ?? provider
      if (module.default && typeof module.default.transaction === "function") return module.default as FlagsAdapter
      if (factoryName && typeof module[factoryName] === "function") {
        if (!db) throw new Error(`Le provider ORM "${token}" est introuvable dans le conteneur.`)
        const adapter = module[factoryName](db)
        if (adapter && typeof adapter.transaction === "function") return adapter as FlagsAdapter
      }
      throw new Error(`Le fichier ${candidate} n'expose pas de fabrique d'adaptateur.`)
    } catch (error: any) {
      throw new FlagsError(FLAGS_ERRORS.ADAPTER_INCOMPLETE, {
        file: candidate,
        message: error?.message ?? String(error),
        hint: "Générez le kit ORM Raiton et vérifiez le token du provider.",
      })
    }
  }
  return undefined
}

/**
 * Idempotent module plugin. Configures the runtime, validates configuration
 * and secrets when enabled, forwards lifecycle events to the host EventBus
 * and publishes the scope middleware. No second router, bus or scheduler.
 */
@Plugin({name: "raiton-flags"})
export class FlagsPlugin {
  async setup(scope: PluginScope): Promise<void> {
    const project = RaitonConfig.toObject() as Record<string, any>
    const input = await moduleConfig(project)
    const config = resolveFlagsConfig(input)
    const enabled = project.flags?.enabled === true
    if (enabled) validateFlagsSecrets(config)

    const configured = await generatedAdapter(config, project)
    if (!configured && config.persistence.orm && process.env.NODE_ENV === "production") {
      throw new FlagsError(FLAGS_ERRORS.ADAPTER_MISSING, {
        orm: config.persistence.orm,
        hint: "Générez l'adaptateur ou fournissez-le via flags.adapter / setFlagsAdapter().",
      })
    }
    const adapter = configured ?? getProvidedFlagsAdapter() ?? new MemoryFlagsAdapter()
    const kernel = new FlagsKernel(config, {
      adapter,
      emit: async (name, payload, context) => {
        const definition = (FLAGS_EVENTS as Record<string, any>)[name]
        if (!definition) return
        try {
          await (EventBus.current as any).publish(definition, payload as any, context as any)
        } catch {
          // The host event bus may not be mounted outside a full Raiton app.
        }
      },
    })
    const hooks = (input.hooks ?? project.flags?.hooks) as FlagsModuleHooks | undefined
    if (hooks) kernel.registerHooks(hooks)
    await kernel.initialize()
    lastKernel = kernel
    FlagsRuntime.use(kernel)

    if (!configuredScopes.has(scope)) {
      configuredScopes.add(scope)
      if (typeof (scope as any).use === "function") {
        ;(scope as any).use(async ({context, next}: any) => {
          context.state.flagsModule = {
            name: "@raiton/flags",
            capabilities: config.capabilities,
            adapter: kernel.adapter.name,
            mode: config.multiTenant ? "multi" : "single",
          }
          return next()
        })
      }

      scope.addHook("onStart", async () => {
        await kernel.emit("FlagsStarted", {
          mode: config.multiTenant ? "multi" : "single",
          capabilities: config.capabilities,
          adapter: kernel.adapter.name,
        }, {})
      })
    }
  }
}

export async function flagsHealth(
  kernel: FlagsKernel | null = FlagsRuntime.current ?? lastKernel,
): Promise<FlagsHealthReport> {
  if (!kernel) {
    const pending = ["kernel"]
    return {
      status: "unhealthy",
      adapter: "none",
      adapterVersion: "none",
      mode: "single",
      capabilities: [],
      contractVersion: CONTRACT_VERSION,
      migrations: {applied: 0, pending},
      counts: {
        flags: 0,
        variants: 0,
        rules: 0,
        segments: 0,
        rollouts: 0,
        killSwitches: 0,
        experiments: 0,
        assignments: 0,
        exposures: 0,
        audits: 0,
      },
      cache: {enabled: false, ttlSeconds: 60, maxEntries: 0, size: 0},
      checks: [
        {
          name: "kernel",
          status: "fail",
          message: "Kernel non configuré",
          remediation: "Montez FlagsPlugin ou appelez FlagsRuntime.use(kernel).",
        },
        {
          name: "adapter",
          status: "fail",
          message: "Aucun adaptateur actif",
          remediation: "Fournissez MemoryFlagsAdapter ou un adaptateur ORM généré.",
        },
      ],
    }
  }
  const report = await kernel.health()
  const migrations = pendingMigrationsFor(kernel.config, kernel.workdir)
  if (migrations.length !== report.migrations.pending.length) {
    const checks = report.checks.filter(check => check.name !== "migrations")
    checks.push({
      name: "migrations",
      status: migrations.length === 0 ? "pass" : "warn",
      message: migrations.length === 0 ? "Aucune migration en attente" : `${migrations.length} migration(s) en attente: ${migrations.join(", ")}`,
      remediation: migrations.length === 0
        ? undefined
        : `Exécutez \`raiton flags generate --orm ${kernel.config.persistence.orm ?? "generic"}\`.`,
    })
    report.migrations = {applied: 0, pending: migrations}
    report.checks = checks
    report.status = checks.some(check => check.status === "fail")
      ? "unhealthy"
      : checks.some(check => check.status === "warn")
        ? "degraded"
        : "healthy"
  }
  return report
}

export {FLAGS_EVENTS, MemoryFlagsAdapter}
