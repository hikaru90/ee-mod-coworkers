import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { CoworkerProcedureToAdopt } from 'eigen-sdk/official'
import { coworkerProcedure, coworkerProcedureVersion } from '../schema'
import { dbRunStepStore, moveProcedures } from './db-run-steps'
import { dbCoworkerRunStore } from './db-run-store'
import { moduleSchema } from './test-schema'

/** The runs' steps, and the move of the old procedures into the company's skills, against real Postgres. Skipped without DATABASE_URL. */

const url = process.env.DATABASE_URL?.trim()
const text = { name: 'Offer', whenToUse: 'A customer asks', steps: '1. Read', pitfalls: '', howToCheck: 'Look' }

describe.skipIf(!url)('learning (Postgres)', () => {
  let schema: Awaited<ReturnType<typeof moduleSchema>>
  const store = dbRunStepStore(async () => schema.db)
  const at = (min: number) => new Date(Date.UTC(2026, 11, 30, 9, min))

  beforeAll(async () => {
    schema = await moduleSchema(url!, 'coworker_procedure_spec')
  })
  afterAll(() => schema.drop())

  it('moves each procedure once, with every version; a failed move leaves it here', async () => {
    const [row] = await schema.db.insert(coworkerProcedure).values({ enabled: true, createdAt: at(0) }).returning()
    await schema.db.insert(coworkerProcedureVersion).values([
      { ...text, procedureId: row!.id, number: 1, byPerson: false, createdAt: at(0) },
      { ...text, pitfalls: 'Ask for the due day', procedureId: row!.id, number: 2, byPerson: true, createdAt: at(1) },
    ])
    const headings = { pitfalls: 'Pitfalls', howToCheck: 'Check' }
    await expect(moveProcedures(schema.db, { adopt: async () => Promise.reject(new Error('no')) }, headings)).rejects.toThrow('no')
    const taken: CoworkerProcedureToAdopt[] = []
    const skills = { adopt: async (p: readonly CoworkerProcedureToAdopt[]) => void taken.push(...p) }
    expect(await moveProcedures(schema.db, skills, headings)).toBe(1)
    expect(await moveProcedures(schema.db, skills, headings)).toBe(0)
    expect(taken).toEqual([
      {
        id: row!.id,
        enabled: true,
        versions: [
          { name: 'Offer', whenToUse: 'A customer asks', instructions: '1. Read\n\n## Check\n\nLook', number: 1, byPerson: false, createdAt: at(0) },
          { name: 'Offer', whenToUse: 'A customer asks', instructions: '1. Read\n\n## Pitfalls\n\nAsk for the due day\n\n## Check\n\nLook', number: 2, byPerson: true, createdAt: at(1) },
        ],
      },
    ])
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
