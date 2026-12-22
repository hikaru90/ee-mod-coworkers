<script lang="ts">
  import type { ActionFeedbackView as Feedback } from 'eigen-sdk/official/ui'
  import type { ChatModelOption } from '../published/model-family'
  import type { SubmitFunction } from '@sveltejs/kit'
  import { enhance } from 'eigen-sdk/official/ui'
  import { Button, RadioGroup } from 'eigen-sdk/official/ui'
  import { m } from '../m'
  import { ActionFeedback } from 'eigen-sdk/official/ui'
  import { draftFromTemplate, emptyDraft, type CardDraft, type TemplateLike } from './card-draft'
  import CoworkerFields from './coworker-fields.svelte'

  /**
   * Create an AI co-worker (coworkers.create, plan/phase-ai-coworkers.md C5):
   * pick a template — its title, accountabilities, lens, suggested model and
   * daily cap fill the form, each editable — or start blank. The tool always
   * asks for approval; the admin's click is that approval.
   */
  let {
    templates,
    models,
    seats,
    feedback = null,
    oncreated,
  }: {
    templates: TemplateLike[]
    models: ChatModelOption[]
    seats: { id: string; name: string; kind: 'human' | 'coworker' }[]
    feedback?: Feedback | null
    oncreated?: () => void
  } = $props()

  /** '' = blank (no template); the radio group names it BLANK (arrow keys don't choose from an empty value). */
  const BLANK = 'blank'
  let templateId = $state('')
  let card = $state<CardDraft>(emptyDraft())

  function pickTemplate(id: string) {
    templateId = id
    const t = templates.find((x) => x.id === id)
    const keep = { reportsTo: card.reportsTo, avatarPreset: card.avatarPreset, avatarSha256: card.avatarSha256 }
    card = t ? draftFromTemplate(t, keep) : { ...emptyDraft(), ...keep }
    // A suggested model the company's provider does not have is left open to choose.
    if (!models.some((o) => o.id === card.modelId)) card.modelId = ''
  }

  /** A created co-worker clears the form (the list above shows it); a refusal keeps what was typed. */
  const clearWhenCreated: SubmitFunction = () => async ({ result, update }) => {
    await update({ reset: false })
    if (result.type === 'success' && result.data?.ok === true) {
      templateId = ''
      card = emptyDraft()
      oncreated?.()
    }
  }
</script>

<form method="post" action="?/create" use:enhance={clearWhenCreated} class="space-y-5" data-testid="coworker-create-form">
  <fieldset class="space-y-2">
    <legend class="text-sm font-medium">{m.coworkers_template_legend()}</legend>
    <input type="hidden" name="template_id" value={templateId} />
    <RadioGroup.Root
      value={templateId || BLANK}
      onValueChange={(v) => pickTemplate(v === BLANK ? '' : v)}
      class="sm:grid-cols-2"
      aria-label={m.coworkers_template_legend()}
      data-testid="coworker-templates"
    >
      {#each templates as t (t.id)}
        <label
          class={[
            'flex cursor-pointer gap-2 rounded-lg border p-3 text-sm focus-within:ring-2 focus-within:ring-ring',
            templateId === t.id ? 'border-primary bg-primary/5' : 'border-border bg-card hover:bg-foreground/[0.03]',
          ]}
        >
          <RadioGroup.Item
            value={t.id}
            class="mt-0.5"
            data-testid="coworker-template"
          />
          <span class="min-w-0">
            <span class="block font-medium">{t.title}</span>
            <span class="block text-xs text-muted-foreground">{t.accountabilities[0] ?? ''}</span>
          </span>
        </label>
      {/each}
      <label
        class={[
          'flex cursor-pointer gap-2 rounded-lg border p-3 text-sm focus-within:ring-2 focus-within:ring-ring',
          templateId === '' ? 'border-primary bg-primary/5' : 'border-border bg-card hover:bg-foreground/[0.03]',
        ]}
      >
        <RadioGroup.Item
          value={BLANK}
          class="mt-0.5"
          data-testid="coworker-template-blank"
        />
        <span class="min-w-0">
          <span class="block font-medium">{m.coworkers_template_blank()}</span>
          <span class="block text-xs text-muted-foreground">{m.coworkers_template_blank_hint()}</span>
        </span>
      </label>
    </RadioGroup.Root>
  </fieldset>

  <CoworkerFields idPrefix="new-coworker" bind:card {models} {seats} />

  <div class="flex flex-wrap items-center gap-3">
    <Button type="submit" data-testid="coworker-create">{m.coworkers_create()}</Button>
    <p class="text-xs text-muted-foreground">{m.coworkers_create_hint()}</p>
  </div>
  <ActionFeedback {feedback} done={m.coworkers_created()} testid="coworker-create-feedback" />
</form>
