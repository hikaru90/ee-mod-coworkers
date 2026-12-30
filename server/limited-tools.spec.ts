import { describe, expect, it } from 'vitest'
import { mayRunUnasked, type LimitedTool } from './limited-tools'

/** What a run nobody asked for may call: by audit class, plus the short lists. The runtime applies it to direct tools and to `ee`. */
const may = (name: string, auditClass: LimitedTool['auditClass']) => mayRunUnasked({ name, auditClass })

describe('mayRunUnasked', () => {
  it('reads, a new mail draft and setting its job aside', () => {
    for (const name of ['email.mail_read', 'crm.record_get', 'messages.thread', 'drive.read']) expect(may(name, 'read')).toBe(true)
    expect(may('email.draft_create', 'mutate')).toBe(true)
    expect(may('coworkers.wait', 'mutate')).toBe(true)
  })

  it('nothing that sends, changes, deletes, assigns, posts or shares', () => {
    for (const name of [
      'email.mail_send', 'email.draft_send', 'email.draft_update', 'email.draft_delete', 'messages.post', 'messages.open_dm', 'tasks.assign', 'tasks.complete',
      'drive.set_sharing', 'drive.write_text', 'crm.record_update', 'calendar.create_event', 'memory.capture_thought', 'coworkers.matter_close', 'coworkers.procedure_update', 'kernel.approvals_decide',
    ]) {
      expect(may(name, 'mutate')).toBe(false)
      expect(may(name, 'external')).toBe(false)
    }
  })

  it('no browser tool and no web, although some are reads', () => {
    for (const name of ['browser.open', 'browser.read', 'browser.signed_in_sites', 'web.fetch', 'web.search']) expect(may(name, 'read')).toBe(false)
    expect(may('browser.request_sign_in', 'mutate')).toBe(false)
  })
})
