import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { dbCoworkerRunStore } from './db-run-store'
import { dbCoworkerWaitStore } from './db-wait-store'
import type { CoworkerRunRow } from './run-store'
import { moduleSchema } from './test-schema'
import { newWait, WAKE_LIMIT } from './waits'

/**
 * The wait store against real Postgres, in a schema of its own (test-schema.ts). Skipped without DATABASE_URL.
 */

const url = process.env.DATABASE_URL?.trim()

describe.skipIf(!url)('co-worker wait store (Postgres)', () => {
  let schema: Awaited<ReturnType<typeof moduleSchema>>
  const waits = dbCoworkerWaitStore(async () => schema.db)
  const runs = dbCoworkerRunStore(async () => schema.db)
  const now = new Date()

  beforeAll(async () => {
    schema = await moduleSchema(url!, 'coworker_wait_spec')
  })
  afterAll(() => schema.drop())

  let n = 0
  async function endedRun(): Promise<CoworkerRunRow> {
    n += 1
    const uuid = `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
    const run = await runs.enqueue({
      coworkerUserId: 'mia', triggerKind: 'mention', conversationId: uuid, threadRootId: uuid, triggerMessageId: uuid, requestedByUserId: 'bea',
      triggeredAt: now, rhythmId: null, taskId: null, triggerKey: null, delegationChain: [],
    })
    await runs.update(run!.id, { status: 'done', startedAt: now, endedAt: now })
    return (await runs.get(run!.id))!
  }

  it('two processes, one event: it fires once and is released once, with one queued run', async () => {
    const run = await endedRun()
    const wait = await waits.add(newWait(run, `s${n}`, { kind: 'approval', approvalId: 'a1', tool: 'x.y' }, now))
    expect((await waits.add(newWait(run, `s${n}`, { kind: 'approval', approvalId: 'a1', tool: 'x.y' }, now))).id).toBe(wait.id)
    const fired = await Promise.all([waits.fire({ approvalId: 'a1' }, 'approved', now), waits.fire({ approvalId: 'a1' }, 'approved', now)])
    expect(fired.flat()).toHaveLength(1)
    const released = await Promise.all([waits.release(wait.id, now, WAKE_LIMIT), waits.release(wait.id, now, WAKE_LIMIT)])
    expect(released.filter(Boolean)).toHaveLength(1)
    const queued = released.find(Boolean)!
    expect(await waits.wokenBy(queued.id)).toMatchObject([{ id: wait.id, status: 'woken', outcome: 'approved' }])
    const again = await waits.requeue(queued, now)
    expect(await waits.requeue(queued, now)).toBeNull()
    expect(await waits.wokenBy(again!.id)).toHaveLength(1)
    expect((await runs.previousTurn(queued))?.id).toBe(run.id)
  })

  it('stays fired while the run that made it still runs', async () => {
    const run = await endedRun()
    await runs.update(run.id, { status: 'running' })
    const wait = await waits.add(newWait(run, `s${n}`, { kind: 'date', note: 'n', until: now }, now))
    expect((await waits.listDue(now)).map((w) => w.id)).toContain(wait.id)
    await waits.fire({ id: wait.id }, 'date', now)
    expect(await waits.release(wait.id, now, WAKE_LIMIT)).toBeNull()
    expect(await waits.listFired(run.id)).toHaveLength(1)
    await runs.update(run.id, { status: 'done' })
    expect(await waits.release(wait.id, now, WAKE_LIMIT)).not.toBeNull()
  })

  it('a message answers the open reply wait once; Stop ends the rest and the queued turn', async () => {
    const run = await endedRun()
    await waits.add(newWait(run, `s${n}`, { kind: 'reply', note: 'n' }, now))
    const key = { conversationId: run.conversationId!, threadRootId: run.threadRootId }
    expect(await waits.hasOpenReply('mia', key)).toBe(true)
    const message = (id: string) => ({
      coworkerUserId: 'mia', triggerKind: 'mention' as const, ...key, triggerMessageId: id, requestedByUserId: 'bea', triggeredAt: new Date(now.getTime() + 1000),
      rhythmId: null, taskId: null, triggerKey: null, delegationChain: [],
    })
    expect(await waits.wakeWithMessage(message('00000000-0000-4000-9000-000000000001'), now)).not.toBeNull()
    expect(await waits.wakeWithMessage(message('00000000-0000-4000-9000-000000000002'), now)).toBeNull()

    const date = await waits.add(newWait(run, `s${n}`, { kind: 'date', note: 'n', until: now }, now))
    await waits.fire({ id: date.id }, 'date', now)
    const queued = await waits.release(date.id, now, WAKE_LIMIT)
    expect(await waits.stopJob(date.jobId, now)).toEqual([])
    expect(await runs.get(queued!.id)).toMatchObject({ status: 'stopped' })
    expect(await waits.stopJob(date.jobId, now)).toBeNull()
  })

  it('a sign-in: only this co-worker’s, only one asked for before the browser came back; what fired it is remembered', async () => {
    const run = await endedRun()
    await waits.add(newWait(run, `s${n}`, { kind: 'sign_in', note: 'n' }, now))
    expect(await waits.fire({ signInOf: 'gus', by: now }, 'signed_in', now)).toEqual([])
    expect(await waits.fire({ signInOf: 'mia', by: new Date(now.getTime() - 1000) }, 'signed_in', now)).toEqual([])
    expect(await waits.fire({ signInOf: 'mia', by: now }, 'signed_in', now, 'e1')).toHaveLength(1)
    expect(await waits.wasFiredBy('e1')).toBe(true)
    expect(await waits.wasFiredBy('e2')).toBe(false)
  })

  it('a question nobody got waits for no reply', async () => {
    const run = await endedRun()
    await waits.add(newWait(run, `s${n}`, { kind: 'reply', note: 'n' }, now))
    await waits.dropReplies(run.id, now)
    expect(await waits.hasOpenReply('mia', { conversationId: run.conversationId!, threadRootId: run.threadRootId })).toBe(false)
  })
})
