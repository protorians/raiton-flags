# @raiton/flags — Feature flags et expérimentation

[English](./README.md) | **Français**

> Feature flags typés, ciblage, rollout progressif, kill switch, A/B testing et expérimentations pour Raiton.

**Famille** : Application Services & DX  
**Framework cible** : Raiton `>=6.23.2-beta.51 <7.0.0`  
**Version courante** : `0.1.0-beta.2`

## Rôle

`@raiton/flags` évalue les feature flags au runtime avec des règles déterministes, des segments, des rollouts progressifs, des kill switches immédiats, des affectations A/B pondérées et des expérimentations encadrées par des garde-fous. Il orchestre le runtime Raiton hôte et ne réimplémente ni l'auth, ni les files, ni le cache, ni le bus d'événements, ni un ORM de base de données.

## Capacités

`foundation` est toujours activée. Chaque autre capacité est optionnelle et échoue en mode fermé si une dépendance manque.

| Capacité | Description | Dépend de | Surfaces |
|---|---|---|---|
| `foundation` | Noyau, configuration validée, contrat d'adaptateur, cache borné, plugin, diagnostic et CLI. | — | REST health, CLI |
| `targeting` | Flags typés, variantes, règles par utilisateur/organisation/tenant/attribut/segment, segments. | — | REST, MCP, CLI |
| `rollout` | Pourcentage déterministe, planification par paliers, hashage stable, rollouts par segment. | targeting | REST, CLI |
| `kill-switch` | Désactivation immédiate globale ou par périmètre (tenant, utilisateur, organisation, segment). | targeting | REST, MCP, CLI |
| `ab-testing` | Allocation pondérée, affectations déterministes persistées et expositions. | targeting | REST, MCP |
| `experiments` | Hypothèses, métriques, garde-fous, intervalles de confiance et décision/promotion. | ab-testing | REST, CLI |

Les entrées de capacité acceptent les noms canoniques, les codes à 3 chiffres (`001`–`006`) et les alias (par exemple `killswitch`, `ab`, `progressive-rollout`). Une capacité désactivée retourne `FLAGS_CAPABILITY_DISABLED`.

## Démarrage rapide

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

La configuration est lue depuis `raiton-flags.config.json` (versionné avec `configVersion: 1`) ou depuis la section `flags` de `raiton.config.*`. `bunx raiton-flags init` écrit une configuration validée et les artefacts de persistance optionnels.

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

- Les valeurs invalides, capacités inconnues, dépendances manquantes et conditions regex malformées sont refusées au démarrage avec `FLAGS_CONFIG_INVALID` / `FLAGS_CAPABILITY_*`.
- Lorsque `FlagsPlugin` est activé (`flags.enabled: true`), l'absence de `FLAGS_SIGNING_KEY` ou `FLAGS_ENCRYPTION_KEY` échoue en mode fermé avec `FLAGS_SECRET_MISSING`.
- `multiTenant: true` exige un tenant résolu côté serveur pour chaque opération ; un tenant absent, inconnu ou étranger ne divulgue jamais de données.
- Les adaptateurs sont validés en mode fermé avant la première requête ; les opérations manquantes sont nommées dans `FLAGS_ADAPTER_INCOMPLETE`.

## Ordre de précédence de l'évaluation

1. **Kill switch** — tout kill switch actif global ou par périmètre retourne la valeur désactivée sûre (`variantKey: "disabled"`, `reason: "kill-switch"`).
2. **Règles de ciblage** — règles actives triées par `priority` croissante, conditions combinées par `all`/`any` et `segmentKeys` / conditions `segment` optionnelles (`reason: "rule"` ou `"segment"`).
3. **Expérimentation en cours** — affectation pondérée déterministe persistée en `Assignment` (`reason: "experiment"`).
4. **Rollout** — rollout actif le plus spécifique (segment, puis base) avec bucket stable `sha256(flagKey:subjectKey:salt)` dans `[0, 100)`. L'augmentation du pourcentage conserve les sujets déjà inclus (`reason: "rollout"`).
5. **Défaut** — `defaultVariantKey` ou `defaultValue` (`reason: "default"`).

Un flag inconnu, archivé, supprimé ou étranger, une règle persistée invalide et une panne d'adaptateur dégradent vers le repli sûr (`reason: "fallback-error"`, `anomaly: true`) et émettent `EvaluationFallback`. Les résultats d'évaluation utilisent un cache LRU/TTL borné invalidé à chaque changement de flag, règle, rollout, kill switch ou expérimentation ; lorsque l'adaptateur est indisponible, la dernière évaluation en cache ou la valeur par défaut sûre est retournée avec un événement d'anomalie.

Opérateurs : `eq`, `neq`, `in`, `not_in`, `contains`, `starts_with`, `ends_with`, `gt`, `gte`, `lt`, `lte`, `exists`, `not_exists`, `regex` (compilé avec le drapeau `u`, taille limitée et protégé contre les motifs à quantificateurs imbriqués).

## Expérimentations

- Les poids d'allocation doivent être uniques et totaliser 100.
- L'affectation d'un sujet est un hash de `experimentKey:subjectKey` sur les poids cumulés et est persistée dans `assignments` avec variante, version et date UTC.
- Les expositions sont persistées à chaque évaluation non mise en cache lorsque `ab-testing` est active (et peuvent être exportées via le hook `analytics.exportExposures`).
- Les résultats calculent le taux de conversion par variante, les intervalles de confiance de Wilson (niveau configurable, 0.95 par défaut), le lift par rapport au contrôle et l'évaluation des garde-fous.
- Les garde-fous (`minConversionRate`, `maxDropPercent`) émettent `GuardrailViolated` ; avec `autoStop` activé, l'expérimentation est arrêtée et la variante fautive est désactivée (`pulledVariants`).
- Une décision enregistre la variante gagnante avec un identifiant de trace, une signature vault optionnelle et, quand `promote: true`, crée un rollout à 100 % servant cette variante.

## Surfaces

- **CQRS** — contrats schema-first `defineCommand` / `defineQuery` avec un handler par action ; REST, GraphQL, MCP et CLI délèguent aux mêmes services et gardes.
- **REST** — contrôleur `@Controllable("/flags")`, `GET /flags/health` public, routes gardées (`@Authenticate("jwt")`, `@Scopes("flags:read" | "flags:evaluate" | "flags:write" | "flags:experiment")`), `@Input` / `@Output` schema-first et erreurs structurées via `run()`.
- **MCP** — `flags.evaluate` (`flags:evaluate`), `flags.toggle` (`flags:write`), `flags.experiment` (`flags:experiment`) avec annotations d'audit et limitation de débit.
- **Agents** — `FLAGS_AGENT_TOOLS` équivalents pour `@raiton/agents` / `@raiton/ai`.
- **GraphQL** — `FlagsGraphQLResolver` optionnel et gardé déléguant aux mêmes services.
- **Studio** — `FLAGS_STUDIO_RESOURCES` générées depuis les contrats CQRS.
- **CLI** — `raiton flags init|flag|evaluate|rollout|kill|segment|experiment|doctor|capabilities|generate` avec sortie lisible/`--json`, codes de sortie `0`/`1`/`2`, `--dry-run`, `--force` et confirmation `--yes` pour les opérations destructrices/kill.

## Hooks et intégrations (pairs optionnels, aucun import statique)

- **Vault** — `vault.sign(value)` signe les instantanés de flags et les décisions d'expérimentation ; `vault.encrypt(value, input)` chiffre le contexte stocké des expositions.
- **Compliance** — `compliance.evidence(entry)` reçoit une preuve d'audit pour chaque action sensible.
- **Analytics** — `analytics.exportExposures(exposures)` reçoit les expositions persistées ; une panne ne fait jamais perdre l'exposition stockée.
- **Agents** — `agents.resources()` fournit des ressources lisibles par un agent.
- Les pairs **Auth, Studio, AI, Compliance** sont optionnels et ne sont jamais importés statiquement.

## Persistance

Le cœur est ORM-agnostique et n'importe aucun ORM ni client de base de données. `MemoryFlagsAdapter` fournit des dépôts `collections` (`flags`, `variants`, `rules`, `segments`, `rollouts`, `killSwitches`, `experiments`, `assignments`, `exposures`, `audits`) et une transaction sérialisée avec instantanés. `raiton flags generate --orm <orm> --dialect <postgres|mysql|sqlite> --out <dir>` écrit le SQL multi-dialecte, les métadonnées de tables, un squelette de schéma ORM et un squelette `FlagsAdapter`.

## Diagnostic

`flagsHealth()` / `GET /flags/health` expose l'identité/version de l'adaptateur, les capacités actives, les flags, kill switches, rollouts, expérimentations, le cache borné, les migrations en attente et les compteurs, avec une commande de remédiation par constat. `raiton flags doctor --json` expose le même rapport.

## Tests

```bash
bun install
bun run typecheck
bun test tests
```

Les tests utilisent l'adaptateur mémoire déterministe et une horloge injectable ; aucun réseau, base de données ou vrai secret n'est requis.

## Catalogue d'erreurs

Voir [docs/errors.md](./docs/errors.md) (français : [docs/errors.fr.md](./docs/errors.fr.md)).

## Limites

- L'adaptateur mémoire est local au processus ; les déploiements en production doivent générer et compléter un adaptateur ORM.
- La CLI utilise un adaptateur en mémoire par invocation ; la persistance d'état exige de brancher l'adaptateur généré dans une application Raiton.
- GraphQL et les intégrations par pairs exposent uniquement des métadonnées/hooks ; leur montage dépend du runtime Raiton hôte.
- La promotion d'une expérimentation relève d'un appel explicite `decide` revu côté serveur ; il n'y a pas de sélection automatique du gagnant par test statistique.

## Licence

MIT
