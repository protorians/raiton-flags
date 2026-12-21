# AGENTS.md — @raiton/flags

## Invariants

- Separate git repository; no workspace/local dependency on another `@raiton/*` package. Optional peers are never imported statically.
- ORM-agnostic core. Persistence goes through `FlagsAdapter.collections` repositories and `transaction()`; never import Prisma/Drizzle/TypeORM/Kysely/Sequelize or a database driver in `source/`.
- `foundation` is always enabled. Capability dependencies are fail-closed: `rollout -> targeting`, `kill-switch -> targeting`, `ab-testing -> targeting`, `experiments -> ab-testing`.
- Disabled capabilities throw `FLAGS_CAPABILITY_DISABLED`. Quotas throw `FLAGS_QUOTA_EXCEEDED` with the reached dimension.
- Multi-tenant mode requires a server-resolved tenant; absent, unknown and foreign tenants never leak record existence or data.
- Evaluation precedence: kill switch → targeting rule/segment → running experiment → rollout → default; invalid rules/missing flags/adapter failures return the safe fallback with `anomaly: true` and emit `EvaluationFallback`.
- Every sensitive mutation is audited (`audit` collection + `AuditRecorded`), and events are sanitized for secret-like keys.
- All surfaces (REST, CQRS, GraphQL, MCP, agents, Studio, CLI) delegate to the same kernel services; no duplicated business rules.
- New adapters must implement every repository method, `collections`, `transaction`, `name`, `version`, `capabilities`; `validateFlagsAdapter` is fail-closed.

## Commands

```bash
cd raiton-flags
bun install
bun run typecheck
bun test tests
```

CLI (standalone `bun source/bin/index.ts` or `bunx raiton-flags`):

```bash
raiton flags init --capabilities targeting,rollout,kill-switch --orm generic --dialect postgres
raiton flags capabilities --json
raiton flags doctor --json
raiton flags flag --action create --key checkout.v2 --type boolean --default-value false --owner payments
raiton flags evaluate --flag checkout.v2 --user user-42 --json
raiton flags rollout --action set --flag checkout.v2 --percentage 10
raiton flags kill --action activate --flag checkout.v2 --yes
raiton flags experiment --action create --key exp-1 --flag checkout.v2 --variants '[{"key":"control","weight":50},{"key":"variant","weight":50}]'
raiton flags generate --orm prisma --dialect postgres --out source/database --dry-run --json
```

## Layout

- `source/types.ts` — capabilities, entities, config, `Repository<T>`, `FlagsAdapter`, health/hooks.
- `source/errors.ts` — stable `FLAGS_*` catalogue and `FlagsError`.
- `source/config.ts` — defaults, capability normalization/dependencies, validation, secrets, config file.
- `source/adapters/memory.ts` — `MemoryRepository<T>`, `MemoryFlagsAdapter`, `validateFlagsAdapter`.
- `source/services/` — flags, targeting, rollout, kill switch, experiments, evaluation, cache, audit, hooks, tenancy.
- `source/events.ts` — `defineEvent` lifecycle events and `FLAGS_EVENTS`.
- `source/kernel.ts` — `FlagsKernel`, `FlagsRuntime`, `createFlagsKernel`, adapter binding, sanitizer, health.
- `source/plugin.ts` — idempotent `@Plugin` and `flagsHealth()`.
- `source/cqrs/`, `source/http/`, `source/controllers/`, `source/mcp/`, `source/agents/`, `source/graphql/`, `source/studio/`, `source/jobs.ts` — surfaces.
- `source/persistence/` — canonical model and multi-dialect SQL/ORM generator.
- `source/cli/`, `source/commands/`, `source/bin/`, `main.console.ts` — CLI.
- `source/artifacts.ts` — Artifact Bridge barrel.
