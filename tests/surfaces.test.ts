import "reflect-metadata"
import {afterEach, describe, expect, it} from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {CommandBus, QueryBus} from "raiton/core"
import {validateContract} from "raiton/contracts"
import {
  CreateExperimentCommand,
  CreateFlagCommand,
  DecideExperimentCommand,
  EvaluateFlagQuery,
  EvaluateManyQuery,
  FlagsHealthQuery,
  RecordExperimentMetricsCommand,
  SetRolloutCommand,
  UpdateFlagCommand,
} from "../source/cqrs/contracts.ts"
import {
  CreateFlagHandler,
  DecideExperimentHandler,
  EvaluateFlagHandler,
  FlagsHealthHandler,
  RecordExperimentMetricsHandler,
  UpdateFlagHandler,
} from "../source/cqrs/handlers.ts"
import {
  DecideBody,
  EvaluateBody,
  EvaluateManyBody,
  ExperimentBody,
  FlagBody,
  FlagUpdateBody,
  FLAGS_HTTP_CONTRACTS,
  KillSwitchBody,
  RolloutBody,
} from "../source/http/contracts.ts"
import {FlagsController} from "../source/controllers/flags.controller.ts"
import {FlagsGraphQLResolver} from "../source/graphql/resolvers.ts"
import {FLAGS_AGENT_TOOLS, flagsEvaluateTool, flagsExperimentTool, flagsToggleTool} from "../source/agents/tools.ts"
import {FLAGS_MCP_TOOLS, FlagsMcpServer} from "../source/mcp/server.ts"
import {FLAGS_STUDIO_RESOURCES} from "../source/studio/resources.ts"
import {FLAGS_JOBS, planFlagsJobs} from "../source/jobs.ts"
import {resolveFlagsConfig} from "../source/config.ts"
import {CANONICAL_ENTITIES} from "../source/persistence/model.ts"
import {generateSql, planPersistence, writePersistence} from "../source/persistence/generator.ts"
import {FLAGS_ERRORS} from "../source/errors.ts"
import {clean, makeKernel, opContext, seedFlag} from "./helpers.ts"

afterEach(() => clean())

describe("schema-first contracts and CQRS", () => {
  it("validates CQRS payloads and HTTP bodies", async () => {
    expect(CreateFlagCommand.validate({key: "checkout", type: "boolean"}).success).toBe(true)
    expect(CreateFlagCommand.validate({type: "boolean"}).success).toBe(false)
    expect(UpdateFlagCommand.validate({key: "checkout", status: "archived"}).success).toBe(true)
    expect(EvaluateFlagQuery.validate({flagKey: "checkout", userId: "u1"}).success).toBe(true)
    expect(EvaluateManyQuery.validate({flagKeys: ["a", "b"]}).success).toBe(true)
    expect(EvaluateFlagQuery.validate({}).success).toBe(false)
    expect(SetRolloutCommand.validate({flagKey: "checkout", percentage: 25}).success).toBe(true)
    expect(CreateExperimentCommand.validate({
      key: "exp",
      flagKey: "checkout",
      variants: [{key: "control", weight: 50}, {key: "variant", weight: 50}],
    }).success).toBe(true)
    expect(RecordExperimentMetricsCommand.validate({
      id: "exp",
      events: [{variantKey: "control"}],
    }).success).toBe(true)
    expect(DecideExperimentCommand.validate({id: "exp", winningVariant: "variant", promote: true}).success).toBe(true)

    expect((await validateContract(FlagBody, {key: "a", type: "string", owner: "team"})).success).toBe(true)
    expect((await validateContract(FlagBody, {type: "string"})).success).toBe(false)
    expect((await validateContract(FlagUpdateBody, {status: "archived"})).success).toBe(true)
    expect((await validateContract(RolloutBody, {flagKey: "a", percentage: 10})).success).toBe(true)
    expect((await validateContract(KillSwitchBody, {flagKey: "a", scope: "global"})).success).toBe(true)
    expect((await validateContract(ExperimentBody, {
      key: "exp",
      flagKey: "a",
      variants: [{key: "a", weight: 50}, {key: "b", weight: 50}],
    })).success).toBe(true)
    expect((await validateContract(ExperimentBody, {key: "exp", flagKey: "a"})).success).toBe(false)
    expect((await validateContract(DecideBody, {winningVariant: "a", promote: true})).success).toBe(true)
    expect((await validateContract(EvaluateBody, {flagKey: "a", userId: "u1"})).success).toBe(true)
    expect((await validateContract(EvaluateManyBody, {flagKeys: ["a"]})).success).toBe(true)
    for (const contract of Object.values(FLAGS_HTTP_CONTRACTS)) {
      expect(contract.scopes.length).toBeGreaterThan(0)
      expect(contract.path.startsWith("/flags")).toBe(true)
      expect(["GET", "POST", "PATCH", "DELETE"]).toContain(contract.method)
    }
  })

  it("declares one handler per CQRS action and executes through Raiton buses", async () => {
    expect(typeof new CreateFlagHandler().handle).toBe("function")
    expect(typeof new UpdateFlagHandler().handle).toBe("function")
    expect(typeof new EvaluateFlagHandler().handle).toBe("function")
    expect(typeof new FlagsHealthHandler().handle).toBe("function")
    expect(typeof new RecordExperimentMetricsHandler().handle).toBe("function")
    expect(typeof new DecideExperimentHandler().handle).toBe("function")

    const {kernel} = await makeKernel()
    const created: any = await CommandBus.current.execute(CreateFlagCommand, {
      key: "bus-flag",
      type: "boolean",
      defaultValue: true,
      owner: "bus",
    })
    expect(created.key).toBe("bus-flag")
    const evaluated: any = await QueryBus.current.execute(EvaluateFlagQuery, {flagKey: "bus-flag", userId: "u1"})
    expect(evaluated.reason).toBe("default")
    expect(evaluated.value).toBe(true)
    const updated: any = await CommandBus.current.execute(UpdateFlagCommand, {key: "bus-flag", defaultValue: false})
    expect(updated.version).toBe(2)
    const many: any = await QueryBus.current.execute(EvaluateManyQuery, {
      flagKeys: ["bus-flag", "missing"],
      userId: "u1",
    })
    expect(many).toHaveLength(2)
    expect(many[1].reason).toBe("fallback-error")
    const audit: any = await QueryBus.current.execute(
      (await import("../source/cqrs/contracts.ts")).ListAuditQuery,
      {},
    )
    expect(audit.some((entry: any) => entry.action === "flag.create")).toBe(true)
    const health: any = await QueryBus.current.execute(FlagsHealthQuery, {})
    expect(health.status).not.toBe("unhealthy")
    expect(kernel.adapter.name).toBe("memory")
  })
})

describe("REST, controller, GraphQL and MCP surfaces", () => {
  it("exposes public health and guarded controller routes with error run()", async () => {
    const {kernel} = await makeKernel()
    const controller = new FlagsController()
    const health: any = await controller.health()
    expect(health.status).not.toBe("unhealthy")
    for (const method of [
      "createFlag", "listFlags", "getFlag", "updateFlag", "deleteFlag",
      "createRule", "listRules", "updateRule", "deleteRule",
      "createSegment", "listSegments", "updateSegment", "deleteSegment",
      "setRollout", "listRollouts", "advanceRollout",
      "activateKillSwitch", "deactivateKillSwitch", "listKillSwitches",
      "createExperiment", "listExperiments", "startExperiment", "stopExperiment",
      "recordMetrics", "experimentResults", "decideExperiment",
      "evaluate", "evaluateMany", "listAssignments", "listExposures", "listAudit",
    ]) {
      expect(typeof (FlagsController.prototype as any)[method]).toBe("function")
    }

    const principal = {id: "user-1"} as any
    const req = {headers: {}, state: {requestId: "req-1"}}
    const created: any = await controller.createFlag(principal, {
      key: "rest-flag",
      type: "boolean",
      defaultValue: true,
      owner: "rest",
    }, req)
    expect(created.key).toBe("rest-flag")
    expect(created.createdBy).toBe("user-1")
    const audit = await kernel.audit.list({}, {resource: "flag"})
    expect(audit.find(entry => entry.action === "flag.create")?.correlationId).toBe("req-1")
    const listed: any = await controller.listFlags(principal, req)
    expect(listed).toHaveLength(1)
    const evaluated: any = await controller.evaluate(principal, {
      flagKey: "rest-flag",
      userId: "u1",
    }, req)
    expect(evaluated.value).toBe(true)
    const missing: any = await controller.getFlag(principal, "nope", req)
    expect(missing).toMatchObject({
      error: true,
      code: FLAGS_ERRORS.FLAG_NOT_FOUND.code,
      status: 404,
      statusCode: 404,
    })
    expect(() => controller.createFlag(null, {key: "x"}, req)).toThrow()
    const rollout: any = await controller.setRollout(principal, {flagKey: "rest-flag", percentage: 100}, req)
    expect(rollout.percentage).toBe(100)
    const kill: any = await controller.activateKillSwitch(principal, {flagKey: "rest-flag", reason: "rest"}, req)
    expect(kill.active).toBe(true)
    const killed: any = await controller.evaluate(principal, {flagKey: "rest-flag", userId: "u1"}, req)
    expect(killed.reason).toBe("kill-switch")
    const killedOff: any = await controller.deactivateKillSwitch(principal, {killSwitchId: kill.id}, req)
    expect(killedOff.active).toBe(false)
  })

  it("delegates GraphQL fields to the same services and guards", async () => {
    const {kernel} = await makeKernel()
    await seedFlag(kernel, {key: "gql-flag", defaultValue: true})
    const resolver = new FlagsGraphQLResolver()
    const principal = {id: "user-1"} as any
    const context = {headers: {}, state: {requestId: "gql-1"}}
    const flag: any = await resolver.flag(principal, "gql-flag", context)
    expect(flag.key).toBe("gql-flag")
    const flags: any[] = await resolver.flags(principal, context)
    expect(flags.map(item => item.key)).toEqual(["gql-flag"])
    const evaluated: any = await resolver.evaluateFlag(principal, "gql-flag", "u1", undefined, undefined, context)
    expect(evaluated.value).toBe(true)
    await resolver.setRollout(principal, "gql-flag", 100, context)
    const kill: any = await resolver.activateKillSwitch(principal, "gql-flag", "global", undefined, "gql", context)
    expect(kill.active).toBe(true)
    const switches: any[] = await resolver.killSwitches(principal, context)
    expect(switches).toHaveLength(1)
    const deactivated: any = await resolver.deactivateKillSwitch(principal, kill.id, context)
    expect(deactivated.active).toBe(false)
    const experiment: any = await resolver.createExperiment(
      principal,
      "gql-exp",
      "gql-flag",
      [{key: "control", weight: 50}, {key: "variant", weight: 50}],
      "hypothesis",
      undefined,
      context,
    )
    const started: any = await resolver.startExperiment(principal, experiment.id, context)
    expect(started.status).toBe("running")
    const results: any = await resolver.experimentResults(principal, experiment.id, context)
    expect(results.experimentKey).toBe("gql-exp")
    const stopped: any = await resolver.stopExperiment(principal, experiment.id, "gql", context)
    expect(stopped.status).toBe("stopped")
    const decided: any = await resolver.decideExperiment(principal, experiment.id, "variant", false, context)
    expect(decided.status).toBe("decided")
    const health: any = await resolver.health(principal)
    expect(health.status).not.toBe("unhealthy")
    await expect(resolver.flags(null, context)).rejects.toMatchObject({status: 401})
  })

  it("declares MCP tools with scopes and delegates to the kernel", async () => {
    expect(FLAGS_MCP_TOOLS.map(tool => tool.name)).toEqual(["flags.evaluate", "flags.toggle", "flags.experiment"])
    expect(FLAGS_MCP_TOOLS.map(tool => tool.scope)).toEqual(["flags:evaluate", "flags:write", "flags:experiment"])
    const {kernel} = await makeKernel()
    await seedFlag(kernel, {
      key: "mcp-flag",
      type: "string",
      defaultValue: "control",
      variants: [{key: "control", value: "control"}, {key: "variant", value: "variant"}],
    })
    const server = new FlagsMcpServer()
    const evaluated: any = await server.evaluate("mcp-flag", "u1", undefined, undefined, undefined, undefined, "agent-1", "corr-mcp")
    expect(evaluated.reason).toBe("default")
    const rollout: any = await server.toggle("mcp-flag", "rollout", undefined, undefined, 50)
    expect(rollout.percentage).toBe(50)
    const kill: any = await server.toggle("mcp-flag", "activate", "global", undefined, undefined, undefined, "mcp")
    expect(kill.active).toBe(true)
    const killed: any = await server.evaluate("mcp-flag", "u1")
    expect(killed.reason).toBe("kill-switch")
    const deactivated: any = await server.toggle("mcp-flag", "deactivate", "global")
    expect(deactivated.active).toBe(false)
    const experiment: any = await server.experiment(
      "create",
      undefined,
      "mcp-exp",
      "mcp-flag",
      "hypothesis",
      [{key: "control", weight: 50}, {key: "variant", weight: 50}],
    )
    expect(experiment.status).toBe("draft")
    const started: any = await server.experiment("start", experiment.id)
    expect(started.status).toBe("running")
    const results: any = await server.experiment("results", experiment.id)
    expect(results.experimentId).toBe(experiment.id)
    const stopped: any = await server.experiment("stop", experiment.id, undefined, undefined, undefined, undefined, undefined, undefined, "mcp")
    expect(stopped.status).toBe("stopped")
    const listed: any = await server.experiment("list")
    expect(Array.isArray(listed)).toBe(true)
  })

  it("exposes agent tools, Studio resources and filtered job plans", async () => {
    expect(FLAGS_AGENT_TOOLS.map(tool => tool.name)).toEqual(["flags.evaluate", "flags.toggle", "flags.experiment"])
    const {kernel} = await makeKernel()
    await seedFlag(kernel, {key: "agent-flag", defaultValue: true})
    const evaluated: any = await flagsEvaluateTool.execute({flagKey: "agent-flag", userId: "u1"}, {runId: "run-1"})
    expect(evaluated.value).toBe(true)
    const rollout: any = await flagsToggleTool.execute({flagKey: "agent-flag", action: "rollout", percentage: 100}, {runId: "run-1"})
    expect(rollout.percentage).toBe(100)
    const kill: any = await flagsToggleTool.execute({flagKey: "agent-flag", action: "activate"}, {runId: "run-1"})
    expect(kill.active).toBe(true)
    const list: any = await flagsExperimentTool.execute({action: "list"}, {runId: "run-1"})
    expect(Array.isArray(list)).toBe(true)

    expect(FLAGS_STUDIO_RESOURCES.length).toBeGreaterThanOrEqual(8)
    for (const resource of FLAGS_STUDIO_RESOURCES) {
      expect(resource.id).toBeTruthy()
      expect(resource.name).toBeTruthy()
      expect(resource.capability).toBeTruthy()
      expect(Array.isArray(resource.actions)).toBe(true)
    }
    expect(FLAGS_STUDIO_RESOURCES.some(resource => resource.id === "flags-kill-switches")).toBe(true)
    expect(FLAGS_STUDIO_RESOURCES.some(resource => resource.sensitive)).toBe(true)

    expect(FLAGS_JOBS).toHaveLength(5)
    for (const job of FLAGS_JOBS) {
      expect(job.deduplicationKey).toContain("flags:")
      expect(job.retry.attempts).toBeGreaterThan(0)
      expect(job.queue).toBe("flags")
    }
    const basePlan = planFlagsJobs(resolveFlagsConfig({capabilities: ["foundation"]}))
    expect(basePlan.jobs.map(job => job.name)).toEqual(["flags.cache.warm", "flags.cache.cleanup"])
    expect(basePlan.queues).toEqual(["flags"])
    expect(basePlan.outbox).toBe(false)
    const fullPlan = planFlagsJobs(resolveFlagsConfig({}))
    expect(fullPlan.jobs.map(job => job.name)).toEqual([
      "flags.rollout.advance", "flags.experiment.guardrail", "flags.cache.warm",
      "flags.cache.cleanup", "flags.exposure.flush",
    ])
    expect(fullPlan.outbox).toBe(true)
    expect(fullPlan.jobs.every(job => job.dlq === true || job.name.startsWith("flags.cache."))).toBe(true)
  })
})

describe("persistence model and generation", () => {
  it("declares canonical entities and generates multi-dialect SQL with ORM skeletons", () => {
    const entities = CANONICAL_ENTITIES.map(entity => entity.entity)
    for (const required of ["Flag", "Variant", "TargetingRule", "Segment", "Rollout", "Experiment", "Assignment", "Exposure", "Audit"]) {
      expect(entities).toContain(required)
    }
    const postgres = generateSql("postgres", "flags_")
    expect(postgres).toContain("flags_flags")
    expect(postgres).toContain("flags_experiments")
    expect(postgres).toContain("flags_kill_switches")
    expect(postgres).toContain("jsonb")
    expect(postgres).toContain("timestamptz")
    const mysql = generateSql("mysql", "flags_")
    expect(mysql).toContain("char(36)")
    expect(mysql).toContain("`flags_flags`")
    const sqlite = generateSql("sqlite", "flags_")
    expect(sqlite).toContain('"flags_assignments"')
    expect(sqlite).toContain("CREATE INDEX IF NOT EXISTS")
    expect(() => generateSql("oracle" as any)).toThrow()

    const prisma = planPersistence({orm: "prisma", dialect: "sqlite", tablePrefix: "custom_"})
    expect(prisma.files["schema.sql"]).toContain("custom_exposures")
    expect(prisma.files["schema.orm.ts"]).toContain("model Flag")
    expect(prisma.files["adapter.ts"]).toContain("FlagsAdapter")
    expect(prisma.files["adapter.ts"]).toContain("collections")
    expect(prisma.files["tables.ts"]).toContain('"Flag": "custom_flags"')
    const drizzle = planPersistence({orm: "drizzle"})
    expect(drizzle.files["schema.orm.ts"]).toContain("pgTable")
    const typeorm = planPersistence({orm: "typeorm"})
    expect(typeorm.files["schema.orm.ts"]).toContain("@Entity")

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "raiton-flags-generate-"))
    try {
      const plan = planPersistence({directory: "generated", orm: "generic", dialect: "postgres"})
      const files = writePersistence(plan, dir)
      expect(files).toHaveLength(4)
      for (const file of files) expect(fs.existsSync(file)).toBe(true)
      const sql = fs.readFileSync(path.join(dir, "generated", "schema.sql"), "utf-8")
      expect(sql).toContain("CREATE TABLE IF NOT EXISTS \"flags_flags\"")
    } finally {
      fs.rmSync(dir, {recursive: true, force: true})
    }
  })

  it("does not import any ORM from the core services", () => {
    const sourceDir = path.join(import.meta.dir, "..", "source")
    const walk = (dir: string): string[] => fs.readdirSync(dir, {withFileTypes: true}).flatMap(entry => {
      const target = path.join(dir, entry.name)
      return entry.isDirectory() ? walk(target) : [target]
    })
    for (const file of walk(sourceDir).filter(file => file.endsWith(".ts"))) {
      const content = fs.readFileSync(file, "utf-8")
      expect(content).not.toMatch(/from\s+["'](?:@prisma|drizzle-orm|typeorm|kysely|sequelize|pg|mysql2|better-sqlite3)["']/)
      expect(content).not.toMatch(/from\s+["']\.\.\/raiton-/)
    }
  })
})

describe("operation context utility", () => {
  it("keeps actor, tenant and correlation in audit entries", async () => {
    const {kernel} = await makeKernel()
    await kernel.flags.create({key: "ctx-flag", owner: "ops"}, opContext({tenantId: "alpha"}))
    const audit = await kernel.audit.list({tenantId: "alpha"}, {resource: "flag"})
    expect(audit[0]).toMatchObject({actorId: "actor-1", correlationId: "corr-1", tenantId: "alpha"})
  })
})
