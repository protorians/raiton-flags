import {RaitonCommand} from "raiton/core"
import type {Command} from "commander"
import {FlagsCliService, type CliResult} from "../cli/service.ts"

function emit(result: CliResult, options: Record<string, any> = {}): void {
  if (result.data !== undefined) {
    if (options.json || options.ci) {
      const payload = Array.isArray(result.data)
        ? {code: result.code, data: result.data}
        : {code: result.code, ...((result.data && typeof result.data === "object") ? result.data as object : {result: result.data})}
      process.stdout.write(JSON.stringify(payload) + "\n")
    } else if (result.message) {
      process.stdout.write(`${result.message}\n`)
    } else if (typeof result.data === "string") {
      process.stdout.write(`${result.data}\n`)
    } else {
      process.stdout.write(JSON.stringify(result.data, null, 2) + "\n")
    }
  } else if (result.message) {
    if (options.json || options.ci) process.stdout.write(JSON.stringify({code: result.code, message: result.message}) + "\n")
    else process.stdout.write(`${result.message}\n`)
  }
  process.exitCode = result.code
}

export abstract class FlagsDomainCommand extends RaitonCommand {
  protected readonly service: FlagsCliService

  constructor(cli: Command, workdir: string, appdir = "") {
    super(cli, workdir, appdir)
    this.service = new FlagsCliService(workdir)
  }

  protected get flagsParent(): Command {
    const existing = this.cli.commands.find(command => command.name() === "flags")
    if (existing) return existing
    return this.cli
      .command("flags")
      .description("Feature flags (@raiton/flags)")
  }

  protected define(parent: Command, name: string, description: string, configure: (command: Command) => void): Command {
    const existing = parent.commands.find(command => command.name() === name)
    if (existing) {
      if ((existing as any).__raitonFlagsCommand) return existing
      const index = parent.commands.indexOf(existing)
      if (index >= 0) (parent.commands as Command[]).splice(index, 1)
    }
    const command = parent.command(name).description(description)
    ;(command as any).__raitonFlagsCommand = true
    configure(command)
    return command
  }

  protected options(command: any): Record<string, any> {
    if (command && typeof command.opts === "function") return command.opts()
    return command && typeof command === "object" ? command : {}
  }

  protected async done(result: CliResult | Promise<CliResult>, options: Record<string, any> = {}): Promise<void> {
    emit(await result, options)
  }
}

export default class FlagsCommand extends FlagsDomainCommand {
  readonly name = "flags"
  readonly description = "Feature flags (@raiton/flags)"
  readonly version = "0.1.0-beta.2"

  register(): void {
    const flags = this.flagsParent

    this.define(flags, "init", "Initialise @raiton/flags dans une application Raiton", command => {
      command
        .option("--preset <preset>", "local, team, production", "local")
        .option("--capabilities <liste>", "Capacités séparées par des virgules")
        .option("--mode <mode>", "single, multi", "single")
        .option("--adapter <nom>", "Adaptateur (memory)")
        .option("--orm <orm>", "prisma, drizzle, typeorm, kysely, sequelize, generic")
        .option("--dialect <dialect>", "postgres, mysql, sqlite", "postgres")
        .option("--directory <dir>", "Répertoire de persistance", "source/database")
        .option("--dry-run", "Aucune écriture")
        .option("--yes", "Mode non interactif")
        .option("--force", "Remplace la configuration existante")
        .option("--json", "Sortie JSON")
        .action((cmd: Command) => this.done(this.service.init(this.options(cmd)), this.options(cmd)))
    })

    this.define(flags, "flag", "Crée, modifie, supprime ou liste un flag", command => {
      command
        .option("--action <action>", "list, get, create, update, delete", "list")
        .option("--key <clé>", "Clé du flag")
        .option("--type <type>", "boolean, string, number, json")
        .option("--name <nom>", "Nom du flag")
        .option("--description <texte>", "Description")
        .option("--owner <propriétaire>", "Propriétaire")
        .option("--default-value <valeur>", "Valeur par défaut")
        .option("--fallback-value <valeur>", "Valeur de repli sûre")
        .option("--variants <json>", "Variantes JSON")
        .option("--default-variant-key <clé>", "Variante par défaut")
        .option("--status <statut>", "active, archived")
        .option("--search <texte>", "Recherche")
        .option("--tenant <id>", "Tenant")
        .option("--dry-run", "Simulation sans écriture")
        .option("--yes", "Confirme les opérations destructrices")
        .option("--force", "Confirme les opérations destructrices")
        .option("--json", "Sortie JSON")
        .action((cmd: Command) => this.done(this.service.flag(this.options(cmd)), this.options(cmd)))
    })

    this.define(flags, "evaluate", "Évalue un flag pour un contexte donné", command => {
      command
        .option("--flag <clé>", "Clé du flag")
        .option("--key <clé>", "Alias de --flag")
        .option("--user <id>", "Utilisateur")
        .option("--organization <id>", "Organisation")
        .option("--subject <id>", "Sujet")
        .option("--attributes <json>", "Attributs JSON")
        .option("--tenant <id>", "Tenant")
        .option("--json", "Sortie JSON")
        .action((cmd: Command) => this.done(this.service.evaluate(this.options(cmd)), this.options(cmd)))
    })

    this.define(flags, "rollout", "Configure, liste ou avance un rollout progressif", command => {
      command
        .option("--action <action>", "list, set, advance, delete", "list")
        .option("--flag <clé>", "Clé du flag")
        .option("--id <id>", "Rollout")
        .option("--percentage <nombre>", "Pourcentage 0..100")
        .option("--steps <json>", "Paliers JSON [{percentage, at|afterSeconds}]")
        .option("--salt <sel>", "Sel de hashage")
        .option("--variant <clé>", "Variante servie")
        .option("--segment <clé>", "Segment ciblé")
        .option("--status <statut>", "active, paused, stopped")
        .option("--tenant <id>", "Tenant")
        .option("--dry-run", "Simulation sans écriture")
        .option("--yes", "Confirme les opérations destructrices")
        .option("--force", "Confirme les opérations destructrices")
        .option("--json", "Sortie JSON")
        .action((cmd: Command) => this.done(this.service.rollout(this.options(cmd)), this.options(cmd)))
    })

    this.define(flags, "kill", "Liste, active ou désactive un kill switch", command => {
      command
        .option("--action <action>", "list, activate, deactivate", "list")
        .option("--flag <clé>", "Clé du flag")
        .option("--id <id>", "Kill switch")
        .option("--scope <scope>", "global, tenant, user, organization, segment", "global")
        .option("--scope-id <id>", "Identifiant du périmètre")
        .option("--reason <raison>", "Raison")
        .option("--tenant <id>", "Tenant")
        .option("--dry-run", "Simulation sans écriture")
        .option("--yes", "Confirme le kill switch")
        .option("--force", "Confirme le kill switch")
        .option("--json", "Sortie JSON")
        .action((cmd: Command) => this.done(this.service.kill(this.options(cmd)), this.options(cmd)))
    })

    this.define(flags, "segment", "Crée, modifie, supprime ou liste un segment", command => {
      command
        .option("--action <action>", "list, get, create, update, delete", "list")
        .option("--key <clé>", "Clé du segment")
        .option("--id <id>", "Segment")
        .option("--name <nom>", "Nom")
        .option("--description <texte>", "Description")
        .option("--combinator <mode>", "all, any")
        .option("--rules <json>", "Conditions JSON")
        .option("--tenant <id>", "Tenant")
        .option("--dry-run", "Simulation sans écriture")
        .option("--yes", "Confirme les opérations destructrices")
        .option("--force", "Confirme les opérations destructrices")
        .option("--json", "Sortie JSON")
        .action((cmd: Command) => this.done(this.service.segment(this.options(cmd)), this.options(cmd)))
    })

    this.define(flags, "experiment", "Crée, pilote ou décide une expérimentation A/B", command => {
      command
        .option("--action <action>", "list, get, create, start, stop, metrics, results, decide", "list")
        .option("--key <clé>", "Clé de l'expérimentation")
        .option("--id <id>", "Expérimentation")
        .option("--flag <clé>", "Flag support")
        .option("--name <nom>", "Nom")
        .option("--hypothesis <texte>", "Hypothèse")
        .option("--variants <json|liste>", "Variantes JSON [{key,weight}] ou clés séparées par virgules")
        .option("--weights <liste>", "Poids séparés par virgules")
        .option("--metrics <json>", "Métriques JSON")
        .option("--guardrails <json>", "Garde-fous JSON")
        .option("--events <json>", "Événements métriques JSON")
        .option("--winning-variant <clé>", "Variante gagnante")
        .option("--rationale <texte>", "Justification")
        .option("--promote", "Promeut la variante gagnante en rollout")
        .option("--reason <raison>", "Raison d'arrêt")
        .option("--status <statut>", "draft, running, stopped, decided")
        .option("--tenant <id>", "Tenant")
        .option("--dry-run", "Simulation sans écriture")
        .option("--yes", "Confirme les opérations destructrices")
        .option("--force", "Confirme les opérations destructrices")
        .option("--json", "Sortie JSON")
        .action((cmd: Command) => this.done(this.service.experiment(this.options(cmd)), this.options(cmd)))
    })

    this.define(flags, "doctor", "Diagnostique les flags, caches, rollouts et expositions", command => {
      command
        .option("--json", "Sortie JSON")
        .option("--ci", "Sortie CI")
        .action((cmd: Command) => this.done(this.service.doctor(this.options(cmd)), this.options(cmd)))
    })

    this.define(flags, "capabilities", "Liste les capacités et leur disponibilité", command => {
      command
        .option("--json", "Sortie JSON")
        .action((cmd: Command) => this.done(this.service.capabilities(this.options(cmd)), this.options(cmd)))
    })

    this.define(flags, "generate", "Génère le schéma SQL multi-dialecte et le squelette d'adaptateur", command => {
      command
        .option("--orm <orm>", "prisma, drizzle, typeorm, kysely, sequelize, generic", "generic")
        .option("--dialect <dialect>", "postgres, mysql, sqlite", "postgres")
        .option("--out <dir>", "Répertoire de sortie", "source/database")
        .option("--prefix <prefix>", "Préfixe des tables", "flags_")
        .option("--dry-run", "Aucune écriture")
        .option("--json", "Sortie JSON")
        .action((cmd: Command) => this.done(this.service.generate(this.options(cmd)), this.options(cmd)))
    })

    flags.action((cmd: Command) => this.done(this.service.doctor(this.options(cmd)), this.options(cmd)))
  }
}
