import { createHash, randomUUID } from 'node:crypto'
import type { coworkerWait } from '../schema'
import { isWakeRun, type CoworkerRunRow, type MemoryCoworkerRunStore, type NewCoworkerRun, type ThreadKey } from './run-store'

/**
 * A co-worker's job that waits and continues by itself (coworker_wait): for an approval, a reply in
 * its thread or on its task, an answer by mail, a sign-in in its browser, or a date. A job is one durable session.
 *
 * Waking has two steps, so that it happens once and survives a restart at any point:
 *   1. `fire`: the first event (or the tick, for a date) moves the wait open → fired. A second or
 *      late one matches nothing.
 *   2. `release`: once the run that made the wait has ended, fired → woken and the job's next run
 *      is queued, in one transaction. Tried right after firing, when a run ends, and on every tick.
 *
 * A reply needs no second run: the message or comment trigger queues its run as ever, and that run
 * closes the wait (`answeredBy`). Only a reply that asks for no turn by itself (no @mention) is
 * queued here (`wakeWithMessage`).
 */

export const WAIT_MAX_DAYS = 30
/** Times a job may be woken without a person or colleague asking it for something in between. */
export const WAKE_LIMIT = 20

export type CoworkerWaitRow = typeof coworkerWait.$inferSelect
export type WaitKind = CoworkerWaitRow['kind']
export type WaitOutcome = NonNullable<CoworkerWaitRow['outcome']>
export type NewCoworkerWait = Omit<CoworkerWaitRow, 'id' | 'status' | 'outcome' | 'wakeRunId' | 'closedAt' | 'firedBy'>

export type WaitMatch =
  | { id: string }
  | { approvalId: string }
  | { mailThreadId: string }
  /** The sign-ins this co-worker had asked for by then (an event that comes again ends no later wait). */
  | { signInOf: string; by: Date }

export type CoworkerWaitStore = {
  /** An open wait of the job for the same thing is replaced (a reply, a mail thread) or kept (an approval). */
  add(wait: NewCoworkerWait): Promise<CoworkerWaitRow>
  /** The waits this run continues. */
  wokenBy(runId: string): Promise<CoworkerWaitRow[]>
  hasOpenReply(coworkerUserId: string, key: ThreadKey): Promise<boolean>
  /** Closes the thread's open reply waits and queues `run` for the message that answered them; null when none was open (any more). */
  wakeWithMessage(run: NewCoworkerRun, now: Date): Promise<CoworkerRunRow | null>
  /** `run` was asked for by a message or comment: it answers the reply waits its place had open by then. */
  answeredBy(run: CoworkerRunRow, now: Date): Promise<void>
  /** open → fired, once; `by` names the event that did it. */
  fire(match: WaitMatch, outcome: WaitOutcome, now: Date, by?: string): Promise<CoworkerWaitRow[]>
  /** Whether that event closed a wait, now or when it was delivered before. */
  wasFiredBy(by: string): Promise<boolean>
  /** The run's answer was not posted: its question reached nobody, so it waits for no reply to it. */
  dropReplies(runId: string, now: Date): Promise<void>
  /** The fired waits (made by `runId`). */
  listFired(runId?: string): Promise<CoworkerWaitRow[]>
  /** Open waits whose `until` has passed. */
  listDue(now: Date): Promise<CoworkerWaitRow[]>
  listOpenApprovals(): Promise<CoworkerWaitRow[]>
  /** fired → woken with its queued run; null while the run that made it still runs, or when another process released it. */
  release(id: string, now: Date, wakeLimit: number): Promise<CoworkerRunRow | null>
  /** Queues an interrupted wake run once more; null when it is not one, or already was queued again. */
  requeue(run: CoworkerRunRow, now: Date): Promise<CoworkerRunRow | null>
  /** A rhythm's post opened its thread: the waits its run made continue there. */
  rehome(runId: string, threadRootId: string): Promise<void>
  /** Open and fired waits of a co-worker, oldest first. */
  listLive(coworkerUserId: string): Promise<CoworkerWaitRow[]>
  /** Ends the job's open and fired waits and its queued wake runs; null when there was nothing to end. */
  stopJob(jobId: string, now: Date): Promise<CoworkerWaitRow[] | null>
}

export const jobIdOf = (sessionId: string): string => createHash('sha256').update(sessionId).digest('hex').slice(0, 32)

export const wakeKeyOf = (waitId: string): string => `wait:${waitId}`
const AGAIN = ':again'

/** The wait `run` makes for its job, which lives in `sessionId`. */
export function newWait(
  run: CoworkerRunRow,
  sessionId: string,
  wait: { kind: WaitKind; note?: string; until?: Date; approvalId?: string; tool?: string; mailThreadId?: string },
  now: Date,
): NewCoworkerWait {
  return {
    jobId: jobIdOf(sessionId),
    coworkerUserId: run.coworkerUserId,
    runId: run.id,
    sessionId,
    // An event run lives in the direct message with the person the co-worker answers to.
    triggerKind: run.taskId ? 'assignment' : run.triggerKind === 'dm' || run.triggerKind === 'event' ? 'dm' : 'mention',
    conversationId: run.taskId ? null : run.conversationId,
    threadRootId: run.taskId ? null : run.threadRootId,
    taskId: run.taskId,
    requestedByUserId: run.requestedByUserId,
    kind: wait.kind,
    approvalId: wait.approvalId ?? null,
    tool: wait.tool ?? null,
    mailThreadId: wait.mailThreadId ?? null,
    note: wait.note ?? null,
    until: wait.until ?? new Date(now.getTime() + WAIT_MAX_DAYS * 86_400_000),
    untilIsLimit: wait.until === undefined,
    matterId: run.matterId,
    createdAt: now,
  }
}

/** The run that continues a woken job. */
export function wakeRun(w: CoworkerWaitRow, delegationChain: string[], now: Date): NewCoworkerRun {
  return {
    coworkerUserId: w.coworkerUserId,
    triggerKind: w.triggerKind,
    conversationId: w.conversationId,
    threadRootId: w.threadRootId,
    triggerMessageId: null,
    requestedByUserId: w.requestedByUserId,
    triggeredAt: now,
    rhythmId: null,
    taskId: w.taskId,
    triggerKey: wakeKeyOf(w.id),
    delegationChain,
    // Nobody answered: it stays as limited as the run that set the job aside.
    matterId: w.matterId,
  }
}

/** The second try of an interrupted wake run; null when `run` is no wake run, or already is the second try. */
export function wakeAgain(run: CoworkerRunRow, now: Date): NewCoworkerRun | null {
  if (!isWakeRun(run) || run.triggerKey!.endsWith(AGAIN)) return null
  return {
    coworkerUserId: run.coworkerUserId,
    triggerKind: run.triggerKind,
    conversationId: run.conversationId,
    threadRootId: run.threadRootId,
    triggerMessageId: null,
    requestedByUserId: run.requestedByUserId,
    triggeredAt: now,
    rhythmId: null,
    taskId: run.taskId,
    triggerKey: `${run.triggerKey}${AGAIN}`,
    delegationChain: run.delegationChain,
    matterId: run.matterId,
  }
}

const isLimit = (o: WaitOutcome | null) => o === 'limit_days' || o === 'limit_wakes'

/** The limit a woken wait ran into, if any: its run reports it instead of working. */
export const limitOf = (waits: readonly CoworkerWaitRow[]): 'limit_days' | 'limit_wakes' | null => {
  const hit = waits.find((w) => isLimit(w.outcome))
  return (hit?.outcome as 'limit_days' | 'limit_wakes' | undefined) ?? null
}

export type WakeDeps = {
  waits: CoworkerWaitStore
  /** Starts a queued run in this process. */
  start(run: CoworkerRunRow): void
  now?: () => Date
}

const nowOf = (d: Pick<WakeDeps, 'now'>) => (d.now ? d.now() : new Date())

export async function releaseWaits(d: WakeDeps, fired: readonly CoworkerWaitRow[]): Promise<CoworkerRunRow[]> {
  const queued: CoworkerRunRow[] = []
  for (const w of fired) {
    const run = await d.waits.release(w.id, nowOf(d), WAKE_LIMIT)
    if (!run) continue
    queued.push(run)
    d.start(run)
  }
  return queued
}

/** Something a job may be waiting for happened. */
export async function wake(d: WakeDeps, match: WaitMatch, outcome: WaitOutcome, by?: string): Promise<CoworkerRunRow[]> {
  return releaseWaits(d, await d.waits.fire(match, outcome, nowOf(d), by))
}

export type ApprovalState = { id: string; status: 'pending' | 'approved' | 'denied' }

export type WaitTickDeps = WakeDeps & {
  /** The company's approval requests (kernel.approvals_list), of one status or all. */
  approvals(status?: ApprovalState['status']): Promise<ApprovalState[]>
}

/**
 * One tick: dates and time limits that passed, approvals whose event was lost (it is emitted after
 * the decision is stored), and fired waits whose next run is not queued yet.
 */
export async function tickWaits(d: WaitTickDeps): Promise<CoworkerRunRow[]> {
  const now = nowOf(d)
  for (const w of await d.waits.listDue(now)) {
    await d.waits.fire({ id: w.id }, w.kind === 'date' ? 'date' : w.untilIsLimit ? 'limit_days' : 'nothing_came', now)
  }
  const waiting = new Set((await d.waits.listOpenApprovals()).map((w) => w.approvalId!))
  if (waiting.size > 0) {
    for (const a of await d.approvals('pending')) waiting.delete(a.id)
    // The whole list only when one of ours is no longer pending.
    if (waiting.size > 0) {
      for (const a of await d.approvals()) {
        if (waiting.has(a.id) && a.status !== 'pending') await d.waits.fire({ approvalId: a.id }, a.status, now)
      }
    }
  }
  return releaseWaits(d, await d.waits.listFired())
}

const samePlace = (r: Pick<CoworkerRunRow, 'coworkerUserId' | 'taskId' | 'conversationId' | 'threadRootId'>, w: Pick<CoworkerWaitRow, 'coworkerUserId' | 'taskId' | 'conversationId' | 'threadRootId'>) =>
  r.coworkerUserId === w.coworkerUserId &&
  (w.taskId ? r.taskId === w.taskId : r.taskId === null && r.conversationId === w.conversationId && r.threadRootId === w.threadRootId)

/** In-memory store for specs, over a memory run store: the same contract, one process. */
export class MemoryCoworkerWaitStore implements CoworkerWaitStore {
  readonly rows: CoworkerWaitRow[] = []
  constructor(private readonly runs: MemoryCoworkerRunStore) {}

  async add(wait: NewCoworkerWait): Promise<CoworkerWaitRow> {
    const same = this.rows.find(
      (w) => w.jobId === wait.jobId && w.status === 'open' && w.kind === wait.kind && w.kind !== 'date' && w.approvalId === wait.approvalId && w.mailThreadId === wait.mailThreadId,
    )
    if (same && wait.kind === 'approval') return { ...same }
    if (same) Object.assign(same, { status: 'stopped', closedAt: wait.createdAt })
    const row: CoworkerWaitRow = { ...wait, id: randomUUID(), status: 'open', outcome: null, wakeRunId: null, closedAt: null, firedBy: null }
    this.rows.push(row)
    return { ...row }
  }

  async wokenBy(runId: string) {
    return this.rows.filter((w) => w.wakeRunId === runId).map((w) => ({ ...w }))
  }

  private openReplies(place: Pick<CoworkerRunRow, 'coworkerUserId' | 'taskId' | 'conversationId' | 'threadRootId'>, by?: Date) {
    return this.rows.filter((w) => w.kind === 'reply' && w.status === 'open' && samePlace(place, w) && (!by || w.createdAt <= by))
  }

  async hasOpenReply(coworkerUserId: string, key: ThreadKey) {
    return this.openReplies({ coworkerUserId, taskId: null, ...key }).length > 0
  }

  async wakeWithMessage(run: NewCoworkerRun, now: Date) {
    const open = this.openReplies(run, run.triggeredAt)
    if (open.length === 0) return null
    const row = await this.runs.enqueue(run)
    if (!row) return null
    for (const w of open) Object.assign(w, { status: 'woken', outcome: 'reply', wakeRunId: row.id, closedAt: now })
    return row
  }

  async answeredBy(run: CoworkerRunRow, now: Date) {
    for (const w of this.openReplies(run, run.triggeredAt)) Object.assign(w, { status: 'woken', outcome: 'reply', wakeRunId: run.id, closedAt: now })
  }

  async wasFiredBy(by: string) {
    return this.rows.some((w) => w.firedBy === by)
  }

  async dropReplies(runId: string, now: Date) {
    for (const w of this.rows) if (w.runId === runId && w.kind === 'reply' && w.status === 'open') Object.assign(w, { status: 'stopped', closedAt: now })
  }

  async fire(match: WaitMatch, outcome: WaitOutcome, now: Date, by?: string) {
    const hit = this.rows.filter(
      (w) =>
        w.status === 'open' &&
        ('id' in match
          ? w.id === match.id
          : 'approvalId' in match
            ? w.approvalId === match.approvalId
            : 'mailThreadId' in match
              ? w.mailThreadId === match.mailThreadId
              : w.kind === 'sign_in' && w.coworkerUserId === match.signInOf && w.createdAt <= match.by),
    )
    for (const w of hit) Object.assign(w, { status: 'fired', outcome, closedAt: now, firedBy: by ?? null })
    return hit.map((w) => ({ ...w }))
  }

  async listFired(runId?: string) {
    return this.rows.filter((w) => w.status === 'fired' && (runId === undefined || w.runId === runId)).map((w) => ({ ...w }))
  }

  async listDue(now: Date) {
    return this.rows.filter((w) => w.status === 'open' && w.until <= now).map((w) => ({ ...w }))
  }

  async listOpenApprovals() {
    return this.rows.filter((w) => w.status === 'open' && w.kind === 'approval').map((w) => ({ ...w }))
  }

  async release(id: string, now: Date, wakeLimit: number) {
    const w = this.rows.find((x) => x.id === id && x.status === 'fired')
    if (!w) return null
    const maker = this.runs.rows.find((r) => r.id === w.runId)
    if (maker && (maker.status === 'running' || maker.status === 'queued')) return null
    const asked = this.runs.rows.filter((r) => samePlace(r, w) && !isWakeRun(r) && r.triggerKind !== 'event').map((r) => r.triggeredAt.getTime())
    const since = Math.max(0, ...asked)
    const wakes = this.rows.filter((x) => x.jobId === w.jobId && x.status === 'woken' && x.closedAt!.getTime() > since).length
    const run = await this.runs.enqueue(wakeRun(w, maker?.delegationChain ?? [], now))
    if (!run) throw new Error(`the wake run of wait ${id} already exists`)
    Object.assign(w, { status: 'woken', wakeRunId: run.id, ...(wakes >= wakeLimit ? { outcome: 'limit_wakes' } : {}) })
    return run
  }

  async requeue(run: CoworkerRunRow, now: Date) {
    const again = wakeAgain(run, now)
    const row = again && (await this.runs.enqueue(again))
    if (!row) return null
    for (const w of this.rows.filter((x) => x.wakeRunId === run.id)) w.wakeRunId = row.id
    return row
  }

  async rehome(runId: string, threadRootId: string) {
    for (const w of this.rows.filter((x) => x.runId === runId)) w.threadRootId = threadRootId
  }

  async listLive(coworkerUserId: string) {
    return this.rows.filter((w) => w.coworkerUserId === coworkerUserId && (w.status === 'open' || w.status === 'fired')).map((w) => ({ ...w }))
  }

  async stopJob(jobId: string, now: Date) {
    const job = this.rows.filter((w) => w.jobId === jobId)
    const live = job.filter((w) => w.status === 'open' || w.status === 'fired')
    const queued = this.runs.rows.filter((r) => r.status === 'queued' && isWakeRun(r) && job.some((w) => w.wakeRunId === r.id))
    if (live.length === 0 && queued.length === 0) return null
    const before = live.map((w) => ({ ...w }))
    for (const w of live) Object.assign(w, { status: 'stopped', closedAt: now })
    for (const r of queued) Object.assign(r, { status: 'stopped', endedAt: now, error: JOB_STOPPED })
    return before
  }
}

export const JOB_STOPPED = 'the job was stopped before this turn ran'
