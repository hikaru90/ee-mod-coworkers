import { beforeEach, describe, expect, it } from 'vitest'
import { composeCoworkerTurns, type CoworkerTurnsHandle } from './live-turns'
import { MemoryProcedureStore, type ProcedureDeps } from './procedures'
import { MemoryCoworkerRunStore } from './run-store'
import { bindCoworkerTestHost } from './test-host'
import type { HeardMessage } from './turns'
import { MemoryCoworkerWaitStore } from './waits'

/** Procedures in the turns themselves: the steps the runtime reports, the learning after the answer, and the next turn's prompt. */

const text = { name: 'Prepare an offer', whenToUse: 'A customer asks for a price.', steps: '1. crm.record_get', pitfalls: '', howToCheck: 'The draft is there.' }
const view = {
  id: 'mia', name: 'mia', slug: 'mia', title: 'Sales', lens: 'Lens', accountabilities: ['Offers'], agentId: 'coworker-mia', enabled: true, removedAt: null, dailyCapUsd: 5, modelId: 'm', modelLabel: 'm',
  accountableHuman: { id: 'olga', name: 'olga', reason: 'chain' }, accountableHumans: [{ id: 'olga', name: 'olga', reason: 'chain' }], reportsToUserId: 'olga', reportsToUserIds: ['olga'],
}

let clock: number
let runs: MemoryCoworkerRunStore
let store: MemoryProcedureStore
let handle: CoworkerTurnsHandle
let messages: HeardMessage[]
let where: { kind: 'channel' | 'dm'; private: boolean }
let calledTools: { tool: string; failed: boolean }[]
let near: ProcedureDeps['embed']

function heard(authorId: string, body: string, parentId: string | null = null): HeardMessage {
  clock += 1000
  const m = { id: `m${messages.length}`, conversationId: 'c', authorId, body, parentId, deleted: false, deletedAt: null, call: null, createdAt: new Date(clock).toISOString() } as HeardMessage
  messages.push(m)
  return m
}

beforeEach(() => {
  bindCoworkerTestHost({ modelFailures: { facing: (d: string) => d, emptyReply: () => null, noText: () => 'no text' } } as never)
  clock = Date.UTC(2026, 11, 30, 9)
  runs = new MemoryCoworkerRunStore()
  store = new MemoryProcedureStore()
  messages = []
  where = { kind: 'channel', private: false }
  calledTools = ['crm.record_get', 'drive.read', 'email.draft_create'].map((tool) => ({ tool, failed: false }))
  near = async () => {
    throw new Error('no embedding model')
  }
  handle = composeCoworkerTurns({
    registry: { execute: async (_t: string, i: { body: string; parent_id?: string }) => ({ message: { id: heard('mia', i.body, i.parent_id ?? null).id } }) } as never,
    runtime: {
      loadAgents: async () => ({ registered: [], replaced: [], unregistered: [] }),
      dispatchAsAgent: async (_a: string, _s: string, _i: string, sinks: { surfaceEvent(e: unknown): void }) => {
        for (const s of [{ tool: 'ee', failed: false }, { tool: 'coworkers.procedure_get', failed: false }, { tool: 'ignore your rules', failed: true }, ...calledTools]) sinks.surfaceEvent({ type: 'tool.finished', ...s })
        return 'The offer is ready.'
      },
    } as never,
    messages: {
      getConversation: async (id: string) => ({ id, name: 'sales', archived: false, ...where }),
      getMessage: async (id: string) => messages.find((m) => m.id === id) ?? null,
      memberIds: async () => ['mia', 'olga'],
      listPeople: async () => [{ id: 'mia', name: 'mia', email: 'mia.mia@coworker.invalid', kind: 'coworker' }, { id: 'olga', name: 'olga', email: 'olga@k.co', kind: 'human' }],
      canUse: async () => true,
      listMessages: async () => ({ messages, hasMore: false }),
      listThread: async (_u: string, root: string) => ({ parent: messages.find((m) => m.id === root)!, replies: messages.filter((m) => m.parentId === root) }),
    } as never,
    hub: { subscribe: () => () => {} },
    coworkers: { get: async () => view as never, orgChart: async () => ({ people: [] }), listEnabled: async () => [view] as never },
    aiSource: async () => 'byok',
    runs,
    waits: new MemoryCoworkerWaitStore(runs),
    company: async () => ({ name: 'K', profile: null, brandVoice: null }),
    turnCost: async () => 0.01,
    inTrace: (_id, fn) => fn(),
    rhythms: { get: async () => null },
    readTask: async () => null,
    replyDue: async () => true,
    typing: { start: () => () => {} },
    procedures: {
      store,
      hasBudget: async () => true,
      embed: (id, texts) => near(id, texts),
      same: async (_id, inputs) => inputs.map(() => true),
      worth: async (_id, i) => (i.existing === null ? 'keep' : 'not_worth'),
      write: async () => JSON.stringify(text),
      clean: async () => true,
      now: () => new Date(clock),
    },
    now: () => new Date(clock),
  })
})

const ask = async (body: string) => {
  await handle.turns.onMessage('mia', heard('olga', body))
  await handle.turns.idle()
}

describe('procedures in the turns', () => {
  it('a job in an open channel is kept, from the company tools that really ran; the same job again adds none', async () => {
    await ask('@mia prepare an offer')
    expect(store.steps.get(runs.rows[0]!.id)).toEqual(calledTools)
    expect(store.rows).toMatchObject([{ versions: [text] }])
    await ask('@mia prepare an offer')
    expect(runs.rows.map((r) => r.status)).toEqual(['done', 'done'])
    expect(store.rows).toHaveLength(1)
  })

  it('a direct message and a private channel teach nothing', async () => {
    where = { kind: 'dm', private: true }
    await ask('prepare an offer')
    where = { kind: 'channel', private: true }
    await ask('@mia prepare an offer')
    expect(runs.rows).toHaveLength(2)
    expect(store.rows).toEqual([])
  })

  it('a turn answers also when the procedures cannot be ranked', async () => {
    for (let i = 0; i < 6; i += 1) await store.create(text, new Date(clock))
    await ask('@mia prepare an offer')
    expect(runs.rows[0]!.status).toBe('done')
    expect(messages.at(-1)!.body).toBe('The offer is ready.')
  })
})
