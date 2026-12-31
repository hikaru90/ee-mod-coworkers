import { readFileSync } from 'node:fs'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import type { CoworkersDb } from './db'

/**
 * Specs only: the module's own tables in a schema of their own. The adopted ones are copied from the
 * test database (without foreign keys), then the module's migrations run as they ship.
 */
const ADOPTED = ['coworker_run', 'coworker_event_subscription', 'coworker_event_route', 'coworker_event_observation']
const MIGRATIONS = ['0001_coworker_wait.sql', '0002_noticing.sql', '0003_procedures.sql', '0005_procedures_are_skills.sql']

export async function moduleSchema(url: string, name: string): Promise<{ sql: postgres.Sql; db: CoworkersDb; drop(): Promise<void> }> {
  const schema = `${name}_${process.pid}`
  const setup = postgres(url, { max: 1, onnotice: () => {} })
  await setup.unsafe(`create schema ${schema}; ${ADOPTED.map((t) => `create table ${schema}.${t} (like public.${t} including all)`).join('; ')}`)
  await setup.end()
  const sql = postgres(url, { max: 4, onnotice: () => {}, connection: { search_path: schema } })
  for (const file of MIGRATIONS) {
    for (const statement of readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8').split('--> statement-breakpoint')) await sql.unsafe(statement)
  }
  return {
    sql,
    db: drizzle(sql) as unknown as CoworkersDb,
    drop: async () => {
      await sql.unsafe(`drop schema if exists ${schema} cascade`)
      await sql.end()
    },
  }
}
