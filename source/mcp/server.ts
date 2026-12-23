import "reflect-metadata"
import {Hookable, McpArg, McpServer, McpTool} from "raiton/framework"
import {FlagsRuntime} from "../kernel.ts"
import type {EvaluationContext, ExperimentVariant, FlagsOperationContext, Guardrail, KillSwitchScope, MetricEvent} from "../types.ts"

function kernel() {
  return FlagsRuntime.require()
}

function ctxOf(actorId?: string | null, tenantId?: string | null, correlationId?: string | null): FlagsOperationContext {
  return {actorId: actorId ?? "mcp", tenantId: tenantId ?? null, correlationId: correlationId ?? null}
}

/**
 * MCP surface of @raiton/flags. Tools declare scopes, annotations and rate
 * limiting; every action delegates to the same kernel services as REST,
 * GraphQL, CQRS and the CLI.
 */
@Hookable()
@McpServer({
  name: "flags",
  version: "0.1.0-beta.2",
  path: "/__raiton/mcp/flags",
  description: "Feature flags : évaluation, ciblage, rollout, kill switch, A/B testing et expérimentation.",
  exposeDestructive: false,
  rateLimitPerMinute: 120,
})
export class FlagsMcpServer {
  @McpTool({
    name: "flags.evaluate",
    description: "Évalue un flag pour un contexte utilisateur, organisation ou tenant.",
    scopes: ["flags:evaluate"],
    annotations: {readOnlyHint: true, destructiveHint: false, idempotentHint: true},
  })
  async evaluate(
    @McpArg("flagKey", "Clé du flag") flagKey: string,
    @McpArg({name: "userId", description: "Utilisateur", required: false}) userId?: string,
    @McpArg({name: "organizationId", description: "Organisation", required: false}) organizationId?: string,
    @McpArg({name: "subjectId", description: "Sujet", required: false}) subjectId?: string,
    @McpArg({name: "attributes", description: "Attributs de ciblage", required: false}) attributes?: Record<string, unknown>,
    @McpArg({name: "tenantId", description: "Tenant", required: false}) tenantId?: string,
    @McpArg({name: "actorId", description: "Acteur", required: false}) actorId?: string,
    @McpArg({name: "correlationId", description: "Corrélation", required: false}) correlationId?: string,
  ) {
    const context: EvaluationContext = {
      userId,
      organizationId,
      subjectId,
      attributes,
      tenantId: tenantId ?? null,
      actorId: actorId ?? "mcp",
      correlationId: correlationId ?? null,
    }
    return kernel().evaluation.evaluate(flagKey, context, ctxOf(actorId, tenantId, correlationId))
  }

  @McpTool({
    name: "flags.toggle",
    description: "Active, désactive (kill switch) ou fait évoluer le rollout d'un flag.",
    scopes: ["flags:write"],
    annotations: {readOnlyHint: false, destructiveHint: true, idempotentHint: false},
  })
  async toggle(
    @McpArg("flagKey", "Clé du flag") flagKey: string,
    @McpArg({name: "action", description: "activate, deactivate, rollout, status", required: false}) action?: string,
    @McpArg({name: "scope", description: "global, tenant, user, organization, segment", required: false}) scope?: string,
    @McpArg({name: "scopeId", description: "Identifiant du périmètre", required: false}) scopeId?: string,
    @McpArg({name: "percentage", description: "Pourcentage de rollout", required: false}) percentage?: number,
    @McpArg({name: "enabled", description: "Activer ou désactiver", required: false}) enabled?: boolean,
    @McpArg({name: "reason", description: "Raison de l'opération", required: false}) reason?: string,
    @McpArg({name: "tenantId", description: "Tenant", required: false}) tenantId?: string,
    @McpArg({name: "actorId", description: "Acteur", required: false}) actorId?: string,
    @McpArg({name: "correlationId", description: "Corrélation", required: false}) correlationId?: string,
  ) {
    const context = ctxOf(actorId, tenantId, correlationId)
    const normalized = (action ?? "").toLowerCase()
    if (normalized === "rollout" || (normalized === "" && percentage !== undefined)) {
      return kernel().rollouts.set({
        flagKey,
        percentage: percentage === undefined ? 0 : Number(percentage),
        tenantId: tenantId ?? null,
      }, context)
    }
    if (normalized === "status") {
      return kernel().flags.get(flagKey, context)
    }
    if (normalized === "deactivate" || normalized === "restore" || normalized === "unkill") {
      return kernel().killSwitches.deactivate({
        flagKey,
        scope: (scope ?? "global") as KillSwitchScope,
        scopeId: scopeId ?? null,
        tenantId: tenantId ?? null,
      }, context)
    }
    if (normalized === "activate" || normalized === "kill" || normalized === "disable"
      || (normalized === "" && enabled === false)) {
      return kernel().killSwitches.activate({
        flagKey,
        scope: (scope ?? "global") as KillSwitchScope,
        scopeId: scopeId ?? null,
        reason,
        tenantId: tenantId ?? null,
      }, context)
    }
    if (normalized === "" && enabled === true) {
      return kernel().killSwitches.deactivate({
        flagKey,
        scope: (scope ?? "global") as KillSwitchScope,
        scopeId: scopeId ?? null,
        tenantId: tenantId ?? null,
      }, context)
    }
    return kernel().flags.update(flagKey, {status: enabled === false ? "archived" : "active"}, context)
  }

  @McpTool({
    name: "flags.experiment",
    description: "Crée, démarre, arrête, suit ou décide une expérimentation A/B.",
    scopes: ["flags:experiment"],
    annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: false},
  })
  async experiment(
    @McpArg({name: "action", description: "create, start, stop, results, metrics, decide, list", required: false}) action?: string,
    @McpArg({name: "id", description: "Expérimentation (id ou clé)", required: false}) id?: string,
    @McpArg({name: "key", description: "Clé de l'expérimentation", required: false}) key?: string,
    @McpArg({name: "flagKey", description: "Flag support", required: false}) flagKey?: string,
    @McpArg({name: "hypothesis", description: "Hypothèse", required: false}) hypothesis?: string,
    @McpArg({name: "variants", description: "Variantes [{key, weight}]", required: false}) variants?: ExperimentVariant[],
    @McpArg({name: "guardrails", description: "Garde-fous", required: false}) guardrails?: Guardrail[],
    @McpArg({name: "events", description: "Événements métriques", required: false}) events?: MetricEvent[],
    @McpArg({name: "reason", description: "Raison d'arrêt", required: false}) reason?: string,
    @McpArg({name: "winningVariant", description: "Variante gagnante", required: false}) winningVariant?: string,
    @McpArg({name: "rationale", description: "Justification", required: false}) rationale?: string,
    @McpArg({name: "promote", description: "Promouvoir en rollout", required: false}) promote?: boolean,
    @McpArg({name: "tenantId", description: "Tenant", required: false}) tenantId?: string,
    @McpArg({name: "actorId", description: "Acteur", required: false}) actorId?: string,
    @McpArg({name: "correlationId", description: "Corrélation", required: false}) correlationId?: string,
  ) {
    const context = ctxOf(actorId, tenantId, correlationId)
    const operation = (action ?? (id ? "results" : "list")).toLowerCase()
    if (operation === "create") {
      return kernel().experiments.create({
        key: String(key ?? ""),
        flagKey: String(flagKey ?? ""),
        hypothesis,
        variants: variants ?? [],
        guardrails,
        tenantId: tenantId ?? null,
      }, context)
    }
    if (operation === "start") {
      return kernel().experiments.start(String(id ?? key ?? ""), context)
    }
    if (operation === "stop") {
      return kernel().experiments.stop(String(id ?? key ?? ""), reason ?? "manual", context)
    }
    if (operation === "metrics") {
      return kernel().experiments.recordMetrics(String(id ?? key ?? ""), events ?? [], context)
    }
    if (operation === "decide") {
      return kernel().experiments.decide(String(id ?? key ?? ""), {
        winningVariant: String(winningVariant ?? ""),
        rationale,
        promote,
        actorId: actorId ?? "mcp",
      }, context)
    }
    if (operation === "results") {
      return kernel().experiments.results(String(id ?? key ?? ""), context)
    }
    return kernel().experiments.list(context, {
      ...(flagKey ? {flagKey} : {}),
      ...(reason ? {status: reason} : {}),
    })
  }
}

export const FLAGS_MCP_TOOLS = [
  {name: "flags.evaluate", scope: "flags:evaluate", scopes: ["flags:evaluate"]},
  {name: "flags.toggle", scope: "flags:write", scopes: ["flags:write"]},
  {name: "flags.experiment", scope: "flags:experiment", scopes: ["flags:experiment"]},
] as const
