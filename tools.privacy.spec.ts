import { beforeAll, describe, expect, it } from 'vitest'
import type { ModulePrivacyView, ToolContext, ToolDescriptor } from 'eigen-sdk/official'
import type { CoworkerView, OrgChartEntry } from './published/ports'
import { memoryCoworkerStore } from './server/memory-store'
import { personLabel, presentCoworkerFor, presentOrgChart, type PrivacyReader } from './server/privacy'
import type { CoworkerActor, OrgMember } from './server/service'
import { bindCoworkerTestHost } from './server/test-host'
import { createCoworkersTools } from './tools'

/**
 * Privacy mode on this module's outputs (the core's phase-privacy-mode.md, coreApi 1.4.0): org.chart,
 * org.set_position and the co-worker views as the reader sees them. The rule is a double of the
 * core's privacyView (src/lib/server/privacy/rule.ts): hidden = a human not on the shown list and not
 * the viewer; co-workers are never hidden.
 */

const HIDDEN = 'Hidden person'

function privacyDouble(setting: { on: boolean; shownUserIds: string[] }, people: { id: string; kind: 'human' | 'coworker' }[]): PrivacyReader {
  return async (viewerId) => {
    if (!setting.on) {
      return {
        on: false,
        isHidden: () => false,
        presentPeople: (list) => list.map((p) => p as never),
        visiblePeople: (list) => [...list],
        displayName: (p) => p.name || p.email || '',
        maskNames: (names) => new Map(names),
        imageOf: (_id, image) => image,
        maskPerson: (p) => p,
      } satisfies ModulePrivacyView
    }
    const shown = new Set(setting.shownUserIds)
    const hidden = new Set(people.filter((p) => p.kind === 'human' && !shown.has(p.id) && p.id !== viewerId).map((p) => p.id))
    const isHidden = (id: string) => hidden.has(id)
    return {
      on: true,
      isHidden,
      presentPeople: (list) => list.filter((p) => !isHidden(p.id)).map((p) => ({ ...p, email: null })),
      visiblePeople: (list) => list.filter((p) => !isHidden(p.id)),
      displayName: (p) => (isHidden(p.id) ? HIDDEN : p.name?.trim() || 'Unnamed person'),
      maskNames: (names) => new Map([...names].map(([id, n]): [string, string] => [id, isHidden(id) ? HIDDEN : n])),
      imageOf: (id, image) => (isHidden(id) ? null : image),
      maskPerson: (p) => (isHidden(p.id) ? { ...p, name: HIDDEN, ...(p.image === undefined ? {} : { image: null }) } : p),
    } satisfies ModulePrivacyView
  }
}

beforeAll(() => bindCoworkerTestHost({ models: { refuseCoworkerChatModel: async () => null } }))

const at = new Date('2026-12-01T09:00:00Z')
const human = (id: string, role: OrgMember['role'], minute: number): OrgMember => ({
  id,
  name: id[0]!.toUpperCase() + id.slice(1),
  email: `${id}@k.co`,
  role,
  kind: 'human',
  image: `/api/avatars/${id}`,
  createdAt: new Date(at.getTime() + minute * 60_000),
})

/** Shown: Olga (owner) and Ari (admin). Hana and Mo are hidden from everyone but themselves; Mo and the co-worker report to Hana. */
async function setup(on: boolean) {
  const store = memoryCoworkerStore([human('olga', 'owner', 0), human('hana', 'member', 1), human('mo', 'member', 2), human('ari', 'admin', 3)])
  await store.insertCoworker({
    user: { id: 'cw1', name: 'Marketing', email: 'marketing.cw1@coworker.invalid', image: null, avatarSha256: null, createdAt: new Date(at.getTime() + 600_000) },
    profile: {
      userId: 'cw1',
      slug: 'marketing',
      lens: 'Lens',
      modelId: 'qwen/qwen3.8-flash',
      enabled: true,
      dailyCapUsd: 5,
      templateId: null,
      createdBy: 'olga',
      createdAt: at,
      updatedAt: at,
      removedAt: null,
      removedBy: null,
    },
    position: { userId: 'cw1', title: 'Marketing', reportsToUserId: 'hana', reportsToUserIds: ['hana', 'olga'], accountabilities: ['Posts'], updatedAt: at, updatedBy: 'olga' },
  })
  await store.upsertPosition({ userId: 'mo', title: 'Dev', reportsToUserId: 'hana', reportsToUserIds: ['hana'], accountabilities: [], updatedAt: at, updatedBy: 'olga' })
  const people = [...store.users.values()].map((u) => ({ id: u.id, kind: u.kind }))
  const privacy = privacyDouble({ on, shownUserIds: ['olga', 'ari'] }, people)
  const actorOf = (ctx: ToolContext): Promise<CoworkerActor> =>
    Promise.resolve({ id: ctx.principal.id, role: ctx.principal.id === 'ari' ? 'admin' : 'member', kind: 'person' })
  const tools = createCoworkersTools({ deps: async () => ({ store, now: () => at }), actor: actorOf, aiSource: async () => 'byok', privacy })
  const tool = (name: string): ToolDescriptor => {
    const t = tools.find((x) => x.name === name)
    if (!t) throw new Error(`no tool ${name}`)
    return t
  }
  const as = (id: string): ToolContext => ({ principal: { id, kind: 'human', roles: ['member'] }, requestId: 'r1' })
  return { store, tool, as, privacy }
}

describe('org.chart under privacy mode', () => {
  it('off: everyone, with who they report to and the people a co-worker answers to (unchanged)', async () => {
    const { tool, as } = await setup(false)
    const { people } = (await tool('org.chart').handler(as('mo'), {})) as { people: OrgChartEntry[] }
    expect(people.map((p) => p.id)).toEqual(['olga', 'hana', 'mo', 'ari', 'cw1'])
    expect(people.find((p) => p.id === 'mo')!.reportsToUserIds).toEqual(['hana'])
    expect(people.find((p) => p.id === 'cw1')!.accountableHumans.map((h) => h.name)).toEqual(['Hana', 'Olga'])
  })

  it('on: a hidden person is left out, nobody reports to them, a co-worker answering to them reads "Hidden person"', async () => {
    const { tool, as } = await setup(true)
    // Mo reads it: Hana is hidden from Mo (not on the shown list); Mo is never hidden from themself.
    const { people } = (await tool('org.chart').handler(as('mo'), {})) as { people: OrgChartEntry[] }
    expect(people.map((p) => p.id)).toEqual(['olga', 'mo', 'ari', 'cw1'])
    const mo = people.find((p) => p.id === 'mo')!
    expect(mo.reportsToUserIds).toEqual([])
    expect(mo.reportsToUserId).toBeNull()
    const cw = people.find((p) => p.id === 'cw1')!
    expect(cw.reportsToUserIds).toEqual(['olga'])
    expect(cw.reportsToUserId).toBe('olga')
    expect(cw.accountableHumans).toEqual([
      { id: 'hana', name: HIDDEN, reason: 'chain' },
      { id: 'olga', name: 'Olga', reason: 'chain' },
    ])
    expect(cw.accountableHuman).toEqual({ id: 'hana', name: HIDDEN, reason: 'chain' })
    expect(JSON.stringify(people)).not.toContain('Hana')
  })

  it('on: the viewer is never hidden from themself; co-workers are never hidden', async () => {
    const { tool, as } = await setup(true)
    const { people } = (await tool('org.chart').handler(as('hana'), {})) as { people: OrgChartEntry[] }
    expect(people.map((p) => p.id)).toEqual(['olga', 'hana', 'ari', 'cw1'])
    expect(people.find((p) => p.id === 'cw1')!.accountableHumans.map((h) => h.name)).toEqual(['Hana', 'Olga'])
  })

  it('on: the stored chart is untouched', async () => {
    const { store, tool, as } = await setup(true)
    await tool('org.chart').handler(as('mo'), {})
    expect(store.positions.get('mo')!.reportsToUserIds).toEqual(['hana'])
    expect(store.positions.get('cw1')!.reportsToUserIds).toEqual(['hana', 'olga'])
  })
})

describe('co-worker views under privacy mode', () => {
  it('off: coworkers.list and coworkers.get name the people it answers to', async () => {
    const { tool, as } = await setup(false)
    const { coworkers } = (await tool('coworkers.list').handler(as('mo'), {})) as { coworkers: CoworkerView[] }
    expect(coworkers[0]!.accountableHumans.map((h) => h.name)).toEqual(['Hana', 'Olga'])
    const one = (await tool('coworkers.get').handler(as('mo'), { user_id: 'cw1' })) as CoworkerView
    expect(one.accountableHuman!.name).toBe('Hana')
    expect(one.email).toBe('marketing.cw1@coworker.invalid')
  })

  it('on: a hidden accountable human reads "Hidden person"; its reports-to ids stay so saving the card keeps them', async () => {
    const { tool, as } = await setup(true)
    const { coworkers } = (await tool('coworkers.list').handler(as('mo'), {})) as { coworkers: CoworkerView[] }
    expect(coworkers[0]!.accountableHumans.map((h) => h.name)).toEqual([HIDDEN, 'Olga'])
    const one = (await tool('coworkers.get').handler(as('mo'), { user_id: 'cw1' })) as CoworkerView
    expect(one.accountableHuman).toEqual({ id: 'hana', name: HIDDEN, reason: 'chain' })
    expect(one.reportsToUserIds).toEqual(['hana', 'olga'])
    expect(one.name).toBe('Marketing')
  })

  it('on: a write answers with the masked view too (coworkers.disable)', async () => {
    const { tool, as } = await setup(true)
    const out = (await tool('coworkers.disable').handler(as('ari'), { user_id: 'cw1' })) as CoworkerView
    expect(out.enabled).toBe(false)
    expect(out.accountableHumans.map((h) => h.name)).toEqual([HIDDEN, 'Olga'])
  })
})

describe('org.set_position under privacy mode', () => {
  it('on: the answer never points at a hidden manager; the stored seat keeps them', async () => {
    const { store, tool, as } = await setup(true)
    const seat = (await tool('org.set_position').handler(as('mo'), { user_id: 'mo', title: 'Engineer' })) as OrgChartEntry
    expect(seat.title).toBe('Engineer')
    expect(seat.reportsToUserIds).toEqual([])
    expect(seat.reportsToUserId).toBeNull()
    expect(store.positions.get('mo')!.reportsToUserIds).toEqual(['hana'])
  })

  it("on: an admin changing a hidden person's seat sees them as \"Hidden person\", without a picture", async () => {
    const { tool, as } = await setup(true)
    const seat = (await tool('org.set_position').handler(as('ari'), { user_id: 'hana', title: 'Ops' })) as OrgChartEntry
    expect(seat.name).toBe(HIDDEN)
    expect(seat.image).toBeNull()
  })

  it('off: the seat as stored', async () => {
    const { tool, as } = await setup(false)
    const seat = (await tool('org.set_position').handler(as('mo'), { user_id: 'mo', title: 'Engineer' })) as OrgChartEntry
    expect(seat.reportsToUserIds).toEqual(['hana'])
    expect(seat.name).toBe('Mo')
  })
})

describe('privacy helpers', () => {
  it('presentOrgChart and presentCoworkerFor return their input unchanged with the mode off', async () => {
    const { privacy } = await setup(false)
    const rule = await privacy('mo')
    const seat = { id: 'x', name: 'X', image: null, kind: 'human', role: 'member', title: null, accountabilities: [], reportsToUserId: 'hana', reportsToUserIds: ['hana'], accountableHuman: null, accountableHumans: [], enabled: null } satisfies OrgChartEntry
    expect(presentOrgChart(rule, [seat])).toEqual([seat])
    const view = { accountableHuman: { id: 'hana', name: 'Hana', reason: 'chain' }, accountableHumans: [] } as unknown as CoworkerView
    expect(presentCoworkerFor(rule, view)).toBe(view)
  })

  it('personLabel (a DM rhythm target): off name else address as before; on "Hidden person" and never an address', async () => {
    const off = await (await setup(false)).privacy('mo')
    const on = await (await setup(true)).privacy('mo')
    expect(personLabel(off, { id: 'hana', name: '', email: 'hana@k.co' })).toBe('hana@k.co')
    expect(personLabel(off, { id: 'hana', name: 'Hana', email: 'hana@k.co' })).toBe('Hana')
    expect(personLabel(on, { id: 'hana', name: 'Hana', email: 'hana@k.co' })).toBe(HIDDEN)
    expect(personLabel(on, { id: 'olga', name: '', email: 'olga@k.co' })).toBe('Unnamed person')
  })
})
