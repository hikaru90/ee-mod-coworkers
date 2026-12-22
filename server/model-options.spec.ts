import { describe, expect, it } from 'vitest'
import { coworkerModelOptions } from './model-options'

/** The chat models on offer come from the host (agentRuntimeOf(ctx).models.coworkerChatModels); a double here. */
const offered = async () => [
  { id: '~deepseek/deepseek-flash-latest', note: 'fast', recommended: true },
  { id: 'gpt-5', note: '', recommended: false },
]

describe('coworkerModelOptions (wish cd140a7a)', () => {
  it('offers no model on eigenInference', async () => {
    expect(await coworkerModelOptions('eigeninference', offered)).toEqual([])
  })
  it("offers every chat model of the provider on the company's own key, one that names no maker too", async () => {
    const options = await coworkerModelOptions('byok', offered)
    expect(options.map((o) => [o.id, o.family])).toEqual([
      ['~deepseek/deepseek-flash-latest', 'DeepSeek'],
      ['gpt-5', null],
    ])
  })
})
