import {
  ActivateKillSwitchCommand,
  AdvanceRolloutCommand,
  CreateExperimentCommand,
  CreateFlagCommand,
  CreateRuleCommand,
  CreateSegmentCommand,
  DecideExperimentCommand,
  DeactivateKillSwitchCommand,
  DeleteFlagCommand,
  DeleteRuleCommand,
  DeleteSegmentCommand,
  EvaluateFlagQuery,
  EvaluateManyQuery,
  ExperimentResultsQuery,
  FlagsHealthQuery,
  GetExperimentQuery,
  GetFlagQuery,
  ListAssignmentsQuery,
  ListAuditQuery,
  ListExposuresQuery,
  ListExperimentsQuery,
  ListFlagsQuery,
  ListKillSwitchesQuery,
  ListRolloutsQuery,
  ListRulesQuery,
  ListSegmentsQuery,
  RecordExperimentMetricsCommand,
  SetRolloutCommand,
  StartExperimentCommand,
  StopExperimentCommand,
  UpdateFlagCommand,
  UpdateRuleCommand,
  UpdateSegmentCommand,
} from "../cqrs/contracts.ts"

/**
 * Studio resources generated from the public CQRS contracts. Studio consumes
 * this metadata instead of owning a second admin UI or a second source of
 * truth. Every action delegates to the same handler as REST, MCP and CLI.
 */
export interface FlagsStudioResource {
  id: string
  name: string
  label: string
  capability: string
  list?: unknown
  detail?: unknown
  inspect?: unknown
  actions: readonly unknown[]
  sensitive?: boolean
}

export const FLAGS_STUDIO_RESOURCES: readonly FlagsStudioResource[] = [
  {
    id: "flags-flags",
    name: "flags",
    label: "Feature flags",
    capability: "targeting",
    list: ListFlagsQuery,
    detail: GetFlagQuery,
    actions: [CreateFlagCommand, UpdateFlagCommand, DeleteFlagCommand],
  },
  {
    id: "flags-rules",
    name: "flags-rules",
    label: "Règles de ciblage",
    capability: "targeting",
    list: ListRulesQuery,
    actions: [CreateRuleCommand, UpdateRuleCommand, DeleteRuleCommand],
  },
  {
    id: "flags-segments",
    name: "flags-segments",
    label: "Segments",
    capability: "targeting",
    list: ListSegmentsQuery,
    actions: [CreateSegmentCommand, UpdateSegmentCommand, DeleteSegmentCommand],
  },
  {
    id: "flags-rollouts",
    name: "flags-rollouts",
    label: "Rollouts progressifs",
    capability: "rollout",
    list: ListRolloutsQuery,
    actions: [SetRolloutCommand, AdvanceRolloutCommand],
  },
  {
    id: "flags-kill-switches",
    name: "flags-kill-switches",
    label: "Kill switches",
    capability: "kill-switch",
    list: ListKillSwitchesQuery,
    actions: [ActivateKillSwitchCommand, DeactivateKillSwitchCommand],
    sensitive: true,
  },
  {
    id: "flags-experiments",
    name: "flags-experiments",
    label: "Expérimentations",
    capability: "experiments",
    list: ListExperimentsQuery,
    detail: GetExperimentQuery,
    inspect: ExperimentResultsQuery,
    actions: [
      CreateExperimentCommand,
      StartExperimentCommand,
      StopExperimentCommand,
      RecordExperimentMetricsCommand,
      DecideExperimentCommand,
    ],
  },
  {
    id: "flags-assignments",
    name: "flags-assignments",
    label: "Affectations A/B",
    capability: "ab-testing",
    list: ListAssignmentsQuery,
    actions: [],
    sensitive: true,
  },
  {
    id: "flags-exposures",
    name: "flags-exposures",
    label: "Expositions",
    capability: "ab-testing",
    list: ListExposuresQuery,
    actions: [],
    sensitive: true,
  },
  {
    id: "flags-evaluation",
    name: "flags-evaluation",
    label: "Évaluation",
    capability: "foundation",
    actions: [EvaluateFlagQuery, EvaluateManyQuery],
  },
  {
    id: "flags-audit",
    name: "flags-audit",
    label: "Audit",
    capability: "foundation",
    list: ListAuditQuery,
    actions: [],
    sensitive: true,
  },
  {
    id: "flags-health",
    name: "flags-health",
    label: "Diagnostic",
    capability: "foundation",
    actions: [FlagsHealthQuery],
  },
]
