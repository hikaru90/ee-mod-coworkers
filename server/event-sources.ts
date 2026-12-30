import { randomUUID } from 'node:crypto'
import { coworkerPrincipal, toolErrorCode, type OfficialModuleContext } from 'eigen-sdk/official'
import { z } from 'zod'
import type { CoworkerEventRouter, RouteResult, SourceEvent } from './events'
import type { Person } from './messages-types'
import { coworkerAgentId, type CoworkerView } from './service'

/**
 * The events a co-worker may notice that come from the kernel's log (kernel-events.ts): their payloads
 * are ids, so what happened is read here through the existing tools, as each co-worker itself. One that
 * cannot read a thing is no candidate for it; nothing here widens what a co-worker sees.
 */

/** What happened, by ids; `byUserId`: who did it, when somebody did. */
export type SourceRef = Pick<SourceEvent, 'kind' | 'id' | 'subjectId' | 'at'> & { byUserId: string | null }

/** The thing as `coworkerId` reads it now; null when it may not, or it is gone or settled. */
export type ReadSource = (coworkerId: string, ref: Pick<SourceEvent, 'kind' | 'id' | 'subjectId'>) => Promise<string | null>

export class SourceEvents {
  constructor(
    private readonly deps: { listPeople(): Promise<Person[]>; read: ReadSource },
    private readonly router: Pick<CoworkerEventRouter, 'listening' | 'route'>,
  ) {}

  /** Null when it is nobody's: no co-worker listens or may read it, or no person did it (co-workers do not set each other off). */
  async notice(ref: SourceRef): Promise<RouteResult | null> {
    const listening = await this.router.listening(ref.kind)
    if (listening.length === 0) return null
    if (ref.byUserId !== null && (await this.deps.listPeople()).find((p) => p.id === ref.byUserId)?.kind !== 'human') return null
    const candidates: CoworkerView[] = []
    let body: string | null = null
    for (const view of listening) {
      const text = await this.deps.read(view.id, ref)
      if (text === null) continue
      body ??= text
      candidates.push(view)
    }
    if (body === null) return null
    return this.router.route({ kind: ref.kind, id: ref.id, subjectId: ref.subjectId, at: ref.at, body }, candidates)
  }
}

const mailSchema = z.object({
  messages: z.array(z.object({ id: z.string(), from: z.unknown(), subject: z.string().nullish(), textBody: z.string().nullable(), htmlBody: z.string().nullable() })),
})
const taskSchema = z.object({ id: z.string(), title: z.string(), context: z.string(), dueOn: z.string().nullable(), status: z.string(), assigner: z.object({ name: z.string() }), assignee: z.object({ name: z.string() }) })
const tasksSchema = z.object({ assignedToMe: z.array(taskSchema), assignedByMe: z.array(taskSchema) })
const calendarSchema = z.object({
  occurrences: z.array(z.object({ key: z.string(), start: z.string(), end: z.string(), ownerName: z.string(), view: z.string(), title: z.string(), status: z.string() })),
})

const DAY_MS = 86_400_000
/** How far ahead a calendar event is noticed: calendar.list has no read of one event, only of a range. */
export const CALENDAR_DAYS_AHEAD = 60

/** The code of a refusal: the kernel's, or a module's own error for a thing the caller may not see (email's InboxError). */
function refusalCode(err: unknown): string | null {
  const code = toolErrorCode(err) ?? (err as { code?: unknown } | null)?.code
  return toolErrorCode(err) !== null || code === 'not_found' || code === 'forbidden' ? (code as string) : null
}

/** Reads with the registry's own tools, as the co-worker: a refusal means it may not see the thing. */
export function toolReadSource(registry: Pick<OfficialModuleContext['registry'], 'execute'>, now: () => Date = () => new Date()): ReadSource {
  return async (coworkerId, ref) => {
    const call = (tool: string, input: unknown) =>
      registry.execute(tool, input, { principal: coworkerPrincipal(coworkerId, coworkerAgentId(coworkerId)), requestId: randomUUID() })
    try {
      switch (ref.kind) {
        case 'shared_mail': {
          const mail = mailSchema.parse(await call('email.mail_read', { messageId: ref.id })).messages.find((x) => x.id === ref.id)
          if (!mail) return null
          return [`Mail id: ${mail.id}`, `From: ${JSON.stringify(mail.from)}`, `Subject: ${mail.subject ?? '(none)'}`, '', mail.textBody ?? mail.htmlBody ?? '(no text)'].join('\n')
        }
        case 'task_overdue': {
          const lists = tasksSchema.parse(await call('tasks.list', {}))
          const t = [...lists.assignedToMe, ...lists.assignedByMe].find((x) => x.id === ref.subjectId)
          if (!t || t.status !== 'open') return null
          return [`Task id: ${t.id}`, `Title: ${t.title}`, `Assigned to ${t.assignee.name} by ${t.assigner.name}, due ${t.dueOn ?? '(no day)'}`, '', t.context].join('\n')
        }
        case 'calendar': {
          const from = new Date(now().getTime() - DAY_MS)
          const to = new Date(from.getTime() + CALENDAR_DAYS_AHEAD * DAY_MS)
          const { occurrences } = calendarSchema.parse(await call('calendar.list', { from: from.toISOString(), to: to.toISOString() }))
          // The key is `<event id>:<start>`; an event shown as "Busy" has nothing to read.
          const o = occurrences.find((x) => x.key.startsWith(`${ref.subjectId}:`) && x.view !== 'busy')
          // Title and time only: what every colleague who may see the event reads.
          return o ? [`Event id: ${ref.subjectId}`, `Title: ${o.title}`, `From ${o.start} to ${o.end}, in the calendar of ${o.ownerName}`, `Status: ${o.status}`].join('\n') : null
        }
        case 'crm':
          return `Record id: ${ref.subjectId}\n${JSON.stringify(await call('crm.record_get', { recordId: ref.subjectId }))}`
      }
    } catch (err) {
      const code = refusalCode(err)
      // Not a refusal: a fault, and the event is delivered again.
      if (code === null) throw err
      console.info('[coworkers] a co-worker cannot read what happened', { coworkerId, kind: ref.kind, subjectId: ref.subjectId, code })
      return null
    }
  }
}
