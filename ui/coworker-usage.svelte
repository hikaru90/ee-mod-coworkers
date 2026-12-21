<script lang="ts">
  import type { AiAmounts } from './profile'
  import { m } from '../m'
  import type { AiBilling } from 'eigen-sdk/official/ui'
  import { formatTokens } from 'eigen-sdk/official/ui'
  import { AI_USAGE_PERIODS, formatShown, periodLabel, PillTabs, shownAmount, type AiUsagePeriod } from 'eigen-sdk/official/ui'

  /**
   * An AI co-worker's AI usage (wish acdb941e): its tokens and what they cost in
   * the period, the same periods as Settings → AI usage. A view of
   * settings.ai_usage_overview (filtered to the co-worker). The period switch
   * is the kit's PillTabs: links (`href`) on a page, or buttons (`onperiod`) inside a panel.
   * No usage in the period reads as zero, not as missing.
   */
  let {
    amounts,
    billing,
    period,
    href,
    onperiod,
    testid = 'coworker-usage',
  }: {
    /** Null: no AI calls in the period. */
    amounts: AiAmounts | null
    billing: AiBilling | null
    period: AiUsagePeriod
    href?: (period: AiUsagePeriod) => string
    onperiod?: (period: AiUsagePeriod) => void
    testid?: string
  } = $props()

  const tokens = $derived(amounts ? amounts.promptTokens + amounts.completionTokens : 0)
  const money = $derived(formatShown(amounts ? shownAmount(amounts, billing) : 0, billing))
</script>

<div class="space-y-1" data-testid={testid} data-sveltekit-noscroll>
  <p class="text-xs text-muted-foreground">
    <span class="font-medium text-foreground">{m.coworkers_usage_title()}</span> · {periodLabel(period, billing)}:
    <span data-testid="{testid}-tokens">{formatTokens(tokens)}</span>
    {m.coworkers_usage_in_out({ input: formatTokens(amounts?.promptTokens ?? 0), output: formatTokens(amounts?.completionTokens ?? 0) })} ·
    <span data-testid="{testid}-cost">{money}</span>
  </p>
  <!-- The caller's href is already resolved; links keep the scroll (data-sveltekit-noscroll above). -->
  <PillTabs
    tabs={AI_USAGE_PERIODS.map((option) => ({ id: option.id, label: option.label, href: href?.(option.id) }))}
    current={period}
    label={m.coworkers_usage_period()}
    onselect={onperiod}
    resolved
  />
</div>
