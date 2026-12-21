/**
 * Canonical persistence model of @raiton/flags.
 *
 * The core never imports an ORM. Generated adapters map these entities to the
 * host project's database through the FlagsAdapter contract.
 */

export type ColumnType = "uuid" | "text" | "integer" | "real" | "json" | "timestamp" | "boolean"

export interface ColumnDefinition {
  name: string
  type: ColumnType
  nullable?: boolean
  primary?: boolean
  indexed?: boolean
  unique?: boolean
}

export interface EntityDefinition {
  entity: string
  table: string
  description: string
  columns: ColumnDefinition[]
  indexes?: string[][]
}

const base: ColumnDefinition[] = [
  {name: "id", type: "uuid", primary: true},
  {name: "created_at", type: "timestamp"},
  {name: "updated_at", type: "timestamp"},
]

const tenant: ColumnDefinition = {name: "tenant_id", type: "text", nullable: true, indexed: true}

export const CANONICAL_ENTITIES: EntityDefinition[] = [
  {
    entity: "Flag",
    table: "flags",
    description: "Flag typé, valeur par défaut, repli sûr, propriétaire, statut et version.",
    columns: [
      ...base,
      {name: "key", type: "text", indexed: true},
      {name: "name", type: "text", nullable: true},
      {name: "description", type: "text", nullable: true},
      {name: "type", type: "text"},
      {name: "status", type: "text", indexed: true},
      {name: "owner", type: "text"},
      {name: "default_value", type: "json"},
      {name: "fallback_value", type: "json"},
      {name: "variant_keys", type: "json"},
      {name: "default_variant_key", type: "text", nullable: true},
      {name: "version", type: "integer"},
      {name: "created_by", type: "text", nullable: true},
      {name: "updated_by", type: "text", nullable: true},
      {name: "metadata", type: "json", nullable: true},
      {name: "signature", type: "text", nullable: true},
      tenant,
    ],
    indexes: [["key", "tenant_id"]],
  },
  {
    entity: "Variant",
    table: "variants",
    description: "Variante d'un flag, valeur typée, poids et activation.",
    columns: [
      ...base,
      {name: "flag_key", type: "text", indexed: true},
      {name: "key", type: "text", indexed: true},
      {name: "name", type: "text", nullable: true},
      {name: "description", type: "text", nullable: true},
      {name: "value", type: "json"},
      {name: "weight", type: "real", nullable: true},
      {name: "enabled", type: "boolean", indexed: true},
      tenant,
    ],
    indexes: [["flag_key", "key", "tenant_id"]],
  },
  {
    entity: "TargetingRule",
    table: "targeting_rules",
    description: "Règle de ciblage priorisée, conditions, segments et issue.",
    columns: [
      ...base,
      {name: "flag_key", type: "text", indexed: true},
      {name: "name", type: "text", nullable: true},
      {name: "priority", type: "integer", indexed: true},
      {name: "enabled", type: "boolean"},
      {name: "combinator", type: "text"},
      {name: "conditions", type: "json"},
      {name: "segment_keys", type: "json"},
      {name: "variant_key", type: "text", nullable: true},
      {name: "value", type: "json", nullable: true},
      {name: "has_value", type: "boolean"},
      tenant,
    ],
    indexes: [["flag_key", "priority", "tenant_id"]],
  },
  {
    entity: "Segment",
    table: "segments",
    description: "Segment réutilisable, règles, combinatoire et version.",
    columns: [
      ...base,
      {name: "key", type: "text", indexed: true},
      {name: "name", type: "text", nullable: true},
      {name: "description", type: "text", nullable: true},
      {name: "combinator", type: "text"},
      {name: "rules", type: "json"},
      {name: "version", type: "integer"},
      tenant,
    ],
    indexes: [["key", "tenant_id"]],
  },
  {
    entity: "Rollout",
    table: "rollouts",
    description: "Rollout progressif, paliers planifiés, sel de hashage et périmètre.",
    columns: [
      ...base,
      {name: "flag_key", type: "text", indexed: true},
      {name: "segment_key", type: "text", nullable: true, indexed: true},
      {name: "enabled", type: "boolean"},
      {name: "status", type: "text", indexed: true},
      {name: "percentage", type: "real"},
      {name: "steps", type: "json"},
      {name: "current_step", type: "integer"},
      {name: "salt", type: "text"},
      {name: "variant_key", type: "text", nullable: true},
      {name: "started_at", type: "timestamp", nullable: true},
      tenant,
    ],
    indexes: [["flag_key", "segment_key", "tenant_id"]],
  },
  {
    entity: "KillSwitch",
    table: "kill_switches",
    description: "Kill switch global ou par périmètre avec audit d'activation.",
    columns: [
      ...base,
      {name: "flag_key", type: "text", indexed: true},
      {name: "scope", type: "text", indexed: true},
      {name: "scope_id", type: "text", nullable: true, indexed: true},
      {name: "active", type: "boolean", indexed: true},
      {name: "reason", type: "text", nullable: true},
      {name: "activated_by", type: "text", nullable: true},
      {name: "activated_at", type: "timestamp", nullable: true},
      {name: "deactivated_at", type: "timestamp", nullable: true},
      tenant,
    ],
    indexes: [["flag_key", "scope", "tenant_id"]],
  },
  {
    entity: "Experiment",
    table: "experiments",
    description: "Expérimentation A/B : variantes, allocation, métriques, garde-fous et décision.",
    columns: [
      ...base,
      {name: "key", type: "text", indexed: true},
      {name: "name", type: "text", nullable: true},
      {name: "hypothesis", type: "text", nullable: true},
      {name: "flag_key", type: "text", indexed: true},
      {name: "status", type: "text", indexed: true},
      {name: "variants", type: "json"},
      {name: "metrics", type: "json"},
      {name: "guardrails", type: "json"},
      {name: "metric_events", type: "json"},
      {name: "pulled_variants", type: "json"},
      {name: "version", type: "integer"},
      {name: "started_at", type: "timestamp", nullable: true},
      {name: "stopped_at", type: "timestamp", nullable: true},
      {name: "stopped_reason", type: "text", nullable: true},
      {name: "decision", type: "json", nullable: true},
      tenant,
    ],
    indexes: [["key", "tenant_id"], ["flag_key", "status"]],
  },
  {
    entity: "Assignment",
    table: "assignments",
    description: "Affectation déterministe et persistée d'un sujet à une variante.",
    columns: [
      ...base,
      {name: "experiment_id", type: "uuid", indexed: true},
      {name: "experiment_key", type: "text", indexed: true},
      {name: "flag_key", type: "text", indexed: true},
      {name: "subject_key", type: "text", indexed: true},
      {name: "subject_id", type: "text", nullable: true},
      {name: "variant_key", type: "text"},
      {name: "version", type: "integer"},
      {name: "assigned_at", type: "timestamp"},
      {name: "context", type: "json", nullable: true},
      tenant,
    ],
    indexes: [["experiment_id", "subject_key"], ["tenant_id", "flag_key"]],
  },
  {
    entity: "Exposure",
    table: "exposures",
    description: "Exposition observée : flag, variante, sujet, contexte, raison et version.",
    columns: [
      ...base,
      {name: "experiment_id", type: "uuid", nullable: true, indexed: true},
      {name: "experiment_key", type: "text", nullable: true},
      {name: "flag_key", type: "text", indexed: true},
      {name: "variant_key", type: "text"},
      {name: "subject_key", type: "text", indexed: true},
      {name: "subject_id", type: "text", nullable: true},
      {name: "context", type: "json"},
      {name: "reason", type: "text"},
      {name: "flag_version", type: "integer"},
      {name: "value", type: "json"},
      {name: "anonymous", type: "boolean"},
      tenant,
    ],
    indexes: [["flag_key", "variant_key"], ["experiment_id", "variant_key"], ["tenant_id", "created_at"]],
  },
  {
    entity: "Audit",
    table: "audit",
    description: "Journal append-only des actions sensibles du module.",
    columns: [
      ...base,
      {name: "action", type: "text", indexed: true},
      {name: "resource", type: "text"},
      {name: "resource_id", type: "text", nullable: true, indexed: true},
      {name: "actor_id", type: "text", nullable: true, indexed: true},
      {name: "correlation_id", type: "text", nullable: true},
      {name: "outcome", type: "text"},
      {name: "detail", type: "json", nullable: true},
      tenant,
    ],
  },
]
