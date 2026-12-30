import { redirect } from '@sveltejs/kit'
import { pageHost, readerLocale } from 'eigen-sdk/official'
import type { Actions, PageServerLoad } from 'eigen-sdk/official/ui/types'
import { COWORKER_EVENT_KINDS, type EventSubscriptionsView } from '../../published/ports'
import { field, personRun, runAction, type PersonRunner } from '../../server/page-actions'
import type { MatterItem } from '../../ui/noticed-matters.svelte'
import type { JobItem } from '../../ui/open-jobs.svelte'
import type { PickupCounts, PickupItem } from '../../ui/pickup-format'
import type { RunItem } from '../../ui/run-format'

/**
 * The `coworkers.seat-runs` embed: what an AI co-worker did, on its seat's profile in the core
 * (Settings → Org chart → a seat; the core places it for a co-worker's seat, `params.id` is the seat).
 *
 * C6: its run log (coworkers.runs), for every member.
 * Its open jobs (coworkers.jobs_list), for every member; owner and admins stop one (?/jobStop →
 * coworkers.job_stop).
 * What it noticed by itself (coworkers.matters_list), for the person it answers to and for owner and
 * admins, who close a matter as not useful (?/matterClose → coworkers.matter_close).
 * C7, for owner and admins: which events it notices and how many runs a day they may start
 * (coworkers.event_subscriptions_get, ?/eventSubscriptions → coworkers.event_subscriptions_set),
 * its recent decisions of kind coworkers.event_mine (decisions.log), the agreement line
 * (decisions.kinds) and a person's mark on a row (?/labelDecision → decisions.label).
 * Moved from the core's seat profile (src/routes/(nucleus)/settings/org/[id]) unchanged.
 */

/** What this reads of a decisions.log row and a decisions.kinds entry (the read tools answer more). */
type DecisionLogEntry = {
  id: string
  input: Record<string, unknown>
  createdAt: string
  jevChoice: string | null
  jevConfidence: number | null
  humanChoice: string | null
}
type DecisionKindView = { id: string; humanAgreed: number; humanCompared: number }

const EVENT_MINE_KIND = 'coworkers.event_mine'
const PICKUP_LIMIT = 20
const RUN_LIMIT = 30

export type WouldPickUp = {
  kinds: EventSubscriptionsView['kinds']
  dailyRunLimit: number
  runsToday: number
  lastDay: PickupCounts
  agreement: { agreed: number; compared: number } | null
  items: PickupItem[]
}

export type SeatRunsData = { coworkerId: string; runs: RunItem[]; jobs: JobItem[]; mayStop: boolean; matters: MatterItem[] | null; wouldPickUp: WouldPickUp | null }

const text = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null)
const choice = (v: string | null): 'yes' | 'no' | null => (v === 'yes' || v === 'no' ? v : null)

/** A decision log row of coworkers.event_mine as the profile shows it (its input is the kind's own log view). */
export function _pickupItem(d: DecisionLogEntry): PickupItem {
  const conversationId = text(d.input.conversationId)
  const threadRootId = text(d.input.threadRootId)
  return {
    id: d.id,
    at: text(d.input.at) ?? d.createdAt,
    // Rows from before the other kinds name none.
    kind: COWORKER_EVENT_KINDS.find((k) => k === d.input.eventKind) ?? 'channel_message',
    channel: text(d.input.channel) ?? '',
    privateChannel: d.input.privateChannel === true,
    excerpt: text(d.input.excerpt),
    threadUrl: conversationId
      ? `/messages?c=${encodeURIComponent(conversationId)}${threadRootId ? `&t=${encodeURIComponent(threadRootId)}` : ''}`
      : null,
    jevChoice: choice(d.jevChoice),
    jevConfidence: d.jevConfidence,
    humanChoice: choice(d.humanChoice),
  }
}

async function loadWouldPickUp(run: PersonRunner, user: { id: string }, coworkerId: string): Promise<WouldPickUp> {
  const [subs, log, kinds] = await Promise.all([
    run<EventSubscriptionsView>(user, 'coworkers.event_subscriptions_get', { user_id: coworkerId }),
    run<{ decisions: DecisionLogEntry[] }>(user, 'decisions.log', { kind: EVENT_MINE_KIND, subject_user_id: coworkerId, limit: PICKUP_LIMIT }),
    run<{ kinds: DecisionKindView[] }>(user, 'decisions.kinds', {}),
  ])
  const kind = kinds.kinds.find((k) => k.id === EVENT_MINE_KIND)
  return {
    kinds: subs.kinds,
    dailyRunLimit: subs.dailyRunLimit,
    runsToday: subs.runsToday,
    lastDay: subs.lastDay,
    agreement: kind && kind.humanCompared > 0 ? { agreed: kind.humanAgreed, compared: kind.humanCompared } : null,
    items: log.decisions.map(_pickupItem),
  }
}

/** Overridable in tests. */
export const _seatRunsDeps: { run: PersonRunner; role: (userId: string) => Promise<string | null> } = {
  run: personRun,
  role: async (userId) => (await pageHost().member(userId))?.role ?? null,
}

export const load: PageServerLoad = async ({ locals, params }) => {
  const user = locals.user
  if (!user) throw redirect(302, '/login')
  const coworkerId = params.id
  if (!coworkerId) throw new Error('coworkers.seat-runs: the host page names no seat (params.id); place it on a seat profile')
  const role = await _seatRunsDeps.role(user.id)
  const runs = (await _seatRunsDeps.run<{ runs: RunItem[] }>(user, 'coworkers.runs', { user_id: coworkerId, limit: RUN_LIMIT })).runs
  const { jobs } = await _seatRunsDeps.run<{ jobs: JobItem[] }>(user, 'coworkers.jobs_list', { user_id: coworkerId })
  const mayStop = role === 'owner' || role === 'admin'
  const { matters } = await _seatRunsDeps.run<{ matters: MatterItem[] }>(user, 'coworkers.matters_list', { user_id: coworkerId })
  const wouldPickUp = mayStop ? await loadWouldPickUp(_seatRunsDeps.run, user, coworkerId) : null
  return { coworkerId, runs, jobs, mayStop, matters: mayStop || matters.some((x) => x.mayClose || x.told !== null) ? matters : null, wouldPickUp } satisfies SeatRunsData
}

export const actions: Actions = {
  /** Stop on an open job: coworkers.job_stop. */
  jobStop: async ({ locals, request }) => {
    const user = locals.user
    if (!user) throw redirect(302, '/login')
    const form = await request.formData()
    const userId = field(form, 'user_id')
    const input = { job_id: field(form, 'job_id') }
    return runAction(
      'jobStop',
      { attempted: "Stopping an AI co-worker's job", tool: 'coworkers.job_stop', input, userId, log: 'settings/org/[id]', locale: await readerLocale({ request, locals }) },
      () => _seatRunsDeps.run(user, 'coworkers.job_stop', input),
    )
  },

  /** "Not useful" on something it noticed: coworkers.matter_close. */
  matterClose: async ({ locals, request }) => {
    const user = locals.user
    if (!user) throw redirect(302, '/login')
    const form = await request.formData()
    const userId = field(form, 'user_id')
    const input = { matter_id: field(form, 'matter_id') }
    return runAction(
      'matterClose',
      { attempted: 'Closing something an AI co-worker noticed', tool: 'coworkers.matter_close', input, userId, log: 'settings/org/[id]', locale: await readerLocale({ request, locals }) },
      () => _seatRunsDeps.run(user, 'coworkers.matter_close', input),
    )
  },

  /** The kinds it notices and its runs a day: coworkers.event_subscriptions_set. */
  eventSubscriptions: async ({ locals, request }) => {
    const user = locals.user
    if (!user) throw redirect(302, '/login')
    const form = await request.formData()
    const userId = field(form, 'user_id')
    const input = { user_id: userId, event_kinds: form.getAll('event_kinds').map(String), daily_run_limit: Number(field(form, 'daily_run_limit')) }
    return runAction(
      'eventSubscriptions',
      { attempted: 'Choosing which events an AI co-worker notices', tool: 'coworkers.event_subscriptions_set', input, userId, log: 'settings/org/[id]', locale: await readerLocale({ request, locals }) },
      () => _seatRunsDeps.run(user, 'coworkers.event_subscriptions_set', input),
    )
  },

  /** "Theirs / Not theirs" on a "Would pick up" row (C7): decisions.label as the person. */
  labelDecision: async ({ locals, request }) => {
    const user = locals.user
    if (!user) throw redirect(302, '/login')
    const form = await request.formData()
    const userId = field(form, 'user_id')
    const input = { decision_id: field(form, 'decision_id'), choice: field(form, 'choice') }
    return runAction(
      'labelDecision',
      { attempted: "Marking whether an event was an AI co-worker's to act on", tool: 'decisions.label', input, userId, log: 'settings/org/[id]', locale: await readerLocale({ request, locals }) },
      () => _seatRunsDeps.run(user, 'decisions.label', input),
    )
  },
}
