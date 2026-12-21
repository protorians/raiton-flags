import {defineTool} from "raiton/framework"
import {FlagsRuntime} from "../kernel.ts"
import type {EvaluationContext, ExperimentVariant, FlagsOperationContext, Guardrail, KillSwitchScope, MetricEvent} from "../types.ts"

function kernel() {
  return FlagsRuntime.require()
}

function contextOf(input: Record<string, unknown>): FlagsOperationContext {
  return {
    actorId: (input.actorId as string | undefined) ?? "agent",
    tenantId: (input.tenantId as string | undefined) ?? null,
    correlationId: (input.correlationId as string | undefined) ?? null,
  }
}

/**
 * Agent tools exposed when @raiton/agents or @raiton/ai is active. They are
 * thin adapters over the same kernel services as REST/CLI and never delegate
 * a flag decision to a model.
 */
export const flagsEvaluateTool = defineTool({
  name: "flags.evaluate",
  description: "Évalue un flag pour un contexte et retourne variante, valeur et raison.",
  scopes: ["flags:evaluate"],
  inputSchema: {
    type: "object",
    required: ["flagKey"],
    properties: {
      flagKey: {type: "string"},
      userId: {type: "string"},
      organizationId: {type: "string"},
      subjectId: {type: "string"},
      attributes: {type: "object"},
      tenantId: {type: "string"},
      actorId: {type: "string"},
      correlationId: {type: "string"},
    },
  },
  async execute(input) {
    const context: EvaluationContext = {
      userId: input.userId as string | undefined,
      organizationId: input.organizationId as string | undefined,
      subjectId: input.subjectId as string | undefined,
      attributes: input.attributes as Record<string, unknown> | undefined,
      tenantId: (input.tenantId as string | undefined) ?? null,
      actorId: (input.actorId as string | undefined) ?? "agent",
      correlationId: (input.correlationId as string | undefined) ?? null,
    }
    return kernel().evaluation.evaluate(String(input.flagKey), context, contextOf(input))
  },
})

export const flagsToggleTool = defineTool({
  name: "flags.toggle",
  description: "Active, désactive ou fait évoluer le rollout d'un flag.",
  scopes: ["flags:write"],
  destructive: true,
  inputSchema: {
    type: "object",
    required: ["flagKey", "action"],
    properties: {
      flagKey: {type: "string"},
      action: {type: "string", enum: ["activate", "deactivate", "rollout", "status"]},
      scope: {type: "string"},
      scopeId: {type: "string"},
      percentage: {type: "number"},
      reason: {type: "string"},
      tenantId: {type: "string"},
    },
  },
  async execute(input) {
    const context = contextOf(input)
    const action = String(input.action ?? "").toLowerCase()
    const flagKey = String(input.flagKey)
    const tenantId = (input.tenantId as string | undefined) ?? null
    if (action === "rollout") {
      return kernel().rollouts.set({
        flagKey,
        percentage: Number(input.percentage ?? 0),
        tenantId,
      }, context)
    }
    if (action === "status") {
      return kernel().flags.get(flagKey, context)
    }
    if (action === "deactivate") {
      return kernel().killSwitches.deactivate({
        flagKey,
        scope: ((input.scope as string | undefined) ?? "global") as KillSwitchScope,
        scopeId: (input.scopeId as string | undefined) ?? null,
        tenantId,
      }, context)
    }
    return kernel().killSwitches.activate({
      flagKey,
      scope: ((input.scope as string | undefined) ?? "global") as KillSwitchScope,
      scopeId: (input.scopeId as string | undefined) ?? null,
      reason: input.reason as string | undefined,
      tenantId,
    }, context)
  },
})

export const flagsExperimentTool = defineTool({
  name: "flags.experiment",
  description: "Crée, démarre, arrête, suit ou décide une expérimentation A/B.",
  scopes: ["flags:experiment"],
  destructive: false,
  inputSchema: {
    type: "object",
    required: ["action"],
    properties: {
      action: {type: "string", enum: ["create", "start", "stop", "results", "metrics", "decide", "list"]},
      id: {type: "string"},
      key: {type: "string"},
      flagKey: {type: "string"},
      hypothesis: {type: "string"},
      variants: {type: "array", items: {type: "object"}},
      guardrails: {type: "array", items: {type: "object"}},
      events: {type: "array", items: {type: "object"}},
      reason: {type: "string"},
      winningVariant: {type: "string"},
      rationale: {type: "string"},
      promote: {type: "boolean"},
      tenantId: {type: "string"},
    },
  },
  async execute(input) {
    const context = contextOf(input)
    const action = String(input.action).toLowerCase()
    const target = String(input.id ?? input.key ?? "")
    if (action === "create") {
      return kernel().experiments.create({
        key: String(input.key ?? ""),
        flagKey: String(input.flagKey ?? ""),
        hypothesis: input.hypothesis as string | undefined,
        variants: (input.variants as ExperimentVariant[] | undefined) ?? [],
        guardrails: input.guardrails as Guardrail[] | undefined,
        tenantId: (input.tenantId as string | undefined) ?? null,
      }, context)
    }
    if (action === "start") return kernel().experiments.start(target, context)
    if (action === "stop") return kernel().experiments.stop(target, (input.reason as string | undefined) ?? "manual", context)
    if (action === "metrics") return kernel().experiments.recordMetrics(target, (input.events as MetricEvent[] | undefined) ?? [], context)
    if (action === "decide") {
      return kernel().experiments.decide(target, {
        winningVariant: String(input.winningVariant ?? ""),
        rationale: input.rationale as string | undefined,
        promote: input.promote as boolean | undefined,
        actorId: "agent",
      }, context)
    }
    if (action === "results") return kernel().experiments.results(target, context)
    return kernel().experiments.list(context, input.flagKey ? {flagKey: String(input.flagKey)} : {})
  },
})

export const FLAGS_AGENT_TOOLS = [
  flagsEvaluateTool,
  flagsToggleTool,
  flagsExperimentTool,
] as const
