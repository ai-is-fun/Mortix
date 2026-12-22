import { describe, expect, it } from 'vitest'
import { handleSyncPush } from '../src/sync.js'
import type { AuthUser, Env } from '../src/types.js'

let nodeSqlite: typeof import('node:sqlite') | null = null
try {
  nodeSqlite = await import('node:sqlite')
} catch {
  nodeSqlite = null
}

interface SqliteStatement {
  all(...params: unknown[]): Record<string, unknown>[]
  run(...params: unknown[]): { changes: number; lastInsertRowid: number | bigint }
}

interface SqliteDb {
  exec(sql: string): void
  prepare(sql: string): SqliteStatement
}

const SCHEMA_SQL = `
CREATE TABLE sync_changes (
  seq         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     TEXT NOT NULL,
  app_id      TEXT NOT NULL,
  collection  TEXT NOT NULL,
  record_id   TEXT NOT NULL,
  rev         INTEGER NOT NULL,
  op          TEXT NOT NULL,
  payload     TEXT,
  updated_at  INTEGER NOT NULL,
  client_id   TEXT NOT NULL,
  event_id    TEXT NOT NULL,
  UNIQUE (user_id, event_id)
);
CREATE TABLE sync_records (
  user_id     TEXT NOT NULL,
  app_id      TEXT NOT NULL,
  collection  TEXT NOT NULL,
  record_id   TEXT NOT NULL,
  rev         INTEGER NOT NULL,
  deleted     INTEGER NOT NULL DEFAULT 0,
  payload     TEXT,
  updated_seq INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  client_id   TEXT,
  PRIMARY KEY (user_id, app_id, collection, record_id)
);
`

class FakeD1Statement {
  readonly sql: string
  private args: unknown[] = []

  constructor(
    private readonly owner: FakeD1,
    sql: string,
  ) {
    this.sql = sql
  }

  bind(...args: unknown[]): FakeD1Statement {
    this.args = args
    return this
  }

  private sqliteArgs(): unknown[] {
    return this.args.map((value) => (value === undefined ? null : value))
  }

  executeSync(): Record<string, unknown> {
    const prepared = this.owner.db.prepare(this.sql)
    if (/^\s*SELECT/i.test(this.sql)) {
      return { results: prepared.all(...this.sqliteArgs()), success: true, meta: {} }
    }
    const result = prepared.run(...this.sqliteArgs())
    return {
      results: [],
      success: true,
      meta: { changes: result.changes, last_row_id: Number(result.lastInsertRowid) },
    }
  }

  async all<T>(): Promise<{ results: T[]; success: true; meta: Record<string, never> }> {
    this.owner.singleQueries += 1
    const result = this.executeSync()
    return { results: result.results as T[], success: true, meta: {} }
  }

  async first<T>(): Promise<T | null> {
    this.owner.singleQueries += 1
    const result = this.executeSync()
    const rows = result.results as T[]
    return rows[0] ?? null
  }

  async run(): Promise<{ success: true; meta: Record<string, unknown> }> {
    this.owner.singleQueries += 1
    const result = this.executeSync()
    return { success: true, meta: result.meta as Record<string, unknown> }
  }
}

class FakeD1 {
  batchCalls = 0
  singleQueries = 0

  constructor(readonly db: SqliteDb) {}

  prepare(sql: string): FakeD1Statement {
    return new FakeD1Statement(this, sql)
  }

  async batch(statements: FakeD1Statement[]): Promise<Record<string, unknown>[]> {
    this.batchCalls += 1
    return statements.map((statement) => statement.executeSync())
  }
}

const user: AuthUser = {
  id: 'usr_test',
  username: 'tester',
  displayName: 'Tester',
  role: 'user',
  status: 'active',
  createdAt: 0,
  lastLoginAt: null,
}

interface PushChangeInput {
  eventId: string
  collection: string
  recordId: string
  baseRev?: number
  rev?: number
  op: 'upsert' | 'delete'
  payload?: unknown
  updatedAt?: number
}

interface PushResponseData {
  ok: boolean
  acceptedEventIds: string[]
  accepted: Array<{
    eventId: string
    collection: string
    recordId: string
    op: 'upsert' | 'delete'
    rev: number
    seq: number
    duplicate?: boolean
  }>
  conflicts: Array<{
    eventId: string
    serverSeq: number
    serverRecord: {
      collection: string
      recordId: string
      rev: number
      deleted: boolean
      payload: unknown
    }
  }>
  serverSeq: number
}

function createEnv(): { fake: FakeD1; env: Env } {
  const sqlite = new nodeSqlite!.DatabaseSync(':memory:')
  sqlite.exec(SCHEMA_SQL)
  const fake = new FakeD1(sqlite as unknown as SqliteDb)
  return { fake, env: { DB: fake as unknown as D1Database } as unknown as Env }
}

async function pushChanges(
  env: Env,
  changes: PushChangeInput[],
  appId = 'mortix-daybook',
): Promise<{ status: number; data: PushResponseData }> {
  const request = new Request('https://example.com/api/sync/push', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ appId, clientId: 'cli_test', changes }),
  })
  const response = await handleSyncPush(request, env, user)
  return { status: response.status, data: (await response.json()) as PushResponseData }
}

describe.skipIf(!nodeSqlite)('worker sync push batching', () => {
  it('accepts hundreds of fine-grained changes with batched D1 calls', async () => {
    const { fake, env } = createEnv()
    const changes: PushChangeInput[] = Array.from({ length: 250 }, (_, index) => ({
      eventId: `evt_${index + 1}`,
      collection: 'customer_transactions',
      recordId: `tx_${index + 1}`,
      baseRev: 0,
      rev: 1,
      op: 'upsert',
      payload: { id: `tx_${index + 1}`, customerId: 'c_1', amount: index + 1 },
      updatedAt: 1_700_000_000_000 + index,
    }))

    const { status, data } = await pushChanges(env, changes)

    expect(status).toBe(200)
    expect(data.ok).toBe(true)
    expect(data.accepted).toHaveLength(250)
    expect(data.accepted.map((item) => item.seq)).toEqual(
      Array.from({ length: 250 }, (_, index) => index + 1),
    )
    expect(data.acceptedEventIds).toEqual(changes.map((change) => change.eventId))
    expect(data.serverSeq).toBe(250)
    // 1 次批量读取 + 3 次批量写入（每批 100 条），没有逐条查询
    expect(fake.singleQueries).toBe(0)
    expect(fake.batchCalls).toBe(4)

    expect(sqliteCount(fake, 'SELECT COUNT(*) AS count FROM sync_records')).toBe(250)
    expect(sqliteCount(fake, 'SELECT COUNT(*) AS count FROM sync_changes')).toBe(250)
  })

  it('treats repeated pushes as idempotent without rewriting records', async () => {
    const { fake, env } = createEnv()
    const changes: PushChangeInput[] = [
      {
        eventId: 'evt_same',
        collection: 'customers',
        recordId: 'c_1',
        baseRev: 0,
        rev: 1,
        op: 'upsert',
        payload: { name: '客户 A' },
      },
    ]

    const first = await pushChanges(env, changes)
    expect(first.data.accepted[0]).toMatchObject({ eventId: 'evt_same', rev: 1, seq: 1 })

    const batchesAfterFirst = fake.batchCalls
    const second = await pushChanges(env, changes)
    expect(second.data.accepted[0]).toMatchObject({
      eventId: 'evt_same',
      rev: 1,
      seq: 1,
      duplicate: true,
    })
    expect(second.data.serverSeq).toBe(1)
    // 第二次全部命中幂等分支，只需一次批量读取
    expect(fake.batchCalls).toBe(batchesAfterFirst + 1)
    expect(sqliteCount(fake, 'SELECT COUNT(*) AS count FROM sync_changes')).toBe(1)
    expect(sqliteCount(fake, 'SELECT COUNT(*) AS count FROM sync_records')).toBe(1)
  })

  it('returns conflicts with the current server record', async () => {
    const { fake, env } = createEnv()
    await pushChanges(env, [
      {
        eventId: 'evt_v1',
        collection: 'customers',
        recordId: 'c_1',
        baseRev: 0,
        rev: 1,
        op: 'upsert',
        payload: { name: '服务端版本' },
        updatedAt: 1_700_000_000_000,
      },
    ])

    const { data } = await pushChanges(env, [
      {
        eventId: 'evt_stale',
        collection: 'customers',
        recordId: 'c_1',
        baseRev: 0,
        rev: 1,
        op: 'upsert',
        payload: { name: '本地旧版本' },
      },
    ])

    expect(data.accepted).toHaveLength(0)
    expect(data.conflicts).toHaveLength(1)
    expect(data.conflicts[0]).toMatchObject({
      eventId: 'evt_stale',
      serverSeq: 1,
      serverRecord: {
        collection: 'customers',
        recordId: 'c_1',
        rev: 1,
        deleted: false,
        payload: { name: '服务端版本' },
      },
    })
    expect(sqliteCount(fake, 'SELECT COUNT(*) AS count FROM sync_changes')).toBe(1)
  })

  it('keeps sequential updates and stale conflicts consistent within one batch', async () => {
    const { fake, env } = createEnv()
    const { data } = await pushChanges(env, [
      {
        eventId: 'evt_a',
        collection: 'customers',
        recordId: 'c_1',
        baseRev: 0,
        rev: 1,
        op: 'upsert',
        payload: { name: '第一版' },
      },
      {
        eventId: 'evt_b',
        collection: 'customers',
        recordId: 'c_1',
        baseRev: 1,
        rev: 2,
        op: 'upsert',
        payload: { name: '第二版' },
      },
      {
        eventId: 'evt_stale',
        collection: 'customers',
        recordId: 'c_1',
        baseRev: 0,
        rev: 9,
        op: 'upsert',
        payload: { name: '过期版本' },
      },
    ])

    expect(data.accepted.map((item) => [item.eventId, item.rev, item.seq])).toEqual([
      ['evt_a', 1, 1],
      ['evt_b', 2, 2],
    ])
    expect(data.conflicts).toHaveLength(1)
    expect(data.conflicts[0]).toMatchObject({
      eventId: 'evt_stale',
      serverSeq: 2,
      serverRecord: { rev: 2, payload: { name: '第二版' } },
    })

    const latest = sqliteRows(fake, 'SELECT rev, deleted, payload FROM sync_records WHERE record_id = ?', [
      'c_1',
    ])
    expect(latest).toHaveLength(1)
    expect(latest[0]).toMatchObject({ rev: 2, deleted: 0, payload: JSON.stringify({ name: '第二版' }) })
  })

  it('applies deletes with revision checks', async () => {
    const { fake, env } = createEnv()
    await pushChanges(env, [
      {
        eventId: 'evt_create',
        collection: 'customer_transactions',
        recordId: 'tx_1',
        baseRev: 0,
        rev: 1,
        op: 'upsert',
        payload: { id: 'tx_1', amount: 10 },
      },
    ])

    const { data } = await pushChanges(env, [
      {
        eventId: 'evt_delete',
        collection: 'customer_transactions',
        recordId: 'tx_1',
        baseRev: 1,
        rev: 2,
        op: 'delete',
      },
    ])

    expect(data.accepted[0]).toMatchObject({ eventId: 'evt_delete', op: 'delete', rev: 2, seq: 2 })
    const rows = sqliteRows(fake, 'SELECT rev, deleted, payload FROM sync_records WHERE record_id = ?', [
      'tx_1',
    ])
    expect(rows[0]).toMatchObject({ rev: 2, deleted: 1, payload: null })
  })
})

function sqliteCount(fake: FakeD1, sql: string): number {
  const rows = sqliteRows(fake, sql)
  return Number(rows[0]?.count ?? 0)
}

function sqliteRows(
  fake: FakeD1,
  sql: string,
  params: unknown[] = [],
): Record<string, unknown>[] {
  return fake.db.prepare(sql).all(...params)
}
