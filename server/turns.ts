import type { RhythmRow } from './rhythms'
import type { CoworkerRunPatch, CoworkerRunRow, CoworkerRunStore, NewCoworkerRun, ThreadKey } from './run-store'
import type { CoworkerView, OrgChartEntry } from './service'
import { mentionHandleOf } from '../published/handle'
import { toolErrorCode } from 'eigen-sdk/official'
import type { Conversation, MessageDto, MessagesChat, Person } from './messages-types'
import type { CoworkerStopReason } from '../published/ports'
import type { CoworkerAssignedTask as AssignedTaskView, ModuleAiSource as SlotSource } from 'eigen-sdk/official'
import { coworkersHost } from './host'
import type { CoworkerReplyDueInput } from '../decision-kinds'
import { assembleCoworkerPrompt, coworkerTurnInput, type CoworkerPromptInput, type PromptPerson } from './prompt'
import { decideClaim, isThreadTurn, isWakeRun } from './run-store'
import { coworkerRunSessionId, coworkerSessionId, coworkerTaskSessionId, coworkerTriggerFor, TASK_COMMENT_KEY, threadRootOf } from './triggers'
import type { MatterRow } from './matters'
import type { FinishedJob, RunStep } from './procedures'
import { eventIdOf } from './events'
import { limitOf, newWait, releaseWaits, WAIT_MAX_DAYS, WAKE_LIMIT, type CoworkerWaitRow, type CoworkerWaitStore } from './waits'

/**
 * The co-worker turn in Messages (plan/phase-ai-coworkers.md §5, §6, C3).
 *
 * A message that asks a co-worker for a turn (triggers.ts) queues exactly one
 * turn for it — once per (co-worker, message), whichever app process hears it
 * first (coworker_run's unique index). The thread is then drained: its turns
 * for that co-worker are claimed one at a time, oldest trigger first, under the
 * thread's lock (run-store.ts decideClaim). A claimed turn:
 *
 *   1. reloads the co-workers into the runtime (its model and cap as stored now);
 *   2. assembles its prompt (prompt.ts) from the role card, the org chart, the
 *      company, the thread as the co-worker may read it, and the trigger;
 *   3. runs as the co-worker itself (runtime.dispatchAsAgent: its principal,
 *      its model, billed to its user id) inside a trace named by the run id, so
 *      the cost log's rows of this turn are exactly the turn's cost;
 *   4. posts the answer as the co-worker in the same thread.
 *
 * Its @mentions trigger the next co-worker (step 1 again): that is the
 * collaboration. Budgets never stop silently: a thread allows THREAD_TURN_BUDGET
 * co-worker turns without a person's message in between; the daily cap refuses
 * (budget_exceeded); a model failure fails the turn. Each posts a short note as
 * the co-worker saying where things stand and @mentions its accountable human,
 * and marks the run stopped/failed with the error. Nothing is retried.
 *
 * Work runs (C6) are the co-worker acting on its own: a rhythm's slot
 * (rhythms.ts) and a task assigned to it (tasks.assign; a person's follow-up
 * comment queues one more). They are claimed one by one (`work`): a rhythm
 * posts a new top-level message in its conversation (the co-worker must still
 * be a member of it, else the run stops with not_member); an assignment answers
 * with a comment on the task and completes it itself (tasks.complete) when the
 * work is done. Every finished or stopped work run lands in the "Needs you" of
 * the co-worker's accountable human, and for an assignment of the assigner.
 *
 * A job that waits (waits.ts) continues in a run of its own, in the same thread or on the same task
 * and in the same durable session: queued by whatever it waited for, with the co-worker's note and what
 * happened in its prompt. A call that needs a person's approval makes such a wait by itself.
 *
 * Event runs (events.ts) are about something the co-worker noticed by itself: a run with a matter
 * (`matterId`). Nobody asked, so it is dispatched limited (limited-tools.ts: it reads and prepares),
 * and so is every run that continues it until a person answers. What it writes is not posted here: it
 * goes to matters.ts, which tells the person the co-worker answers to now, later or not at all. When it
 * fails or stops, the run log says why and nobody gets a message.
 *
 * Procedures (procedures.ts): a prompt names the few that are near to the turn's job, and a finished job
 * may become one, in the background after the run has ended. Neither ever stops or fails a turn.
 */

export const THREAD_TURN_BUDGET = 8
export const TRANSCRIPT_LIMIT = 30
export const HEARTBEAT_MS = 30_000
/** A running turn whose heartbeat is older than this lost its process. */
export const STALE_AFTER_MS = 120_000

export type CompanyContext = { name: string | null; profile: string | null; brandVoice: string | null }

export type CoworkerDirectory = {
  get(userId: string): Promise<CoworkerView>
  orgChart(): Promise<{ people: OrgChartEntry[] }>
}

/** The runtime as the turns use it. */
export type CoworkerAgents = {
  /** Re-reads the enabled co-workers into the runtime (model, cap, prompt function). */
  reload(): Promise<void>
  dispatch(agentId: string, sessionId: string, input: string, options: { requestedBy?: string; turnId: string; /** Nobody asked for this run: it may only read and prepare. */ limited: boolean; onApproval(approval: { approvalId: string; tool: string }): void; /** A tool call ended. */ onStep(step: RunStep): void }): Promise<string>
}

/** The assembled prompt of each running turn, by session, for the agent's `instructions` function. */
export class TurnPrompts {
  private readonly bySession = new Map<string, string>()

  set(sessionId: string, text: string): void {
    if (this.bySession.has(sessionId)) throw new Error(`a co-worker turn is already running in session ${sessionId}`)
    this.bySession.set(sessionId, text)
  }

  get(sessionId: string): string {
    const text = this.bySession.get(sessionId)
    if (text === undefined) {
      throw new Error(`no co-worker turn is running in session ${sessionId}: a co-worker runs only through its turns (../server/turns.ts)`)
    }
    return text
  }

  delete(sessionId: string): void {
    this.bySession.delete(sessionId)
  }
}

/** What a turn reads of Messages (an official module): its `messages.chat` port, under its own access rules. */
export type CoworkerMessages = Pick<MessagesChat, 'getConversation' | 'getMessage' | 'memberIds' | 'listPeople' | 'canUse' | 'listMessages' | 'listThread'>

export type CoworkerTurnsDeps = {
  /** Where the company's calls go: on eigenInference a stop note names no model or provider (wish 60bd7be2). */
  aiSource: () => Promise<SlotSource>
  runs: CoworkerRunStore
  waits: CoworkerWaitStore
  messages: CoworkerMessages
  coworkers: CoworkerDirectory
  /** The company as the co-worker may read it (name, what it does, brand voice). */
  company: (coworkerId: string) => Promise<CompanyContext>
  agents: CoworkerAgents
  prompts: TurnPrompts
  /**
   * Shows the co-worker as writing in the thread ("<name> is typing…", Contribute 14aea69d)
   * until the returned stop is called: from the turn's start to its reply or its end.
   */
  typing(entry: { conversationId: string; threadRootId: string | null; userId: string }): () => void
  /** Posts as the co-worker (messages.post through the kernel, as its principal). */
  post(coworkerId: string, input: { conversationId: string; body: string; parentId: string | null }): Promise<{ id: string }>
  /**
   * Does a person's message that reached the co-worker (a DM, an @mention) call for its reply?
   * The decision kind coworkers.reply_due (Clef, enforced; wish 7232634b): false queues no turn, so a
   * summary or report shared with it gets no reply. Throws when Clef gave no answer (fail loud).
   */
  replyDue(input: CoworkerReplyDueInput): Promise<boolean>
  /** What one turn's model calls cost (USD): the cost log's rows of the run's trace for that user id. */
  turnCost(coworkerId: string, runId: string): Promise<number>
  /** Runs `fn` in the trace named `runId` (the gateway tags every cost-log row with it). */
  inTrace<T>(runId: string, fn: () => Promise<T>): Promise<T>
  /** The rhythm of a rhythm run, as stored now; null when it was deleted. */
  rhythms: { get(id: string): Promise<RhythmRow | null> }
  /** A task given to the co-worker: read as it (null when gone or no longer its), and its answer posted as its comment (tasks.comment as itself). */
  tasks: {
    get(coworkerId: string, taskId: string): Promise<AssignedTaskView | null>
    comment(coworkerId: string, taskId: string, body: string): Promise<void>
  }
  /** What the co-worker noticed by itself (matters.ts, event-sources.ts). */
  noticing: {
    matter(id: string): Promise<MatterRow | null>
    /** What happened, read as the co-worker now; null when it may not see it (any more), or it is gone or settled. */
    read(coworkerId: string, matter: Pick<MatterRow, 'kind' | 'subjectId'>, eventId: string): Promise<string | null>
    /** Clef decides whether the person hears of it: told, held for later, or nothing. */
    tell(view: CoworkerView, matterId: string, text: string): Promise<'told' | 'held' | 'silent'>
  }
  procedures: {
    /** The procedures a turn's prompt names, nearest to what it is about. */
    near(coworkerId: string, about: string): Promise<{ id: string; name: string; whenToUse: string }[]>
    /** Keeps the tools a run called with the run (its job may go on in another one). */
    saveSteps(runId: string, steps: readonly RunStep[]): Promise<void>
    /** The job this run finished, when the co-workers may learn from it (learning.ts); else null. */
    finished(run: CoworkerRunRow, result: string): Promise<FinishedJob | null>
    learn(job: FinishedJob): Promise<void>
  }
  now?: () => Date
  threadTurnBudget?: number
  heartbeatMs?: number
  staleAfterMs?: number
}

export type StopNoteReason = Exclude<CoworkerStopReason, 'unavailable' | 'not_member' | 'task_unavailable'> | 'limit_days' | 'limit_wakes'

/** The short note a co-worker posts when a turn cannot answer: where things stand, and its accountable human(s). */
export function stopNote(input: {
  reason: StopNoteReason
  humanHandle: string
  humanHandles?: string[]
  budget: number
  dailyCapUsd: number
  detail?: string
}): string {
  const handles = input.humanHandles && input.humanHandles.length > 0 ? input.humanHandles : [input.humanHandle]
  const human = handles.map((h) => `@${h}`).join(' ')
  const detail = input.detail ? ` (${input.detail.replace(/\s+/g, ' ').trim().slice(0, 240)})` : ''
  switch (input.reason) {
    case 'thread_budget':
      return `I'm stopping here: this thread had ${input.budget} AI co-worker turns in a row without a person. ${human}, where should we take it? Reply in this thread and we'll continue.`
    case 'daily_cap':
      return `I've reached my daily AI budget ($${input.dailyCapUsd.toFixed(2)}), so I can't answer this today. ${human}, raise my cap or pick this up tomorrow.`
    case 'model_error':
      return `I couldn't answer this: my model call failed${detail}. ${human}, please take a look; I won't retry on my own.`
    case 'post_error':
      return `I had an answer but couldn't post it here${detail}. ${human}, please take a look; I won't retry on my own.`
    case 'turn_error':
      return `I couldn't work on this${detail}. ${human}, please take a look; I won't retry on my own.`
    case 'interrupted':
      return `My turn here was interrupted (the server restarted while I was working). ${human}, ask me again if you still need an answer.`
    case 'limit_days':
      return `I waited ${WAIT_MAX_DAYS} days here and nothing came, so I'm stopping. ${human}, tell me here if I should carry on.`
    case 'limit_wakes':
      return `I picked this up ${WAKE_LIMIT} times on my own and it still isn't done, so I'm stopping. ${human}, tell me here how to carry on.`
  }
}

/** What the run log says when a waiting job ran into one of its limits. */
const LIMIT_ERROR = {
  limit_days: `nothing came within ${WAIT_MAX_DAYS} days`,
  limit_wakes: `the job was continued ${WAKE_LIMIT} times without getting done`,
} as const

const MATTER_CLOSED = 'the matter was closed as not useful before this run'

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err))

/** What the note says about a failed turn: an empty reply's cause and what to change (wish c37fcfe6), else the error. */
const noteText = (err: unknown) => {
  // The core's sentences for an empty model reply (the host's modelFailures).
  return coworkersHost().modelFailures.emptyReply(err) ?? errorText(err)
}

type ThreadView = { messages: MessageDto[]; hasOlder: boolean; lastHumanAt: Date | null }

/** A work run ready to dispatch, or why it stops before the model is asked. */
type Prepared = { stop: CoworkerStopReason; error: string } | { sessionId: string; prompt: CoworkerPromptInput }

/** The message frames a co-worker hears (MessagesHub 'message' frames, action 'created'). */
export type HeardMessage = Pick<MessageDto, 'id' | 'conversationId' | 'authorId' | 'body' | 'parentId' | 'deleted' | 'call' | 'createdAt'>

export class CoworkerTurns {
  private readonly now: () => Date
  private readonly budget: number
  private readonly heartbeatMs: number
  private readonly staleAfterMs: number
  private readonly inFlight = new Set<Promise<void>>()
  private readonly draining = new Map<string, Promise<void>>()
  private readonly again = new Set<string>()
  /** The run of each session that is with the model right now (coworkers.wait finds its job here). */
  private readonly active = new Map<string, CoworkerRunRow>()
  private stopped = false

  constructor(private readonly deps: CoworkerTurnsDeps) {
    this.now = deps.now ?? (() => new Date())
    this.budget = deps.threadTurnBudget ?? THREAD_TURN_BUDGET
    this.heartbeatMs = deps.heartbeatMs ?? HEARTBEAT_MS
    this.staleAfterMs = deps.staleAfterMs ?? STALE_AFTER_MS
  }

  /** No new turn is queued or claimed after this; a turn that runs finishes. */
  stop(): void {
    this.stopped = true
  }

  /** Resolves once nothing is queued, claimed or running in this process (specs). */
  async idle(): Promise<void> {
    while (this.inFlight.size > 0) await Promise.allSettled([...this.inFlight])
  }

  /** A new message `coworkerId` may see: queues its turn when the message asks for one, then drains the thread. */
  onMessage(coworkerId: string, message: HeardMessage): Promise<void> {
    if (this.stopped) return Promise.resolve()
    return this.track(this.trigger(coworkerId, message))
  }

  /** Drains one thread for one co-worker (also after a restart, for turns queued before it). */
  drain(coworkerId: string, key: ThreadKey): Promise<void> {
    const name = `${coworkerId}|${key.conversationId}|${key.threadRootId ?? 'main'}`
    const running = this.draining.get(name)
    if (running) {
      this.again.add(name)
      return running
    }
    const run = (async () => {
      do {
        this.again.delete(name)
        await this.drainThread(coworkerId, key)
      } while (this.again.has(name) && !this.stopped)
    })().finally(() => this.draining.delete(name))
    this.draining.set(name, run)
    return this.track(run)
  }

  /** Claims and runs a queued work run (a rhythm's slot, an assignment) in this process; a run another process claimed is left to it. */
  work(runId: string): Promise<void> {
    if (this.stopped) return Promise.resolve()
    return this.track(this.workRun(runId))
  }

  /** Starts a queued run, whichever kind it is. */
  start(run: CoworkerRunRow): Promise<void> {
    if (!isThreadTurn(run)) return this.work(run.id)
    if (!run.conversationId) throw new Error(`co-worker run ${run.id} answers in a thread but names no conversation`)
    return this.stopped ? Promise.resolve() : this.drain(run.coworkerUserId, { conversationId: run.conversationId, threadRootId: run.threadRootId })
  }

  /** The run whose model call runs in `sessionId` in this process; null when none does. */
  activeRun(sessionId: string): CoworkerRunRow | null {
    return this.active.get(sessionId) ?? null
  }

  /**
   * Drains every thread with a queued or running turn: at start (turns queued
   * before a restart) and on a sweep, so a turn whose process died is recovered
   * as interrupted once its heartbeat is stale, and what waited behind it runs.
   * Work runs are claimed one by one; a lost one is recovered the same way.
   */
  async resume(): Promise<void> {
    if (this.stopped) return
    const seen = new Set<string>()
    const drains: Promise<void>[] = []
    const unfinished = await this.deps.runs.listUnfinished()
    const staleBefore = new Date(this.now().getTime() - this.staleAfterMs)
    for (const r of unfinished.filter((x) => !isThreadTurn(x))) {
      if (r.status === 'queued') {
        drains.push(this.work(r.id))
        continue
      }
      const lost = await this.deps.runs.interruptIfStale(r.id, staleBefore, this.now())
      if (lost && !(await this.wakeAgain(lost))) drains.push(this.track(this.afterWork(lost, null, 'interrupted')))
    }
    for (const r of unfinished.filter(isThreadTurn)) {
      if (!r.conversationId) continue
      const name = `${r.coworkerUserId}|${r.conversationId}|${r.threadRootId ?? 'main'}`
      if (seen.has(name)) continue
      seen.add(name)
      drains.push(this.drain(r.coworkerUserId, { conversationId: r.conversationId, threadRootId: r.threadRootId }))
    }
    await Promise.all(drains)
  }

  private track(p: Promise<void>): Promise<void> {
    this.inFlight.add(p)
    void p.finally(() => this.inFlight.delete(p)).catch(() => {})
    return p
  }

  private async trigger(coworkerId: string, m: HeardMessage): Promise<void> {
    const d = this.deps.messages
    const c = await d.getConversation(m.conversationId)
    if (!c) return
    const people = await d.listPeople()
    const kind = coworkerTriggerFor({
      coworkerId,
      message: { id: m.id, authorId: m.authorId, body: m.body, parentId: m.parentId, deleted: m.deleted, isCallLine: m.call !== null },
      conversationKind: c.kind,
      people,
    })
    const key: ThreadKey = { conversationId: c.id, threadRootId: threadRootOf(m, c.kind) }
    // The co-worker waits for a reply in this thread: the next message by somebody else is it, @mention or not.
    const awaited = m.authorId !== coworkerId && !m.deleted && m.call === null && (await this.deps.waits.hasOpenReply(coworkerId, key))
    if (!kind && !awaited) return
    // A member of the conversation: it may post there, like a person (a private channel it is not in does not ask it).
    if (!(await d.canUse(coworkerId, c, 'edit'))) return
    // Switched off or removed in any process since this one loaded it: it does not take turns.
    const view = await this.deps.coworkers.get(coworkerId)
    if (!view.enabled || view.removedAt) return
    const run: NewCoworkerRun = {
      coworkerUserId: coworkerId,
      triggerKind: kind ?? (c.kind === 'dm' ? 'dm' : 'mention'),
      conversationId: key.conversationId,
      threadRootId: key.threadRootId,
      triggerMessageId: m.id,
      requestedByUserId: m.authorId,
      triggeredAt: new Date(m.createdAt),
      rhythmId: null,
      taskId: null,
      triggerKey: null,
      // A message turn starts no task chain; the thread budget bounds message ping-pong.
      delegationChain: [],
    }
    if (awaited && (await this.deps.waits.wakeWithMessage(run, this.now()))) {
      await this.drain(coworkerId, key)
      return
    }
    if (!kind) return
    // Wish 7232634b: the co-worker answers only when the message calls for a reply (Clef decides; never the LLM, never keywords).
    const author = people.find((p) => p.id === m.authorId)
    const due = await this.deps.replyDue({
      coworker: { id: view.id, name: view.name, title: view.title, lens: view.lens },
      message: {
        id: m.id,
        trigger: kind,
        conversationKind: c.kind,
        isReply: m.parentId !== null,
        authorId: m.authorId,
        authorName: author ? author.name.trim() || author.email : 'Former member',
        body: m.body,
      },
    })
    if (!due) return
    await this.deps.runs.enqueue(run)
    // Every process that heard it drains: the claim decides who runs it (a redelivery finds it queued or running).
    await this.drain(coworkerId, key)
  }

  private async drainThread(coworkerId: string, key: ThreadKey): Promise<void> {
    const d = this.deps.messages
    for (;;) {
      if (this.stopped) return
      const c = await d.getConversation(key.conversationId)
      if (!c) return
      let thread: ThreadView | null = null
      let unreadable: string | null = null
      try {
        thread = await this.readThread(coworkerId, c, key.threadRootId)
      } catch (err) {
        unreadable = errorText(err)
      }
      const now = this.now()
      const decision = await this.deps.runs.withThread(key, async (tx) => {
        const decided = decideClaim(await tx.relevant(thread?.lastHumanAt ?? null), {
          coworkerUserId: coworkerId,
          now,
          staleBefore: new Date(now.getTime() - this.staleAfterMs),
          lastHumanAt: thread?.lastHumanAt ?? null,
          budget: this.budget,
        })
        for (const r of decided.interrupted) {
          await tx.update(r.id, { status: 'failed', stopReason: 'interrupted', endedAt: now, error: 'the turn stopped beating: its server process ended during the turn' })
        }
        const next = decided.next
        if ((next.kind === 'claim' || next.kind === 'over_budget') && unreadable !== null) {
          // It can no longer read the thread (it left the channel, the thread was deleted): nothing to answer in.
          await tx.update(next.run.id, { status: 'failed', stopReason: 'turn_error', startedAt: now, endedAt: now, error: `the thread could not be read: ${unreadable}` })
        } else if (next.kind === 'over_budget') {
          await tx.update(next.run.id, {
            status: 'stopped',
            stopReason: 'thread_budget',
            endedAt: now,
            error: `the thread had ${next.turnsUsed} co-worker turns without a person's message (budget ${this.budget})`,
          })
        } else if (next.kind === 'claim') {
          await tx.update(next.run.id, { status: 'running', startedAt: now, heartbeatAt: now })
        }
        return decided
      })
      for (const r of decision.interrupted) if (!(await this.wakeAgain(r))) await this.postNote(r, 'interrupted')
      const next = decision.next
      if (next.kind === 'busy' || next.kind === 'empty') return
      if (unreadable !== null || thread === null) continue
      if (next.kind === 'over_budget') {
        if (!next.noteAlreadyPosted) await this.postNote(next.run, 'thread_budget')
        continue
      }
      await this.runTurn(next.run, c, thread, next.turnsUsed)
    }
  }

  /** The thread as the co-worker may read it: a channel thread or DM thread (root + replies), or a DM's main log. */
  private async readThread(coworkerId: string, c: Conversation, threadRootId: string | null): Promise<ThreadView> {
    const d = this.deps.messages
    const people = new Map((await d.listPeople()).map((p) => [p.id, p]))
    let all: MessageDto[]
    let shown: MessageDto[]
    let hasOlder: boolean
    if (threadRootId) {
      const { parent, replies } = await d.listThread(coworkerId, threadRootId)
      all = [parent, ...replies]
      const keep = TRANSCRIPT_LIMIT - 1
      shown = [parent, ...replies.slice(-keep)]
      hasOlder = replies.length > keep
    } else {
      const page = await d.listMessages(coworkerId, c.id, { limit: TRANSCRIPT_LIMIT })
      all = page.messages
      shown = page.messages
      hasOlder = page.hasMore
    }
    let lastHumanAt: Date | null = null
    for (const m of all) {
      if (m.deleted || m.call !== null || people.get(m.authorId)?.kind !== 'human') continue
      const at = new Date(m.createdAt)
      if (!lastHumanAt || at > lastHumanAt) lastHumanAt = at
    }
    return { messages: shown.filter((m) => !m.deleted && m.call === null), hasOlder, lastHumanAt }
  }

  private async runTurn(run: CoworkerRunRow, c: Conversation, thread: ThreadView, turnsUsed: number): Promise<void> {
    let sessionId = coworkerSessionId(run.coworkerUserId, c.id, run.threadRootId)
    const beat = setInterval(() => {
      this.deps.runs.update(run.id, { heartbeatAt: this.now() }).catch((err: unknown) => console.error('[coworkers] turn heartbeat failed', { runId: run.id, err }))
    }, this.heartbeatMs)
    ;(beat as { unref?: () => void }).unref?.()
    let view: CoworkerView | null = null
    let promptSet = false
    let stopTyping = () => {}
    try {
      view = await this.deps.coworkers.get(run.coworkerUserId)
      if (!view.enabled || view.removedAt) {
        await this.finish(run, { status: 'stopped', stopReason: 'unavailable', error: 'the co-worker was switched off or removed before this turn ran' })
        return
      }
      const woken = await this.wokenBy(run)
      const limit = limitOf(woken)
      if (limit) {
        await this.finish(run, { status: 'stopped', error: LIMIT_ERROR[limit] })
        await this.postNote(run, limit, undefined, view)
        await this.afterWork(run, view, null)
        return
      }
      const matter = run.matterId === null ? null : await this.deps.noticing.matter(run.matterId)
      if (run.matterId !== null && matter?.status !== 'open') {
        await this.finish(run, { status: 'stopped', stopReason: 'unavailable', error: MATTER_CLOSED })
        return
      }
      // A job that began in another session of this thread (a check-in, an event) continues in that one.
      sessionId = woken[0]?.sessionId ?? sessionId
      if (!matter) stopTyping = this.deps.typing({ conversationId: c.id, threadRootId: run.threadRootId, userId: run.coworkerUserId })
      await this.deps.agents.reload()
      const prompt = await this.withProcedures(run, await this.withJob(run, woken, await this.promptInput(run, view, c, thread, turnsUsed, null, matter)))
      this.deps.prompts.set(sessionId, assembleCoworkerPrompt(prompt))
      promptSet = true
      let reply: string
      try {
        reply = await this.dispatchTurn(run, view.agentId, sessionId, prompt)
      } catch (err) {
        const costUsd = await this.deps.turnCost(run.coworkerUserId, run.id)
        const capped = toolErrorCode(err) === 'budget_exceeded'
        const reason: StopNoteReason = capped ? 'daily_cap' : 'model_error'
        await this.finish(run, { status: capped ? 'stopped' : 'failed', stopReason: reason, costUsd, error: errorText(err) })
        await this.postNote(run, reason, capped ? undefined : noteText(err), view)
        return
      }
      const costUsd = await this.deps.turnCost(run.coworkerUserId, run.id)
      if (!reply.trim()) {
        await this.finish(run, { status: 'failed', stopReason: 'model_error', costUsd, error: 'the model answered with no text' })
        await this.postNote(run, 'model_error', coworkersHost().modelFailures.noText(), view)
        return
      }
      if (matter) return await this.tellMatter(run, view, matter.id, reply, costUsd)
      try {
        await this.deps.post(run.coworkerUserId, { conversationId: c.id, body: reply, parentId: run.threadRootId })
        stopTyping()
      } catch (err) {
        await this.finish(run, { status: 'failed', stopReason: 'post_error', costUsd, error: errorText(err) })
        await this.postNote(run, 'post_error', errorText(err), view)
        return
      }
      await this.finish(run, { status: 'done', costUsd })
      await this.learn(run, reply)
    } catch (err) {
      console.error('[coworkers] a co-worker turn failed', { runId: run.id, err })
      await this.finish(run, { status: 'failed', stopReason: 'turn_error', error: errorText(err) })
      await this.postNote(run, 'turn_error', errorText(err), view ?? undefined)
    } finally {
      stopTyping()
      clearInterval(beat)
      if (promptSet) this.deps.prompts.delete(sessionId)
      await this.settleWaits(run)
    }
  }

  /** The turn's model call. A call that has to wait for a person's approval becomes a wait of its job at once. */
  private async dispatchTurn(run: CoworkerRunRow, agentId: string, sessionId: string, prompt: CoworkerPromptInput): Promise<string> {
    const recorded: Promise<unknown>[] = []
    const steps: RunStep[] = []
    this.active.set(sessionId, run)
    try {
      return await this.deps.inTrace(run.id, () =>
        this.deps.agents.dispatch(agentId, sessionId, coworkerTurnInput(prompt.trigger, prompt.woken), {
          ...(run.requestedByUserId ? { requestedBy: run.requestedByUserId } : {}),
          turnId: run.id,
          limited: run.matterId !== null,
          onStep: (step) => steps.push(step),
          onApproval: ({ approvalId, tool }) => {
            recorded.push(
              this.deps.waits
                .add(newWait(run, sessionId, { kind: 'approval', approvalId, tool }, this.now()))
                .catch((err: unknown) => console.error('[coworkers] recording the wait for an approval failed; the job will not continue by itself', { runId: run.id, approvalId, err })),
            )
          },
        }),
      )
    } finally {
      // Nothing is learned from what a co-worker noticed by itself.
      if (run.matterId === null && steps.length > 0) {
        recorded.push(this.deps.procedures.saveSteps(run.id, steps).catch((err: unknown) => console.error('[coworkers] keeping the steps of a run failed', { runId: run.id, err })))
      }
      await Promise.all(recorded)
      this.active.delete(sessionId)
    }
  }

  /** The prompt with the procedures near to what the turn is about. A turn works without them: a failure is logged. */
  private async withProcedures(run: CoworkerRunRow, prompt: CoworkerPromptInput): Promise<CoworkerPromptInput> {
    const { task, trigger, woken } = prompt
    const about = [
      ...(task ? [task.title, task.context] : []),
      ...(trigger.continuing ? (woken ?? []).flatMap((w) => (w.note ? [w.note] : [])) : [trigger.body]),
    ].join('\n')
    try {
      return { ...prompt, procedures: await this.deps.procedures.near(run.coworkerUserId, about) }
    } catch (err) {
      console.error('[coworkers] finding the procedures for a turn failed; it runs without them', { runId: run.id, err })
      return prompt
    }
  }

  /** Whether the job is finished is read now, before its waits are released; the learning runs in the background. */
  private async learn(run: CoworkerRunRow, reply: string): Promise<void> {
    const failed = (err: unknown) => console.error('[coworkers] learning from a finished job failed; nothing was stored', { runId: run.id, err })
    try {
      const job = await this.deps.procedures.finished(run, reply)
      if (job) void this.track(this.deps.procedures.learn(job).catch(failed))
    } catch (err) {
      failed(err)
    }
  }

  /** The end of a run about a matter: the person hears of it, or not (matters.ts). */
  private async tellMatter(run: CoworkerRunRow, view: CoworkerView, matterId: string, reply: string, costUsd: number): Promise<void> {
    try {
      const outcome = await this.deps.noticing.tell(view, matterId, reply)
      if (outcome === 'silent') await this.deps.waits.dropReplies(run.id, this.now())
      await this.finish(run, { status: 'done', costUsd })
    } catch (err) {
      console.error('[coworkers] telling what a co-worker noticed failed', { runId: run.id, matterId, err })
      await this.finish(run, { status: 'failed', stopReason: 'post_error', costUsd, error: errorText(err) })
    }
  }

  /** The waits this run continues; a run a message or comment asked for also answers the reply its place waited for. */
  private async wokenBy(run: CoworkerRunRow): Promise<CoworkerWaitRow[]> {
    if (run.triggerMessageId || run.triggerKey?.startsWith(TASK_COMMENT_KEY)) await this.deps.waits.answeredBy(run, this.now())
    return this.deps.waits.wokenBy(run.id)
  }

  /** The prompt with what the job waited for, and whether its turn before this one was cut off in the middle. */
  private async withJob(run: CoworkerRunRow, woken: CoworkerWaitRow[], prompt: CoworkerPromptInput): Promise<CoworkerPromptInput> {
    const before = await this.deps.runs.previousTurn(run)
    return {
      ...prompt,
      woken: woken.map((w) => ({ kind: w.kind, outcome: w.outcome!, tool: w.tool, note: w.note, since: w.createdAt.toISOString() })),
      interrupted: before?.stopReason === 'interrupted',
    }
  }

  /** The run has ended: what came for its job meanwhile wakes it now. A failure is made up for by the tick. */
  private async settleWaits(run: CoworkerRunRow): Promise<void> {
    try {
      await releaseWaits({ waits: this.deps.waits, start: (r) => this.startLogged(r), now: this.now }, await this.deps.waits.listFired(run.id))
    } catch (err) {
      console.error('[coworkers] continuing the job of an ended run failed', { runId: run.id, err })
    }
  }

  /** A wake run whose process died is queued once more (nobody asked for it who could ask again); false for any other run. */
  private async wakeAgain(lost: CoworkerRunRow): Promise<boolean> {
    const run = await this.deps.waits.requeue(lost, this.now())
    if (run) this.startLogged(run)
    return run !== null
  }

  private startLogged(run: CoworkerRunRow): void {
    this.start(run).catch((err: unknown) => console.error('[coworkers] a continued job failed', { runId: run.id, err }))
  }

  private async finish(run: CoworkerRunRow, patch: CoworkerRunPatch): Promise<void> {
    try {
      await this.deps.runs.update(run.id, { ...patch, endedAt: this.now() })
    } catch (err) {
      // The run stays 'running' and is recovered as interrupted once its heartbeat is stale.
      console.error('[coworkers] recording the end of a co-worker turn failed', { runId: run.id, patch, err })
    }
  }

  /** Posts the stop note as the co-worker in the run's thread, @mentioning its accountable human(s). A failed note is logged on the run. */
  /** An error's sentence as the company may read it (eigenInference: no model or provider named). */
  private async facing(detail: string | undefined): Promise<string | undefined> {
    if (detail === undefined) return undefined
    return coworkersHost().modelFailures.facing(detail, (await this.deps.aiSource()) === 'eigeninference')
  }

  private async postNote(run: CoworkerRunRow, reason: StopNoteReason, rawDetail?: string, known?: CoworkerView): Promise<void> {
    try {
      // Nobody asked for the run: nobody gets a note about it. The run log says why it ended.
      if (!run.conversationId || run.matterId !== null) return
      const detail = await this.facing(rawDetail)
      const view = known ?? (await this.deps.coworkers.get(run.coworkerUserId))
      const accountableList =
        view.accountableHumans.length > 0
          ? view.accountableHumans
          : view.accountableHuman
            ? [view.accountableHuman]
            : []
      if (accountableList.length === 0) throw new Error(`co-worker ${view.id} has no accountable human (removed)`)
      const directory = await this.deps.messages.listPeople()
      const humanHandles: string[] = []
      for (const h of accountableList) {
        const person = directory.find((p) => p.id === h.id)
        if (!person) throw new Error(`the accountable human ${h.id} is not in the people directory`)
        humanHandles.push(mentionHandleOf(person))
      }
      const body = stopNote({
        reason,
        humanHandle: humanHandles[0]!,
        humanHandles,
        budget: this.budget,
        dailyCapUsd: view.dailyCapUsd,
        ...(detail ? { detail } : {}),
      })
      await this.deps.post(run.coworkerUserId, { conversationId: run.conversationId, body, parentId: run.threadRootId })
    } catch (err) {
      console.error('[coworkers] posting a co-worker stop note failed', { runId: run.id, reason, err })
      await this.deps.runs
        .update(run.id, { error: `${run.error ? `${run.error}; ` : ''}the note could not be posted: ${errorText(err)}` })
        .catch((e: unknown) => console.error('[coworkers] recording a failed stop note failed', { runId: run.id, e }))
    }
  }

  private async promptInput(
    run: CoworkerRunRow,
    view: CoworkerView,
    c: Conversation | null,
    thread: ThreadView | null,
    turnsUsed: number | null,
    work: { triggerBody: string; followUp?: boolean; task?: AssignedTaskView } | null = null,
    matter: MatterRow | null = null,
  ): Promise<CoworkerPromptInput> {
    const d = this.deps.messages
    const [peopleList, chart, company] = await Promise.all([d.listPeople(), this.deps.coworkers.orgChart(), this.deps.company(view.id)])
    const people = new Map(peopleList.map((p) => [p.id, p]))
    const person = (id: string | null): PromptPerson => {
      const p: Person | undefined = id ? people.get(id) : undefined
      if (!p) return { id: id ?? 'unknown', name: 'Former member', kind: 'human', handle: null }
      if (p.kind === undefined) throw new Error(`the people directory gives no kind (human | coworker) for ${p.id}`)
      return { id: p.id, name: p.name.trim() || p.email, kind: p.kind, handle: mentionHandleOf(p) }
    }
    const byId = new Map(chart.people.map((e) => [e.id, e]))
    const accountableList =
      view.accountableHumans.length > 0
        ? view.accountableHumans
        : view.accountableHuman
          ? [view.accountableHuman]
          : []
    if (accountableList.length === 0) throw new Error(`co-worker ${view.id} has no accountable human (removed)`)
    const managerIds = view.reportsToUserIds.length > 0 ? view.reportsToUserIds : view.reportsToUserId ? [view.reportsToUserId] : []
    const managers = managerIds.map((id) => byId.get(id)).filter((e): e is OrgChartEntry => Boolean(e))
    const triggerMessage = run.triggerMessageId ? await d.getMessage(run.triggerMessageId) : null
    const memberIds = c?.kind === 'dm' ? await d.memberIds(c.id) : []
    const t = work?.task
    return {
      self: {
        id: view.id,
        name: view.name,
        handle: person(view.id).handle ?? view.slug,
        title: view.title,
        accountabilities: view.accountabilities,
        lens: view.lens,
        reportsTo: managers[0] ? { name: managers[0].name, kind: managers[0].kind } : null,
        reportsToList: managers.map((m) => ({ name: m.name, kind: m.kind })),
        accountableHuman: person(accountableList[0]!.id),
        accountableHumans: accountableList.map((h) => person(h.id)),
      },
      org: chart.people.map((e) => {
        const entryManagerIds = e.reportsToUserIds.length > 0 ? e.reportsToUserIds : e.reportsToUserId ? [e.reportsToUserId] : []
        const reportsToNames = entryManagerIds.map((id) => byId.get(id)?.name).filter((n): n is string => Boolean(n))
        return {
          ...person(e.id),
          name: e.name,
          kind: e.kind,
          title: e.title,
          accountabilities: e.accountabilities,
          reportsToName: reportsToNames[0] ?? null,
          reportsToNames,
        }
      }),
      company,
      conversation: c
        ? {
            kind: c.kind,
            title:
              c.kind === 'dm'
                ? memberIds
                    .filter((id) => id !== view.id)
                    .map((id) => person(id).name)
                    .join(', ')
                : `#${c.name}`,
            inThread: run.threadRootId !== null,
          }
        : null,
      transcript: (thread?.messages ?? []).map((m) => ({ author: person(m.authorId), body: m.body, at: m.createdAt })),
      hasOlder: thread?.hasOlder ?? false,
      task: t
        ? {
            id: t.id,
            title: t.title,
            context: t.context,
            dueOn: t.dueOn,
            assigner: person(t.assigner.id),
            comments: t.comments.map((x) => ({ author: person(x.author.id), body: x.body, at: x.at })),
          }
        : null,
      trigger: {
        kind: run.triggerKind,
        ...(isWakeRun(run) ? { continuing: true } : {}),
        from: person(run.requestedByUserId),
        body: work ? work.triggerBody : triggerMessage && !triggerMessage.deletedAt ? triggerMessage.body : '(the message was deleted)',
        ...(work?.followUp ? { followUp: true } : {}),
      },
      ...(matter
        ? {
            noticed: {
              kind: matter.kind,
              // Only what this person was told, not one it answered to before.
              ...(matter.toldTo === view.accountableHuman?.id ? { toldAt: matter.toldAt!.toISOString(), toldText: matter.toldText } : { toldAt: null, toldText: null }),
              heldText: matter.heldText,
            },
          }
        : {}),
      // A job that continues by itself may run in a thread whose turns are used up.
      turnsLeft: turnsUsed === null ? null : Math.max(1, this.budget - turnsUsed),
    }
  }

  // --- work runs (C6): rhythms and assignments ---------------------------------

  private async workRun(runId: string): Promise<void> {
    const claimed = await this.deps.runs.claimWork(runId, this.now())
    if (!claimed) return
    await this.workTurn(claimed)
    // A task's runs go one at a time: a comment that came in meanwhile runs next.
    if (claimed.taskId && !this.stopped) {
      const next = (await this.deps.runs.listUnfinished())
        .filter((r) => r.taskId === claimed.taskId && r.status === 'queued')
        .sort((a, b) => a.triggeredAt.getTime() - b.triggeredAt.getTime() || a.id.localeCompare(b.id))[0]
      if (next) await this.workRun(next.id)
    }
  }

  private async workTurn(run: CoworkerRunRow): Promise<void> {
    const beat = setInterval(() => {
      this.deps.runs.update(run.id, { heartbeatAt: this.now() }).catch((err: unknown) => console.error('[coworkers] turn heartbeat failed', { runId: run.id, err }))
    }, this.heartbeatMs)
    ;(beat as { unref?: () => void }).unref?.()
    let view: CoworkerView | null = null
    let sessionId: string | null = null
    try {
      view = await this.deps.coworkers.get(run.coworkerUserId)
      if (!view.enabled || view.removedAt) {
        await this.finish(run, { status: 'stopped', stopReason: 'unavailable', error: 'the co-worker was switched off or removed before this turn ran' })
        return await this.afterWork(run, view, null)
      }
      const woken = await this.wokenBy(run)
      const limit = limitOf(woken)
      if (limit) {
        await this.finish(run, { status: 'stopped', error: LIMIT_ERROR[limit] })
        return await this.afterWork(run, view, limit)
      }
      const prepared =
        run.triggerKind === 'rhythm'
          ? await this.prepareRhythm(run, view)
          : run.triggerKind === 'event'
            ? await this.prepareEvent(run, view)
            : await this.prepareAssignment(run, view)
      if ('stop' in prepared) {
        await this.finish(run, { status: 'stopped', stopReason: prepared.stop, error: prepared.error })
        return await this.afterWork(run, view, null)
      }
      await this.deps.agents.reload()
      // A check-in and an event run start fresh; an earlier turn in their conversation is not their own.
      const prompt = await this.withProcedures(run, run.triggerKind !== 'assignment' ? prepared.prompt : await this.withJob(run, woken, prepared.prompt))
      this.deps.prompts.set(prepared.sessionId, assembleCoworkerPrompt(prompt))
      sessionId = prepared.sessionId
      const agentId = view.agentId
      let reply: string
      try {
        reply = await this.dispatchTurn(run, agentId, prepared.sessionId, prompt)
      } catch (err) {
        const costUsd = await this.deps.turnCost(run.coworkerUserId, run.id)
        const capped = toolErrorCode(err) === 'budget_exceeded'
        const reason: StopNoteReason = capped ? 'daily_cap' : 'model_error'
        await this.finish(run, { status: capped ? 'stopped' : 'failed', stopReason: reason, costUsd, error: errorText(err) })
        return await this.afterWork(run, view, reason, capped ? undefined : noteText(err))
      }
      const costUsd = await this.deps.turnCost(run.coworkerUserId, run.id)
      if (!reply.trim()) {
        await this.finish(run, { status: 'failed', stopReason: 'model_error', costUsd, error: 'the model answered with no text' })
        return await this.afterWork(run, view, 'model_error', coworkersHost().modelFailures.noText())
      }
      if (run.matterId !== null) return await this.tellMatter(run, view, run.matterId, reply, costUsd)
      let posted: { id: string } | null = null
      try {
        if (run.triggerKind === 'rhythm') {
          // A top-level post: its own thread, so replies to it (and @mentions there) are a thread like any other.
          posted = await this.deps.post(run.coworkerUserId, { conversationId: run.conversationId!, body: reply, parentId: null })
        } else {
          await this.deps.tasks.comment(run.coworkerUserId, run.taskId!, reply)
        }
      } catch (err) {
        await this.finish(run, { status: 'failed', stopReason: 'post_error', costUsd, error: errorText(err) })
        return await this.afterWork(run, view, 'post_error', errorText(err))
      }
      // A waiting job goes on in the post's thread; in a DM people answer in its main log, where the job already is.
      if (posted && prompt.conversation?.kind === 'channel') await this.deps.waits.rehome(run.id, posted.id)
      const where = posted ? { threadRootId: posted.id } : {}
      await this.finish(run, { status: 'done', costUsd, ...where })
      await this.afterWork({ ...run, ...where }, view, null)
      await this.learn(run, reply)
    } catch (err) {
      console.error('[coworkers] a co-worker work turn failed', { runId: run.id, err })
      await this.finish(run, { status: 'failed', stopReason: 'turn_error', error: errorText(err) })
      await this.afterWork(run, view, 'turn_error', errorText(err))
    } finally {
      clearInterval(beat)
      if (sessionId) this.deps.prompts.delete(sessionId)
      await this.settleWaits(run)
    }
  }

  private async prepareRhythm(run: CoworkerRunRow, view: CoworkerView): Promise<Prepared> {
    const rhythm = run.rhythmId ? await this.deps.rhythms.get(run.rhythmId) : null
    if (!rhythm) return { stop: 'unavailable', error: 'the rhythm was deleted before this run' }
    const d = this.deps.messages
    const c = run.conversationId ? await d.getConversation(run.conversationId) : null
    if (!c || !(await d.canUse(view.id, c, 'edit'))) {
      return { stop: 'not_member', error: `${view.name} is not a member of the rhythm's conversation (any more), so it could not post there` }
    }
    const thread = await this.readThread(view.id, c, null)
    return {
      sessionId: coworkerRunSessionId(view.id, run.id),
      prompt: await this.promptInput(run, view, c, thread, null, { triggerBody: rhythm.instruction }),
    }
  }

  private async prepareEvent(run: CoworkerRunRow, view: CoworkerView): Promise<Prepared> {
    if (run.matterId === null || run.triggerKey === null) throw new Error(`event run ${run.id} names no matter or event`)
    const matter = await this.deps.noticing.matter(run.matterId)
    if (matter?.status !== 'open') return { stop: 'unavailable', error: MATTER_CLOSED }
    const d = this.deps.messages
    const c = run.conversationId ? await d.getConversation(run.conversationId) : null
    if (!c || !(await d.canUse(view.id, c, 'edit'))) {
      return { stop: 'not_member', error: `${view.name} has no direct message with the person it answers to (any more)` }
    }
    const body = await this.deps.noticing.read(view.id, matter, eventIdOf(matter.kind, run.triggerKey))
    if (body === null) return { stop: 'unavailable', error: 'what happened is gone, settled or no longer visible to the co-worker' }
    const thread = await this.readThread(view.id, c, null)
    return {
      // Its own durable conversation: a turn in the direct message may run at the same time.
      sessionId: coworkerRunSessionId(view.id, run.id),
      prompt: await this.promptInput(run, view, c, thread, null, { triggerBody: body }, matter),
    }
  }

  private async prepareAssignment(run: CoworkerRunRow, view: CoworkerView): Promise<Prepared> {
    const task = run.taskId ? await this.deps.tasks.get(view.id, run.taskId) : null
    if (!task || task.status !== 'open' || task.assignee.id !== view.id) {
      return { stop: 'task_unavailable', error: 'the task is done, deleted or no longer assigned to this co-worker' }
    }
    // A follow-up names the person's comment in its trigger key; the first turn answers the task itself.
    const commentId = run.triggerKey?.startsWith(TASK_COMMENT_KEY) ? run.triggerKey.slice(TASK_COMMENT_KEY.length) : null
    const comment = commentId ? task.comments.find((x) => x.id === commentId) : undefined
    if (commentId && !comment) return { stop: 'task_unavailable', error: `the comment ${commentId} is not on the task any more` }
    return {
      sessionId: coworkerTaskSessionId(view.id, task.id),
      prompt: await this.promptInput(run, view, null, null, null, {
        triggerBody: comment ? comment.body : task.title,
        ...(comment ? { followUp: true } : {}),
        task,
      }),
    }
  }

  /**
   * After a work run ended: a stopped or failed assignment gets a note on its
   * task @mentioning the accountable human (a rhythm posts no note in its
   * channel — its run log and "Needs you" say why), then the "Needs you"
   * notices: the accountable human, and for an assignment the person who
   * asked. A failure here is logged on the run.
   */
  private async afterWork(run: CoworkerRunRow, known: CoworkerView | null, reason: StopNoteReason | null, rawDetail?: string): Promise<void> {
    // What it noticed by itself is told through its matter or not at all.
    if (run.matterId !== null) return
    try {
      const detail = await this.facing(rawDetail)
      const view = known ?? (await this.deps.coworkers.get(run.coworkerUserId))
      const people = await this.deps.messages.listPeople()
      const accountableList =
        view.accountableHumans.length > 0
          ? view.accountableHumans
          : view.accountableHuman
            ? [view.accountableHuman]
            : []
      if (reason && run.triggerKind === 'assignment' && run.taskId) {
        if (accountableList.length === 0) {
          throw new Error(`the accountable human of co-worker ${view.id} is not in the people directory`)
        }
        const humanHandles: string[] = []
        for (const h of accountableList) {
          const human = people.find((p) => p.id === h.id)
          if (!human) throw new Error(`the accountable human of co-worker ${view.id} is not in the people directory`)
          humanHandles.push(mentionHandleOf(human))
        }
        const body = stopNote({
          reason,
          humanHandle: humanHandles[0]!,
          humanHandles,
          budget: this.budget,
          dailyCapUsd: view.dailyCapUsd,
          ...(detail ? { detail } : {}),
        })
        try {
          await this.deps.tasks.comment(run.coworkerUserId, run.taskId, body)
        } catch (err) {
          // A task that is done or gone takes no note; the notice still goes out.
          console.error('[coworkers] posting a stop note on a task failed', { runId: run.id, err })
        }
      }
      const humans = new Set(people.filter((p) => p.kind === 'human').map((p) => p.id))
      const candidates = [
        ...accountableList.map((h) => h.id),
        ...(run.triggerKind === 'assignment' && run.requestedByUserId ? [run.requestedByUserId] : []),
      ]
      const to = [...new Set(candidates.filter((id) => humans.has(id)))]
      if (to.length === 0) throw new Error(`co-worker run ${run.id} has nobody to report to (no accountable human)`)
      await this.deps.runs.addNotices(run.id, to, this.now())
    } catch (err) {
      console.error('[coworkers] reporting a finished co-worker run failed', { runId: run.id, err })
      await this.deps.runs
        .update(run.id, { error: `${run.error ? `${run.error}; ` : ''}the result could not be reported: ${errorText(err)}` })
        .catch((e: unknown) => console.error('[coworkers] recording a failed report failed', { runId: run.id, e }))
    }
  }
}
