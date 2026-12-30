import type { CoworkerRunStore } from './run-store'
import { MAX_DAILY_EVENT_RUNS, utcDay, type MatterStore } from './matters'
import type { EventObservationStore, EventSubscriptionStore } from './events'
import type { CoworkerActor, CoworkerView } from './service'
import type { EventSubscriptionsView } from '../published/ports'
import { COWORKER_EVENT_KINDS, type CoworkerEventKind } from './events'
import { isAdminRole } from './service'
import { refuse } from './refusal'

export type { EventSubscriptionsView } from '../published/ports'

/**
 * Which company events an AI co-worker notices, and how many runs a day it may start from them:
 * coworkers.event_subscriptions_get (every member reads them, with the counted outcomes of what it
 * heard — skipped events included) and coworkers.event_subscriptions_set (owner and admins). Every
 * kind is off until an admin switches it on; while it is off nothing runs and no model is asked.
 */

export type EventSubscriptionDeps = {
  subscriptions: EventSubscriptionStore
  observations: Pick<EventObservationStore, 'counts'>
  coworkers: { get(userId: string): Promise<CoworkerView> }
  matters: Pick<MatterStore, 'dailyLimit' | 'setDailyLimit'>
  runs: Pick<CoworkerRunStore, 'countEvents'>
  now?: () => Date
}


export async function getEventSubscriptions(d: EventSubscriptionDeps, userId: string): Promise<EventSubscriptionsView> {
  await d.coworkers.get(userId)
  const now = (d.now ?? (() => new Date()))()
  const [on, lastHour, lastDay, dailyRunLimit, runsToday] = await Promise.all([
    d.subscriptions.list(userId),
    d.observations.counts(userId, new Date(now.getTime() - 3_600_000)),
    d.observations.counts(userId, new Date(now.getTime() - 86_400_000)),
    d.matters.dailyLimit(userId),
    d.runs.countEvents(userId, utcDay(now)),
  ])
  return { userId, kinds: COWORKER_EVENT_KINDS.map((kind) => ({ kind, on: on.includes(kind) })), lastHour, lastDay, dailyRunLimit, runsToday }
}

export async function setEventSubscriptions(
  d: EventSubscriptionDeps,
  actor: CoworkerActor,
  input: { userId: string; kinds: readonly CoworkerEventKind[]; dailyRunLimit?: number },
): Promise<EventSubscriptionsView> {
  if (actor.kind === 'coworker' || !isAdminRole(actor.role)) {
    throw refuse('forbidden', 'coworkers_err_events_forbidden')
  }
  const view = await d.coworkers.get(input.userId)
  if (view.removedAt) throw refuse('removed', 'coworkers_err_removed_no_events', { name: view.name })
  for (const k of input.kinds) {
    if (!(COWORKER_EVENT_KINDS as readonly string[]).includes(k)) throw refuse('invalid_input', 'coworkers_err_event_kind', { kind: k, kinds: COWORKER_EVENT_KINDS.join(', ') })
  }
  const limit = input.dailyRunLimit
  if (limit !== undefined && !(Number.isInteger(limit) && limit >= 1 && limit <= MAX_DAILY_EVENT_RUNS)) {
    throw refuse('invalid_input', 'coworkers_err_event_limit', { max: MAX_DAILY_EVENT_RUNS })
  }
  const now = (d.now ?? (() => new Date()))()
  if (limit !== undefined) await d.matters.setDailyLimit(input.userId, limit, actor.id, now)
  await d.subscriptions.set(input.userId, input.kinds, actor.id, now)
  return getEventSubscriptions(d, input.userId)
}
