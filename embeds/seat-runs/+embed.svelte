<script lang="ts">
  import type { SeatRunsData } from './+embed.server'
  import NoticedMatters from '../../ui/noticed-matters.svelte'
  import OpenJobs from '../../ui/open-jobs.svelte'
  import RunLog from '../../ui/run-log.svelte'
  import WouldPickUp from '../../ui/would-pick-up.svelte'

  /**
   * An AI co-worker's open jobs, its run log (C6), what it noticed by itself (for its person, owner and
   * admins) and, for owner and admins, which events it notices (C7), on its seat's profile in the core. The forms post to this embed's own actions.
   */
  let { data, form }: { data: SeatRunsData; form?: unknown } = $props()
</script>

<div class="space-y-6">
  <OpenJobs coworkerId={data.coworkerId} jobs={data.jobs} mayStop={data.mayStop} form={form ?? null} />
  <RunLog runs={data.runs} />
  {#if data.matters}
    <NoticedMatters coworkerId={data.coworkerId} matters={data.matters} form={form ?? null} />
  {/if}
  {#if data.wouldPickUp}
    <WouldPickUp coworkerId={data.coworkerId} {...data.wouldPickUp} form={form ?? null} />
  {/if}
</div>
