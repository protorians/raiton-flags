import "reflect-metadata"
import {beforeEach, describe, expect, it} from "bun:test"
import {Application, PluginScope, RaitonConfig} from "raiton/core"
import {MemoryFlagsAdapter} from "../source/adapters/memory.ts"
import {FlagsPlugin, flagsHealth} from "../source/plugin.ts"
import {FlagsRuntime, setFlagsAdapter} from "../source/kernel.ts"
import {FLAGS_EVENTS} from "../source/events.ts"
import {ALL_CAPABILITIES, clean} from "./helpers.ts"

beforeEach(() => {
  clean()
  setFlagsAdapter(null)
  RaitonConfig.reset()
  process.env.FLAGS_SIGNING_KEY = "test-flags-signing-key"
  process.env.FLAGS_ENCRYPTION_KEY = "test-flags-encryption-key"
})

describe("FlagsPlugin", () => {
  it("configures the runtime, adapter, middleware, lifecycle hooks and health", async () => {
    const adapter = new MemoryFlagsAdapter()
    ;(RaitonConfig.current as any).set("flags", {
      enabled: true,
      module: {capabilities: [...ALL_CAPABILITIES]},
    })
    setFlagsAdapter(adapter)
    const scope = new PluginScope()
    await new FlagsPlugin().setup(scope)
    const kernel = FlagsRuntime.current!
    expect(kernel).toBeTruthy()
    expect(kernel.adapter.name).toBe("memory")
    expect(kernel.config.capabilities).toEqual([...ALL_CAPABILITIES])

    const middleware = scope.middleware.entries()
    expect(middleware.length).toBeGreaterThan(0)
    const context: any = {state: {}}
    await (middleware[0] as any)({context, next: async () => undefined})
    expect(context.state.flagsModule).toEqual({
      name: "@raiton/flags",
      capabilities: [...ALL_CAPABILITIES],
      adapter: "memory",
      mode: "single",
    })

    const started: string[] = []
    kernel.on("FlagsStarted", (_name, payload) => { started.push(String(payload.adapter)) })
    await scope.hooks.run("onStart" as any, {})
    expect(started).toEqual(["memory"])

    await new FlagsPlugin().setup(scope)
    expect(scope.middleware.entries().length).toBe(middleware.length)
    expect(scope.hooks.entries().filter(entry => String(entry.phase) === "onStart").length).toBe(1)

    const health = await flagsHealth(kernel)
    expect(health.status).toBe("healthy")
    expect(health.adapter).toBe("memory")
    expect(health.capabilities).toEqual([...ALL_CAPABILITIES])
    expect(health.checks.map(check => check.name)).toEqual(expect.arrayContaining([
      "adapter", "flags", "kill-switches", "rollout", "experiments", "cache", "migrations",
    ]))
    expect(health.checks.every(check => check.status !== "fail")).toBe(true)
  })

  it("refuses missing secrets when the module is enabled (fail-closed)", async () => {
    const previous = process.env.FLAGS_SIGNING_KEY
    delete process.env.FLAGS_SIGNING_KEY
    try {
      ;(RaitonConfig.current as any).set("flags", {
        enabled: true,
        module: {capabilities: ["targeting"]},
      })
      await expect(new FlagsPlugin().setup(new PluginScope())).rejects.toMatchObject({
        code: "FLAGS_SECRET_MISSING",
      })
    } finally {
      process.env.FLAGS_SIGNING_KEY = previous
    }
  })

  it("does not require secrets when the module is disabled and mounts only configured capabilities", async () => {
    const previous = process.env.FLAGS_SIGNING_KEY
    delete process.env.FLAGS_SIGNING_KEY
    try {
      ;(RaitonConfig.current as any).set("flags", {
        enabled: false,
        module: {capabilities: ["targeting"]},
      })
      const scope = new PluginScope()
      await new FlagsPlugin().setup(scope)
      const kernel = FlagsRuntime.current!
      expect(kernel.config.capabilities).toEqual(["foundation", "targeting"])
      expect(await kernel.killSwitches.list().catch(error => error.code)).toBe("FLAGS_CAPABILITY_DISABLED")
      const health = await flagsHealth(kernel)
      expect(health.capabilities).not.toContain("experiments")
      expect(health.checks.some(check => check.name === "kill-switches")).toBe(false)
    } finally {
      process.env.FLAGS_SIGNING_KEY = previous
    }
  })

  it("accepts an adapter and hooks from raiton.config flags", async () => {
    const adapter = new MemoryFlagsAdapter()
    const evidence: string[] = []
    ;(RaitonConfig.current as any).set("flags", {
      enabled: true,
      adapter,
      hooks: {
        compliance: {
          evidence: (entry: any) => { evidence.push(entry.action) },
        },
      },
      module: {capabilities: ["targeting"]},
    })
    await new FlagsPlugin().setup(new PluginScope())
    const kernel = FlagsRuntime.current!
    expect(kernel.adapter).toBe(adapter)
    await kernel.flags.create({key: "plugin-flag", owner: "plugin"})
    expect(evidence).toContain("flag.create")
  })

  it("reports an unhealthy diagnostic when no kernel is configured", async () => {
    const health = await flagsHealth(null)
    expect(health.status).toBe("unhealthy")
    expect(health.checks[0].name).toBe("kernel")
    expect(health.checks[0].remediation).toContain("FlagsPlugin")
    expect(health.checks[1].remediation).toContain("MemoryFlagsAdapter")
  })

  it("returns a degraded health report when a kill switch is active or a migration is pending", async () => {
    ;(RaitonConfig.current as any).set("flags", {
      enabled: true,
      module: {
        capabilities: ["targeting", "kill-switch"],
        persistence: {orm: "generic", dialect: "postgres"},
      },
    })
    await new FlagsPlugin().setup(new PluginScope())
    const kernel = FlagsRuntime.current!
    await kernel.flags.create({key: "flagged"})
    await kernel.killSwitches.activate({flagKey: "flagged", scope: "global", reason: "test"})
    const health = await flagsHealth(kernel)
    expect(health.status).toBe("degraded")
    expect(health.checks.find(check => check.name === "kill-switches")?.status).toBe("warn")
    expect(health.checks.find(check => check.name === "migrations")?.remediation).toContain("raiton flags generate")
  })

  it("publishes every declared lifecycle event definition", () => {
    const names = Object.values(FLAGS_EVENTS).map(event => event.name)
    expect(new Set(names).size).toBe(names.length)
    for (const required of [
      "flags.installation.completed", "flags.started", "flags.flag.created", "flags.flag.updated",
      "flags.flag.deleted", "flags.rule.updated", "flags.rollout.changed",
      "flags.kill-switch.activated", "flags.kill-switch.deactivated", "flags.assignment.created",
      "flags.exposure.recorded", "flags.experiment.started", "flags.experiment.stopped",
      "flags.experiment.decision.recorded", "flags.experiment.guardrail.violated",
      "flags.evaluation.fallback", "flags.audit.recorded",
    ]) {
      expect(names).toContain(required)
    }
    expect(Application).toBeDefined()
  })
})
