import { describe, expect, it } from 'vitest'
import { render } from 'vitest-browser-svelte'
import { page } from 'vitest/browser'
import NoticedMatters, { type MatterItem } from './noticed-matters.svelte'

/** What a co-worker noticed, on its profile: the text only where the tool gave it, and "Not useful" only where it may be used. */

const matter: MatterItem = { id: 'x1', kind: 'shared_mail', status: 'open', createdAt: '2026-12-30T09:00:00.000Z', toldAt: '2026-12-30T09:05:00.000Z', told: 'Kim asks for an offer.', waiting: false, mayClose: true }

describe('NoticedMatters', () => {
  it('told, waiting, silent and closed; the button only on what may be closed', async () => {
    render(NoticedMatters, {
      coworkerId: 'cw1',
      matters: [
        matter,
        { ...matter, id: 'x2', kind: 'crm', toldAt: null, told: null, waiting: true },
        { ...matter, id: 'x3', kind: 'calendar', toldAt: null, told: null },
        { ...matter, id: 'x4', status: 'closed', told: null, mayClose: false },
      ],
    })
    const rows = page.getByTestId('matter')
    await expect.element(rows.nth(0)).toHaveTextContent(/Mail in shared mailboxes it reads.*Kim asks for an offer\..*Told its person on/)
    await expect.element(rows.nth(0).getByTestId('matter-close')).toHaveTextContent('Not useful')
    await expect.element(rows.nth(1).getByTestId('matter-state')).toHaveTextContent('Will be told later')
    await expect.element(rows.nth(2).getByTestId('matter-state')).toHaveTextContent('Nothing to tell')
    await expect.element(rows.nth(3).getByTestId('matter-state')).toHaveTextContent('Closed as not useful')
    await expect.element(rows.nth(3).getByTestId('matter-close')).not.toBeInTheDocument()
  })

  it('nothing yet', async () => {
    render(NoticedMatters, { coworkerId: 'cw1', matters: [] })
    await expect.element(page.getByTestId('matters-empty')).toHaveTextContent('Nothing yet.')
  })
})
