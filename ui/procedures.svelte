<script lang="ts" module>
  /** A procedure as coworkers.procedure_list gives it, and as coworkers.procedure_get opens it. */
  export type ProcedureItem = { id: string; name: string; whenToUse: string; enabled: boolean; version: number; by: 'person' | 'coworker'; updatedAt: string }
  type Text = { name: string; whenToUse: string; steps: string; pitfalls: string; howToCheck: string }
  export type OpenProcedure = { procedure: ProcedureItem & Text; versions: (Text & { version: number; by: 'person' | 'coworker'; at: string })[] }
</script>

<script lang="ts">
  import type { SubmitFunction } from '@sveltejs/kit'
  import { ActionFeedback, Badge, Button, enhance, feedbackFor, Heading, Input, Label, Textarea } from 'eigen-sdk/official/ui'
  import { m } from '../m'

  /**
   * The co-workers' shared procedures, for owner and admins (coworkers.procedure_*): read one, change
   * it, switch it off, and bring back an earlier version. `?procedure=<id>` opens one.
   */
  let { procedures, open = null, form = null }: { procedures: ProcedureItem[]; open?: OpenProcedure | null; form?: unknown } = $props()

  const feedbackOf = (id: string) =>
    feedbackFor(form, 'procedureUpdate', id) ?? feedbackFor(form, 'procedureSetEnabled', id) ?? feedbackFor(form, 'procedureRestore', id)
  const timeFormat = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
  const written = (version: number, by: 'person' | 'coworker', at: string): string => {
    const p = { version, at: timeFormat.format(new Date(at)) }
    return by === 'person' ? m.coworkers_procedure_by_person(p) : m.coworkers_procedure_by_coworker(p)
  }
  /** A refused save keeps what was typed; a saved one shows the new version's text. */
  const keepTyped: SubmitFunction = () => async ({ update }) => update({ reset: false })
</script>

{#snippet body(t: Text)}
  <dl class="space-y-2 text-sm">
    {#each [[m.coworkers_procedure_when(), t.whenToUse], [m.coworkers_procedure_steps(), t.steps], [m.coworkers_procedure_pitfalls(), t.pitfalls], [m.coworkers_procedure_check(), t.howToCheck]] as [label, text] (label)}
      {#if text}
        <div>
          <dt class="font-medium">{label}</dt>
          <dd class="whitespace-pre-line break-words text-muted-foreground">{text}</dd>
        </div>
      {/if}
    {/each}
  </dl>
{/snippet}

<section class="space-y-4" aria-labelledby="procedures" data-testid="procedures">
  <div>
    <Heading level={2} id="procedures">{m.coworkers_procedures_heading()}</Heading>
    <p class="mt-0.5 text-sm text-muted-foreground">{m.coworkers_procedures_intro()}</p>
  </div>

  {#if procedures.length === 0}
    <p class="text-sm text-muted-foreground" data-testid="procedures-empty">{m.coworkers_procedures_empty()}</p>
  {:else}
    <ul class="space-y-2">
      {#each procedures as p (p.id)}
        {@const isOpen = open?.procedure.id === p.id}
        <li class="rounded-lg border border-border bg-card p-4" data-testid="procedure" data-id={p.id} data-enabled={p.enabled}>
          <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <div class="min-w-0 flex-1 basis-60 space-y-0.5">
              <div class="flex flex-wrap items-center gap-2">
                <Heading level={3} class="break-words">{p.name}</Heading>
                {#if !p.enabled}<Badge variant="secondary">{m.coworkers_procedure_off()}</Badge>{/if}
              </div>
              <p class="text-sm break-words text-muted-foreground">{p.whenToUse}</p>
              <p class="text-xs text-muted-foreground" data-testid="procedure-written">{written(p.version, p.by, p.updatedAt)}</p>
            </div>
            <div class="flex flex-wrap items-center gap-2">
              <Button href={isOpen ? '/coworkers' : `/coworkers?procedure=${p.id}`} variant="outline" data-sveltekit-noscroll data-testid="procedure-open"
                >{isOpen ? m.coworkers_procedure_close() : m.coworkers_procedure_open()}<span class="sr-only">: {p.name}</span></Button
              >
              <form method="post" action="?/procedureSetEnabled" use:enhance>
                <input type="hidden" name="procedure_id" value={p.id} />
                <input type="hidden" name="enabled" value={p.enabled ? 'false' : 'true'} />
                <Button type="submit" variant="outline" data-testid="procedure-toggle"
                  >{p.enabled ? m.coworkers_switch_off() : m.coworkers_switch_on()}<span class="sr-only">: {p.name}</span></Button
                >
              </form>
            </div>
          </div>

          {#if isOpen && open}
            {@const o = open.procedure}
            {#key `${o.id}:${o.version}`}
              <form method="post" action="?/procedureUpdate" use:enhance={keepTyped} class="mt-4 space-y-3 border-t border-border pt-4" data-testid="procedure-form">
                <input type="hidden" name="procedure_id" value={o.id} />
                <div class="space-y-1">
                  <Label for="procedure-name">{m.coworkers_procedure_name()}</Label>
                  <Input id="procedure-name" name="name" required maxlength={80} value={o.name} />
                </div>
                <div class="space-y-1">
                  <Label for="procedure-when">{m.coworkers_procedure_when()}</Label>
                  <Input id="procedure-when" name="when_to_use" required maxlength={300} value={o.whenToUse} />
                </div>
                <div class="space-y-1">
                  <Label for="procedure-steps">{m.coworkers_procedure_steps()}</Label>
                  <Textarea id="procedure-steps" name="steps" required rows={8} maxlength={6000} value={o.steps} />
                </div>
                <div class="space-y-1">
                  <Label for="procedure-pitfalls">{m.coworkers_procedure_pitfalls()}</Label>
                  <Textarea id="procedure-pitfalls" name="pitfalls" rows={3} maxlength={3000} value={o.pitfalls} />
                </div>
                <div class="space-y-1">
                  <Label for="procedure-check">{m.coworkers_procedure_check()}</Label>
                  <Textarea id="procedure-check" name="how_to_check" required rows={3} maxlength={2000} value={o.howToCheck} />
                </div>
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <p class="text-xs text-muted-foreground">{m.coworkers_procedure_hint()}</p>
                  <Button type="submit" data-testid="procedure-save">{m.coworkers_procedure_save()}</Button>
                </div>
              </form>
            {/key}
            {#if open.versions.length > 1}
              <div class="mt-4 space-y-2 border-t border-border pt-4">
                <Heading level={3} as="h4">{m.coworkers_procedure_versions()}</Heading>
                <ul class="divide-y divide-border">
                  {#each open.versions.filter((v) => v.version !== o.version) as v (v.version)}
                    <li class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2" data-testid="procedure-version" data-version={v.version}>
                      <details class="min-w-0 flex-1 basis-60 text-sm">
                        <summary class="cursor-pointer break-words">{v.name} · {written(v.version, v.by, v.at)}</summary>
                        <div class="mt-2">{@render body(v)}</div>
                      </details>
                      <form method="post" action="?/procedureRestore" use:enhance>
                        <input type="hidden" name="procedure_id" value={o.id} />
                        <input type="hidden" name="version" value={v.version} />
                        <Button type="submit" variant="outline" data-testid="procedure-restore">{m.coworkers_procedure_restore()}</Button>
                      </form>
                    </li>
                  {/each}
                </ul>
              </div>
            {/if}
          {/if}
          <ActionFeedback feedback={feedbackOf(p.id)} done={m.coworkers_procedure_saved()} testid="procedure-feedback" />
        </li>
      {/each}
    </ul>
  {/if}
</section>
