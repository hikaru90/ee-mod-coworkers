import { describe, expect, it } from 'vitest'
import { decideClaim, type CoworkerRunRow } from './run-store'
import { stopNote } from './turns'

/**
 * The co-worker turn and its budgets (plan/phase-ai-coworkers.md §6, C3), the module's pure parts:
 * the claim decision over a thread's runs and the stop note. The turns over a live Messages are
 * specced in the core against the locked bundles.
 */

describe('the thread budget', () => {
  it('when several turns are over budget at once, the note is posted once', () => {
    const at = (s: number) => new Date(Date.UTC(2026, 10, 3, 9, 0, s))
    const run = (id: string, cw: string, s: number, extra: Partial<CoworkerRunRow>): CoworkerRunRow => ({
      id,
      coworkerUserId: cw,
      triggerKind: 'mention',
      conversationId: 'c',
      threadRootId: 'r',
      triggerMessageId: `m-${id}`,
      requestedByUserId: 'bea',
      status: 'queued',
      stopReason: null,
      costUsd: 0,
      triggeredAt: at(s),
      startedAt: null,
      heartbeatAt: null,
      endedAt: null,
      error: null,
      rhythmId: null,
      taskId: null,
      triggerKey: null,
      delegationChain: [],
      matterId: null,
      ...extra,
    })
    const done = Array.from({ length: 8 }, (_, i) => run(`d${i}`, i % 2 ? 'gtm' : 'mkt', 10 + i, { status: 'done', startedAt: at(10 + i) }))
    const input = { now: at(59), staleBefore: at(0), lastHumanAt: at(5), budget: 8 }
    const first = decideClaim([...done, run('q1', 'mkt', 30, {})], { ...input, coworkerUserId: 'mkt' })
    expect(first.next).toMatchObject({ kind: 'over_budget', turnsUsed: 8, noteAlreadyPosted: false })
    const second = decideClaim([...done, run('q1', 'mkt', 30, { status: 'stopped', stopReason: 'thread_budget' }), run('q2', 'gtm', 31, {})], {
      ...input,
      coworkerUserId: 'gtm',
    })
    expect(second.next).toMatchObject({ kind: 'over_budget', noteAlreadyPosted: true })
    // Turns before the person's last message do not count.
    expect(decideClaim([...done, run('q3', 'mkt', 40, {})], { ...input, lastHumanAt: at(20), coworkerUserId: 'mkt' }).next).toMatchObject({ kind: 'claim', turnsUsed: 0 })
  })
})

describe('what a turn carries', () => {
  it('stopNote: every reason names the accountable human', () => {
    for (const reason of ['thread_budget', 'daily_cap', 'model_error', 'post_error', 'turn_error', 'interrupted'] as const) {
      expect(stopNote({ reason, humanHandle: 'olga', budget: 8, dailyCapUsd: 2.5, detail: 'x' })).toContain('@olga')
    }
    const multi = stopNote({ reason: 'daily_cap', humanHandle: 'olga', humanHandles: ['olga', 'bea'], budget: 8, dailyCapUsd: 2.5 })
    expect(multi).toContain('@olga @bea')
  })
})
