import {defineEvent, t} from "raiton/contracts"

const envelope = {
  eventId: t.string(),
  occurredAt: t.string(),
  tenantId: t.optional(t.any()),
  actorId: t.optional(t.any()),
  correlationId: t.optional(t.any()),
}

export const FlagsInstallationCompleted = defineEvent({
  name: "flags.installation.completed",
  version: 1,
  payload: t.object({
    ...envelope,
    mode: t.string(),
    capabilities: t.array(t.string()),
    adapter: t.string(),
    contractVersion: t.string(),
  }),
})

export const FlagsStarted = defineEvent({
  name: "flags.started",
  version: 1,
  payload: t.object({
    ...envelope,
    mode: t.string(),
    capabilities: t.array(t.string()),
    adapter: t.string(),
  }),
})

export const FlagCreated = defineEvent({
  name: "flags.flag.created",
  version: 1,
  payload: t.object({
    ...envelope,
    flagId: t.string(),
    key: t.string(),
    type: t.optional(t.string()),
    version: t.number(),
    owner: t.optional(t.string()),
    status: t.optional(t.string()),
  }),
})

export const FlagUpdated = defineEvent({
  name: "flags.flag.updated",
  version: 1,
  payload: t.object({
    ...envelope,
    flagId: t.string(),
    key: t.string(),
    version: t.number(),
    status: t.optional(t.string()),
  }),
})

export const FlagDeleted = defineEvent({
  name: "flags.flag.deleted",
  version: 1,
  payload: t.object({
    ...envelope,
    flagId: t.string(),
    key: t.string(),
    version: t.number(),
  }),
})

export const RuleUpdated = defineEvent({
  name: "flags.rule.updated",
  version: 1,
  payload: t.object({
    ...envelope,
    flagKey: t.string(),
    ruleId: t.string(),
    operation: t.string(),
    priority: t.optional(t.number()),
  }),
})

export const RolloutChanged = defineEvent({
  name: "flags.rollout.changed",
  version: 1,
  payload: t.object({
    ...envelope,
    rolloutId: t.string(),
    flagKey: t.string(),
    percentage: t.number(),
    previousPercentage: t.optional(t.any()),
    status: t.string(),
    operation: t.optional(t.string()),
    segmentKey: t.optional(t.any()),
  }),
})

export const KillSwitchActivated = defineEvent({
  name: "flags.kill-switch.activated",
  version: 1,
  payload: t.object({
    ...envelope,
    killSwitchId: t.string(),
    flagKey: t.string(),
    scope: t.string(),
    scopeId: t.optional(t.any()),
    reason: t.optional(t.any()),
  }),
})

export const KillSwitchDeactivated = defineEvent({
  name: "flags.kill-switch.deactivated",
  version: 1,
  payload: t.object({
    ...envelope,
    killSwitchId: t.string(),
    flagKey: t.string(),
    scope: t.string(),
    scopeId: t.optional(t.any()),
  }),
})

export const AssignmentCreated = defineEvent({
  name: "flags.assignment.created",
  version: 1,
  payload: t.object({
    ...envelope,
    assignmentId: t.string(),
    experimentId: t.string(),
    experimentKey: t.string(),
    flagKey: t.string(),
    variantKey: t.string(),
    version: t.number(),
  }),
})

export const ExposureRecorded = defineEvent({
  name: "flags.exposure.recorded",
  version: 1,
  payload: t.object({
    ...envelope,
    exposureId: t.string(),
    flagKey: t.string(),
    variantKey: t.string(),
    reason: t.string(),
    flagVersion: t.number(),
    experimentId: t.optional(t.any()),
    experimentKey: t.optional(t.any()),
  }),
})

export const ExperimentStarted = defineEvent({
  name: "flags.experiment.started",
  version: 1,
  payload: t.object({
    ...envelope,
    experimentId: t.string(),
    key: t.string(),
    flagKey: t.string(),
    variants: t.array(t.string()),
    version: t.number(),
  }),
})

export const ExperimentStopped = defineEvent({
  name: "flags.experiment.stopped",
  version: 1,
  payload: t.object({
    ...envelope,
    experimentId: t.string(),
    key: t.string(),
    flagKey: t.string(),
    reason: t.string(),
    version: t.number(),
  }),
})

export const DecisionRecorded = defineEvent({
  name: "flags.experiment.decision.recorded",
  version: 1,
  payload: t.object({
    ...envelope,
    experimentId: t.string(),
    key: t.string(),
    flagKey: t.string(),
    winningVariant: t.string(),
    promoted: t.boolean(),
    rolloutId: t.optional(t.any()),
    traceId: t.string(),
    signature: t.optional(t.any()),
  }),
})

export const GuardrailViolated = defineEvent({
  name: "flags.experiment.guardrail.violated",
  version: 1,
  payload: t.object({
    ...envelope,
    experimentId: t.string(),
    experimentKey: t.string(),
    flagKey: t.string(),
    guardrail: t.string(),
    variantKey: t.optional(t.any()),
    detail: t.optional(t.any()),
  }),
})

export const EvaluationFallback = defineEvent({
  name: "flags.evaluation.fallback",
  version: 1,
  payload: t.object({
    ...envelope,
    flagKey: t.string(),
    reason: t.string(),
    cached: t.optional(t.boolean()),
    code: t.optional(t.any()),
    detail: t.optional(t.any()),
  }),
})

export const AuditRecorded = defineEvent({
  name: "flags.audit.recorded",
  version: 1,
  payload: t.object({
    ...envelope,
    auditId: t.string(),
    action: t.string(),
    resource: t.string(),
    resourceId: t.optional(t.any()),
    outcome: t.string(),
    actorId: t.optional(t.any()),
  }),
})

export const FLAGS_EVENTS = {
  FlagsInstallationCompleted,
  FlagsStarted,
  FlagCreated,
  FlagUpdated,
  FlagDeleted,
  RuleUpdated,
  RolloutChanged,
  KillSwitchActivated,
  KillSwitchDeactivated,
  AssignmentCreated,
  ExposureRecorded,
  ExperimentStarted,
  ExperimentStopped,
  DecisionRecorded,
  GuardrailViolated,
  EvaluationFallback,
  AuditRecorded,
} as const
