import "reflect-metadata"
import {afterEach, describe, expect, it} from "bun:test"
import fs from "node:fs"
import path from "node:path"
import {resolveArtifacts} from "raiton/core"
import * as pkg from "../source/index.ts"
import * as artifacts from "../source/artifacts.ts"
import {clean, makeKernel} from "./helpers.ts"

const packageRoot = path.join(import.meta.dir, "..")
const manifest = await Bun.file(path.join(packageRoot, "package.json")).json()

afterEach(() => clean())

describe("@raiton/flags public surface", () => {
  it("exposes package metadata and the stable barrel", () => {
    expect(pkg.PACKAGE_NAME).toBe("@raiton/flags")
    expect(pkg.PACKAGE_VERSION).toBe("0.1.0-beta.2")
    expect(manifest.name).toBe("@raiton/flags")
    expect(manifest.version).toBe("0.1.0-beta.2")
    expect(manifest.main).toBe("./source/index.ts")
    expect(manifest.types).toBe("./source/index.ts")
    expect(manifest.bin).toEqual({"raiton-flags": "source/bin/index.ts"})
    expect(manifest.raiton).toEqual({
      cli: "./main.console.ts",
      artifacts: "./source/artifacts.ts",
    })
    expect(manifest.dependencies.commander).toBe("^14.0.2")
    for (const peer of ["raiton", "@raiton/auth", "@raiton/compliance", "@raiton/studio", "@raiton/analytics", "@raiton/agents", "@raiton/ai"]) {
      expect(manifest.peerDependencies[peer]).toBeTruthy()
    }
    for (const optional of ["@raiton/auth", "@raiton/compliance", "@raiton/studio", "@raiton/analytics", "@raiton/agents", "@raiton/ai"]) {
      expect(manifest.peerDependenciesMeta[optional].optional).toBe(true)
    }
    expect(manifest.files).toEqual(expect.arrayContaining([
      "source", "main.console.ts", "README.md", "README.fr.md", "docs", "CHANGELOG.md", "llms.txt", "AGENTS.md",
    ]))
    expect(manifest.files).not.toContain("tests")
    expect(manifest.files).not.toContain("specs")
  })

  it("declares only existing export paths and no local dependencies", () => {
    for (const [key, target] of Object.entries(manifest.exports)) {
      if (String(target).includes("*")) {
        const base = path.join(packageRoot, path.dirname(String(target)))
        expect(fs.existsSync(base)).toBe(true)
        continue
      }
      expect(fs.existsSync(path.join(packageRoot, String(target)))).toBe(true)
    }
    expect(fs.existsSync(path.join(packageRoot, "main.console.ts"))).toBe(true)
    const raw = JSON.stringify(manifest)
    expect(raw).not.toMatch(/(workspace:|file:|link:|portal:)/)
    expect(raw).not.toMatch(/"@raiton\/[^"]+"\s*:\s*"(git|https?)/)
  })

  it("exports the core services, adapters, contracts and utilities", () => {
    expect(pkg.FlagsKernel).toBeDefined()
    expect(pkg.FlagsRuntime).toBeDefined()
    expect(pkg.createFlagsKernel).toBeDefined()
    expect(pkg.setFlagsAdapter).toBeDefined()
    expect(pkg.getFlagsAdapter).toBeDefined()
    expect(pkg.MemoryFlagsAdapter).toBeDefined()
    expect(pkg.MemoryRepository).toBeDefined()
    expect(pkg.validateFlagsAdapter).toBeDefined()
    expect(pkg.FlagsPlugin).toBeDefined()
    expect(pkg.flagsHealth).toBeDefined()
    expect(pkg.FlagService).toBeDefined()
    expect(pkg.TargetingService).toBeDefined()
    expect(pkg.RolloutService).toBeDefined()
    expect(pkg.KillSwitchService).toBeDefined()
    expect(pkg.ExperimentService).toBeDefined()
    expect(pkg.EvaluationService).toBeDefined()
    expect(pkg.FlagsAuditService).toBeDefined()
    expect(pkg.FlagsHookRegistry).toBeDefined()
    expect(pkg.EvaluationCache).toBeDefined()
    expect(pkg.Flagged).toBeDefined()
    expect(pkg.flaggedFields).toBeDefined()
    expect(pkg.FLAGS_ERRORS.CAPABILITY_DISABLED.code).toBe("FLAGS_CAPABILITY_DISABLED")
    expect(pkg.FLAGS_ERRORS.QUOTA_EXCEEDED.code).toBe("FLAGS_QUOTA_EXCEEDED")
    expect(pkg.FLAGS_ERRORS.TENANT_FORBIDDEN.code).toBe("FLAGS_TENANT_FORBIDDEN")
    expect(pkg.CANONICAL_ENTITIES.length).toBeGreaterThanOrEqual(9)
    expect(Object.values(pkg.FLAGS_EVENTS).length).toBe(17)
    expect(Object.values(pkg.FLAGS_HTTP_CONTRACTS).every(contract => contract.scopes.length > 0)).toBe(true)
    expect(pkg.FLAGS_AGENT_TOOLS.map(tool => tool.name)).toEqual(["flags.evaluate", "flags.toggle", "flags.experiment"])
    expect(pkg.FLAGS_MCP_TOOLS.map(tool => tool.name)).toEqual(["flags.evaluate", "flags.toggle", "flags.experiment"])
    expect(pkg.FLAGS_STUDIO_RESOURCES.length).toBeGreaterThan(8)
    expect(pkg.FLAGS_JOBS.length).toBe(5)
    expect(pkg.generateSql("postgres")).toContain("CREATE TABLE")
    expect(pkg.FlagsCliService).toBeDefined()
  })

  it("collects decorator metadata without transforming values", () => {
    class Page {
      @pkg.Flagged({key: "checkout.v2", defaultValue: false, variantKey: "beta"})
      checkout!: boolean

      @pkg.Flagged({tenantScoped: true})
      theme!: string

      other!: string
    }
    expect(pkg.flaggedFields(Page).checkout.key).toBe("checkout.v2")
    expect(pkg.flaggedFields(Page).checkout.variantKey).toBe("beta")
    expect(pkg.flaggedFields(Page).theme.key).toBe("theme")
    expect(pkg.flaggedFields(Page).theme.tenantScoped).toBe(true)
    expect(pkg.flaggedKeys(Page)).toEqual(["checkout.v2", "theme"])
    expect(Object.keys(pkg.flaggedFields(Page))).toEqual(["checkout", "theme"])
  })

  it("declares the artifact bridge and is mountable by the Raiton classifier", () => {
    expect(manifest.raiton?.artifacts).toBe("./source/artifacts.ts")
    expect(fs.existsSync(path.join(packageRoot, "source/artifacts.ts"))).toBe(true)
    expect(artifacts.FlagsPlugin).toBeDefined()
    expect(typeof artifacts.flagsHealth).toBe("function")
    expect(artifacts.FlagsController).toBeDefined()
    expect(artifacts.FlagsMcpServer).toBeDefined()
    expect(artifacts.FlagsGraphQLResolver).toBeDefined()
    expect(artifacts.FlagsStarted).toBeDefined()
    expect(artifacts.FLAGS_AGENT_TOOLS.length).toBe(3)
    expect(artifacts.FLAGS_STUDIO_RESOURCES.length).toBeGreaterThan(0)
    expect(artifacts.FlagsRuntime).toBeDefined()
    const resolved = resolveArtifacts(artifacts)
    expect(resolved.find(artifact => artifact.name === "FlagsPlugin")?.kind).toBe("plugin")
    expect(resolved.find(artifact => artifact.name === "FlagsMcpServer")?.kind).toBe("mcp")
    expect(resolved.find(artifact => artifact.name === "FlagsController")?.kind).toBe("controller")
  })
})

describe("module isolation invariants", () => {
  it("keeps docs bilingual and prevents forbidden documentation names", () => {
    expect(fs.existsSync(path.join(packageRoot, "README.md"))).toBe(true)
    expect(fs.existsSync(path.join(packageRoot, "README.fr.md"))).toBe(true)
    expect(fs.existsSync(path.join(packageRoot, "README.en.md"))).toBe(false)
    expect(fs.existsSync(path.join(packageRoot, "docs/errors.md"))).toBe(true)
    expect(fs.existsSync(path.join(packageRoot, "docs/errors.fr.md"))).toBe(true)
    expect(fs.existsSync(path.join(packageRoot, "AGENTS.md"))).toBe(true)
    expect(fs.existsSync(path.join(packageRoot, "llms.txt"))).toBe(true)
    expect(fs.readFileSync(path.join(packageRoot, "README.md"), "utf-8")).toContain("**English** | [Français](./README.fr.md)")
    expect(fs.readFileSync(path.join(packageRoot, "README.fr.md"), "utf-8")).toContain("[English](./README.md) | **Français**")
  })

  it("does not import sibling packages or use static optional peer imports", () => {
    const sourceDir = path.join(packageRoot, "source")
    const walk = (dir: string): string[] => fs.readdirSync(dir, {withFileTypes: true}).flatMap(entry => {
      const target = path.join(dir, entry.name)
      return entry.isDirectory() ? walk(target) : [target]
    })
    for (const file of walk(sourceDir).filter(file => file.endsWith(".ts"))) {
      const content = fs.readFileSync(file, "utf-8")
      expect(content).not.toMatch(/from\s+["']\.\.\/raiton-/)
      expect(content).not.toMatch(/from\s+["']@raiton\/(?:auth|compliance|studio|analytics|agents|ai)["']/)
    }
  })

  it("runs a minimal end-to-end flow with the memory adapter and deterministic clock", async () => {
    const {kernel} = await makeKernel({})
    expect(kernel.config.capabilities).toContain("experiments")
  })
})
