import type { CoworkerLearnedSkill, CoworkerLearnedSkills, CoworkerLearnedText } from 'eigen-sdk/official'
import type { RunStep, RunStepStore } from './learned-skills'

/** Specs only: the core's learned skills and the runs' steps, in memory. */
export class MemoryLearnedSkills implements Pick<CoworkerLearnedSkills, 'list' | 'add' | 'improve'> {
  readonly rows: CoworkerLearnedSkill[] = []

  async list() {
    return this.rows.map((r) => ({ ...r }))
  }
  async add(_coworkerId: string, text: CoworkerLearnedText) {
    const id = `s${this.rows.length + 1}`
    this.rows.push({ ...text, id, version: 1, mayImprove: true })
    return id
  }
  async improve(_coworkerId: string, id: string, version: number, text: CoworkerLearnedText) {
    const row = this.rows.find((r) => r.id === id)
    if (!row || row.version !== version || !row.mayImprove) return false
    Object.assign(row, text, { version: version + 1 })
    return true
  }
}

export class MemoryRunSteps implements RunStepStore {
  readonly steps = new Map<string, readonly RunStep[]>()

  async saveSteps(runId: string, steps: readonly RunStep[]) {
    this.steps.set(runId, steps)
  }
  async stepsOf(runIds: readonly string[]) {
    return runIds.flatMap((id) => [...(this.steps.get(id) ?? [])])
  }
}
