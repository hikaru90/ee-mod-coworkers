import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { dbCoworkerRunStore } from './db-run-store'
import { moduleSchema } from './test-schema'

/**
 * The co-worker run store against real Postgres (the test DB), on a client set up like the app's
 * (prepared statements, Drizzle's own date serializers), in a schema of its own. Skipped without
 * DATABASE_URL.
 */

const url = process.env.DATABASE_URL?.trim()

describe.skipIf(!url)('co-worker run store (Postgres)', () => {
  let schema: Awaited<ReturnType<typeof moduleSchema>>

  beforeAll(async () => {
    schema = await moduleSchema(url!, 'coworker_run_spec')
  })
  afterAll(() => schema.drop())

  async function runningSince(at: Date): Promise<string> {
    // An ISO string: Drizzle's client takes timestamps as text (its own serializers on this client).
    const iso = at.toISOString()
    const [row] = await schema.sql<{ id: string }[]>`
      insert into coworker_run (coworker_user_id, trigger_kind, status, triggered_at, started_at, heartbeat_at)
      values ('mia', 'rhythm', 'running', ${iso}, ${iso}, ${iso}) returning id`
    return row!.id
  }

  it('interruptIfStale ends a run whose heartbeat is older than the cutoff, and leaves a beating one running', async () => {
    const store = dbCoworkerRunStore(async () => schema.db)
    const now = new Date()
    const staleBefore = new Date(now.getTime() - 2 * 60_000)
    const stale = await runningSince(new Date(now.getTime() - 10 * 60_000))
    const beating = await runningSince(now)

    const ended = await store.interruptIfStale(stale, staleBefore, now)
    expect(ended?.status).toBe('failed')
    expect(ended?.stopReason).toBe('interrupted')
    expect(await store.interruptIfStale(beating, staleBefore, now)).toBeNull()

    // The connection is still good afterwards (a bad parameter used to leave it half-written).
    const [{ ok }] = await schema.sql<{ ok: number }[]>`select 1 as ok`
    expect(ok).toBe(1)
    const [row] = await schema.sql<{ status: string }[]>`select status from coworker_run where id = ${beating}`
    expect(row!.status).toBe('running')
  })
})
