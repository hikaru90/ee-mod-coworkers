import type { ModuleAiSource as SlotSource } from 'eigen-sdk/official'
import { coworkersHost } from './host'
import { chatModelOption, type ChatModelOption } from '../published/model-family'

/**
 * The models a co-worker may be given in the forms (wish cd140a7a, 2026-11-28): none on
 * eigenInference, which runs every co-worker on the pool's chat pick and names no model; every
 * chat model of its provider on the company's own key (owner, 2026-12-22). coworkers.create / update refuse a model_id on
 * eigenInference the same way (modules/coworkers/tools.ts).
 */
export async function coworkerModelOptions(
  source: SlotSource,
  chatModels: () => Promise<Array<{ id: string; note: string; recommended: boolean }>>,
): Promise<ChatModelOption[]> {
  return source === 'eigeninference' ? [] : (await chatModels()).map(chatModelOption)
}

/** The live company's options (Settings → AI decides the source). */
export async function liveCoworkerModelOptions(): Promise<ChatModelOption[]> {
  const runtime = coworkersHost()
  return coworkerModelOptions(await runtime.aiSource(), () => runtime.models.coworkerChatModels())
}
