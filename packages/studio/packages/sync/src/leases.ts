export type LeaseScope = { page: string } | { node: string }
export interface Lease {
  id: string
  actor: string
  scope: LeaseScope
  expiresAt: number
  reason: string
}

interface Options {
  now?: () => number
  contains?: (scope: LeaseScope, nodeId: string) => boolean
  onPersonEdit?: (lease: Lease) => void
}

const LEASE_MS = 30_000
const MAX_LEASES = 128

export class LeaseTable {
  private readonly leases = new Map<string, Lease>()
  private readonly now: () => number

  constructor(private readonly options: Options = {}) {
    this.now = options.now ?? Date.now
  }

  acquire(actor: string, scope: LeaseScope, reason = ''): Lease {
    this.validate(actor, scope)
    this.check(actor, scope)
    if (this.leases.size >= MAX_LEASES) throw this.busy(undefined, scope)
    const lease: Lease = {
      id: crypto.randomUUID(), actor, scope: { ...scope }, reason, expiresAt: this.now() + LEASE_MS
    }
    this.leases.set(lease.id, lease)
    return this.copy(lease)
  }

  renew(id: string, actor: string): Lease {
    this.expire()
    const lease = this.leases.get(id)
    if (!lease || lease.actor !== actor) throw Object.assign(new Error('The canvas reservation has expired'), { code: 'not_found' })
    lease.expiresAt = this.now() + LEASE_MS
    return this.copy(lease)
  }

  release(id: string, actor: string): void {
    this.expire()
    const lease = this.leases.get(id)
    if (lease && lease.actor !== actor) throw this.busy(lease, lease.scope)
    this.leases.delete(id)
  }

  check(actor: string, scope: LeaseScope): void {
    this.validate(actor, scope)
    this.expire()
    for (const lease of this.leases.values()) {
      if (lease.actor === actor || !this.overlaps(lease.scope, scope)) continue
      if (actor.startsWith('person:')) this.options.onPersonEdit?.(this.copy(lease))
      else throw this.busy(lease, scope)
    }
  }

  list(): readonly Lease[] {
    this.expire()
    return [...this.leases.values()].map((lease) => this.copy(lease))
  }

  private overlaps(a: LeaseScope, b: LeaseScope): boolean {
    if ('page' in a && 'page' in b) return a.page === b.page
    if ('node' in a && 'node' in b && a.node === b.node) return true
    return ('node' in b && this.options.contains?.(a, b.node) === true) ||
      ('node' in a && this.options.contains?.(b, a.node) === true)
  }

  private validate(actor: string, scope: LeaseScope) {
    if (!/^(agent|person):\S+$/.test(actor) ||
      !scope || (Object.keys(scope).length !== 1) ||
      !('page' in scope ? scope.page : 'node' in scope ? scope.node : '')) {
      throw Object.assign(new Error('The canvas reservation is not valid'), { code: 'invalid_params' })
    }
  }

  private expire() {
    const now = this.now()
    for (const [id, lease] of this.leases) if (lease.expiresAt <= now) this.leases.delete(id)
  }

  private copy(lease: Lease): Lease { return { ...lease, scope: { ...lease.scope } } }

  private busy(lease: Lease | undefined, scope: LeaseScope): Error {
    return Object.assign(new Error('This canvas area is in use'), {
      code: 'busy', details: { holder: lease?.actor, scope: { ...scope } }
    })
  }
}
