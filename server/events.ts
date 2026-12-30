import type { CoworkerRunRow, NewCoworkerRun } from './run-store'
import type { CoworkerView } from './service'
import type { HeardMessage } from './turns'
import { randomUUID } from 'node:crypto'
import { mentionedIds } from '../published/handle'
import type { Conversation, Person } from './messages-types'
import {
  COWORKER_EVENT_KINDS,
  COWORKER_EVENT_OUTCOMES,
  COWORKER_EVENT_ROUTE_OUTCOMES,
  type CoworkerEventKind,
  type CoworkerEventOutcome,
  type CoworkerEventRouteOutcome,
} from '../published/ports'
import type { DecisionItemAbout, DecisionKindSpecFull, ModuleDecisionLogged } from 'eigen-sdk/official'
import { threadRootOf } from './triggers'

/**
 * AI co-workers notice company events nobody asked them about (plan/phase-ai-coworkers.md §8 C7).
 * Each event is read ONCE and routed to the co-workers it belongs to (owner decision 2026-11-24).
 *
 * 1. **Sources** (structure, a closed set — COWORKER_EVENT_KINDS): `channel_message`, a person's new
 *    message in a channel (ChannelMessageSource); a mail in a shared mailbox, an overdue task, a
 *    calendar event and a CRM record from the kernel's events (event-sources.ts).
 * 2. **Switched on by an admin**, per co-worker and source, off by default: with nobody listening
 *    nothing is read, no model is asked and nothing runs.
 * 3. **Candidates** (structure, no meaning): the listening co-workers who may read the thing as
 *    themselves, whose matter about it is not closed. None → no call.
 * 4. **Routing, once:** the event is claimed once across every app process and redelivery
 *    (coworker_event_route's unique index), with one coworker_event_observation row per
 *    candidate. Then ONE Clef call (decideMany, kind `coworkers.event_mine`): the event is the
 *    state, one question per candidate with its role card as context. Each candidate gets its own
 *    decision row (subject = the co-worker), so labels and agreement are per co-worker.
 * 5. **Cost and limits:** the call is billed to the message's author (their daily AI cap spent →
 *    `skipped_author_cap`); for an event without one, to the first co-worker asked about. A candidate
 *    whose own daily cap is spent, or who had its event runs for the day (matters.ts), is left out of
 *    the question set. Nothing is dropped silently: every candidate has its row and outcome.
 * 6. **A "yes"** queues one 'event' run (trigger key event:<kind>:<event id>) for that co-worker. It
 *    only reads and prepares (limited-tools.ts), and what it has to say goes through matters.ts to
 *    the person it answers to, or nowhere.
 */

export {
  COWORKER_EVENT_KINDS,
  COWORKER_EVENT_OUTCOMES,
  COWORKER_EVENT_ROUTE_OUTCOMES,
  type CoworkerEventKind,
  type CoworkerEventOutcome,
  type CoworkerEventRouteOutcome,
}

/** What Clef reads of the event's text. */
export const EVENT_STATE_BODY_CHARS = 4_000
/** What the decision log keeps of the text (public channels only). */
export const EVENT_LOG_EXCERPT_CHARS = 200

/** A new channel message as the co-worker heard it (structure, no meaning). */
export type ChannelMessageEvent = {
  kind: 'channel_message'
  /** The message id. */
  id: string
  conversationId: string
  channelName: string
  /** A private channel's text never leaves Clef's state (the log keeps no excerpt). */
  privateChannel: boolean
  /** The thread it is in (a top-level message opens its own). */
  threadRootId: string
  isReply: boolean
  authorId: string
  authorName: string
  body: string
  at: string
}

/** An event of the kernel's log, with what a co-worker reads of it through the tools (event-sources.ts). */
export type SourceEvent = {
  kind: Exclude<CoworkerEventKind, 'channel_message'>
  /** Once per happening: a mail's id, else the kernel event's. */
  id: string
  /** What it is about: the mail thread, the task, the calendar event, the CRM record. */
  subjectId: string
  body: string
  at: string
}

export type CoworkerEvent = ChannelMessageEvent | SourceEvent

/** The subject of the matter an event belongs to. */
export const subjectOf = (e: CoworkerEvent): string => (e.kind === 'channel_message' ? e.threadRootId : e.subjectId)

/** The input of a coworkers.event_mine decision: the co-worker's role card and the event. */
export type CoworkerEventMineInput = {
  coworker: {
    id: string
    name: string
    title: string | null
    accountabilities: string[]
    lens: string
    accountableHumanId: string | null
  }
  event: CoworkerEvent
}

export type EventMineChoice = 'yes' | 'no'

/**
 * The event a new message is for this co-worker, or null (pure): a live, non-call message in a
 * channel it is a member of and may read, by a person, that does not @mention it.
 */
export function channelMessageEvent(input: {
  coworkerId: string
  message: HeardMessage
  conversation: Pick<Conversation, 'id' | 'kind' | 'name' | 'private' | 'archived'>
  people: readonly Person[]
  /** The co-worker is a member of the channel: it may post there (Messages' canUse 'edit' — a public channel's every member, a private one's invited). */
  isMember: boolean
  /** The co-worker may read the conversation (Messages' canUse 'view'). */
  canRead: boolean
}): ChannelMessageEvent | null {
  const { coworkerId, message: m, conversation: c } = input
  if (c.kind !== 'channel' || c.archived || !input.isMember || !input.canRead) return null
  if (m.deleted || m.call !== null || m.authorId === coworkerId) return null
  const author = input.people.find((p) => p.id === m.authorId)
  // A former member's message (no longer in the directory) is nobody's event.
  if (!author) return null
  if (author.kind === undefined) throw new Error(`the people directory gives no kind (human | coworker) for ${author.id}`)
  if (author.kind !== 'human') return null
  if (mentionedIds(m.body, input.people).includes(coworkerId)) return null
  return {
    kind: 'channel_message',
    id: m.id,
    conversationId: c.id,
    channelName: c.name ?? '',
    privateChannel: c.private,
    threadRootId: threadRootOf(m, 'channel')!,
    isReply: m.parentId !== null,
    authorId: author.id,
    authorName: author.name.trim() || author.email,
    body: m.body,
    at: m.createdAt,
  }
}

/** The 'event' run a "yes" queues, in the co-worker's direct message with the person it answers to (pure). */
export function eventRun(coworkerUserId: string, event: CoworkerEvent, at: Date, to: { matterId: string; conversationId: string }): NewCoworkerRun {
  return {
    coworkerUserId,
    triggerKind: 'event',
    conversationId: to.conversationId,
    threadRootId: null,
    triggerMessageId: null,
    requestedByUserId: null,
    triggeredAt: at,
    rhythmId: null,
    taskId: null,
    triggerKey: eventRunKey(event),
    delegationChain: [],
    matterId: to.matterId,
  }
}

export const eventRunKey = (e: Pick<CoworkerEvent, 'kind' | 'id'>) => `event:${e.kind}:${e.id}`
/** The event id an event run's trigger key names. */
export const eventIdOf = (kind: CoworkerEventKind, triggerKey: string): string => {
  const prefix = eventRunKey({ kind, id: '' })
  if (!triggerKey.startsWith(prefix)) throw new Error(`the trigger key ${triggerKey} is not one of a ${kind} event`)
  return triggerKey.slice(prefix.length)
}

// --- stores -----------------------------------------------------------------

export type EventRouteRow = {
  id: string
  eventKind: CoworkerEventKind
  eventId: string
  conversationId: string | null
  authorUserId: string
  outcome: CoworkerEventRouteOutcome
  candidates: number
  questions: number
  error: string | null
  createdAt: Date
  updatedAt: Date
}

export type EventObservationRow = {
  id: string
  coworkerUserId: string
  eventKind: CoworkerEventKind
  eventId: string
  conversationId: string | null
  outcome: CoworkerEventOutcome
  decisionId: string | null
  runId: string | null
  routeId: string | null
  error: string | null
  createdAt: Date
  updatedAt: Date
}

type ObservationPatch = { outcome: CoworkerEventOutcome; decisionId?: string | null; runId?: string | null; error?: string | null }

export type EventObservationStore = {
  /**
   * Claims one event for routing, in one step across processes: null when it was claimed
   * already (another process or a redelivery won); else the new `claimed` route and one
   * `claimed` observation per candidate co-worker, in the order given.
   */
  claimRoute(input: {
    eventKind: CoworkerEventKind
    eventId: string
    conversationId: string | null
    authorUserId: string
    coworkerUserIds: readonly string[]
    now: Date
  }): Promise<{ route: EventRouteRow; observations: EventObservationRow[] } | null>
  finishRoute(id: string, patch: { outcome: CoworkerEventRouteOutcome; questions?: number; error?: string | null }, at: Date): Promise<void>
  finish(id: string, patch: ObservationPatch, at: Date): Promise<void>
  /** Counts per outcome of a co-worker's rows made at or after `since`. */
  counts(coworkerUserId: string, since: Date): Promise<Record<CoworkerEventOutcome, number>>
}

export type EventSubscriptionStore = {
  /** Switched on for runs; a switch from the trial before counts as off. */
  list(coworkerUserId: string): Promise<CoworkerEventKind[]>
  /** Who is switched on for this kind (one read per event, not one per co-worker). */
  subscribers(kind: CoworkerEventKind): Promise<string[]>
  /** Replaces the co-worker's switched-on kinds. */
  set(coworkerUserId: string, kinds: readonly CoworkerEventKind[], by: string, at: Date): Promise<void>
}

export const zeroCounts = (): Record<CoworkerEventOutcome, number> =>
  Object.fromEntries(COWORKER_EVENT_OUTCOMES.map((o) => [o, 0])) as Record<CoworkerEventOutcome, number>

/** In memory, for specs: the same contract, one process. */
export class MemoryEventStores implements EventObservationStore, EventSubscriptionStore {
  readonly routes: EventRouteRow[] = []
  readonly observations: EventObservationRow[] = []
  readonly subscriptions: { coworkerUserId: string; eventKind: CoworkerEventKind; createdBy: string; createdAt: Date }[] = []

  async claimRoute(input: Parameters<EventObservationStore['claimRoute']>[0]): Promise<{ route: EventRouteRow; observations: EventObservationRow[] } | null> {
    if (input.coworkerUserIds.length === 0) throw new Error('an event is routed only when some co-worker could be its')
    if (this.routes.some((r) => r.eventKind === input.eventKind && r.eventId === input.eventId)) return null
    const route: EventRouteRow = {
      id: randomUUID(),
      eventKind: input.eventKind,
      eventId: input.eventId,
      conversationId: input.conversationId,
      authorUserId: input.authorUserId,
      outcome: 'claimed',
      candidates: input.coworkerUserIds.length,
      questions: 0,
      error: null,
      createdAt: input.now,
      updatedAt: input.now,
    }
    this.routes.push(route)
    const made: EventObservationRow[] = []
    for (const coworkerUserId of input.coworkerUserIds) {
      // A row from before routing (the same co-worker and event) stays as it was.
      if (this.observations.some((r) => r.coworkerUserId === coworkerUserId && r.eventKind === input.eventKind && r.eventId === input.eventId)) continue
      const row: EventObservationRow = {
        id: randomUUID(),
        coworkerUserId,
        eventKind: input.eventKind,
        eventId: input.eventId,
        conversationId: input.conversationId,
        outcome: 'claimed',
        decisionId: null,
        runId: null,
        routeId: route.id,
        error: null,
        createdAt: input.now,
        updatedAt: input.now,
      }
      this.observations.push(row)
      made.push({ ...row })
    }
    return { route: { ...route }, observations: made }
  }

  async finishRoute(id: string, patch: Parameters<EventObservationStore['finishRoute']>[1], at: Date): Promise<void> {
    const row = this.routes.find((r) => r.id === id)
    if (!row) throw new Error(`no coworker event route ${id}`)
    Object.assign(row, patch, { updatedAt: at })
  }

  async finish(id: string, patch: ObservationPatch, at: Date): Promise<void> {
    const row = this.observations.find((r) => r.id === id)
    if (!row) throw new Error(`no coworker event observation ${id}`)
    Object.assign(row, patch, { updatedAt: at })
  }

  async counts(coworkerUserId: string, since: Date): Promise<Record<CoworkerEventOutcome, number>> {
    const out = zeroCounts()
    for (const r of this.observations) if (r.coworkerUserId === coworkerUserId && r.createdAt >= since) out[r.outcome]++
    return out
  }

  async list(coworkerUserId: string): Promise<CoworkerEventKind[]> {
    return this.subscriptions.filter((s) => s.coworkerUserId === coworkerUserId).map((s) => s.eventKind)
  }

  async subscribers(kind: CoworkerEventKind): Promise<string[]> {
    return this.subscriptions.filter((s) => s.eventKind === kind).map((s) => s.coworkerUserId)
  }

  async set(coworkerUserId: string, kinds: readonly CoworkerEventKind[], by: string, at: Date): Promise<void> {
    const keep = this.subscriptions.filter((s) => s.coworkerUserId !== coworkerUserId)
    this.subscriptions.length = 0
    this.subscriptions.push(...keep, ...[...new Set(kinds)].map((eventKind) => ({ coworkerUserId, eventKind, createdBy: by, createdAt: at })))
  }
}

// --- the router -----------------------------------------------------------------

export type CoworkerRouteResult = { outcome: CoworkerEventOutcome; observationId: string; decisionId: string | null; runId: string | null }

export type RouteResult =
  /** Another process or a redelivery routed this event already. */
  | { outcome: 'duplicate' }
  /** Every co-worker it could be for was told that this matter is not useful. */
  | { outcome: 'closed' }
  | { outcome: CoworkerEventRouteOutcome; routeId: string; coworkers: Record<string, CoworkerRouteResult> }

/** One Clef call for every candidate (decisionsOf(ctx).pickEach: no current judge; one decision row per co-worker). */
export type EventDecideMany = (
  kind: DecisionKindSpecFull<CoworkerEventMineInput, EventMineChoice>,
  items: readonly DecisionItemAbout<CoworkerEventMineInput>[],
  opts: { requestedBy: string },
) => Promise<ModuleDecisionLogged<EventMineChoice>[]>

export type CoworkerEventRouterDeps = {
  /** The kind decided (modules/coworkers/decision-kinds.ts coworkerEventMine; specs pass an enforced copy). */
  kind: DecisionKindSpecFull<CoworkerEventMineInput, EventMineChoice>
  subscriptions: Pick<EventSubscriptionStore, 'subscribers'>
  observations: EventObservationStore
  /** The enabled co-workers (the candidates are among them). */
  coworkers: { listEnabled(): Promise<CoworkerView[]> }
  /** The co-workers whose matter about this subject is closed (matters.ts). */
  closedFor(kind: CoworkerEventKind, subjectId: string): Promise<string[]>
  /** Its daily number of event runs, and how many it had today (UTC). */
  eventRuns(coworkerUserId: string): Promise<{ limit: number; used: number }>
  /** What a co-worker's model calls cost today (UTC), from the cost ledger. */
  spentToday(userId: string): Promise<number>
  /**
   * Why the author's member daily AI cap refuses a call now, or null when it allows one
   * (live: the gateway's own cap check, $lib/server/llm/member-daily-cap).
   */
  authorCapRefusal(userId: string): Promise<string | null>
  /** decideMany() for the author (live: in the author's database session; the call is theirs). */
  decideMany: EventDecideMany
  /** Queues the co-worker's 'event' run and starts it; null when it was queued already, 'limit' when its runs for the day are used up. */
  queueRun(coworker: CoworkerView, event: CoworkerEvent): Promise<CoworkerRunRow | 'limit' | null>
  now?: () => Date
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err))

const mineInput = (view: CoworkerView, event: CoworkerEvent): CoworkerEventMineInput => ({
  coworker: {
    id: view.id,
    name: view.name,
    title: view.title,
    accountabilities: [...view.accountabilities],
    lens: view.lens,
    accountableHumanId: view.accountableHuman?.id ?? null,
  },
  event,
})

/**
 * The company's assistant routing an event: once per event, one Clef call for every co-worker it
 * could be for, one counted outcome per co-worker.
 */
export class CoworkerEventRouter {
  private readonly now: () => Date

  constructor(private readonly deps: CoworkerEventRouterDeps) {
    this.now = deps.now ?? (() => new Date())
  }

  /** The enabled co-workers switched on for this kind (a source builds the candidates from them). */
  async listening(kind: CoworkerEventKind): Promise<CoworkerView[]> {
    const on = new Set(await this.deps.subscriptions.subscribers(kind))
    if (on.size === 0) return []
    return (await this.deps.coworkers.listEnabled()).filter((c) => on.has(c.id) && c.enabled && !c.removedAt)
  }

  /** One event and the co-workers it could be for (at least one): claimed once, at most one Clef call. */
  async route(event: CoworkerEvent, heardBy: readonly CoworkerView[]): Promise<RouteResult> {
    if (heardBy.length === 0) throw new Error(`route(${event.kind} ${event.id}) needs at least one candidate co-worker`)
    const closed = await this.deps.closedFor(event.kind, subjectOf(event))
    const candidates = heardBy.filter((c) => !closed.includes(c.id))
    if (candidates.length === 0) return { outcome: 'closed' }
    const author = event.kind === 'channel_message' ? event.authorId : null
    const claimed = await this.deps.observations.claimRoute({
      eventKind: event.kind,
      eventId: event.id,
      conversationId: event.kind === 'channel_message' ? event.conversationId : null,
      authorUserId: author ?? candidates[0]!.id,
      coworkerUserIds: candidates.map((c) => c.id),
      now: this.now(),
    })
    if (!claimed) return { outcome: 'duplicate' }
    const { route } = claimed
    const rowOf = new Map(claimed.observations.map((o) => [o.coworkerUserId, o]))
    const views = candidates.filter((c) => rowOf.has(c.id))
    const coworkers: Record<string, CoworkerRouteResult> = {}
    const finish = async (coworkerId: string, outcome: CoworkerEventOutcome, extra: { decisionId?: string | null; runId?: string | null; error?: string | null } = {}) => {
      const row = rowOf.get(coworkerId)!
      await this.deps.observations.finish(row.id, { outcome, ...extra }, this.now())
      coworkers[coworkerId] = { outcome, observationId: row.id, decisionId: extra.decisionId ?? null, runId: extra.runId ?? null }
    }
    const done = async (outcome: CoworkerEventRouteOutcome, extra: { questions?: number; error?: string | null } = {}): Promise<RouteResult> => {
      await this.deps.observations.finishRoute(route.id, { outcome, ...extra }, this.now())
      return { outcome, routeId: route.id, coworkers }
    }

    const overLimit = async (view: CoworkerView, extra: { decisionId?: string | null } = {}) => {
      console.warn('[coworkers] a co-worker used up its event runs for today', { coworkerId: view.id, event: event.id, kind: event.kind })
      await finish(view.id, 'skipped_run_limit', { ...extra, error: 'its event runs for today are used up (UTC)' })
    }

    try {
      // A co-worker whose own daily cap is spent, or whose event runs are used up, is left out of the question set.
      const asked: CoworkerView[] = []
      for (const view of views) {
        const runs = await this.deps.eventRuns(view.id)
        if (runs.used >= runs.limit) {
          await overLimit(view)
          continue
        }
        const spent = await this.deps.spentToday(view.id)
        if (spent < view.dailyCapUsd) {
          asked.push(view)
          continue
        }
        console.error('[coworkers] event not routed to a co-worker: it reached its daily cap', { coworkerId: view.id, event: event.id, spent, cap: view.dailyCapUsd })
        await finish(view.id, 'skipped_daily_cap', { error: `the daily AI budget is spent (${spent} >= ${view.dailyCapUsd} USD today, UTC)` })
      }
      if (asked.length === 0) return await done(views.some((v) => coworkers[v.id]?.outcome === 'skipped_daily_cap') ? 'skipped_daily_cap' : 'skipped_run_limit')

      // The routing call is the assistant's work on the author's message: it is billed to them. No author: to a co-worker asked about.
      const refusal = author === null ? null : await this.deps.authorCapRefusal(author)
      if (refusal !== null) {
        console.error('[coworkers] event not routed: the author reached their daily AI cap', { author, event: event.id, coworkers: asked.length, refusal })
        const error = `the author’s daily AI budget is spent: ${refusal}`
        for (const view of asked) await finish(view.id, 'skipped_author_cap', { error })
        return await done('skipped_author_cap', { error })
      }

      const results = await this.deps.decideMany(
        this.deps.kind,
        asked.map((view) => ({ input: mineInput(view, event), subjectUserId: view.id })),
        { requestedBy: author ?? asked[0]!.id },
      )
      for (const [n, view] of asked.entries()) {
        const r = results[n]!
        if (r.outcome === 'observed') {
          if (!r.jevAnswered) await finish(view.id, 'failed', { decisionId: r.decisionId, error: 'Clef gave no answer (see the decision log)' })
          else await finish(view.id, 'observed', { decisionId: r.decisionId })
          continue
        }
        if (r.outcome !== 'decided' || r.choice !== 'yes') {
          await finish(view.id, 'observed', { decisionId: r.decisionId })
          continue
        }
        // Clef says it is the co-worker's: one 'event' run looks into it.
        try {
          const run = await this.deps.queueRun(view, event)
          if (run === 'limit') await overLimit(view, { decisionId: r.decisionId })
          else await finish(view.id, 'queued', { decisionId: r.decisionId, runId: run?.id ?? null, ...(run ? {} : { error: 'the event run was queued already' }) })
        } catch (err) {
          console.error('[coworkers] queueing an event run failed', { coworkerId: view.id, event: event.id, err })
          await finish(view.id, 'failed', { decisionId: r.decisionId, error: errorText(err) })
        }
      }
      return await done('decided', { questions: asked.length })
    } catch (err) {
      console.error('[coworkers] routing an event failed', { event: event.id, err })
      const error = errorText(err)
      for (const view of views) if (!coworkers[view.id]) await finish(view.id, 'failed', { error })
      return done('failed', { error })
    }
  }
}

/** What a channel-message source needs of Messages. */
export type ChannelMessageSourceDeps = {
  getConversation(id: string): Promise<Conversation | null>
  listPeople(): Promise<Person[]>
  /** Messages' canUse: `read` = 'view', `member` = 'edit' (it may post there, as C3 and the rhythms define a member). */
  access(userId: string, c: Conversation): Promise<{ read: boolean; member: boolean }>
}

/** How many recently heard message ids a process remembers, so co-workers' frames of one message route it once. */
export const HEARD_MESSAGES_REMEMBERED = 512

/**
 * The `channel_message` source: every created message the co-workers hear on the messages hub
 * (CoworkerTriggerListener, one frame per co-worker that may see it) comes here; the first frame
 * of a message routes it, the others join that (one process), and the route's claim makes it
 * once across processes. The candidates are the enabled co-workers switched on for channel
 * messages for whom the message is an event (channelMessageEvent); none → no call.
 */
export class ChannelMessageSource {
  private readonly heard = new Map<string, Promise<RouteResult | null>>()
  private readonly inFlight = new Set<Promise<unknown>>()

  constructor(
    private readonly deps: ChannelMessageSourceDeps,
    private readonly router: Pick<CoworkerEventRouter, 'listening' | 'route'>,
  ) {}

  onMessage(message: HeardMessage): Promise<RouteResult | null> {
    const known = this.heard.get(message.id)
    if (known) return known
    const p = this.handle(message)
    this.heard.set(message.id, p)
    while (this.heard.size > HEARD_MESSAGES_REMEMBERED) this.heard.delete(this.heard.keys().next().value!)
    this.inFlight.add(p)
    void p.finally(() => this.inFlight.delete(p)).catch(() => {})
    return p
  }

  /** Resolves once nothing is being routed in this process (specs). */
  async idle(): Promise<void> {
    while (this.inFlight.size > 0) await Promise.allSettled([...this.inFlight])
  }

  private async handle(message: HeardMessage): Promise<RouteResult | null> {
    const listening = await this.router.listening('channel_message')
    if (listening.length === 0) return null
    const c = await this.deps.getConversation(message.conversationId)
    if (!c) return null
    const people = await this.deps.listPeople()
    const candidates: CoworkerView[] = []
    let event: ChannelMessageEvent | null = null
    for (const view of listening) {
      const access = await this.deps.access(view.id, c)
      // What it has to say goes to the person it answers to: it notices nothing in a channel they may not read.
      if (!view.accountableHuman || !(await this.deps.access(view.accountableHuman.id, c)).read) continue
      const mine = channelMessageEvent({ coworkerId: view.id, message, conversation: c, people, isMember: access.member, canRead: access.read })
      if (!mine) continue
      event ??= mine
      candidates.push(view)
    }
    if (!event) return null
    return this.router.route(event, candidates)
  }
}
