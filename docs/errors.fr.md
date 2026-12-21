# Catalogue d'erreurs — @raiton/flags

[English](./errors.md) | **Français**

Chaque erreur publique est une `FlagsError` portant un `code` stable, un `status` HTTP cohérent, un message en français par défaut, des `details` structurés et un lien vers ce catalogue. `FlagsError.toJSON()` retourne `{error, code, status, message, details, docsUrl}`.

| Code | HTTP | Résumé |
|---|---|---|
| `FLAGS_CONFIG_INVALID` | 500 | Configuration du module invalide (bornes, type, préréglage, lecture du fichier). |
| `FLAGS_CONTRACT_INCOMPATIBLE` | 500 | `configVersion` ou contrat incompatible avec ce runtime. |
| `FLAGS_CAPABILITY_UNKNOWN` | 500 | Nom, code ou alias de capacité inconnu. |
| `FLAGS_CAPABILITY_DEPENDENCY` | 500 | Une dépendance de capacité est manquante. |
| `FLAGS_CAPABILITY_DISABLED` | 403 | La capacité n'est pas activée dans la configuration. |
| `FLAGS_SECRET_MISSING` | 500 | Variable d'environnement secrète requise absente. |
| `FLAGS_ADAPTER_MISSING` | 500 | Aucun adaptateur de persistance configuré. |
| `FLAGS_ADAPTER_INCOMPLETE` | 500 | Adaptateur incomplet ou capacité active non prise en charge. |
| `FLAGS_ADAPTER_UNAVAILABLE` | 503 | Adaptateur indisponible au moment de l'évaluation. |
| `FLAGS_FLAG_NOT_FOUND` | 404 | Flag inconnu ou invisible. |
| `FLAGS_FLAG_INVALID` | 422 | Clé, type, valeur, variante ou défaut de flag invalide. |
| `FLAGS_FLAG_CONFLICT` | 409 | Clé de flag déjà existante pour ce tenant. |
| `FLAGS_RULE_INVALID` | 422 | Condition, opérateur ou regex de ciblage invalide. |
| `FLAGS_RULE_NOT_FOUND` | 404 | Règle de ciblage introuvable. |
| `FLAGS_SEGMENT_NOT_FOUND` | 404 | Segment introuvable. |
| `FLAGS_SEGMENT_INVALID` | 422 | Définition de segment invalide. |
| `FLAGS_SEGMENT_CONFLICT` | 409 | Clé de segment déjà existante pour ce tenant. |
| `FLAGS_ROLLOUT_NOT_FOUND` | 404 | Rollout introuvable. |
| `FLAGS_ROLLOUT_INVALID` | 422 | Pourcentage, palier, sel, variante ou segment de rollout invalide. |
| `FLAGS_KILL_SWITCH_NOT_FOUND` | 404 | Kill switch introuvable. |
| `FLAGS_KILL_SWITCH_INVALID` | 422 | Périmètre ou identifiant de périmètre de kill switch invalide. |
| `FLAGS_EXPERIMENT_NOT_FOUND` | 404 | Expérimentation introuvable. |
| `FLAGS_EXPERIMENT_INVALID` | 422 | Allocation, métrique, garde-fou ou événement d'expérimentation invalide. |
| `FLAGS_EXPERIMENT_CONFLICT` | 409 | Clé d'expérimentation déjà existante pour ce tenant. |
| `FLAGS_EXPERIMENT_STATE` | 409 | L'état de l'expérimentation interdit cette opération. |
| `FLAGS_GUARDRAIL_VIOLATED` | 409 | Garde-fou d'expérimentation violé. |
| `FLAGS_TENANT_REQUIRED` | 403 | Le mode multi-tenant exige un tenant résolu. |
| `FLAGS_TENANT_FORBIDDEN` | 403 | Accès à un tenant étranger refusé (même message qu'une ressource inconnue). |
| `FLAGS_PERMISSION_DENIED` | 403 | Appelant non authentifié ou non autorisé. |
| `FLAGS_QUOTA_EXCEEDED` | 429 | Quota atteint (`dimension` et `limit` dans les détails). |
| `FLAGS_CONFIRMATION_REQUIRED` | 409 | Opération destructive/kill exige `--yes` ou `--force`. |
| `FLAGS_VALIDATION_FAILED` | 422 | Validation de requête ou d'option CLI échouée. |
| `FLAGS_NOT_IMPLEMENTED` | 501 | Opération réservée à une révision future. |

## FLAGS_CONFIG_INVALID

Configuration invalide : bornes cache/rollout/expérimentation/quota hors limites, ORM/dialecte/niveau de log inconnu, booléen malformé ou fichier `raiton-flags.config.json` illisible. Corrigez les champs `issues` signalés ; utilisez l'indication `hint` pour l'écrasement de fichier (`--force`).

## FLAGS_CONTRACT_INCOMPATIBLE

Le fichier de configuration déclare une `configVersion` non supportée (supportée : 1). Migrez le fichier ou suivez le guide de migration ; le démarrage est refusé.

## FLAGS_CAPABILITY_UNKNOWN

Une valeur de capacité n'est ni un nom canonique, ni un code à 3 chiffres, ni un alias. Utilisez `foundation`, `targeting`, `rollout`, `kill-switch`, `ab-testing`, `experiments` (ou les codes `001`–`006`).

## FLAGS_CAPABILITY_DEPENDENCY

Une capacité a été activée sans sa dépendance (`rollout`, `kill-switch`, `ab-testing` exigent `targeting` ; `experiments` exige `ab-testing`). Activez la dépendance ou retirez la capacité ; les dépendances ne sont jamais ajoutées silencieusement.

## FLAGS_CAPABILITY_DISABLED

L'opération appartient à une capacité inactive. Activez-la dans `capabilities` ou ne montez pas / n'appelez pas sa surface.

## FLAGS_SECRET_MISSING

`FlagsPlugin` est activé mais `FLAGS_SIGNING_KEY` et/ou `FLAGS_ENCRYPTION_KEY` (ou les variables configurées) sont absents. Définissez-les dans l'environnement ; les secrets ne sont jamais journalisés.

## FLAGS_ADAPTER_MISSING

Aucun adaptateur n'a été fourni à `createFlagsKernel`, `FlagsRuntime` ou au plugin. Fournissez `MemoryFlagsAdapter`, `setFlagsAdapter()` ou un adaptateur ORM généré.

## FLAGS_ADAPTER_INCOMPLETE

L'adaptateur ne possède pas les propriétés/méthodes requises ou ne déclare pas une capacité active. `details.missing` nomme chaque opération manquante (par exemple `collections.flags.findById`) ; `details.capability` nomme une capacité non prise en charge. Complétez l'adaptateur ou désactivez la capacité.

## FLAGS_ADAPTER_UNAVAILABLE

L'adaptateur a levé une erreur pendant une opération. L'évaluation se replie sur le dernier résultat en cache ou la valeur par défaut sûre et émet `EvaluationFallback` ; les appels de gestion doivent être retentés selon la politique de retry hôte.

## FLAGS_FLAG_NOT_FOUND

La clé ou l'id du flag n'existe pas dans le périmètre tenant résolu. Vérifiez la clé et le tenant.

## FLAGS_FLAG_INVALID

Définition de flag invalide : motif de clé, type, valeur par défaut/repli incompatible avec le type, variante vide ou dupliquée, poids invalide, variante par défaut inconnue ou propriétaire requis absent. Corrigez le champ signalé.

## FLAGS_FLAG_CONFLICT

Un flag existe déjà avec cette clé et ce tenant. Mettez-le à jour ou utilisez une autre clé.

## FLAGS_RULE_INVALID

Règle de ciblage invalide : attribut manquant, opérateur inconnu/non supporté, valeur/liste manquante, expression régulière invalide ou risquée (non terminée, plus de 512 caractères ou quantificateur imbriqué), priorité ou référence de variante invalide.

## FLAGS_RULE_NOT_FOUND

L'id de règle de ciblage n'existe pas ou sort du tenant de l'appelant. Rafraîchissez la liste des règles.

## FLAGS_SEGMENT_NOT_FOUND

La clé ou l'id de segment n'existe pas dans le périmètre tenant résolu.

## FLAGS_SEGMENT_INVALID

Définition de segment invalide (clé manquante ou condition invalide). Corrigez les règles.

## FLAGS_SEGMENT_CONFLICT

Un segment existe déjà avec cette clé et ce tenant. Mettez-le à jour.

## FLAGS_ROLLOUT_NOT_FOUND

L'id de rollout ou la clé de flag n'a aucun rollout de base applicable dans le périmètre tenant.

## FLAGS_ROLLOUT_INVALID

Rollout invalide : pourcentage hors de `[minPercentage, maxPercentage]`, statut non supporté, palier sans planification (`at` ou `afterSeconds`), date invalide/délai négatif, trop de paliers, segment ou variante inconnus. Corrigez l'entrée.

## FLAGS_KILL_SWITCH_NOT_FOUND

Aucun kill switch ne correspond à l'id ou au filtre `{flagKey, scope, scopeId}`.

## FLAGS_KILL_SWITCH_INVALID

Kill switch invalide : `flagKey` manquant, périmètre inconnu, `scopeId` manquant pour un périmètre non global, ou `scopeId` fourni pour `global`.

## FLAGS_EXPERIMENT_NOT_FOUND

L'id ou la clé d'expérimentation n'existe pas dans le périmètre tenant résolu.

## FLAGS_EXPERIMENT_INVALID

Expérimentation invalide : moins de deux variantes, clés de variantes dupliquées, poids ne totalisant pas 100, seuil de garde-fou invalide (taux minimal dans `[0,1]`, baisse maximale dans `[0,100]`), métrique invalide, variante inconnue dans les événements métriques ou valeur non finie.

## FLAGS_EXPERIMENT_CONFLICT

Une expérimentation existe déjà avec cette clé et ce tenant.

## FLAGS_EXPERIMENT_STATE

L'opération est interdite par le statut courant (démarrage uniquement depuis `draft`, arrêt sinon après `stopped`/`decided`, décision hors `draft`/`decided`, affectation/métriques uniquement selon l'état documenté). Inspectez l'expérimentation avant de réessayer.

## FLAGS_GUARDRAIL_VIOLATED

Un seuil de garde-fou d'expérimentation a été violé. Avec `autoStop` activé, l'expérimentation est arrêtée et la variante est retirée (`pulledVariants`) ; sinon inspectez `results.guardrails` et décidez manuellement.

## FLAGS_TENANT_REQUIRED

`multiTenant: true` mais aucun tenant résolu côté serveur n'a été fourni. Résolvez le tenant en amont (auth/middleware) avant d'appeler le module.

## FLAGS_TENANT_FORBIDDEN

L'appelant a tenté de lire, modifier ou évaluer un enregistrement appartenant à un autre tenant, ou a fourni un tenant différent de son tenant résolu côté serveur. La réponse correspond volontairement à une ressource inconnue pour ne pas divulguer son existence.

## FLAGS_PERMISSION_DENIED

Authentification absente ou invalide sur une surface gardée. Authentifiez-vous avec un JWT valide et un scope suffisant.

## FLAGS_QUOTA_EXCEEDED

Un quota configuré est atteint (`maxFlags`, `maxFlagsPerTenant`, `maxVariants`, `maxRulesPerFlag`, `maxSegments`, `maxExperiments`, `maxExposures`). `details.dimension` et `details.limit` identifient la dimension atteinte ; augmentez le quota ou nettoyez les enregistrements.

## FLAGS_CONFIRMATION_REQUIRED

Une opération destructive ou un kill switch via la CLI a été tenté sans `--yes` ni `--force`. Relancez avec confirmation (`--dry-run` prévisualise l'opération).

## FLAGS_VALIDATION_FAILED

Une option CLI ou une charge utile n'a pas pu être analysée (par exemple JSON invalide, valeur non numérique ou action inconnue). Corrigez l'argument.

## FLAGS_NOT_IMPLEMENTED

L'opération demandée n'est pas implémentée dans cette révision. Consultez la documentation des capacités et la feuille de route.
