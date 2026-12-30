import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { dbCoworkerEventStores } from './db-event-store'
import { dbMatterStore } from './db-matter-store'
import { dbCoworkerRunStore } from './db-run-store'
import { eventRun } from './events'
import { DEFAULT_DAILY_EVENT_RUNS, utcDay } from './matters'
import { moduleSchema } from './test-schema'

/** Matters, the daily limit and the switches against real Postgres. Skipped without DATABASE_URL. */

const url = process.env.DATABASE_URL?.trim()

describe.skipIf(!url)('noticing (Postgres)', () => {
  let schema: Awaited<ReturnType<typeof moduleSchema>>
  const db = async () => schema.db
  const matters = dbMatterStore(db)
  const runs = dbCoworkerRunStore(db)
  const now = new Date()

  beforeAll(async () => {
    schema = await moduleSchema(url!, 'coworker_matter_spec')
  })
  afterAll(() => schema.drop())

  it('one matter per subject; two processes that deliver tell it once', async () => {
    const [a, b] = await Promise.all([matters.about('mia', 'shared_mail', 't1', now), matters.about('mia', 'shared_mail', 't1', now)])
    expect(a.id).toBe(b.id)
    expect(await matters.hold(a.id, 'text', now, null)).toBe(true)
    expect((await matters.listDue(now)).map((m) => m.id)).toEqual([a.id])
    const taken = await Promise.all([matters.take(a.id, 'olga', now), matters.take(a.id, 'olga', now)])
    expect(taken.filter(Boolean)).toHaveLength(1)
    const told = (await matters.get(a.id))!
    expect(told).toMatchObject({ toldText: 'text', toldTo: 'olga', heldText: null })
    // A text decided on before that was told does not go through; one that knows of it does.
    expect(await matters.hold(a.id, 'stale', now, null)).toBe(false)
    expect(await matters.hold(a.id, 'new', now, told.toldAt)).toBe(true)
    const before = (await matters.take(a.id, 'olga', now))!
    await matters.putBack(before, new Date(now.getTime() + 1000))
    expect(await matters.get(a.id)).toMatchObject({ toldText: 'text', heldText: 'new' })
  })

  it('closed: holds nothing and stays closed', async () => {
    const m = await matters.about('mia', 'crm', 'r1', now)
    await matters.hold(m.id, 'text', now, null)
    expect(await matters.close(m.id, 'olga', now)).toMatchObject({ status: 'closed', heldText: null, closedBy: 'olga' })
    expect(await matters.close(m.id, 'olga', now)).toBeNull()
    expect(await matters.hold(m.id, 'more', now, null)).toBe(false)
    expect(await matters.closedFor('crm', 'r1')).toEqual(['mia'])
  })

  it('the daily limit holds when events come at once', async () => {
    expect(await matters.dailyLimit('mia')).toBe(DEFAULT_DAILY_EVENT_RUNS)
    await matters.setDailyLimit('mia', 2, 'olga', now)
    expect(await matters.dailyLimit('mia')).toBe(2)
    const m = await matters.about('mia', 'crm', 'r2', now)
    const queue = (id: string) =>
      runs.enqueueEvent(
        eventRun('mia', { kind: 'crm', id, subjectId: 'r2', body: '', at: now.toISOString() }, now, { matterId: m.id, conversationId: '00000000-0000-4000-8000-000000000001' }),
        2,
        utcDay(now),
      )
    const out = await Promise.all(['e1', 'e2', 'e3', 'e4'].map(queue))
    expect(out.filter((r) => r === 'limit')).toHaveLength(2)
    expect(await runs.countEvents('mia', utcDay(now))).toBe(2)
  })

  it('a switch from the trial before counts as off until an admin sets it again', async () => {
    await schema.sql`insert into coworker_event_subscription (coworker_user_id, event_kind, created_by) values ('old', 'channel_message', 'olga')`
    const events = dbCoworkerEventStores(db)
    expect(await events.list('old')).toEqual([])
    expect(await events.subscribers('channel_message')).toEqual([])
    await events.set('old', ['channel_message', 'crm'], 'olga', now)
    expect((await events.list('old')).sort()).toEqual(['channel_message', 'crm'])
  })
})
