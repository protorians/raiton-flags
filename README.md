# @raiton/flags — Feature flags

**English** | [Français](./README.fr.md)

> Targeting, rollout, kill switch, A/B testing and experimentation.

**Family** : Application Services & DX  
**Target framework** : Raiton `6.22.0-beta.48`

## Role

`@raiton/flags` provides feature flags and experimentation: targeting by user, organization and tenant, progressive rollout, kill switch, A/B testing, variants and exposures. It enables AI and business features to be rolled out progressively, with measurement and immediate rollback.

## Capabilities

| Capability | Description | Depends on |
|---|---|---|
| `targeting` | Rules by user, organization, tenant, attribute and segment. | — |
| `rollout` | Percentage, stages, scheduling and automatic stop. | targeting |
| `kill-switch` | Immediate global or scoped deactivation. | targeting |
| `ab-testing` | Variants, allocation, metrics and significance. | targeting |
| `experiments` | Hypotheses, guardrails, duration, results and decision. | ab-testing |

## Surfaces

- **REST**: routes generated from schema-first contracts.
- **GraphQL**: optional surface delegated to the same handlers and guards.
- **MCP**: `flags.evaluate`, `flags.toggle`, `flags.experiment`.
- **CLI**: `raiton flags init`, `raiton flags flag`, `raiton flags evaluate`, `raiton flags doctor`.
- **Studio**: admin resources generated from contracts.

## Dependencies

- **`@raiton/auth`**: users, organizations, tenants and attributes.
- **`@raiton/analytics`**: exposures, metrics and cohorts.
- **`@raiton/compliance`**: consent and minimization.
- **`@raiton/studio`**: flag and experiment administration.
- **`@raiton/ai`**: progressive rollout of AI features.

## "Raiton Bolt 2026" standard

- [x] Toggleable capabilities and validated configuration.
- [x] Adapter contract + in-memory + ORM generation.
- [x] Schema-first contracts → REST, OpenAPI, client, MCP, structured outputs.
- [x] CQRS, events, queues, outbox and idempotency.
- [x] CLI, diagnostics, migrations and Studio resources.
- [x] Vault, compliance and AI hooks.
- [x] FR/EN documentation, tests and contract snapshots.

## Getting started with SpecKit

> The `.specify/` scaffold and `.agents/skills/` skills are shared from `raiton-auth`. Copy these folders into the module (or run SpecKit from the module repository) before running the commands.

```bash
# From the module directory
$speckit-clarify specs/001-flags-foundation/spec.md
$speckit-plan specs/001-flags-foundation/spec.md
$speckit-tasks specs/001-flags-foundation/spec.md
```
