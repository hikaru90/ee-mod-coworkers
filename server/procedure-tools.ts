import type { OfficialModuleContext, ToolContext } from 'eigen-sdk/official'

/**
 * coworkers.procedure_*: the old names of what is a skill now, kept until their deprecation ends (the
 * core's contracts/deprecations.ts). Each one asks the core's skills.* tools as its own caller, so who may
 * read and change what is decided there. A skill has one text: it stands in `steps`, the two other fields
 * are empty, and what is written into them goes below it.
 */

type SkillItem = { id: string; name: string; whenToUse: string; enabled: boolean; learned: boolean; coworkersOnly: boolean; version: number; writtenBy: string; updatedAt: string }
type SkillVersion = { version: number; name: string; whenToUse: string; writtenBy: string; replacedAt: string }
type Opened = { text: string; next: number | null; note: string; details: SkillItem }

export type ProcedurePatch = { name?: string; when_to_use?: string; steps?: string; pitfalls?: string; how_to_check?: string }

const by = (writer: string) => (writer === 'person' ? ('person' as const) : ('coworker' as const))
const viewOf = (s: SkillItem) => ({ id: s.id, name: s.name, whenToUse: s.whenToUse, enabled: s.enabled || s.coworkersOnly, version: s.version, by: by(s.writtenBy), updatedAt: s.updatedAt })
const words = (text: string) => ({ steps: text, pitfalls: '', howToCheck: '' })

export function procedureTools(registry: OfficialModuleContext['registry'], ctx: ToolContext) {
  const run = async <T>(tool: string, input: unknown) => (await registry.execute(tool, input, { principal: ctx.principal, requestId: ctx.requestId })) as T
  async function open(id: string, version?: number): Promise<Opened> {
    let text = ''
    for (let from = 0; ; ) {
      const part = await run<Opened>('skills.open', { skill_id: id, from, ...(version === undefined ? {} : { version }) })
      text += part.text
      if (part.next === null) return { ...part, text }
      from = part.next
    }
  }
  async function detail(id: string) {
    const { text, details, note } = await open(id)
    return { procedure: { ...viewOf(details), ...words(text) }, note }
  }

  return {
    list: async () => ({ procedures: (await run<{ skills: SkillItem[] }>('skills.list', {})).skills.filter((s) => s.learned).map(viewOf) }),

    async get(id: string, withVersions: boolean) {
      const { procedure, note } = await detail(id)
      if (!withVersions) return { procedure, note }
      const { versions } = await run<{ versions: SkillVersion[] }>('skills.versions', { skill_id: id })
      const { name, whenToUse, version, updatedAt } = procedure
      const earlier = await Promise.all(
        // A text was written when the one before it was replaced; of the first only its end is known.
        versions.map(async (v, i) => ({ version: v.version, by: by(v.writtenBy), at: versions[i + 1]?.replacedAt ?? v.replacedAt, name: v.name, whenToUse: v.whenToUse, ...words((await open(id, v.version)).text) })),
      )
      return { procedure, versions: [{ version, by: procedure.by, at: versions[0]?.replacedAt ?? updatedAt, name, whenToUse, ...words(procedure.steps) }, ...earlier], note }
    },

    async update(id: string, { name, when_to_use, steps, pitfalls, how_to_check }: ProcedurePatch) {
      const below = [pitfalls, how_to_check].filter((t) => t?.trim())
      const instructions = steps === undefined && below.length === 0 ? undefined : [steps ?? (await open(id)).text, ...below].join('\n\n')
      await run('skills.update', {
        skill_id: id,
        ...(name === undefined ? {} : { name }),
        ...(when_to_use === undefined ? {} : { when_to_use }),
        ...(instructions === undefined ? {} : { instructions }),
      })
      return (await detail(id)).procedure
    },

    async setEnabled(id: string, enabled: boolean) {
      await run('skills.set_enabled', { skill_id: id, enabled })
      return (await detail(id)).procedure
    },

    async restore(id: string, version: number) {
      await run('skills.restore', { skill_id: id, version })
      return (await detail(id)).procedure
    },
  }
}
