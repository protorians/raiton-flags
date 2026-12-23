import "reflect-metadata"
import {Arg, GqlContext, GqlCurrentUser, Mutation, Query, Resolver} from "raiton/graphql"
import {Authenticate} from "raiton/auth"
import {t} from "raiton/contracts"
import type {AuthPrincipal} from "raiton/types"
import {Hookable} from "raiton/framework"
import {FlagsRuntime} from "../kernel.ts"
import {flagsHealth} from "../plugin.ts"
import {requestContext} from "../controllers/flags.controller.ts"
import type {ExperimentVariant, Guardrail, KillSwitchScope} from "../types.ts"

function flags() {
  return FlagsRuntime.require()
}

function principalId(principal: AuthPrincipal | null): string {
  if (!principal) {
    throw Object.assign(new Error("UNAUTHENTICATED"), {code: "FLAGS_PERMISSION_DENIED", status: 401})
  }
  return principal.id
}

/**
 * Optional GraphQL surface. Every field delegates to the same service and
 * guards as REST, without duplicating tenant resolution or tenant filters.
 */
@Hookable()
@Resolver("FlagsQuery")
@Authenticate("jwt")
export class FlagsGraphQLResolver {
  @Query("flag", {result: t.any()})
  async flag(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("key", t.string()) key: string,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    return flags().flags.get(key, requestContext(context, principal))
  }

  @Query("flags", {result: t.array(t.any())})
  async flags(@GqlCurrentUser() principal: AuthPrincipal | null, @GqlContext() context: any) {
    principalId(principal)
    return flags().flags.list(requestContext(context, principal))
  }

  @Query("segments", {result: t.array(t.any())})
  async segments(@GqlCurrentUser() principal: AuthPrincipal | null, @GqlContext() context: any) {
    principalId(principal)
    return flags().targeting.listSegments(requestContext(context, principal))
  }

  @Query("killSwitches", {result: t.array(t.any())})
  async killSwitches(@GqlCurrentUser() principal: AuthPrincipal | null, @GqlContext() context: any) {
    principalId(principal)
    const operation = requestContext(context, principal)
    return flags().killSwitches.list(operation, {
      ...(context?.query?.flagKey ? {flagKey: String(context.query.flagKey)} : {}),
      ...(context?.query?.active !== undefined ? {active: context.query.active === true || context.query.active === "true"} : {}),
    })
  }

  @Query("experiments", {result: t.array(t.any())})
  async experiments(@GqlCurrentUser() principal: AuthPrincipal | null, @GqlContext() context: any) {
    principalId(principal)
    return flags().experiments.list(requestContext(context, principal))
  }

  @Query("experimentResults", {result: t.any()})
  async experimentResults(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("id", t.string()) id: string,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    return flags().experiments.results(id, requestContext(context, principal))
  }

  @Query("flagsHealth", {result: t.any()})
  async health(@GqlCurrentUser() principal: AuthPrincipal | null) {
    principalId(principal)
    return flagsHealth()
  }

  @Mutation("evaluateFlag", {result: t.any()})
  async evaluateFlag(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("flagKey", t.string()) flagKey: string,
    @Arg("userId", t.optional(t.string())) userId: string | undefined,
    @Arg("organizationId", t.optional(t.string())) organizationId: string | undefined,
    @Arg("attributes", t.optional(t.any())) attributes: Record<string, unknown> | undefined,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    const operation = requestContext(context, principal)
    return flags().evaluation.evaluate(flagKey, {
      userId,
      organizationId,
      attributes,
      tenantId: operation.tenantId ?? null,
      actorId: principal!.id,
      correlationId: operation.correlationId ?? null,
    }, operation)
  }

  @Mutation("setRollout", {result: t.any()})
  async setRollout(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("flagKey", t.string()) flagKey: string,
    @Arg("percentage", t.number()) percentage: number,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    return flags().rollouts.set({flagKey, percentage}, requestContext(context, principal))
  }

  @Mutation("activateKillSwitch", {result: t.any()})
  async activateKillSwitch(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("flagKey", t.string()) flagKey: string,
    @Arg("scope", t.optional(t.string())) scope: string | undefined,
    @Arg("scopeId", t.optional(t.string())) scopeId: string | undefined,
    @Arg("reason", t.optional(t.string())) reason: string | undefined,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    return flags().killSwitches.activate({
      flagKey,
      scope: scope as KillSwitchScope | undefined,
      scopeId,
      reason,
    }, requestContext(context, principal))
  }

  @Mutation("deactivateKillSwitch", {result: t.any()})
  async deactivateKillSwitch(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("killSwitchId", t.string()) killSwitchId: string,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    return flags().killSwitches.deactivate(killSwitchId, requestContext(context, principal))
  }

  @Mutation("createExperiment", {result: t.any()})
  async createExperiment(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("key", t.string()) key: string,
    @Arg("flagKey", t.string()) flagKey: string,
    @Arg("variants", t.any()) variants: ExperimentVariant[],
    @Arg("hypothesis", t.optional(t.string())) hypothesis: string | undefined,
    @Arg("guardrails", t.optional(t.any())) guardrails: Guardrail[] | undefined,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    return flags().experiments.create({
      key,
      flagKey,
      variants,
      hypothesis,
      guardrails,
    }, requestContext(context, principal))
  }

  @Mutation("startExperiment", {result: t.any()})
  async startExperiment(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("id", t.string()) id: string,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    return flags().experiments.start(id, requestContext(context, principal))
  }

  @Mutation("stopExperiment", {result: t.any()})
  async stopExperiment(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("id", t.string()) id: string,
    @Arg("reason", t.optional(t.string())) reason: string | undefined,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    return flags().experiments.stop(id, reason ?? "manual", requestContext(context, principal))
  }

  @Mutation("decideExperiment", {result: t.any()})
  async decideExperiment(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("id", t.string()) id: string,
    @Arg("winningVariant", t.string()) winningVariant: string,
    @Arg("promote", t.optional(t.boolean())) promote: boolean | undefined,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    return flags().experiments.decide(id, {
      winningVariant,
      promote,
      actorId: principal!.id,
    }, requestContext(context, principal))
  }
}
