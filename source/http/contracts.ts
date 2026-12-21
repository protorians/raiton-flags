import {t} from "raiton/contracts"

const actor = {
  actorId: t.optional(t.string()),
  correlationId: t.optional(t.string()),
}

const tenant = {tenantId: t.optional(t.string())}

const condition = t.object({
  attribute: t.string().min(1),
  operator: t.string().min(1),
  value: t.optional(t.any()),
  values: t.optional(t.array(t.any())),
})

const variant = t.object({
  key: t.string().min(1),
  value: t.optional(t.any()),
  name: t.optional(t.string()),
  description: t.optional(t.string()),
  weight: t.optional(t.number()),
  enabled: t.optional(t.boolean()),
})

export const FlagBody = t.object({
  key: t.string().min(1),
  name: t.optional(t.string()),
  description: t.optional(t.string()),
  type: t.optional(t.string()),
  status: t.optional(t.string()),
  owner: t.optional(t.string()),
  defaultValue: t.optional(t.any()),
  fallbackValue: t.optional(t.any()),
  variants: t.optional(t.array(variant)),
  defaultVariantKey: t.optional(t.any()),
  metadata: t.optional(t.any()),
  ...tenant,
  ...actor,
})

export const FlagUpdateBody = t.object({
  name: t.optional(t.string()),
  description: t.optional(t.string()),
  status: t.optional(t.string()),
  owner: t.optional(t.string()),
  defaultValue: t.optional(t.any()),
  fallbackValue: t.optional(t.any()),
  variants: t.optional(t.array(variant)),
  defaultVariantKey: t.optional(t.any()),
  metadata: t.optional(t.any()),
  ...tenant,
  ...actor,
})

export const RuleBody = t.object({
  flagKey: t.string().min(1),
  name: t.optional(t.string()),
  priority: t.optional(t.number()),
  enabled: t.optional(t.boolean()),
  combinator: t.optional(t.string()),
  conditions: t.optional(t.array(condition)),
  segmentKeys: t.optional(t.array(t.string())),
  variantKey: t.optional(t.any()),
  value: t.optional(t.any()),
  hasValue: t.optional(t.boolean()),
  ...tenant,
  ...actor,
})

export const RuleUpdateBody = t.object({
  name: t.optional(t.string()),
  priority: t.optional(t.number()),
  enabled: t.optional(t.boolean()),
  combinator: t.optional(t.string()),
  conditions: t.optional(t.array(condition)),
  segmentKeys: t.optional(t.array(t.string())),
  variantKey: t.optional(t.any()),
  value: t.optional(t.any()),
  hasValue: t.optional(t.boolean()),
  ...tenant,
  ...actor,
})

export const SegmentBody = t.object({
  key: t.string().min(1),
  name: t.optional(t.string()),
  description: t.optional(t.string()),
  combinator: t.optional(t.string()),
  rules: t.optional(t.array(condition)),
  ...tenant,
  ...actor,
})

export const SegmentUpdateBody = t.object({
  name: t.optional(t.string()),
  description: t.optional(t.string()),
  combinator: t.optional(t.string()),
  rules: t.optional(t.array(condition)),
  ...tenant,
  ...actor,
})

export const RolloutBody = t.object({
  flagKey: t.string().min(1),
  percentage: t.number(),
  steps: t.optional(t.array(t.object({
    percentage: t.number(),
    at: t.optional(t.string()),
    afterSeconds: t.optional(t.number()),
  }))),
  salt: t.optional(t.string()),
  variantKey: t.optional(t.any()),
  segmentKey: t.optional(t.any()),
  enabled: t.optional(t.boolean()),
  status: t.optional(t.string()),
  ...tenant,
  ...actor,
})

export const KillSwitchBody = t.object({
  flagKey: t.string().min(1),
  scope: t.optional(t.string()),
  scopeId: t.optional(t.any()),
  reason: t.optional(t.string()),
  ...tenant,
  ...actor,
})

export const KillSwitchDeactivateBody = t.object({
  killSwitchId: t.optional(t.string()),
  flagKey: t.optional(t.string()),
  scope: t.optional(t.string()),
  scopeId: t.optional(t.any()),
  ...tenant,
  ...actor,
})

export const ExperimentBody = t.object({
  key: t.string().min(1),
  name: t.optional(t.string()),
  hypothesis: t.optional(t.string()),
  flagKey: t.string().min(1),
  variants: t.array(t.object({
    key: t.string().min(1),
    weight: t.number(),
    description: t.optional(t.string()),
  })),
  metrics: t.optional(t.array(t.object({
    key: t.string().min(1),
    name: t.optional(t.string()),
    isPrimary: t.optional(t.boolean()),
  }))),
  guardrails: t.optional(t.array(t.object({
    metric: t.optional(t.string()),
    minConversionRate: t.optional(t.number()),
    maxDropPercent: t.optional(t.number()),
  }))),
  ...tenant,
  ...actor,
})

export const ExperimentMetricsBody = t.object({
  events: t.array(t.object({
    variantKey: t.string().min(1),
    metric: t.optional(t.string()),
    value: t.optional(t.number()),
    subjectId: t.optional(t.string()),
    subjectKey: t.optional(t.string()),
    at: t.optional(t.string()),
  })),
  ...tenant,
  ...actor,
})

export const DecideBody = t.object({
  winningVariant: t.string().min(1),
  rationale: t.optional(t.string()),
  promote: t.optional(t.boolean()),
  ...tenant,
  ...actor,
})

export const StopExperimentBody = t.object({
  reason: t.optional(t.string()),
  ...tenant,
  ...actor,
})

export const EvaluateBody = t.object({
  flagKey: t.string().min(1),
  userId: t.optional(t.string()),
  organizationId: t.optional(t.string()),
  subjectId: t.optional(t.string()),
  attributes: t.optional(t.any()),
  ...tenant,
  ...actor,
})

export const EvaluateManyBody = t.object({
  flagKeys: t.array(t.string().min(1)),
  userId: t.optional(t.string()),
  organizationId: t.optional(t.string()),
  subjectId: t.optional(t.string()),
  attributes: t.optional(t.any()),
  ...tenant,
  ...actor,
})

export const FlagOutput = t.object({
  id: t.string(),
  key: t.string(),
  name: t.optional(t.string()),
  type: t.string(),
  status: t.string(),
  owner: t.string(),
  defaultValue: t.any(),
  fallbackValue: t.any(),
  variantKeys: t.array(t.string()),
  version: t.number(),
  tenantId: t.optional(t.any()),
  createdAt: t.string(),
  updatedAt: t.string(),
})

export const RuleOutput = t.object({
  id: t.string(),
  flagKey: t.string(),
  priority: t.number(),
  enabled: t.boolean(),
  combinator: t.string(),
  conditions: t.array(t.any()),
  segmentKeys: t.array(t.string()),
  variantKey: t.optional(t.any()),
  createdAt: t.string(),
  updatedAt: t.string(),
})

export const SegmentOutput = t.object({
  id: t.string(),
  key: t.string(),
  name: t.optional(t.string()),
  combinator: t.string(),
  rules: t.array(t.any()),
  version: t.number(),
  createdAt: t.string(),
  updatedAt: t.string(),
})

export const RolloutOutput = t.object({
  id: t.string(),
  flagKey: t.string(),
  percentage: t.number(),
  steps: t.array(t.any()),
  salt: t.string(),
  status: t.string(),
  enabled: t.boolean(),
  createdAt: t.string(),
  updatedAt: t.string(),
})

export const KillSwitchOutput = t.object({
  id: t.string(),
  flagKey: t.string(),
  scope: t.string(),
  scopeId: t.optional(t.any()),
  active: t.boolean(),
  reason: t.optional(t.any()),
  createdAt: t.string(),
  updatedAt: t.string(),
})

export const ExperimentOutput = t.object({
  id: t.string(),
  key: t.string(),
  flagKey: t.string(),
  status: t.string(),
  variants: t.array(t.any()),
  version: t.number(),
  decision: t.optional(t.any()),
  createdAt: t.string(),
  updatedAt: t.string(),
})

export const EvaluationOutput = t.object({
  flagKey: t.string(),
  variantKey: t.string(),
  value: t.any(),
  enabled: t.boolean(),
  reason: t.string(),
  flagVersion: t.number(),
  anonymous: t.boolean(),
  cached: t.boolean(),
  anomaly: t.boolean(),
  subjectKey: t.string(),
})

export const HealthOutput = t.object({
  status: t.string(),
  adapter: t.string(),
  adapterVersion: t.string(),
  mode: t.string(),
  capabilities: t.array(t.string()),
  contractVersion: t.string(),
  migrations: t.any(),
  counts: t.any(),
  cache: t.any(),
  checks: t.array(t.any()),
})

export interface FlagsHttpContract {
  method: "GET" | "POST" | "PATCH" | "DELETE"
  path: string
  scopes: readonly string[]
  capability?: string
  body?: unknown
  output?: unknown
}

export const FLAGS_HTTP_CONTRACTS = {
  health: {method: "GET", path: "/flags/health", scopes: ["flags:read"], output: HealthOutput},
  listFlags: {method: "GET", path: "/flags", scopes: ["flags:read"], capability: "targeting", output: t.array(FlagOutput)},
  getFlag: {method: "GET", path: "/flags/:key", scopes: ["flags:read"], capability: "targeting", output: FlagOutput},
  createFlag: {method: "POST", path: "/flags", scopes: ["flags:write"], capability: "targeting", body: FlagBody, output: FlagOutput},
  updateFlag: {method: "POST", path: "/flags/:key", scopes: ["flags:write"], capability: "targeting", body: FlagUpdateBody, output: FlagOutput},
  deleteFlag: {method: "DELETE", path: "/flags/:key", scopes: ["flags:write"], capability: "targeting"},
  listRules: {method: "GET", path: "/flags/rules", scopes: ["flags:read"], capability: "targeting", output: t.array(RuleOutput)},
  createRule: {method: "POST", path: "/flags/rules", scopes: ["flags:write"], capability: "targeting", body: RuleBody, output: RuleOutput},
  updateRule: {method: "POST", path: "/flags/rules/:id", scopes: ["flags:write"], capability: "targeting", body: RuleUpdateBody, output: RuleOutput},
  deleteRule: {method: "DELETE", path: "/flags/rules/:id", scopes: ["flags:write"], capability: "targeting"},
  listSegments: {method: "GET", path: "/flags/segments", scopes: ["flags:read"], capability: "targeting", output: t.array(SegmentOutput)},
  createSegment: {method: "POST", path: "/flags/segments", scopes: ["flags:write"], capability: "targeting", body: SegmentBody, output: SegmentOutput},
  updateSegment: {method: "POST", path: "/flags/segments/:id", scopes: ["flags:write"], capability: "targeting", body: SegmentUpdateBody, output: SegmentOutput},
  deleteSegment: {method: "DELETE", path: "/flags/segments/:id", scopes: ["flags:write"], capability: "targeting"},
  listRollouts: {method: "GET", path: "/flags/rollouts", scopes: ["flags:read"], capability: "rollout", output: t.array(RolloutOutput)},
  setRollout: {method: "POST", path: "/flags/rollouts", scopes: ["flags:write"], capability: "rollout", body: RolloutBody, output: RolloutOutput},
  advanceRollout: {method: "POST", path: "/flags/rollouts/:id/advance", scopes: ["flags:write"], capability: "rollout", output: t.any()},
  listKillSwitches: {method: "GET", path: "/flags/kill-switches", scopes: ["flags:read"], capability: "kill-switch", output: t.array(KillSwitchOutput)},
  activateKillSwitch: {method: "POST", path: "/flags/kill-switches/activate", scopes: ["flags:write"], capability: "kill-switch", body: KillSwitchBody, output: KillSwitchOutput},
  deactivateKillSwitch: {method: "POST", path: "/flags/kill-switches/deactivate", scopes: ["flags:write"], capability: "kill-switch", body: KillSwitchDeactivateBody, output: KillSwitchOutput},
  listExperiments: {method: "GET", path: "/flags/experiments", scopes: ["flags:read"], capability: "experiments", output: t.array(ExperimentOutput)},
  createExperiment: {method: "POST", path: "/flags/experiments", scopes: ["flags:experiment"], capability: "experiments", body: ExperimentBody, output: ExperimentOutput},
  startExperiment: {method: "POST", path: "/flags/experiments/:id/start", scopes: ["flags:experiment"], capability: "experiments", output: ExperimentOutput},
  stopExperiment: {method: "POST", path: "/flags/experiments/:id/stop", scopes: ["flags:experiment"], capability: "experiments", body: StopExperimentBody, output: ExperimentOutput},
  recordMetrics: {method: "POST", path: "/flags/experiments/:id/metrics", scopes: ["flags:experiment"], capability: "experiments", body: ExperimentMetricsBody, output: t.any()},
  experimentResults: {method: "GET", path: "/flags/experiments/:id/results", scopes: ["flags:read"], capability: "experiments", output: t.any()},
  decideExperiment: {method: "POST", path: "/flags/experiments/:id/decide", scopes: ["flags:experiment"], capability: "experiments", body: DecideBody, output: ExperimentOutput},
  listAssignments: {method: "GET", path: "/flags/assignments", scopes: ["flags:read"], capability: "ab-testing", output: t.array(t.any())},
  listExposures: {method: "GET", path: "/flags/exposures", scopes: ["flags:read"], capability: "ab-testing", output: t.array(t.any())},
  listAudit: {method: "GET", path: "/flags/audit", scopes: ["flags:read"], output: t.array(t.any())},
  evaluate: {method: "POST", path: "/flags/evaluate", scopes: ["flags:evaluate"], body: EvaluateBody, output: EvaluationOutput},
  evaluateMany: {method: "POST", path: "/flags/evaluate-many", scopes: ["flags:evaluate"], body: EvaluateManyBody, output: t.array(EvaluationOutput)},
} as const satisfies Record<string, FlagsHttpContract>
