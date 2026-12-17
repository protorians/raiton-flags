# @raiton/flags — Feature flags

[English](./README.md) | **Français**

> Ciblage, rollout, kill switch, A/B et expérimentation.

**Famille** : Application Services & DX  
**Framework cible** : Raiton `6.22.0-beta.48`

## Rôle

`@raiton/flags` fournit les feature flags et l'expérimentation : ciblage par utilisateur, organisation et tenant, rollout progressif, kill switch, A/B, variantes et exposition. Il permet de déployer les fonctionnalités IA et métier progressivement, avec mesure et retour arrière immédiat.

## Capacités

| Capacité | Description | Dépend de |
|---|---|---|
| `targeting` | Règles par utilisateur, organisation, tenant, attribut et segment. | — |
| `rollout` | Pourcentage, paliers, planification et arrêt automatique. | targeting |
| `kill-switch` | Désactivation immédiate globale ou par périmètre. | targeting |
| `ab-testing` | Variantes, allocation, métriques et significativité. | targeting |
| `experiments` | Hypothèses, garde-fous, durée, résultats et décision. | ab-testing |

## Surfaces

- **REST** : routes générées depuis les contrats schema-first.
- **GraphQL** : surface optionnelle déléguée aux mêmes handlers et gardes.
- **MCP** : `flags.evaluate`, `flags.toggle`, `flags.experiment`.
- **CLI** : `raiton flags init`, `raiton flags flag`, `raiton flags evaluate`, `raiton flags doctor`.
- **Studio** : ressources d'administration générées depuis les contrats.

## Dépendances

- **`@raiton/auth`** : utilisateurs, organisations, tenants et attributs.
- **`@raiton/analytics`** : expositions, métriques et cohortes.
- **`@raiton/compliance`** : consentement et minimisation.
- **`@raiton/studio`** : administration des flags et expérimentations.
- **`@raiton/ai`** : déploiement progressif des fonctionnalités IA.

## Standard « Raiton Bolt 2026 »

- [x] Capacités activables et configuration validée.
- [x] Contrat d'adaptateur + in-memory + génération ORM.
- [x] Contrats schema-first → REST, OpenAPI, client, MCP, structured outputs.
- [x] CQRS, événements, files, outbox et idempotence.
- [x] CLI, diagnostic, migrations et ressources Studio.
- [x] Hooks vault, compliance et IA.
- [x] Documentation FR/EN, tests et snapshots de contrats.

## Démarrer avec SpecKit

> Le scaffold `.specify/` et les skills `.agents/skills/` sont mutualisés depuis `raiton-auth`. Copier ces dossiers dans le module (ou exécuter SpecKit depuis le dépôt du module) avant de lancer les commandes.

```bash
# Depuis le dossier du module
$speckit-clarify specs/001-flags-foundation/spec.md
$speckit-plan specs/001-flags-foundation/spec.md
$speckit-tasks specs/001-flags-foundation/spec.md
```
