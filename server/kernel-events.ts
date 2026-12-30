import type { ModuleEventHandler } from 'eigen-sdk/official'
import { z } from 'zod'
import { wake } from './waits'

/**
 * The kernel events the co-workers hear (official.ts `events`). Every type must be in the core's event
 * catalog, else the module is not loaded. Delivery is at-least-once: a handler acts at most once per
 * subject (here the wait's own open → fired step). Payloads carry ids only.
 */

const approvalDecided = z.object({ approvalId: z.string(), decision: z.enum(['approved', 'denied']) })
const sharedMailReceived = z.object({ messageId: z.string(), threadId: z.string(), mailboxId: z.string() })

const wakeDeps = async () => (await import('./wait-live')).liveWakeDeps()

export const coworkerKernelEvents: Record<string, ModuleEventHandler> = {
  /** A person decided about a call a job waits on. */
  'approval.decided': async (event) => {
    const p = approvalDecided.parse(event.payload)
    await wake(await wakeDeps(), { approvalId: p.approvalId }, p.decision)
  },
  /** A mail came in to a shared mailbox: the answer a job waits for when it is in that mail thread. */
  'email.shared_mail_received': async (event) => {
    const p = sharedMailReceived.parse(event.payload)
    await wake(await wakeDeps(), { mailThreadId: p.threadId }, 'mail')
  },
}
