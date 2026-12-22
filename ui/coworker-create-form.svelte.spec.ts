import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { render } from 'vitest-browser-svelte'
import { page, userEvent } from 'vitest/browser'
import CoworkerCreateForm from './coworker-create-form.svelte'

/**
 * Create from a template (plan/phase-ai-coworkers.md C5): picking a template
 * prefills name, title, accountabilities, lens, model and daily cap (each
 * editable); the model combo box lists the chat models on offer and takes any typed name;
 * the form posts the tool's fields to ?/create.
 */

const templates = [
  {
    id: 'marketing-manager',
    title: 'Marketing Manager',
    accountabilities: ['Pipeline from content', 'Launch plans'],
    lens: 'You care about reach.',
    suggestedModelId: 'mistralai/mistral-large-4-0',
    suggestedDailyCapUsd: 2,
  },
  {
    id: 'designer',
    title: 'Designer',
    accountabilities: ['Look and feel'],
    lens: 'Taste first.',
    suggestedModelId: 'qwen/qwen3.8-flash',
    suggestedDailyCapUsd: 1,
  },
]
const models = [
  { id: '~deepseek/deepseek-flash-latest', family: 'DeepSeek', name: 'deepseek-flash-latest', note: 'The default.', recommended: true },
  { id: 'mistralai/mistral-large-4-0', family: 'Mistral', name: 'mistral-large-4-0', note: 'Careful tool use.', recommended: false },
  { id: 'qwen/qwen3.8-flash', family: 'Qwen', name: 'qwen3.8-flash', note: 'The cheap seat.', recommended: false },
]
const seats = [
  { id: 'olga', name: 'Olga Owner', kind: 'human' as const },
  { id: 'mara', name: 'Mara', kind: 'coworker' as const },
]

type Submitted = { action: string; fields: Record<string, string | string[]> }
let submitted: Submitted[] = []
function catchSubmits(event: SubmitEvent) {
  event.preventDefault()
  const form = event.target as HTMLFormElement
  const fd = new FormData(form, event.submitter)
  const fields: Record<string, string | string[]> = {}
  for (const k of new Set(fd.keys())) {
    const all = fd.getAll(k).map(String)
    fields[k] = k === 'reports_to_user_ids' ? all : all.length > 1 ? all : all[0]!
  }
  submitted.push({ action: form.getAttribute('action') ?? '', fields })
}
beforeEach(() => {
  submitted = []
  document.addEventListener('submit', catchSubmits, true)
})
afterEach(() => document.removeEventListener('submit', catchSubmits, true))

const postedModel = () => document.querySelector<HTMLInputElement>('input[name="model_id"]')!.value
const value = (testid: string) => (page.getByTestId(testid).element() as HTMLInputElement).value

describe('coworker-create-form.svelte', () => {
  it('a template fills the role card, and the model combo box searches the list and takes a typed name', async () => {
    render(CoworkerCreateForm, { templates, models, seats })
    await page.getByRole('radio', { name: /Marketing Manager/ }).click()
    expect(value('new-coworker-name')).toBe('Marketing Manager')
    expect(value('new-coworker-title')).toBe('Marketing Manager')
    expect(value('new-coworker-accountabilities')).toBe('Pipeline from content\nLaunch plans')
    expect(value('new-coworker-lens')).toBe('You care about reach.')
    expect(postedModel()).toBe('mistralai/mistral-large-4-0')
    expect(value('new-coworker-cap')).toBe('2')
    await expect.element(page.getByTestId('new-coworker-model-note')).toHaveTextContent('Careful tool use.')
    await page.getByTestId('new-coworker-model').click()
    await expect.element(page.getByRole('option', { name: '~deepseek/deepseek-flash-latest (recommended)' })).toBeInTheDocument()
    await page.getByPlaceholder('Search or type a name').fill('my/own-model')
    await page.getByTestId('new-coworker-model-typed').click()
    expect(postedModel()).toBe('my/own-model')
  })

  it('switching template replaces the card but keeps who it reports to and the picked avatar', async () => {
    render(CoworkerCreateForm, { templates, models, seats })
    await page.getByRole('radio', { name: /Marketing Manager/ }).click()
    await page.getByTestId('new-coworker-manager').getByRole('checkbox', { name: 'Olga Owner' }).click()
    await page.getByTestId('new-coworker-avatar-preset-prism').click()
    await page.getByRole('radio', { name: /Designer/ }).click()
    expect(value('new-coworker-title')).toBe('Designer')
    expect(postedModel()).toBe('qwen/qwen3.8-flash')
    await expect.element(page.getByTestId('new-coworker-manager').getByRole('checkbox', { name: 'Olga Owner' })).toBeChecked()
    await expect.element(page.getByTestId('new-coworker-avatar-preset-prism')).toHaveAttribute('aria-pressed', 'true')
  })

  it('posts the edited card, multi-manager checkboxes, and avatar preset with the template to ?/create', async () => {
    render(CoworkerCreateForm, { templates, models, seats })
    await page.getByRole('radio', { name: /Designer/ }).click()
    await userEvent.fill(page.getByLabelText('Name', { exact: true }), 'Dana')
    await page.getByTestId('new-coworker-model').click()
    await page.getByRole('option', { name: 'mistralai/mistral-large-4-0' }).click()
    await page.getByTestId('new-coworker-manager').getByRole('checkbox', { name: 'Olga Owner' }).click()
    await page.getByTestId('new-coworker-manager').getByRole('checkbox', { name: 'Mara (AI)' }).click()
    await page.getByTestId('new-coworker-avatar-preset-orbit').click()
    await page.getByTestId('coworker-create').click()
    expect(submitted).toEqual([
      {
        action: '?/create',
        fields: {
          template_id: 'designer',
          name: 'Dana',
          title: 'Designer',
          accountabilities: 'Look and feel',
          lens: 'Taste first.',
          model_id: 'mistralai/mistral-large-4-0',
          reports_to_sent: '1',
          reports_to_user_ids: ['olga', 'mara'],
          daily_cap_usd: '1',
          avatar_sent: '1',
          avatar_preset: 'orbit',
          avatar_sha256: '',
        },
      },
    ])
  })

  it('blank is the start: nothing prefilled and the browser asks for the required fields', async () => {
    render(CoworkerCreateForm, { templates, models, seats })
    await expect.element(page.getByTestId('coworker-template-blank')).toBeChecked()
    expect(value('new-coworker-title')).toBe('')
    await page.getByTestId('coworker-create').click()
    expect(submitted).toEqual([])
  })

  it('says when the creation waits for approval', async () => {
    render(CoworkerCreateForm, { templates, models, seats, feedback: { kind: 'waiting' } })
    await expect.element(page.getByTestId('coworker-create-feedback')).toHaveTextContent('Waiting for approval')
  })
})
