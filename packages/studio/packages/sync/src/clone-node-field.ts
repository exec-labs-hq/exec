/** Immutable scalars already have structured-clone value semantics. */
export function cloneNodeField<T>(value: T): T {
  if (value === null) return value
  switch (typeof value) {
    case 'string':
    case 'number':
    case 'boolean':
    case 'undefined':
    case 'bigint':
      return value
    default:
      return structuredClone(value)
  }
}
