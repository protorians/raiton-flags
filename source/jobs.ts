import type {FlagsConfig} from "./types.ts"

export interface FlagsJobDefinition {
  name: string
  queue: string
  description: string
  deduplicationKey: string
  retry: {attempts: number; backoffMs: number}
  dlq: boolean
  timeoutMs: number
  schedule: string | null
}

/**
 * Job descriptors consumed by the host Raiton queue. The module never
 * implements a queue: it declares names, deduplication keys, retry policy,
 * timeout and DLQ semantics; the host applies outbox and retry policy.
 */
export const FLAGS_JOBS: readonly FlagsJobDefinition[] = [
  {
    name: "flags.rollout.advance",
    queue: "flags",
    description: "Avance les paliers de rollout planifiés selon l'horloge injectable.",
    deduplicationKey: "flags:rollout:advance:{tenantId}:{minute}",
    retry: {attempts: 5, backoffMs: 10_000},
    dlq: true,
    timeoutMs: 60_000,
    schedule: "*/5 * * * *",
  },
  {
    name: "flags.experiment.guardrail",
    queue: "flags",
    description: "Évalue les garde-fous des expérimentations actives et retire les variantes compromises.",
    deduplicationKey: "flags:experiment:guardrail:{experimentId}:{period}",
    retry: {attempts: 3, backoffMs: 5_000},
    dlq: true,
    timeoutMs: 60_000,
    schedule: "*/1 * * * *",
  },
  {
    name: "flags.cache.warm",
    queue: "flags",
    description: "Préchauffe les flags actifs dans le cache local borné.",
    deduplicationKey: "flags:cache:warm:{tenantId}:{version}",
    retry: {attempts: 2, backoffMs: 1_000},
    dlq: false,
    timeoutMs: 30_000,
    schedule: null,
  },
  {
    name: "flags.cache.cleanup",
    queue: "flags",
    description: "Purge les entrées expirées du cache local d'évaluation.",
    deduplicationKey: "flags:cache:cleanup:{tenantId}:{hour}",
    retry: {attempts: 2, backoffMs: 5_000},
    dlq: false,
    timeoutMs: 30_000,
    schedule: "0 * * * *",
  },
  {
    name: "flags.exposure.flush",
    queue: "flags",
    description: "Exporte les expositions en attente vers le consommateur @raiton/analytics.",
    deduplicationKey: "flags:exposure:flush:{tenantId}:{window}",
    retry: {attempts: 5, backoffMs: 15_000},
    dlq: true,
    timeoutMs: 120_000,
    schedule: "*/1 * * * *",
  },
]

export interface FlagsJobPlan {
  jobs: FlagsJobDefinition[]
  queues: string[]
  outbox: boolean
}

export function planFlagsJobs(config: FlagsConfig): FlagsJobPlan {
  const enabled = new Set(config.capabilities)
  const jobs = FLAGS_JOBS.filter(job => {
    if (job.name === "flags.rollout.advance") return enabled.has("rollout")
    if (job.name === "flags.experiment.guardrail") return enabled.has("experiments")
    if (job.name === "flags.exposure.flush") return enabled.has("ab-testing")
    return enabled.has("foundation")
  })
  return {
    jobs: jobs.map(job => ({...job, retry: {...job.retry}})),
    queues: [...new Set(jobs.map(job => job.queue))],
    outbox: enabled.has("ab-testing"),
  }
}
