import { beforeEach, describe, expect, it } from 'vitest'
import type { CoworkerReplyDueInput } from '../decision-kinds'
import { MemoryCoworkerRunStore } from './run-store'
import { bindCoworkerTestHost } from './test-host'
import { CoworkerTurns, TurnPrompts, type HeardMessage } from './turns'
import { MemoryCoworkerWaitStore } from './waits'

/**
 * A direct chat with an AI co-worker answers every message (owner, 2027-01-01: "I am explicitly
 * writing in a direct message chat to an AI, and I expect an answer"). Clef's reply_due is asked only
 * where others are in the conversation too. Here Clef says no_reply to everything.
 */

let members: string[]
let conversationKind: 'dm' | 'channel'
let asked: CoworkerReplyDueInput[]
let posted: string[]
let thread: HeardMessage[]
let turns: CoworkerTurns
let replyDue: (input: CoworkerReplyDueInput) => Promise<boolean>

beforeEach(() => {
  bindCoworkerTestHost({ modelFailures: { facing: (d: string) => d, emptyReply: () => null, noText: () => 'no text' } } as never)
  members = ['mia', 'olga']
  conversationKind = 'dm'
  asked = []
  posted = []
  thread = []
  replyDue = async (input) => {
    asked.push(input)
    return false
  }
  const person = (id: string, kind: 'human' | 'coworker') => ({ id, name: id, email: kind === 'coworker' ? `${id}.${id}@coworker.invalid` : `${id}@k.co`, kind })
  const view = {
    id: 'mia', name: 'mia', slug: 'mia', title: 'Marketing', lens: 'Lens', accountabilities: [], agentId: 'coworker-mia', enabled: true, removedAt: null, dailyCapUsd: 5,
    accountableHuman: { id: 'olga', name: 'olga', reason: 'chain' }, accountableHumans: [{ id: 'olga', name: 'olga', reason: 'chain' }], reportsToUserId: 'olga', reportsToUserIds: ['olga'],
  }
  const runs = new MemoryCoworkerRunStore()
  turns = new CoworkerTurns({
    aiSource: async () => 'byok',
    runs,
    waits: new MemoryCoworkerWaitStore(runs),
    prompts: new TurnPrompts(),
    messages: {
      getConversation: async (id: string) => ({ id, kind: conversationKind, name: conversationKind === 'dm' ? null : 'launch', private: false, archived: false }),
      getMessage: async (id: string) => thread.find((m) => m.id === id) ?? null,
      memberIds: async () => members,
      listPeople: async () => [person('mia', 'coworker'), person('olga', 'human'), person('bea', 'human')],
      canUse: async () => true,
      listMessages: async () => ({ messages: thread, hasMore: false }),
      listThread: async () => ({ parent: thread[0]!, replies: thread.slice(1) }),
    } as never,
    coworkers: { get: async () => view as never, orgChart: async () => ({ people: [] }) },
    company: async () => ({ name: 'K', profile: null, brandVoice: null }),
    agents: { reload: async () => {}, dispatch: async () => `answer ${posted.length + 1}` },
    typing: () => () => {},
    post: async (coworkerId, p) => {
      posted.push(p.body)
      return { id: message(coworkerId, p.body, p.parentId).id }
    },
    replyDue: (input) => replyDue(input),
    turnCost: async () => 0,
    inTrace: (_id, fn) => fn(),
    rhythms: { get: async () => null },
    tasks: { get: async () => null, comment: async () => {} },
    noticing: {
      matter: async () => null,
      read: async () => null,
      tell: async () => {
        throw new Error('no matter in this spec')
      },
    },
    learning: { saveSteps: async () => {}, finished: async () => null, learn: async () => {} },
  })
})

function message(authorId: string, body: string, parentId: string | null = null): HeardMessage {
  const m = { id: `m${thread.length}`, conversationId: 'c1', authorId, body, parentId, deleted: false, call: null, createdAt: new Date(Date.UTC(2027, 0, 1, 13, 0, thread.length)).toISOString() } as HeardMessage
  thread.push(m)
  return m
}
const say = async (body: string, parentId: string | null = null) => {
  await turns.onMessage('mia', message('olga', body, parentId))
  await turns.idle()
}

describe('a direct chat with an AI co-worker', () => {
  it('answers every message; Clef is not asked', async () => {
    for (const body of ["Yeah, yeah, yeah, it's the one.", 'read it!', 'hello?', 'hi', 'thanks']) await say(body)
    expect(posted).toHaveLength(5)
    expect(asked).toEqual([])
  })

  it('answers a reply in a thread of it too', async () => {
    const root = message('mia', 'Is this the file?')
    await say('yes', root.id)
    expect(posted).toHaveLength(1)
    expect(asked).toEqual([])
  })

  it('answers when Clef is down', async () => {
    replyDue = async () => {
      throw new Error('Clef is down')
    }
    await say('hi')
    expect(posted).toHaveLength(1)
  })
})

describe('where others are in the conversation too', () => {
  it('a group chat: Clef decides whether the message calls for its reply', async () => {
    members = ['mia', 'olga', 'bea']
    await say('Summary of today: all done.')
    expect(asked).toMatchObject([{ message: { trigger: 'dm' } }])
    expect(posted).toEqual([])
  })

  it('a channel: an @mention in a summary gets no reply when none is due', async () => {
    conversationKind = 'channel'
    await say('Summary for @mia: all done.')
    expect(asked).toMatchObject([{ message: { trigger: 'mention' } }])
    expect(posted).toEqual([])
  })
})
