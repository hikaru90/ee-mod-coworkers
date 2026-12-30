<script lang="ts">
  import type { load, actions } from './+page.server'
  import Plus from '@lucide/svelte/icons/plus'
  import X from '@lucide/svelte/icons/x'
  import {
    ActionFeedback,
    Button,
    CompanyHeader,
    Dialog,
    docTitle,
    feedbackFor,
    OrgDiagram,
    page,
    PageFrame,
    PillTabs,
    type PageProps,
  } from 'eigen-sdk/official/ui'
  import { m } from '../../m'
  import CoworkerCard from '../../ui/coworker-card.svelte'
  import CoworkerCreateForm from '../../ui/coworker-create-form.svelte'
  import Procedures from '../../ui/procedures.svelte'
  import { onMount, tick } from 'svelte'

  /**
   * The AI Co-workers page (`/coworkers`): visual organization diagram
   * for everyone, plus management list and "+ New co-worker" modal for owners
   * and admins. A Company section (Contribute d432ec2c): it wears the Company header,
   * "AI Co-workers" the current tab; no sidebar entry of its own.
   */
  let { data, form }: PageProps<typeof load, typeof actions> = $props()

  // svelte-ignore state_referenced_locally -- a link that opens a procedure starts on its tab; after that the tabs decide
  let activeTab = $state<'org' | 'manage' | 'procedures'>(data.openProcedure ? 'procedures' : 'org')
  let createOpen = $state(false)

  /**
   * A link to one co-worker (`/coworkers#coworker-<id>`: its profile's "Manage" link, the
   * profile panel) opens the list where its card is, and scrolls to that card.
   */
  async function showLinkedCoworker(): Promise<void> {
    const hash = window.location.hash
    if (!data.me.canManage || !hash.startsWith('#coworker-')) return
    activeTab = 'manage'
    await tick()
    document.getElementById(decodeURIComponent(hash.slice(1)))?.scrollIntoView({ block: 'center' })
  }

  onMount(() => {
    void showLinkedCoworker()
    const onHash = () => void showLinkedCoworker()
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  })

  const createFeedback = $derived(feedbackFor(form, 'create'))
</script>

<svelte:head>
  <title>{docTitle(m.coworkers_nav_title())}</title>
</svelte:head>

<PageFrame testid="coworkers-page">
  <div class="space-y-6">
    <CompanyHeader
      capabilities={page.data.shell?.capabilities ?? null}
      current="coworkers"
      description={data.me.canManage ? m.org_page_intro_admin() : m.org_page_intro_member()}
    >
      {#snippet actions()}
        {#if data.me.canManage}
          <Button
            type="button"
            onclick={() => (createOpen = true)}
            data-testid="coworkers-add-button"
          >
            <Plus class="size-4" aria-hidden="true" />
            {m.coworkers_new_button()}
          </Button>
        {/if}
      {/snippet}
    </CompanyHeader>

    {#if data.me.canManage}
      <PillTabs
        role="group"
        label={m.coworkers_nav_title()}
        current={activeTab}
        tabTestId={(t) => `coworkers-tab-${t}`}
        onselect={(t) => (activeTab = t)}
        tabs={[
          { id: 'org' as const, label: m.coworkers_tab_org_diagram() },
          { id: 'manage' as const, label: m.coworkers_tab_coworkers() },
          { id: 'procedures' as const, label: m.coworkers_tab_procedures() },
        ]}
      />
    {/if}

    {#if !createOpen && createFeedback?.kind === 'done'}
      <ActionFeedback
        feedback={createFeedback}
        done={m.coworkers_created()}
        testid="coworker-create-page-feedback"
      />
    {/if}

    {#if data.me.canManage && activeTab === 'manage'}
      <section aria-label={m.coworkers_list_heading()} data-testid="coworkers-list">
        {#if data.coworkers.length === 0}
          <p class="text-sm text-muted-foreground" data-testid="coworkers-empty">
            {m.coworkers_empty_modal()}
          </p>
        {:else}
          <ul class="space-y-2">
            {#each data.coworkers as c (c.id)}
              <CoworkerCard
                coworker={c}
                models={data.models}
                seats={data.seats}
                {form}
                rhythms={data.rhythms[c.id] ?? { rhythms: [], targets: [] }}
                timeZone={data.timeZone ?? 'UTC'}
              />
            {/each}
          </ul>
        {/if}
      </section>
    {:else if data.me.canManage && activeTab === 'procedures'}
      <Procedures procedures={data.procedures} open={data.openProcedure} {form} />
    {:else}
      <OrgDiagram people={data.people} me={data.me} {form} />
    {/if}
  </div>
</PageFrame>

{#if data.me.canManage}
  <Dialog.Root bind:open={createOpen}>
    <Dialog.Content
      class="max-h-[90dvh] max-w-2xl overflow-y-auto"
      data-testid="coworkers-create-dialog"
    >
      <Dialog.Header class="flex flex-row items-start justify-between gap-4">
        <div class="space-y-1">
          <Dialog.Title>{m.coworkers_new_heading()}</Dialog.Title>
          <Dialog.Description>{m.coworkers_page_intro()}</Dialog.Description>
        </div>
        <Dialog.Close
          class="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          aria-label={m.coworkers_cancel()}
        >
          <X class="size-4" aria-hidden="true" />
        </Dialog.Close>
      </Dialog.Header>
      <CoworkerCreateForm
        templates={data.templates}
        models={data.models}
        seats={data.seats}
        feedback={createFeedback}
        oncreated={() => (createOpen = false)}
      />
    </Dialog.Content>
  </Dialog.Root>
{/if}
