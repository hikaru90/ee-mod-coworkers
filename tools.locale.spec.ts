import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ToolContext } from 'eigen-sdk/official'
import { bindTestReaderLocale } from 'eigen-sdk/official/test-kernel'
import { memoryCoworkerStore } from './server/memory-store'
import type { CoworkerActor, OrgMember } from './server/service'
import { bindCoworkerTestHost } from './server/test-host'
import { createCoworkersTools } from './tools'

/** A tool refusal is said in the caller's language (coreApi 1.12.0): Mo reads German, Hana English. */

const at = new Date('2026-12-01T09:00:00Z')
const human = (id: string, role: OrgMember['role']): OrgMember => ({ id, name: id, email: `${id}@k.co`, role, kind: 'human', image: null, createdAt: at })

beforeAll(() => {
  bindCoworkerTestHost({ models: { refuseCoworkerChatModel: async () => null } })
  bindTestReaderLocale('en', { people: { mo: 'de' } })
})
afterAll(() => bindTestReaderLocale('en'))

function setup() {
  const store = memoryCoworkerStore([human('olga', 'owner'), human('hana', 'member'), human('mo', 'member')])
  const actor = (ctx: ToolContext): Promise<CoworkerActor> => Promise.resolve({ id: ctx.principal.id, role: 'member', kind: 'person' })
  const tool = createCoworkersTools({ deps: async () => ({ store, now: () => at }), actor, aiSource: async () => 'byok' }).find((t) => t.name === 'org.set_position')!
  const as = (id: string): ToolContext => ({ principal: { id, kind: 'human', roles: ['member'] }, requestId: 'r1' })
  return { tool, as }
}

describe('a refusal in the reader’s language', () => {
  it('a member changing someone else’s seat reads the refusal in their own language', async () => {
    const { tool, as } = setup()
    const input = { user_id: 'olga', title: 'Boss' }
    await expect(tool.handler(as('mo'), input)).rejects.toMatchObject({
      name: 'CoworkerError',
      code: 'forbidden',
      message: 'Du kannst nur deinen eigenen Titel und deine Verantwortlichkeiten ändern.',
    })
    await expect(tool.handler(as('hana'), input)).rejects.toMatchObject({
      code: 'forbidden',
      message: 'You can only change your own title and accountabilities.',
    })
  })
})
