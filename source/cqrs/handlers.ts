import {CommandHandler, QueryHandler} from "raiton/cqrs"
import {Hookable} from "raiton/framework"
import {FlagsRuntime} from "../kernel.ts"
import type {
  DecideInput,
  ExperimentInput,
  FlagInput,
  FlagType,
  FlagUpdateInput,
  FlagsOperationContext,
  Guardrail,
  KillSwitchInput,
  KillSwitchScope,
  MetricEvent,
  RolloutInput,
  RuleCombinator,
  RuleInput,
  SegmentInput,
} from "../types.ts"
import * as C from "./contracts.ts"

function kernel() {
  return FlagsRuntime.require()
}

function contextOf(payload: Record<string, any>): FlagsOperationContext {
  return {
    actorId: payload.actorId,
    tenantId: payload.tenantId,
    correlationId: payload.correlationId,
  }
}

@Hookable()
@CommandHandler(C.CreateFlagCommand)
export class CreateFlagHandler {
  async handle(message: any) {
    const payload = message.payload
    const input: FlagInput = {
      key: payload.key,
      name: payload.name,
      description: payload.description,
      type: payload.type as FlagType | undefined,
      status: payload.status,
      owner: payload.owner,
      defaultValue: payload.defaultValue,
      fallbackValue: payload.fallbackValue,
      variants: payload.variants,
      defaultVariantKey: payload.defaultVariantKey,
      metadata: payload.metadata,
      tenantId: payload.tenantId,
    }
    return kernel().flags.create(input, contextOf(payload))
  }
}

@Hookable()
@CommandHandler(C.UpdateFlagCommand)
export class UpdateFlagHandler {
  async handle(message: any) {
    const payload = message.payload
    const patch: FlagUpdateInput = {
      ...(payload.name !== undefined ? {name: payload.name} : {}),
      ...(payload.description !== undefined ? {description: payload.description} : {}),
      ...(payload.status !== undefined ? {status: payload.status} : {}),
      ...(payload.owner !== undefined ? {owner: payload.owner} : {}),
      ...(payload.defaultValue !== undefined ? {defaultValue: payload.defaultValue} : {}),
      ...(payload.fallbackValue !== undefined ? {fallbackValue: payload.fallbackValue} : {}),
      ...(payload.variants !== undefined ? {variants: payload.variants} : {}),
      ...(payload.defaultVariantKey !== undefined ? {defaultVariantKey: payload.defaultVariantKey} : {}),
      ...(payload.metadata !== undefined ? {metadata: payload.metadata} : {}),
    }
    return kernel().flags.update(payload.key, patch, contextOf(payload))
  }
}

@Hookable()
@CommandHandler(C.DeleteFlagCommand)
export class DeleteFlagHandler {
  async handle(message: any) {
    return kernel().flags.delete(message.payload.key, contextOf(message.payload))
  }
}

@Hookable()
@QueryHandler(C.ListFlagsQuery)
export class ListFlagsHandler {
  async handle(message: any) {
    const payload = message.payload
    return kernel().flags.list(contextOf(payload), {
      ...(payload.status ? {status: payload.status} : {}),
      ...(payload.type ? {type: payload.type} : {}),
      ...(payload.search ? {search: payload.search} : {}),
    })
  }
}

@Hookable()
@QueryHandler(C.GetFlagQuery)
export class GetFlagHandler {
  async handle(message: any) {
    return kernel().flags.get(message.payload.key, contextOf(message.payload))
  }
}

@Hookable()
@CommandHandler(C.CreateRuleCommand)
export class CreateRuleHandler {
  async handle(message: any) {
    const payload = message.payload
    const input: RuleInput = {
      flagKey: payload.flagKey,
      name: payload.name,
      priority: payload.priority,
      enabled: payload.enabled,
      combinator: payload.combinator as RuleCombinator | undefined,
      conditions: payload.conditions,
      segmentKeys: payload.segmentKeys,
      variantKey: payload.variantKey,
      value: payload.value,
      hasValue: payload.hasValue,
      tenantId: payload.tenantId,
    }
    return kernel().targeting.createRule(input, contextOf(payload))
  }
}

@Hookable()
@CommandHandler(C.UpdateRuleCommand)
export class UpdateRuleHandler {
  async handle(message: any) {
    const payload = message.payload
    const {id, ...rest} = payload
    return kernel().targeting.updateRule(id, rest as Partial<RuleInput>, contextOf(payload))
  }
}

@Hookable()
@CommandHandler(C.DeleteRuleCommand)
export class DeleteRuleHandler {
  async handle(message: any) {
    return kernel().targeting.deleteRule(message.payload.id, contextOf(message.payload))
  }
}

@Hookable()
@QueryHandler(C.ListRulesQuery)
export class ListRulesHandler {
  async handle(message: any) {
    const payload = message.payload
    return kernel().targeting.listRules(payload.flagKey, contextOf(payload), {
      ...(payload.enabled !== undefined ? {enabled: payload.enabled} : {}),
    })
  }
}

@Hookable()
@CommandHandler(C.CreateSegmentCommand)
export class CreateSegmentHandler {
  async handle(message: any) {
    const payload = message.payload
    const input: SegmentInput = {
      key: payload.key,
      name: payload.name,
      description: payload.description,
      combinator: payload.combinator as RuleCombinator | undefined,
      rules: payload.rules,
      tenantId: payload.tenantId,
    }
    return kernel().targeting.createSegment(input, contextOf(payload))
  }
}

@Hookable()
@CommandHandler(C.UpdateSegmentCommand)
export class UpdateSegmentHandler {
  async handle(message: any) {
    const payload = message.payload
    const {id, ...rest} = payload
    return kernel().targeting.updateSegment(id, rest as Partial<SegmentInput>, contextOf(payload))
  }
}

@Hookable()
@CommandHandler(C.DeleteSegmentCommand)
export class DeleteSegmentHandler {
  async handle(message: any) {
    return kernel().targeting.deleteSegment(message.payload.id, contextOf(message.payload))
  }
}

@Hookable()
@QueryHandler(C.ListSegmentsQuery)
export class ListSegmentsHandler {
  async handle(message: any) {
    return kernel().targeting.listSegments(contextOf(message.payload))
  }
}

@Hookable()
@CommandHandler(C.SetRolloutCommand)
export class SetRolloutHandler {
  async handle(message: any) {
    const payload = message.payload
    const input: RolloutInput = {
      flagKey: payload.flagKey,
      percentage: payload.percentage,
      steps: payload.steps,
      salt: payload.salt,
      variantKey: payload.variantKey,
      segmentKey: payload.segmentKey,
      enabled: payload.enabled,
      status: payload.status,
      tenantId: payload.tenantId,
    }
    return kernel().rollouts.set(input, contextOf(payload))
  }
}

@Hookable()
@CommandHandler(C.AdvanceRolloutCommand)
export class AdvanceRolloutHandler {
  async handle(message: any) {
    return kernel().rollouts.advance(message.payload.id, contextOf(message.payload))
  }
}

@Hookable()
@QueryHandler(C.ListRolloutsQuery)
export class ListRolloutsHandler {
  async handle(message: any) {
    const payload = message.payload
    return kernel().rollouts.list(contextOf(payload), {
      ...(payload.flagKey ? {flagKey: payload.flagKey} : {}),
      ...(payload.status ? {status: payload.status} : {}),
    })
  }
}

@Hookable()
@CommandHandler(C.ActivateKillSwitchCommand)
export class ActivateKillSwitchHandler {
  async handle(message: any) {
    const payload = message.payload
    const input: KillSwitchInput = {
      flagKey: payload.flagKey,
      scope: payload.scope as KillSwitchScope | undefined,
      scopeId: payload.scopeId,
      reason: payload.reason,
      tenantId: payload.tenantId,
    }
    return kernel().killSwitches.activate(input, contextOf(payload))
  }
}

@Hookable()
@CommandHandler(C.DeactivateKillSwitchCommand)
export class DeactivateKillSwitchHandler {
  async handle(message: any) {
    const payload = message.payload
    if (payload.killSwitchId) {
      return kernel().killSwitches.deactivate(payload.killSwitchId, contextOf(payload))
    }
    const input: KillSwitchInput = {
      flagKey: payload.flagKey,
      scope: payload.scope as KillSwitchScope | undefined,
      scopeId: payload.scopeId,
      tenantId: payload.tenantId,
    }
    return kernel().killSwitches.deactivate(input, contextOf(payload))
  }
}

@Hookable()
@QueryHandler(C.ListKillSwitchesQuery)
export class ListKillSwitchesHandler {
  async handle(message: any) {
    const payload = message.payload
    return kernel().killSwitches.list(contextOf(payload), {
      ...(payload.flagKey ? {flagKey: payload.flagKey} : {}),
      ...(payload.active !== undefined ? {active: payload.active} : {}),
      ...(payload.scope ? {scope: payload.scope as KillSwitchScope} : {}),
    })
  }
}

@Hookable()
@CommandHandler(C.CreateExperimentCommand)
export class CreateExperimentHandler {
  async handle(message: any) {
    const payload = message.payload
    const input: ExperimentInput = {
      key: payload.key,
      name: payload.name,
      hypothesis: payload.hypothesis,
      flagKey: payload.flagKey,
      variants: payload.variants,
      metrics: payload.metrics,
      guardrails: payload.guardrails as Guardrail[] | undefined,
      tenantId: payload.tenantId,
    }
    return kernel().experiments.create(input, contextOf(payload))
  }
}

@Hookable()
@CommandHandler(C.StartExperimentCommand)
export class StartExperimentHandler {
  async handle(message: any) {
    return kernel().experiments.start(message.payload.id, contextOf(message.payload))
  }
}

@Hookable()
@CommandHandler(C.StopExperimentCommand)
export class StopExperimentHandler {
  async handle(message: any) {
    return kernel().experiments.stop(message.payload.id, message.payload.reason ?? "manual", contextOf(message.payload))
  }
}

@Hookable()
@CommandHandler(C.RecordExperimentMetricsCommand)
export class RecordExperimentMetricsHandler {
  async handle(message: any) {
    return kernel().experiments.recordMetrics(
      message.payload.id,
      message.payload.events as MetricEvent[],
      contextOf(message.payload),
    )
  }
}

@Hookable()
@QueryHandler(C.ExperimentResultsQuery)
export class ExperimentResultsHandler {
  async handle(message: any) {
    return kernel().experiments.results(message.payload.id, contextOf(message.payload))
  }
}

@Hookable()
@CommandHandler(C.DecideExperimentCommand)
export class DecideExperimentHandler {
  async handle(message: any) {
    const payload = message.payload
    const input: DecideInput = {
      winningVariant: payload.winningVariant,
      rationale: payload.rationale,
      promote: payload.promote,
      actorId: payload.actorId,
    }
    return kernel().experiments.decide(payload.id, input, contextOf(payload))
  }
}

@Hookable()
@QueryHandler(C.ListExperimentsQuery)
export class ListExperimentsHandler {
  async handle(message: any) {
    const payload = message.payload
    return kernel().experiments.list(contextOf(payload), {
      ...(payload.status ? {status: payload.status} : {}),
      ...(payload.flagKey ? {flagKey: payload.flagKey} : {}),
    })
  }
}

@Hookable()
@QueryHandler(C.GetExperimentQuery)
export class GetExperimentHandler {
  async handle(message: any) {
    return kernel().experiments.get(message.payload.id, contextOf(message.payload))
  }
}

@Hookable()
@QueryHandler(C.ListAssignmentsQuery)
export class ListAssignmentsHandler {
  async handle(message: any) {
    const payload = message.payload
    return kernel().experiments.listAssignments(contextOf(payload), {
      ...(payload.experimentId ? {experimentId: payload.experimentId} : {}),
      ...(payload.experimentKey ? {experimentKey: payload.experimentKey} : {}),
      ...(payload.flagKey ? {flagKey: payload.flagKey} : {}),
      ...(payload.limit ? {limit: payload.limit} : {}),
    })
  }
}

@Hookable()
@QueryHandler(C.ListExposuresQuery)
export class ListExposuresHandler {
  async handle(message: any) {
    const payload = message.payload
    return kernel().experiments.listExposures(contextOf(payload), {
      ...(payload.experimentId ? {experimentId: payload.experimentId} : {}),
      ...(payload.experimentKey ? {experimentKey: payload.experimentKey} : {}),
      ...(payload.flagKey ? {flagKey: payload.flagKey} : {}),
      ...(payload.subjectKey ? {subjectKey: payload.subjectKey} : {}),
      ...(payload.limit ? {limit: payload.limit} : {}),
    })
  }
}

@Hookable()
@QueryHandler(C.ListAuditQuery)
export class ListAuditHandler {
  async handle(message: any) {
    const payload = message.payload
    return kernel().audit.list(contextOf(payload), {
      ...(payload.action ? {action: payload.action} : {}),
      ...(payload.resource ? {resource: payload.resource} : {}),
      ...(payload.limit ? {limit: payload.limit} : {}),
    })
  }
}

@Hookable()
@QueryHandler(C.EvaluateFlagQuery)
export class EvaluateFlagHandler {
  async handle(message: any) {
    const payload = message.payload
    return kernel().evaluation.evaluate(
      payload.flagKey,
      {
        userId: payload.userId,
        organizationId: payload.organizationId,
        subjectId: payload.subjectId,
        tenantId: payload.tenantId,
        attributes: payload.attributes,
        actorId: payload.actorId,
        correlationId: payload.correlationId,
      },
      contextOf(payload),
    )
  }
}

@Hookable()
@QueryHandler(C.EvaluateManyQuery)
export class EvaluateManyHandler {
  async handle(message: any) {
    const payload = message.payload
    return kernel().evaluation.evaluateMany({
      flagKeys: payload.flagKeys,
      context: {
        userId: payload.userId,
        organizationId: payload.organizationId,
        subjectId: payload.subjectId,
        tenantId: payload.tenantId,
        attributes: payload.attributes,
        actorId: payload.actorId,
        correlationId: payload.correlationId,
      },
    }, contextOf(payload))
  }
}

@Hookable()
@QueryHandler(C.FlagsHealthQuery)
export class FlagsHealthHandler {
  async handle(_message: any) {
    return kernel().health()
  }
}
