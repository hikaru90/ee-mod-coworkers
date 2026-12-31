import { asc, inArray, isNull } from 'drizzle-orm'
import type { CoworkerLearnedSkills, CoworkerProcedureToAdopt } from 'eigen-sdk/official'
import { coworkerProcedure, coworkerProcedureVersion, coworkerRunSteps } from '../schema'
import { coworkersDb, type CoworkersDb } from './db'
import type { RunStep, RunStepStore } from './learned-skills'

/** The tools each run called (migrations/0003_procedures.sql), on the module's own connection. */
export function dbRunStepStore(db: () => Promise<CoworkersDb>): RunStepStore {
  return {
    async saveSteps(runId, steps) {
      await (await db()).insert(coworkerRunSteps).values({ runId, steps: [...steps] }).onConflictDoUpdate({ target: coworkerRunSteps.runId, set: { steps: [...steps] } })
    },

    async stepsOf(runIds): Promise<RunStep[]> {
      if (runIds.length === 0) return []
      const rows = await (await db()).select().from(coworkerRunSteps).where(inArray(coworkerRunSteps.runId, [...runIds]))
      const byRun = new Map(rows.map((r) => [r.runId, r.steps]))
      return runIds.flatMap((id) => byRun.get(id) ?? [])
    },
  }
}

export const liveRunStepStore = dbRunStepStore(async () => coworkersDb())

/**
 * Moves the procedures from before (up to 1.7) into the company's skills, with every version, and marks
 * them moved: one that is deleted there later does not come back. Asked at every start, because the release
 * before this one may still write one while this one takes over. `headings` for the two parts below the
 * steps, in the company's language. Returns how many were moved.
 */
export async function moveProcedures(db: CoworkersDb, skills: Pick<CoworkerLearnedSkills, 'adopt'>, headings: { pitfalls: string; howToCheck: string }): Promise<number> {
  const rows = await db.select().from(coworkerProcedure).where(isNull(coworkerProcedure.movedAt))
  if (rows.length === 0) return 0
  const ids = rows.map((r) => r.id)
  const versions = await db.select().from(coworkerProcedureVersion).where(inArray(coworkerProcedureVersion.procedureId, ids)).orderBy(asc(coworkerProcedureVersion.number))
  await skills.adopt(
    rows.map(
      (p): CoworkerProcedureToAdopt => ({
        id: p.id,
        enabled: p.enabled,
        versions: versions
          .filter((v) => v.procedureId === p.id)
          .map((v) => ({
            name: v.name,
            whenToUse: v.whenToUse,
            instructions: [v.steps, ...(v.pitfalls.trim() ? [`## ${headings.pitfalls}\n\n${v.pitfalls}`] : []), `## ${headings.howToCheck}\n\n${v.howToCheck}`].join('\n\n'),
            number: v.number,
            byPerson: v.byPerson,
            createdAt: v.createdAt,
          })),
      }),
    ),
  )
  await db.update(coworkerProcedure).set({ movedAt: new Date() }).where(inArray(coworkerProcedure.id, ids))
  return rows.length
}
