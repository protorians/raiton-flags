# @raiton/flags — Feature flags and experimentation

**English** | [Français](./README.fr.md)

> Typed feature flags, targeting, progressive rollout, kill switch, A/B testing and experiments for Raiton.

**Family**: Application Services & DX  
**Target framework**: Raiton `>=6.23.2-beta.51 <7.0.0`  
**Current version**: `0.1.0-beta.2`

## Role

`@raiton/flags` evaluates feature flags at runtime with deterministic rules, segments, progressive rollouts, immediate kill switches, weighted A/B assignments and guardrailed experiments. It orchestrates the host Raiton runtime and never reimplements auth, queues, cache, the event bus or a database ORM.

## Capabilities

`foundation` is always enabled. Every other capability is opt-in and fails closed when a dependency is missing.

| Capability | Description | Depends on | Surfaces |
|---|---|---|---|
| `foundation` | Kernel, validated config, adapter contract, bounded cache, plugin, health and CLI. | — | REST health, CLI |
| `targeting` | Typed flags, variants, rules by user/organization/tenant/attribute/segment, segments. | — | REST, MCP, CLI |
| `rollout` | Deterministic percentage, staged schedule, stable bucketing, segment-scoped rollouts. | targeting | REST, CLI |
| `kill-switch` | Immediate global or scoped deactivation (tenant, user, organization, segment). | targeting | REST, MCP, CLI |
| `ab-testing` | Weighted allocation, deterministic persisted assignments and exposures. | targeting | REST, MCP |
| `experiments` | Hypotheses, metrics, guardrails, confidence intervals and decision/promotion. | ab-testing | REST, CLI |

Capability inputs accept canonical names, 3-digit codes (`001`–`006`) and aliases (for example `killswitch`, `ab`, `progressive-rollout`). A disabled capability returns `FLAGS_CAPABILITY_DISABLED`.

## Quick start

```ts
import {
  createFlagsKernel,
  MemoryFlagsAdapter,
  FlagsRuntime,
} from "@raiton/flags"

const kernel = await createFlagsKernel(
  {capabilities: ["targeting", "rollout", "kill-switch"]},
  {adapter: new MemoryFlagsAdapter()},
)
FlagsRuntime.use(kernel)

await kernel.flags.create({
  key: "checkout.v2",
  type: "boolean",
  defaultValue: false,
  fallbackValue: false,
  owner: "payments",
})

await kernel.rollouts.set({flagKey: "checkout.v2", percentage: 10, salt: "cohort"})
const result = await kernel.evaluation.evaluate("checkout.v2", {userId: "user-42"})
// { flagKey: "checkout.v2", variantKey: "default", value: false, reason: "default", ... }
```

## Configuration

Configuration is read from `raiton-flags.config.json` (versioned with `configVersion: 1`) or from the `flags` section of `raiton.config.*`. `bunx raiton-flags init` writes a validated configuration and optional persistence artifacts.

```json
{
  "configVersion": 1,
  "capabilities": ["targeting", "rollout", "kill-switch"],
  "multiTenant": false,
  "cache": {"enabled": true, "ttlSeconds": 60, "maxEntries": 1000},
  "rollout": {"minPercentage": 0, "maxPercentage": 100, "maxSteps": 20, "defaultSalt": "raiton-flags"},
  "quotas": {"maxFlags": 1000, "maxFlagsPerTenant": 500, "maxSegments": 100, "maxExperiments": 200, "maxExposures": 100000},
  "secrets": {"signingKeyEnv": "FLAGS_SIGNING_KEY", "encryptionKeyEnv": "FLAGS_ENCRYPTION_KEY"}
}
```

- Invalid values, unknown capabilities, missing dependencies and malformed regex conditions are refused at startup with `FLAGS_CONFIG_INVALID` / `FLAGS_CAPABILITY_*`.
- When `FlagsPlugin` is enabled (`flags.enabled: true`), missing `FLAGS_SIGNING_KEY` or `FLAGS_ENCRYPTION_KEY` fails closed with `FLAGS_SECRET_MISSING`.
- `multiTenant: true` requires a server-resolved tenant on every operation; absent, unknown and foreign tenants never leak data.
- Adapters are validated fail-closed before the first request; missing operations are named in `FLAGS_ADAPTER_INCOMPLETE`.

## Evaluation precedence

1. **Kill switch** — any matching active global or scoped kill switch returns the safe disabled value (`variantKey: "disabled"`, `reason: "kill-switch"`).
2. **Targeting rules** — enabled rules sorted by ascending `priority`, with conditions combined by `all`/`any` and optional `segmentKeys` / `segment` conditions (`reason: "rule"` or `"segment"`).
3. **Running experiment** — deterministic weighted assignment persisted as an `Assignment` (`reason: "experiment"`).
4. **Rollout** — most specific active rollout (segment, then base) with stable bucket `sha256(flagKey:subjectKey:salt)` in `[0, 100)`. Increasing percentages keep previously included subjects included (`reason: "rollout"`).
5. **Default** — `defaultVariantKey` or `defaultValue` (`reason: "default"`).

Unknown, archived, deleted or foreign flags, invalid persisted rules and adapter failures degrade to the safe fallback (`reason: "fallback-error"`, `anomaly: true`) and emit `EvaluationFallback`. Evaluation results use a bounded LRU/TTL cache invalidated on any flag, rule, rollout, kill switch or experiment change; when the adapter is down the last cached evaluation or the safe default is returned with an anomaly event.

Operators: `eq`, `neq`, `in`, `not_in`, `contains`, `starts_with`, `ends_with`, `gt`, `gte`, `lt`, `lte`, `exists`, `not_exists`, `regex` (compiled with the `u` flag, length-limited and protected against nested-quantifier patterns).

## Experiments

- Allocation weights must be unique and sum to 100.
- Subject assignment is a hash of `experimentKey:subjectKey` over cumulative weights and is persisted in `assignments` with variant, version and UTC date.
- Exposures are persisted for every non-cached evaluation when `ab-testing` is active (and may be exported through the `analytics.exportExposures` hook).
- Results compute per-variant conversion rates, Wilson confidence intervals (configurable confidence level, default 0.95), lift vs control and guardrail evaluation.
- Guardrails (`minConversionRate`, `maxDropPercent`) emit `GuardrailViolated`; with `autoStop` enabled the experiment is stopped and the violating variant is disabled (`pulledVariants`).
- A decision records the winning variant with a trace id, optional vault signature and, when `promote: true`, creates a 100% rollout serving that variant.

## Surfaces

- **CQRS** — schema-first `defineCommand` / `defineQuery` contracts with one handler per action; REST, GraphQL, MCP and CLI delegate to the same services and guards.
- **REST** — `@Controllable("/flags")` controller, public `GET /flags/health`, guarded routes (`@Authenticate("jwt")`, `@Scopes("flags:read" | "flags:evaluate" | "flags:write" | "flags:experiment")`), schema-first `@Input` / `@Output` and structured `run()` errors.
- **MCP** — `flags.evaluate` (`flags:evaluate`), `flags.toggle` (`flags:write`), `flags.experiment` (`flags:experiment`) with audit annotations and rate limiting.
- **Agents** — matching `FLAGS_AGENT_TOOLS` for `@raiton/agents` / `@raiton/ai`.
- **GraphQL** — optional guarded `FlagsGraphQLResolver` delegating to the same services.
- **Studio** — `FLAGS_STUDIO_RESOURCES` generated from the CQRS contracts.
- **CLI** — `raiton flags init|flag|evaluate|rollout|kill|segment|experiment|doctor|capabilities|generate` with readable/`--json` output, exit codes `0`/`1`/`2`, `--dry-run`, `--force` and `--yes` confirmation for destructive/kill operations.

## Hooks and integrations (optional peers, no static imports)

- **Vault** — `vault.sign(value)` signs flag snapshots and experiment decisions; `vault.encrypt(value, input)` encrypts stored exposure context.
- **Compliance** — `compliance.evidence(entry)` receives an audit proof for every sensitive action.
- **Analytics** — `analytics.exportExposures(exposures)` receives persisted exposures; failures never lose the stored exposure.
- **Agents** — `agents.resources()` contributes agent-readable resources.
- **Auth, Studio, AI, Compliance** peers are optional and never imported statically.

## Persistence

The core is ORM-agnostic and imports no ORM or database client. `MemoryFlagsAdapter` provides `collections` repositories (`flags`, `variants`, `rules`, `segments`, `rollouts`, `killSwitches`, `experiments`, `assignments`, `exposures`, `audits`) and a snapshot-backed serialized transaction. `raiton flags generate --orm <orm> --dialect <postgres|mysql|sqlite> --out <dir>` writes multi-dialect SQL, table metadata, an ORM schema skeleton and a `FlagsAdapter` skeleton.

## Health and diagnostics

`flagsHealth()` / `GET /flags/health` reports adapter identity/version, active capabilities, flags, kill switches, rollouts, experiments, bounded cache, pending migrations and counts, with remediation commands for each finding. `raiton flags doctor --json` exposes the same report.

## Tests

```bash
bun install
bun run typecheck
bun test tests
```

Tests use the deterministic memory adapter and injectable clock; no network, database or real secret is required.

## Error catalogue

See [docs/errors.md](./docs/errors.md) (French: [docs/errors.fr.md](./docs/errors.fr.md)).

## Limitations

- The memory adapter is process-local; production deployments must generate and complete an ORM adapter.
- The CLI uses an in-memory adapter per invocation; persisted state requires wiring the generated adapter in a Raiton application.
- GraphQL and peer integrations expose metadata/hooks only; mounting them depends on the host Raiton runtime.
- Human-reviewed server-side promotion of an experiment requires an explicit `decide` call; there is no automatic statistical winner selection.

## License

MIT
