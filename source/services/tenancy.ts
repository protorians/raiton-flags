import type {BaseRecord, CapabilityId, FlagsConfig, FlagsOperationContext} from "../types.ts"
import {FLAGS_ERRORS, FlagsError} from "../errors.ts"

/** Throw FLAGS_CAPABILITY_DISABLED when a capability is not active. */
export function ensureCapability(config: FlagsConfig, capability: CapabilityId): void {
  if (!config.capabilities.includes(capability)) {
    throw new FlagsError(FLAGS_ERRORS.CAPABILITY_DISABLED, {
      capability,
      enabled: config.capabilities,
    })
  }
}

/** Resolve the effective tenant for a write or list operation. */
export function scopeTenant(
  config: FlagsConfig,
  context: FlagsOperationContext,
  requested?: string | null,
): string | null {
  const fromContext = context.tenantId?.trim() || null
  const explicit = requested?.trim() || null
  if (config.multiTenant && !fromContext) {
    throw new FlagsError(FLAGS_ERRORS.TENANT_REQUIRED, {
      hint: "Le mode multi-tenant exige un tenant résolu côté serveur.",
    })
  }
  if (fromContext && explicit && explicit !== fromContext) {
    throw new FlagsError(FLAGS_ERRORS.TENANT_FORBIDDEN, {reason: "tenant-mismatch"})
  }
  if (config.multiTenant) return fromContext
  return fromContext ?? explicit
}

/** Context tenant for evaluation. Multi-tenant mode requires it. */
export function evaluationTenant(config: FlagsConfig, context: {tenantId?: string | null}): string | null {
  const tenant = context.tenantId?.trim() || null
  if (config.multiTenant && !tenant) {
    throw new FlagsError(FLAGS_ERRORS.TENANT_REQUIRED, {
      hint: "Le mode multi-tenant exige un tenant résolu côté serveur.",
    })
  }
  return tenant
}

/** Fail-closed access check for a tenant-owned record. */
export function assertRecordTenant(
  config: FlagsConfig,
  record: Pick<BaseRecord, "tenantId">,
  context: FlagsOperationContext,
): void {
  const fromContext = context.tenantId?.trim() || null
  if (config.multiTenant && !fromContext) {
    throw new FlagsError(FLAGS_ERRORS.TENANT_REQUIRED)
  }
  const recordTenant = record.tenantId ?? null
  if (recordTenant === null) return
  if (!fromContext || recordTenant !== fromContext) {
    throw new FlagsError(FLAGS_ERRORS.TENANT_FORBIDDEN, {reason: "foreign-tenant"})
  }
}

export function eventContextOf(context: FlagsOperationContext, tenantId?: string | null): {
  tenantId?: string | null
  actorId?: string | null
  correlationId?: string | null
} {
  return {
    tenantId: tenantId !== undefined ? tenantId : context.tenantId ?? null,
    actorId: context.actorId ?? null,
    correlationId: context.correlationId ?? null,
  }
}
