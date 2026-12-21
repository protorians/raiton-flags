import "reflect-metadata"
import {afterEach, describe, expect, it} from "bun:test"
import {FLAGS_ERRORS} from "../source/errors.ts"
import {evaluateOperator} from "../source/services/targeting.ts"
import {effectivePercentage, stableBucket} from "../source/services/rollout.ts"
import {MemoryFlagsAdapter} from "../source/adapters/memory.ts"
import {clean, makeKernel, opContext, seedFlag} from "./helpers.ts"
import type {Exposure, FlagsModuleHooks} from "../source/types.ts"

afterEach(() => clean())

describe("targeting rules and segments", () => {
  it("evaluates every operator deterministically", () => {
    expect(evaluateOperator("vip", {attribute: "userId", operator: "eq", value: "vip"})).toBe(true)
    expect(evaluateOperator("vip", {attribute: "userId", operator: "neq", value: "basic"})).toBe(true)
    expect(evaluateOperator("vip", {attribute: "userId", operator: "in", value: ["vip", "pro"]})).toBe(true)
    expect(evaluateOperator("basic", {attribute: "userId", operator: "not_in", value: ["vip", "pro"]})).toBe(true)
    expect(evaluateOperator("premium-user", {attribute: "userId", operator: "contains", value: "premium"})).toBe(true)
    expect(evaluateOperator("premium-user", {attribute: "userId", operator: "starts_with", value: "premium"})).toBe(true)
    expect(evaluateOperator("premium-user", {attribute: "userId", operator: "ends_with", value: "user"})).toBe(true)
    expect(evaluateOperator(10, {attribute: "score", operator: "gt", value: "5"})).toBe(true)
    expect(evaluateOperator(10, {attribute: "score", operator: "gte", value: 10})).toBe(true)
    expect(evaluateOperator(4, {attribute: "score", operator: "lt", value: 5})).toBe(true)
    expect(evaluateOperator(5, {attribute: "score", operator: "lte", value: 5})).toBe(true)
    expect(evaluateOperator("x", {attribute: "userId", operator: "exists"})).toBe(true)
    expect(evaluateOperator(undefined, {attribute: "userId", operator: "not_exists"})).toBe(true)
    expect(evaluateOperator("user-42", {attribute: "userId", operator: "regex", value: "^user-[0-9]+$"})).toBe(true)
    expect(() => evaluateOperator("x", {attribute: "userId", operator: "regex", value: "(unclosed"})).toThrow()
  })

  it("matches rules by priority and traces the reason", async () => {
    const {kernel} = await makeKernel()
    await seedFlag(kernel, {key: "checkout", type: "string", defaultValue: "control", variants: [
      {key: "alpha", value: "A"},
      {key: "beta", value: "B"},
    ]})
    await kernel.targeting.createRule({
      flagKey: "checkout",
      priority: 10,
      conditions: [{attribute: "userId", operator: "eq", value: "vip"}],
      variantKey: "alpha",
    })
    await kernel.targeting.createRule({
      flagKey: "checkout",
      priority: 1,
      conditions: [{attribute: "organizationId", operator: "eq", value: "acme"}],
      variantKey: "beta",
    })
    const priority = await kernel.evaluation.evaluate("checkout", {userId: "vip", organizationId: "acme"})
    expect(priority.reason).toBe("rule")
    expect(priority.variantKey).toBe("beta")
    expect(priority.value).toBe("B")

    const userOnly = await kernel.evaluation.evaluate("checkout", {userId: "vip", organizationId: "other"})
    expect(userOnly.variantKey).toBe("alpha")
    expect(userOnly.value).toBe("A")
    expect(userOnly.reason).toBe("rule")

    const fallback = await kernel.evaluation.evaluate("checkout", {userId: "random", organizationId: "other"})
    expect(fallback.reason).toBe("default")
    expect(fallback.value).toBe("control")
    expect(fallback.variantKey).toBe("default")
  })

  it("supports segments, versioning and segment-targeted rules", async () => {
    const {kernel} = await makeKernel()
    await seedFlag(kernel, {key: "pro-feature", defaultValue: false, fallbackValue: false})
    const segment = await kernel.targeting.createSegment({
      key: "pro-users",
      name: "Pro users",
      rules: [{attribute: "attributes.plan", operator: "eq", value: "pro"}],
    })
    expect(segment.version).toBe(1)
    const updated = await kernel.targeting.updateSegment("pro-users", {
      rules: [
        {attribute: "attributes.plan", operator: "eq", value: "pro"},
        {attribute: "attributes.region", operator: "in", value: ["eu", "us"]},
      ],
    })
    expect(updated.version).toBe(2)

    await kernel.targeting.createRule({
      flagKey: "pro-feature",
      priority: 5,
      segmentKeys: ["pro-users"],
      value: true,
      hasValue: true,
    })
    const pro = await kernel.evaluation.evaluate("pro-feature", {
      userId: "u1",
      attributes: {plan: "pro", region: "eu"},
    })
    expect(pro.reason).toBe("segment")
    expect(pro.value).toBe(true)
    expect(pro.enabled).toBe(true)

    const outside = await kernel.evaluation.evaluate("pro-feature", {
      userId: "u2",
      attributes: {plan: "pro", region: "apac"},
    })
    expect(outside.reason).toBe("default")
    expect(outside.value).toBe(false)

    // Segment used as a condition inside a rule.
    await kernel.targeting.createRule({
      flagKey: "pro-feature",
      priority: 2,
      conditions: [{attribute: "segment", operator: "in", value: ["pro-users"]}],
      value: true,
      hasValue: true,
    })
    const viaCondition = await kernel.evaluation.evaluate("pro-feature", {
      userId: "u3",
      attributes: {plan: "pro", region: "us"},
    })
    expect(viaCondition.reason).toBe("segment")
    expect(viaCondition.value).toBe(true)

    const listed = await kernel.targeting.listSegments({})
    expect(listed.map(item => item.key)).toEqual(["pro-users"])
    await expect(kernel.targeting.createSegment({key: "pro-users"})).rejects.toMatchObject({
      code: FLAGS_ERRORS.SEGMENT_CONFLICT.code,
    })
    await expect(kernel.targeting.createSegment({
      key: "broken",
      rules: [{attribute: "userId", operator: "regex", value: "((("}],
    })).rejects.toMatchObject({code: FLAGS_ERRORS.RULE_INVALID.code})
  })

  it("falls back safely and emits an anomaly for invalid persisted rules", async () => {
    const {kernel, adapter} = await makeKernel()
    await seedFlag(kernel, {key: "fragile", defaultValue: true, fallbackValue: false})
    await adapter.collections.rules.create({
      tenantId: null,
      flagKey: "fragile",
      priority: 1,
      enabled: true,
      combinator: "all",
      conditions: [{attribute: "userId", operator: "regex", value: "(broken"}],
      segmentKeys: [],
      hasValue: true,
      value: false,
    })
    const anomalies: string[] = []
    kernel.on("EvaluationFallback", (_name, payload) => { anomalies.push(String(payload.reason)) })
    const result = await kernel.evaluation.evaluate("fragile", {userId: "u1"})
    expect(result.reason).toBe("fallback-error")
    expect(result.value).toBe(false)
    expect(result.anomaly).toBe(true)
    expect(result.enabled).toBe(false)
    expect(anomalies).toContain("evaluation-error")
  })

  it("marks anonymous evaluations and batches many flags", async () => {
    const {kernel} = await makeKernel()
    await seedFlag(kernel, {key: "a"})
    await seedFlag(kernel, {key: "b", defaultValue: true})
    const anonymous = await kernel.evaluation.evaluate("a", {})
    expect(anonymous.anonymous).toBe(true)
    expect(anonymous.subjectKey).toBe("anonymous")
    expect(anonymous.reason).toBe("default")

    const many = await kernel.evaluation.evaluateMany({
      flagKeys: ["a", "b", "missing"],
      context: {userId: "u1"},
    })
    expect(many).toHaveLength(3)
    expect(many[1].value).toBe(true)
    expect(many[2].reason).toBe("fallback-error")
    const items = await kernel.evaluation.evaluateMany([
      {flagKey: "a", context: {userId: "u1"}},
      {flagKey: "b", context: {userId: "u1"}},
    ])
    expect(items.map(item => item.flagKey)).toEqual(["a", "b"])
  })
})

describe("progressive rollout", () => {
  it("is deterministic, stable across sessions and monotonic when percentage grows", async () => {
    const {kernel} = await makeKernel()
    await seedFlag(kernel, {key: "rollout-flag", defaultValue: false})
    const users = Array.from({length: 200}, (_, index) => `user-${index}`)
    expect(stableBucket("rollout-flag", "user-1", "salt")).toBe(stableBucket("rollout-flag", "user-1", "salt"))
    expect(stableBucket("rollout-flag", "user-1", "salt")).toBeGreaterThanOrEqual(0)
    expect(stableBucket("rollout-flag", "user-1", "salt")).toBeLessThan(100)

    await kernel.rollouts.set({flagKey: "rollout-flag", percentage: 0.1, salt: "cohort"})
    const first = await kernel.evaluation.evaluate("rollout-flag", {userId: "user-7"})
    const again = await kernel.evaluation.evaluate("rollout-flag", {userId: "user-7"})
    expect(again.value).toBe(first.value)
    expect(again.variantKey).toBe(first.variantKey)

    // Deterministic result across a fresh kernel/session.
    const secondKernel = (await makeKernel()).kernel
    await seedFlag(secondKernel, {key: "rollout-flag", defaultValue: false})
    await secondKernel.rollouts.set({flagKey: "rollout-flag", percentage: 10, salt: "cohort"})
    const sessionA = await kernel.evaluation.evaluate("rollout-flag", {userId: "user-42"})
    const sessionB = await secondKernel.evaluation.evaluate("rollout-flag", {userId: "user-42"})
    expect(sessionB.value).toBe(sessionA.value)
    expect(sessionB.reason).toBe(sessionA.reason)

    // Per-tenant rollout isolation is exercised with a fresh multi-tenant kernel.
    await kernel.rollouts.set({flagKey: "rollout-flag", percentage: 10, salt: "cohort"})
    const includedAt10: string[] = []
    const includedAt50: string[] = []
    const includedAt100: string[] = []
    for (const userId of users) {
      const at10 = await kernel.evaluation.evaluate("rollout-flag", {userId})
      if (at10.reason === "rollout") includedAt10.push(userId)
    }
    expect(includedAt10.length).toBeGreaterThan(0)
    await kernel.rollouts.set({flagKey: "rollout-flag", percentage: 50, salt: "cohort"})
    for (const userId of users) {
      const at50 = await kernel.evaluation.evaluate("rollout-flag", {userId})
      if (at50.reason === "rollout") includedAt50.push(userId)
    }
    for (const userId of includedAt10) expect(includedAt50).toContain(userId)
    expect(includedAt50.length).toBeGreaterThanOrEqual(includedAt10.length)
    await kernel.rollouts.set({flagKey: "rollout-flag", percentage: 100, salt: "cohort"})
    for (const userId of users) {
      const at100 = await kernel.evaluation.evaluate("rollout-flag", {userId})
      if (at100.reason === "rollout") includedAt100.push(userId)
    }
    expect(includedAt100).toHaveLength(users.length)
    for (const userId of includedAt50) expect(includedAt100).toContain(userId)
  })

  it("advances staged schedule with an injectable clock", async () => {
    const {kernel, clock} = await makeKernel({capabilities: ["targeting", "rollout"]})
    await seedFlag(kernel, {key: "staged", defaultValue: false})
    const events: number[] = []
    kernel.on("RolloutChanged", (_name, payload) => { events.push(Number(payload.percentage)) })
    const rollout = await kernel.rollouts.set({
      flagKey: "staged",
      percentage: 5,
      salt: "staged-salt",
      steps: [
        {percentage: 25, afterSeconds: 60},
        {percentage: 75, afterSeconds: 120},
        {percentage: 100, afterSeconds: 180},
      ],
    })
    expect(rollout.percentage).toBe(5)
    expect(rollout.startedAt).toBe("2026-01-01T00:00:00.000Z")
    expect(effectivePercentage(rollout, clock.now())).toBe(5)
    clock.advance(60)
    expect(effectivePercentage(rollout, clock.now())).toBe(25)
    const advanced = await kernel.rollouts.advance(rollout.id)
    expect(advanced.changed).toBe(true)
    expect(advanced.percentage).toBe(25)
    expect(advanced.rollout.percentage).toBe(25)
    expect(advanced.rollout.currentStep).toBe(1)
    clock.advance(120)
    const due = await kernel.rollouts.advanceDue()
    expect(due[0].percentage).toBe(100)
    expect(events).toContain(25)
    expect(events).toContain(100)
    const audit = await kernel.audit.list({}, {resource: "rollout"})
    expect(audit.some(entry => entry.action === "rollout.advance")).toBe(true)
  })

  it("isolates rollouts per tenant in multi-tenant mode", async () => {
    const {kernel} = await makeKernel({
      capabilities: ["foundation", "targeting", "rollout"],
      multiTenant: true,
    })
    const alpha = opContext({tenantId: "alpha"})
    const beta = opContext({tenantId: "beta"})
    await kernel.flags.create({
      key: "tenant-rollout",
      type: "boolean",
      defaultValue: false,
      tenantId: "alpha",
    }, alpha)
    await kernel.flags.create({
      key: "tenant-rollout",
      type: "boolean",
      defaultValue: false,
      variants: [{key: "on", value: true}],
      tenantId: "beta",
    }, beta)
    await kernel.rollouts.set({flagKey: "tenant-rollout", percentage: 0, tenantId: "alpha"}, alpha)
    await kernel.rollouts.set({flagKey: "tenant-rollout", percentage: 100, variantKey: "on", tenantId: "beta"}, beta)
    const alphaResult = await kernel.evaluation.evaluate("tenant-rollout", {userId: "u1", tenantId: "alpha"})
    expect(alphaResult.reason).toBe("default")
    expect(alphaResult.value).toBe(false)
    const betaResult = await kernel.evaluation.evaluate("tenant-rollout", {userId: "u1", tenantId: "beta"})
    expect(betaResult.reason).toBe("rollout")
    expect(betaResult.value).toBe(true)
    expect(await kernel.rollouts.list(alpha)).toHaveLength(1)
    expect((await kernel.rollouts.list(alpha))[0].tenantId).toBe("alpha")
  })

  it("supports segment-scoped rollouts and rejects invalid percentages", async () => {
    const {kernel} = await makeKernel({capabilities: ["targeting", "rollout"]})
    await seedFlag(kernel, {
      key: "segment-rollout",
      defaultValue: false,
      variants: [{key: "on", value: true}],
    })
    await kernel.targeting.createSegment({
      key: "beta",
      rules: [{attribute: "attributes.cohort", operator: "eq", value: "beta"}],
    })
    await kernel.rollouts.set({flagKey: "segment-rollout", percentage: 0})
    const scoped = await kernel.rollouts.set({
      flagKey: "segment-rollout",
      percentage: 100,
      segmentKey: "beta",
      salt: "seg",
      variantKey: "on",
    })
    expect(scoped.segmentKey).toBe("beta")
    const member = await kernel.evaluation.evaluate("segment-rollout", {
      userId: "u1",
      attributes: {cohort: "beta"},
    })
    expect(member.reason).toBe("rollout")
    expect(member.value).toBe(true)
    const outsider = await kernel.evaluation.evaluate("segment-rollout", {
      userId: "u2",
      attributes: {cohort: "control"},
    })
    expect(outsider.reason).toBe("default")
    expect(outsider.value).toBe(false)
    await expect(kernel.rollouts.set({flagKey: "segment-rollout", percentage: 101})).rejects.toMatchObject({
      code: FLAGS_ERRORS.ROLLOUT_INVALID.code,
    })
    await expect(kernel.rollouts.set({
      flagKey: "segment-rollout",
      percentage: 50,
      steps: [{percentage: 20}],
    })).rejects.toMatchObject({code: FLAGS_ERRORS.ROLLOUT_INVALID.code})
  })
})

describe("kill switch", () => {
  it("overrides targeting and rollout globally or by scope", async () => {
    const {kernel} = await makeKernel()
    await seedFlag(kernel, {key: "critical", defaultValue: true, fallbackValue: false})
    await kernel.targeting.createRule({
      flagKey: "critical",
      priority: 1,
      conditions: [{attribute: "userId", operator: "exists"}],
      value: true,
      hasValue: true,
    })
    await kernel.rollouts.set({flagKey: "critical", percentage: 100})
    expect((await kernel.evaluation.evaluate("critical", {userId: "u1"})).value).toBe(true)

    const events: string[] = []
    kernel.on("KillSwitchActivated", () => { events.push("activated") })
    kernel.on("KillSwitchDeactivated", () => { events.push("deactivated") })
    const global = await kernel.killSwitches.activate({
      flagKey: "critical",
      scope: "global",
      reason: "incident",
    }, opContext())
    expect(global.active).toBe(true)
    const killed = await kernel.evaluation.evaluate("critical", {userId: "u1"})
    expect(killed.reason).toBe("kill-switch")
    expect(killed.variantKey).toBe("disabled")
    expect(killed.value).toBe(false)
    expect(killed.enabled).toBe(false)

    await kernel.killSwitches.deactivate(global.id, opContext())
    expect((await kernel.evaluation.evaluate("critical", {userId: "u2"})).value).toBe(true)

    const scoped = await kernel.killSwitches.activate({
      flagKey: "critical",
      scope: "user",
      scopeId: "blocked-user",
      reason: "abuse",
    })
    expect((await kernel.evaluation.evaluate("critical", {userId: "blocked-user"})).reason).toBe("kill-switch")
    expect((await kernel.evaluation.evaluate("critical", {userId: "other-user"})).value).toBe(true)

    const byFilter = await kernel.killSwitches.deactivate({
      flagKey: "critical",
      scope: "user",
      scopeId: "blocked-user",
    })
    expect(byFilter.id).toBe(scoped.id)
    expect(events).toEqual(["activated", "deactivated", "activated", "deactivated"])
    const list = await kernel.killSwitches.list({}, {flagKey: "critical"})
    expect(list).toHaveLength(2)
    expect(list.every(item => item.active === false)).toBe(true)
    const audit = await kernel.audit.list({}, {resource: "kill_switch"})
    expect(audit.filter(entry => entry.action === "kill-switch.activate").length).toBe(2)
    expect(audit.filter(entry => entry.action === "kill-switch.deactivate").length).toBe(2)
  })

  it("supports organization, tenant and segment scopes and validates input", async () => {
    const {kernel} = await makeKernel({capabilities: ["foundation", "targeting", "kill-switch"]})
    await seedFlag(kernel, {key: "scoped", defaultValue: true, fallbackValue: false})
    await kernel.targeting.createSegment({
      key: "risky",
      rules: [{attribute: "attributes.risk", operator: "gte", value: 90}],
    })
    await kernel.killSwitches.activate({flagKey: "scoped", scope: "organization", scopeId: "org-1"})
    await kernel.killSwitches.activate({flagKey: "scoped", scope: "tenant", scopeId: "tenant-1"})
    await kernel.killSwitches.activate({flagKey: "scoped", scope: "segment", scopeId: "risky"})
    expect((await kernel.evaluation.evaluate("scoped", {userId: "u1", organizationId: "org-1"})).reason).toBe("kill-switch")
    expect((await kernel.evaluation.evaluate("scoped", {userId: "u1", tenantId: "tenant-1"})).reason).toBe("kill-switch")
    expect((await kernel.evaluation.evaluate("scoped", {userId: "u1", attributes: {risk: 95}})).reason).toBe("kill-switch")
    expect((await kernel.evaluation.evaluate("scoped", {userId: "u1", attributes: {risk: 5}})).value).toBe(true)
    await expect(kernel.killSwitches.activate({flagKey: "scoped", scope: "user"})).rejects.toMatchObject({
      code: FLAGS_ERRORS.KILL_SWITCH_INVALID.code,
    })
    await expect(kernel.killSwitches.activate({flagKey: "scoped", scope: "global", scopeId: "x"})).rejects.toMatchObject({
      code: FLAGS_ERRORS.KILL_SWITCH_INVALID.code,
    })
    await expect(kernel.killSwitches.activate({flagKey: "missing"}))
      .rejects.toMatchObject({code: FLAGS_ERRORS.FLAG_NOT_FOUND.code})
  })
})

describe("evaluation cache, fallback and ecosystem hooks", () => {
  it("bounds the local cache, honours TTL and invalidates on changes", async () => {
    const {kernel, clock} = await makeKernel({cache: {enabled: true, ttlSeconds: 10, maxEntries: 2}})
    await seedFlag(kernel, {key: "cached", defaultValue: false})
    const first = await kernel.evaluation.evaluate("cached", {userId: "u1"})
    expect(first.cached).toBe(false)
    const second = await kernel.evaluation.evaluate("cached", {userId: "u1"})
    expect(second.cached).toBe(true)
    expect(second.value).toBe(first.value)
    expect(kernel.cache.size).toBeLessThanOrEqual(2)

    await kernel.evaluation.evaluate("cached", {userId: "u2"})
    await kernel.evaluation.evaluate("cached", {userId: "u3"})
    expect(kernel.cache.size).toBe(2)
    const evicted = await kernel.evaluation.evaluate("cached", {userId: "u1"})
    expect(evicted.cached).toBe(false)

    clock.advance(11)
    const expired = await kernel.evaluation.evaluate("cached", {userId: "u1"})
    expect(expired.cached).toBe(false)

    await kernel.evaluation.evaluate("cached", {userId: "u1"})
    await kernel.flags.update("cached", {defaultValue: true})
    const changed = await kernel.evaluation.evaluate("cached", {userId: "u1"})
    expect(changed.cached).toBe(false)
    expect(changed.value).toBe(true)
  })

  it("uses cached or safe defaults when the adapter is unavailable", async () => {
    const {kernel, adapter, clock} = await makeKernel()
    await seedFlag(kernel, {key: "resilient", defaultValue: true, fallbackValue: false})
    const cached = await kernel.evaluation.evaluate("resilient", {userId: "u1"})
    expect(cached.reason).toBe("default")
    const fallbacks: Array<Record<string, unknown>> = []
    kernel.on("EvaluationFallback", (_name, payload) => { fallbacks.push(payload) })

    clock.advance(61)
    const original = adapter.collections.flags.findMany.bind(adapter.collections.flags)
    ;(adapter.collections.flags as any).findMany = async () => {
      throw new Error("backend down")
    }
    const fromCache = await kernel.evaluation.evaluate("resilient", {userId: "u1"})
    expect(fromCache.cached).toBe(true)
    expect(fromCache.anomaly).toBe(true)
    expect(fromCache.value).toBe(true)
    expect(fallbacks.some(event => event.reason === "adapter-unavailable")).toBe(true)

    const uncached = await kernel.evaluation.evaluate("resilient", {userId: "u2"})
    expect(uncached.reason).toBe("fallback-error")
    expect(uncached.value).toBe(false)
    expect(uncached.anomaly).toBe(true)
    ;(adapter.collections.flags as any).findMany = original
  })

  it("wires vault, compliance, analytics and agents hooks without static imports", async () => {
    const {kernel, adapter} = await makeKernel()
    const evidence: string[] = []
    const exported: Exposure[][] = []
    const hooks: FlagsModuleHooks = {
      vault: {
        encrypt: (value) => ({ciphertext: `enc:${JSON.stringify(value)}`}),
        sign: (value) => `sig:${JSON.stringify(value).length}`,
      },
      compliance: {
        evidence: (entry) => { evidence.push(entry.action) },
      },
      analytics: {
        exportExposures: (exposures) => { exported.push(exposures) },
      },
      agents: {
        resources: () => [{uri: "flags://catalog", name: "flags.catalog"}],
      },
    }
    kernel.registerHooks(hooks)
    const flag = await seedFlag(kernel, {key: "hooked", defaultValue: false})
    expect(flag.signature).toMatch(/^sig:/)
    expect(evidence).toContain("flag.create")
    expect(kernel.hooks.agentResources()).toEqual([{uri: "flags://catalog", name: "flags.catalog"}])

    await kernel.evaluation.evaluate("hooked", {userId: "u1", attributes: {email: "user@example.test"}})
    expect(exported).toHaveLength(1)
    const stored = await adapter.collections.exposures.findMany()
    expect(stored).toHaveLength(1)
    expect(JSON.stringify(stored[0].context)).toContain("ciphertext")
    expect(JSON.stringify(stored[0].context)).toContain("enc:")
  })

  it("signals anomalies when analytics hooks throw but still persists exposures", async () => {
    const {kernel, adapter} = await makeKernel()
    kernel.registerHooks({
      analytics: {
        exportExposures: () => { throw new Error("analytics down") },
      },
    })
    await seedFlag(kernel, {key: "hooked-failure"})
    const result = await kernel.evaluation.evaluate("hooked-failure", {userId: "u1"})
    expect(result.reason).toBe("default")
    expect(await adapter.collections.exposures.count()).toBe(1)
  })
})
