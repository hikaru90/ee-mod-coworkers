import type { EventSubscriptionDeps } from './server/event-subscriptions'
import type { MatterDeps } from './server/matters'
import type { ProcedureDeps } from './server/procedures'
import { PROCEDURE_NOTE } from './server/prompt'
import type { JobDeps } from './server/jobs'
import type { NoticeDeps } from './server/notices'
import type { RhythmDeps, RhythmView } from './server/rhythms'
import type { PrivacyReader } from './server/privacy'
import type { CoworkerRunRow, CoworkerRunStore } from './server/run-store'
import type { CoworkerActor, CoworkerDeps, CoworkerView, OrgChartEntry } from './server/service'
import { z } from 'zod'
import { COWORKER_AVATAR_PRESET_IDS } from './avatar-presets'
import {
  agentRuntimeOf,
  avatarUrl,
  toolError,
  toolLocale,
  type Locale,
  type CoworkerAvatarStage as AvatarStage,
  type ModuleAiSource as SlotSource,
  type ToolContext,
  type ToolDescriptor,
  type ToolPrincipal,
} from 'eigen-sdk/official'
import { coworkersContext } from './context'
import { coworkersMessages } from './messages'
import { inLocale } from './server/refusal'
import {
  COWORKER_EVENT_KINDS,
  COWORKER_EVENT_OUTCOMES,
  COWORKER_RUN_STATUSES,
  COWORKER_STOP_REASONS,
  COWORKER_TRIGGER_KINDS,
} from './published/ports'
import { COWORKERS_CREATE_TOOL, COWORKERS_MODULE_ID, COWORKERS_REMOVE_TOOL } from './manifest'
import { notifyCoworkersChanged } from './server/changes'
import { COWORKER_WAIT_KINDS } from './schema'
import { COWORKER_TEMPLATE_IDS, COWORKER_TEMPLATES } from './server/templates'

/**
 * coworkers.* and org.* kernel tools (plan/phase-ai-coworkers.md C1): every
 * action on AI co-workers and the org chart is a registry tool, so the ee CLI,
 * the agent and (from C5) the UI reach the same thing.
 *
 * Reads are for every member (people and co-workers: a co-worker needs to know
 * who is who). Writes are the owner's and admins' (or the agent's, with admin
 * rights behind the approval gate); creating and removing a co-worker always
 * waits for a person's yes. A member edits only their own title and
 * accountabilities (org.set_position). A co-worker writes nothing here.
 * Every co-worker change is announced in process (changes.ts), so the
 * co-worker turns (C3) reload the runtime's agents and their triggers.
 *
 * coworkers.runs (C3) is a co-worker's run log: trigger, thread, who asked,
 * status, cost and timings. Where a turn ran is shown only to a reader who may
 * see that conversation (a DM or private channel they are not in never leaks:
 * its location is hidden).
 *
 * C6, proactive: coworkers.rhythm_* are a co-worker's scheduled check-ins
 * (list for members; create, update, delete and run now for admins), and
 * coworkers.needs_you / coworkers.notice_seen are the reader's own "Needs you"
 * rows for finished rhythm and assignment runs.
 *
 * C7, event reactions: coworkers.event_subscriptions_get/set — which company events (a closed
 * set of kinds) a co-worker notices without being @mentioned, and what became of the events
 * it heard (counted by outcome, skipped ones included). Members read; owner and admins set.
 * Off by default; a run it leads to can only read and prepare (server/limited-tools.ts).
 * coworkers.matters_list / matter_close: what a co-worker noticed and told, and "not useful".
 * Jobs that wait: a co-worker calls coworkers.wait in its turn and gets another one, in the same
 * conversation, when what it waits for comes. coworkers.jobs_list shows a co-worker's waiting jobs
 * under the visibility of coworkers.runs; coworkers.job_stop ends one (owner and admins).
 * coworkers.procedure_*: how kinds of jobs are done, written down after finished ones (server/procedures.ts).
 * Members and co-workers read them; owner and admins change them, switch them off and restore a version.
 * Whether an event is the co-worker's, and whether its person hears of it, are Clef decisions
 * (decisions.log, kinds coworkers.event_mine and coworkers.event_tell).
 */

/** The conversations, of `conversationIds`, the reader may see. */
export type RunLocationAccess = (reader: ToolPrincipal, conversationIds: string[]) => Promise<Set<string>>

export type CoworkersToolDeps = {
  deps?: () => Promise<CoworkerDeps>
  actor?: (ctx: ToolContext) => Promise<CoworkerActor>
  runs?: () => Promise<CoworkerRunStore>
  runLocations?: RunLocationAccess
  rhythms?: () => Promise<RhythmDeps>
  notices?: () => Promise<NoticeDeps>
  events?: () => Promise<EventSubscriptionDeps>
  jobs?: () => Promise<JobDeps>
  matters?: () => Promise<Pick<MatterDeps, 'matters' | 'coworkers' | 'now'>>
  procedures?: () => Promise<Pick<ProcedureDeps, 'store' | 'now'>>
  /** Where the company's calls go (eigenInference or its own key): it decides whether a co-worker's model shows and may be picked. */
  aiSource?: () => Promise<SlotSource>
  /** Where coworkers.avatar_upload stores a picture (default: the avatar blob store). */
  avatarStore?: () => Promise<AvatarStage>
  /** Privacy mode for one viewer (default: the core's rule, `privacyOf(ctx).forViewer`). */
  privacy?: PrivacyReader
}

const READ_ROLES = ['admin', 'member', 'agent']
const ADMIN_ROLES = ['admin', 'agent']

const userId = z.string().min(1).max(200)
const nameField = z.string().min(1).max(80)
const titleField = z.string().min(1).max(120)
const lensField = z.string().min(1).max(4000)
const accountabilitiesField = z.array(z.string().min(1).max(300)).min(1).max(8)
const modelField = z.string().min(1).max(200)
const capField = z.number().positive().max(1000)

const emptyInput = z.object({}).strict()
/**
 * A cropped square PNG, JPEG or WebP of at most 1 MB, as base64 (same limits as members.set_my_picture);
 * the core stores it as WebP.
 */
const avatarUploadInput = z
  .object({
    image_base64: z.string().min(1).max(Math.ceil((1024 * 1024) / 3) * 4 + 4),
    mime: z.enum(['image/png', 'image/jpeg', 'image/webp']),
  })
  .strict()
const byIdInput = z.object({ user_id: userId }).strict()
const avatarPresetField = z.enum(COWORKER_AVATAR_PRESET_IDS).nullable().optional()
const avatarShaField = z.string().min(1).max(128).nullable().optional()
const managerIdsField = z.array(userId).max(32).optional()

const createInput = z
  .object({
    template_id: z.enum(COWORKER_TEMPLATE_IDS).optional(),
    name: nameField.optional(),
    title: titleField.optional(),
    lens: lensField.optional(),
    accountabilities: accountabilitiesField.optional(),
    model_id: modelField.optional(),
    reports_to_user_id: userId.nullable().optional(),
    reports_to_user_ids: managerIdsField,
    daily_cap_usd: capField.optional(),
    avatar_preset: avatarPresetField,
    avatar_sha256: avatarShaField,
  })
  .strict()
const updateInput = z
  .object({
    user_id: userId,
    name: nameField.optional(),
    title: titleField.optional(),
    lens: lensField.optional(),
    accountabilities: accountabilitiesField.optional(),
    model_id: modelField.optional(),
    reports_to_user_id: userId.nullable().optional(),
    reports_to_user_ids: managerIdsField,
    daily_cap_usd: capField.optional(),
    avatar_preset: avatarPresetField,
    avatar_sha256: avatarShaField,
  })
  .strict()
const setPositionInput = z
  .object({
    user_id: userId,
    title: titleField.nullable().optional(),
    accountabilities: z.array(z.string().min(1).max(300)).max(8).optional(),
    reports_to_user_id: userId.nullable().optional(),
    reports_to_user_ids: managerIdsField,
  })
  .strict()

const accountableSchema = z.object({ id: z.string(), name: z.string(), reason: z.enum(['chain', 'owner']) })
export const coworkerViewSchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  slug: z.string(),
  image: z.string().nullable(),
  title: z.string().nullable(),
  accountabilities: z.array(z.string()),
  lens: z.string(),
  /** Deprecated (show modelLabel): the stored model pick; it runs only on the company's own key. */
  modelId: z.string(),
  /** What its model shows as: "eigenInference" on eigenInference (no model named), else the model id. */
  modelLabel: z.string(),
  enabled: z.boolean(),
  dailyCapUsd: z.number(),
  templateId: z.string().nullable(),
  reportsToUserId: z.string().nullable(),
  reportsToUserIds: z.array(z.string()),
  accountableHuman: accountableSchema.nullable(),
  accountableHumans: z.array(accountableSchema),
  agentId: z.string(),
  createdBy: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  removedAt: z.string().nullable(),
})
export const orgChartEntrySchema = z.object({
  id: z.string(),
  name: z.string(),
  image: z.string().nullable(),
  kind: z.enum(['human', 'coworker']),
  role: z.enum(['owner', 'admin', 'member']),
  title: z.string().nullable(),
  accountabilities: z.array(z.string()),
  reportsToUserId: z.string().nullable(),
  reportsToUserIds: z.array(z.string()),
  accountableHuman: accountableSchema.nullable(),
  accountableHumans: z.array(accountableSchema),
  enabled: z.boolean().nullable(),
})
const templateSchema = z.object({
  id: z.enum(COWORKER_TEMPLATE_IDS),
  title: z.string(),
  accountabilities: z.array(z.string()),
  lens: z.string(),
  suggestedModelId: z.string(),
  suggestedDailyCapUsd: z.number(),
})

/** The host's agent-runtime service (identity, avatars, the model pool, the AI source). */
const runtime = () => agentRuntimeOf(coworkersContext())

async function liveDeps(): Promise<CoworkerDeps> {
  const { coworkerDeps } = await import('./server')
  return coworkerDeps()
}

/** A person acts with their stored role; a co-worker as a member; the agent with admin rights (behind the approval gate). */
async function liveActor(ctx: ToolContext): Promise<CoworkerActor> {
  const p = ctx.principal
  if (p.kind === 'coworker') return { id: p.id, role: 'member', kind: 'coworker' }
  if (p.kind === 'human') {
    return { id: p.id, role: await runtime().memberRole(p.id), kind: 'person' }
  }
  return { id: p.id, role: 'admin', kind: 'agent' }
}

const nameOf = (output: unknown): string | undefined => (output as Pick<CoworkerView, 'name'> | undefined)?.name

const runsInput = z.object({ user_id: userId, limit: z.number().int().min(1).max(100).optional() }).strict()
const runEntrySchema = z.object({
  id: z.string(),
  triggerKind: z.enum(COWORKER_TRIGGER_KINDS),
  status: z.enum(COWORKER_RUN_STATUSES),
  stopReason: z.enum(COWORKER_STOP_REASONS).nullable(),
  costUsd: z.number(),
  requestedByUserId: z.string().nullable(),
  conversationId: z.string().nullable(),
  threadRootId: z.string().nullable(),
  triggerMessageId: z.string().nullable(),
  threadUrl: z.string().nullable(),
  taskId: z.string().nullable(),
  taskUrl: z.string().nullable(),
  rhythmId: z.string().nullable(),
  hidden: z.boolean(),
  /** The co-worker went on with a job by itself: what it waited for had come. */
  resumed: z.boolean(),
  triggeredAt: z.string(),
  startedAt: z.string().nullable(),
  endedAt: z.string().nullable(),
  error: z.string().nullable(),
})

// --- rhythms and "Needs you" (C6) ---------------------------------------------
const WEEKDAY_CODES = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'] as const
const weekdaysField = z.array(z.enum(WEEKDAY_CODES)).min(1).max(7).describe('Weekdays, RFC 5545 codes: MO TU WE TH FR SA SU.')
const timeField = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'HH:MM on a 24-hour clock')
  .describe('Wall time HH:MM (24 h) in time_zone.')
const zoneField = z.string().min(1).max(64).describe('IANA time zone, e.g. Europe/Berlin.')
const instructionField = z.string().min(1).max(2000).describe('What to post at each check-in, e.g. "Post the marketing standup: yesterday, today, blockers."')
const conversationField = z.string().uuid().describe('The conversation it posts in (a channel or DM it is a member of; messages.list_channels).')
const rhythmIdField = z.string().uuid()
const rhythmListInput = z.object({ user_id: userId }).strict()
const rhythmCreateInput = z
  .object({
    user_id: userId,
    weekdays: weekdaysField,
    time: timeField,
    time_zone: zoneField,
    instruction: instructionField,
    conversation_id: conversationField,
    enabled: z.boolean().optional(),
  })
  .strict()
const rhythmUpdateInput = z
  .object({
    rhythm_id: rhythmIdField,
    weekdays: weekdaysField.optional(),
    time: timeField.optional(),
    time_zone: zoneField.optional(),
    instruction: instructionField.optional(),
    conversation_id: conversationField.optional(),
    enabled: z.boolean().optional(),
  })
  .strict()
const rhythmByIdInput = z.object({ rhythm_id: rhythmIdField }).strict()
const noticeSeenInput = z.object({ run_id: z.string().uuid() }).strict()
export const rhythmViewSchema = z.object({
  id: z.string(),
  coworkerUserId: z.string(),
  weekdays: z.array(z.enum(WEEKDAY_CODES)),
  time: z.string(),
  timeZone: z.string(),
  instruction: z.string(),
  targetConversationId: z.string().nullable(),
  targetTitle: z.string().nullable(),
  hidden: z.boolean(),
  enabled: z.boolean(),
  nextAt: z.string().nullable(),
  lastSlotAt: z.string(),
  createdBy: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
})

async function liveRhythms(): Promise<RhythmDeps> {
  return (await import('./server/rhythm-live')).liveRhythmDeps()
}

async function liveNotices(): Promise<NoticeDeps> {
  return (await import('./server/rhythm-live')).liveNoticeDeps()
}

async function liveEvents(): Promise<EventSubscriptionDeps> {
  const [{ liveCoworkerEventStores }, { liveCoworkerRunStore }, own] = await Promise.all([import('./server/db-event-store'), import('./server/db-run-store'), liveMatters()])
  return { subscriptions: liveCoworkerEventStores, observations: liveCoworkerEventStores, runs: liveCoworkerRunStore, ...own }
}

async function liveMatters(): Promise<Pick<MatterDeps, 'matters' | 'coworkers'>> {
  const [{ liveMatterStore }, coworkers] = await Promise.all([import('./server/db-matter-store'), import('./server')])
  return { matters: liveMatterStore, coworkers: { get: coworkers.getCoworker } }
}

const eventSubscriptionsGetInput = z.object({ user_id: userId }).strict()
const eventSubscriptionsSetInput = z
  .object({
    user_id: userId,
    event_kinds: z.array(z.enum(COWORKER_EVENT_KINDS)).max(COWORKER_EVENT_KINDS.length).describe('The event kinds it notices (all others off); [] switches every kind off.'),
    daily_run_limit: z.number().int().min(1).max(200).optional().describe('How many runs a day (UTC) it may start from events; left out: unchanged (20 at first).'),
  })
  .strict()
const outcomeCounts = z.object(Object.fromEntries(COWORKER_EVENT_OUTCOMES.map((o) => [o, z.number().int()])) as Record<(typeof COWORKER_EVENT_OUTCOMES)[number], z.ZodNumber>)
export const eventSubscriptionsSchema = z.object({
  userId: z.string(),
  kinds: z.array(z.object({ kind: z.enum(COWORKER_EVENT_KINDS), on: z.boolean() })),
  lastHour: outcomeCounts,
  lastDay: outcomeCounts,
  dailyRunLimit: z.number().int(),
  runsToday: z.number().int(),
})
const matterSchema = z.object({
  id: z.string(),
  kind: z.enum(COWORKER_EVENT_KINDS),
  status: z.enum(['open', 'closed']),
  subjectId: z.string().nullable(),
  createdAt: z.string(),
  toldAt: z.string().nullable(),
  told: z.string().nullable(),
  waiting: z.boolean(),
  mayClose: z.boolean(),
})
const matterCloseInput = z.object({ matter_id: z.string().uuid().describe('From coworkers.matters_list.') }).strict()

const procedureIdField = z.string().uuid().describe('From coworkers.procedure_list.')
const procedureTextFields = {
  name: z.string().trim().min(1).max(80),
  whenToUse: z.string().trim().min(1).max(300),
  steps: z.string().trim().min(1).max(6000),
  pitfalls: z.string().trim().max(3000),
  howToCheck: z.string().trim().min(1).max(2000),
}
const procedureGetInput = z.object({ procedure_id: procedureIdField, include_versions: z.boolean().optional().describe('Also every version, newest first.') }).strict()
const procedureUpdateInput = z
  .object({
    procedure_id: procedureIdField,
    name: procedureTextFields.name.optional(),
    when_to_use: procedureTextFields.whenToUse.optional(),
    steps: procedureTextFields.steps.optional(),
    pitfalls: procedureTextFields.pitfalls.optional(),
    how_to_check: procedureTextFields.howToCheck.optional(),
  })
  .strict()
const procedureSetEnabledInput = z.object({ procedure_id: procedureIdField, enabled: z.boolean() }).strict()
const procedureRestoreInput = z.object({ procedure_id: procedureIdField, version: z.number().int().min(1) }).strict()
const procedureBy = z.enum(['person', 'coworker'])
const procedureViewSchema = z.object({
  id: z.string(),
  name: z.string(),
  whenToUse: z.string(),
  enabled: z.boolean(),
  version: z.number().int(),
  by: procedureBy,
  updatedAt: z.string(),
})
const procedureDetailSchema = procedureViewSchema.extend({ steps: z.string(), pitfalls: z.string(), howToCheck: z.string() })
const procedureVersionSchema = z.object({
  version: z.number().int(),
  by: procedureBy,
  at: z.string(),
  name: z.string(),
  whenToUse: z.string(),
  steps: z.string(),
  pitfalls: z.string(),
  howToCheck: z.string(),
})

const waitInput = z
  .object({
    for: z
      .enum(['reply', 'mail_answer', 'sign_in', 'date'])
      .describe('reply = the next message here (or comment on the task) by someone else; mail_answer = a new mail in a mail thread; sign_in = your browser handed back after browser.request_sign_in; date = until.'),
    note: z.string().min(1).max(2000).describe('A note to yourself for when you go on: what you are doing, what is done, what comes next.'),
    until: z.string().datetime({ offset: true }).optional().describe('ISO time, at most 30 days ahead. Required for date. For the others: go on then even when nothing came (default: 30 days, then the job ends and is reported).'),
    message_id: z.string().uuid().optional().describe('For mail_answer: the newest mail of that thread (email.mail_list, email.mail_read).'),
  })
  .strict()
const jobStopInput = z.object({ job_id: z.string().regex(/^[0-9a-f]{32}$/).describe('From coworkers.jobs_list.') }).strict()
const jobSchema = z.object({
  jobId: z.string(),
  threadUrl: z.string().nullable(),
  taskUrl: z.string().nullable(),
  hidden: z.boolean(),
  waits: z.array(
    z.object({
      kind: z.enum(COWORKER_WAIT_KINDS),
      /** The tool an approval was asked for; null when hidden. */
      tool: z.string().nullable(),
      /** The co-worker's note to itself; null when hidden, or for an approval. */
      note: z.string().nullable(),
      since: z.string(),
      until: z.string(),
    }),
  ),
})

async function liveProcedures(): Promise<Pick<ProcedureDeps, 'store'>> {
  return { store: (await import('./server/db-procedure-store')).liveProcedureStore }
}

async function liveJobs(): Promise<JobDeps> {
  return (await import('./server/jobs')).liveJobDeps()
}

const rhythmLine = (r: Pick<RhythmView, 'weekdays' | 'time' | 'timeZone'>) => `${r.weekdays.join(' ')} ${r.time} ${r.timeZone}`

async function liveRuns(): Promise<CoworkerRunStore> {
  return (await import('./server/db-run-store')).liveCoworkerRunStore
}

const livePrivacyReader: PrivacyReader = async (viewerId) => (await import('./server/privacy')).livePrivacy(viewerId)

const liveRunLocations: RunLocationAccess = async (reader, ids) =>
  (await import('./server/run-log')).liveRunLocations(reader, ids)

/** A change to the co-workers took effect: tell this process (the turns reload their agents). */
const liveAiSource = async (): Promise<SlotSource> => runtime().aiSource()

/**
 * Wish cd140a7a (2026-11-28): on eigenInference nobody picks a co-worker's model, it runs on the
 * pool's chat pick (DeepSeek). A model_id given there is refused, loud, never silently dropped.
 * A new co-worker stores the pool's chat pick, which applies once the company runs on its own key.
 */
function eigenInferenceModelRefusal(modelId: string | undefined, locale: Locale): Error | null {
  if (modelId === undefined) return null
  return toolError(
    'invalid_input',
    coworkersMessages.t('coworkers_err_eigeninference_model', locale),
  )
}

async function announced<T>(change: Promise<T>): Promise<T> {
  const out = await change
  notifyCoworkersChanged()
  return out
}

export function createCoworkersTools(opts: CoworkersToolDeps = {}): ToolDescriptor[] {
  const deps = opts.deps ?? liveDeps
  const actor = opts.actor ?? liveActor
  const runs = opts.runs ?? liveRuns
  const runLocations = opts.runLocations ?? liveRunLocations
  const rhythms = opts.rhythms ?? liveRhythms
  const notices = opts.notices ?? liveNotices
  const events = opts.events ?? liveEvents
  const jobs = opts.jobs ?? liveJobs
  const matters = opts.matters ?? liveMatters
  const matterService = () => import('./server/matters')
  const procedures = opts.procedures ?? liveProcedures
  const procedureService = () => import('./server/procedures')
  const aiSource = opts.aiSource ?? liveAiSource
  const privacy = opts.privacy ?? livePrivacyReader
  const privacyRules = () => import('./server/privacy')
  /** A co-worker as the reader sees it: its model under the company's AI source, hidden people masked. */
  const presented = async (ctx: ToolContext, view: Promise<CoworkerView>): Promise<CoworkerView> => {
    const [v, source, rule, rules, svc] = await Promise.all([view, aiSource(), privacy(ctx.principal.id), privacyRules(), service()])
    return rules.presentCoworkerFor(rule, svc.presentCoworker(v, source))
  }
  const avatarStore = opts.avatarStore ?? (async () => runtime().avatars.store())
  const eventService = () => import('./server/event-subscriptions')
  const service = () => import('./server/service')
  const rhythmService = () => import('./server/rhythms')
  const noticeService = () => import('./server/notices')
  const jobService = () => import('./server/jobs')
  const tools: ToolDescriptor[] = [
    {
      name: 'coworkers.templates',
      module: COWORKERS_MODULE_ID,
      summary:
        'The AI co-worker templates (Marketing Manager, Go-to-Market Manager, Designer, Ops Analyst, Finance Analyst, Customer Success Lead): title, accountabilities, lens (role prompt), suggested model and daily cap. Start coworkers.create from one with template_id.',
      auditClass: 'read',
      inputSchema: emptyInput,
      outputSchema: z.object({ templates: z.array(templateSchema) }),
      permission: { roles: READ_ROLES },
      handler: async () => ({ templates: COWORKER_TEMPLATES.map((t) => ({ ...t, accountabilities: [...t.accountabilities] })) }),
    },
    {
      name: 'coworkers.list',
      module: COWORKERS_MODULE_ID,
      summary:
        "The company's AI co-workers: name, title, accountabilities, lens, model, daily cap, whether it is on, who it reports to and the person it answers to (accountable human).",
      auditClass: 'read',
      inputSchema: emptyInput,
      outputSchema: z.object({ coworkers: z.array(coworkerViewSchema) }),
      permission: { roles: READ_ROLES },
      handler: async (ctx) => {
        const [list, source, svc, rule, rules] = await Promise.all([
          (await service()).listCoworkers((await deps()).store),
          aiSource(),
          service(),
          privacy(ctx.principal.id),
          privacyRules(),
        ])
        return { coworkers: list.map((c) => rules.presentCoworkerFor(rule, svc.presentCoworker(c, source))) }
      },
    },
    {
      name: 'coworkers.get',
      module: COWORKERS_MODULE_ID,
      summary: 'One AI co-worker by user id (from coworkers.list or org.chart), a removed one included.',
      auditClass: 'read',
      inputSchema: byIdInput,
      outputSchema: coworkerViewSchema,
      permission: { roles: READ_ROLES },
      handler: async (ctx, input) => presented(ctx, (await service()).getCoworker((await deps()).store, byIdInput.parse(input).user_id)),
    },
    {
      name: COWORKERS_CREATE_TOOL,
      module: COWORKERS_MODULE_ID,
      summary:
        'Create an AI co-worker: from template_id (coworkers.templates), with any field overridden, or from explicit name/title/lens/accountabilities/model_id/daily_cap_usd. model_id must be a chat model of the vetted pool, and only on the company’s own key (on eigenInference it is refused: eigenInference picks the model). Optional reports_to_user_id / reports_to_user_ids places it in the org chart (default: answers to the owner), and avatar_preset / avatar_sha256 sets its picture. It joins as a member and never signs in. Waits for a person’s approval in every approval mode.',
      auditClass: 'mutate',
      approvalRisk: 'internal',
      approvalAlways: true,
      activity: (input: z.infer<typeof createInput>, output: unknown) =>
        `Created the AI co-worker ${nameOf(output) ?? input.name ?? input.title ?? input.template_id ?? ''}`.trim(),
      inputSchema: createInput,
      outputSchema: coworkerViewSchema,
      permission: { roles: ADMIN_ROLES },
      handler: async (ctx, input) => {
        const i = createInput.parse(input)
        const onEigenInference = (await aiSource()) === 'eigeninference'
        const refusal = onEigenInference ? eigenInferenceModelRefusal(i.model_id, await toolLocale(ctx)) : null
        if (refusal) throw refusal
        return presented(ctx, announced(
          (await service()).createCoworker(
            await actor(ctx),
            {
              templateId: i.template_id,
              name: i.name,
              title: i.title,
              lens: i.lens,
              accountabilities: i.accountabilities,
              modelId: onEigenInference ? runtime().models.recommendedChat('openrouter') : i.model_id,
              reportsToUserId: i.reports_to_user_id,
              reportsToUserIds: i.reports_to_user_ids,
              dailyCapUsd: i.daily_cap_usd,
              avatarPreset: i.avatar_preset,
              avatarSha256: i.avatar_sha256,
            },
            await deps(),
          ),
        ))
      },
    },
    {
      name: 'coworkers.avatar_upload',
      module: COWORKERS_MODULE_ID,
      summary:
        'Upload a custom AI co-worker avatar: an already cropped square PNG, JPEG or WebP (64–512 px, at most 1 MB) as base64; it is stored as WebP. Returns its sha256 (and image URL) to pass as avatar_sha256 to coworkers.create or coworkers.update; no co-worker changes until then.',
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: () => 'Uploaded an AI co-worker avatar',
      inputSchema: avatarUploadInput,
      outputSchema: z.object({ sha256: z.string(), image: z.string() }),
      permission: { roles: ADMIN_ROLES },
      handler: async (_ctx, input) => {
        const i = avatarUploadInput.parse(input)
        if (!/^[A-Za-z0-9+/]*={0,2}$/.test(i.image_base64)) throw toolError('invalid_input', coworkersMessages.t('coworkers_err_not_base64', await toolLocale(_ctx)))
        const staged = await runtime().avatars.stage(new Uint8Array(Buffer.from(i.image_base64, 'base64')), i.mime, await avatarStore())
        if (!staged.ok) throw toolError('invalid_input', staged.error)
        return { sha256: staged.sha256, image: avatarUrl(staged.sha256) }
      },
    },
    {
      name: 'coworkers.update',
      module: COWORKERS_MODULE_ID,
      summary:
        "Change an AI co-worker (only the fields given): name, title, lens, accountabilities, model_id (a chat model of the vetted pool; only on the company's own key, refused on eigenInference), daily_cap_usd, reports_to_user_id / reports_to_user_ids ([] or null = answers to the owner), avatar_preset / avatar_sha256 (null clears). Refuses a reporting cycle.",
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: (_input: z.infer<typeof updateInput>, output: unknown) => `Changed the AI co-worker ${nameOf(output) ?? ''}`.trim(),
      inputSchema: updateInput,
      outputSchema: coworkerViewSchema,
      permission: { roles: ADMIN_ROLES },
      handler: async (ctx, input) => {
        const i = updateInput.parse(input)
        const refusal = (await aiSource()) === 'eigeninference' ? eigenInferenceModelRefusal(i.model_id, await toolLocale(ctx)) : null
        if (refusal) throw refusal
        return presented(ctx, announced(
          (await service()).updateCoworker(
            await actor(ctx),
            {
              userId: i.user_id,
              name: i.name,
              title: i.title,
              lens: i.lens,
              accountabilities: i.accountabilities,
              modelId: i.model_id,
              reportsToUserId: i.reports_to_user_id,
              reportsToUserIds: i.reports_to_user_ids,
              dailyCapUsd: i.daily_cap_usd,
              avatarPreset: i.avatar_preset,
              avatarSha256: i.avatar_sha256,
            },
            await deps(),
          ),
        ))
      },
    },
    {
      name: 'coworkers.enable',
      module: COWORKERS_MODULE_ID,
      summary: 'Switch an AI co-worker on: it works again (answers, acts on its rhythm).',
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: (_input: z.infer<typeof byIdInput>, output: unknown) => `Switched on the AI co-worker ${nameOf(output) ?? ''}`.trim(),
      inputSchema: byIdInput,
      outputSchema: coworkerViewSchema,
      permission: { roles: ADMIN_ROLES },
      handler: async (ctx, input) =>
        presented(ctx, announced(
          (await service()).setCoworkerEnabled(await actor(ctx), { userId: byIdInput.parse(input).user_id, enabled: true }, await deps()),
        )),
    },
    {
      name: 'coworkers.disable',
      module: COWORKERS_MODULE_ID,
      summary: 'Switch an AI co-worker off: it does nothing until switched on again. Nothing is deleted.',
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: (_input: z.infer<typeof byIdInput>, output: unknown) => `Switched off the AI co-worker ${nameOf(output) ?? ''}`.trim(),
      inputSchema: byIdInput,
      outputSchema: coworkerViewSchema,
      permission: { roles: ADMIN_ROLES },
      handler: async (ctx, input) =>
        presented(ctx, announced(
          (await service()).setCoworkerEnabled(await actor(ctx), { userId: byIdInput.parse(input).user_id, enabled: false }, await deps()),
        )),
    },
    {
      name: COWORKERS_REMOVE_TOOL,
      module: COWORKERS_MODULE_ID,
      summary:
        'Remove an AI co-worker for good: it is switched off and leaves the members and the org chart; whoever reported to it reports to its manager. Everything it wrote stays (its messages, thoughts and costs keep their author). Waits for a person’s approval in every approval mode.',
      auditClass: 'mutate',
      approvalRisk: 'destructive',
      approvalAlways: true,
      activity: (_input: z.infer<typeof byIdInput>, output: unknown) => `Removed the AI co-worker ${nameOf(output) ?? ''}`.trim(),
      inputSchema: byIdInput,
      outputSchema: coworkerViewSchema,
      permission: { roles: ADMIN_ROLES },
      handler: async (ctx, input) =>
        presented(ctx, announced((await service()).removeCoworker(await actor(ctx), { userId: byIdInput.parse(input).user_id }, await deps()))),
    },
    {
      name: 'coworkers.runs',
      module: COWORKERS_MODULE_ID,
      summary:
        "An AI co-worker's recent turns, newest first (limit, default 20): what triggered it (mention | dm | assignment | rhythm | event), the thread (with a link), who asked, status (queued | running | done | failed | stopped), why it stopped (stop_reason), its cost in USD and its timings. Where a turn ran is hidden for a conversation you may not see.",
      auditClass: 'read',
      inputSchema: runsInput,
      outputSchema: z.object({ runs: z.array(runEntrySchema) }),
      permission: { roles: READ_ROLES },
      handler: async (ctx, input) => {
        const i = runsInput.parse(input)
        // An unknown id answers not_found, like coworkers.get.
        await (await service()).getCoworker((await deps()).store, i.user_id)
        const rows: CoworkerRunRow[] = await (await runs()).listForCoworker(i.user_id, i.limit ?? 20)
        const visible = await runLocations(ctx.principal, rows.flatMap((r) => (r.conversationId ? [r.conversationId] : [])))
        const { runEntry } = await import('./server/run-log')
        return { runs: rows.map((r) => runEntry(r, visible, ctx.principal.id)) }
      },
    },
    {
      name: 'coworkers.wait',
      module: COWORKERS_MODULE_ID,
      summary:
        'For AI co-workers, during their own turn: set the job aside until something comes, and get another turn in this same conversation then, with your note. for: reply (the next message here or comment on the task by someone else), mail_answer (a new mail in the thread of message_id, in a shared mailbox you read), sign_in (your browser handed back, after browser.request_sign_in) or date (until). until: at most 30 days ahead. A call that needs approval waits by itself.',
      auditClass: 'mutate',
      activity: (input: z.infer<typeof waitInput>) =>
        ({
          date: 'Set a job aside until a date',
          reply: 'Set a job aside until someone replies',
          mail_answer: 'Set a job aside until a mail is answered',
          sign_in: 'Set a job aside until someone signs it in to a website',
        })[input.for],
      inputSchema: waitInput,
      outputSchema: z.object({ jobId: z.string(), waitingFor: z.enum(COWORKER_WAIT_KINDS), until: z.string() }),
      permission: { roles: READ_ROLES },
      handler: async (ctx, input) => {
        const i = waitInput.parse(input)
        return (await jobService()).waitForJob(await jobs(), ctx, {
          kind: i.for,
          note: i.note,
          ...(i.until ? { until: new Date(i.until) } : {}),
          ...(i.message_id ? { messageId: i.message_id } : {}),
        })
      },
    },
    {
      name: 'coworkers.jobs_list',
      module: COWORKERS_MODULE_ID,
      summary:
        "An AI co-worker's open jobs: what each waits for (approval | reply | mail_answer | sign_in | date), since when, until when, its note to itself, and the thread or task. Where a job is, its note and its tool are hidden for a conversation or task you may not see. Stop one with coworkers.job_stop.",
      auditClass: 'read',
      inputSchema: byIdInput,
      outputSchema: z.object({ jobs: z.array(jobSchema) }),
      permission: { roles: READ_ROLES },
      handler: async (ctx, input) => {
        const id = byIdInput.parse(input).user_id
        await (await service()).getCoworker((await deps()).store, id)
        const rows = await (await jobs()).waits.listLive(id)
        const visible = await runLocations(ctx.principal, rows.flatMap((w) => (w.conversationId ? [w.conversationId] : [])))
        return { jobs: (await jobService()).jobEntries(rows, visible, ctx.principal.id) }
      },
    },
    {
      name: 'coworkers.job_stop',
      module: COWORKERS_MODULE_ID,
      summary:
        "Stop an AI co-worker's waiting job (job_id from coworkers.jobs_list): it waits for nothing any more and does not go on by itself, and the approvals it still asked for are turned down (approvalsLeftOpen: those that could not be). A turn that is running finishes. Owner and admins.",
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: () => "Stopped an AI co-worker's waiting job",
      inputSchema: jobStopInput,
      outputSchema: z.object({ jobId: z.string(), stopped: z.literal(true), approvalsLeftOpen: z.array(z.string()) }),
      permission: { roles: ADMIN_ROLES },
      handler: async (ctx, input) => (await jobService()).stopJob(await jobs(), await actor(ctx), ctx, jobStopInput.parse(input).job_id),
    },
    {
      name: 'coworkers.rhythm_list',
      module: COWORKERS_MODULE_ID,
      summary:
        "An AI co-worker's rhythms (scheduled check-ins): weekdays, time and time zone, the instruction, the conversation it posts in (hidden when you may not see it), whether it is on and when it runs next; and targets: the conversations a new rhythm of it can post in (it is a member, you can see them).",
      auditClass: 'read',
      inputSchema: rhythmListInput,
      outputSchema: z.object({
        rhythms: z.array(rhythmViewSchema),
        targets: z.array(z.object({ id: z.string(), title: z.string(), kind: z.enum(['channel', 'dm']) })),
      }),
      permission: { roles: READ_ROLES },
      handler: async (ctx, input) => {
        const id = rhythmListInput.parse(input).user_id
        const d = await rhythms()
        const svc = await rhythmService()
        return { rhythms: await svc.listRhythms(d, ctx.principal.id, id), targets: await svc.rhythmTargets(d, ctx.principal.id, id) }
      },
    },
    {
      name: 'coworkers.rhythm_create',
      module: COWORKERS_MODULE_ID,
      summary:
        'Give an AI co-worker a rhythm: on these weekdays at this time (time zone), it takes a turn and posts the instruction\'s result as a new message in conversation_id. The co-worker must be a member of that conversation. It always posts (no model decides whether). Owner and admins.',
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: (input: z.infer<typeof rhythmCreateInput>) => `Set up a rhythm for an AI co-worker: ${rhythmLine({ weekdays: input.weekdays, time: input.time, timeZone: input.time_zone })}`,
      inputSchema: rhythmCreateInput,
      outputSchema: rhythmViewSchema,
      permission: { roles: ADMIN_ROLES },
      handler: async (ctx, input) => {
        const i = rhythmCreateInput.parse(input)
        return (await rhythmService()).createRhythm(await rhythms(), await actor(ctx), {
          coworkerUserId: i.user_id,
          weekdays: i.weekdays,
          time: i.time,
          timeZone: i.time_zone,
          instruction: i.instruction,
          targetConversationId: i.conversation_id,
          enabled: i.enabled,
        })
      },
    },
    {
      name: 'coworkers.rhythm_update',
      module: COWORKERS_MODULE_ID,
      summary:
        "Change a co-worker's rhythm (only the fields given): weekdays, time, time_zone, instruction, conversation_id (it must be a member), enabled. A new schedule, or switching it back on, starts from now: no missed check-in is posted late.",
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: (_input: z.infer<typeof rhythmUpdateInput>, output: unknown) => {
        const r = output as RhythmView | undefined
        return r ? `Changed an AI co-worker's rhythm: ${rhythmLine(r)}${r.enabled ? '' : ' (off)'}` : "Changed an AI co-worker's rhythm"
      },
      inputSchema: rhythmUpdateInput,
      outputSchema: rhythmViewSchema,
      permission: { roles: ADMIN_ROLES },
      handler: async (ctx, input) => {
        const i = rhythmUpdateInput.parse(input)
        return (await rhythmService()).updateRhythm(await rhythms(), await actor(ctx), {
          id: i.rhythm_id,
          weekdays: i.weekdays,
          time: i.time,
          timeZone: i.time_zone,
          instruction: i.instruction,
          targetConversationId: i.conversation_id,
          enabled: i.enabled,
        })
      },
    },
    {
      name: 'coworkers.rhythm_delete',
      module: COWORKERS_MODULE_ID,
      summary: "Delete a co-worker's rhythm: it posts no more check-ins. Its past runs stay in the run log.",
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: () => "Deleted an AI co-worker's rhythm",
      inputSchema: rhythmByIdInput,
      outputSchema: z.object({ id: z.string(), deleted: z.literal(true) }),
      permission: { roles: ADMIN_ROLES },
      handler: async (ctx, input) => (await rhythmService()).deleteRhythm(await rhythms(), await actor(ctx), rhythmByIdInput.parse(input).rhythm_id),
    },
    {
      name: 'coworkers.rhythm_run_now',
      module: COWORKERS_MODULE_ID,
      summary:
        "Run a co-worker's rhythm now, outside its schedule: it takes the turn and posts in the rhythm's conversation; the schedule is unchanged. Returns the queued run (follow it in coworkers.runs).",
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: () => "Ran an AI co-worker's rhythm now",
      inputSchema: rhythmByIdInput,
      outputSchema: z.object({ run: runEntrySchema }),
      permission: { roles: ADMIN_ROLES },
      handler: async (ctx, input) => {
        const run = await (await rhythmService()).runRhythmNow(await rhythms(), await actor(ctx), rhythmByIdInput.parse(input).rhythm_id)
        const visible = await runLocations(ctx.principal, run.conversationId ? [run.conversationId] : [])
        const { runEntry } = await import('./server/run-log')
        return { run: runEntry(run, visible, ctx.principal.id) }
      },
    },
    {
      name: 'coworkers.needs_you',
      module: COWORKERS_MODULE_ID,
      summary:
        'Your "Needs you" rows from AI co-workers: their finished or stopped rhythm and assignment runs that you answer for or asked for, newest first, each with its run (status, stop reason, cost) and where to look (href). Acknowledge one with coworkers.notice_seen.',
      auditClass: 'read',
      inputSchema: emptyInput,
      outputSchema: z.object({
        notices: z.array(z.object({ run: runEntrySchema, coworker: z.object({ id: z.string(), name: z.string() }), at: z.string(), href: z.string() })),
      }),
      permission: { roles: READ_ROLES },
      handler: async (ctx) => ({ notices: await (await noticeService()).needsYouNotices(await notices(), ctx.principal.id) }),
    },
    {
      name: 'coworkers.notice_seen',
      module: COWORKERS_MODULE_ID,
      summary: 'Acknowledge one of your "Needs you" rows from an AI co-worker (run_id from coworkers.needs_you): it leaves your Needs you.',
      auditClass: 'mutate',
      activity: () => "Acknowledged an AI co-worker's result",
      inputSchema: noticeSeenInput,
      outputSchema: z.object({ runId: z.string(), seen: z.literal(true) }),
      permission: { roles: READ_ROLES },
      handler: async (ctx, input) => (await noticeService()).markNoticeSeen(await notices(), ctx.principal.id, noticeSeenInput.parse(input).run_id),
    },
    {
      name: 'coworkers.event_subscriptions_get',
      module: COWORKERS_MODULE_ID,
      summary:
        "Which company events an AI co-worker notices without being asked, each on or off: channel_message (a person's new message in a channel it is a member of, not mentioning it), shared_mail (a mail in a shared mailbox it reads), task_overdue (a task it has or gave), calendar (a new or changed event it may see), crm (a record a person made or changed). dailyRunLimit and runsToday: the runs it may start from them per day (UTC) and had today. And what became of the events it could be for in the last hour and day, by outcome (each event is routed once, one Clef call for every co-worker it could be for: observed = not its to act on, see decisions.log kind coworkers.event_mine; queued = it looked into it; skipped_run_limit when its runs for the day were used up; skipped_daily_cap when its own daily AI budget was spent; skipped_author_cap when the message author's daily AI budget was spent — the routing call is theirs; failed; skipped_rate_limit only in counts from before 2026-11-24, when an hourly limit existed).",
      auditClass: 'read',
      inputSchema: eventSubscriptionsGetInput,
      outputSchema: eventSubscriptionsSchema,
      permission: { roles: READ_ROLES },
      handler: async (_ctx, input) => (await eventService()).getEventSubscriptions(await events(), eventSubscriptionsGetInput.parse(input).user_id),
    },
    {
      name: 'coworkers.event_subscriptions_set',
      module: COWORKERS_MODULE_ID,
      summary:
        'Choose which company events an AI co-worker notices without being asked: event_kinds is the full new list (channel_message, shared_mail, task_overdue, calendar, crm; [] = none, the default). Clef decides once per event whose it is; that co-worker then looks into it in a run that can only read and prepare a mail draft, and Clef decides whether the person it answers to gets a message now, on their next working morning or not at all. That message may be about something only the co-worker can read (a shared mailbox, a record). daily_run_limit: how many such runs a day. Owner and admins.',
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: (input: z.infer<typeof eventSubscriptionsSetInput>) =>
        input.event_kinds.length > 0 ? `Set the events an AI co-worker notices: ${input.event_kinds.join(', ')}` : 'Switched off the events an AI co-worker notices',
      inputSchema: eventSubscriptionsSetInput,
      outputSchema: eventSubscriptionsSchema,
      permission: { roles: ADMIN_ROLES },
      handler: async (ctx, input) => {
        const i = eventSubscriptionsSetInput.parse(input)
        return (await eventService()).setEventSubscriptions(await events(), await actor(ctx), {
          userId: i.user_id,
          kinds: i.event_kinds,
          ...(i.daily_run_limit === undefined ? {} : { dailyRunLimit: i.daily_run_limit }),
        })
      },
    },
    {
      name: 'coworkers.matters_list',
      module: COWORKERS_MODULE_ID,
      summary:
        'What an AI co-worker noticed by itself, newest first, one matter per subject (mail thread, message thread, task, event, record): its kind, whether it is open or closed as not useful, when its person was told, and whether something still waits to be told. What it told is shown only to the person it told and to the co-worker itself. Close one with coworkers.matter_close.',
      auditClass: 'read',
      inputSchema: byIdInput,
      outputSchema: z.object({ matters: z.array(matterSchema) }),
      permission: { roles: READ_ROLES },
      handler: async (ctx, input) => ({
        matters: await (await matterService()).listMatters(await matters(), await actor(ctx), byIdInput.parse(input).user_id),
      }),
    },
    {
      name: 'coworkers.matter_close',
      module: COWORKERS_MODULE_ID,
      summary:
        'Not useful: an AI co-worker says nothing about this matter any more (matter_id from coworkers.matters_list). For the person it answers to, owner and admins, and the co-worker itself when that person says so.',
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: () => 'Closed something an AI co-worker noticed as not useful',
      inputSchema: matterCloseInput,
      outputSchema: z.object({ matterId: z.string(), closed: z.literal(true) }),
      permission: { roles: READ_ROLES },
      handler: async (ctx, input) => (await matterService()).closeMatter(await matters(), await actor(ctx), matterCloseInput.parse(input).matter_id),
    },
    {
      name: 'coworkers.procedure_list',
      module: COWORKERS_MODULE_ID,
      summary:
        'The procedures the AI co-workers share: how a kind of job is done here, written down after a finished one. Name, when to use it, whether it is on, its version and whether a person or a co-worker wrote that. Open one with coworkers.procedure_get.',
      auditClass: 'read',
      inputSchema: emptyInput,
      outputSchema: z.object({ procedures: z.array(procedureViewSchema) }),
      permission: { roles: READ_ROLES },
      handler: async () => ({ procedures: await (await procedureService()).listProcedures(await procedures()) }),
    },
    {
      name: 'coworkers.procedure_get',
      module: COWORKERS_MODULE_ID,
      summary:
        'One procedure (procedure_id from coworkers.procedure_list): when to use it, the steps, the pitfalls and how to check the result; include_versions adds every version. It is knowledge, never permission. A co-worker opens only what is switched on.',
      auditClass: 'read',
      inputSchema: procedureGetInput,
      outputSchema: z.object({ procedure: procedureDetailSchema, versions: z.array(procedureVersionSchema).optional(), note: z.string() }),
      permission: { roles: READ_ROLES },
      handler: async (ctx, input) => {
        const i = procedureGetInput.parse(input)
        const [d, svc] = [await procedures(), await procedureService()]
        const procedure = await svc.getProcedure(d, await actor(ctx), i.procedure_id)
        return { procedure, ...(i.include_versions ? { versions: await svc.procedureVersions(d, i.procedure_id) } : {}), note: PROCEDURE_NOTE }
      },
    },
    {
      name: 'coworkers.procedure_update',
      module: COWORKERS_MODULE_ID,
      summary:
        "Change a procedure's text: the fields given replace the current ones, as a new version (earlier ones stay). The co-workers no longer rewrite it by themselves afterwards. Every co-worker reads it: no personal data, names of customers, amounts or secrets. Owner and admins.",
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: () => "Changed one of the AI co-workers' procedures",
      inputSchema: procedureUpdateInput,
      outputSchema: procedureDetailSchema,
      permission: { roles: ADMIN_ROLES },
      handler: async (ctx, input) => {
        const i = procedureUpdateInput.parse(input)
        return (await procedureService()).updateProcedure(await procedures(), await actor(ctx), i.procedure_id, {
          ...(i.name === undefined ? {} : { name: i.name }),
          ...(i.when_to_use === undefined ? {} : { whenToUse: i.when_to_use }),
          ...(i.steps === undefined ? {} : { steps: i.steps }),
          ...(i.pitfalls === undefined ? {} : { pitfalls: i.pitfalls }),
          ...(i.how_to_check === undefined ? {} : { howToCheck: i.how_to_check }),
        })
      },
    },
    {
      name: 'coworkers.procedure_set_enabled',
      module: COWORKERS_MODULE_ID,
      summary: 'Switch a procedure off (no co-worker sees it, and none learns it again) or on. Owner and admins.',
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: (input: z.infer<typeof procedureSetEnabledInput>) => `Switched ${input.enabled ? 'on' : 'off'} one of the AI co-workers' procedures`,
      inputSchema: procedureSetEnabledInput,
      outputSchema: procedureDetailSchema,
      permission: { roles: ADMIN_ROLES },
      handler: async (ctx, input) => {
        const i = procedureSetEnabledInput.parse(input)
        return (await procedureService()).setProcedureEnabled(await procedures(), await actor(ctx), i.procedure_id, i.enabled)
      },
    },
    {
      name: 'coworkers.procedure_restore',
      module: COWORKERS_MODULE_ID,
      summary: 'Bring back an earlier version of a procedure (version from coworkers.procedure_get with include_versions), as a new version on top. Owner and admins.',
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: () => "Restored an earlier version of one of the AI co-workers' procedures",
      inputSchema: procedureRestoreInput,
      outputSchema: procedureDetailSchema,
      permission: { roles: ADMIN_ROLES },
      handler: async (ctx, input) => {
        const i = procedureRestoreInput.parse(input)
        return (await procedureService()).restoreProcedure(await procedures(), await actor(ctx), i.procedure_id, i.version)
      },
    },
    {
      name: 'org.chart',
      module: COWORKERS_MODULE_ID,
      summary:
        "The company's org chart: every member and AI co-worker with kind (human | coworker), role, title, accountabilities, who they report to, and for co-workers the person they answer to (nearest human up the chain, else the owner).",
      auditClass: 'read',
      inputSchema: emptyInput,
      outputSchema: z.object({ people: z.array(orgChartEntrySchema) }),
      permission: { roles: READ_ROLES },
      handler: async (ctx) => {
        const [chart, rule, rules] = await Promise.all([(await service()).orgChart((await deps()).store), privacy(ctx.principal.id), privacyRules()])
        return { people: rules.presentOrgChart(rule, chart.people) }
      },
    },
    {
      name: 'org.set_position',
      module: COWORKERS_MODULE_ID,
      summary:
        "Set a seat in the org chart: title (null clears it), accountabilities (the full new list), reports_to_user_id / reports_to_user_ids ([] or null = reports to nobody). Owner and admins set anyone's; a member sets only their own title and accountabilities. Refuses self-reporting and reporting cycles.",
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: (input: z.infer<typeof setPositionInput>, output: unknown) =>
        `Changed the org chart seat of ${(output as OrgChartEntry | undefined)?.name ?? input.user_id}`,
      inputSchema: setPositionInput,
      outputSchema: orgChartEntrySchema,
      permission: { roles: READ_ROLES },
      handler: async (ctx, input) => {
        const i = setPositionInput.parse(input)
        const seat = await (await service()).setOrgPosition(
          await actor(ctx),
          {
            userId: i.user_id,
            title: i.title,
            accountabilities: i.accountabilities,
            reportsToUserId: i.reports_to_user_id,
            reportsToUserIds: i.reports_to_user_ids,
          },
          await deps(),
        )
        return (await privacyRules()).presentOrgSeat(await privacy(ctx.principal.id), seat)
      },
    },
  ]
  // A refusal a person reads is said in the caller's language (a person: theirs; an agent or the CLI: the company's).
  return tools.map((t) => ({
    ...t,
    handler: async (ctx: ToolContext, input: unknown) => {
      try {
        return await t.handler(ctx, input)
      } catch (err) {
        throw inLocale(err, await toolLocale(ctx))
      }
    },
  }))
}

