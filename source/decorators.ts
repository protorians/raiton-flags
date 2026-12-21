import "reflect-metadata"

const FLAGGED = Symbol.for("@raiton/flags:flagged-fields")

export interface FlaggedOptions {
  key?: string
  defaultValue?: unknown
  fallbackValue?: unknown
  variantKey?: string
  tenantScoped?: boolean
  description?: string
}

export interface FlaggedMetadata extends FlaggedOptions {
  property: string
  key: string
}

/**
 * Declare a property as backed by a feature flag. Metadata only: evaluation
 * happens explicitly in the application through the evaluation API.
 */
export function Flagged(options: FlaggedOptions = {}): PropertyDecorator {
  return (target: object, propertyKey: string | symbol) => {
    if (typeof propertyKey !== "string") return
    const fields = flaggedFields(target.constructor)
    const key = options.key ?? propertyKey
    fields[propertyKey] = {...options, property: propertyKey, key}
    Reflect.defineMetadata(FLAGGED, fields, target.constructor)
  }
}

export function flaggedFields(target: Function): Record<string, FlaggedMetadata> {
  return {...(Reflect.getMetadata(FLAGGED, target) ?? {})}
}

export function flaggedKeys(target: Function): string[] {
  return Object.values(flaggedFields(target)).map(metadata => metadata.key)
}
