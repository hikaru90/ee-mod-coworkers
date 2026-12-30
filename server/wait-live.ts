import { moduleServicePrincipal } from 'eigen-sdk/official'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { COWORKERS_MODULE_ID } from '../manifest'
import { coworkersContext } from '../context'
import type { WaitTickDeps, WakeDeps } from './waits'

/** Live wiring of the waiting jobs: the Postgres store, this process's turns, and the approvals as the module itself reads them. */
export async function liveWakeDeps(): Promise<WakeDeps> {
  const [{ liveCoworkerWaitStore }, { runningCoworkerTurns, startCoworkerRun }] = await Promise.all([import('./db-wait-store'), import('./task-work')])
  // Before anything is claimed: a process without turns throws here (an event is delivered again, the next tick tries again).
  runningCoworkerTurns()
  return { waits: liveCoworkerWaitStore, start: startCoworkerRun }
}

const approvalsSchema = z.array(z.object({ id: z.string(), status: z.enum(['pending', 'approved', 'denied']) }))

export async function liveWaitTickDeps(): Promise<WaitTickDeps> {
  return {
    ...(await liveWakeDeps()),
    approvals: async (status) =>
      approvalsSchema.parse(
        await coworkersContext().registry.execute('kernel.approvals_list', status ? { status } : {}, {
          principal: moduleServicePrincipal(COWORKERS_MODULE_ID),
          requestId: randomUUID(),
        }),
      ),
  }
}
