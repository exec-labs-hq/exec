import { expect, test } from 'vitest'
import { LeaseTable, type Lease } from '../src'

test('overlapping agent scopes block until expiry while person edits notify and continue', () => {
  let now = 1000
  const notices: Lease[] = []
  const leases = new LeaseTable({
    now: () => now,
    contains: (scope, node) => 'page' in scope && scope.page === 'page-a' && node === 'node-a',
    onPersonEdit: (lease) => notices.push(lease)
  })
  const held = leases.acquire('agent:first', { page: 'page-a' }, 'Creating images')
  expect(() => leases.acquire('agent:second', { node: 'node-a' })).toThrow('in use')
  leases.check('person:owner', { node: 'node-a' })
  expect(notices).toHaveLength(1)
  expect(leases.acquire('agent:second', { page: 'page-b' }).actor).toBe('agent:second')
  now += 29_000
  expect(leases.renew(held.id, 'agent:first').expiresAt).toBe(now + 30_000)
  now += 30_000
  expect(leases.list()).toEqual([])
  expect(leases.acquire('agent:second', { node: 'node-a' })).toBeDefined()
})

test('ownership and capacity are bounded and callers cannot mutate stored leases', () => {
  const leases = new LeaseTable({ now: () => 1 })
  const first = leases.acquire('agent:first', { node: 'node-0' })
  first.scope = { node: 'tampered' }
  first.expiresAt = 0
  expect(leases.list()[0].scope).toEqual({ node: 'node-0' })
  expect(() => leases.release(first.id, 'agent:other')).toThrow('in use')
  expect(() => leases.renew(first.id, 'agent:other')).toThrow('expired')
  for (let index = 1; index < 128; index++) leases.acquire('agent:first', { node: `node-${index}` })
  expect(() => leases.acquire('agent:first', { node: 'overflow' })).toThrow('in use')
  leases.release(first.id, 'agent:first')
  expect(leases.list()).toHaveLength(127)
})
