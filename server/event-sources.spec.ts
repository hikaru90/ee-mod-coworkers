import { describe, expect, it } from 'vitest'
import { SourceEvents, toolReadSource, type SourceRef } from './event-sources'

/** The kernel's events as each co-worker reads them, through the registry's own tools. */

const now = () => new Date('2026-12-30T09:00:00Z')
const refused = (code: string) => Object.assign(new Error(code), { name: 'KernelError', code })
const reader = (answers: Record<string, unknown>) => {
  const calls: { tool: string; input: unknown; as: string }[] = []
  const execute = async (tool: string, input: unknown, ctx: { principal: { id: string } }) => {
    calls.push({ tool, input, as: ctx.principal.id })
    const a = answers[tool]
    if (a instanceof Error) throw a
    return a
  }
  return { calls, read: toolReadSource({ execute } as never, now) }
}
const task = { id: 't1', title: 'Offer', context: 'For Acme', dueOn: '2026-12-29', status: 'open', assigner: { name: 'Olga' }, assignee: { name: 'Mia' } }

describe('toolReadSource', () => {
  it('reads a mail as the co-worker, the one that came', async () => {
    const { read, calls } = reader({ 'email.mail_read': { messages: [{ id: 'm0', from: 'a', subject: null, textBody: 'old', htmlBody: null }, { id: 'm1', from: 'kim', subject: 'Offer', textBody: 'Hello', htmlBody: null }] } })
    const text = await read('mia', { kind: 'shared_mail', id: 'm1', subjectId: 'thread' })
    expect(text).toContain('Subject: Offer')
    expect(text).toContain('Hello')
    expect(text).not.toContain('old')
    expect(calls).toEqual([{ tool: 'email.mail_read', input: { messageId: 'm1' }, as: 'mia' }])
  })

  it('a refusal means it may not see it; a fault is thrown', async () => {
    const ref = { kind: 'crm', id: 'e', subjectId: 'r1' } as const
    expect(await reader({ 'crm.record_get': refused('not_found') }).read('mia', ref)).toBeNull()
    // Email refuses with its own error class.
    const inbox = Object.assign(new Error('No such mail.'), { name: 'InboxError', code: 'not_found' })
    expect(await reader({ 'email.mail_read': inbox }).read('mia', { kind: 'shared_mail', id: 'm1', subjectId: 't' })).toBeNull()
    const down = Object.assign(new Error('connect'), { code: 'ECONNREFUSED' })
    await expect(reader({ 'email.mail_read': down }).read('mia', { kind: 'shared_mail', id: 'm1', subjectId: 't' })).rejects.toThrow('connect')
    await expect(reader({ 'crm.record_get': new Error('down') }).read('mia', ref)).rejects.toThrow('down')
  })

  it('a task only while it is open and its own; an event only when it may see more than "Busy"', async () => {
    const ref = { kind: 'task_overdue', id: 'e', subjectId: 't1' } as const
    expect(await reader({ 'tasks.list': { assignedToMe: [task], assignedByMe: [] } }).read('mia', ref)).toContain('Title: Offer')
    expect(await reader({ 'tasks.list': { assignedToMe: [{ ...task, status: 'done' }], assignedByMe: [] } }).read('mia', ref)).toBeNull()
    expect(await reader({ 'tasks.list': { assignedToMe: [], assignedByMe: [] } }).read('mia', ref)).toBeNull()
    const o = { key: 'ev1:2026-12-31', start: 's', end: 'e', ownerName: 'Olga', view: 'company', title: 'Visit', status: 'confirmed' }
    const cal = { kind: 'calendar', id: 'e', subjectId: 'ev1' } as const
    expect(await reader({ 'calendar.list': { occurrences: [o] } }).read('mia', cal)).toContain('Title: Visit')
    expect(await reader({ 'calendar.list': { occurrences: [{ ...o, view: 'busy' }] } }).read('mia', cal)).toBeNull()
  })
})

describe('SourceEvents', () => {
  const ref: SourceRef = { kind: 'crm', id: 'e1', subjectId: 'r1', at: now().toISOString(), byUserId: null }
  const people = [{ id: 'olga', name: 'Olga', email: 'o@k.co', kind: 'human' as const }, { id: 'gus', name: 'Gus', email: 'g@k.co', kind: 'coworker' as const }]
  const make = (listening: string[], may: string[]) => {
    const routed: string[][] = []
    const read: string[] = []
    const source = new SourceEvents(
      { listPeople: async () => people, read: async (id) => (read.push(id), may.includes(id) ? 'a record' : null) },
      {
        listening: async () => listening.map((id) => ({ id })) as never,
        route: async (_e, candidates) => {
          routed.push(candidates.map((c) => c.id))
          return { outcome: 'duplicate' }
        },
      },
    )
    return { source, routed, read }
  }

  it('nobody listens: nothing is read', async () => {
    const { source, read, routed } = make([], [])
    expect(await source.notice(ref)).toBeNull()
    expect([read, routed]).toEqual([[], []])
  })

  it('only the co-workers who can read it are candidates; none: not routed', async () => {
    const some = make(['mia', 'gus'], ['mia'])
    await some.source.notice(ref)
    expect(some.routed).toEqual([['mia']])
    const none = make(['mia'], [])
    expect(await none.source.notice(ref)).toBeNull()
    expect(none.routed).toEqual([])
  })

  it('what a co-worker did sets no co-worker off', async () => {
    const { source, read } = make(['mia'], ['mia'])
    expect(await source.notice({ ...ref, byUserId: 'gus' })).toBeNull()
    expect(read).toEqual([])
    expect(await source.notice({ ...ref, byUserId: 'olga' })).not.toBeNull()
  })
})
