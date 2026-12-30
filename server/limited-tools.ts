/**
 * What a co-worker may call in a run no person asked for: one an event started, or one that continues
 * such a run before anybody answered (coworker_run.matter_id). It reads, and it prepares a mail draft.
 *
 * Decided by the tool's audit class, in code: the agent runtime holds this for the tools it offers and
 * for everything reached through `ee` (dispatch option `mayRun`), so no text the run reads (a mail, a
 * message, a record) can make it send, change, delete, assign, post or share anything.
 */

/** Not reads, and still allowed: a new mail draft (nothing is sent, no draft is changed), and setting its own job aside. */
export const DRAFT_TOOLS: readonly string[] = ['email.draft_create', 'coworkers.wait']

/** Reads that carry words of the run's own out of the company (an address, a search query). */
export const OUTWARD_READS: readonly string[] = ['web.fetch', 'web.search']

/** No browser tool at all, not even its reads: opening an address in a signed-in browser can itself change something. */
const BROWSER = 'browser.'

export type LimitedTool = { name: string; auditClass: 'read' | 'mutate' | 'external' }

export const mayRunUnasked = (tool: LimitedTool): boolean =>
  tool.auditClass === 'read' ? !OUTWARD_READS.includes(tool.name) && !tool.name.startsWith(BROWSER) : DRAFT_TOOLS.includes(tool.name)
