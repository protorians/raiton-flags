import "reflect-metadata"
import {afterEach, describe, expect, it} from "bun:test"
import {
  DEFAULT_FLAGS_CONFIG,
  presetConfig,
  resolveCapabilities,
  resolveFlagsConfig,
  validateAllocation,
  validateCapabilityComposition,
  validateFlagValue,
  validateFlagsSecrets,
  validateRuleCondition,
  writeProjectConfig,
  loadProjectConfig,
  CONFIG_FILE,
  configPath,
  capabilityCode,
  capabilitySummary,
} from "../source/config.ts"
import {FLAGS_ERRORS, FlagsError} from "../source/errors.ts"
import {MemoryFlagsAdapter, validateFlagsAdapter} from "../source/adapters/memory.ts"
import {createFlagsKernel, FlagsRuntime} from "../source/kernel.ts"
import {clean, makeKernel} from "./helpers.ts"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

afterEach(() => clean())

function expectFlagsError(fn: () => unknown, code: string): FlagsError {
  try {
    fn()
  } catch (error) {
    expect(error).toBeInstanceOf(FlagsError)
    expect((error as FlagsError).code).toBe(code)
    return error as FlagsError
  }
  throw new Error(`Expected ${code}`)
}

describe("configuration and capabilities", () => {
  it("resolves safe defaults", () => {
    const config = resolveFlagsConfig({})
    expect(config.capabilities).toEqual([
      "foundation", "targeting", "rollout", "kill-switch", "ab-testing", "experiments",
    ])
    expect(config.multiTenant).toBe(false)
    expect(config.cache).toEqual({enabled: true, ttlSeconds: 60, maxEntries: 1000})
    expect(config.flags.defaultFallback).toEqual({boolean: false, string: "", number: 0, json: null})
    expect(config.rollout.minPercentage).toBe(0)
    expect(config.rollout.maxPercentage).toBe(100)
    expect(config.experiments.defaultConfidenceLevel).toBe(0.95)
    expect(config.experiments.conversions.primaryMetric).toBe("conversion")
    expect(config.experiments.guardrails).toEqual({enabled: true, autoStop: true})
    expect(config.quotas.maxFlags).toBeGreaterThan(0)
    expect(config.persistence.dialect).toBe("postgres")
    expect(config.persistence.tablePrefix).toBe("flags_")
    expect(DEFAULT_FLAGS_CONFIG.secrets.signingKeyEnv).toBe("FLAGS_SIGNING_KEY")
    expect(presetConfig("team").capabilities).toContain("rollout")
  })

  it("normalizes codes, aliases and always includes foundation", () => {
    expect(resolveCapabilities(["002", "003"])).toEqual(["foundation", "targeting", "rollout"])
    expect(resolveCapabilities("001,002,004,005,006")).toEqual([
      "foundation", "targeting", "kill-switch", "ab-testing", "experiments",
    ])
    expect(resolveCapabilities(["5", "killswitch", "targeting"])).toEqual([
      "foundation", "targeting", "kill-switch", "ab-testing",
    ])
    expect(resolveCapabilities([])).toEqual(["foundation"])
    expect(capabilityCode("rollout")).toBe("003")
    expect(capabilitySummary(resolveFlagsConfig({capabilities: ["targeting"]}))[1]).toMatchObject({
      id: "targeting",
      code: "002",
      enabled: true,
    })
  })

  it("fails closed on unknown capabilities and missing dependencies", () => {
    expectFlagsError(() => resolveCapabilities(["nope"]), FLAGS_ERRORS.CAPABILITY_UNKNOWN.code)
    for (const capability of ["rollout", "kill-switch", "ab-testing", "experiments"]) {
      const error = expectFlagsError(() => resolveCapabilities([capability]), FLAGS_ERRORS.CAPABILITY_DEPENDENCY.code)
      expect(error.code).toBe("FLAGS_CAPABILITY_DEPENDENCY")
    }
    expect(() => resolveCapabilities(["targeting", "rollout", "kill-switch"])).not.toThrow()
    expect(() => resolveCapabilities(["targeting", "ab-testing", "experiments"])).not.toThrow()
    expectFlagsError(
      () => validateCapabilityComposition({...DEFAULT_FLAGS_CONFIG, capabilities: ["foundation", "rollout"]}),
      FLAGS_ERRORS.CAPABILITY_DEPENDENCY.code,
    )
  })

  it("validates bounds, types, allocation weights and unique keys", () => {
    expectFlagsError(() => resolveFlagsConfig({cache: {ttlSeconds: 0}}), FLAGS_ERRORS.CONFIG_INVALID.code)
    expectFlagsError(() => resolveFlagsConfig({flags: {maxVariants: 200}}), FLAGS_ERRORS.CONFIG_INVALID.code)
    expectFlagsError(
      () => resolveFlagsConfig({rollout: {minPercentage: 80, maxPercentage: 20}}),
      FLAGS_ERRORS.CONFIG_INVALID.code,
    )
    expectFlagsError(
      () => resolveFlagsConfig({experiments: {defaultConfidenceLevel: 2}}),
      FLAGS_ERRORS.CONFIG_INVALID.code,
    )
    expectFlagsError(
      () => resolveFlagsConfig({persistence: {dialect: "oracle" as any}}),
      FLAGS_ERRORS.CONFIG_INVALID.code,
    )
    expectFlagsError(
      () => resolveFlagsConfig({quotas: {maxFlags: 0}}),
      FLAGS_ERRORS.CONFIG_INVALID.code,
    )
    expectFlagsError(
      () => resolveFlagsConfig({multiTenant: "yes" as any, capabilities: ["targeting"]}),
      FLAGS_ERRORS.CONFIG_INVALID.code,
    )
    expect(() => validateFlagValue("boolean", true)).not.toThrow()
    expect(() => validateFlagValue("string", "on")).not.toThrow()
    expect(() => validateFlagValue("number", 3)).not.toThrow()
    expect(() => validateFlagValue("json", {a: 1})).not.toThrow()
    expect(() => validateFlagValue("json", null)).not.toThrow()
    expectFlagsError(() => validateFlagValue("boolean", "true"), FLAGS_ERRORS.FLAG_INVALID.code)
    expectFlagsError(() => validateFlagValue("number", Number.NaN), FLAGS_ERRORS.FLAG_INVALID.code)
    expect(() => validateAllocation([{key: "a", weight: 50}, {key: "b", weight: 50}])).not.toThrow()
    expectFlagsError(
      () => validateAllocation([{key: "a", weight: 40}, {key: "b", weight: 40}]),
      FLAGS_ERRORS.EXPERIMENT_INVALID.code,
    )
    expectFlagsError(
      () => validateAllocation([{key: "a", weight: 50}, {key: "a", weight: 50}]),
      FLAGS_ERRORS.EXPERIMENT_INVALID.code,
    )
    expect(() => validateRuleCondition({attribute: "userId", operator: "regex", value: "^[a-z]+$"})).not.toThrow()
    expectFlagsError(
      () => validateRuleCondition({attribute: "userId", operator: "regex", value: "(a+)+$"}),
      FLAGS_ERRORS.RULE_INVALID.code,
    )
    expectFlagsError(
      () => validateRuleCondition({attribute: "userId", operator: "like" as any, value: "a"}),
      FLAGS_ERRORS.RULE_INVALID.code,
    )
  })

  it("fails closed on missing secrets only when required", () => {
    const config = resolveFlagsConfig({capabilities: ["targeting"]})
    const error = expectFlagsError(() => validateFlagsSecrets(config, {}), FLAGS_ERRORS.SECRET_MISSING.code)
    expect((error.details.missing as string[])).toContain("FLAGS_SIGNING_KEY")
    expect(() => validateFlagsSecrets(config, {
      FLAGS_SIGNING_KEY: "sign",
      FLAGS_ENCRYPTION_KEY: "enc",
    })).not.toThrow()
  })

  it("loads and writes the versioned project configuration", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "raiton-flags-config-"))
    try {
      expect(configPath(dir)).toBeNull()
      expect(await loadProjectConfig(dir)).toEqual({})
      const file = writeProjectConfig(dir, {
        capabilities: ["targeting", "rollout"],
        multiTenant: true,
        cache: {ttlSeconds: 15},
      })
      expect(file).toBe(path.join(dir, CONFIG_FILE))
      expect(configPath(dir)).toBe(file)
      const loaded = await loadProjectConfig(dir)
      expect(loaded.capabilities).toEqual(["targeting", "rollout"])
      expect(loaded.multiTenant).toBe(true)
      const resolved = resolveFlagsConfig(loaded)
      expect(resolved.cache.ttlSeconds).toBe(15)
      expect(resolved.capabilities).toEqual(["foundation", "targeting", "rollout"])
      fs.writeFileSync(file, JSON.stringify({configVersion: 99}))
      await expect(loadProjectConfig(dir)).rejects.toMatchObject({
        code: FLAGS_ERRORS.CONTRACT_INCOMPATIBLE.code,
      })
      fs.writeFileSync(file, "{invalid")
      await expect(loadProjectConfig(dir)).rejects.toMatchObject({
        code: FLAGS_ERRORS.CONFIG_INVALID.code,
      })
    } finally {
      fs.rmSync(dir, {recursive: true, force: true})
    }
  })
})

describe("adapter contract and foundation health", () => {
  it("refuses incomplete adapters and names missing operations", async () => {
    expect(() => validateFlagsAdapter(new MemoryFlagsAdapter())).not.toThrow()
    expectFlagsError(() => validateFlagsAdapter(null), FLAGS_ERRORS.ADAPTER_MISSING.code)
    const broken = {
      name: "broken",
      version: "1.0.0",
      capabilities: ["foundation"],
      transaction: async () => undefined,
      collections: {},
    }
    const error = expectFlagsError(() => validateFlagsAdapter(broken), FLAGS_ERRORS.ADAPTER_INCOMPLETE.code)
    expect((error.details.missing as string[])).toContain("collections.flags.findById")
    expect((error.details.missing as string[])).toContain("collections.audits.clear")
    await expect(createFlagsKernel({capabilities: ["targeting"]}, {})).rejects.toMatchObject({
      code: FLAGS_ERRORS.ADAPTER_MISSING.code,
    })
  })

  it("rejects adapters that do not declare active capabilities", () => {
    const adapter = new MemoryFlagsAdapter()
    ;(adapter as any).capabilities = ["foundation", "targeting"]
    FlagsRuntime.reset()
    expect(() => createFlagsKernel({capabilities: ["targeting", "rollout"]}, {adapter})).toThrow(
      expect.objectContaining({code: FLAGS_ERRORS.ADAPTER_INCOMPLETE.code}),
    )
  })

  it("rolls back every collection inside a memory transaction", async () => {
    const adapter = new MemoryFlagsAdapter()
    await adapter.collections.flags.create({
      tenantId: null,
      key: "a",
      type: "boolean",
      status: "active",
      owner: "test",
      defaultValue: false,
      fallbackValue: false,
      variantKeys: [],
      version: 1,
    } as any)
    await expect(adapter.transaction(async tx => {
      await tx.collections.flags.create({
        tenantId: null,
        key: "b",
        type: "boolean",
        status: "active",
        owner: "test",
        defaultValue: false,
        fallbackValue: false,
        variantKeys: [],
        version: 1,
      } as any)
      await tx.collections.audits.create({
        tenantId: null,
        action: "rollback",
        resource: "flag",
        outcome: "success",
      } as any)
      throw new Error("boom")
    })).rejects.toThrow("boom")
    expect((await adapter.collections.flags.findMany()).map(flag => flag.key)).toEqual(["a"])
    expect(await adapter.collections.audits.count()).toBe(0)
  })

  it("reports a healthy diagnostic and detects pending migrations", async () => {
    const {kernel} = await makeKernel({capabilities: ["targeting", "rollout", "kill-switch"], persistence: {orm: "generic"}})
    const health = await kernel.health()
    expect(health.status).not.toBe("unhealthy")
    expect(health.adapter).toBe("memory")
    expect(health.adapterVersion).toBeTruthy()
    expect(health.mode).toBe("single")
    expect(health.checks.map(check => check.name)).toEqual(expect.arrayContaining([
      "adapter", "flags", "kill-switches", "rollout", "cache", "migrations",
    ]))
    expect(health.capabilities).toEqual(["foundation", "targeting", "rollout", "kill-switch"])
    expect(health.migrations.pending).toEqual(["generic:initial"])
    expect(health.cache.enabled).toBe(true)
    expect(health.counts.flags).toBe(0)
  })

  it("gates disabled capabilities with a stable error", async () => {
    const {kernel} = await makeKernel({capabilities: ["targeting"]})
    await expect(kernel.targeting.createSegment({key: "beta", rules: []})).resolves.toBeDefined()
    await expect(kernel.rollouts.list()).rejects.toMatchObject({code: FLAGS_ERRORS.CAPABILITY_DISABLED.code})
    await expect(kernel.killSwitches.list()).rejects.toMatchObject({code: FLAGS_ERRORS.CAPABILITY_DISABLED.code})
    await expect(kernel.experiments.list()).rejects.toMatchObject({code: FLAGS_ERRORS.CAPABILITY_DISABLED.code})
    await expect(kernel.experiments.listExposures()).rejects.toMatchObject({code: FLAGS_ERRORS.CAPABILITY_DISABLED.code})
  })
})
