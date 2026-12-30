import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ToolContext } from 'eigen-sdk/official'
import { deliverTestEvent, officialTestContext } from 'eigen-sdk/official/test-kernel'
import { jobEntries, stopJob, waitForJob, type JobDeps } from './jobs'
import { MemoryCoworkerRunStore, type CoworkerRunRow } from './run-store'
import { bindCoworkerTestHost } from './test-host'
import { CoworkerTurns, TurnPrompts, type CoworkerAgents, type HeardMessage } from './turns'
import { MemoryCoworkerWaitStore, tickWaits, wake, WAKE_LIMIT, type ApprovalState, type WakeDeps } from './waits'

/**
 * A job that waits and goes on by itself, through the real turns over memory stores: a small DM and
 * channel with one co-worker (Mia), its accountable human (Olga) and Bea; the model is a script.
 */

const live = vi.hoisted(() => ({ deps: null as WakeDeps | null }))
vi.mock('./wait-live', () => ({ liveWakeDeps: async () => live.deps }))
const { coworkerKernelEvents } = await import('./kernel-events')

const DAY = 86_400_000
type Options = Parameters<CoworkerAgents['dispatch']>[3]
type Script = (sessionId: string, options: Options) => string | Promise<string>
type Msg = HeardMessage & { deletedAt: null }

let clock: number
let runs: MemoryCoworkerRunStore
let waits: MemoryCoworkerWaitStore
let turns: CoworkerTurns
let script: Script
let approvals: ApprovalState[]
let posted: string[]
let calls: { sessionId: string; input: string; prompt: string }[]
let thread: Msg[]

const now = () => new Date(clock)
const CHANNEL = 'c1'

function message(authorId: string, body: string, id = `m${thread.length}`): Msg {
  clock += 1000
  const m = { id, conversationId: CHANNEL, authorId, body, parentId: thread.length ? thread[0]!.id : null, deleted: false, deletedAt: null, call: null, createdAt: now().toISOString() } as Msg
  thread.push(m)
  return m
}

/** A process: its own turns over the same stores (a second one = after a restart). */
function startProcess(): CoworkerTurns {
  const person = (id: string, kind: 'human' | 'coworker') => ({ id, name: id, email: kind === 'coworker' ? `${id}.${id}@coworker.invalid` : `${id}@k.co`, kind })
  const view = {
    id: 'mia', name: 'mia', slug: 'mia', title: 'Marketing', lens: 'Lens', accountabilities: [], agentId: 'coworker-mia', enabled: true, removedAt: null, dailyCapUsd: 5,
    accountableHuman: { id: 'olga', name: 'olga', reason: 'chain' }, accountableHumans: [{ id: 'olga', name: 'olga', reason: 'chain' }], reportsToUserId: 'olga', reportsToUserIds: ['olga'],
  }
  const prompts = new TurnPrompts()
  return new CoworkerTurns({
    aiSource: async () => 'byok',
    runs,
    waits,
    prompts,
    messages: {
      getConversation: async (id: string) => ({ id, kind: 'channel', name: 'launch', private: false, archived: false }),
      getMessage: async (id: string) => thread.find((m) => m.id === id) ?? null,
      memberIds: async () => ['mia', 'olga', 'bea'],
      listPeople: async () => [person('mia', 'coworker'), person('olga', 'human'), person('bea', 'human')],
      canUse: async () => true,
      listMessages: async () => ({ messages: thread, hasMore: false }),
      listThread: async () => ({ parent: thread[0]!, replies: thread.slice(1) }),
    } as never,
    coworkers: { get: async () => view as never, orgChart: async () => ({ people: [] }) },
    company: async () => ({ name: 'K', profile: null, brandVoice: null }),
    agents: {
      reload: async () => {},
      dispatch: async (_agentId, sessionId, input, options) => {
        clock += 1000
        calls.push({ sessionId, input, prompt: prompts.get(sessionId) })
        return script(sessionId, options)
      },
    },
    typing: () => () => {},
    post: async (coworkerId, p) => {
      posted.push(p.body)
      return { id: message(coworkerId, p.body).id }
    },
    replyDue: async () => true,
    turnCost: async () => 0,
    inTrace: (_id, fn) => fn(),
    rhythms: { get: async () => null },
    tasks: { get: async () => null, comment: async () => {} },
    // Nothing here is noticed: that is noticing.spec.ts.
    noticing: {
      matter: async () => null,
      read: async () => null,
      tell: async () => {
        throw new Error('no matter in this spec')
      },
    },
    // Nor learned: that is procedure-turns.spec.ts.
    procedures: { near: async () => [], saveSteps: async () => {}, finished: async () => null, learn: async () => {} },
    now,
  })
}

const wakeDeps = (): WakeDeps => ({ waits, start: (run: CoworkerRunRow) => void turns.start(run), now })
const tick = () => tickWaits({ ...wakeDeps(), approvals: async (status) => approvals.filter((a) => !status || a.status === status) })
const ask = async (body = '@mia send it') => {
  await turns.onMessage('mia', message('bea', body))
  await turns.idle()
}
const toolCtx = (id: string, kind: 'coworker' | 'human', sessionId?: string): ToolContext => ({
  principal: { id, kind, roles: ['member'] },
  requestId: 'r',
  ...(sessionId ? { conversation: { agentId: 'coworker-mia', sessionId } } : {}),
})
let denied: string[]
const jobDeps = (): JobDeps => ({
  waits,
  activeRun: (s) => turns.activeRun(s),
  mailThread: async () => ({ threadId: 'mail-1', newestId: 'mail-a' }),
  denyApproval: async (_ctx, id) => void denied.push(id),
  now,
})
const waitTool = (sessionId: string, input: Parameters<typeof waitForJob>[2]) => waitForJob(jobDeps(), toolCtx('mia', 'coworker', sessionId), input)

/** The first turn asks for an approval; later ones answer. */
const needsApproval: Script = (_s, o) => {
  if (calls.length > 1) return `turn ${calls.length}`
  o.onApproval({ approvalId: 'a1', tool: 'email.mail_send' })
  return 'I asked for approval.'
}

beforeEach(() => {
  clock = Date.UTC(2026, 11, 30, 9)
  bindCoworkerTestHost({ modelFailures: { facing: (d: string) => d, emptyReply: () => null, noText: () => 'no text' } } as never)
  runs = new MemoryCoworkerRunStore()
  waits = new MemoryCoworkerWaitStore(runs)
  approvals = []
  posted = []
  calls = []
  thread = []
  denied = []
  turns = startProcess()
  live.deps = wakeDeps()
  ;(globalThis as { __eeCoworkerTurns?: unknown }).__eeCoworkerTurns = { sources: null }
})
afterEach(async () => {
  await turns.idle()
  delete (globalThis as { __eeCoworkerTurns?: unknown }).__eeCoworkerTurns
})

const deliver = (type: string, payload: unknown) => deliverTestEvent({ events: coworkerKernelEvents }, officialTestContext({ moduleId: 'coworkers' }) as never, { type, payload })

describe('a call that needs approval', () => {
  it('approved: the job goes on without a new message, in the same session; a second event wakes nothing', async () => {
    script = needsApproval
    await ask()
    expect(waits.rows).toMatchObject([{ kind: 'approval', approvalId: 'a1', status: 'open', untilIsLimit: true }])

    await deliver('approval.decided', { approvalId: 'a1', tool: 'email.mail_send', decision: 'approved', requestedBy: 'mia', decidedBy: 'olga' })
    await turns.idle()
    await deliver('approval.decided', { approvalId: 'a1', decision: 'approved' })
    await tick()
    await turns.idle()

    expect(posted).toEqual(['I asked for approval.', 'turn 2'])
    expect(calls[1]!.sessionId).toBe(calls[0]!.sessionId)
    expect(calls[1]!.prompt).toContain('Your request to run email.mail_send was approved')
    expect(calls[1]!.prompt).toContain('read the facts again before you act')
    expect(runs.rows.map((r) => r.status)).toEqual(['done', 'done'])
  })

  it('denied: the co-worker is told to adapt or stop, not to ask again', async () => {
    script = needsApproval
    await ask()
    await deliver('approval.decided', { approvalId: 'a1', decision: 'denied' })
    await turns.idle()
    expect(calls[1]!.prompt).toContain('was turned down. Do not ask for the same call again')
  })

  it('decided while the turn still runs: the next turn comes after it, not beside it', async () => {
    script = async (s, o) => {
      if (calls.length > 1) return 'second'
      o.onApproval({ approvalId: 'a1', tool: 'x.y' })
      await deliver('approval.decided', { approvalId: 'a1', decision: 'approved' })
      expect(calls).toHaveLength(1)
      expect(turns.activeRun(s)).not.toBeNull()
      return 'first'
    }
    await ask()
    await turns.idle()
    expect(posted).toEqual(['first', 'second'])
  })

  it('a restart keeps the wait, and the tick makes up for a lost event', async () => {
    script = needsApproval
    await ask()
    turns.stop()
    turns = startProcess()
    await turns.resume()
    approvals = [{ id: 'a1', status: 'pending' }]
    expect(await tick()).toEqual([])
    approvals = [{ id: 'a1', status: 'approved' }]
    expect(await tick()).toHaveLength(1)
    await turns.idle()
    expect(posted).toEqual(['I asked for approval.', 'turn 2'])
  })
})

describe('coworkers.wait', () => {
  it('a reply without an @mention continues the job once; the next message does not', async () => {
    script = async (s) => {
      if (calls.length === 1) await waitTool(s, { kind: 'reply', note: 'Need the date from Bea.' })
      return `turn ${calls.length}`
    }
    await ask()
    await turns.onMessage('mia', message('bea', 'on Friday'))
    await turns.idle()
    await turns.onMessage('mia', message('bea', 'thanks'))
    await turns.idle()
    expect(calls).toHaveLength(2)
    expect(calls[1]!.prompt).toContain('Your note to yourself: Need the date from Bea.')
    expect(waits.rows).toMatchObject([{ status: 'woken', outcome: 'reply' }])
  })

  it('a mail in the thread, or the date, wakes it; a mail elsewhere does not', async () => {
    script = async (s) => {
      if (calls.length === 1) await waitTool(s, { kind: 'mail_answer', note: 'Offer sent.', messageId: 'mail-a' })
      if (calls.length === 2) await waitTool(s, { kind: 'date', note: 'Look again.', until: new Date(clock + DAY) })
      return 'ok'
    }
    await ask()
    await deliver('email.shared_mail_received', { messageId: 'x', threadId: 'mail-2', mailboxId: 'b' })
    await turns.idle()
    expect(calls).toHaveLength(1)
    await deliver('email.shared_mail_received', { messageId: 'y', threadId: 'mail-1', mailboxId: 'b' })
    await turns.idle()
    expect(calls).toHaveLength(2)
    await tick()
    expect(calls).toHaveLength(2)
    clock += DAY
    await tick()
    await turns.idle()
    expect(calls[2]!.prompt).toContain('The time you chose has come.')
  })

  it('refuses a person, a call outside a turn, more than 30 days, and a mail that was already answered', async () => {
    const note = 'n'
    await expect(waitForJob(jobDeps(), toolCtx('bea', 'human', 's'), { kind: 'reply', note })).rejects.toMatchObject({ code: 'forbidden' })
    await expect(waitTool('no-turn', { kind: 'reply', note })).rejects.toMatchObject({ code: 'forbidden' })
    script = async (s) => {
      await expect(waitTool(s, { kind: 'date', note })).rejects.toMatchObject({ code: 'invalid_input' })
      await expect(waitTool(s, { kind: 'date', note, until: new Date(clock + 31 * DAY) })).rejects.toMatchObject({ code: 'invalid_input' })
      await expect(waitTool(s, { kind: 'mail_answer', note, messageId: 'older' })).rejects.toMatchObject({ code: 'invalid_input' })
      return 'ok'
    }
    await ask()
    expect(runs.rows[0]).toMatchObject({ status: 'done' })
    expect(waits.rows).toEqual([])
  })
})

describe('limits', () => {
  it('30 days without anything: no model call, a note, and the accountable human is told; a late event wakes nothing', async () => {
    script = needsApproval
    await ask()
    clock += 30 * DAY
    approvals = [{ id: 'a1', status: 'pending' }]
    await tick()
    await turns.idle()
    expect(calls).toHaveLength(1)
    expect(posted.at(-1)).toContain('I waited 30 days here')
    expect(runs.rows.at(-1)).toMatchObject({ status: 'stopped', stopReason: null, error: 'nothing came within 30 days' })
    expect(await runs.openNotices('olga')).toHaveLength(1)
    await deliver('approval.decided', { approvalId: 'a1', decision: 'approved' })
    await turns.idle()
    expect(calls).toHaveLength(1)
  })

  it('a job wakes itself 20 times at most, past the thread budget, then reports', async () => {
    script = async (s) => {
      await waitTool(s, { kind: 'date', note: 'again', until: new Date(clock + 60_000) })
      return 'not yet'
    }
    await ask()
    for (let i = 0; i <= WAKE_LIMIT + 1; i++) {
      clock += 120_000
      await tick()
      await turns.idle()
    }
    expect(calls).toHaveLength(1 + WAKE_LIMIT)
    expect(posted.at(-1)).toContain('I picked this up 20 times')
    expect(await runs.openNotices('olga')).toHaveLength(1)
  })
})

describe('an interrupted turn', () => {
  it('a continued job whose process died is tried once more and told to check first', async () => {
    script = needsApproval
    await ask()
    // Another process took the wake run and died in it.
    const [run] = await wake({ waits, start: () => {}, now }, { approvalId: 'a1' }, 'approved')
    clock += 1000
    await runs.update(run!.id, { status: 'running', startedAt: now(), heartbeatAt: now() })
    clock += 600_000
    await turns.resume()
    await turns.idle()
    expect(calls).toHaveLength(2)
    expect(calls[1]!.prompt).toContain('was approved')
    expect(calls[1]!.prompt).toContain('it may or may not have happened')
    expect(posted.join()).not.toContain('was interrupted')
  })
})

describe('jobs as a reader sees and stops them', () => {
  const admin = { id: 'olga', role: 'owner', kind: 'person' } as const

  it('place, tool and note only where the reader may look', async () => {
    script = needsApproval
    await ask()
    const rows = await waits.listLive('mia')
    expect(jobEntries(rows, new Set([CHANNEL]), 'bea')).toMatchObject([{ hidden: false, threadUrl: `/messages?c=${CHANNEL}&t=m0`, waits: [{ tool: 'email.mail_send' }] }])
    const [hidden] = jobEntries(rows, new Set(), 'carl')
    expect(hidden).toMatchObject({ hidden: true, threadUrl: null, waits: [{ kind: 'approval', tool: null, note: null }] })
    expect(JSON.stringify(hidden)).not.toContain(CHANNEL)
  })

  it('Stop ends the job and turns its approval down; nothing wakes it after', async () => {
    script = needsApproval
    await ask()
    const jobId = waits.rows[0]!.jobId
    await expect(stopJob(jobDeps(), { id: 'bea', role: 'member', kind: 'person' }, toolCtx('bea', 'human'), jobId)).rejects.toMatchObject({ code: 'forbidden' })
    expect(await stopJob(jobDeps(), admin, toolCtx('olga', 'human'), jobId)).toEqual({ jobId, stopped: true, approvalsLeftOpen: [] })
    expect(denied).toEqual(['a1'])
    await deliver('approval.decided', { approvalId: 'a1', decision: 'denied' })
    await turns.idle()
    expect(calls).toHaveLength(1)
    await expect(stopJob(jobDeps(), admin, toolCtx('olga', 'human'), jobId)).rejects.toMatchObject({ code: 'not_found' })
  })
})
