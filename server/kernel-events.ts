import type { ModuleEventHandler } from 'eigen-sdk/official'
import { z } from 'zod'
import type { SourceRef } from './event-sources'
import { wake } from './waits'

/**
 * The kernel events the co-workers hear (official.ts `events`). Every type must be in the core's event
 * catalog, else the module is not loaded. Delivery is at-least-once: a handler acts at most once per
 * subject (the wait's own open → fired step, the route's claim). Payloads carry ids only.
 */

const approvalDecided = z.object({ approvalId: z.string(), decision: z.enum(['approved', 'denied']) })
const sharedMailReceived = z.object({ messageId: z.string(), threadId: z.string(), mailboxId: z.string() })

const handedBack = z.object({ coworkerId: z.string() })
const taskOverdue = z.object({ taskId: z.string() })
// `source`: read from a connected calendar. A first sync brings years of events; none of them is news.
const eventWritten = z.object({ id: z.string(), source: z.string().optional() })
const bookingMade = z.object({ eventId: z.string() })
// Only what a person did: the sync's records and what a co-worker or an agent wrote are not news.
const recordWritten = z.object({ recordId: z.string(), by: z.object({ kind: z.string(), id: z.string().nullish() }) })

const wakeDeps = async () => (await import('./wait-live')).liveWakeDeps()

/** What a co-worker may notice (event-sources.ts); a process without turns throws, and the event comes again. */
const notice = async (ref: SourceRef): Promise<void> => {
  const { sources } = (await import('./task-work')).runningCoworkerTurns()
  await sources?.notice(ref)
}

const calendarWritten: ModuleEventHandler = async (event) => {
  const p = eventWritten.parse(event.payload)
  if (p.source) return
  await notice({ kind: 'calendar', id: event.id, subjectId: p.id, at: event.ts, byUserId: event.principalId })
}

const crmWritten: ModuleEventHandler = async (event) => {
  const p = recordWritten.parse(event.payload)
  if (p.by.kind !== 'member') return
  await notice({ kind: 'crm', id: event.id, subjectId: p.recordId, at: event.ts, byUserId: p.by.id ?? null })
}

export const coworkerKernelEvents: Record<string, ModuleEventHandler> = {
  /** A person decided about a call a job waits on. */
  'approval.decided': async (event) => {
    const p = approvalDecided.parse(event.payload)
    await wake(await wakeDeps(), { approvalId: p.approvalId }, p.decision)
  },
  /** A mail came in to a shared mailbox: the answer a job waits for in that mail thread, else something to notice. */
  'email.shared_mail_received': async (event) => {
    const p = sharedMailReceived.parse(event.payload)
    const d = await wakeDeps()
    const by = `mail:${p.messageId}`
    await wake(d, { mailThreadId: p.threadId }, 'mail', by)
    if (await d.waits.wasFiredBy(by)) return
    await notice({ kind: 'shared_mail', id: p.messageId, subjectId: p.threadId, at: event.ts, byUserId: null })
  },
  /** A person signed the co-worker in to a website and gave its browser back. */
  'browser.handed_back': async (event) => {
    const p = handedBack.parse(event.payload)
    await wake(await wakeDeps(), { signInOf: p.coworkerId, by: new Date(event.ts) }, 'signed_in')
  },
  'tasks.overdue': async (event) => {
    const p = taskOverdue.parse(event.payload)
    await notice({ kind: 'task_overdue', id: event.id, subjectId: p.taskId, at: event.ts, byUserId: null })
  },
  'calendar.event_created': calendarWritten,
  'calendar.event_updated': calendarWritten,
  'calendar.booking_made': async (event) => {
    const p = bookingMade.parse(event.payload)
    await notice({ kind: 'calendar', id: event.id, subjectId: p.eventId, at: event.ts, byUserId: null })
  },
  'crm.record_created': crmWritten,
  'crm.record_updated': crmWritten,
  'crm.stage_changed': crmWritten,
}
