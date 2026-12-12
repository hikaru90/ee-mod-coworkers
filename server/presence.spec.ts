import { describe, expect, it } from 'vitest'
import type { TypingBoardPort, TypingEntry, TypingFrame } from './messages-types'
import { coworkerPresencePort } from './presence'
import type { CoworkerView } from './service'

/**
 * Messages' typing board as its port (messages.live typing(), TypingBoardPort) promises it: start
 * shows a writer and returns the stop, every change is one frame of the conversation's writers.
 * Messages' own board is specced in ee-mod-messages.
 */
class Board implements TypingBoardPort {
  private readonly entries = new Set<TypingEntry>()
  private readonly subs = new Set<(f: TypingFrame) => void>()
  start(entry: TypingEntry): () => void {
    const e = { ...entry }
    this.entries.add(e)
    this.emit(e.conversationId)
    return () => {
      if (this.entries.delete(e)) this.emit(e.conversationId)
    }
  }
  busy(userId: string): boolean {
    return [...this.entries].some((e) => e.userId === userId)
  }
  subscribe(fn: (f: TypingFrame) => void): () => void {
    this.subs.add(fn)
    return () => this.subs.delete(fn)
  }
  private emit(conversationId: string) {
    const typists = [...this.entries].filter((e) => e.conversationId === conversationId).map((e) => ({ userId: e.userId, threadRootId: e.threadRootId }))
    for (const fn of this.subs) fn({ conversationId, typists })
  }
}

const view = (id: string, extra: Partial<CoworkerView>) => ({ id, enabled: true, removedAt: null, ...extra }) as CoworkerView

describe('coworkerPresencePort (Contribute 14aea69d)', () => {
  it('on = available, writing = busy, off = paused; removed has no status', async () => {
    const board = new Board()
    const port = coworkerPresencePort({
      list: async () => [view('ada', {}), view('max', { enabled: false }), view('gone', { enabled: false, removedAt: '2026-11-01T00:00:00Z' })],
      board,
      onCoworkersChanged: () => () => {},
      spentToday: async () => 0,
    })
    expect(await port.statuses()).toEqual(
      new Map([
        ['ada', 'available'],
        ['max', 'paused'],
      ]),
    )
    let told = 0
    const unsubscribe = port.subscribe(() => told++)
    const stop = board.start({ conversationId: 'c', threadRootId: null, userId: 'ada' })
    expect((await port.statuses()).get('ada')).toBe('busy')
    stop()
    expect(told).toBe(2)
    unsubscribe()
    board.start({ conversationId: 'c', threadRootId: null, userId: 'ada' })
    expect(told).toBe(2)
  })

  it('wish 32162c64: a switched-on co-worker whose daily AI budget is used up today is capped; budget left stays available', async () => {
    const spent: Record<string, number> = { ada: 5, max: 1.5, off: 9 }
    const port = coworkerPresencePort({
      list: async () => [view('ada', { dailyCapUsd: 5 }), view('max', { dailyCapUsd: 2 }), view('off', { enabled: false, dailyCapUsd: 1 })],
      board: new Board(),
      onCoworkersChanged: () => () => {},
      spentToday: async (id) => spent[id] ?? 0,
    })
    expect(await port.statuses()).toEqual(
      new Map([
        ['ada', 'capped'],
        ['max', 'available'],
        ['off', 'paused'],
      ]),
    )
  })
})
