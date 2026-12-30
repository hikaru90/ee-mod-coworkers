import { m } from '../m'
import type { CoworkerEventKind } from '../published/ports'

/**
 * What an AI co-worker notices, on its profile (plan/phase-ai-coworkers.md C7): one
 * decision of kind coworkers.event_mine as the page shows it, and the counted outcomes of
 * the events it heard (coworkers.event_subscriptions_get).
 */
export type PickupItem = {
  id: string
  at: string
  kind: CoworkerEventKind
  /** '' for an event that is no channel message. */
  channel: string
  privateChannel: boolean
  /** Only for a public channel (the log keeps no private text). */
  excerpt: string | null
  threadUrl: string | null
  jevChoice: 'yes' | 'no' | null
  jevConfidence: number | null
  humanChoice: 'yes' | 'no' | null
}

export type PickupCounts = { observed: number; queued: number; failed: number; skipped_daily_cap: number; skipped_author_cap: number; skipped_run_limit: number }

/** The kinds of events, as the switches and the lists name them. */
export function eventKindLabel(kind: CoworkerEventKind): string {
  switch (kind) {
    case 'channel_message':
      return m.coworkers_event_channel_message()
    case 'shared_mail':
      return m.coworkers_event_shared_mail()
    case 'task_overdue':
      return m.coworkers_event_task_overdue()
    case 'calendar':
      return m.coworkers_event_calendar()
    case 'crm':
      return m.coworkers_event_crm()
  }
}
