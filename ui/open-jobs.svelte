<script lang="ts" module>
  /** A waiting job as coworkers.jobs_list gives it. */
  export type JobItem = {
    jobId: string
    threadUrl: string | null
    taskUrl: string | null
    hidden: boolean
    waits: { kind: 'approval' | 'reply' | 'mail_answer' | 'sign_in' | 'date'; tool: string | null; note: string | null; since: string; until: string }[]
  }
</script>

<script lang="ts">
  import { ActionFeedback, Button, enhance, feedbackFor, Heading } from 'eigen-sdk/official/ui'
  import { m } from '../m'

  /**
   * A co-worker's open jobs on its profile (coworkers.jobs_list): what each waits for, until when, its
   * note to itself and a link to the thread or task; owner and admins stop one (coworkers.job_stop, a
   * second click names it). A job somewhere the reader may not look says so instead.
   */
  let { coworkerId, jobs, mayStop, form = null }: { coworkerId: string; jobs: JobItem[]; mayStop: boolean; form?: unknown } = $props()

  let confirming = $state<string | null>(null)
  const feedback = $derived(feedbackFor(form, 'jobStop', coworkerId))
  const timeFormat = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

  function waitLabel(w: JobItem['waits'][number]): string {
    switch (w.kind) {
      case 'approval':
        return w.tool ? m.coworkers_job_wait_approval({ tool: w.tool }) : m.coworkers_job_wait_approval_hidden()
      case 'reply':
        return m.coworkers_job_wait_reply()
      case 'mail_answer':
        return m.coworkers_job_wait_mail_answer()
      case 'sign_in':
        return m.coworkers_job_wait_sign_in()
      case 'date':
        return m.coworkers_job_wait_date()
    }
  }
</script>

<section class="rounded-lg border border-border bg-card p-4" aria-labelledby="open-jobs" data-testid="open-jobs">
  <Heading level={3} id="open-jobs">{m.coworkers_jobs_heading()}</Heading>
  <p class="mt-0.5 text-xs text-muted-foreground">{m.coworkers_jobs_intro()}</p>
  {#if jobs.length === 0}
    <p class="mt-3 text-sm text-muted-foreground" data-testid="open-jobs-empty">{m.coworkers_jobs_empty()}</p>
  {:else}
    <ul class="mt-3 divide-y divide-border text-sm">
      {#each jobs as job (job.jobId)}
        <li class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2" data-testid="open-job" data-id={job.jobId}>
          <div class="min-w-0 flex-1 basis-60 space-y-1.5">
            {#each job.waits as w, i (i)}
              <div class="space-y-0.5" data-testid="open-job-wait" data-kind={w.kind}>
                <p class="font-medium break-words">{waitLabel(w)}</p>
                {#if w.note}<p class="whitespace-pre-line break-words">{w.note}</p>{/if}
                <p class="text-muted-foreground">
                  <time datetime={w.until}>{m.coworkers_job_until({ at: timeFormat.format(new Date(w.until)) })}</time>
                </p>
              </div>
            {/each}
          </div>
          <div class="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-muted-foreground">
            {#if job.threadUrl}
              <!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- a server-built link with its query (coworkers.jobs_list threadUrl) -->
              <a class="text-foreground underline-offset-4 hover:underline" href={job.threadUrl} data-testid="open-job-link">{m.coworkers_run_open_thread()}</a>
            {:else if job.taskUrl}
              <!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- a server-built link with its hash (coworkers.jobs_list taskUrl) -->
              <a class="text-foreground underline-offset-4 hover:underline" href={job.taskUrl} data-testid="open-job-link">{m.coworkers_run_open_task()}</a>
            {:else if job.hidden}
              <span data-testid="open-job-hidden">{m.coworkers_job_hidden()}</span>
            {/if}
            {#if mayStop}
              {#if confirming === job.jobId}
                <form method="post" action="?/jobStop" use:enhance class="flex flex-wrap items-center gap-1.5">
                  <input type="hidden" name="user_id" value={coworkerId} />
                  <input type="hidden" name="job_id" value={job.jobId} />
                  <Button type="submit" variant="destructive" data-testid="open-job-stop-confirm">{m.coworkers_job_stop_confirm()}</Button>
                  <Button type="button" variant="ghost" onclick={() => (confirming = null)}>{m.coworkers_cancel()}</Button>
                </form>
              {:else}
                <Button type="button" variant="outline" data-testid="open-job-stop" onclick={() => (confirming = job.jobId)}>{m.coworkers_job_stop()}</Button>
              {/if}
            {/if}
          </div>
        </li>
      {/each}
    </ul>
  {/if}
  <ActionFeedback {feedback} done={m.coworkers_job_stopped()} testid="open-job-feedback" />
</section>
