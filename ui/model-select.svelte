<script lang="ts">
  import type { ChatModelOption } from '../published/model-family'
  import { NativeSelect } from 'eigen-sdk/official/ui'
  import { m } from '../m'

  /**
   * The model picker (plan/phase-ai-coworkers.md §5): the chat models on offer,
   * each named with its family where its id names one, and the line on the chosen one below.
   */
  let {
    id,
    models,
    value = $bindable(''),
    name = 'model_id',
    testid = 'coworker-model',
  }: { id: string; models: ChatModelOption[]; value?: string; name?: string; testid?: string } = $props()

  const chosen = $derived(models.find((o) => o.id === value) ?? null)
</script>

<NativeSelect
  {id}
  {name}
  bind:value
  required
  containerClass="w-full"
  aria-describedby="{id}-note"
  data-testid={testid}
>
  {#if !chosen}<option value="" disabled>{m.coworkers_pick_model()}</option>{/if}
  {#each models as o (o.id)}
    <option value={o.id}>{o.family ? `${o.family} · ` : ''}{o.name}{o.recommended ? ` (${m.coworkers_model_recommended()})` : ''}</option>
  {/each}
</NativeSelect>
<p id="{id}-note" class="text-xs text-muted-foreground" data-testid="{testid}-note">{chosen?.note ?? ''}</p>
