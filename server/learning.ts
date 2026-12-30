import { isWakeRun, type CoworkerRunRow, type CoworkerRunStore } from './run-store'
import type { FinishedJob, ProcedureStore } from './procedures'
import type { CoworkerTurnsDeps } from './turns'
import type { CoworkerWaitRow, CoworkerWaitStore } from './waits'

/**
 * Which finished jobs the co-workers may learn a procedure from (procedures.ts), decided by where the
 * job ran and who asked, never by what it says. A job that waited is done over several runs: each of
 * them has to qualify.
 *
 * Not: a direct message or a private channel, anything the co-worker noticed by itself, work another
 * co-worker handed on, and a job a mail continued (what came next may be what the mail asked for).
 */

export type LearningDeps = {
  steps: Pick<ProcedureStore, 'stepsOf'>
  runs: Pick<CoworkerRunStore, 'get'>
  waits: Pick<CoworkerWaitStore, 'wokenBy' | 'listLive'>
} & Pick<CoworkerTurnsDeps, 'messages' | 'rhythms' | 'tasks'>

/** Every run of the job `last` ends, oldest first, and the waits between them. */
async function jobOf(d: LearningDeps, last: CoworkerRunRow): Promise<{ runs: CoworkerRunRow[]; waits: CoworkerWaitRow[] }> {
  const runs = new Map([[last.id, last]])
  const waits: CoworkerWaitRow[] = []
  // A Map hands out what is added while it is walked.
  for (const run of runs.values()) {
    for (const w of await d.waits.wokenBy(run.id)) {
      waits.push(w)
      if (runs.has(w.runId)) continue
      const before = await d.runs.get(w.runId)
      if (before) runs.set(before.id, before)
    }
  }
  return { runs: [...runs.values()].sort((a, b) => a.triggeredAt.getTime() - b.triggeredAt.getTime()), waits }
}

/** The job this run finished, when it is finished and may be learned from; else null. */
export async function finishedJob(d: LearningDeps, last: CoworkerRunRow, result: string): Promise<FinishedJob | null> {
  const { runs, waits } = await jobOf(d, last)
  if (waits.some((w) => w.outcome === 'mail')) return null
  const live = await d.waits.listLive(last.coworkerUserId)
  if (live.some((w) => runs.some((r) => r.id === w.runId))) return null

  const people = new Map((await d.messages.listPeople()).map((p) => [p.id, p.kind]))
  const asked: string[] = []
  for (const run of runs) {
    if (run.matterId !== null || run.triggerKind === 'event' || run.triggerKind === 'dm' || run.delegationChain.length > 0) return null
    if (!run.requestedByUserId || people.get(run.requestedByUserId) !== 'human') return null
    if (run.taskId === null) {
      const c = run.conversationId ? await d.messages.getConversation(run.conversationId) : null
      if (!c || c.kind !== 'channel' || c.private) return null
    }
    // A run that continued the job by itself brought no new words.
    if (isWakeRun(run)) continue
    if (run.triggerMessageId) {
      const message = await d.messages.getMessage(run.triggerMessageId)
      if (!message || message.deletedAt) return null
      asked.push(message.body)
    } else if (run.rhythmId) {
      const rhythm = await d.rhythms.get(run.rhythmId)
      if (!rhythm) return null
      asked.push(rhythm.instruction)
    }
  }
  if (last.taskId) {
    const task = await d.tasks.get(last.coworkerUserId, last.taskId)
    // Still open: the co-worker said what blocks it. Made by the assistant: its text may come from a mail.
    if (!task || task.status === 'open' || task.createdVia !== 'person') return null
    asked.unshift(`${task.title}\n${task.context}`)
  }
  const request = asked.join('\n\n').trim()
  if (!request) return null
  return { runId: last.id, coworkerId: last.coworkerUserId, request, steps: await d.steps.stepsOf(runs.map((r) => r.id)), result }
}
