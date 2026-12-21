/**
 * Stable public error catalogue.
 *
 * Codes never vary with the existence of a record or a tenant and are safe to
 * expose to an API client. Messages are French by default.
 */
export interface FlagsErrorDefinition {
  code: string
  status: number
  message: string
  docsUrl?: string
}

const DOCS = "https://github.com/protorians/raiton-flags/blob/main/docs/errors.md"

function define(code: string, status: number, message: string): FlagsErrorDefinition {
  return {code, status, message, docsUrl: `${DOCS}#${code.toLowerCase()}`}
}

export const FLAGS_ERRORS = {
  CONFIG_INVALID: define("FLAGS_CONFIG_INVALID", 500, "La configuration des feature flags est invalide."),
  CONTRACT_INCOMPATIBLE: define("FLAGS_CONTRACT_INCOMPATIBLE", 500, "Le contrat du module est incompatible avec cette version du runtime."),
  CAPABILITY_UNKNOWN: define("FLAGS_CAPABILITY_UNKNOWN", 500, "La capacité demandée est inconnue."),
  CAPABILITY_DEPENDENCY: define("FLAGS_CAPABILITY_DEPENDENCY", 500, "Une dépendance de capacité est manquante."),
  CAPABILITY_DISABLED: define("FLAGS_CAPABILITY_DISABLED", 403, "Cette capacité est désactivée."),
  SECRET_MISSING: define("FLAGS_SECRET_MISSING", 500, "Un secret requis est absent de l'environnement."),
  ADAPTER_MISSING: define("FLAGS_ADAPTER_MISSING", 500, "Aucun adaptateur de persistance n'est configuré."),
  ADAPTER_INCOMPLETE: define("FLAGS_ADAPTER_INCOMPLETE", 500, "L'adaptateur de persistance est incomplet."),
  ADAPTER_UNAVAILABLE: define("FLAGS_ADAPTER_UNAVAILABLE", 503, "L'adaptateur de persistance est indisponible."),
  FLAG_NOT_FOUND: define("FLAGS_FLAG_NOT_FOUND", 404, "Flag introuvable."),
  FLAG_INVALID: define("FLAGS_FLAG_INVALID", 422, "La définition du flag est invalide."),
  FLAG_CONFLICT: define("FLAGS_FLAG_CONFLICT", 409, "Un flag existe déjà pour cette clé et ce tenant."),
  RULE_INVALID: define("FLAGS_RULE_INVALID", 422, "La règle de ciblage est invalide."),
  RULE_NOT_FOUND: define("FLAGS_RULE_NOT_FOUND", 404, "Règle de ciblage introuvable."),
  SEGMENT_NOT_FOUND: define("FLAGS_SEGMENT_NOT_FOUND", 404, "Segment introuvable."),
  SEGMENT_INVALID: define("FLAGS_SEGMENT_INVALID", 422, "La définition du segment est invalide."),
  SEGMENT_CONFLICT: define("FLAGS_SEGMENT_CONFLICT", 409, "Un segment existe déjà pour cette clé et ce tenant."),
  ROLLOUT_NOT_FOUND: define("FLAGS_ROLLOUT_NOT_FOUND", 404, "Rollout introuvable."),
  ROLLOUT_INVALID: define("FLAGS_ROLLOUT_INVALID", 422, "La configuration du rollout est invalide."),
  KILL_SWITCH_NOT_FOUND: define("FLAGS_KILL_SWITCH_NOT_FOUND", 404, "Kill switch introuvable."),
  KILL_SWITCH_INVALID: define("FLAGS_KILL_SWITCH_INVALID", 422, "La configuration du kill switch est invalide."),
  EXPERIMENT_NOT_FOUND: define("FLAGS_EXPERIMENT_NOT_FOUND", 404, "Expérimentation introuvable."),
  EXPERIMENT_INVALID: define("FLAGS_EXPERIMENT_INVALID", 422, "La définition de l'expérimentation est invalide."),
  EXPERIMENT_CONFLICT: define("FLAGS_EXPERIMENT_CONFLICT", 409, "Une expérimentation existe déjà pour cette clé et ce tenant."),
  EXPERIMENT_STATE: define("FLAGS_EXPERIMENT_STATE", 409, "L'état de l'expérimentation ne permet pas cette opération."),
  GUARDRAIL_VIOLATED: define("FLAGS_GUARDRAIL_VIOLATED", 409, "Un garde-fou de l'expérimentation est violé."),
  TENANT_REQUIRED: define("FLAGS_TENANT_REQUIRED", 403, "Un tenant est requis."),
  TENANT_FORBIDDEN: define("FLAGS_TENANT_FORBIDDEN", 403, "Accès refusé."),
  PERMISSION_DENIED: define("FLAGS_PERMISSION_DENIED", 403, "Permission refusée."),
  QUOTA_EXCEEDED: define("FLAGS_QUOTA_EXCEEDED", 429, "Le quota du module de feature flags est dépassé."),
  CONFIRMATION_REQUIRED: define("FLAGS_CONFIRMATION_REQUIRED", 409, "Confirmation requise pour une opération destructive."),
  VALIDATION_FAILED: define("FLAGS_VALIDATION_FAILED", 422, "La requête est invalide."),
  NOT_IMPLEMENTED: define("FLAGS_NOT_IMPLEMENTED", 501, "Cette opération n'est pas encore implémentée."),
} as const

export type FlagsErrorCode = (typeof FLAGS_ERRORS)[keyof typeof FLAGS_ERRORS]["code"]

export interface FlagsErrorDetails {
  [key: string]: unknown
}

export class FlagsError extends Error {
  readonly code: string
  readonly status: number
  readonly details: FlagsErrorDetails
  readonly docsUrl?: string

  constructor(definition: FlagsErrorDefinition, details: FlagsErrorDetails = {}, message?: string) {
    const hint = details.hint && !message ? ` ${String(details.hint)}` : ""
    super(`${message ?? definition.message}${hint}`)
    this.name = "FlagsError"
    this.code = definition.code
    this.status = definition.status
    this.details = details
    this.docsUrl = definition.docsUrl
  }

  toJSON(): Record<string, unknown> {
    return {
      name: this.name,
      error: true,
      code: this.code,
      status: this.status,
      message: this.message,
      details: this.details,
      docsUrl: this.docsUrl,
    }
  }
}

export function isFlagsError(error: unknown): error is FlagsError {
  return error instanceof FlagsError
    || Boolean(error && typeof error === "object" && (error as any).name === "FlagsError" && typeof (error as any).code === "string")
}

export function toFlagsError(error: unknown): FlagsError {
  if (isFlagsError(error)) return error
  const message = error instanceof Error ? error.message : String(error)
  return new FlagsError(FLAGS_ERRORS.CONFIG_INVALID, {message})
}

export function flagsErrorFor(code: string): FlagsErrorDefinition {
  return Object.values(FLAGS_ERRORS).find(error => error.code === code) ?? FLAGS_ERRORS.NOT_IMPLEMENTED
}
