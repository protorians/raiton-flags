# Changelog

All notable changes to `@raiton/flags` are documented here.

## 0.1.0-beta.2 — 2026-12-23

### Added

- Decorated mountable artifacts (controllers, CQRS handlers, GraphQL resolvers, MCP servers, schedulers and queue processors) with `@Hookable()` so host applications can observe them with `@HookFor` hooks, plus `tests/hookable.test.ts`.

### Changed

- Raised the Raiton target framework range to `6.23.2-beta.51` across the manifest, configuration and documentation.
- Aligned bilingual documentation with English as the default version.

## 0.1.0-beta.1

### Added

- Full feature flags foundation: capabilities (`foundation`, `targeting`, `rollout`, `kill-switch`, `ab-testing`, `experiments`) with fail-closed dependencies, normalized codes/aliases and config validation.
- Typed flags (boolean, string, number, json), variants, safe defaults/fallbacks, versioning, audit trail and lifecycle events.
- Targeting rules with priority and operators (`eq`, `neq`, `in`, `not_in`, `contains`, `starts_with`, `ends_with`, `gt`, `gte`, `lt`, `lte`, `exists`, `not_exists`, safe `regex`), segments with versioning and membership.
- Deterministic progressive rollout with stable bucketing, monotonic inclusion, staged schedule using an injectable clock and segment-scoped rollouts.
- Global and scoped kill switches (tenant, user, organization, segment) overriding targeting and rollout.
- A/B testing with weighted allocation, deterministic persisted assignments, recorded exposures and analytics export hook.
- Experiments with metrics ingestion, conversion rates, Wilson confidence intervals, lift, guardrails with auto-stop/variant pulling, and signed decision records promoting winners to rollouts.
- Bounded TTL evaluation cache with invalidation and safe fallback with anomaly events when the adapter is unavailable.
- Multi-tenant isolation, quotas, secret validation, optional vault/compliance/analytics/agents hooks and event payload sanitization.
- ORM-agnostic `FlagsAdapter` contract with collections/transaction, `MemoryFlagsAdapter` and fail-closed `validateFlagsAdapter`.
- Schema-first CQRS contracts/handlers, REST controller and HTTP contracts, optional GraphQL resolver, MCP tools (`flags.evaluate`, `flags.toggle`, `flags.experiment`), agent tools, Studio resources and job descriptors.
- `FlagsPlugin` (Artifact Bridge) and `flagsHealth()` diagnostic with remediations.
- Multi-dialect SQL and ORM skeleton generator (`raiton flags generate`), standalone CLI and `main.console.ts` integration.
- Bilingual documentation (`README.md` / `README.fr.md`, `docs/errors.md` / `docs/errors.fr.md`), `AGENTS.md` and `llms.txt`.
- Comprehensive deterministic tests covering configuration, evaluation, rollout, kill switch, experiments, cache, multi-tenancy, surfaces, plugin, CLI, persistence and package invariants.

## 0.0.1

### Added

- Initialisation of the `@raiton/flags` package and repository.
