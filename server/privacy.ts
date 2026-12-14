import { privacyOf, type ModulePrivacyView } from 'eigen-sdk/official'
import { coworkersContext } from '../context'
import type { AccountableHuman, CoworkerView, OrgChartEntry } from '../published/ports'

/**
 * Privacy mode (the core's phase-privacy-mode.md, coreApi 1.4.0) on what this module shows people:
 * the org chart, a co-worker's card (the people it answers to) and a rhythm's DM title. Applied on
 * output only, per viewer (`privacyOf(ctx).forViewer`); the stored chart, the co-worker turns, mention
 * resolution and the "Needs you" addressing keep reading real data. Off: every helper returns its
 * input unchanged.
 */

/** The privacy rule for one viewer (null: no viewer). */
export type PrivacyReader = (viewerId: string | null) => Promise<ModulePrivacyView>

/** The core's rule, read fresh for each call (the host injects ctx.privacy). */
export const livePrivacy: PrivacyReader = (viewerId) => privacyOf(coworkersContext()).forViewer(viewerId)

const maskHuman = (privacy: ModulePrivacyView, h: AccountableHuman): AccountableHuman => privacy.maskPerson(h)

type Seat = Pick<OrgChartEntry, 'reportsToUserId' | 'reportsToUserIds' | 'accountableHuman' | 'accountableHumans'>

/** A seat's links as shown: nobody reports to a hidden person, a hidden accountable human reads "Hidden person". */
function presentLinks<T extends Seat>(privacy: ModulePrivacyView, seat: T): T {
  const shown = (id: string) => !privacy.isHidden(id)
  const reportsToUserIds = seat.reportsToUserIds.filter(shown)
  return {
    ...seat,
    reportsToUserIds,
    reportsToUserId: seat.reportsToUserId !== null && shown(seat.reportsToUserId) ? seat.reportsToUserId : (reportsToUserIds[0] ?? null),
    accountableHuman: seat.accountableHuman ? maskHuman(privacy, seat.accountableHuman) : null,
    accountableHumans: seat.accountableHumans.map((h) => maskHuman(privacy, h)),
  }
}

/**
 * org.chart as privacy mode shows it (the core's presentOrgChart, src/lib/server/privacy/org.ts): hidden
 * people are left out, nobody reports to a hidden seat, a hidden accountable human reads "Hidden person".
 */
export function presentOrgChart(privacy: ModulePrivacyView, people: readonly OrgChartEntry[]): OrgChartEntry[] {
  if (!privacy.on) return [...people]
  return privacy.visiblePeople(people).map((seat) => presentLinks(privacy, seat))
}

/** One seat (org.set_position's answer): its links as on the chart; a hidden person's own name and picture masked. */
export function presentOrgSeat(privacy: ModulePrivacyView, seat: OrgChartEntry): OrgChartEntry {
  if (!privacy.on) return seat
  return presentLinks(privacy, privacy.maskPerson(seat))
}

/**
 * A co-worker as privacy mode shows it: the people it answers to, when hidden, read "Hidden person".
 * Its reports-to ids stay (the edit form sends them back: saving a card never drops a hidden manager);
 * the chart already leaves the hidden seat out, so no name shows for it. A co-worker is never hidden
 * and its address is its own routing handle, not a person's.
 */
export function presentCoworkerFor(privacy: ModulePrivacyView, view: CoworkerView): CoworkerView {
  if (!privacy.on) return view
  return {
    ...view,
    accountableHuman: view.accountableHuman ? maskHuman(privacy, view.accountableHuman) : null,
    accountableHumans: view.accountableHumans.map((h) => maskHuman(privacy, h)),
  }
}

/** How a person reads in a title (a DM rhythm target): off, their name else their address, as before. */
export function personLabel(privacy: ModulePrivacyView, p: { id: string; name: string; email: string }): string {
  return privacy.on ? privacy.displayName(p) : p.name.trim() || p.email
}
