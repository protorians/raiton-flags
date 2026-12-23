import {Authenticate, CurrentUser, Public, Scopes} from "raiton/auth"
import {Body, Controllable, Delete, Get, HealthCheck, Hookable, Param, Post, Req} from "raiton/framework"
import {Input, Output, t} from "raiton/contracts"
import type {AuthPrincipal} from "raiton/types"
import {FlagsRuntime} from "../kernel.ts"
import {flagsHealth} from "../plugin.ts"
import {isFlagsError, FLAGS_ERRORS, FlagsError} from "../errors.ts"
import type {FlagsOperationContext} from "../types.ts"
import {
  DecideBody,
  EvaluateBody,
  EvaluateManyBody,
  ExperimentBody,
  ExperimentMetricsBody,
  ExperimentOutput,
  FlagBody,
  FlagOutput,
  FlagUpdateBody,
  HealthOutput,
  KillSwitchBody,
  KillSwitchDeactivateBody,
  KillSwitchOutput,
  RolloutBody,
  RolloutOutput,
  RuleBody,
  RuleOutput,
  RuleUpdateBody,
  SegmentBody,
  SegmentOutput,
  SegmentUpdateBody,
  StopExperimentBody,
  EvaluationOutput,
} from "../http/contracts.ts"

function flags() {
  return FlagsRuntime.require()
}

export async function run<T>(work: () => Promise<T> | T): Promise<T | Record<string, unknown>> {
  try {
    return await work()
  } catch (error) {
    if (isFlagsError(error)) {
      return {
        error: true,
        code: error.code,
        status: error.status,
        statusCode: error.status,
        message: error.message,
        ...(error.details ? {details: error.details} : {}),
        docsUrl: error.docsUrl,
      }
    }
    throw error
  }
}

function header(req: any, name: string): string | undefined {
  const headers = req?.headers
  if (!headers) return undefined
  if (typeof headers.get === "function") return headers.get(name) ?? undefined
  return headers[name] ?? headers[name.toLowerCase()] ?? undefined
}

export function requestContext(req: any, principal: AuthPrincipal | null = null): FlagsOperationContext {
  const tenantHeader = header(req, "x-tenant-id")
  const principalTenant = (principal?.attributes as any)?.tenantId ?? null
  return {
    actorId: principal?.id ?? null,
    tenantId: tenantHeader ?? principalTenant ?? null,
    correlationId: req?.state?.requestId ?? header(req, "x-correlation-id") ?? null,
  }
}

export function unauthorized(): never {
  throw Object.assign(
    new FlagsError(FLAGS_ERRORS.PERMISSION_DENIED, {reason: "unauthenticated"}),
    {status: 401},
  )
}

function principalOrFail(principal: AuthPrincipal | null): AuthPrincipal {
  if (!principal) unauthorized()
  return principal!
}

@Hookable()
@Controllable("/flags")
export class FlagsController {
  @Get("/health")
  @Public()
  @HealthCheck({summary: "Santé de @raiton/flags"})
  @Output(HealthOutput)
  health() {
    return run(() => flagsHealth())
  }

  // -------------------------------------------------------------------------
  // Flags
  // -------------------------------------------------------------------------

  @Post("/")
  @Authenticate("jwt")
  @Scopes("flags:write")
  @Input(FlagBody)
  @Output(FlagOutput)
  createFlag(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => flags().flags.create(body, requestContext(req, principal)))
  }

  @Get("/")
  @Authenticate("jwt")
  @Scopes("flags:read")
  @Output(t.array(FlagOutput))
  listFlags(@CurrentUser() principal: AuthPrincipal | null, @Req() req: any) {
    principalOrFail(principal)
    const q = req?.query ?? {}
    return run(() => flags().flags.list(requestContext(req, principal), {
      ...(q.status ? {status: q.status} : {}),
      ...(q.type ? {type: q.type} : {}),
      ...(q.search ? {search: q.search} : {}),
    }))
  }

  @Get("/:key")
  @Authenticate("jwt")
  @Scopes("flags:read")
  @Output(FlagOutput)
  getFlag(@CurrentUser() principal: AuthPrincipal | null, @Param("key") key: string, @Req() req: any) {
    principalOrFail(principal)
    return run(() => flags().flags.get(key, requestContext(req, principal)))
  }

  @Post("/:key")
  @Authenticate("jwt")
  @Scopes("flags:write")
  @Input(FlagUpdateBody)
  @Output(FlagOutput)
  updateFlag(
    @CurrentUser() principal: AuthPrincipal | null,
    @Param("key") key: string,
    @Body() body: any,
    @Req() req: any,
  ) {
    principalOrFail(principal)
    return run(() => flags().flags.update(key, body, requestContext(req, principal)))
  }

  @Delete("/:key")
  @Authenticate("jwt")
  @Scopes("flags:write")
  @Output(t.any())
  deleteFlag(@CurrentUser() principal: AuthPrincipal | null, @Param("key") key: string, @Req() req: any) {
    principalOrFail(principal)
    return run(() => flags().flags.delete(key, requestContext(req, principal)))
  }

  // -------------------------------------------------------------------------
  // Targeting rules and segments
  // -------------------------------------------------------------------------

  @Post("/rules")
  @Authenticate("jwt")
  @Scopes("flags:write")
  @Input(RuleBody)
  @Output(RuleOutput)
  createRule(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => flags().targeting.createRule(body, requestContext(req, principal)))
  }

  @Get("/rules")
  @Authenticate("jwt")
  @Scopes("flags:read")
  @Output(t.array(RuleOutput))
  listRules(@CurrentUser() principal: AuthPrincipal | null, @Req() req: any) {
    principalOrFail(principal)
    const q = req?.query ?? {}
    return run(() => flags().targeting.listRules(String(q.flagKey ?? ""), requestContext(req, principal)))
  }

  @Post("/rules/:id")
  @Authenticate("jwt")
  @Scopes("flags:write")
  @Input(RuleUpdateBody)
  @Output(RuleOutput)
  updateRule(
    @CurrentUser() principal: AuthPrincipal | null,
    @Param("id") id: string,
    @Body() body: any,
    @Req() req: any,
  ) {
    principalOrFail(principal)
    return run(() => flags().targeting.updateRule(id, body, requestContext(req, principal)))
  }

  @Delete("/rules/:id")
  @Authenticate("jwt")
  @Scopes("flags:write")
  @Output(t.any())
  deleteRule(@CurrentUser() principal: AuthPrincipal | null, @Param("id") id: string, @Req() req: any) {
    principalOrFail(principal)
    return run(() => flags().targeting.deleteRule(id, requestContext(req, principal)))
  }

  @Post("/segments")
  @Authenticate("jwt")
  @Scopes("flags:write")
  @Input(SegmentBody)
  @Output(SegmentOutput)
  createSegment(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => flags().targeting.createSegment(body, requestContext(req, principal)))
  }

  @Get("/segments")
  @Authenticate("jwt")
  @Scopes("flags:read")
  @Output(t.array(SegmentOutput))
  listSegments(@CurrentUser() principal: AuthPrincipal | null, @Req() req: any) {
    principalOrFail(principal)
    return run(() => flags().targeting.listSegments(requestContext(req, principal)))
  }

  @Post("/segments/:id")
  @Authenticate("jwt")
  @Scopes("flags:write")
  @Input(SegmentUpdateBody)
  @Output(SegmentOutput)
  updateSegment(
    @CurrentUser() principal: AuthPrincipal | null,
    @Param("id") id: string,
    @Body() body: any,
    @Req() req: any,
  ) {
    principalOrFail(principal)
    return run(() => flags().targeting.updateSegment(id, body, requestContext(req, principal)))
  }

  @Delete("/segments/:id")
  @Authenticate("jwt")
  @Scopes("flags:write")
  @Output(t.any())
  deleteSegment(@CurrentUser() principal: AuthPrincipal | null, @Param("id") id: string, @Req() req: any) {
    principalOrFail(principal)
    return run(() => flags().targeting.deleteSegment(id, requestContext(req, principal)))
  }

  // -------------------------------------------------------------------------
  // Rollouts
  // -------------------------------------------------------------------------

  @Post("/rollouts")
  @Authenticate("jwt")
  @Scopes("flags:write")
  @Input(RolloutBody)
  @Output(RolloutOutput)
  setRollout(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => flags().rollouts.set(body, requestContext(req, principal)))
  }

  @Get("/rollouts")
  @Authenticate("jwt")
  @Scopes("flags:read")
  @Output(t.array(RolloutOutput))
  listRollouts(@CurrentUser() principal: AuthPrincipal | null, @Req() req: any) {
    principalOrFail(principal)
    const q = req?.query ?? {}
    return run(() => flags().rollouts.list(requestContext(req, principal), {
      ...(q.flagKey ? {flagKey: q.flagKey} : {}),
      ...(q.status ? {status: q.status} : {}),
    }))
  }

  @Post("/rollouts/:id/advance")
  @Authenticate("jwt")
  @Scopes("flags:write")
  @Output(t.any())
  advanceRollout(@CurrentUser() principal: AuthPrincipal | null, @Param("id") id: string, @Req() req: any) {
    principalOrFail(principal)
    return run(() => flags().rollouts.advance(id, requestContext(req, principal)))
  }

  // -------------------------------------------------------------------------
  // Kill switches
  // -------------------------------------------------------------------------

  @Post("/kill-switches/activate")
  @Authenticate("jwt")
  @Scopes("flags:write")
  @Input(KillSwitchBody)
  @Output(KillSwitchOutput)
  activateKillSwitch(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => flags().killSwitches.activate(body, requestContext(req, principal)))
  }

  @Post("/kill-switches/deactivate")
  @Authenticate("jwt")
  @Scopes("flags:write")
  @Input(KillSwitchDeactivateBody)
  @Output(KillSwitchOutput)
  deactivateKillSwitch(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => flags().killSwitches.deactivate(
      body.killSwitchId ? body.killSwitchId : body,
      requestContext(req, principal),
    ))
  }

  @Get("/kill-switches")
  @Authenticate("jwt")
  @Scopes("flags:read")
  @Output(t.array(KillSwitchOutput))
  listKillSwitches(@CurrentUser() principal: AuthPrincipal | null, @Req() req: any) {
    principalOrFail(principal)
    const q = req?.query ?? {}
    return run(() => flags().killSwitches.list(requestContext(req, principal), {
      ...(q.flagKey ? {flagKey: q.flagKey} : {}),
      ...(q.scope ? {scope: q.scope} : {}),
      ...(q.active !== undefined ? {active: q.active === true || q.active === "true"} : {}),
    }))
  }

  // -------------------------------------------------------------------------
  // Experiments
  // -------------------------------------------------------------------------

  @Post("/experiments")
  @Authenticate("jwt")
  @Scopes("flags:experiment")
  @Input(ExperimentBody)
  @Output(ExperimentOutput)
  createExperiment(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => flags().experiments.create(body, requestContext(req, principal)))
  }

  @Get("/experiments")
  @Authenticate("jwt")
  @Scopes("flags:read")
  @Output(t.array(ExperimentOutput))
  listExperiments(@CurrentUser() principal: AuthPrincipal | null, @Req() req: any) {
    principalOrFail(principal)
    const q = req?.query ?? {}
    return run(() => flags().experiments.list(requestContext(req, principal), {
      ...(q.status ? {status: q.status} : {}),
      ...(q.flagKey ? {flagKey: q.flagKey} : {}),
    }))
  }

  @Post("/experiments/:id/start")
  @Authenticate("jwt")
  @Scopes("flags:experiment")
  @Output(ExperimentOutput)
  startExperiment(@CurrentUser() principal: AuthPrincipal | null, @Param("id") id: string, @Req() req: any) {
    principalOrFail(principal)
    return run(() => flags().experiments.start(id, requestContext(req, principal)))
  }

  @Post("/experiments/:id/stop")
  @Authenticate("jwt")
  @Scopes("flags:experiment")
  @Input(StopExperimentBody)
  @Output(ExperimentOutput)
  stopExperiment(
    @CurrentUser() principal: AuthPrincipal | null,
    @Param("id") id: string,
    @Body() body: any,
    @Req() req: any,
  ) {
    principalOrFail(principal)
    return run(() => flags().experiments.stop(id, body?.reason ?? "manual", requestContext(req, principal)))
  }

  @Post("/experiments/:id/metrics")
  @Authenticate("jwt")
  @Scopes("flags:experiment")
  @Input(ExperimentMetricsBody)
  @Output(t.any())
  recordMetrics(
    @CurrentUser() principal: AuthPrincipal | null,
    @Param("id") id: string,
    @Body() body: any,
    @Req() req: any,
  ) {
    principalOrFail(principal)
    return run(() => flags().experiments.recordMetrics(id, body.events, requestContext(req, principal)))
  }

  @Get("/experiments/:id/results")
  @Authenticate("jwt")
  @Scopes("flags:read")
  @Output(t.any())
  experimentResults(@CurrentUser() principal: AuthPrincipal | null, @Param("id") id: string, @Req() req: any) {
    principalOrFail(principal)
    return run(() => flags().experiments.results(id, requestContext(req, principal)))
  }

  @Post("/experiments/:id/decide")
  @Authenticate("jwt")
  @Scopes("flags:experiment")
  @Input(DecideBody)
  @Output(ExperimentOutput)
  decideExperiment(
    @CurrentUser() principal: AuthPrincipal | null,
    @Param("id") id: string,
    @Body() body: any,
    @Req() req: any,
  ) {
    principalOrFail(principal)
    return run(() => flags().experiments.decide(id, body, requestContext(req, principal)))
  }

  // -------------------------------------------------------------------------
  // Assignments, exposures, audit and evaluation
  // -------------------------------------------------------------------------

  @Get("/assignments")
  @Authenticate("jwt")
  @Scopes("flags:read")
  @Output(t.array(t.any()))
  listAssignments(@CurrentUser() principal: AuthPrincipal | null, @Req() req: any) {
    principalOrFail(principal)
    const q = req?.query ?? {}
    return run(() => flags().experiments.listAssignments(requestContext(req, principal), {
      ...(q.experimentId ? {experimentId: q.experimentId} : {}),
      ...(q.experimentKey ? {experimentKey: q.experimentKey} : {}),
      ...(q.flagKey ? {flagKey: q.flagKey} : {}),
      ...(q.limit ? {limit: Number(q.limit)} : {}),
    }))
  }

  @Get("/exposures")
  @Authenticate("jwt")
  @Scopes("flags:read")
  @Output(t.array(t.any()))
  listExposures(@CurrentUser() principal: AuthPrincipal | null, @Req() req: any) {
    principalOrFail(principal)
    const q = req?.query ?? {}
    return run(() => flags().experiments.listExposures(requestContext(req, principal), {
      ...(q.experimentId ? {experimentId: q.experimentId} : {}),
      ...(q.experimentKey ? {experimentKey: q.experimentKey} : {}),
      ...(q.flagKey ? {flagKey: q.flagKey} : {}),
      ...(q.subjectKey ? {subjectKey: q.subjectKey} : {}),
      ...(q.limit ? {limit: Number(q.limit)} : {}),
    }))
  }

  @Get("/audit")
  @Authenticate("jwt")
  @Scopes("flags:read")
  @Output(t.array(t.any()))
  listAudit(@CurrentUser() principal: AuthPrincipal | null, @Req() req: any) {
    principalOrFail(principal)
    const q = req?.query ?? {}
    return run(() => flags().audit.list(requestContext(req, principal), {
      ...(q.action ? {action: q.action} : {}),
      ...(q.resource ? {resource: q.resource} : {}),
      ...(q.limit ? {limit: Number(q.limit)} : {}),
    }))
  }

  @Post("/evaluate")
  @Authenticate("jwt")
  @Scopes("flags:evaluate")
  @Input(EvaluateBody)
  @Output(EvaluationOutput)
  evaluate(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    const ctx = requestContext(req, principal)
    return run(() => flags().evaluation.evaluate(
      body.flagKey,
      {
        userId: body.userId,
        organizationId: body.organizationId,
        subjectId: body.subjectId,
        tenantId: body.tenantId ?? ctx.tenantId,
        attributes: body.attributes,
        actorId: body.actorId ?? ctx.actorId,
        correlationId: body.correlationId ?? ctx.correlationId,
      },
      ctx,
    ))
  }

  @Post("/evaluate-many")
  @Authenticate("jwt")
  @Scopes("flags:evaluate")
  @Input(EvaluateManyBody)
  @Output(t.array(EvaluationOutput))
  evaluateMany(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    const ctx = requestContext(req, principal)
    return run(() => flags().evaluation.evaluateMany({
      flagKeys: body.flagKeys,
      context: {
        userId: body.userId,
        organizationId: body.organizationId,
        subjectId: body.subjectId,
        tenantId: body.tenantId ?? ctx.tenantId,
        attributes: body.attributes,
        actorId: body.actorId ?? ctx.actorId,
        correlationId: body.correlationId ?? ctx.correlationId,
      },
    }, ctx))
  }
}
