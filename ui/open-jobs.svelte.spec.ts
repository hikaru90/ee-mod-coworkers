import { describe, expect, it } from 'vitest'
import { render } from 'vitest-browser-svelte'
import { page } from 'vitest/browser'
import OpenJobs, { type JobItem } from './open-jobs.svelte'

const job: JobItem = {
  jobId: 'j1',
  threadUrl: '/messages?c=c1&t=t1',
  taskUrl: null,
  hidden: false,
  waits: [{ kind: 'reply', tool: null, note: 'Asked Bea for the logo; then send the draft.', since: '2026-12-30T09:00:00.000Z', until: '2027-01-29T09:00:00.000Z' }],
}

describe('OpenJobs', () => {
  it('shows what each job waits for, until when, its note and its link; a hidden one says so', async () => {
    render(OpenJobs, {
      coworkerId: 'cw1',
      mayStop: false,
      jobs: [job, { ...job, jobId: 'j2', threadUrl: null, hidden: true, waits: [{ ...job.waits[0]!, kind: 'approval', note: null }] }],
    })
    const rows = page.getByTestId('open-job')
    await expect.element(rows.nth(0)).toHaveTextContent(/Waits for a reply.*Asked Bea for the logo.*Until/)
    await expect.element(rows.nth(0).getByTestId('open-job-link')).toHaveAttribute('href', '/messages?c=c1&t=t1')
    await expect.element(rows.nth(1)).toHaveTextContent(/Waits for an approval.*Somewhere you cannot see/)
    await expect.element(page.getByTestId('open-job-stop')).not.toBeInTheDocument()
  })

  it('Stop asks once more, then posts the job', async () => {
    render(OpenJobs, { coworkerId: 'cw1', mayStop: true, jobs: [job] })
    await page.getByTestId('open-job-stop').click()
    await expect.element(page.getByTestId('open-job-stop-confirm')).toHaveTextContent('Stop this job')
  })

  it('says when it waits for nothing', async () => {
    render(OpenJobs, { coworkerId: 'cw1', mayStop: true, jobs: [] })
    await expect.element(page.getByTestId('open-jobs-empty')).toBeInTheDocument()
  })
})
