# Error catalogue — @raiton/flags

**English** | [Français](./errors.fr.md)

Every public error is a `FlagsError` with a stable `code`, a coherent HTTP `status`, a French message by default, structured `details` and a link to this catalogue. `FlagsError.toJSON()` returns `{error, code, status, message, details, docsUrl}`.

| Code | HTTP | Summary |
|---|---|---|
| `FLAGS_CONFIG_INVALID` | 500 | Invalid module configuration (bounds, type, preset, file parse). |
| `FLAGS_CONTRACT_INCOMPATIBLE` | 500 | `configVersion` or contract incompatible with this runtime. |
| `FLAGS_CAPABILITY_UNKNOWN` | 500 | Capability name, code or alias unknown. |
| `FLAGS_CAPABILITY_DEPENDENCY` | 500 | A capability dependency is missing. |
| `FLAGS_CAPABILITY_DISABLED` | 403 | Capability is not enabled in the configuration. |
| `FLAGS_SECRET_MISSING` | 500 | Required secret environment variable missing. |
| `FLAGS_ADAPTER_MISSING` | 500 | No persistence adapter configured. |
| `FLAGS_ADAPTER_INCOMPLETE` | 500 | Adapter missing operations or active capability. |
| `FLAGS_ADAPTER_UNAVAILABLE` | 503 | Adapter unavailable at evaluation time. |
| `FLAGS_FLAG_NOT_FOUND` | 404 | Flag unknown or invisible. |
| `FLAGS_FLAG_INVALID` | 422 | Invalid flag key, type, value, variant or default. |
| `FLAGS_FLAG_CONFLICT` | 409 | Flag key already exists for this tenant. |
| `FLAGS_RULE_INVALID` | 422 | Invalid targeting condition, operator or regex. |
| `FLAGS_RULE_NOT_FOUND` | 404 | Targeting rule not found. |
| `FLAGS_SEGMENT_NOT_FOUND` | 404 | Segment not found. |
| `FLAGS_SEGMENT_INVALID` | 422 | Invalid segment definition. |
| `FLAGS_SEGMENT_CONFLICT` | 409 | Segment key already exists for this tenant. |
| `FLAGS_ROLLOUT_NOT_FOUND` | 404 | Rollout not found. |
| `FLAGS_ROLLOUT_INVALID` | 422 | Invalid percentage, step, salt, variant or segment. |
| `FLAGS_KILL_SWITCH_NOT_FOUND` | 404 | Kill switch not found. |
| `FLAGS_KILL_SWITCH_INVALID` | 422 | Invalid kill switch scope or scope id. |
| `FLAGS_EXPERIMENT_NOT_FOUND` | 404 | Experiment not found. |
| `FLAGS_EXPERIMENT_INVALID` | 422 | Invalid allocation, metrics, guardrail or event. |
| `FLAGS_EXPERIMENT_CONFLICT` | 409 | Experiment key already exists for this tenant. |
| `FLAGS_EXPERIMENT_STATE` | 409 | Experiment state forbids the operation. |
| `FLAGS_GUARDRAIL_VIOLATED` | 409 | Experiment guardrail violated. |
| `FLAGS_TENANT_REQUIRED` | 403 | Multi-tenant mode requires a resolved tenant. |
| `FLAGS_TENANT_FORBIDDEN` | 403 | Foreign tenant access refused (same message as unknown). |
| `FLAGS_PERMISSION_DENIED` | 403 | Unauthenticated or unauthorized caller. |
| `FLAGS_QUOTA_EXCEEDED` | 429 | Quota reached (`dimension` and `limit` in details). |
| `FLAGS_CONFIRMATION_REQUIRED` | 409 | Destructive/kill operation needs `--yes` or `--force`. |
| `FLAGS_VALIDATION_FAILED` | 422 | Request or CLI option validation failed. |
| `FLAGS_NOT_IMPLEMENTED` | 501 | Operation reserved for a future revision. |

## FLAGS_CONFIG_INVALID

Invalid configuration: out-of-bounds cache/rollout/experiment/quota values, unknown ORM/dialect/log level, malformed boolean, or unreadable `raiton-flags.config.json`. Fix the reported `issues` fields; use the `hint` for file overwrite (`--force`).

## FLAGS_CONTRACT_INCOMPATIBLE

The config file declares an unsupported `configVersion` (supported: 1). Migrate the file or follow the migration guide; startup is refused.

## FLAGS_CAPABILITY_UNKNOWN

A capability value is not a canonical name, 3-digit code or alias. Use one of `foundation`, `targeting`, `rollout`, `kill-switch`, `ab-testing`, `experiments` (or codes `001`–`006`).

## FLAGS_CAPABILITY_DEPENDENCY

A capability was enabled without its dependency (`rollout`, `kill-switch`, `ab-testing` need `targeting`; `experiments` needs `ab-testing`). Enable the dependency or remove the capability; dependencies are never silently pulled in.

## FLAGS_CAPABILITY_DISABLED

The operation belongs to a capability that is not active. Enable it in `capabilities` or do not mount/call its surface.

## FLAGS_SECRET_MISSING

`FlagsPlugin` is enabled but `FLAGS_SIGNING_KEY` and/or `FLAGS_ENCRYPTION_KEY` (or configured variable names) are missing. Define them in the environment; secrets are never logged.

## FLAGS_ADAPTER_MISSING

No adapter was supplied to `createFlagsKernel`, `FlagsRuntime`, or the plugin. Provide `MemoryFlagsAdapter`, `setFlagsAdapter()` or a generated ORM adapter.

## FLAGS_ADAPTER_INCOMPLETE

The adapter lacks required properties/methods or does not declare an active capability. `details.missing` lists every missing operation (for example `collections.flags.findById`); `details.capability` names an unsupported capability. Complete the adapter or disable the capability.

## FLAGS_ADAPTER_UNAVAILABLE

The adapter threw during an operation. Evaluation falls back to the last cached result or the safe default and emits `EvaluationFallback`; management calls should be retried according to host retry policy.

## FLAGS_FLAG_NOT_FOUND

The flag key or id does not exist in the resolved tenant scope. Check the key and tenant.

## FLAGS_FLAG_INVALID

Invalid flag definition: key pattern, type, default/fallback value incompatible with type, empty or duplicate variant, invalid weight, unknown default variant, missing required owner. Fix the flagged field.

## FLAGS_FLAG_CONFLICT

A flag already exists with this key and tenant. Update it instead or use another key.

## FLAGS_RULE_INVALID

Invalid targeting rule: missing attribute, unknown/unsupported operator, missing value/list, invalid or risky regular expression (unterminated, over 512 chars or nested quantifier), invalid priority or variant reference.

## FLAGS_RULE_NOT_FOUND

The targeting rule id does not exist or is outside the caller tenant. Refresh the rule list.

## FLAGS_SEGMENT_NOT_FOUND

The segment key or id does not exist in the resolved tenant scope.

## FLAGS_SEGMENT_INVALID

Invalid segment definition (missing key or invalid condition). Fix the rules.

## FLAGS_SEGMENT_CONFLICT

A segment already exists with this key and tenant. Update it instead.

## FLAGS_ROLLOUT_NOT_FOUND

The rollout id or flag key has no applicable base rollout in the tenant scope.

## FLAGS_ROLLOUT_INVALID

Invalid rollout: percentage outside `[minPercentage, maxPercentage]`, unsupported status, missing step schedule (`at` or `afterSeconds`), invalid date/negative delay, too many steps, unknown segment or variant. Fix the input.

## FLAGS_KILL_SWITCH_NOT_FOUND

No kill switch matches the id or the `{flagKey, scope, scopeId}` filter.

## FLAGS_KILL_SWITCH_INVALID

Invalid kill switch: missing `flagKey`, unknown scope, missing `scopeId` for non-global scope, or `scopeId` supplied for `global`.

## FLAGS_EXPERIMENT_NOT_FOUND

The experiment id or key does not exist in the resolved tenant scope.

## FLAGS_EXPERIMENT_INVALID

Invalid experiment: fewer than two variants, duplicate variant keys, weights not summing to 100, invalid guardrail threshold (min conversion rate in `[0,1]`, max drop in `[0,100]`), invalid metric, unknown variant in metric events or non-finite value.

## FLAGS_EXPERIMENT_CONFLICT

An experiment already exists with this key and tenant.

## FLAGS_EXPERIMENT_STATE

The operation is forbidden by the current status (start only from `draft`, stop not after `stopped`/`decided`, decide not from `draft`/`decided`, assign/metrics only while running/stopped as documented). Inspect the experiment before retrying.

## FLAGS_GUARDRAIL_VIOLATED

An experiment guardrail threshold was violated. With `autoStop` enabled the experiment is stopped and the variant is pulled (`pulledVariants`); otherwise inspect `results.guardrails` and decide manually.

## FLAGS_TENANT_REQUIRED

`multiTenant: true` but no server-resolved tenant was provided. Resolve the tenant upstream (auth/middleware) before calling the module.

## FLAGS_TENANT_FORBIDDEN

The caller tried to read, mutate or evaluate a record owned by another tenant, or supplied a tenant different from its server-resolved tenant. The response intentionally matches an unknown resource to avoid leaking existence.

## FLAGS_PERMISSION_DENIED

Missing or invalid authentication on a guarded surface. Authenticate with a valid JWT and sufficient scope.

## FLAGS_QUOTA_EXCEEDED

A configured quota was reached (`maxFlags`, `maxFlagsPerTenant`, `maxVariants`, `maxRulesPerFlag`, `maxSegments`, `maxExperiments`, `maxExposures`). `details.dimension` and `details.limit` identify the reached dimension; raise the quota or clean up records.

## FLAGS_CONFIRMATION_REQUIRED

A destructive or kill-switch CLI operation was attempted without `--yes` or `--force`. Re-run with confirmation (`--dry-run` previews the operation).

## FLAGS_VALIDATION_FAILED

A CLI option or payload could not be parsed (for example invalid JSON, non-numeric value or unknown action). Fix the argument.

## FLAGS_NOT_IMPLEMENTED

The requested operation is not implemented in this revision. Check the capabilities documentation and roadmap.
