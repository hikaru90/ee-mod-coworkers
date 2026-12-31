import type { ToolContext } from 'eigen-sdk/official'
import { describe, expect, it } from 'vitest'
import { procedureTools } from './procedure-tools'

/** The old coworkers.procedure_* tools answer in their old shape from the core's skills, as their caller. */
const item = { id: 'l1', name: 'Offer', whenToUse: 'A price', enabled: false, learned: true, coworkersOnly: true, version: 2, writtenBy: 'coworker', updatedAt: 't3' }
const TEXT: Record<string, string> = { now: 'one two', '1': 'old' }

function setup() {
  const calls: unknown[] = []
  const execute = async (tool: string, input: unknown, call: unknown) => {
    const i = input as { from?: number; version?: number }
    if (tool === 'skills.list') return { skills: [item, { ...item, id: 'x', learned: false }] }
    if (tool === 'skills.versions') return { versions: [{ version: 1, name: 'Offers', whenToUse: 'w', writtenBy: 'person', replacedAt: 't2' }] }
    if (tool === 'skills.open') {
      const whole = TEXT[i.version ?? 'now']!
      const end = i.from! + 4
      return { text: whole.slice(i.from, end), next: end < whole.length ? end : null, note: 'n', details: item }
    }
    calls.push([tool, input, call])
    return {}
  }
  return { calls, tools: procedureTools({ execute }, { principal: { id: 'ada' }, requestId: 'r' } as ToolContext) }
}

describe('coworkers.procedure_*', () => {
  it('list and get read the learned skills, a long text whole, with every version', async () => {
    const { tools } = setup()
    expect((await tools.list()).procedures).toEqual([{ id: 'l1', name: 'Offer', whenToUse: 'A price', enabled: true, version: 2, by: 'coworker', updatedAt: 't3' }])
    expect(await tools.get('l1', true)).toMatchObject({
      procedure: { steps: 'one two', pitfalls: '', howToCheck: '' },
      versions: [{ version: 2, by: 'coworker', at: 't2', steps: 'one two' }, { version: 1, by: 'person', at: 't2', name: 'Offers', steps: 'old' }],
    })
  })

  it('update, switch and restore run the skills tools as the caller; what goes below the steps is added', async () => {
    const { tools, calls } = setup()
    await tools.update('l1', { name: 'N' })
    await tools.update('l1', { pitfalls: 'Ask first' })
    await tools.update('l1', { steps: '1. x', pitfalls: '', how_to_check: 'Look' })
    await tools.setEnabled('l1', false)
    await tools.restore('l1', 1)
    const as = { principal: { id: 'ada' }, requestId: 'r' }
    expect(calls).toEqual([
      ['skills.update', { skill_id: 'l1', name: 'N' }, as],
      ['skills.update', { skill_id: 'l1', instructions: 'one two\n\nAsk first' }, as],
      ['skills.update', { skill_id: 'l1', instructions: '1. x\n\nLook' }, as],
      ['skills.set_enabled', { skill_id: 'l1', enabled: false }, as],
      ['skills.restore', { skill_id: 'l1', version: 1 }, as],
    ])
  })
})
