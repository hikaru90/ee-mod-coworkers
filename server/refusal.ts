import type { Locale } from 'eigen-sdk/official'
import { CoworkerError, isCoworkerError, type CoworkerErrorCode } from '../published/errors'
import { coworkersMessages, type CoworkersMessageKey } from '../messages'

type Params = Record<string, string | number>
type Said = { key: CoworkersMessageKey; params?: Params }

/**
 * A co-workers refusal a person reads: its English sentence (the message, as before) plus the catalog
 * key it came from, so the tool boundary says it again in the caller's language ({@link inLocale}).
 */
export function refuse(code: CoworkerErrorCode, key: CoworkersMessageKey, params?: Params): CoworkerError {
  return Object.assign(new CoworkerError(code, coworkersMessages.t(key, 'en', params)), { said: { key, params } satisfies Said })
}

/** The same refusal in the reader's language; any other error unchanged. */
export function inLocale(err: unknown, locale: Locale): unknown {
  if (!isCoworkerError(err)) return err
  const said = (err as CoworkerError & { said?: Said }).said
  if (!said) return err
  return Object.assign(new CoworkerError(err.code, coworkersMessages.t(said.key, locale, said.params)), { said })
}
