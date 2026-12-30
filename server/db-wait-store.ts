import { and, asc, desc, eq, gt, inArray, isNull, like, lte, ne, notLike, or, sql, type SQL } from 'drizzle-orm'
import { coworkerRun, coworkerWait } from '../schema'
import { coworkersDb, type CoworkersDb } from './db'
import { rowOfRun } from './db-run-store'
import { WAKE_KEY, type CoworkerRunRow } from './run-store'
import { JOB_STOPPED, wakeAgain, wakeRun, type CoworkerWaitRow, type CoworkerWaitStore, type WaitMatch } from './waits'

/**
 * coworker_wait in Postgres (migrations/0001_coworker_wait.sql), on the module's own connection. Every
 * step out of `open` or `fired` is a conditional update: one process wins it, the others match nothing.
 */

type Place = Pick<CoworkerRunRow, 'coworkerUserId' | 'taskId' | 'conversationId' | 'threadRootId'>
type Table = typeof coworkerWait | typeof coworkerRun

const at = (t: Table, p: Place): SQL =>
  and(
    eq(t.coworkerUserId, p.coworkerUserId),
    p.taskId
      ? eq(t.taskId, p.taskId)
      : and(isNull(t.taskId), eq(t.conversationId, p.conversationId!), p.threadRootId === null ? isNull(t.threadRootId) : eq(t.threadRootId, p.threadRootId)),
  )!

const openReplyAt = (p: Place): SQL => and(eq(coworkerWait.kind, 'reply'), eq(coworkerWait.status, 'open'), at(coworkerWait, p))!

const matching = (m: WaitMatch): SQL =>
  'id' in m
    ? eq(coworkerWait.id, m.id)
    : 'approvalId' in m
      ? eq(coworkerWait.approvalId, m.approvalId)
      : 'mailThreadId' in m
        ? eq(coworkerWait.mailThreadId, m.mailThreadId)
        : and(eq(coworkerWait.kind, 'sign_in'), eq(coworkerWait.coworkerUserId, m.signInOf), lte(coworkerWait.createdAt, m.by))!

export function dbCoworkerWaitStore(db: () => Promise<CoworkersDb>): CoworkerWaitStore {
  const list = async (where: SQL | undefined): Promise<CoworkerWaitRow[]> =>
    (await db()).select().from(coworkerWait).where(where).orderBy(asc(coworkerWait.createdAt), asc(coworkerWait.id))

  return {
    async add(wait) {
      return (await db()).transaction(async (tx) => {
        if (wait.kind !== 'date') {
          const same = and(
            eq(coworkerWait.jobId, wait.jobId),
            eq(coworkerWait.status, 'open'),
            eq(coworkerWait.kind, wait.kind),
            wait.approvalId ? eq(coworkerWait.approvalId, wait.approvalId) : undefined,
            wait.mailThreadId ? eq(coworkerWait.mailThreadId, wait.mailThreadId) : undefined,
          )
          if (wait.kind === 'approval') {
            const [kept] = await tx.select().from(coworkerWait).where(same).limit(1)
            if (kept) return kept
          } else {
            await tx.update(coworkerWait).set({ status: 'stopped', closedAt: wait.createdAt }).where(same)
          }
        }
        const [row] = await tx.insert(coworkerWait).values(wait).returning()
        return row!
      })
    },

    wokenBy: (runId) => list(eq(coworkerWait.wakeRunId, runId)),

    async hasOpenReply(coworkerUserId, key) {
      const rows = await (await db()).select({ id: coworkerWait.id }).from(coworkerWait).where(openReplyAt({ coworkerUserId, taskId: null, ...key })).limit(1)
      return rows.length > 0
    },

    async wakeWithMessage(run, now) {
      return (await db()).transaction(async (tx) => {
        const closed = await tx
          .update(coworkerWait)
          .set({ status: 'woken', outcome: 'reply', closedAt: now })
          .where(and(openReplyAt(run), lte(coworkerWait.createdAt, run.triggeredAt)))
          .returning({ id: coworkerWait.id })
        if (closed.length === 0) return null
        const [queued] = await tx.insert(coworkerRun).values({ ...run, status: 'queued' }).onConflictDoNothing().returning()
        // The message already has its turn (it also @mentioned the co-worker): that one continues the job.
        const [row] = queued
          ? [queued]
          : await tx.select().from(coworkerRun).where(and(eq(coworkerRun.coworkerUserId, run.coworkerUserId), eq(coworkerRun.triggerMessageId, run.triggerMessageId!)))
        if (!row) throw new Error(`the run for message ${run.triggerMessageId} was neither queued nor found`)
        await tx.update(coworkerWait).set({ wakeRunId: row.id }).where(inArray(coworkerWait.id, closed.map((w) => w.id)))
        return rowOfRun(row)
      })
    },

    async answeredBy(run, now) {
      await (await db())
        .update(coworkerWait)
        .set({ status: 'woken', outcome: 'reply', wakeRunId: run.id, closedAt: now })
        .where(and(openReplyAt(run), lte(coworkerWait.createdAt, run.triggeredAt)))
    },

    async wasFiredBy(by) {
      const rows = await (await db()).select({ id: coworkerWait.id }).from(coworkerWait).where(eq(coworkerWait.firedBy, by)).limit(1)
      return rows.length > 0
    },

    async dropReplies(runId, now) {
      await (await db())
        .update(coworkerWait)
        .set({ status: 'stopped', closedAt: now })
        .where(and(eq(coworkerWait.runId, runId), eq(coworkerWait.kind, 'reply'), eq(coworkerWait.status, 'open')))
    },

    async fire(match, outcome, now, by) {
      return (await db())
        .update(coworkerWait)
        .set({ status: 'fired', outcome, closedAt: now, firedBy: by ?? null })
        .where(and(eq(coworkerWait.status, 'open'), matching(match)))
        .returning()
    },

    listFired: (runId) => list(and(eq(coworkerWait.status, 'fired'), runId === undefined ? undefined : eq(coworkerWait.runId, runId))),
    listDue: (now) => list(and(eq(coworkerWait.status, 'open'), lte(coworkerWait.until, now))),
    listOpenApprovals: () => list(and(eq(coworkerWait.status, 'open'), eq(coworkerWait.kind, 'approval'))),
    listLive: (coworkerUserId) => list(and(eq(coworkerWait.coworkerUserId, coworkerUserId), inArray(coworkerWait.status, ['open', 'fired']))),

    async release(id, now, wakeLimit) {
      return (await db()).transaction(async (tx) => {
        const [w] = await tx.select().from(coworkerWait).where(and(eq(coworkerWait.id, id), eq(coworkerWait.status, 'fired'))).for('update')
        if (!w) return null
        const [maker] = await tx.select().from(coworkerRun).where(eq(coworkerRun.id, w.runId)).limit(1)
        if (maker && (maker.status === 'running' || maker.status === 'queued')) return null
        // Wakes since somebody last asked for something here (an event is nobody).
        const [asked] = await tx
          .select({ at: coworkerRun.triggeredAt })
          .from(coworkerRun)
          .where(and(at(coworkerRun, w), ne(coworkerRun.triggerKind, 'event'), or(isNull(coworkerRun.triggerKey), notLike(coworkerRun.triggerKey, `${WAKE_KEY}%`))))
          .orderBy(desc(coworkerRun.triggeredAt))
          .limit(1)
        const [count] = await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(coworkerWait)
          .where(and(eq(coworkerWait.jobId, w.jobId), eq(coworkerWait.status, 'woken'), asked ? gt(coworkerWait.closedAt, asked.at) : undefined))
        const [run] = await tx.insert(coworkerRun).values({ ...wakeRun(w, maker?.delegationChain ?? [], now), status: 'queued' }).returning()
        await tx
          .update(coworkerWait)
          .set({ status: 'woken', wakeRunId: run!.id, ...(count!.n >= wakeLimit ? { outcome: 'limit_wakes' as const } : {}) })
          .where(eq(coworkerWait.id, id))
        return rowOfRun(run!)
      })
    },

    async requeue(run, now) {
      const again = wakeAgain(run, now)
      if (!again) return null
      return (await db()).transaction(async (tx) => {
        const [row] = await tx.insert(coworkerRun).values({ ...again, status: 'queued' }).onConflictDoNothing().returning()
        if (!row) return null
        await tx.update(coworkerWait).set({ wakeRunId: row.id }).where(eq(coworkerWait.wakeRunId, run.id))
        return rowOfRun(row)
      })
    },

    async rehome(runId, threadRootId) {
      await (await db()).update(coworkerWait).set({ threadRootId }).where(eq(coworkerWait.runId, runId))
    },

    async stopJob(jobId, now) {
      return (await db()).transaction(async (tx) => {
        const live = await tx
          .update(coworkerWait)
          .set({ status: 'stopped', closedAt: now })
          .where(and(eq(coworkerWait.jobId, jobId), inArray(coworkerWait.status, ['open', 'fired'])))
          .returning()
        const queued = await tx
          .update(coworkerRun)
          .set({ status: 'stopped', endedAt: now, error: JOB_STOPPED })
          .where(
            and(
              eq(coworkerRun.status, 'queued'),
              like(coworkerRun.triggerKey, `${WAKE_KEY}%`),
              inArray(coworkerRun.id, tx.select({ id: coworkerWait.wakeRunId }).from(coworkerWait).where(eq(coworkerWait.jobId, jobId))),
            ),
          )
          .returning({ id: coworkerRun.id })
        return live.length === 0 && queued.length === 0 ? null : live
      })
    },
  }
}

export const liveCoworkerWaitStore = dbCoworkerWaitStore(async () => coworkersDb())
