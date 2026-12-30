import type { ToolContext } from 'eigen-sdk/official'
import { z } from 'zod'
import { coworkersContext } from '../context'
import { refuse } from './refusal'
import type { CoworkerRunRow } from './run-store'
import { threadUrlOf, taskUrlOf } from './run-log'
import { isAdminRole, type CoworkerActor } from './service'
import { newWait, WAIT_MAX_DAYS, type CoworkerWaitRow, type CoworkerWaitStore } from './waits'

/**
 * A co-worker's jobs as the tools show and change them: coworkers.wait, coworkers.jobs_list,
 * coworkers.job_stop. The waking itself is waits.ts.
 */

export type JobDeps = {
  waits: CoworkerWaitStore
  /** The run whose turn is running in that session in this process. */
  activeRun(sessionId: string): CoworkerRunRow | null
  /** A mail's thread and the newest mail in it, read as the caller (it refuses a mail they may not read). */
  mailThread(ctx: ToolContext, messageId: string): Promise<{ threadId: string; newestId: string }>
  /** Turns an approval request down, as the caller. */
  denyApproval(ctx: ToolContext, approvalId: string): Promise<void>
  now?: () => Date
}

const nowOf = (d: JobDeps) => (d.now ? d.now() : new Date())

export async function waitForJob(
  d: JobDeps,
  ctx: ToolContext,
  input: { kind: 'reply' | 'mail_answer' | 'sign_in' | 'date'; note: string; until?: Date; messageId?: string },
): Promise<{ jobId: string; waitingFor: CoworkerWaitRow['kind']; until: string }> {
  const sessionId = ctx.conversation?.sessionId
  const run = ctx.principal.kind === 'coworker' && sessionId ? d.activeRun(sessionId) : null
  if (!run || !sessionId || run.coworkerUserId !== ctx.principal.id) throw refuse('forbidden', 'coworkers_err_wait_coworker_only')
  const now = nowOf(d)
  if (input.kind === 'date' && !input.until) throw refuse('invalid_input', 'coworkers_err_wait_until_needed')
  if (input.until && input.until <= now) throw refuse('invalid_input', 'coworkers_err_wait_until_past')
  if (input.until && input.until.getTime() > now.getTime() + WAIT_MAX_DAYS * 86_400_000) {
    throw refuse('invalid_input', 'coworkers_err_wait_until_far', { days: WAIT_MAX_DAYS })
  }
  let mailThreadId: string | undefined
  if (input.kind === 'mail_answer') {
    if (!input.messageId) throw refuse('invalid_input', 'coworkers_err_wait_mail_needed')
    const thread = await d.mailThread(ctx, input.messageId)
    // The answer may have come before the wait: it would never wake anybody.
    if (thread.newestId !== input.messageId) throw refuse('invalid_input', 'coworkers_err_wait_mail_newer', { id: thread.newestId })
    mailThreadId = thread.threadId
  }
  const wait = await d.waits.add(
    newWait(run, sessionId, { kind: input.kind, note: input.note, ...(input.until ? { until: input.until } : {}), ...(mailThreadId ? { mailThreadId } : {}) }, now),
  )
  return { jobId: wait.jobId, waitingFor: wait.kind, until: wait.until.toISOString() }
}

export type JobEntry = {
  jobId: string
  threadUrl: string | null
  taskUrl: string | null
  hidden: boolean
  waits: { kind: CoworkerWaitRow['kind']; tool: string | null; note: string | null; since: string; until: string }[]
}

/** The jobs as a reader sees them, by the rule of the run log: its place (and here its note and tool) only where they may look. */
export function jobEntries(rows: readonly CoworkerWaitRow[], visible: ReadonlySet<string>, readerId: string): JobEntry[] {
  const jobs = new Map<string, JobEntry>()
  for (const w of rows) {
    const shown =
      readerId === w.coworkerUserId || (w.taskId ? w.requestedByUserId === readerId : visible.has(w.conversationId!))
    let entry = jobs.get(w.jobId)
    if (!entry) {
      entry = {
        jobId: w.jobId,
        threadUrl: shown && w.conversationId ? threadUrlOf(w.conversationId, w.threadRootId) : null,
        taskUrl: shown && w.taskId ? taskUrlOf(w.taskId) : null,
        hidden: !shown,
        waits: [],
      }
      jobs.set(w.jobId, entry)
    }
    entry.waits.push({
      kind: w.kind,
      tool: shown ? w.tool : null,
      note: shown ? w.note : null,
      since: w.createdAt.toISOString(),
      until: w.until.toISOString(),
    })
  }
  return [...jobs.values()]
}

/** Ends a job: its waits, its queued next turn, and the approvals it still asks for (unless another job waits for the same one). */
export async function stopJob(
  d: JobDeps,
  actor: CoworkerActor,
  ctx: ToolContext,
  jobId: string,
): Promise<{ jobId: string; stopped: true; approvalsLeftOpen: string[] }> {
  if (actor.kind === 'coworker' || !isAdminRole(actor.role)) throw refuse('forbidden', 'coworkers_err_jobs_forbidden')
  const ended = await d.waits.stopJob(jobId, nowOf(d))
  if (!ended) throw refuse('not_found', 'coworkers_err_no_job', { id: jobId })
  const shared = new Set((await d.waits.listOpenApprovals()).map((w) => w.approvalId))
  const approvalsLeftOpen: string[] = []
  for (const w of ended) {
    // An outcome: it was decided already, only its next turn had not been queued.
    if (w.outcome !== null || !w.approvalId) continue
    if (shared.has(w.approvalId)) {
      approvalsLeftOpen.push(w.approvalId)
      continue
    }
    try {
      await d.denyApproval(ctx, w.approvalId)
    } catch (err) {
      // The job is stopped either way; the caller is told which request still stands.
      console.error('[coworkers] turning down the approval of a stopped job failed', { jobId, approvalId: w.approvalId, err })
      approvalsLeftOpen.push(w.approvalId)
    }
  }
  return { jobId, stopped: true, approvalsLeftOpen }
}

const mailThreadSchema = z.object({ messages: z.array(z.object({ id: z.string(), threadId: z.string() })).min(1) })

export async function liveJobDeps(): Promise<JobDeps> {
  const [{ liveCoworkerWaitStore }, { runningCoworkerTurns }] = await Promise.all([import('./db-wait-store'), import('./task-work')])
  const asCaller = (ctx: ToolContext) => ({ principal: ctx.principal, requestId: ctx.requestId })
  return {
    waits: liveCoworkerWaitStore,
    activeRun: (sessionId) => runningCoworkerTurns().turns.activeRun(sessionId),
    mailThread: async (ctx, messageId) => {
      const { messages } = mailThreadSchema.parse(await coworkersContext().registry.execute('email.mail_read', { messageId }, asCaller(ctx)))
      const newest = messages.at(-1)!
      return { threadId: newest.threadId, newestId: newest.id }
    },
    denyApproval: async (ctx, approvalId) => {
      await coworkersContext().registry.execute('kernel.approvals_decide', { approval_id: approvalId, decision: 'denied' }, asCaller(ctx))
    },
  }
}
