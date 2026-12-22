<script lang="ts">
  import type { ChatModelOption } from '../published/model-family'
  import { ModelPicker } from 'eigen-sdk/official/ui'
  import { m } from '../m'

  /**
   * The model combo box (plan/phase-ai-coworkers.md §5; owner 2026-12-22): search the chat models on
   * offer or type any name the provider knows, with the line on the chosen one below.
   */
  let {
    id,
    models,
    value = $bindable(''),
    name = 'model_id',
  }: { id: string; models: ChatModelOption[]; value?: string; name?: string } = $props()

  const chosen = $derived(models.find((o) => o.id === value) ?? null)
</script>

<ModelPicker
  {id}
  {name}
  required
  options={models.map((o) => o.id)}
  recommended={models.filter((o) => o.recommended).map((o) => o.id)}
  {value}
  placeholder={m.coworkers_pick_model()}
  onpick={(model) => (value = model)}
/>
{#if chosen?.note}<p class="text-xs text-muted-foreground" data-testid="{id}-note">{chosen.note}</p>{/if}
