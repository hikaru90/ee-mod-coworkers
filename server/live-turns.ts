import type { CoworkerRunStore } from './run-store'
import type { CoworkerWaitStore } from './waits'
import type { CoworkerView } from './service'
import { randomUUID } from 'node:crypto'
import { coworkerPrincipal, type JsonChatInput, type ModuleAgentRuntime, type ModuleAgentRuntimeService, type ModuleAiSource, type OfficialModuleContext } from 'eigen-sdk/official'
import type { TypingBoardPort } from './messages-types'
import { coworkerAgentSource, CoworkerTriggerListener, type MessageFrames } from './agents'
import { onCoworkersChanged } from './changes'
import { ChannelMessageSource, CoworkerEventRouter, eventRun, subjectOf, type CoworkerEventRouterDeps } from './events'
import { SourceEvents, toolReadSource } from './event-sources'
import { mayRunUnasked } from './limited-tools'
import { finishedJob } from './learning'
import { tell, utcDay, type MatterDeps } from './matters'
import { learnFrom, type LearnDeps, type RunStepStore } from './learned-skills'
import { coworkerAgentId } from './service'
import { CoworkerTurns, STALE_AFTER_MS, TurnPrompts, type CompanyContext, type CoworkerDirectory, type CoworkerMessages, type CoworkerTurnsDeps } from './turns'

/**
 * Composition of the co-worker turns (plan/phase-ai-coworkers.md C3): the
 * runtime's co-worker agents (loaded from the database), the trigger listener
 * on the messages hub, the turn queue, and the reply posted through the kernel
 * as the co-worker (messages.post as its own principal: permission, audit and
 * push like any member's post). What the co-workers notice by themselves (events.ts): the same frames
 * feed the channel-message source, the kernel's events the others (event-sources.ts); one router asks
 * Clef once per event, a "yes" queues a limited run in the direct message with the co-worker's person,
 * and matters.ts decides whether that person hears of it. `startCoworkerTurns` is the production wiring
 * boot.ts starts; `composeCoworkerTurns` is the same with every port injected.
 */

export type CoworkerTurnsHandle = {
  turns: CoworkerTurns
  listener: CoworkerTriggerListener
  /** The channel-message event source (C7); absent when no events are wired. */
  events: ChannelMessageSource | null
  /** The kernel's events a co-worker may notice (kernel-events.ts); null when no events are wired. */
  sources: SourceEvents | null
  /** Delivers what matters hold (the tick); null when no events are wired. */
  matters: Omit<MatterDeps, 'decide' | 'nextMorning'> | null
  /** Reloads the agents into the runtime and follows the current co-workers. */
  reload(): Promise<void>
  /** Stops hearing messages and claiming turns (a running turn finishes). */
  stop(): void
}

export type CoworkerEventsInput = Omit<CoworkerEventRouterDeps, 'queueRun' | 'closedFor' | 'eventRuns'> &
  Pick<MatterDeps, 'matters' | 'decide' | 'doNotDisturb' | 'nextMorning'>

export type ComposeCoworkerTurnsInput = {
  registry: OfficialModuleContext['registry']
  runtime: ModuleAgentRuntime
  /** Messages' reads (its `messages.chat` port; live: looked up at call time). */
  messages: CoworkerMessages
  hub: MessageFrames
  coworkers: CoworkerDirectory & { listEnabled(): Promise<CoworkerView[]> }
  /** Where the company's calls go: on eigenInference a co-worker runs on the pool's chat pick. */
  aiSource: () => Promise<ModuleAiSource>
  runs: CoworkerRunStore
  waits: CoworkerWaitStore
  company: (coworkerId: string) => Promise<CompanyContext>
  turnCost: CoworkerTurnsDeps['turnCost']
  inTrace: CoworkerTurnsDeps['inTrace']
  rhythms: CoworkerTurnsDeps['rhythms']
  /** Reads a task as the co-worker (null when it is gone or not its); its comment is posted through the kernel (tasks.comment). */
  readTask: CoworkerTurnsDeps['tasks']['get']
  /** Does a person's message to the co-worker call for its reply (coworkers.reply_due, wish 7232634b). */
  replyDue: CoworkerTurnsDeps['replyDue']
  /** "<name> is typing…" while a turn runs: the process's typing board (Messages' `messages.live` port). */
  typing: Pick<TypingBoardPort, 'start'>
  /** What co-workers notice by themselves: the router's ports but the run queue, which is the turns' own, and what matters.ts needs. */
  events?: CoworkerEventsInput
  /** Learning from finished jobs; absent: nothing is learned. */
  learning?: LearnDeps & { steps: RunStepStore }
} & Pick<CoworkerTurnsDeps, 'now' | 'threadTurnBudget' | 'heartbeatMs' | 'staleAfterMs'>

/**
 * A step of the job itself: a company tool by its registry name (`ee` looking around has none, and a name the
 * model made up may have any shape), without the co-worker's own housekeeping.
 */
const isWorkStep = (tool: string) => /^[a-z0-9_]{1,40}\.[a-z0-9_]{1,60}$/.test(tool) && !HOUSEKEEPING.includes(tool)
const HOUSEKEEPING = ['kernel.tool_search', 'coworkers.wait', 'skills.list', 'skills.open', 'skills.versions', 'coworkers.procedure_list', 'coworkers.procedure_get']

const asCoworker = (coworkerId: string) => ({ principal: coworkerPrincipal(coworkerId, coworkerAgentId(coworkerId)), requestId: randomUUID() })

export function composeCoworkerTurns(input: ComposeCoworkerTurnsInput): CoworkerTurnsHandle {
  const prompts = new TurnPrompts()
  const now = input.now ?? (() => new Date())
  const post: CoworkerTurnsDeps['post'] = async (coworkerId, p) => {
    const out = (await input.registry.execute(
      'messages.post',
      { conversation_id: p.conversationId, body: p.body, ...(p.parentId ? { parent_id: p.parentId } : {}) },
      asCoworker(coworkerId),
    )) as { message?: { id?: unknown } }
    const id = out.message?.id
    if (typeof id !== 'string') throw new Error('messages.post answered without the posted message')
    return { id }
  }
  const matters: MatterDeps | null = input.events
    ? {
        matters: input.events.matters,
        coworkers: input.coworkers,
        decide: input.events.decide,
        doNotDisturb: input.events.doNotDisturb,
        nextMorning: input.events.nextMorning,
        openDm: async (coworkerId, personId) => {
          const out = (await input.registry.execute('messages.open_dm', { user_ids: [personId] }, asCoworker(coworkerId))) as { conversation?: { id?: unknown } }
          const id = out.conversation?.id
          if (typeof id !== 'string') throw new Error('messages.open_dm answered without a conversation')
          return id
        },
        post,
        now,
      }
    : null
  const wired = (): MatterDeps => {
    if (!matters) throw new Error('a co-worker run is about something it noticed, but no events are wired in this process')
    return matters
  }
  const readSource = toolReadSource(input.registry, now)
  /** A channel message as the co-worker reads it, while the person it answers to may read it too. */
  const readMessage = async (coworkerId: string, messageId: string): Promise<string | null> => {
    const message = await input.messages.getMessage(messageId)
    const c = message && !message.deletedAt ? await input.messages.getConversation(message.conversationId) : null
    const person = (await input.coworkers.get(coworkerId)).accountableHuman
    if (!message || !c || !person) return null
    if (!(await input.messages.canUse(coworkerId, c, 'view')) || !(await input.messages.canUse(person.id, c, 'view'))) return null
    const author = (await input.messages.listPeople()).find((p) => p.id === message.authorId)
    return [
      `Channel: #${c.name} (conversation id ${c.id})`,
      `Message id: ${message.id}${message.parentId ? `, a reply in the thread ${message.parentId}` : ''} (messages.thread shows what is around it)`,
      `From: ${author ? author.name.trim() || author.email : 'Former member'}`,
      '',
      message.body,
    ].join('\n')
  }
  const source = coworkerAgentSource({ listEnabled: () => input.coworkers.listEnabled(), prompts, aiSource: input.aiSource })
  const tasks: CoworkerTurnsDeps['tasks'] = {
    get: input.readTask,
    // tasks.comment as the co-worker itself: permission, audit and the assigner's push like any assignee's comment.
    comment: async (coworkerId, taskId, body) => {
      await input.registry.execute('tasks.comment', { task_id: taskId, body }, asCoworker(coworkerId))
    },
  }
  const known = input.learning
  /** One job at a time, so that two alike do not both become a new skill. */
  let busy: Promise<unknown> = Promise.resolve()
  const turns = new CoworkerTurns({
    aiSource: input.aiSource,
    runs: input.runs,
    waits: input.waits,
    messages: input.messages,
    coworkers: input.coworkers,
    company: input.company,
    prompts,
    typing: (entry) => input.typing.start(entry),
    replyDue: input.replyDue,
    agents: {
      reload: async () => {
        await input.runtime.loadAgents(source)
      },
      dispatch: (agentId, sessionId, text, { onApproval, onStep, limited, ...options }) => {
        // `mayRun` is newer than the vendored types. A core without it would hand the run every tool.
        if (limited && !(input.runtime as { limitsTools?: true }).limitsTools) {
          throw new Error('this core cannot limit the tools of a run, so a co-worker does not look into what it noticed')
        }
        // The runtime tells its sinks which approval a call waits for (engine.ts SurfaceEvent). The SDK
        // types this parameter as undefined; the core hands the runtime through as it is.
        const sinks = {
          surfaceEvent: (e: { type: string; tool?: string; approvalId?: string; failed?: boolean }) => {
            if (e.type === 'approval.required') onApproval({ approvalId: e.approvalId!, tool: e.tool! })
            if (e.type === 'tool.finished' && isWorkStep(e.tool!)) onStep({ tool: e.tool!, failed: e.failed === true })
          },
        }
        return input.runtime.dispatchAsAgent(agentId, sessionId, text, sinks as unknown as undefined, { ...options, ...(limited ? { mayRun: mayRunUnasked } : {}) })
      },
    },
    post,
    noticing: {
      matter: (id) => wired().matters.get(id),
      read: (coworkerId, { kind, subjectId }, eventId) =>
        kind === 'channel_message' ? readMessage(coworkerId, eventId) : readSource(coworkerId, { kind, id: eventId, subjectId }),
      tell: (view, matterId, text) => tell(wired(), view, matterId, text),
    },
    turnCost: input.turnCost,
    inTrace: input.inTrace,
    rhythms: input.rhythms,
    tasks,
    learning: {
      saveSteps: async (runId, steps) => known?.steps.saveSteps(runId, steps),
      finished: async (run, result) =>
        known ? finishedJob({ steps: known.steps, runs: input.runs, waits: input.waits, messages: input.messages, rhythms: input.rhythms, tasks }, run, result) : null,
      learn: async (job) => {
        if (!known) throw new Error('no learning is wired in this process')
        const mine = busy.then(async () => {
          console.info('[coworkers] looked at a finished job for a skill', { runId: job.runId, outcome: await learnFrom(known, job) })
        })
        busy = mine.catch(() => {})
        await mine
      },
    },
    ...(input.now ? { now: input.now } : {}),
    ...(input.threadTurnBudget === undefined ? {} : { threadTurnBudget: input.threadTurnBudget }),
    ...(input.heartbeatMs === undefined ? {} : { heartbeatMs: input.heartbeatMs }),
    ...(input.staleAfterMs === undefined ? {} : { staleAfterMs: input.staleAfterMs }),
  })
  const router =
    input.events && matters
      ? new CoworkerEventRouter({
          ...input.events,
          now,
          closedFor: (kind, subjectId) => matters.matters.closedFor(kind, subjectId),
          eventRuns: async (coworkerId) => ({
            limit: await matters.matters.dailyLimit(coworkerId),
            used: await input.runs.countEvents(coworkerId, utcDay(now())),
          }),
          queueRun: async (view, event) => {
            if (!view.accountableHuman) throw new Error(`co-worker ${view.id} has no accountable human (removed)`)
            const at = now()
            const matter = await matters.matters.about(view.id, event.kind, subjectOf(event), at)
            // Closed since the event was routed.
            if (matter.status !== 'open') return null
            const run = eventRun(view.id, event, at, { matterId: matter.id, conversationId: await matters.openDm(view.id, view.accountableHuman.id) })
            const row = await input.runs.enqueueEvent(run, await matters.matters.dailyLimit(view.id), utcDay(at))
            if (row && row !== 'limit') turns.work(row.id).catch((err: unknown) => console.error('[coworkers] an event run failed', { runId: row.id, err }))
            return row
          },
        })
      : null
  const events = router
    ? new ChannelMessageSource(
        {
          getConversation: (id) => input.messages.getConversation(id),
          listPeople: () => input.messages.listPeople(),
          access: async (userId, c) => ({ read: await input.messages.canUse(userId, c, 'view'), member: await input.messages.canUse(userId, c, 'edit') }),
        },
        router,
      )
    : null
  const sources = router ? new SourceEvents({ listPeople: () => input.messages.listPeople(), read: readSource }, router) : null
  const listener = new CoworkerTriggerListener({ hub: input.hub, listEnabled: () => input.coworkers.listEnabled(), turns, ...(events ? { events } : {}) })
  return {
    turns,
    listener,
    events,
    sources,
    matters,
    reload: async () => {
      await input.runtime.loadAgents(source)
      await listener.refresh()
    },
    stop: () => {
      listener.stop()
      turns.stop()
    },
  }
}

/** What one turn cost: the cost log's rows of the run's trace for the co-worker, read in its own session. */
export async function liveTurnCost(agent: Pick<ModuleAgentRuntimeService, 'traceCostUsd'>, coworkerId: string, runId: string): Promise<number> {
  const totalUsd = await agent.traceCostUsd(coworkerId, runId)
  const usd = Number(totalUsd)
  if (!Number.isFinite(usd) || usd < 0) throw new Error(`the cost log sum of co-worker run ${runId} is not a non-negative number: ${totalUsd}`)
  return usd
}

/** When a person's working day starts: what a matter tells `later` comes then, Monday to Friday. */
const MORNING = { weekdays: ['MO', 'TU', 'WE', 'TH', 'FR'], time: '08:00' } as const

/**
 * The live event-reaction ports: the declared kinds coworkers.event_mine and event_tell, the stores, the enabled co-workers, the cost ledger, the member daily cap of the message's author
 * (the routing call is billed to them), and decideMany() inside the author's own database
 * session (the call's cost row is RLS-scoped to them; there is no request outside a turn).
 */
export async function liveEventDeps(agent: ModuleAgentRuntimeService): Promise<CoworkerEventsInput> {
  const [{ coworkerEventMine, coworkerEventTell }, { liveCoworkerEventStores }, coworkers, { decisionsOf, presenceOf, timeOf }, { coworkersContext }, { liveMatterStore }] = await Promise.all([
    import('../decision-kinds'),
    import('./db-event-store'),
    import('./index'),
    import('eigen-sdk/official'),
    import('../context'),
    import('./db-matter-store'),
  ])
  const ctx = coworkersContext()
  const decisions = decisionsOf(ctx)
  return {
    matters: liveMatterStore,
    decide: async (input) => {
      const r = await agent.asUser(input.coworker.id, () => decisions.pick(coworkerEventTell, input, { requestedBy: input.coworker.id, subjectUserId: input.coworker.id }))
      if (r.outcome !== 'decided') throw new Error(`coworkers.event_tell is enforced but answered ${r.outcome} for matter ${input.matter.id}`)
      return r.choice
    },
    doNotDisturb: async (personId) => (await presenceOf(ctx).tracker()).get(personId).doNotDisturb,
    nextMorning: async (personId, after) => {
      const checked = agent.schedules.validate({ ...MORNING, timeZone: await timeOf(ctx).zoneOf(personId) })
      if (!checked.ok) throw new Error(`the next working morning of ${personId}: ${checked.error}`)
      return agent.schedules.next(checked.schedule, after)
    },
    kind: coworkerEventMine,
    subscriptions: liveCoworkerEventStores,
    observations: liveCoworkerEventStores,
    coworkers: { listEnabled: coworkers.listEnabledCoworkers },
    spentToday: (userId) => agent.spentUsdToday(userId),
    authorCapRefusal: (userId) => agent.memberCapRefusal(userId),
    decideMany: (kind, items, opts) => agent.asUser(opts.requestedBy, () => decisions.pickEach(kind, items, opts)),
  }
}

/** The live ports of learning: the company's skills, the embedding model, the three Clef kinds and the writer, each billed to the co-worker. */
export async function liveLearnDeps(agent: ModuleAgentRuntimeService): Promise<LearnDeps & { steps: RunStepStore }> {
  const [kinds, { liveRunStepStore }, coworkers, { decisionsOf, embeddingsOf, extractChatContent }, { coworkersContext }] = await Promise.all([
    import('../decision-kinds'),
    import('./db-run-steps'),
    import('./index'),
    import('eigen-sdk/official'),
    import('../context'),
  ])
  const ctx = coworkersContext()
  const decisions = decisionsOf(ctx)
  const chosen = <C extends string>(kind: string, runId: string, r: { outcome: 'decided'; choice: C } | { outcome: 'pending' | 'observed' }): C => {
    if (r.outcome !== 'decided') throw new Error(`${kind} is enforced but answered ${r.outcome} for run ${runId}`)
    return r.choice
  }
  return {
    skills: agent.learnedSkills,
    steps: liveRunStepStore,
    hasBudget: async (id) => (await agent.spentUsdToday(id)) < (await coworkers.getCoworker(id)).dailyCapUsd,
    embed: (id, texts) => agent.asUser(id, () => embeddingsOf(ctx).embed(id, texts, 'coworkers.procedure_match')),
    same: async (id, inputs) => {
      const answers = await agent.asUser(id, () => decisions.pickMany(kinds.coworkerProcedureSame, inputs, { requestedBy: id, subjectUserId: id }))
      return answers.map((a, i) => chosen('coworkers.procedure_same', inputs[i]!.runId, a) === 'yes')
    },
    worth: async (id, input) => chosen('coworkers.procedure_worth', input.runId, await agent.asUser(id, () => decisions.decide(kinds.coworkerProcedureWorth, input, { requestedBy: id }))),
    write: async (id, messages) => {
      const chat: JsonChatInput = { userId: id, messages, task: 'coworkers.procedure_write', responseFormat: 'json_object', contentOrigin: 'memory' }
      return extractChatContent(await agent.asUser(id, () => ctx.llm.chat(chat)))
    },
    clean: async (id, input) => chosen('coworkers.procedure_clean', input.runId, await agent.asUser(id, () => decisions.decide(kinds.coworkerProcedureClean, input, { requestedBy: id }))) === 'clean',
  }
}

/**
 * The live reply decision (wish 7232634b): coworkers.reply_due, asked in the author's own database
 * session (the call is the assistant's work on their message, billed to them, like event routing).
 * Enforced: `reply` → true; `no_reply` → false. A Clef failure throws (the decision service logs it
 * as failed); the turn is then not queued and the trigger's caller logs the error.
 */
export async function liveReplyDue(agent: Pick<ModuleAgentRuntimeService, 'asUser'>): Promise<CoworkerTurnsDeps['replyDue']> {
  const [{ coworkerReplyDue }, { decisionsOf }, { coworkersContext }] = await Promise.all([
    import('../decision-kinds'),
    import('eigen-sdk/official'),
    import('../context'),
  ])
  const decisions = decisionsOf(coworkersContext())
  return async (input) => {
    const r = await agent.asUser(input.message.authorId, () => decisions.decide(coworkerReplyDue, input, { requestedBy: input.message.authorId }))
    if (r.outcome !== 'decided') throw new Error(`coworkers.reply_due is enforced but answered ${r.outcome} for message ${input.message.id}`)
    return r.choice === 'reply'
  }
}

/** Before anything is learned: what was learned up to 1.7 goes into the company's skills. A failure is loud and tried again at the next start. */
async function moveOldProcedures(agent: ModuleAgentRuntimeService): Promise<void> {
  try {
    const [{ moveProcedures }, { coworkersDb }, { companyLocale }, { coworkersMessages }] = await Promise.all([import('./db-run-steps'), import('./db'), import('eigen-sdk/official'), import('../messages')])
    const locale = await companyLocale()
    const moved = await moveProcedures(coworkersDb(), agent.learnedSkills, {
      pitfalls: coworkersMessages.t('coworkers_procedure_pitfalls', locale),
      howToCheck: coworkersMessages.t('coworkers_procedure_check', locale),
    })
    if (moved > 0) console.info('[coworkers] moved the procedures into the company’s skills', { moved })
  } catch (err) {
    console.error('[coworkers] moving the procedures into the company’s skills failed; they are still in this module', err)
  }
}

/**
 * Production: the database co-workers, the process's messages hub, the
 * coworker_run queue. Reloads after every co-worker change in this process,
 * resumes unfinished turns at start and sweeps for lost ones.
 */
export async function startCoworkerTurns(input: {
  registry: OfficialModuleContext['registry']
  runtime: ModuleAgentRuntime
  agent: ModuleAgentRuntimeService
}): Promise<CoworkerTurnsHandle> {
  // Messages is an official module loaded at boot: its ports exist once the official modules are in.
  await input.agent.modulesReady()
  const [{ liveCoworkerMessages, LiveMessagesFrames }, coworkers, { liveCoworkerRunStore }, { liveCompanyContext }, { liveRhythmStore }, { liveReadTask }, { liveCoworkerWaitStore }, events, learning] =
    await Promise.all([
      import('./messages-port'),
      import('./index'),
      import('./db-run-store'),
      import('./company-context'),
      import('./db-rhythm-store'),
      import('./task-work'),
      import('./db-wait-store'),
      liveEventDeps(input.agent),
      liveLearnDeps(input.agent),
    ])
  await moveOldProcedures(input.agent)
  const frames = await LiveMessagesFrames.start()
  const handle = composeCoworkerTurns({
    registry: input.registry,
    runtime: input.runtime,
    messages: liveCoworkerMessages,
    hub: frames,
    coworkers: { get: coworkers.getCoworker, orgChart: coworkers.orgChart, listEnabled: coworkers.listEnabledCoworkers },
    aiSource: () => input.agent.aiSource(),
    runs: liveCoworkerRunStore,
    waits: liveCoworkerWaitStore,
    company: liveCompanyContext,
    turnCost: (coworkerId, runId) => liveTurnCost(input.agent, coworkerId, runId),
    inTrace: (groupId, fn) => input.agent.inTrace(groupId, fn),
    rhythms: liveRhythmStore,
    readTask: liveReadTask,
    typing: frames.typing,
    replyDue: await liveReplyDue(input.agent),
    events,
    learning,
  })
  await handle.reload()
  const unsubscribe = onCoworkersChanged(() => handle.reload())
  const resume = () =>
    handle.turns.resume().catch((err: unknown) => console.error('[coworkers] resuming unfinished co-worker turns failed', err))
  void resume()
  const sweep = setInterval(resume, STALE_AFTER_MS)
  ;(sweep as { unref?: () => void }).unref?.()
  return {
    ...handle,
    stop: () => {
      clearInterval(sweep)
      unsubscribe()
      frames.stop()
      handle.stop()
    },
  }
}
