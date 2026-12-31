import { describe, expect, it } from 'vitest'
import { ensureSchema, ensureSchemaForDb } from '../src/db.js'
import type { Env } from '../src/types.js'

class FakeD1 {
  applied = new Set<string>()
  executed: string[] = []

  prepare(sql: string) {
    const self = this
    const stmt = {
      sql,
      args: [] as unknown[],
      bind(...args: unknown[]) {
        stmt.args = args
        return stmt
      },
      async run() {
        self.executed.push(sql)
        if (sql.includes('INSERT OR IGNORE INTO schema_migrations')) {
          self.applied.add(String(stmt.args[0]))
        }
        return { success: true, meta: {} }
      },
      async all<T>() {
        self.executed.push(sql)
        if (sql.includes('SELECT id FROM schema_migrations')) {
          const results = Array.from(self.applied).map((id) => ({ id }))
          return { results: results as T[] }
        }
        return { results: [] as T[] }
      },
    }
    return stmt
  }

  async batch(statements: Array<{ sql: string }>) {
    for (const statement of statements) {
      this.executed.push(statement.sql)
    }
    return []
  }
}

describe('worker schema auto-migration', () => {
  it('creates all tables on first use and caches the ready state per isolate', async () => {
    const fake = new FakeD1()
    const db = fake as unknown as D1Database

    await ensureSchemaForDb(db)

    const ddl = fake.executed.filter((sql) => sql.includes('CREATE TABLE'))
    for (const table of [
      'users',
      'sessions',
      'apps',
      'app_versions',
      'app_grants',
      'sync_changes',
      'sync_records',
      'settings',
      'user_launcher_order',
      'schema_migrations',
    ]) {
      expect(ddl.some((sql) => sql.includes(`CREATE TABLE IF NOT EXISTS ${table}`))).toBe(true)
    }
    expect(fake.applied.has('001_initial_schema')).toBe(true)
    expect(fake.applied.has('002_settings')).toBe(true)
    expect(fake.applied.has('004_launcher_order')).toBe(true)
    expect(fake.applied.has('005_app_force_update')).toBe(true)
    expect(fake.executed.some((sql) => sql.includes('ALTER TABLE apps ADD COLUMN force_update'))).toBe(true)

    const executedCount = fake.executed.length
    await ensureSchemaForDb(db)
    expect(fake.executed.length).toBe(executedCount)
  })

  it('skips already applied migrations on a fresh isolate', async () => {
    const fake = new FakeD1()
    fake.applied.add('001_initial_schema')
    fake.applied.add('002_settings')

    await ensureSchemaForDb(fake as unknown as D1Database)

    expect(fake.executed.some((sql) => sql.includes('CREATE TABLE IF NOT EXISTS users'))).toBe(false)
    expect(fake.executed.some((sql) => sql.includes('CREATE TABLE IF NOT EXISTS settings'))).toBe(false)
  })

  it('throws a clear error when the D1 binding is missing', async () => {
    await expect(ensureSchema({} as Env)).rejects.toThrow(/D1 绑定 DB 不可用/)
  })
})
