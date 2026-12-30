import { describe, expect, it } from 'vitest'
import { render } from 'vitest-browser-svelte'
import { page } from 'vitest/browser'
import Procedures, { type OpenProcedure, type ProcedureItem } from './procedures.svelte'

/** The co-workers' procedures for admins: the list, one opened with its text and earlier versions. */

const item: ProcedureItem = { id: 'p1', name: 'Prepare an offer', whenToUse: 'A customer asks for a price.', enabled: true, version: 2, by: 'person', updatedAt: '2026-12-30T09:00:00.000Z' }
const text = { name: item.name, whenToUse: item.whenToUse, steps: '1. Read the record', pitfalls: '', howToCheck: 'The draft is there.' }
const open: OpenProcedure = {
  procedure: { ...item, ...text },
  versions: [
    { ...text, version: 2, by: 'person', at: item.updatedAt },
    { ...text, steps: '1. Ask first', version: 1, by: 'coworker', at: '2026-12-29T09:00:00.000Z' },
  ],
}

describe('Procedures', () => {
  it('lists them; one that is off says so and can be switched on', async () => {
    render(Procedures, { procedures: [item, { ...item, id: 'p2', enabled: false, by: 'coworker', version: 1 }] })
    const rows = page.getByTestId('procedure')
    await expect.element(rows.nth(0).getByTestId('procedure-written')).toHaveTextContent(/Version 2, by a person/)
    await expect.element(rows.nth(0).getByTestId('procedure-toggle')).toHaveTextContent('Switch off')
    await expect.element(rows.nth(1)).toHaveTextContent(/Off/)
    await expect.element(rows.nth(1).getByTestId('procedure-written')).toHaveTextContent(/Version 1, by a co-worker/)
    await expect.element(page.getByTestId('procedure-form')).not.toBeInTheDocument()
  })

  it('opened: its text to edit, and only the earlier versions to restore', async () => {
    render(Procedures, { procedures: [item], open })
    await expect.element(page.getByLabelText('Steps')).toHaveValue('1. Read the record')
    await expect.element(page.getByTestId('procedure-version')).toHaveAttribute('data-version', '1')
    await expect.element(page.getByTestId('procedure-restore')).toBeInTheDocument()
  })

  it('none yet', async () => {
    render(Procedures, { procedures: [] })
    await expect.element(page.getByTestId('procedures-empty')).toBeInTheDocument()
  })
})
