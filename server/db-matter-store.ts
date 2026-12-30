import { and, asc, desc, eq, isNull, lte, sql } from 'drizzle-orm'
import { coworkerEventLimit, coworkerMatter } from '../schema'
import { coworkersDb, type CoworkersDb } from './db'
import { DEFAULT_DAILY_EVENT_RUNS, type MatterStore } from './matters'

/**
 * coworker_matter and coworker_event_limit in Postgres (migrations/0002_noticing.sql), on the module's
 * own connection. Every step out of a state is conditional, so one process wins it.
 */

const isOpen = (id: string) => and(eq(coworkerMatter.id, id), eq(coworkerMatter.status, 'open'))

export function dbMatterStore(db: () => Promise<CoworkersDb>): MatterStore {
  return {
    async about(coworkerUserId, kind, subjectId, now) {
      const d = await db()
      await d.insert(coworkerMatter).values({ coworkerUserId, kind, subjectId, createdAt: now }).onConflictDoNothing()
      const [row] = await d
        .select()
        .from(coworkerMatter)
        .where(and(eq(coworkerMatter.coworkerUserId, coworkerUserId), eq(coworkerMatter.kind, kind), eq(coworkerMatter.subjectId, subjectId)))
      return row!
    },

    async get(id) {
      const [row] = await (await db()).select().from(coworkerMatter).where(eq(coworkerMatter.id, id))
      return row ?? null
    },

    async closedFor(kind, subjectId) {
      const rows = await (await db())
        .select({ id: coworkerMatter.coworkerUserId })
        .from(coworkerMatter)
        .where(and(eq(coworkerMatter.kind, kind), eq(coworkerMatter.subjectId, subjectId), eq(coworkerMatter.status, 'closed')))
      return rows.map((r) => r.id)
    },

    async hold(id, text, until, toldAt) {
      const rows = await (await db())
        .update(coworkerMatter)
        .set({ heldText: text, heldUntil: until })
        .where(and(isOpen(id), toldAt === null ? isNull(coworkerMatter.toldAt) : eq(coworkerMatter.toldAt, toldAt)))
        .returning({ id: coworkerMatter.id })
      return rows.length === 1
    },

    async take(id, to, now) {
      return (await db()).transaction(async (tx) => {
        const [before] = await tx.select().from(coworkerMatter).where(and(isOpen(id), lte(coworkerMatter.heldUntil, now))).for('update')
        if (!before) return null
        await tx.update(coworkerMatter).set({ toldAt: now, toldText: before.heldText, toldTo: to, heldText: null, heldUntil: null }).where(eq(coworkerMatter.id, id))
        return before
      })
    },

    async putBack(before, until) {
      await (await db())
        .update(coworkerMatter)
        // A newer message may be held by now: it stays.
        .set({ toldAt: before.toldAt, toldText: before.toldText, toldTo: before.toldTo, heldText: sql`coalesce(${coworkerMatter.heldText}, ${before.heldText})`, heldUntil: until })
        .where(isOpen(before.id))
    },

    async listDue(now) {
      return (await db()).select().from(coworkerMatter).where(lte(coworkerMatter.heldUntil, now)).orderBy(asc(coworkerMatter.heldUntil))
    },

    async list(coworkerUserId, limit) {
      return (await db())
        .select()
        .from(coworkerMatter)
        .where(eq(coworkerMatter.coworkerUserId, coworkerUserId))
        .orderBy(desc(coworkerMatter.createdAt), desc(coworkerMatter.id))
        .limit(limit)
    },

    async close(id, by, now) {
      const [row] = await (await db())
        .update(coworkerMatter)
        .set({ status: 'closed', closedAt: now, closedBy: by, heldText: null, heldUntil: null })
        .where(isOpen(id))
        .returning()
      return row ?? null
    },

    async dailyLimit(coworkerUserId) {
      const [row] = await (await db()).select({ n: coworkerEventLimit.dailyRuns }).from(coworkerEventLimit).where(eq(coworkerEventLimit.coworkerUserId, coworkerUserId))
      return row?.n ?? DEFAULT_DAILY_EVENT_RUNS
    },

    async setDailyLimit(coworkerUserId, dailyRuns, updatedBy, updatedAt) {
      await (await db())
        .insert(coworkerEventLimit)
        .values({ coworkerUserId, dailyRuns, updatedBy, updatedAt })
        .onConflictDoUpdate({ target: coworkerEventLimit.coworkerUserId, set: { dailyRuns, updatedBy, updatedAt } })
    },
  }
}

export const liveMatterStore = dbMatterStore(async () => coworkersDb())
