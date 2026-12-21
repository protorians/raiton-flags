import "reflect-metadata"
import {afterEach, describe, expect, it} from "bun:test"
import {FLAGS_ERRORS, FlagsError} from "../source/errors.ts"
import {sanitizeEventPayload} from "../source/kernel.ts"
import {clean, makeKernel, opContext, seedFlag} from "./helpers.ts"

afterEach(() => clean())

describe("typed flags, versioning and audit", () => {
  it("creates every flag type with safe fallbacks and variants", async () => {
    const {kernel} = await makeKernel()
    const boolean = await kernel.flags.create({key: "checkout.v2", type: "boolean", owner: "payments"})
    expect(boolean.type).toBe("boolean")
    expect(boolean.defaultValue).toBe(false)
    expect(boolean.fallbackValue).toBe(false)
    expect(boolean.status).toBe("active")
    expect(boolean.version).toBe(1)

    const text = await kernel.flags.create({
      key: "banner",
      type: "string",
      defaultValue: "off",
      variants: [
        {key: "on", value: "Welcome"},
        {key: "off", value: "off"},
      ],
      defaultVariantKey: "on",
      owner: "growth",
    })
    expect(text.defaultValue).toBe("off")
    expect(text.variantKeys).toEqual(["on", "off"])
    expect((await kernel.flags.variants("banner")).map(variant => variant.key)).toEqual(["off", "on"])

    const number = await kernel.flags.create({key: "limit", type: "number", defaultValue: 5, owner: "platform"})
    expect(number.defaultValue).toBe(5)
    const json = await kernel.flags.create({key: "layout", type: "json", defaultValue: {columns: 2}, owner: "web"})
    expect(json.defaultValue).toEqual({columns: 2})
    const fallbackJson = await kernel.flags.create({key: "nullable", type: "json", owner: "web"})
    expect(fallbackJson.fallbackValue).toBeNull()
  })

  it("rejects inconsistent types, variants and duplicates", async () => {
    const {kernel} = await makeKernel()
    await expect(kernel.flags.create({
      key: "bad-default",
      type: "boolean",
      defaultValue: "yes",
    })).rejects.toMatchObject({code: FLAGS_ERRORS.FLAG_INVALID.code})
    await expect(kernel.flags.create({
      key: "bad-variant",
      type: "number",
      variants: [{key: "a", value: "not-a-number"}],
    })).rejects.toMatchObject({code: FLAGS_ERRORS.FLAG_INVALID.code})
    await expect(kernel.flags.create({
      key: "dup-variant",
      type: "string",
      variants: [{key: "a", value: "1"}, {key: "a", value: "2"}],
    })).rejects.toMatchObject({code: FLAGS_ERRORS.FLAG_INVALID.code})
    await expect(kernel.flags.create({
      key: "unknown-default",
      type: "string",
      variants: [{key: "a", value: "1"}],
      defaultVariantKey: "missing",
    })).rejects.toMatchObject({code: FLAGS_ERRORS.FLAG_INVALID.code})
    await expect(kernel.flags.create({key: "invalid key!", type: "boolean"})).rejects.toMatchObject({
      code: FLAGS_ERRORS.FLAG_INVALID.code,
    })
    await seedFlag(kernel, {key: "unique"})
    await expect(kernel.flags.create({key: "unique", type: "boolean"})).rejects.toMatchObject({
      code: FLAGS_ERRORS.FLAG_CONFLICT.code,
    })
    const {kernel: strict} = await makeKernel({flags: {requireOwner: true}})
    await expect(strict.flags.create({key: "needs-owner", type: "boolean"})).rejects.toMatchObject({
      code: FLAGS_ERRORS.FLAG_INVALID.code,
    })
  })

  it("increments versions, records audit and publishes sanitized events", async () => {
    const {kernel, clock} = await makeKernel()
    const events: Array<{name: string; payload: Record<string, unknown>}> = []
    kernel.on("FlagCreated", (_name, payload) => { events.push({name: "created", payload}) })
    kernel.on("FlagUpdated", (_name, payload) => { events.push({name: "updated", payload}) })
    kernel.on("AuditRecorded", (_name, payload) => { events.push({name: "audit", payload}) })

    const flag = await seedFlag(kernel, {key: "versioned"})
    clock.advance(1)
    const updated = await kernel.flags.update("versioned", {status: "archived", defaultValue: true}, opContext())
    expect(updated.version).toBe(2)
    expect(updated.status).toBe("archived")
    expect(updated.defaultValue).toBe(true)
    expect(updated.updatedBy).toBe("actor-1")
    expect(events.some(event => event.name === "created")).toBe(true)
    expect(events.some(event => event.name === "updated")).toBe(true)
    expect(events.some(event => event.name === "audit")).toBe(true)

    const audit = await kernel.audit.list({}, {resource: "flag"})
    expect(audit.some(entry => entry.action === "flag.create")).toBe(true)
    const updateAudit = audit.find(entry => entry.action === "flag.update")
    expect(updateAudit?.actorId).toBe("actor-1")
    expect(updateAudit?.correlationId).toBe("corr-1")
    expect(updateAudit?.resourceId).toBe(flag.id)

    // Built-in sanitizer redacts secret-like keys recursively.
    const sanitized = sanitizeEventPayload({
      key: "safe",
      token: "abc",
      nested: {secret: "xyz", password: "p", ok: true},
    }) as any
    expect(sanitized.token).toBe("[REDACTED]")
    expect(sanitized.nested.secret).toBe("[REDACTED]")
    expect(sanitized.nested.ok).toBe(true)
    const emitted: Record<string, unknown>[] = []
    kernel.on("FlagUpdated", (_name, payload) => { emitted.push(payload) })
    await kernel.emit("FlagUpdated", {key: "safe", signingKey: "very-secret-value"}, {actorId: "actor-1"})
    expect(JSON.stringify(emitted)).not.toContain("very-secret-value")
    expect(emitted[0].occurredAt).toBe("2026-01-01T00:00:01.000Z")
  })

  it("lists flags with filters and emits an anomaly when a deleted flag is evaluated", async () => {
    const {kernel} = await makeKernel()
    await seedFlag(kernel, {key: "alpha"})
    const stringFlag = await kernel.flags.create({key: "beta", type: "string", status: "archived", owner: "team"})
    expect(stringFlag.status).toBe("archived")
    expect((await kernel.flags.list({}, {status: "active"})).map(flag => flag.key)).toEqual(["alpha"])
    expect((await kernel.flags.list({}, {type: "string"})).map(flag => flag.key)).toEqual(["beta"])
    expect((await kernel.flags.list({}, {search: "alp"})).map(flag => flag.key)).toEqual(["alpha"])
    expect((await kernel.flags.get("alpha")).key).toBe("alpha")
    await expect(kernel.flags.get("missing")).rejects.toMatchObject({code: FLAGS_ERRORS.FLAG_NOT_FOUND.code})

    const fallbacks: Array<Record<string, unknown>> = []
    kernel.on("EvaluationFallback", (_name, payload) => { fallbacks.push(payload) })
    const deleted = await kernel.flags.delete("alpha", opContext())
    expect(deleted.deleted).toBe(true)
    const result = await kernel.evaluation.evaluate("alpha", {userId: "u1"})
    expect(result.reason).toBe("fallback-error")
    expect(result.value).toBe(false)
    expect(result.enabled).toBe(false)
    expect(result.anomaly).toBe(true)
    expect(result.flagVersion).toBe(0)
    expect(fallbacks.length).toBeGreaterThan(0)
    expect(fallbacks[0].reason).toBe("flag-not-found")
  })

  it("enforces quotas for flags and variants", async () => {
    const {kernel} = await makeKernel({quotas: {maxFlags: 2}})
    await seedFlag(kernel, {key: "one"})
    await seedFlag(kernel, {key: "two"})
    await expect(seedFlag(kernel, {key: "three"})).rejects.toMatchObject({
      code: FLAGS_ERRORS.QUOTA_EXCEEDED.code,
      details: expect.objectContaining({dimension: "maxFlags"}),
    })
    const {kernel: variantLimit} = await makeKernel({flags: {maxVariants: 2}})
    await expect(variantLimit.flags.create({
      key: "too-many",
      type: "string",
      variants: [{key: "a", value: "1"}, {key: "b", value: "2"}, {key: "c", value: "3"}],
    })).rejects.toMatchObject({code: FLAGS_ERRORS.QUOTA_EXCEEDED.code})
  })
})

describe("multi-tenant isolation", () => {
  it("requires a tenant, refuses foreign records and prevents leakage", async () => {
    const {kernel} = await makeKernel({multiTenant: true})
    await expect(seedFlag(kernel, {key: "no-tenant"})).rejects.toMatchObject({
      code: FLAGS_ERRORS.TENANT_REQUIRED.code,
    })
    const alphaCtx = opContext({tenantId: "alpha"})
    const betaCtx = opContext({tenantId: "beta"})
    const flag = await kernel.flags.create({
      key: "tenant-feature",
      type: "boolean",
      defaultValue: true,
      tenantId: "alpha",
    }, alphaCtx)
    expect(flag.tenantId).toBe("alpha")

    await expect(kernel.flags.create({
      key: "mismatch",
      type: "boolean",
      tenantId: "beta",
    }, alphaCtx)).rejects.toMatchObject({code: FLAGS_ERRORS.TENANT_FORBIDDEN.code})

    expect(await kernel.flags.list(alphaCtx)).toHaveLength(1)
    expect(await kernel.flags.list(betaCtx)).toHaveLength(0)
    await expect(kernel.flags.get("tenant-feature", betaCtx)).rejects.toMatchObject({
      code: FLAGS_ERRORS.TENANT_FORBIDDEN.code,
    })
    await expect(kernel.flags.update("tenant-feature", {description: "hacked"}, betaCtx)).rejects.toMatchObject({
      code: FLAGS_ERRORS.TENANT_FORBIDDEN.code,
    })
    await expect(kernel.flags.delete("tenant-feature", betaCtx)).rejects.toMatchObject({
      code: FLAGS_ERRORS.TENANT_FORBIDDEN.code,
    })

    await expect(kernel.evaluation.evaluate("tenant-feature", {userId: "u1"})).rejects.toMatchObject({
      code: FLAGS_ERRORS.TENANT_REQUIRED.code,
    })
    const betaResult = await kernel.evaluation.evaluate("tenant-feature", {userId: "u1", tenantId: "beta"})
    expect(betaResult.reason).toBe("fallback-error")
    expect(betaResult.value).toBe(false)
    expect(betaResult.anomaly).toBe(true)
    const alphaResult = await kernel.evaluation.evaluate("tenant-feature", {userId: "u1", tenantId: "alpha"})
    expect(alphaResult.reason).toBe("default")
    expect(alphaResult.value).toBe(true)
    expect(alphaResult.tenantId).toBe("alpha")

    // Assignments and exposures stay scoped to their tenant.
    const exposures = await kernel.experiments.listExposures(betaCtx)
    expect(exposures).toEqual([])
    const alphaExposures = await kernel.experiments.listExposures(alphaCtx)
    expect(alphaExposures.length).toBeGreaterThan(0)
    expect(alphaExposures[0].tenantId).toBe("alpha")
  })

  it("rejects cross-tenant rules, segments and rollouts", async () => {
    const {kernel} = await makeKernel({multiTenant: true})
    const alpha = opContext({tenantId: "alpha"})
    const beta = opContext({tenantId: "beta"})
    await kernel.flags.create({key: "alpha-flag", type: "boolean", tenantId: "alpha"}, alpha)
    const segment = await kernel.targeting.createSegment({
      key: "vip",
      rules: [{attribute: "attributes.tier", operator: "eq", value: "vip"}],
      tenantId: "alpha",
    }, alpha)
    expect(segment.tenantId).toBe("alpha")
    expect(await kernel.targeting.listSegments(beta)).toEqual([])
    await expect(kernel.targeting.getSegment(segment.id, beta)).rejects.toMatchObject({
      code: FLAGS_ERRORS.TENANT_FORBIDDEN.code,
    })
    await expect(kernel.targeting.createRule({
      flagKey: "alpha-flag",
      conditions: [],
      tenantId: "alpha",
    }, beta)).rejects.toMatchObject({code: FLAGS_ERRORS.TENANT_FORBIDDEN.code})
    await expect(kernel.rollouts.set({
      flagKey: "alpha-flag",
      percentage: 10,
      tenantId: "alpha",
    }, beta)).rejects.toMatchObject({code: FLAGS_ERRORS.TENANT_FORBIDDEN.code})
    expect(await kernel.targeting.listRules("alpha-flag", beta)).toEqual([])
  })
})
