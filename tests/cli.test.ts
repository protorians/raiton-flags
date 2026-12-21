import "reflect-metadata"
import {afterEach, describe, expect, it} from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {FlagsCliService, CLI_MANIFEST_FILE} from "../source/cli/service.ts"
import {CONFIG_FILE} from "../source/config.ts"
import {FLAGS_ERRORS} from "../source/errors.ts"
import {clean} from "./helpers.ts"

const directories: string[] = []

function workdir(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "raiton-flags-cli-"))
  directories.push(directory)
  return directory
}

afterEach(() => {
  clean()
  for (const directory of directories.splice(0)) {
    fs.rmSync(directory, {recursive: true, force: true})
  }
})

describe("flags CLI", () => {
  it("initializes a versioned configuration, persistence plan and manifest", async () => {
    const directory = workdir()
    const service = new FlagsCliService(directory)

    const dryRun = await service.init({dryRun: true})
    expect(dryRun.code).toBe(0)
    expect((dryRun.data as any).dryRun).toBe(true)
    expect(fs.existsSync(path.join(directory, CONFIG_FILE))).toBe(false)

    const result = await service.init({preset: "local", orm: "generic", dialect: "postgres"})
    expect(result.code).toBe(0)
    expect(fs.existsSync(path.join(directory, CONFIG_FILE))).toBe(true)
    const config = JSON.parse(fs.readFileSync(path.join(directory, CONFIG_FILE), "utf-8"))
    expect(config.configVersion).toBe(1)
    expect(config.capabilities).toContain("ab-testing")
    expect(config.persistence.orm).toBe("generic")
    const schema = fs.readFileSync(path.join(directory, "source/database/schema.sql"), "utf-8")
    expect(schema).toContain("flags_flags")
    expect(schema).toContain("flags_experiments")
    expect(schema).toContain("flags_exposures")
    expect(fs.existsSync(path.join(directory, "source/database/adapter.ts"))).toBe(true)
    expect(fs.existsSync(path.join(directory, CLI_MANIFEST_FILE))).toBe(true)
    const manifest = JSON.parse(fs.readFileSync(path.join(directory, CLI_MANIFEST_FILE), "utf-8"))
    expect(manifest.capabilities).toContain("rollout")
  })

  it("refuses to overwrite without --force and reports invalid capabilities with exit code 2", async () => {
    const directory = workdir()
    const service = new FlagsCliService(directory)
    expect((await service.init({})).code).toBe(0)
    const second = await service.init({})
    expect(second.code).toBe(2)
    expect(second.message).toContain("FLAGS_CONFIG_INVALID")
    const forced = await service.init({force: true, capabilities: "targeting,rollout"})
    expect(forced.code).toBe(0)
    expect((forced.data as any).capabilities).toEqual(["foundation", "targeting", "rollout"])
    const invalid = await service.init({force: true, capabilities: "nope"})
    expect(invalid.code).toBe(2)
    expect(invalid.message).toContain(FLAGS_ERRORS.CAPABILITY_UNKNOWN.code)
    const missingDependency = await service.init({force: true, capabilities: "rollout"})
    expect(missingDependency.code).toBe(2)
    expect(missingDependency.message).toContain(FLAGS_ERRORS.CAPABILITY_DEPENDENCY.code)
  })

  it("runs doctor and capabilities in JSON mode", async () => {
    const directory = workdir()
    const service = new FlagsCliService(directory)
    await service.init({})
    const doctor = await service.doctor({json: true})
    expect(doctor.code).toBe(0)
    expect((doctor.data as any).adapter).toBe("memory")
    expect((doctor.data as any).status).not.toBe("unhealthy")
    const capabilities = await service.capabilities({json: true})
    expect(capabilities.code).toBe(0)
    expect((capabilities.data as any[])).toHaveLength(6)
    expect((capabilities.data as any[]).find(item => item.id === "kill-switch").enabled).toBe(true)
  })

  it("manages flags, evaluates them and confirms destructive operations", async () => {
    const directory = workdir()
    const service = new FlagsCliService(directory)
    await service.init({})

    const created = await service.flag({
      action: "create",
      key: "cli-flag",
      type: "boolean",
      defaultValue: "true",
      owner: "cli-test",
    })
    expect(created.code).toBe(0)
    expect((created.data as any).key).toBe("cli-flag")
    expect((created.data as any).defaultValue).toBe(true)

    const evaluated = await service.evaluate({flag: "cli-flag", user: "u1", json: true})
    expect(evaluated.code).toBe(0)
    expect((evaluated.data as any).value).toBe(true)
    expect((evaluated.data as any).reason).toBe("default")

    const updated = await service.flag({action: "update", key: "cli-flag", defaultValue: "false"})
    expect(updated.code).toBe(0)
    expect((updated.data as any).version).toBe(2)
    expect((updated.data as any).defaultValue).toBe(false)

    const listed = await service.flag({action: "list"})
    expect((listed.data as any[])).toHaveLength(1)

    const refused = await service.flag({action: "delete", key: "cli-flag"})
    expect(refused.code).toBe(1)
    expect(refused.message).toContain(FLAGS_ERRORS.CONFIRMATION_REQUIRED.code)

    const dry = await service.flag({action: "delete", key: "cli-flag", force: true, dryRun: true})
    expect(dry.code).toBe(0)
    expect((dry.data as any).dryRun).toBe(true)
    expect((await service.flag({action: "get", key: "cli-flag"})).code).toBe(0)

    const deleted = await service.flag({action: "delete", key: "cli-flag", yes: true})
    expect(deleted.code).toBe(0)
    expect((deleted.data as any).deleted).toBe(true)
    expect((await service.flag({action: "get", key: "cli-flag"})).code).toBe(1)
  })

  it("drives rollouts, kill switches and segments", async () => {
    const directory = workdir()
    const service = new FlagsCliService(directory)
    await service.init({})
    await service.flag({action: "create", key: "ops-flag", type: "boolean", defaultValue: "false"})

    const dry = await service.rollout({action: "set", flag: "ops-flag", percentage: "25", dryRun: true})
    expect(dry.code).toBe(0)
    expect((dry.data as any).dryRun).toBe(true)
    const rollout = await service.rollout({action: "set", flag: "ops-flag", percentage: "25"})
    expect(rollout.code).toBe(0)
    expect((rollout.data as any).percentage).toBe(25)
    const advanced = await service.rollout({action: "advance", flag: "ops-flag"})
    expect(advanced.code).toBe(0)
    expect((advanced.data as any).percentage).toBe(25)
    const rollouts = await service.rollout({action: "list"})
    expect((rollouts.data as any[])).toHaveLength(1)

    const killRefused = await service.kill({action: "activate", flag: "ops-flag"})
    expect(killRefused.code).toBe(1)
    expect(killRefused.message).toContain(FLAGS_ERRORS.CONFIRMATION_REQUIRED.code)
    const kill = await service.kill({action: "activate", flag: "ops-flag", yes: true, reason: "incident"})
    expect(kill.code).toBe(0)
    expect((kill.data as any).active).toBe(true)
    const evaluated = await service.evaluate({flag: "ops-flag", user: "u1"})
    expect((evaluated.data as any).reason).toBe("kill-switch")
    const deactivated = await service.kill({action: "deactivate", flag: "ops-flag"})
    expect(deactivated.code).toBe(0)
    expect((deactivated.data as any).active).toBe(false)
    const list = await service.kill({action: "list", flag: "ops-flag"})
    expect((list.data as any[])).toHaveLength(1)

    const segment = await service.segment({
      action: "create",
      key: "beta-cli",
      rules: JSON.stringify([{attribute: "attributes.cohort", operator: "eq", value: "beta"}]),
    })
    expect(segment.code).toBe(0)
    expect((segment.data as any).key).toBe("beta-cli")
    const deletedRefused = await service.segment({action: "delete", key: "beta-cli"})
    expect(deletedRefused.code).toBe(1)
    expect((await service.segment({action: "delete", key: "beta-cli", force: true})).code).toBe(0)
  })

  it("creates, runs and decides an experiment and promotes the winner", async () => {
    const directory = workdir()
    const service = new FlagsCliService(directory)
    await service.init({})
    await service.flag({
      action: "create",
      key: "exp-cli-flag",
      type: "string",
      defaultValue: "control",
      variants: JSON.stringify([
        {key: "control", value: "control"},
        {key: "variant", value: "variant"},
      ]),
    })
    const created = await service.experiment({
      action: "create",
      key: "cli-exp",
      flag: "exp-cli-flag",
      variants: JSON.stringify([{key: "control", weight: 50}, {key: "variant", weight: 50}]),
      guardrails: JSON.stringify([{metric: "conversion", maxDropPercent: 40}]),
    })
    expect(created.code).toBe(0)
    const experiment = created.data as any
    expect(experiment.status).toBe("draft")

    const evaluated = await service.evaluate({flag: "exp-cli-flag", user: "u1"})
    expect((evaluated.data as any).reason).toBe("default")

    expect((await service.experiment({action: "start", id: experiment.id})).code).toBe(0)
    const active = await service.evaluate({flag: "exp-cli-flag", user: "u1"})
    expect((active.data as any).reason).toBe("experiment")
    expect(["control", "variant"]).toContain((active.data as any).variantKey)

    const metrics = await service.experiment({
      action: "metrics",
      id: experiment.id,
      events: JSON.stringify([
        {variantKey: "control", subjectKey: "c1"},
        {variantKey: "variant", subjectKey: "v1"},
        {variantKey: "variant", subjectKey: "v2"},
      ]),
    })
    expect(metrics.code).toBe(0)
    const results = await service.experiment({action: "results", id: experiment.id})
    expect(results.code).toBe(0)
    expect((results.data as any).variants).toHaveLength(2)
    expect((results.data as any).guardrailViolated).toBe(false)

    const stopRefused = await service.experiment({action: "stop", id: experiment.id})
    expect(stopRefused.code).toBe(1)
    expect(stopRefused.message).toContain(FLAGS_ERRORS.CONFIRMATION_REQUIRED.code)
    expect((await service.experiment({action: "stop", id: experiment.id, yes: true})).code).toBe(0)

    const decided = await service.experiment({
      action: "decide",
      id: experiment.id,
      winningVariant: "variant",
      promote: true,
      rationale: "winner",
    })
    expect(decided.code).toBe(0)
    expect((decided.data as any).decision.winningVariant).toBe("variant")
    expect((decided.data as any).decision.promoted).toBe(true)
    const promoted = await service.evaluate({flag: "exp-cli-flag", user: "u2"})
    expect((promoted.data as any).reason).toBe("rollout")
    expect((promoted.data as any).variantKey).toBe("variant")
  })

  it("generates persistence artifacts in dry-run and real modes", async () => {
    const directory = workdir()
    const service = new FlagsCliService(directory)
    const dry = await service.generate({orm: "prisma", dialect: "sqlite", dryRun: true})
    expect(dry.code).toBe(0)
    expect((dry.data as any).entities).toContain("Experiment")
    expect(fs.existsSync(path.join(directory, "source/database/schema.sql"))).toBe(false)

    const generated = await service.generate({
      orm: "prisma",
      dialect: "sqlite",
      out: "database",
      prefix: "ff_",
    })
    expect(generated.code).toBe(0)
    const files = (generated.data as any).files as string[]
    expect(files.length).toBe(4)
    expect(fs.existsSync(path.join(directory, "database/schema.sql"))).toBe(true)
    expect(fs.readFileSync(path.join(directory, "database/schema.sql"), "utf-8")).toContain("ff_flags")
    expect(fs.readFileSync(path.join(directory, "database/schema.orm.ts"), "utf-8")).toContain("model Flag")
  })
})
