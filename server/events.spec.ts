import { describe, expect, it } from 'vitest'
import { coworkerEventMine } from '../decision-kinds'
import { channelMessageEvent, type ChannelMessageEvent, type CoworkerEventMineInput } from './events'
import type { Conversation, Person } from './messages-types'
import type { HeardMessage } from './turns'
import { coworkerEmail } from './service'

/**
 * C7 · event reactions (plan/phase-ai-coworkers.md §8): which messages are a co-worker's events
 * (structure) and what the coworkers.event_mine kind asks Clef and logs. The router through the
 * core's decideMany, and the source over a live Messages, are specced in the core against the
 * locked bundles.
 */

const people: Person[] = [
  { id: 'bea', name: 'Bea Member', email: 'bea@co.test', kind: 'human' },
  { id: 'cw-mkt', name: 'Marketing', email: coworkerEmail('marketing', 'cw-mkt'), kind: 'coworker' },
  { id: 'cw-gtm', name: 'GTM', email: coworkerEmail('gtm', 'cw-gtm'), kind: 'coworker' },
]
const channel: Conversation = {
  id: 'c-launch',
  kind: 'channel',
  name: 'launch',
  topic: '',
  private: false,
  archived: false,
  dmKey: null,
  createdBy: 'bea',
  createdAt: new Date('2026-11-23T08:00:00Z'),
}
const heard = (over: Partial<HeardMessage> = {}): HeardMessage => ({
  id: 'm1',
  conversationId: channel.id,
  authorId: 'bea',
  body: 'We need the launch post drafted by Friday.',
  parentId: null,
  deleted: false,
  call: null,
  createdAt: '2026-11-23T09:00:00.000Z',
  ...over,
})
const eventFor = (coworkerId: string, message: HeardMessage, over: Partial<Parameters<typeof channelMessageEvent>[0]> = {}) =>
  channelMessageEvent({ coworkerId, message, conversation: channel, people, isMember: true, canRead: true, ...over })


const ev = (id: string, body = 'We need the launch post drafted by Friday.') => eventFor('cw-mkt', heard({ id, body }))!

describe('channelMessageEvent (pure): which new messages are a co-worker’s events', () => {
  it('a person’s message in a channel the co-worker is a member of and may read, not @mentioning it', () => {
    const e = eventFor('cw-mkt', heard())
    expect(e).toMatchObject({ kind: 'channel_message', id: 'm1', conversationId: 'c-launch', channelName: 'launch', threadRootId: 'm1', isReply: false, authorId: 'bea', authorName: 'Bea Member' })
    expect(eventFor('cw-mkt', heard({ id: 'r1', parentId: 'm1' }))).toMatchObject({ threadRootId: 'm1', isReply: true })
  })

  it('not when it @mentions the co-worker (that is a C3 turn), but yes when it mentions another', () => {
    expect(eventFor('cw-mkt', heard({ body: '@marketing draft the launch post' }))).toBeNull()
    expect(eventFor('cw-mkt', heard({ body: '@gtm what is the price?' }))).not.toBeNull()
  })

  it('not by an AI co-worker, not its own, not a former member’s', () => {
    expect(eventFor('cw-mkt', heard({ authorId: 'cw-gtm' }))).toBeNull()
    expect(eventFor('cw-mkt', heard({ authorId: 'cw-mkt' }))).toBeNull()
    expect(eventFor('cw-mkt', heard({ authorId: 'gone' }))).toBeNull()
  })

  it('not outside its membership or read access, not in a DM or an archived channel', () => {
    expect(eventFor('cw-mkt', heard(), { isMember: false })).toBeNull()
    expect(eventFor('cw-mkt', heard(), { canRead: false })).toBeNull()
    expect(eventFor('cw-mkt', heard(), { conversation: { ...channel, kind: 'dm', name: null } })).toBeNull()
    expect(eventFor('cw-mkt', heard(), { conversation: { ...channel, archived: true } })).toBeNull()
  })

  it('not a deleted message or a call line', () => {
    expect(eventFor('cw-mkt', heard({ deleted: true }))).toBeNull()
    expect(eventFor('cw-mkt', heard({ call: { outcome: 'ended', durationSeconds: 60 } as HeardMessage['call'] }))).toBeNull()
  })
})

describe('coworkers.event_mine (the kind)', () => {
  const input = (e: ChannelMessageEvent): CoworkerEventMineInput => ({
    coworker: { id: 'cw-mkt', name: 'Marketing', title: 'Marketing Manager', accountabilities: ['Launch communication'], lens: 'On brand?', accountableHumanId: 'bea' },
    event: e,
  })

  it('routed (batch): the event is the one shared state, the role card each co-worker’s question', () => {
    const batch = coworkerEventMine.batch!
    const state = batch.state(input(ev('m1')))
    expect(state).toContain('#launch')
    expect(state).toContain('We need the launch post drafted by Friday.')
    expect(state).not.toContain('Marketing Manager')
    expect(batch.state({ ...input(ev('m1')), coworker: { ...input(ev('m1')).coworker, id: 'cw-gtm', title: 'GTM Lead' } })).toBe(state)
    const question = batch.question(input(ev('m1')))
    expect(question).toContain('Title: Marketing Manager')
    expect(question).toContain('- Launch communication')
    expect(question).not.toContain('Friday')
  })

  it('Clef reads the role card and the event', () => {
    const state = coworkerEventMine.state(input(ev('m1')))
    expect(state).toContain('Title: Marketing Manager')
    expect(state).toContain('- Launch communication')
    expect(state).toContain('Lens: On brand?')
    expect(state).toContain('#launch')
    expect(state).toContain('We need the launch post drafted by Friday.')
  })

  it('the log keeps metadata and a short excerpt for a public channel, and no text at all for a private one', () => {
    const pub = coworkerEventMine.logInput(input(ev('m1', 'x'.repeat(500))))
    expect(pub).toMatchObject({ coworkerUserId: 'cw-mkt', eventKind: 'channel_message', eventId: 'm1', conversationId: 'c-launch', channel: 'launch', privateChannel: false, bodyChars: 500 })
    expect((pub.excerpt as string).length).toBeLessThanOrEqual(201)
    const priv = coworkerEventMine.logInput(input({ ...ev('m2', 'secret salary numbers'), privateChannel: true }))
    expect(priv).not.toHaveProperty('excerpt')
    expect(JSON.stringify(priv)).not.toContain('salary')
  })
})

