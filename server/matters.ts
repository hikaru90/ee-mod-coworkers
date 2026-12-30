import { randomUUID } from 'node:crypto'
import type { CoworkerEventTellInput, EventTellChoice } from '../decision-kinds'
import type { CoworkerEventKind } from '../published/ports'
import type { coworkerMatter } from '../schema'
import { refuse } from './refusal'
import { isAdminRole, type CoworkerActor, type CoworkerView } from './service'

/**
 * Matters (coworker_matter): what a co-worker noticed by itself, one per subject. A run about a matter
 * ends here instead of in a channel: Clef (coworkers.event_tell) decides whether the person the
 * co-worker answers to hears of it now, later or not at all.
 *
 * A message always goes through the matter's held text and leaves by `deliver`, which takes it once
 * across processes. So a matter says one thing at a time, `later` is the same path with a later time,
 * and "Do not disturb" holds everything until it ends (the tick tries again).
 */

/** Event runs a co-worker may have per day (UTC) unless an admin set another number. */
export const DEFAULT_DAILY_EVENT_RUNS = 20
export const MAX_DAILY_EVENT_RUNS = 200
/** After a post that failed. */
const RETRY_MS = 15 * 60_000

export const utcDay = (at: Date): Date => new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()))

export type MatterRow = typeof coworkerMatter.$inferSelect

export type MatterStore = {
  /** The co-worker's matter about this subject, made when there is none. */
  about(coworkerUserId: string, kind: CoworkerEventKind, subjectId: string, now: Date): Promise<MatterRow>
  get(id: string): Promise<MatterRow | null>
  /** The co-workers whose matter about this subject is closed. */
  closedFor(kind: CoworkerEventKind, subjectId: string): Promise<string[]>
  /** Puts `text` in place of what the matter holds; false when it was closed, or something was told since `toldAt`. */
  hold(id: string, text: string, until: Date, toldAt: Date | null): Promise<boolean>
  /** Marks the held text as told to `to` and answers the matter as it was before; null when there is none due (any more). */
  take(id: string, to: string, now: Date): Promise<MatterRow | null>
  /** The message could not be posted: the matter is as before `take`, to be tried again at `until`. */
  putBack(before: MatterRow, until: Date): Promise<void>
  listDue(now: Date): Promise<MatterRow[]>
  /** Newest first. */
  list(coworkerUserId: string, limit: number): Promise<MatterRow[]>
  /** open → closed, dropping what it held; null when it was closed already. */
  close(id: string, by: string, now: Date): Promise<MatterRow | null>
  dailyLimit(coworkerUserId: string): Promise<number>
  setDailyLimit(coworkerUserId: string, runs: number, by: string, now: Date): Promise<void>
}

export type MatterDeps = {
  matters: MatterStore
  coworkers: { get(userId: string): Promise<CoworkerView> }
  /** coworkers.event_tell, as the co-worker; throws when Clef gave no answer. */
  decide(input: CoworkerEventTellInput): Promise<EventTellChoice>
  /** The person has "Do not disturb" on right now. */
  doNotDisturb(personId: string): Promise<boolean>
  /** The person's next working morning. */
  nextMorning(personId: string, after: Date): Promise<Date>
  /** The direct message of the co-worker and the person. */
  openDm(coworkerId: string, personId: string): Promise<string>
  post(coworkerId: string, input: { conversationId: string; body: string; parentId: string | null }): Promise<{ id: string }>
  now?: () => Date
}

const nowOf = (d: Pick<MatterDeps, 'now'>) => (d.now ? d.now() : new Date())

/** Posts what a matter holds, once, to the person its co-worker answers to; false when it has to wait or there is nothing. */
export async function deliver(d: Omit<MatterDeps, 'decide' | 'nextMorning'>, id: string): Promise<boolean> {
  const matter = await d.matters.get(id)
  if (!matter || matter.heldText === null) return false
  const view = await d.coworkers.get(matter.coworkerUserId)
  const person = view.accountableHuman?.id
  if (!view.enabled || view.removedAt || !person || (await d.doNotDisturb(person))) return false
  const before = await d.matters.take(id, person, nowOf(d))
  if (!before) return false
  try {
    await d.post(view.id, { conversationId: await d.openDm(view.id, person), body: before.heldText!, parentId: null })
    return true
  } catch (err) {
    await d.matters.putBack(before, new Date(nowOf(d).getTime() + RETRY_MS))
    throw err
  }
}

/** What becomes of what a run about a matter wrote: told, held for later, or nothing. */
export async function tell(d: MatterDeps, view: CoworkerView, matterId: string, text: string): Promise<'told' | 'held' | 'silent'> {
  // Another run may have told something about the same matter meanwhile: then the question is a new one.
  for (let attempt = 0; attempt < 3; attempt++) {
    const m = await d.matters.get(matterId)
    if (!m || m.status !== 'open') return 'silent'
    if (!view.accountableHuman) throw new Error(`co-worker ${view.id} has no accountable human (removed)`)
    // What another person was told before the co-worker answered to this one does not count.
    const told = m.toldTo === view.accountableHuman.id
    const choice = await d.decide({
      coworker: { id: view.id, name: view.name, title: view.title },
      matter: { id: m.id, kind: m.kind, toldAt: told ? m.toldAt!.toISOString() : null, toldText: told ? m.toldText : null, heldText: m.heldText },
      text,
    })
    if (choice === 'not_at_all') return 'silent'
    const now = nowOf(d)
    const until = choice === 'now' ? now : await d.nextMorning(view.accountableHuman.id, now)
    if (!(await d.matters.hold(m.id, text, until, m.toldAt))) continue
    return (await deliver(d, m.id)) ? 'told' : 'held'
  }
  throw new Error(`the matter ${matterId} kept changing while its message was decided`)
}

/** One tick: the held messages whose time has come. A failure of one is logged and tried again. */
export async function tickMatters(d: Omit<MatterDeps, 'decide' | 'nextMorning'>): Promise<string[]> {
  const told: string[] = []
  for (const m of await d.matters.listDue(nowOf(d))) {
    try {
      if (await deliver(d, m.id)) told.push(m.id)
    } catch (err) {
      console.error('[coworkers] telling a person what a co-worker noticed failed; it is tried again', { matterId: m.id, err })
    }
  }
  return told
}

/** A matter as coworkers.matters_list gives it. */
export type MatterEntry = {
  id: string
  kind: CoworkerEventKind
  status: MatterRow['status']
  /** The mail thread, task, event or record; null where the reader does not see the text. */
  subjectId: string | null
  createdAt: string
  toldAt: string | null
  /** What it told; only for the person it told and the co-worker itself. */
  told: string | null
  /** It has something to say that waits for a better moment. */
  waiting: boolean
  mayClose: boolean
}

const mayClose = (view: CoworkerView, actor: CoworkerActor): boolean =>
  actor.id === view.id || (actor.kind !== 'coworker' && (isAdminRole(actor.role) || view.accountableHumans.some((h) => h.id === actor.id)))

export const MATTERS_LIMIT = 30

export async function listMatters(d: Pick<MatterDeps, 'matters' | 'coworkers'>, actor: CoworkerActor, coworkerId: string): Promise<MatterEntry[]> {
  const view = await d.coworkers.get(coworkerId)
  const may = mayClose(view, actor)
  return (await d.matters.list(coworkerId, MATTERS_LIMIT)).map((m) => {
    const shown = actor.id === coworkerId || (m.toldTo !== null && actor.id === m.toldTo)
    return {
      id: m.id,
      kind: m.kind,
      status: m.status,
      subjectId: shown ? m.subjectId : null,
      createdAt: m.createdAt.toISOString(),
      toldAt: m.toldAt?.toISOString() ?? null,
      told: shown ? m.toldText : null,
      waiting: m.heldText !== null,
      mayClose: may && m.status === 'open',
    }
  })
}

/** "Not useful": the co-worker says nothing about this matter any more, and drops what it still held. */
export async function closeMatter(d: Pick<MatterDeps, 'matters' | 'coworkers' | 'now'>, actor: CoworkerActor, id: string): Promise<{ matterId: string; closed: true }> {
  const matter = await d.matters.get(id)
  if (!matter) throw refuse('not_found', 'coworkers_err_no_matter', { id })
  if (!mayClose(await d.coworkers.get(matter.coworkerUserId), actor)) throw refuse('forbidden', 'coworkers_err_matter_forbidden')
  // Closed already: the outcome is the one asked for.
  await d.matters.close(id, actor.id, nowOf(d))
  return { matterId: id, closed: true }
}

/** In memory, for specs: the same contract, one process. */
export class MemoryMatterStore implements MatterStore {
  readonly rows: MatterRow[] = []
  readonly limits = new Map<string, number>()

  private open(id: string): MatterRow | undefined {
    return this.rows.find((r) => r.id === id && r.status === 'open')
  }

  async about(coworkerUserId: string, kind: CoworkerEventKind, subjectId: string, now: Date) {
    let row = this.rows.find((r) => r.coworkerUserId === coworkerUserId && r.kind === kind && r.subjectId === subjectId)
    if (!row) {
      row = { id: randomUUID(), coworkerUserId, kind, subjectId, status: 'open', toldAt: null, toldText: null, toldTo: null, heldText: null, heldUntil: null, createdAt: now, closedAt: null, closedBy: null }
      this.rows.push(row)
    }
    return { ...row }
  }

  async get(id: string) {
    const row = this.rows.find((r) => r.id === id)
    return row ? { ...row } : null
  }

  async closedFor(kind: CoworkerEventKind, subjectId: string) {
    return this.rows.filter((r) => r.kind === kind && r.subjectId === subjectId && r.status === 'closed').map((r) => r.coworkerUserId)
  }

  async hold(id: string, text: string, until: Date, toldAt: Date | null) {
    const row = this.open(id)
    if (!row || (row.toldAt?.getTime() ?? null) !== (toldAt?.getTime() ?? null)) return false
    Object.assign(row, { heldText: text, heldUntil: until })
    return true
  }

  async take(id: string, to: string, now: Date) {
    const row = this.open(id)
    if (!row || row.heldText === null || row.heldUntil! > now) return null
    const before = { ...row }
    Object.assign(row, { toldAt: now, toldText: row.heldText, toldTo: to, heldText: null, heldUntil: null })
    return before
  }

  async putBack(before: MatterRow, until: Date) {
    const row = this.open(before.id)
    if (row) Object.assign(row, { toldAt: before.toldAt, toldText: before.toldText, toldTo: before.toldTo, heldText: row.heldText ?? before.heldText, heldUntil: until })
  }

  async listDue(now: Date) {
    return this.rows.filter((r) => r.heldUntil !== null && r.heldUntil <= now).map((r) => ({ ...r }))
  }

  async list(coworkerUserId: string, limit: number) {
    return this.rows.filter((r) => r.coworkerUserId === coworkerUserId).reverse().slice(0, limit).map((r) => ({ ...r }))
  }

  async close(id: string, by: string, now: Date) {
    const row = this.open(id)
    if (!row) return null
    Object.assign(row, { status: 'closed', closedAt: now, closedBy: by, heldText: null, heldUntil: null })
    return { ...row }
  }

  async dailyLimit(coworkerUserId: string) {
    return this.limits.get(coworkerUserId) ?? DEFAULT_DAILY_EVENT_RUNS
  }

  async setDailyLimit(coworkerUserId: string, runs: number) {
    this.limits.set(coworkerUserId, runs)
  }
}
