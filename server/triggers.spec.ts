import { describe, expect, it } from 'vitest'
import type { Person } from './messages-types'
import { coworkerEmail } from './service'
import { coworkerSessionId, coworkerTriggerFor, threadRootOf, type TriggerMessage } from './triggers'


/**
 * When a message asks an AI co-worker for a turn (plan/phase-ai-coworkers.md C3):
 * structure only — an @handle token or DM membership — and exactly one turn per
 * (co-worker, message), however often and by however many processes it is heard.
 */

const people: Person[] = [
  { id: 'bea', name: 'Bea Member', email: 'bea@co.test', kind: 'human' },
  { id: 'cw-mkt', name: 'Marketing', email: coworkerEmail('marketing', 'cw-mkt'), kind: 'coworker' },
  { id: 'cw-gtm', name: 'GTM', email: coworkerEmail('gtm', 'cw-gtm'), kind: 'coworker' },
]
const msg = (authorId: string, body: string, extra: Partial<TriggerMessage> = {}): TriggerMessage => ({
  id: 'm1',
  authorId,
  body,
  parentId: null,
  deleted: false,
  isCallLine: false,
  ...extra,
})
const trigger = (coworkerId: string, message: TriggerMessage, kind: 'channel' | 'dm') =>
  coworkerTriggerFor({ coworkerId, message, conversationKind: kind, people })

describe('coworkerTriggerFor (pure)', () => {
  it('a channel message asks the co-workers it @mentions, by slug', () => {
    expect(trigger('cw-mkt', msg('bea', '@marketing plan the launch'), 'channel')).toBe('mention')
    expect(trigger('cw-gtm', msg('bea', '@marketing plan the launch'), 'channel')).toBeNull()
    expect(trigger('cw-gtm', msg('cw-mkt', 'pricing? @gtm'), 'channel')).toBe('mention')
    expect(trigger('cw-mkt', msg('bea', 'marketing should look at this'), 'channel')).toBeNull()
  })

  it('a person’s DM asks every co-worker in it; a co-worker’s DM message only those it @mentions', () => {
    expect(trigger('cw-mkt', msg('bea', 'hi'), 'dm')).toBe('dm')
    expect(trigger('cw-gtm', msg('cw-mkt', 'hi'), 'dm')).toBeNull()
    expect(trigger('cw-gtm', msg('cw-mkt', '@gtm your view?'), 'dm')).toBe('mention')
  })

  it('never its own message, a deleted one, a call line or a former member’s DM', () => {
    expect(trigger('cw-mkt', msg('cw-mkt', '@marketing note to self'), 'channel')).toBeNull()
    expect(trigger('cw-mkt', msg('cw-mkt', 'hi'), 'dm')).toBeNull()
    expect(trigger('cw-mkt', msg('bea', '@marketing', { deleted: true }), 'channel')).toBeNull()
    expect(trigger('cw-mkt', msg('bea', '', { isCallLine: true }), 'dm')).toBeNull()
    expect(trigger('cw-mkt', msg('gone', 'hello'), 'dm')).toBeNull()
  })

  it('a directory without kinds fails loud instead of guessing who is a person', () => {
    expect(() =>
      coworkerTriggerFor({ coworkerId: 'cw-mkt', message: msg('bea', 'hi'), conversationKind: 'dm', people: [{ id: 'bea', name: 'Bea', email: 'b@x' }] }),
    ).toThrow(/no kind/)
  })

  it('threads: a reply answers in its thread, a channel message opens one, a DM message stays in the DM', () => {
    expect(threadRootOf({ id: 'm2', parentId: 'm1' }, 'channel')).toBe('m1')
    expect(threadRootOf({ id: 'm2', parentId: null }, 'channel')).toBe('m2')
    expect(threadRootOf({ id: 'm2', parentId: null }, 'dm')).toBeNull()
    expect(threadRootOf({ id: 'm2', parentId: 'm1' }, 'dm')).toBe('m1')
    expect(coworkerSessionId('cw', 'c', 'r')).toBe('coworker:cw:c:r')
    expect(coworkerSessionId('cw', 'c', null)).toBe('coworker:cw:c:main')
  })
})
