import {defineCommand, defineQuery, t} from "raiton/contracts"

const ctx = {
  actorId: t.optional(t.string()),
  tenantId: t.optional(t.string()),
  correlationId: t.optional(t.string()),
}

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

export const CreateFlagCommand = defineCommand({
  name: "flags.flag.create",
  version: 1,
  payload: t.object({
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
    ...ctx,
  }),
})

export const UpdateFlagCommand = defineCommand({
  name: "flags.flag.update",
  version: 1,
  payload: t.object({
    key: t.string().min(1),
    name: t.optional(t.string()),
    description: t.optional(t.string()),
    status: t.optional(t.string()),
    owner: t.optional(t.string()),
    defaultValue: t.optional(t.any()),
    fallbackValue: t.optional(t.any()),
    variants: t.optional(t.array(variant)),
    defaultVariantKey: t.optional(t.any()),
    metadata: t.optional(t.any()),
    ...ctx,
  }),
})

export const DeleteFlagCommand = defineCommand({
  name: "flags.flag.delete",
  version: 1,
  payload: t.object({
    key: t.string().min(1),
    ...ctx,
  }),
})

export const ListFlagsQuery = defineQuery({
  name: "flags.flag.list",
  version: 1,
  payload: t.object({
    status: t.optional(t.string()),
    type: t.optional(t.string()),
    search: t.optional(t.string()),
    ...ctx,
  }),
})

export const GetFlagQuery = defineQuery({
  name: "flags.flag.get",
  version: 1,
  payload: t.object({
    key: t.string().min(1),
    ...ctx,
  }),
})

export const CreateRuleCommand = defineCommand({
  name: "flags.rule.create",
  version: 1,
  payload: t.object({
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
    ...ctx,
  }),
})

export const UpdateRuleCommand = defineCommand({
  name: "flags.rule.update",
  version: 1,
  payload: t.object({
    id: t.string().min(1),
    name: t.optional(t.string()),
    priority: t.optional(t.number()),
    enabled: t.optional(t.boolean()),
    combinator: t.optional(t.string()),
    conditions: t.optional(t.array(condition)),
    segmentKeys: t.optional(t.array(t.string())),
    variantKey: t.optional(t.any()),
    value: t.optional(t.any()),
    hasValue: t.optional(t.boolean()),
    ...ctx,
  }),
})

export const DeleteRuleCommand = defineCommand({
  name: "flags.rule.delete",
  version: 1,
  payload: t.object({
    id: t.string().min(1),
    ...ctx,
  }),
})

export const ListRulesQuery = defineQuery({
  name: "flags.rule.list",
  version: 1,
  payload: t.object({
    flagKey: t.string().min(1),
    enabled: t.optional(t.boolean()),
    ...ctx,
  }),
})

export const CreateSegmentCommand = defineCommand({
  name: "flags.segment.create",
  version: 1,
  payload: t.object({
    key: t.string().min(1),
    name: t.optional(t.string()),
    description: t.optional(t.string()),
    combinator: t.optional(t.string()),
    rules: t.optional(t.array(condition)),
    ...ctx,
  }),
})

export const UpdateSegmentCommand = defineCommand({
  name: "flags.segment.update",
  version: 1,
  payload: t.object({
    id: t.string().min(1),
    name: t.optional(t.string()),
    description: t.optional(t.string()),
    combinator: t.optional(t.string()),
    rules: t.optional(t.array(condition)),
    ...ctx,
  }),
})

export const DeleteSegmentCommand = defineCommand({
  name: "flags.segment.delete",
  version: 1,
  payload: t.object({
    id: t.string().min(1),
    ...ctx,
  }),
})

export const ListSegmentsQuery = defineQuery({
  name: "flags.segment.list",
  version: 1,
  payload: t.object({...ctx}),
})

export const SetRolloutCommand = defineCommand({
  name: "flags.rollout.set",
  version: 1,
  payload: t.object({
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
    ...ctx,
  }),
})

export const AdvanceRolloutCommand = defineCommand({
  name: "flags.rollout.advance",
  version: 1,
  payload: t.object({
    id: t.string().min(1),
    ...ctx,
  }),
})

export const ListRolloutsQuery = defineQuery({
  name: "flags.rollout.list",
  version: 1,
  payload: t.object({
    flagKey: t.optional(t.string()),
    status: t.optional(t.string()),
    ...ctx,
  }),
})

export const ActivateKillSwitchCommand = defineCommand({
  name: "flags.kill-switch.activate",
  version: 1,
  payload: t.object({
    flagKey: t.string().min(1),
    scope: t.optional(t.string()),
    scopeId: t.optional(t.any()),
    reason: t.optional(t.string()),
    ...ctx,
  }),
})

export const DeactivateKillSwitchCommand = defineCommand({
  name: "flags.kill-switch.deactivate",
  version: 1,
  payload: t.object({
    killSwitchId: t.optional(t.string()),
    flagKey: t.optional(t.string()),
    scope: t.optional(t.string()),
    scopeId: t.optional(t.any()),
    ...ctx,
  }),
})

export const ListKillSwitchesQuery = defineQuery({
  name: "flags.kill-switch.list",
  version: 1,
  payload: t.object({
    flagKey: t.optional(t.string()),
    active: t.optional(t.boolean()),
    scope: t.optional(t.string()),
    ...ctx,
  }),
})

export const CreateExperimentCommand = defineCommand({
  name: "flags.experiment.create",
  version: 1,
  payload: t.object({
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
    ...ctx,
  }),
})

export const StartExperimentCommand = defineCommand({
  name: "flags.experiment.start",
  version: 1,
  payload: t.object({
    id: t.string().min(1),
    ...ctx,
  }),
})

export const StopExperimentCommand = defineCommand({
  name: "flags.experiment.stop",
  version: 1,
  payload: t.object({
    id: t.string().min(1),
    reason: t.optional(t.string()),
    ...ctx,
  }),
})

export const RecordExperimentMetricsCommand = defineCommand({
  name: "flags.experiment.metrics",
  version: 1,
  payload: t.object({
    id: t.string().min(1),
    events: t.array(t.object({
      variantKey: t.string().min(1),
      metric: t.optional(t.string()),
      value: t.optional(t.number()),
      subjectId: t.optional(t.string()),
      subjectKey: t.optional(t.string()),
      at: t.optional(t.string()),
    })),
    ...ctx,
  }),
})

export const ExperimentResultsQuery = defineQuery({
  name: "flags.experiment.results",
  version: 1,
  payload: t.object({
    id: t.string().min(1),
    ...ctx,
  }),
})

export const DecideExperimentCommand = defineCommand({
  name: "flags.experiment.decide",
  version: 1,
  payload: t.object({
    id: t.string().min(1),
    winningVariant: t.string().min(1),
    rationale: t.optional(t.string()),
    promote: t.optional(t.boolean()),
    ...ctx,
  }),
})

export const ListExperimentsQuery = defineQuery({
  name: "flags.experiment.list",
  version: 1,
  payload: t.object({
    status: t.optional(t.string()),
    flagKey: t.optional(t.string()),
    ...ctx,
  }),
})

export const GetExperimentQuery = defineQuery({
  name: "flags.experiment.get",
  version: 1,
  payload: t.object({
    id: t.string().min(1),
    ...ctx,
  }),
})

export const ListAssignmentsQuery = defineQuery({
  name: "flags.assignment.list",
  version: 1,
  payload: t.object({
    experimentId: t.optional(t.string()),
    experimentKey: t.optional(t.string()),
    flagKey: t.optional(t.string()),
    limit: t.optional(t.number()),
    ...ctx,
  }),
})

export const ListExposuresQuery = defineQuery({
  name: "flags.exposure.list",
  version: 1,
  payload: t.object({
    experimentId: t.optional(t.string()),
    experimentKey: t.optional(t.string()),
    flagKey: t.optional(t.string()),
    subjectKey: t.optional(t.string()),
    limit: t.optional(t.number()),
    ...ctx,
  }),
})

export const ListAuditQuery = defineQuery({
  name: "flags.audit.list",
  version: 1,
  payload: t.object({
    action: t.optional(t.string()),
    resource: t.optional(t.string()),
    limit: t.optional(t.number()),
    ...ctx,
  }),
})

export const EvaluateFlagQuery = defineQuery({
  name: "flags.evaluate",
  version: 1,
  payload: t.object({
    flagKey: t.string().min(1),
    userId: t.optional(t.string()),
    organizationId: t.optional(t.string()),
    subjectId: t.optional(t.string()),
    attributes: t.optional(t.any()),
    ...ctx,
  }),
})

export const EvaluateManyQuery = defineQuery({
  name: "flags.evaluate.many",
  version: 1,
  payload: t.object({
    flagKeys: t.array(t.string().min(1)),
    userId: t.optional(t.string()),
    organizationId: t.optional(t.string()),
    subjectId: t.optional(t.string()),
    attributes: t.optional(t.any()),
    ...ctx,
  }),
})

export const FlagsHealthQuery = defineQuery({
  name: "flags.health",
  version: 1,
  payload: t.object({}),
})
