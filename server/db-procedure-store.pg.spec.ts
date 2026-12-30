import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { dbProcedureStore } from './db-procedure-store'
import { dbCoworkerRunStore } from './db-run-store'
import { moduleSchema } from './test-schema'

/** Procedures, their versions and the runs' steps against real Postgres. Skipped without DATABASE_URL. */

const url = process.env.DATABASE_URL?.trim()
const text = { name: 'Offer', whenToUse: 'A customer asks', steps: '1. Read', pitfalls: '', howToCheck: 'Look' }

describe.skipIf(!url)('procedures (Postgres)', () => {
  let schema: Awaited<ReturnType<typeof moduleSchema>>
  const store = dbProcedureStore(async () => schema.db)
  const at = (min: number) => new Date(Date.UTC(2026, 11, 30, 9, min))

  beforeAll(async () => {
    schema = await moduleSchema(url!, 'coworker_procedure_spec')
  })
  afterAll(() => schema.drop())

  it('the highest version counts, one of two changes at once goes through, and earlier ones stay', async () => {
    const id = await store.create(text, at(0))
    const other = await store.create({ ...text, name: 'Other' }, at(1))
    const both = await Promise.all([1, 2].map((n) => store.addVersion(id, 1, { ...text, steps: `v${n}`, byPerson: true }, at(2))))
    expect(both.filter(Boolean)).toHaveLength(1)
    expect(await store.addVersion(id, 1, { ...text, byPerson: false }, at(3))).toBe(false)
    expect((await store.versions(id)).map((v) => v.number)).toEqual([2, 1])
    expect(await store.get(id)).toMatchObject({ enabled: true, current: { number: 2, byPerson: true } })
    expect((await store.list()).map((r) => r.id)).toEqual([id, other])
    await store.setEnabled(id, false)
    expect(await store.get(id)).toMatchObject({ enabled: false })
  })

  it('keeps the steps with their run', async () => {
    const run = await dbCoworkerRunStore(async () => schema.db).enqueue({
      coworkerUserId: 'mia', triggerKind: 'mention', conversationId: null, threadRootId: null, triggerMessageId: null, requestedByUserId: 'olga',
      triggeredAt: at(0), rhythmId: null, taskId: null, triggerKey: null, delegationChain: [],
    })
    const steps = [{ tool: 'crm.record_get', failed: false }]
    await store.saveSteps(run!.id, steps)
    expect(await store.stepsOf([run!.id])).toEqual(steps)
  })
})
