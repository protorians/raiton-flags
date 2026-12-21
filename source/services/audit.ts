import {randomUUID} from "node:crypto"
import type {Audit, FlagsAdapter, FlagsEmitter, FlagsOperationContext} from "../types.ts"
import type {FlagsHookRegistry} from "./hooks.ts"

export interface AuditInput {
  action: string
  resource: string
  resourceId?: string | null
  outcome?: Audit["outcome"]
  detail?: Record<string, unknown>
  context?: FlagsOperationContext
  tenantId?: string | null
}

/** Append-only audit trail used by CQRS, HTTP, MCP, GraphQL and the CLI. */
export class FlagsAuditService {
  constructor(
    private readonly adapter: FlagsAdapter,
    private readonly now: () => number,
    private readonly hooks?: FlagsHookRegistry,
    private readonly emit?: FlagsEmitter,
  ) {}

  async record(input: AuditInput): Promise<Audit> {
    const timestamp = new Date(this.now()).toISOString()
    const entry = await this.adapter.collections.audits.create({
      id: randomUUID(),
      tenantId: input.tenantId ?? input.context?.tenantId ?? null,
      action: input.action,
      resource: input.resource,
      resourceId: input.resourceId ?? null,
      actorId: input.context?.actorId ?? null,
      correlationId: input.context?.correlationId ?? null,
      outcome: input.outcome ?? "success",
      detail: input.detail,
      createdAt: timestamp,
      updatedAt: timestamp,
    })
    if (this.emit) {
      await this.emit("AuditRecorded", {
        auditId: entry.id,
        action: entry.action,
        resource: entry.resource,
        resourceId: entry.resourceId ?? null,
        outcome: entry.outcome,
        actorId: entry.actorId ?? null,
      }, {
        tenantId: entry.tenantId ?? null,
        actorId: entry.actorId ?? null,
        correlationId: entry.correlationId ?? null,
      })
    }
    if (this.hooks) {
      await this.hooks.evidence({
        resourceType: entry.resource,
        resourceId: entry.resourceId ?? entry.id,
        action: entry.action,
        decision: entry.outcome,
        actorId: entry.actorId ?? null,
        tenantId: entry.tenantId ?? null,
        correlationId: entry.correlationId ?? null,
        metadata: entry.detail,
      })
    }
    return entry
  }

  async list(
    context: FlagsOperationContext,
    filter: {action?: string; resource?: string; limit?: number} = {},
  ): Promise<Audit[]> {
    const tenantId = context.tenantId ?? null
    const items = (await this.adapter.collections.audits.findMany({tenantId})).filter(entry => {
      if (filter.action && entry.action !== filter.action) return false
      if (filter.resource && entry.resource !== filter.resource) return false
      return true
    })
    items.sort((left, right) => left.createdAt.localeCompare(right.createdAt))
    return filter.limit && filter.limit > 0 ? items.slice(-filter.limit) : items
  }
}
