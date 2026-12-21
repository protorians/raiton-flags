import "reflect-metadata"
import {afterEach, describe, expect, it} from "bun:test"
import {FLAGS_ERRORS} from "../source/errors.ts"
import {
  pickVariant,
  wilsonInterval,
  zScoreForConfidence,
} from "../source/services/experiments.ts"
import {clean, makeKernel, opContext, seedFlag} from "./helpers.ts"

afterEach(() => clean())

async function setupExperiment(
  kernelOptions: Parameters<typeof makeKernel>[0] = {},
  experimentInput: Record<string, unknown> = {},
) {
  const harness = await makeKernel({cache: {enabled: false}, ...kernelOptions})
  await seedFlag(harness.kernel, {
    key: "exp-flag",
    type: "string",
    defaultValue: "control",
    variants: [
      {key: "control", value: "control"},
      {key: "variant", value: "variant"},
    ],
  })
  const experiment = await harness.kernel.experiments.create({
    key: "checkout-test",
    flagKey: "exp-flag",
    hypothesis: "Variant increases conversion",
    variants: [
      {key: "control", weight: 50},
      {key: "variant", weight: 50},
    ],
    ...experimentInput,
  })
  return {...harness, experiment}
}

async function expose(
  kernel: any,
  experiment: any,
  variantKey: string,
  prefix: string,
  count: number,
) {
  for (let index = 0; index < count; index++) {
    const subjectKey = `${prefix}-${index}`
    await kernel.experiments.recordExposure({
      flagKey: experiment.flagKey,
      experimentId: experiment.id,
      experimentKey: experiment.key,
      variantKey,
      subjectKey,
      context: {cohort: prefix},
      reason: "experiment",
      flagVersion: 1,
      value: variantKey,
      anonymous: false,
    })
  }
}

describe("experiment lifecycle and assignments", () => {
  it("validates allocation, metrics, guardrails and quotas", async () => {
    const {kernel} = await makeKernel()
    await seedFlag(kernel, {key: "quota-flag"})
    await expect(kernel.experiments.create({
      key: "bad-sum",
      flagKey: "quota-flag",
      variants: [{key: "a", weight: 30}, {key: "b", weight: 30}],
    })).rejects.toMatchObject({code: FLAGS_ERRORS.EXPERIMENT_INVALID.code})
    await expect(kernel.experiments.create({
      key: "dup",
      flagKey: "quota-flag",
      variants: [{key: "a", weight: 50}, {key: "a", weight: 50}],
    })).rejects.toMatchObject({code: FLAGS_ERRORS.EXPERIMENT_INVALID.code})
    await expect(kernel.experiments.create({
      key: "bad-guardrail",
      flagKey: "quota-flag",
      variants: [{key: "a", weight: 50}, {key: "b", weight: 50}],
      guardrails: [{metric: "conversion", maxDropPercent: 200}],
    })).rejects.toMatchObject({code: FLAGS_ERRORS.EXPERIMENT_INVALID.code})
    await expect(kernel.experiments.create({
      key: "missing-flag",
      flagKey: "nope",
      variants: [{key: "a", weight: 50}, {key: "b", weight: 50}],
    })).rejects.toMatchObject({code: FLAGS_ERRORS.FLAG_NOT_FOUND.code})
    await kernel.experiments.create({
      key: "valid",
      flagKey: "quota-flag",
      variants: [{key: "a", weight: 50}, {key: "b", weight: 50}],
    })
    await expect(kernel.experiments.create({
      key: "valid",
      flagKey: "quota-flag",
      variants: [{key: "a", weight: 50}, {key: "b", weight: 50}],
    })).rejects.toMatchObject({code: FLAGS_ERRORS.EXPERIMENT_CONFLICT.code})
    const {kernel: limited} = await makeKernel({quotas: {maxExperiments: 1}})
    await seedFlag(limited, {key: "limited-flag"})
    await limited.experiments.create({
      key: "first",
      flagKey: "limited-flag",
      variants: [{key: "a", weight: 50}, {key: "b", weight: 50}],
    })
    await expect(limited.experiments.create({
      key: "second",
      flagKey: "limited-flag",
      variants: [{key: "a", weight: 50}, {key: "b", weight: 50}],
    })).rejects.toMatchObject({code: FLAGS_ERRORS.QUOTA_EXCEEDED.code})
  })

  it("transitions draft → running → stopped/decided and rejects invalid states", async () => {
    const {kernel, experiment, clock} = await setupExperiment()
    expect(experiment.status).toBe("draft")
    expect(experiment.version).toBe(1)
    await expect(kernel.experiments.decide(experiment.id, {winningVariant: "variant"}))
      .rejects.toMatchObject({code: FLAGS_ERRORS.EXPERIMENT_STATE.code})
    const started = await kernel.experiments.start("checkout-test", opContext())
    expect(started.status).toBe("running")
    expect(started.version).toBe(2)
    expect(started.startedAt).toBe("2026-01-01T00:00:00.000Z")
    await expect(kernel.experiments.start(experiment.id)).rejects.toMatchObject({
      code: FLAGS_ERRORS.EXPERIMENT_STATE.code,
    })
    clock.advance(30)
    const stopped = await kernel.experiments.stop(experiment.id, "manual", opContext())
    expect(stopped.status).toBe("stopped")
    expect(stopped.stoppedAt).toBe("2026-01-01T00:00:30.000Z")
    expect(stopped.stoppedReason).toBe("manual")
    await expect(kernel.experiments.stop(experiment.id)).rejects.toMatchObject({
      code: FLAGS_ERRORS.EXPERIMENT_STATE.code,
    })
    const audit = await kernel.audit.list({}, {resource: "experiment"})
    expect(audit.some(entry => entry.action === "experiment.start")).toBe(true)
    expect(audit.some(entry => entry.action === "experiment.stop")).toBe(true)
  })

  it("assigns subjects deterministically and persists assignments with version and date", async () => {
    const {kernel, experiment, adapter} = await setupExperiment()
    expect(pickVariant("checkout-test", "user-1", experiment.variants))
      .toBe(pickVariant("checkout-test", "user-1", experiment.variants))
    expect(["control", "variant"]).toContain(pickVariant("checkout-test", "user-1", experiment.variants))
    await expect(kernel.experiments.assign(experiment, "user-1", "user-1", {})).rejects.toMatchObject({
      code: FLAGS_ERRORS.EXPERIMENT_STATE.code,
    })
    await kernel.experiments.start(experiment.id)
    const running = await kernel.experiments.get(experiment.id)
    const events: string[] = []
    kernel.on("AssignmentCreated", () => { events.push("assignment") })
    const first = await kernel.experiments.assign(running, "user-42", "user-42", opContext())
    expect(first.created).toBe(true)
    expect(first.assignment.variantKey).toBe(pickVariant("checkout-test", "user-42", running.variants))
    expect(first.assignment.version).toBe(running.version)
    expect(first.assignment.assignedAt).toBe("2026-01-01T00:00:00.000Z")
    expect(first.assignment.experimentKey).toBe("checkout-test")
    const second = await kernel.experiments.assign(running, "user-42", "user-42", opContext())
    expect(second.created).toBe(false)
    expect(second.assignment.id).toBe(first.assignment.id)
    expect(events).toEqual(["assignment"])
    const listed = await kernel.experiments.listAssignments({}, {experimentId: experiment.id})
    expect(listed).toHaveLength(1)
    expect(await adapter.collections.assignments.count()).toBe(1)

    // A new subject gets the same variant across services/sessions.
    const other = await kernel.experiments.assign(running, "user-99", "user-99", {})
    expect(other.assignment.variantKey).toBe(pickVariant("checkout-test", "user-99", running.variants))
  })

  it("evaluates an active experiment, records exposures and stops assigning after stop", async () => {
    const {kernel, experiment} = await setupExperiment()
    await kernel.experiments.start(experiment.id)
    const events: string[] = []
    kernel.on("ExposureRecorded", (_name, payload) => { events.push(String(payload.reason)) })
    const result = await kernel.evaluation.evaluate("exp-flag", {userId: "user-42"})
    expect(result.reason).toBe("experiment")
    expect(result.experimentKey).toBe("checkout-test")
    expect(["control", "variant"]).toContain(result.variantKey)
    expect(result.value).toBe(result.variantKey)
    const repeat = await kernel.evaluation.evaluate("exp-flag", {userId: "user-42"})
    expect(repeat.variantKey).toBe(result.variantKey)
    expect(events).toContain("experiment")
    const exposures = await kernel.experiments.listExposures({}, {experimentKey: "checkout-test"})
    expect(exposures.length).toBeGreaterThanOrEqual(1)
    expect(exposures[0].experimentId).toBe(experiment.id)
    expect(exposures[0].context).toMatchObject({userId: "user-42"})
    expect(exposures[0].createdAt).toBe("2026-01-01T00:00:00.000Z")

    // Anonymous subjects are not enrolled.
    const anonymous = await kernel.evaluation.evaluate("exp-flag", {})
    expect(anonymous.reason).toBe("default")
    expect(anonymous.anonymous).toBe(true)

    await kernel.experiments.stop(experiment.id, "manual")
    const afterStop = await kernel.evaluation.evaluate("exp-flag", {userId: "user-42"})
    expect(afterStop.reason).toBe("default")
    expect(afterStop.value).toBe("control")
  })
})

describe("metrics, statistical results and guardrails", () => {
  it("computes conversion rates, Wilson confidence intervals and lift deterministically", async () => {
    const {kernel, experiment} = await setupExperiment()
    await kernel.experiments.start(experiment.id)
    await expose(kernel, experiment, "control", "c", 10)
    await expose(kernel, experiment, "variant", "v", 10)
    expect(zScoreForConfidence(0.95)).toBeCloseTo(1.959964, 4)
    const interval = wilsonInterval(2, 10, 0.95)
    expect(interval[0]).toBeGreaterThanOrEqual(0)
    expect(interval[1]).toBeLessThanOrEqual(1)
    expect(interval[0]).toBeLessThan(0.2)
    expect(interval[1]).toBeGreaterThan(0.2)
    expect(wilsonInterval(0, 0, 0.95)).toEqual([0, 1])

    const ingested = await kernel.experiments.recordMetrics(experiment.id, [
      {variantKey: "control", subjectKey: "c-0"},
      {variantKey: "control", subjectKey: "c-1"},
      {variantKey: "variant", subjectKey: "v-0"},
      {variantKey: "variant", subjectKey: "v-1"},
      {variantKey: "variant", subjectKey: "v-2"},
      {variantKey: "variant", subjectKey: "v-3"},
      {variantKey: "variant", subjectKey: "v-4"},
    ])
    expect(ingested.guardrailViolated).toBe(false)
    expect(ingested.experiment.metricEvents).toHaveLength(7)
    const results = await kernel.experiments.results(experiment.id)
    expect(results.metric).toBe("conversion")
    expect(results.confidenceLevel).toBe(0.95)
    expect(results.controlVariant).toBe("control")
    const control = results.variants.find(item => item.variantKey === "control")!
    const variant = results.variants.find(item => item.variantKey === "variant")!
    expect(control.exposures).toBe(10)
    expect(control.conversions).toBe(2)
    expect(control.conversionRate).toBeCloseTo(0.2, 6)
    expect(control.liftVsControl).toBeNull()
    expect(variant.exposures).toBe(10)
    expect(variant.conversions).toBe(5)
    expect(variant.conversionRate).toBeCloseTo(0.5, 6)
    expect(variant.liftVsControl).toBeCloseTo(1.5, 6)
    for (const item of results.variants) {
      expect(item.confidenceInterval[0]).toBeLessThanOrEqual(item.conversionRate)
      expect(item.confidenceInterval[1]).toBeGreaterThanOrEqual(item.conversionRate)
    }
    expect(await kernel.experiments.results(experiment.id)).toEqual(results)
    await expect(kernel.experiments.recordMetrics(experiment.id, [
      {variantKey: "unknown"},
    ])).rejects.toMatchObject({code: FLAGS_ERRORS.EXPERIMENT_INVALID.code})
  })

  it("stops the experiment and pulls a variant when a guardrail is violated", async () => {
    const {kernel, experiment, adapter} = await setupExperiment({}, {
      guardrails: [{metric: "conversion", maxDropPercent: 20}],
    })
    await kernel.experiments.start(experiment.id)
    await expose(kernel, experiment, "control", "c", 10)
    await expose(kernel, experiment, "variant", "v", 10)
    const events: string[] = []
    kernel.on("GuardrailViolated", (_name, payload) => { events.push(`guardrail:${payload.variantKey}`) })
    kernel.on("ExperimentStopped", (_name, payload) => { events.push(`stopped:${payload.reason}`) })
    for (let index = 0; index < 5; index++) {
      await kernel.experiments.recordMetrics(experiment.id, [{variantKey: "control", subjectKey: `c-${index}`}])
    }
    const result = await kernel.experiments.recordMetrics(experiment.id, [
      {variantKey: "variant", subjectKey: "v-0"},
    ])
    // Control rate 50%, variant rate 10% => 80% drop > 20%.
    expect(result.guardrailViolated).toBe(true)
    expect(result.stopped).toBe(true)
    expect(result.experiment.status).toBe("stopped")
    expect(result.experiment.stoppedReason).toContain("guardrail:")
    expect(result.experiment.pulledVariants).toContain("variant")
    expect(events.some(event => event.startsWith("guardrail:variant"))).toBe(true)
    expect(events.some(event => event.startsWith("stopped:guardrail"))).toBe(true)
    const variants = await adapter.collections.variants.findMany({flagKey: "exp-flag"})
    expect(variants.find(variant => variant.key === "variant")?.enabled).toBe(false)
    expect(variants.find(variant => variant.key === "control")?.enabled).toBe(true)
    const audit = await kernel.audit.list({}, {resource: "experiment"})
    expect(audit.some(entry => entry.action === "experiment.guardrail")).toBe(true)
    expect((await kernel.experiments.get(experiment.id)).status).toBe("stopped")
    const evaluation = await kernel.evaluation.evaluate("exp-flag", {userId: "user-42"})
    expect(evaluation.reason).toBe("default")
  })

  it("supports minConversionRate guardrails without stopping when autoStop is disabled", async () => {
    const {kernel, experiment} = await setupExperiment({
      experiments: {guardrails: {enabled: true, autoStop: false}},
    }, {
      guardrails: [{metric: "conversion", minConversionRate: 0.4}],
    })
    await kernel.experiments.start(experiment.id)
    await expose(kernel, experiment, "control", "c", 10)
    await expose(kernel, experiment, "variant", "v", 10)
    const result = await kernel.experiments.recordMetrics(experiment.id, [
      {variantKey: "control", subjectKey: "c-0"},
      {variantKey: "control", subjectKey: "c-1"},
    ])
    expect(result.guardrailViolated).toBe(true)
    expect(result.stopped).toBe(false)
    expect(result.experiment.status).toBe("running")
    expect(result.results.guardrails.some(entry => entry.violated && entry.variantKey === "variant")).toBe(true)
  })

  it("records a decision, promotes the winning variant to a rollout and keeps a signature trace", async () => {
    const {kernel, experiment} = await setupExperiment()
    await kernel.registerHooks({vault: {sign: (value) => `sig:${JSON.stringify(value).length}`}})
    await kernel.experiments.start(experiment.id)
    const events: Array<Record<string, unknown>> = []
    kernel.on("DecisionRecorded", (_name, payload) => { events.push(payload) })
    await kernel.experiments.recordMetrics(experiment.id, [
      {variantKey: "variant", subjectKey: "v-1"},
      {variantKey: "variant", subjectKey: "v-2"},
    ])
    const decided = await kernel.experiments.decide(experiment.id, {
      winningVariant: "variant",
      rationale: "Significant lift",
      promote: true,
    }, opContext())
    expect(decided.status).toBe("decided")
    expect(decided.decision?.winningVariant).toBe("variant")
    expect(decided.decision?.promoted).toBe(true)
    expect(decided.decision?.rolloutId).toBeTruthy()
    expect(decided.decision?.traceId).toBeTruthy()
    expect(decided.decision?.decidedAt).toBe("2026-01-01T00:00:00.000Z")
    expect(decided.decision?.signature).toMatch(/^sig:/)
    expect(events).toHaveLength(1)
    expect(events[0].promoted).toBe(true)
    expect(events[0].winningVariant).toBe("variant")

    const rollout = await kernel.rollouts.get(String(decided.decision?.rolloutId))
    expect(rollout.percentage).toBe(100)
    expect(rollout.variantKey).toBe("variant")
    const evaluation = await kernel.evaluation.evaluate("exp-flag", {userId: "user-42"})
    expect(evaluation.reason).toBe("rollout")
    expect(evaluation.variantKey).toBe("variant")
    expect(evaluation.value).toBe("variant")

    const audit = await kernel.audit.list({}, {resource: "experiment"})
    const decisionAudit = audit.find(entry => entry.action === "experiment.decide")
    expect(decisionAudit?.detail).toMatchObject({winningVariant: "variant", promoted: true})
    await expect(kernel.experiments.decide(experiment.id, {winningVariant: "control"}))
      .rejects.toMatchObject({code: FLAGS_ERRORS.EXPERIMENT_STATE.code})
  })

  it("refuses promotion when the rollout capability is disabled", async () => {
    const {kernel, experiment} = await makeKernel({capabilities: ["targeting", "ab-testing", "experiments"]}).then(async harness => {
      await seedFlag(harness.kernel, {
        key: "exp-flag",
        type: "string",
        defaultValue: "control",
        variants: [{key: "control", value: "control"}, {key: "variant", value: "variant"}],
      })
      const created = await harness.kernel.experiments.create({
        key: "no-rollout",
        flagKey: "exp-flag",
        variants: [{key: "control", weight: 50}, {key: "variant", weight: 50}],
      })
      return {...harness, experiment: created}
    })
    await kernel.experiments.start(experiment.id)
    await expect(kernel.experiments.decide(experiment.id, {winningVariant: "variant", promote: true}))
      .rejects.toMatchObject({code: FLAGS_ERRORS.CAPABILITY_DISABLED.code})
    const recorded = await kernel.experiments.decide(experiment.id, {winningVariant: "variant"})
    expect(recorded.status).toBe("decided")
    expect(recorded.decision?.promoted).toBe(false)
  })

  it("enforces the exposure quota", async () => {
    const {kernel, experiment} = await setupExperiment({quotas: {maxExposures: 1}})
    await kernel.experiments.start(experiment.id)
    await expose(kernel, experiment, "control", "c", 1)
    await expect(expose(kernel, experiment, "variant", "v", 1)).rejects.toMatchObject({
      code: FLAGS_ERRORS.QUOTA_EXCEEDED.code,
    })
  })
})
