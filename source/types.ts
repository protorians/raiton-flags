/**
 * Public contracts of @raiton/flags.
 *
 * Feature flags and experimentation: typed flags, targeting rules and
 * segments, progressive rollout, kill switch, A/B testing and experiments.
 * The core is ORM-agnostic and never reimplements Raiton primitives.
 */

// ---------------------------------------------------------------------------
// Capabilities
// ---------------------------------------------------------------------------

export const CAPABILITIES = [
  "foundation",
  "targeting",
  "rollout",
  "kill-switch",
  "ab-testing",
  "experiments",
] as const

export type CapabilityId = (typeof CAPABILITIES)[number]

export const CAPABILITY_CODES = {
  foundation: "001",
  targeting: "002",
  rollout: "003",
  "kill-switch": "004",
  "ab-testing": "005",
  experiments: "006",
} as const

export type CapabilityCode = (typeof CAPABILITY_CODES)[CapabilityId]
export type CapabilityInput = CapabilityId | CapabilityCode | string

export interface CapabilityDefinition {
  id: CapabilityId
  code: CapabilityCode
  label: string
  summary: string
  requires: readonly CapabilityId[]
  aliases: readonly string[]
  service: string | null
  routes: readonly string[]
  commands: readonly string[]
  mcpTools: readonly string[]
  events: readonly string[]
}

export const CAPABILITY_DEFINITIONS: readonly CapabilityDefinition[] = [
  {
    id: "foundation",
    code: "001",
    label: "Socle et configuration",
    summary: "Noyau, configuration validée, adaptateur, cache d'évaluation, plugin Raiton, diagnostic et cycle de vie.",
    requires: [],
    aliases: ["core", "socle", "base"],
    service: "FlagsKernel",
    routes: ["/flags/health"],
    commands: ["init", "doctor", "capabilities", "generate"],
    mcpTools: [],
    events: ["FlagsStarted", "FlagsInstallationCompleted"],
  },
  {
    id: "targeting",
    code: "002",
    label: "Ciblage et segments",
    summary: "Flags typés, variantes, règles par utilisateur, organisation, tenant, attribut et segment.",
    requires: ["foundation"],
    aliases: ["target", "rules", "segments", "ciblage"],
    service: "FlagService + TargetingService",
    routes: ["/flags", "/flags/rules", "/flags/segments", "/flags/evaluate"],
    commands: ["flag", "evaluate"],
    mcpTools: ["flags.evaluate"],
    events: ["FlagCreated", "FlagUpdated", "FlagDeleted", "RuleUpdated"],
  },
  {
    id: "rollout",
    code: "003",
    label: "Rollout progressif",
    summary: "Pourcentage déterministe, paliers, planification et stabilité par sujet.",
    requires: ["targeting"],
    aliases: ["progressive-rollout", "percentage", "deploiement"],
    service: "RolloutService",
    routes: ["/flags/rollouts"],
    commands: ["rollout"],
    mcpTools: ["flags.toggle"],
    events: ["RolloutChanged"],
  },
  {
    id: "kill-switch",
    code: "004",
    label: "Kill switch",
    summary: "Désactivation immédiate globale ou par utilisateur, organisation, tenant ou segment.",
    requires: ["targeting"],
    aliases: ["killswitch", "kill", "emergency", "urgence"],
    service: "KillSwitchService",
    routes: ["/flags/kill-switches"],
    commands: ["kill"],
    mcpTools: ["flags.toggle"],
    events: ["KillSwitchActivated", "KillSwitchDeactivated"],
  },
  {
    id: "ab-testing",
    code: "005",
    label: "A/B testing",
    summary: "Variantes, allocation pondérée, affectation déterministe persistée et expositions.",
    requires: ["targeting"],
    aliases: ["ab", "abtest", "a-b", "tests-ab"],
    service: "ExperimentService (affectations)",
    routes: ["/flags/experiments", "/flags/assignments", "/flags/exposures"],
    commands: ["experiment"],
    mcpTools: ["flags.experiment"],
    events: ["AssignmentCreated", "ExposureRecorded"],
  },
  {
    id: "experiments",
    code: "006",
    label: "Expérimentations",
    summary: "Hypothèses, métriques, garde-fous, résultats statistiques et décision.",
    requires: ["ab-testing"],
    aliases: ["experiment", "experimentation"],
    service: "ExperimentService",
    routes: ["/flags/experiments/results", "/flags/experiments/decide"],
    commands: ["experiment"],
    mcpTools: ["flags.experiment"],
    events: ["ExperimentStarted", "ExperimentStopped", "DecisionRecorded", "GuardrailViolated", "EvaluationFallback"],
  },
]

export const CAPABILITY_BY_ID: Readonly<Record<CapabilityId, CapabilityDefinition>> = Object.fromEntries(
  CAPABILITY_DEFINITIONS.map(definition => [definition.id, definition]),
) as Record<CapabilityId, CapabilityDefinition>

export const CAPABILITY_BY_CODE: Readonly<Record<string, CapabilityDefinition>> = Object.fromEntries(
  CAPABILITY_DEFINITIONS.map(definition => [definition.code, definition]),
) as Record<string, CapabilityDefinition>

export const IMPLEMENTED_CAPABILITIES: readonly CapabilityId[] = [...CAPABILITIES]

// ---------------------------------------------------------------------------
// Common value objects
// ---------------------------------------------------------------------------

export type FlagType = "boolean" | "string" | "number" | "json"
export type FlagStatus = "active" | "archived"
export type RuleOperator =
  | "eq"
  | "neq"
  | "in"
  | "not_in"
  | "contains"
  | "starts_with"
  | "ends_with"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "exists"
  | "not_exists"
  | "regex"

export type RuleCombinator = "all" | "any"
export type EvaluationReason =
  | "kill-switch"
  | "rule"
  | "segment"
  | "rollout"
  | "experiment"
  | "default"
  | "fallback-error"

export type KillSwitchScope = "global" | "tenant" | "user" | "organization" | "segment"

export interface BaseRecord {
  id: string
  createdAt: string
  updatedAt: string
  tenantId?: string | null
}

export interface FlagsOperationContext {
  actorId?: string | null
  tenantId?: string | null
  correlationId?: string | null
}

export type FlagsEventContext = {
  tenantId?: string | null
  actorId?: string | null
  correlationId?: string | null
}

export type FlagsEmitter = (
  name: string,
  payload: Record<string, unknown>,
  context?: FlagsEventContext,
) => Promise<void>

// ---------------------------------------------------------------------------
// Entities
// ---------------------------------------------------------------------------

export interface Flag extends BaseRecord {
  key: string
  name?: string
  description?: string
  type: FlagType
  status: FlagStatus
  owner: string
  defaultValue: unknown
  fallbackValue: unknown
  variantKeys: string[]
  defaultVariantKey?: string | null
  version: number
  createdBy?: string | null
  updatedBy?: string | null
  metadata?: Record<string, unknown>
  signature?: string | null
}

export interface Variant extends BaseRecord {
  flagKey: string
  key: string
  name?: string
  description?: string
  value: unknown
  weight?: number
  enabled: boolean
}

export interface RuleCondition {
  attribute: string
  operator: RuleOperator | string
  value?: unknown
  values?: unknown[]
}

export interface TargetingRule extends BaseRecord {
  flagKey: string
  name?: string
  priority: number
  enabled: boolean
  combinator: RuleCombinator
  conditions: RuleCondition[]
  segmentKeys: string[]
  variantKey?: string | null
  value?: unknown
  hasValue?: boolean
  tenantId?: string | null
}

export interface Segment extends BaseRecord {
  key: string
  name?: string
  description?: string
  combinator: RuleCombinator
  rules: RuleCondition[]
  version: number
}

export interface RolloutStep {
  percentage: number
  at?: string
  afterSeconds?: number
}

export type RolloutStatus = "active" | "paused" | "stopped"

export interface Rollout extends BaseRecord {
  flagKey: string
  segmentKey?: string | null
  enabled: boolean
  status: RolloutStatus
  percentage: number
  steps: RolloutStep[]
  currentStep: number
  salt: string
  variantKey?: string | null
  startedAt?: string | null
}

export interface KillSwitch extends BaseRecord {
  flagKey: string
  scope: KillSwitchScope
  scopeId?: string | null
  active: boolean
  reason?: string | null
  activatedBy?: string | null
  activatedAt?: string | null
  deactivatedAt?: string | null
}

export interface ExperimentVariant {
  key: string
  weight: number
  description?: string
}

export interface ExperimentMetricDefinition {
  key: string
  name?: string
  isPrimary?: boolean
}

export interface Guardrail {
  metric?: string
  minConversionRate?: number
  maxDropPercent?: number
}

export interface MetricEvent {
  subjectId?: string
  subjectKey?: string
  variantKey: string
  metric?: string
  value?: number
  at?: string
}

export type ExperimentStatus = "draft" | "running" | "stopped" | "decided"

export interface DecisionRecord {
  winningVariant: string
  rationale?: string
  decidedBy?: string | null
  decidedAt: string
  promoted: boolean
  rolloutId?: string | null
  traceId: string
  signature?: string | null
}

export interface Experiment extends BaseRecord {
  key: string
  name?: string
  hypothesis?: string
  flagKey: string
  status: ExperimentStatus
  variants: ExperimentVariant[]
  metrics: ExperimentMetricDefinition[]
  guardrails: Guardrail[]
  metricEvents: MetricEvent[]
  pulledVariants: string[]
  version: number
  startedAt?: string | null
  stoppedAt?: string | null
  stoppedReason?: string | null
  decision?: DecisionRecord | null
}

export interface Assignment extends BaseRecord {
  experimentId: string
  experimentKey: string
  flagKey: string
  subjectKey: string
  subjectId?: string | null
  variantKey: string
  version: number
  assignedAt: string
  context?: Record<string, unknown>
}

export interface Exposure extends BaseRecord {
  experimentId?: string | null
  experimentKey?: string | null
  flagKey: string
  variantKey: string
  subjectKey: string
  subjectId?: string | null
  context: Record<string, unknown>
  reason: EvaluationReason | string
  flagVersion: number
  value: unknown
  anonymous: boolean
}

export interface Audit extends BaseRecord {
  action: string
  resource: string
  resourceId?: string | null
  actorId?: string | null
  correlationId?: string | null
  outcome: "success" | "failure" | "denied"
  detail?: Record<string, unknown>
}

// ---------------------------------------------------------------------------
// Inputs and evaluation contracts
// ---------------------------------------------------------------------------

export interface VariantInput {
  key: string
  value?: unknown
  name?: string
  description?: string
  weight?: number
  enabled?: boolean
}

export interface FlagInput {
  key: string
  name?: string
  description?: string
  type?: FlagType
  status?: FlagStatus
  owner?: string
  defaultValue?: unknown
  fallbackValue?: unknown
  variants?: VariantInput[]
  defaultVariantKey?: string | null
  metadata?: Record<string, unknown>
  tenantId?: string | null
}

export interface FlagUpdateInput {
  name?: string
  description?: string
  status?: FlagStatus
  owner?: string
  defaultValue?: unknown
  fallbackValue?: unknown
  variants?: VariantInput[]
  defaultVariantKey?: string | null
  metadata?: Record<string, unknown>
}

export interface RuleInput {
  flagKey: string
  name?: string
  priority?: number
  enabled?: boolean
  combinator?: RuleCombinator
  conditions?: RuleCondition[]
  segmentKeys?: string[]
  variantKey?: string | null
  value?: unknown
  hasValue?: boolean
  tenantId?: string | null
}

export interface SegmentInput {
  key: string
  name?: string
  description?: string
  combinator?: RuleCombinator
  rules?: RuleCondition[]
  tenantId?: string | null
}

export interface RolloutInput {
  flagKey: string
  percentage: number
  steps?: RolloutStep[]
  salt?: string
  variantKey?: string | null
  segmentKey?: string | null
  enabled?: boolean
  status?: RolloutStatus
  tenantId?: string | null
}

export interface KillSwitchInput {
  flagKey: string
  scope?: KillSwitchScope
  scopeId?: string | null
  reason?: string
  tenantId?: string | null
}

export interface ExperimentInput {
  key: string
  name?: string
  hypothesis?: string
  flagKey: string
  variants: ExperimentVariant[]
  metrics?: ExperimentMetricDefinition[]
  guardrails?: Guardrail[]
  tenantId?: string | null
}

export interface DecideInput {
  winningVariant: string
  rationale?: string
  promote?: boolean
  actorId?: string | null
}

export interface EvaluationContext {
  userId?: string | null
  organizationId?: string | null
  tenantId?: string | null
  subjectId?: string | null
  attributes?: Record<string, unknown>
  actorId?: string | null
  correlationId?: string | null
}

export interface EvaluationResult {
  flagKey: string
  variantKey: string
  value: unknown
  enabled: boolean
  reason: EvaluationReason
  flagVersion: number
  anonymous: boolean
  cached: boolean
  anomaly: boolean
  tenantId?: string | null
  experimentKey?: string | null
  subjectKey: string
  exposureId?: string | null
}

export interface ExperimentVariantResult {
  variantKey: string
  exposures: number
  conversions: number
  conversionRate: number
  confidenceInterval: [number, number]
  liftVsControl: number | null
}

export interface ExperimentResults {
  experimentId: string
  experimentKey: string
  status: ExperimentStatus
  metric: string
  confidenceLevel: number
  variants: ExperimentVariantResult[]
  controlVariant: string
  guardrails: Array<{guardrail: Guardrail; violated: boolean; variantKey?: string; detail?: string}>
  guardrailViolated: boolean
}

export interface AssignmentRecord {
  assignment: Assignment
  created: boolean
}

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

export interface FlagsPersistenceConfig {
  orm: "prisma" | "drizzle" | "typeorm" | "kysely" | "sequelize" | "generic" | null
  dialect: "postgres" | "mysql" | "sqlite"
  directory: string
  tablePrefix: string
}

export interface FlagsSecretsConfig {
  signingKeyEnv: string
  encryptionKeyEnv: string
}

export interface FlagsConfig {
  capabilities: CapabilityId[]
  multiTenant: boolean
  cache: {
    enabled: boolean
    ttlSeconds: number
    maxEntries: number
  }
  flags: {
    maxVariants: number
    maxRulesPerFlag: number
    defaultFallback: Record<FlagType, unknown>
    requireOwner: boolean
  }
  rollout: {
    minPercentage: number
    maxPercentage: number
    maxSteps: number
    defaultSalt: string
  }
  experiments: {
    defaultConfidenceLevel: number
    minExposureCount: number
    guardrails: {
      enabled: boolean
      autoStop: boolean
    }
    conversions: {
      primaryMetric: string
    }
  }
  quotas: {
    maxFlags: number
    maxFlagsPerTenant: number | null
    maxSegments: number
    maxExperiments: number
    maxExposures: number
  }
  secrets: FlagsSecretsConfig
  persistence: FlagsPersistenceConfig
  observability: {
    logLevel: "debug" | "info" | "warn" | "error" | "silent"
    metrics: boolean
    traces: boolean
  }
}

export interface FlagsConfigInput {
  capabilities?: CapabilityInput[] | string
  multiTenant?: boolean
  cache?: Partial<FlagsConfig["cache"]>
  flags?: Partial<FlagsConfig["flags"]>
  rollout?: Partial<FlagsConfig["rollout"]>
  experiments?: Partial<Omit<FlagsConfig["experiments"], "guardrails" | "conversions">> & {
    guardrails?: Partial<FlagsConfig["experiments"]["guardrails"]>
    conversions?: Partial<FlagsConfig["experiments"]["conversions"]>
  }
  quotas?: Partial<FlagsConfig["quotas"]>
  secrets?: Partial<FlagsSecretsConfig>
  persistence?: Partial<FlagsPersistenceConfig>
  observability?: Partial<FlagsConfig["observability"]>
  adapter?: unknown
  hooks?: FlagsModuleHooks
  [key: string]: unknown
}

// ---------------------------------------------------------------------------
// Adapter contract (ORM-agnostic)
// ---------------------------------------------------------------------------

export interface RepositoryQuery {
  limit?: number
  offset?: number
  orderBy?: string
  order?: "asc" | "desc"
}

export interface Repository<T extends BaseRecord> {
  findById(id: string): Promise<T | null>
  findOne(where: Partial<T>): Promise<T | null>
  findMany(where?: Partial<T>, query?: RepositoryQuery): Promise<T[]>
  count(where?: Partial<T>): Promise<number>
  create(data: Omit<T, "id" | "createdAt" | "updatedAt"> & Partial<Pick<T, "id" | "createdAt" | "updatedAt">>): Promise<T>
  update(id: string, patch: Partial<T>): Promise<T | null>
  delete(id: string): Promise<boolean>
  clear(): Promise<void>
}

export interface FlagsCollections {
  flags: Repository<Flag>
  variants: Repository<Variant>
  rules: Repository<TargetingRule>
  segments: Repository<Segment>
  rollouts: Repository<Rollout>
  killSwitches: Repository<KillSwitch>
  experiments: Repository<Experiment>
  assignments: Repository<Assignment>
  exposures: Repository<Exposure>
  audits: Repository<Audit>
}

export interface FlagsAdapter {
  readonly name: string
  readonly version: string
  readonly capabilities: readonly string[]
  readonly collections: FlagsCollections
  transaction<T>(fn: (adapter: FlagsAdapter) => Promise<T>): Promise<T>
}

export type FlagsCollectionName = keyof FlagsCollections

// ---------------------------------------------------------------------------
// Hooks, health and module surface
// ---------------------------------------------------------------------------

export interface FlagsComplianceEvidence {
  resourceType: string
  resourceId: string
  action: string
  decision: string
  actorId?: string | null
  tenantId?: string | null
  correlationId?: string | null
  metadata?: Record<string, unknown>
}

export interface FlagsModuleHooks {
  vault?: {
    encrypt?(value: unknown, input: {tenantId?: string | null; purpose: string}): Promise<unknown> | unknown
    sign?(value: unknown): Promise<string> | string
  }
  compliance?: {
    evidence?(entry: FlagsComplianceEvidence): Promise<void> | void
  }
  agents?: {
    resources?(): unknown[]
  }
  analytics?: {
    exportExposures?(exposures: Exposure[]): Promise<void> | void
  }
}

export interface FlagsHealthCheck {
  name: string
  status: "pass" | "warn" | "fail"
  message: string
  remediation?: string
}

export interface FlagsHealthReport {
  status: "healthy" | "degraded" | "unhealthy"
  adapter: string
  adapterVersion: string
  mode: "single" | "multi"
  capabilities: CapabilityId[]
  contractVersion: string
  migrations: {applied: number; pending: string[]}
  counts: {
    flags: number
    variants: number
    rules: number
    segments: number
    rollouts: number
    killSwitches: number
    experiments: number
    assignments: number
    exposures: number
    audits: number
  }
  cache: {
    enabled: boolean
    ttlSeconds: number
    maxEntries: number
    size: number
  }
  checks: FlagsHealthCheck[]
}
