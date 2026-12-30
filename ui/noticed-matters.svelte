<script lang="ts" module>
  import type { CoworkerEventKind } from '../published/ports'

  /** A matter as coworkers.matters_list gives it. */
  export type MatterItem = {
    id: string
    kind: CoworkerEventKind
    status: 'open' | 'closed'
    createdAt: string
    toldAt: string | null
    told: string | null
    waiting: boolean
    mayClose: boolean
  }
</script>

<script lang="ts">
  import { ActionFeedback, Button, enhance, feedbackFor, Heading } from 'eigen-sdk/official/ui'
  import { m } from '../m'
  import { eventKindLabel } from './pickup-format'

  /**
   * What an AI co-worker noticed by itself (coworkers.matters_list), for the person it answers to and
   * for owner and admins: whether its person was told, what (only for the person who was), and "Not
   * useful", after which it says nothing about that matter any more (coworkers.matter_close).
   */
  let { coworkerId, matters, form = null }: { coworkerId: string; matters: MatterItem[]; form?: unknown } = $props()

  const feedback = $derived(feedbackFor(form, 'matterClose', coworkerId))
  const timeFormat = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

  const stateLabel = (it: MatterItem): string =>
    it.status === 'closed'
      ? m.coworkers_matter_closed()
      : it.waiting
        ? m.coworkers_matter_waiting()
        : it.toldAt
          ? m.coworkers_matter_told({ at: timeFormat.format(new Date(it.toldAt)) })
          : m.coworkers_matter_silent()
</script>

<section class="rounded-lg border border-border bg-card p-4" aria-labelledby="noticed-matters" data-testid="noticed-matters">
  <Heading level={3} id="noticed-matters">{m.coworkers_matters_heading()}</Heading>
  <p class="mt-0.5 text-xs text-muted-foreground">{m.coworkers_matters_intro()}</p>
  {#if matters.length === 0}
    <p class="mt-3 text-sm text-muted-foreground" data-testid="matters-empty">{m.coworkers_matters_empty()}</p>
  {:else}
    <ul class="mt-3 divide-y divide-border text-sm">
      {#each matters as it (it.id)}
        <li class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2" data-testid="matter" data-status={it.status}>
          <div class="min-w-0 flex-1 basis-60 space-y-0.5">
            <p class="font-medium break-words">{eventKindLabel(it.kind)}</p>
            {#if it.told}<p class="whitespace-pre-line break-words" data-testid="matter-told">{it.told}</p>{/if}
            <p class="text-muted-foreground" data-testid="matter-state">{stateLabel(it)}</p>
          </div>
          {#if it.mayClose}
            <form method="post" action="?/matterClose" use:enhance>
              <input type="hidden" name="user_id" value={coworkerId} />
              <input type="hidden" name="matter_id" value={it.id} />
              <Button type="submit" variant="outline" data-testid="matter-close">{m.coworkers_matter_close()}</Button>
            </form>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}
  <ActionFeedback {feedback} done={m.coworkers_matter_close_done()} testid="matter-feedback" />
</section>
