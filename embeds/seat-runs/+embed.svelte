<script lang="ts">
  import type { SeatRunsData } from './+embed.server'
  import OpenJobs from '../../ui/open-jobs.svelte'
  import RunLog from '../../ui/run-log.svelte'
  import WouldPickUp from '../../ui/would-pick-up.svelte'

  /**
   * An AI co-worker's open jobs, its run log (C6) and, for owner and admins, "Would pick up" (C7), on its seat's
   * profile in the core. The forms post to this embed's own actions.
   */
  let { data, form }: { data: SeatRunsData; form?: unknown } = $props()
</script>

<div class="space-y-6">
  <OpenJobs coworkerId={data.coworkerId} jobs={data.jobs} mayStop={data.mayStop} form={form ?? null} />
  <RunLog runs={data.runs} />
  {#if data.wouldPickUp}
    <WouldPickUp coworkerId={data.coworkerId} {...data.wouldPickUp} form={form ?? null} />
  {/if}
</div>
