import { desc, eq, inArray } from 'drizzle-orm'
import { coworkerProcedure, coworkerProcedureVersion, coworkerRunSteps } from '../schema'
import { coworkersDb, type CoworkersDb } from './db'
import type { ProcedureRow, ProcedureStore } from './procedures'

/** Procedures, their versions and the runs' steps in Postgres (migrations/0003_procedures.sql), on the module's own connection. */
export function dbProcedureStore(db: () => Promise<CoworkersDb>): ProcedureStore {
  const current = async (id?: string): Promise<ProcedureRow[]> => {
    const rows = await (await db())
      .selectDistinctOn([coworkerProcedureVersion.procedureId], { p: coworkerProcedure, v: coworkerProcedureVersion })
      .from(coworkerProcedureVersion)
      .innerJoin(coworkerProcedure, eq(coworkerProcedure.id, coworkerProcedureVersion.procedureId))
      .where(id === undefined ? undefined : eq(coworkerProcedure.id, id))
      .orderBy(coworkerProcedureVersion.procedureId, desc(coworkerProcedureVersion.number))
    return rows
      .map(({ p, v }) => ({ id: p.id, enabled: p.enabled, current: v }))
      .sort((a, b) => b.current.createdAt.getTime() - a.current.createdAt.getTime())
  }
  return {
    list: () => current(),
    get: async (id) => (await current(id))[0] ?? null,

    async versions(id) {
      return (await db()).select().from(coworkerProcedureVersion).where(eq(coworkerProcedureVersion.procedureId, id)).orderBy(desc(coworkerProcedureVersion.number))
    },

    async create(text, now) {
      return (await db()).transaction(async (tx) => {
        const [row] = await tx.insert(coworkerProcedure).values({ createdAt: now }).returning({ id: coworkerProcedure.id })
        await tx.insert(coworkerProcedureVersion).values({ ...text, procedureId: row!.id, number: 1, byPerson: false, createdAt: now })
        return row!.id
      })
    },

    // The primary key (procedure, number) lets one of two changes at the same time through.
    async addVersion(id, after, version, now) {
      const d = await db()
      const [last] = await d
        .select({ number: coworkerProcedureVersion.number })
        .from(coworkerProcedureVersion)
        .where(eq(coworkerProcedureVersion.procedureId, id))
        .orderBy(desc(coworkerProcedureVersion.number))
        .limit(1)
      if (last?.number !== after) return false
      const rows = await d
        .insert(coworkerProcedureVersion)
        .values({ ...version, procedureId: id, number: after + 1, createdAt: now })
        .onConflictDoNothing()
        .returning({ number: coworkerProcedureVersion.number })
      return rows.length === 1
    },

    async setEnabled(id, enabled) {
      await (await db()).update(coworkerProcedure).set({ enabled }).where(eq(coworkerProcedure.id, id))
    },

    async saveSteps(runId, steps) {
      await (await db()).insert(coworkerRunSteps).values({ runId, steps: [...steps] }).onConflictDoUpdate({ target: coworkerRunSteps.runId, set: { steps: [...steps] } })
    },

    async stepsOf(runIds) {
      if (runIds.length === 0) return []
      const rows = await (await db()).select().from(coworkerRunSteps).where(inArray(coworkerRunSteps.runId, [...runIds]))
      const byRun = new Map(rows.map((r) => [r.runId, r.steps]))
      return runIds.flatMap((id) => byRun.get(id) ?? [])
    },
  }
}

export const liveProcedureStore = dbProcedureStore(async () => coworkersDb())
