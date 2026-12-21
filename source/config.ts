import fs from "node:fs"
import path from "node:path"
import {pathToFileURL} from "node:url"
import {
  CAPABILITIES,
  CAPABILITY_BY_CODE,
  CAPABILITY_BY_ID,
  CAPABILITY_DEFINITIONS,
  IMPLEMENTED_CAPABILITIES,
  type CapabilityId,
  type CapabilityInput,
  type FlagType,
  type FlagsConfig,
  type FlagsConfigInput,
  type RuleCondition,
  type RuleOperator,
} from "./types.ts"
import {FLAGS_ERRORS, FlagsError} from "./errors.ts"

export const CONTRACT_VERSION = "1.0.0"
export const RAITON_SUPPORTED_RANGE = ">=6.22.0-beta.48 <7.0.0"
export const CONFIG_VERSION = 1
export const CONFIG_FILE = "raiton-flags.config.json"

export const PRESETS = ["local", "team", "production"] as const
export type Preset = (typeof PRESETS)[number]

const MODES = [true, false]
const DIALECTS = ["postgres", "mysql", "sqlite"] as const
const ORMS = ["prisma", "drizzle", "typeorm", "kysely", "sequelize", "generic", null] as const
const LOG_LEVELS = ["debug", "info", "warn", "error", "silent"] as const

export const DEFAULT_FLAGS_CONFIG: FlagsConfig = {
  capabilities: [...IMPLEMENTED_CAPABILITIES],
  multiTenant: false,
  cache: {
    enabled: true,
    ttlSeconds: 60,
    maxEntries: 1_000,
  },
  flags: {
    maxVariants: 20,
    maxRulesPerFlag: 50,
    defaultFallback: {
      boolean: false,
      string: "",
      number: 0,
      json: null,
    },
    requireOwner: false,
  },
  rollout: {
    minPercentage: 0,
    maxPercentage: 100,
    maxSteps: 20,
    defaultSalt: "raiton-flags",
  },
  experiments: {
    defaultConfidenceLevel: 0.95,
    minExposureCount: 1,
    guardrails: {
      enabled: true,
      autoStop: true,
    },
    conversions: {
      primaryMetric: "conversion",
    },
  },
  quotas: {
    maxFlags: 1_000,
    maxFlagsPerTenant: 500,
    maxSegments: 100,
    maxExperiments: 200,
    maxExposures: 100_000,
  },
  secrets: {
    signingKeyEnv: "FLAGS_SIGNING_KEY",
    encryptionKeyEnv: "FLAGS_ENCRYPTION_KEY",
  },
  persistence: {
    orm: null,
    dialect: "postgres",
    directory: "source/database",
    tablePrefix: "flags_",
  },
  observability: {
    logLevel: "info",
    metrics: false,
    traces: false,
  },
}

const PRESET_VALUES: Record<Preset, FlagsConfigInput> = {
  local: {},
  team: {
    capabilities: ["targeting", "rollout", "kill-switch"],
    cache: {ttlSeconds: 60, maxEntries: 500},
    flags: {maxVariants: 10},
    rollout: {maxSteps: 10},
  },
  production: {
    capabilities: ["targeting", "rollout", "kill-switch", "ab-testing", "experiments"],
    cache: {ttlSeconds: 30, maxEntries: 5_000},
    flags: {maxVariants: 30, maxRulesPerFlag: 100},
    rollout: {maxSteps: 30},
    quotas: {maxFlags: 5_000, maxFlagsPerTenant: 2_000, maxSegments: 500, maxExperiments: 500, maxExposures: 1_000_000},
    persistence: {orm: "generic", dialect: "postgres"},
    observability: {logLevel: "info", metrics: true, traces: true},
  },
}

export function presetConfig(preset: Preset): FlagsConfigInput {
  return JSON.parse(JSON.stringify(PRESET_VALUES[preset])) as FlagsConfigInput
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function mergeDefined<T extends Record<string, any>>(base: T, patch?: Record<string, any>): T {
  const result: Record<string, any> = {...base}
  if (!patch) return result as T
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue
    if (isPlainObject(value) && isPlainObject(base[key])) {
      result[key] = mergeDefined(base[key], value)
    } else {
      result[key] = value
    }
  }
  return result as T
}

/** Normalize a capability spelling (canonical name, 3-digit code or alias). */
export function normalizeCapability(input: CapabilityInput): CapabilityId {
  const raw = String(input ?? "").trim().toLowerCase().replace(/[\s_]+/g, "-")
  if (!raw) throw new FlagsError(FLAGS_ERRORS.CAPABILITY_UNKNOWN, {capability: input, available: CAPABILITIES})
  if ((CAPABILITIES as readonly string[]).includes(raw)) return raw as CapabilityId
  const padded = /^[0-9]$/.test(raw) ? raw.padStart(3, "0") : raw
  const byCode = CAPABILITY_BY_CODE[padded]
  if (byCode) return byCode.id
  const byAlias = CAPABILITY_DEFINITIONS.find(definition =>
    definition.aliases.some(alias => alias.toLowerCase() === raw),
  )
  if (byAlias) return byAlias.id
  throw new FlagsError(FLAGS_ERRORS.CAPABILITY_UNKNOWN, {
    capability: input,
    available: CAPABILITIES,
    hint: `Utilisez un nom canonique: ${CAPABILITIES.join(", ")}.`,
  })
}

export function capabilityCode(capability: CapabilityInput): string {
  return CAPABILITY_BY_ID[normalizeCapability(capability)].code
}

/**
 * Resolve a capability list to canonical names in declaration order.
 * `foundation` is always included; missing dependencies fail closed and are
 * never silently pulled in.
 */
export function resolveCapabilities(input?: CapabilityInput[] | string): CapabilityId[] {
  const values = Array.isArray(input)
    ? input
    : typeof input === "string"
      ? input.split(",")
      : []
  const selected = new Set<CapabilityId>(["foundation"])
  for (const value of values) {
    if (value === undefined || value === null || String(value).trim() === "") continue
    selected.add(normalizeCapability(value))
  }
  for (const capability of selected) {
    for (const dependency of CAPABILITY_BY_ID[capability].requires) {
      if (!selected.has(dependency)) {
        throw new FlagsError(FLAGS_ERRORS.CAPABILITY_DEPENDENCY, {
          capability,
          missing: dependency,
          dependency,
          hint: `Activez "${dependency}" ou retirez "${capability}".`,
        })
      }
    }
  }
  return CAPABILITIES.filter(capability => selected.has(capability))
}

export function validateCapabilityComposition(config: FlagsConfig): void {
  for (const capability of config.capabilities) {
    const definition = CAPABILITY_BY_ID[capability]
    if (!definition) throw new FlagsError(FLAGS_ERRORS.CAPABILITY_UNKNOWN, {capability})
    for (const dependency of definition.requires) {
      if (!config.capabilities.includes(dependency)) {
        throw new FlagsError(FLAGS_ERRORS.CAPABILITY_DEPENDENCY, {capability, missing: dependency})
      }
    }
    if (!IMPLEMENTED_CAPABILITIES.includes(capability)) {
      throw new FlagsError(FLAGS_ERRORS.CONFIG_INVALID, {field: "capabilities", capability})
    }
  }
}

export function validateFlagsSecrets(config: FlagsConfig, env: NodeJS.ProcessEnv = process.env): void {
  const missing: Array<{name: string; description: string}> = []
  if (!config.secrets.signingKeyEnv || !env[config.secrets.signingKeyEnv]?.trim()) {
    missing.push({name: config.secrets.signingKeyEnv, description: "Clé de signature des configurations et décisions."})
  }
  if (!config.secrets.encryptionKeyEnv || !env[config.secrets.encryptionKeyEnv]?.trim()) {
    missing.push({name: config.secrets.encryptionKeyEnv, description: "Clé de chiffrement des contextes sensibles."})
  }
  if (missing.length) {
    throw new FlagsError(FLAGS_ERRORS.SECRET_MISSING, {
      missing: missing.map(entry => entry.name).filter(Boolean),
      issues: missing,
      hint: `Définissez ${missing.map(entry => entry.name).join(" et ")} dans l'environnement.`,
    })
  }
}

function assertRange(issues: Array<{field: string; message: string}>, value: number, field: string, min: number, max: number): void {
  if (!Number.isFinite(value) || value < min || value > max) {
    issues.push({field, message: `Doit être un nombre entre ${min} et ${max}.`})
  }
}

function assertPositiveInteger(issues: Array<{field: string; message: string}>, value: number | null, field: string, min = 1): void {
  if (value === null) return
  if (!Number.isInteger(value) || value < min) {
    issues.push({field, message: `Doit être un entier supérieur ou égal à ${min}.`})
  }
}

function validateConfigValues(config: FlagsConfig): void {
  const issues: Array<{field: string; message: string}> = []
  if (!MODES.includes(config.multiTenant)) {
    issues.push({field: "multiTenant", message: "Doit être un booléen."})
  }
  assertPositiveInteger(issues, config.cache.ttlSeconds, "cache.ttlSeconds", 1)
  assertPositiveInteger(issues, config.cache.maxEntries, "cache.maxEntries", 1)
  if (config.cache.ttlSeconds > 86_400) issues.push({field: "cache.ttlSeconds", message: "Maximum 86400 secondes."})
  assertPositiveInteger(issues, config.flags.maxVariants, "flags.maxVariants", 1)
  if (config.flags.maxVariants > 100) issues.push({field: "flags.maxVariants", message: "Maximum 100 variantes."})
  assertPositiveInteger(issues, config.flags.maxRulesPerFlag, "flags.maxRulesPerFlag", 1)
  assertRange(issues, config.rollout.minPercentage, "rollout.minPercentage", 0, 100)
  assertRange(issues, config.rollout.maxPercentage, "rollout.maxPercentage", 0, 100)
  if (config.rollout.minPercentage > config.rollout.maxPercentage) {
    issues.push({field: "rollout.minPercentage", message: "Doit être inférieur ou égal à rollout.maxPercentage."})
  }
  assertPositiveInteger(issues, config.rollout.maxSteps, "rollout.maxSteps", 1)
  if (config.rollout.maxSteps > 100) issues.push({field: "rollout.maxSteps", message: "Maximum 100 paliers."})
  assertRange(issues, config.experiments.defaultConfidenceLevel, "experiments.defaultConfidenceLevel", 0.5, 0.9999)
  assertPositiveInteger(issues, config.experiments.minExposureCount, "experiments.minExposureCount", 0)
  if (typeof config.experiments.conversions.primaryMetric !== "string" || !config.experiments.conversions.primaryMetric.trim()) {
    issues.push({field: "experiments.conversions.primaryMetric", message: "Nom de métrique principale requis."})
  }
  for (const type of ["boolean", "string", "number", "json"] as FlagType[]) {
    if (!(type in config.flags.defaultFallback)) {
      issues.push({field: `flags.defaultFallback.${type}`, message: "Valeur de repli manquante."})
      continue
    }
    try {
      validateFlagValue(type, config.flags.defaultFallback[type], `flags.defaultFallback.${type}`)
    } catch (error) {
      issues.push({field: `flags.defaultFallback.${type}`, message: (error as Error).message})
    }
  }
  assertPositiveInteger(issues, config.quotas.maxFlags, "quotas.maxFlags", 1)
  assertPositiveInteger(issues, config.quotas.maxFlagsPerTenant, "quotas.maxFlagsPerTenant", 1)
  assertPositiveInteger(issues, config.quotas.maxSegments, "quotas.maxSegments", 1)
  assertPositiveInteger(issues, config.quotas.maxExperiments, "quotas.maxExperiments", 1)
  assertPositiveInteger(issues, config.quotas.maxExposures, "quotas.maxExposures", 1)
  if (!config.secrets.signingKeyEnv || !config.secrets.signingKeyEnv.trim()) {
    issues.push({field: "secrets.signingKeyEnv", message: "Nom de variable d'environnement requis."})
  }
  if (!config.secrets.encryptionKeyEnv || !config.secrets.encryptionKeyEnv.trim()) {
    issues.push({field: "secrets.encryptionKeyEnv", message: "Nom de variable d'environnement requis."})
  }
  if (!(DIALECTS as readonly string[]).includes(config.persistence.dialect)) {
    issues.push({field: "persistence.dialect", message: "Valeur attendue: postgres, mysql ou sqlite."})
  }
  if (!(ORMS as readonly unknown[]).includes(config.persistence.orm)) {
    issues.push({field: "persistence.orm", message: "ORM inconnu."})
  }
  if (!(LOG_LEVELS as readonly string[]).includes(config.observability.logLevel)) {
    issues.push({field: "observability.logLevel", message: "Niveau de log inconnu."})
  }
  if (issues.length) {
    throw new FlagsError(FLAGS_ERRORS.CONFIG_INVALID, {
      issues,
      hint: "Corrigez les champs signalés dans raiton-flags.config.json.",
    })
  }
}

export function resolveFlagsConfig(input: FlagsConfigInput = {}): FlagsConfig {
  const config = mergeDefined(DEFAULT_FLAGS_CONFIG as any, input as any) as FlagsConfig
  config.capabilities = resolveCapabilities(input.capabilities ?? DEFAULT_FLAGS_CONFIG.capabilities)
  validateConfigValues(config)
  validateCapabilityComposition(config)
  return config
}

/** Validate a value against a flag type. Throws FLAGS_FLAG_INVALID. */
export function validateFlagValue(type: FlagType, value: unknown, field = "value"): void {
  let valid = false
  switch (type) {
    case "boolean":
      valid = typeof value === "boolean"
      break
    case "string":
      valid = typeof value === "string"
      break
    case "number":
      valid = typeof value === "number" && Number.isFinite(value)
      break
    case "json":
      valid = value === null || typeof value === "object" || typeof value === "string" || typeof value === "number" || typeof value === "boolean"
      break
    default:
      valid = false
  }
  if (!valid) {
    throw new FlagsError(FLAGS_ERRORS.FLAG_INVALID, {
      field,
      type,
      hint: `La valeur doit être compatible avec le type "${type}".`,
    })
  }
}

/** Validate weighted allocation: unique non-empty keys and weights summing to 100. */
export function validateAllocation(
  variants: Array<{key: string; weight: number}>,
  minimum = 2,
): void {
  if (!Array.isArray(variants) || variants.length < minimum) {
    throw new FlagsError(FLAGS_ERRORS.EXPERIMENT_INVALID, {
      field: "variants",
      hint: `Au moins ${minimum} variante(s) sont requises.`,
    })
  }
  const seen = new Set<string>()
  let total = 0
  for (const variant of variants) {
    if (!variant || typeof variant.key !== "string" || !variant.key.trim()) {
      throw new FlagsError(FLAGS_ERRORS.EXPERIMENT_INVALID, {field: "variants.key"})
    }
    if (seen.has(variant.key)) {
      throw new FlagsError(FLAGS_ERRORS.EXPERIMENT_INVALID, {field: "variants.key", key: variant.key, hint: "Clé de variante dupliquée."})
    }
    seen.add(variant.key)
    if (!Number.isFinite(variant.weight) || variant.weight < 0 || variant.weight > 100) {
      throw new FlagsError(FLAGS_ERRORS.EXPERIMENT_INVALID, {field: "variants.weight", key: variant.key})
    }
    total += variant.weight
  }
  if (Math.abs(total - 100) > 1e-6) {
    throw new FlagsError(FLAGS_ERRORS.EXPERIMENT_INVALID, {
      field: "variants.weight",
      total,
      hint: "La somme des poids d'allocation doit être égale à 100.",
    })
  }
}

const OPERATORS: readonly RuleOperator[] = [
  "eq", "neq", "in", "not_in", "contains", "starts_with", "ends_with",
  "gt", "gte", "lt", "lte", "exists", "not_exists", "regex",
]

/** Validate a targeting condition, including every segment key in order. */
export function validateRuleCondition(condition: RuleCondition, field = "conditions"): void {
  if (!condition || typeof condition !== "object") {
    throw new FlagsError(FLAGS_ERRORS.RULE_INVALID, {field, hint: "Condition manquante."})
  }
  if (typeof condition.attribute !== "string" || !condition.attribute.trim()) {
    throw new FlagsError(FLAGS_ERRORS.RULE_INVALID, {field: `${field}.attribute`})
  }
  if (!OPERATORS.includes(condition.operator as RuleOperator)) {
    throw new FlagsError(FLAGS_ERRORS.RULE_INVALID, {
      field: `${field}.operator`,
      operator: condition.operator,
      allowed: OPERATORS,
    })
  }
  const operator = condition.operator as RuleOperator
  const expected = condition.values ?? (condition.value !== undefined ? [condition.value] : undefined)
  if (operator === "in" || operator === "not_in") {
    const list = Array.isArray(condition.values) ? condition.values : condition.value
    if (!Array.isArray(list)) {
      throw new FlagsError(FLAGS_ERRORS.RULE_INVALID, {field: `${field}.value`, hint: "Liste attendue pour cet opérateur."})
    }
  }
  if (["eq", "neq", "contains", "starts_with", "ends_with", "gt", "gte", "lt", "lte", "regex"].includes(operator)) {
    if (expected === undefined || expected.length === 0) {
      throw new FlagsError(FLAGS_ERRORS.RULE_INVALID, {field: `${field}.value`, hint: "Valeur requise pour cet opérateur."})
    }
  }
  if (operator === "regex") {
    const pattern = String(condition.value)
    if (pattern.length > 512) {
      throw new FlagsError(FLAGS_ERRORS.RULE_INVALID, {field: `${field}.value`, hint: "Expression régulière trop longue."})
    }
    try {
      // Reject nested quantifiers that are commonly used for ReDoS.
      if (/\([^)]*[+*][^)]*\)[+*{]/.test(pattern)) {
        throw new Error("nested quantifier")
      }
      new RegExp(pattern, "u")
    } catch {
      throw new FlagsError(FLAGS_ERRORS.RULE_INVALID, {field: `${field}.value`, hint: "Expression régulière invalide ou risquée."})
    }
  }
}

export function validateConditions(conditions: RuleCondition[], field = "conditions"): void {
  if (!Array.isArray(conditions)) {
    throw new FlagsError(FLAGS_ERRORS.RULE_INVALID, {field, hint: "Liste de conditions attendue."})
  }
  conditions.forEach((condition, index) => validateRuleCondition(condition, `${field}[${index}]`))
}

export function capabilityDefinition(capability: CapabilityInput) {
  return CAPABILITY_BY_ID[normalizeCapability(capability)]
}

export function capabilitySummary(
  config: FlagsConfig,
): Array<{id: CapabilityId; code: string; enabled: boolean; implemented: boolean}> {
  return CAPABILITIES.map(id => ({
    id,
    code: CAPABILITY_BY_ID[id].code,
    enabled: config.capabilities.includes(id),
    implemented: IMPLEMENTED_CAPABILITIES.includes(id),
  }))
}

export function configPath(workdir: string): string | null {
  const target = path.join(workdir, CONFIG_FILE)
  return fs.existsSync(target) ? target : null
}

export async function loadProjectConfig(workdir: string): Promise<FlagsConfigInput> {
  const file = configPath(workdir)
  if (file) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf-8"))
      if (!isPlainObject(parsed)) throw new Error("La configuration doit être un objet JSON.")
      if (parsed.configVersion !== undefined && parsed.configVersion !== CONFIG_VERSION) {
        throw new FlagsError(FLAGS_ERRORS.CONTRACT_INCOMPATIBLE, {
          file: path.relative(workdir, file),
          configVersion: parsed.configVersion,
          supported: CONFIG_VERSION,
        })
      }
      return parsed as FlagsConfigInput
    } catch (error: any) {
      if (error instanceof FlagsError) throw error
      throw new FlagsError(FLAGS_ERRORS.CONFIG_INVALID, {
        file: path.relative(workdir, file),
        message: error?.message ?? String(error),
      })
    }
  }
  for (const candidate of ["raiton.config.ts", "raiton.config.js", "raiton.config.mjs"]) {
    const target = path.join(workdir, candidate)
    if (!fs.existsSync(target)) continue
    try {
      const module = await import(pathToFileURL(target).href)
      const value = module.default ?? module.config ?? {}
      const flags = value.flags ?? value.flagsModule ?? {}
      return isPlainObject(flags) ? flags as FlagsConfigInput : {}
    } catch (error: any) {
      throw new FlagsError(FLAGS_ERRORS.CONFIG_INVALID, {
        file: candidate,
        message: error?.message ?? String(error),
      })
    }
  }
  return {}
}

export async function loadResolvedConfig(workdir: string): Promise<FlagsConfig> {
  return resolveFlagsConfig(await loadProjectConfig(workdir))
}

export function writeProjectConfig(workdir: string, config: FlagsConfigInput | FlagsConfig): string {
  const target = path.join(workdir, CONFIG_FILE)
  const payload = {configVersion: CONFIG_VERSION, ...config}
  fs.writeFileSync(target, `${JSON.stringify(payload, null, 2)}\n`, "utf-8")
  return target
}
