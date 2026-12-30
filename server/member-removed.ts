import { eq } from 'drizzle-orm'
import { coworkerEventLimit, coworkerEventObservation, coworkerEventSubscription, coworkerMatter, coworkerRhythm, coworkerRun, coworkerRunNotice, coworkerWait } from '../schema'
import type { CoworkersDb } from './db'

/**
 * A member left (lifecycle.memberRemoved, official.ts): what the foreign keys to "user" did when the
 * account row was deleted, now done by the module before it (plan/phase-module-repos.md R4; the
 * contract release drops those FKs). One transaction, exactly the old cascades:
 *  - ON DELETE CASCADE: their notices (coworker_run_notice.user_id); and were the account a
 *    co-worker's, its rhythms, runs (their notices go with them), event subscriptions and observations.
 *  - ON DELETE SET NULL: runs they asked for keep their row, without the requester
 *    (coworker_run.requested_by_user_id).
 * The jobs' waits (coworker_wait) follow the same two rules; a co-worker's matters and its limit go with it.
 * What a co-worker told a person (or holds back for them) goes with that person; the matter itself stays.
 * Nothing else in mod_coworkers names a user (created_by, updated_by and the route's author are
 * plain text, never a reference).
 */
export async function forgetMember(db: CoworkersDb, memberId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(coworkerRunNotice).where(eq(coworkerRunNotice.userId, memberId))
    await tx.update(coworkerRun).set({ requestedByUserId: null }).where(eq(coworkerRun.requestedByUserId, memberId))
    await tx.update(coworkerWait).set({ requestedByUserId: null }).where(eq(coworkerWait.requestedByUserId, memberId))
    await tx.delete(coworkerWait).where(eq(coworkerWait.coworkerUserId, memberId))
    await tx.delete(coworkerEventObservation).where(eq(coworkerEventObservation.coworkerUserId, memberId))
    await tx.delete(coworkerEventSubscription).where(eq(coworkerEventSubscription.coworkerUserId, memberId))
    await tx.delete(coworkerMatter).where(eq(coworkerMatter.coworkerUserId, memberId))
    await tx.update(coworkerMatter).set({ toldTo: null, toldText: null, heldText: null, heldUntil: null }).where(eq(coworkerMatter.toldTo, memberId))
    await tx.update(coworkerMatter).set({ closedBy: null }).where(eq(coworkerMatter.closedBy, memberId))
    await tx.delete(coworkerEventLimit).where(eq(coworkerEventLimit.coworkerUserId, memberId))
    await tx.delete(coworkerRun).where(eq(coworkerRun.coworkerUserId, memberId))
    await tx.delete(coworkerRhythm).where(eq(coworkerRhythm.coworkerUserId, memberId))
  })
}
