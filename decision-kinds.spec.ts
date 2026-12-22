import { describe, expect, it } from 'vitest'
import { COWORKER_REPLY_DUE_DEF, type CoworkerReplyDueInput } from './decision-kinds'

const input = (over: Partial<CoworkerReplyDueInput['message']> = {}): CoworkerReplyDueInput => ({
  coworker: { id: 'cw1', name: 'Mara', title: 'Marketing Manager', lens: 'Growth' },
  message: { id: 'm1', trigger: 'dm', conversationKind: 'dm', isReply: false, authorId: 'u1', authorName: 'Ony', body: 'Recap of today: we shipped the landing page.', ...over },
})

describe('coworkers.reply_due (wish 7232634b): does a person’s message call for the co-worker’s reply?', () => {
  it('is a closed reply/no_reply question for Clef, enforced, with a criterion per choice', () => {
    expect(COWORKER_REPLY_DUE_DEF).toMatchObject({ id: 'coworkers.reply_due', module: 'coworkers', status: 'enforced', lowConfidence: 0 })
    expect(COWORKER_REPLY_DUE_DEF.choices).toEqual(['reply', 'no_reply'])
    expect(Object.keys(COWORKER_REPLY_DUE_DEF.criteria).sort()).toEqual(['no_reply', 'reply'])
    expect(COWORKER_REPLY_DUE_DEF.criteria.no_reply).toContain('summary')
  })

  it('Clef reads the role card and the message; where it was posted is said in words', () => {
    const dm = COWORKER_REPLY_DUE_DEF.state(input())
    expect(dm).toContain('Name: Mara')
    expect(dm).toContain('Recap of today')
    expect(dm).toContain('a direct message the co-worker is in')
    expect(COWORKER_REPLY_DUE_DEF.state(input({ trigger: 'mention', conversationKind: 'channel', isReply: true }))).toContain('reply in a thread by Ony (a person) in a channel, @mentioning the co-worker')
  })

  it('the log keeps metadata, never the message text (a DM is private)', () => {
    const logged = COWORKER_REPLY_DUE_DEF.logInput(input())
    expect(logged).toEqual({ coworkerUserId: 'cw1', messageId: 'm1', trigger: 'dm', conversationKind: 'dm', isReply: false, authorId: 'u1', bodyChars: 44 })
    expect(JSON.stringify(logged)).not.toContain('Recap')
  })
})
