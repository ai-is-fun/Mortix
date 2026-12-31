import type { Env } from './types.js'
import { HttpError } from './utils.js'

interface Migration {
  id: string
  statements: string[]
}

// 与 migrations/0001_init.sql 保持一致。
// 首次自动创建 D1 后，Worker 会在首个 /api/* 请求时自动建表，无需手动执行 migrations apply。
const MIGRATIONS: Migration[] = [
  {
    id: '001_initial_schema',
    statements: [
      `CREATE TABLE IF NOT EXISTS users (
        id            TEXT PRIMARY KEY,
        username      TEXT NOT NULL UNIQUE,
        display_name  TEXT,
        password_hash TEXT NOT NULL,
        role          TEXT NOT NULL DEFAULT 'user',
        status        TEXT NOT NULL DEFAULT 'active',
        created_at    INTEGER NOT NULL,
        updated_at    INTEGER NOT NULL,
        last_login_at INTEGER
      )`,
      `CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        user_id    TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        user_agent TEXT
      )`,
      'CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id)',
      `CREATE TABLE IF NOT EXISTS apps (
        id                TEXT PRIMARY KEY,
        visibility        TEXT NOT NULL DEFAULT 'protected',
        tags_json         TEXT NOT NULL DEFAULT '[]',
        created_at        INTEGER NOT NULL,
        updated_at        INTEGER NOT NULL,
        created_by        TEXT
      )`,
      `CREATE TABLE IF NOT EXISTS app_versions (
        id               TEXT PRIMARY KEY,
        app_id           TEXT NOT NULL,
        version          TEXT NOT NULL,
        manifest_json    TEXT NOT NULL,
        package_key      TEXT NOT NULL,
        package_size     INTEGER NOT NULL DEFAULT 0,
        package_sha256   TEXT NOT NULL,
        icon_key         TEXT,
        icon_content_type TEXT,
        is_current       INTEGER NOT NULL DEFAULT 1,
        status           TEXT NOT NULL DEFAULT 'published',
        created_at       INTEGER NOT NULL,
        created_by       TEXT,
        UNIQUE (app_id, version)
      )`,
      'CREATE INDEX IF NOT EXISTS idx_app_versions_app ON app_versions(app_id, is_current)',
      `CREATE TABLE IF NOT EXISTS app_grants (
        user_id    TEXT NOT NULL,
        app_id     TEXT NOT NULL,
        granted_by TEXT,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, app_id)
      )`,
      'CREATE INDEX IF NOT EXISTS idx_app_grants_app ON app_grants(app_id)',
      `CREATE TABLE IF NOT EXISTS sync_changes (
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
      )`,
      'CREATE INDEX IF NOT EXISTS idx_sync_changes_pull ON sync_changes(user_id, app_id, seq)',
      `CREATE TABLE IF NOT EXISTS sync_records (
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
      )`,
      'CREATE INDEX IF NOT EXISTS idx_sync_records_user_app ON sync_records(user_id, app_id)',
    ],
  },
  {
    id: '002_settings',
    statements: [
      `CREATE TABLE IF NOT EXISTS settings (
        key        TEXT PRIMARY KEY,
        value      TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
    ],
  },
  {
    id: '003_deploy_tokens',
    statements: [
      `CREATE TABLE IF NOT EXISTS deploy_tokens (
        id           TEXT PRIMARY KEY,
        user_id      TEXT NOT NULL,
        name         TEXT NOT NULL,
        token_hash   TEXT NOT NULL UNIQUE,
        token_prefix TEXT NOT NULL,
        created_at   INTEGER NOT NULL,
        last_used_at INTEGER
      )`,
      'CREATE INDEX IF NOT EXISTS idx_deploy_tokens_user ON deploy_tokens(user_id)',
    ],
  },
  {
    id: '004_launcher_order',
    statements: [
      `CREATE TABLE IF NOT EXISTS user_launcher_order (
        user_id    TEXT PRIMARY KEY,
        order_json TEXT NOT NULL DEFAULT '[]',
        updated_at INTEGER NOT NULL
      )`,
    ],
  },
  {
    id: '005_app_force_update',
    statements: [
      'ALTER TABLE apps ADD COLUMN force_update INTEGER NOT NULL DEFAULT 0',
    ],
  },
]

const readyDatabases = new WeakSet<D1Database>()
const initLocks = new WeakMap<D1Database, Promise<void>>()

export function getD1(env: Env): D1Database {
  if (!env.DB) {
    throw new HttpError(
      500,
      'D1 绑定 DB 不可用，请检查 wrangler.jsonc 的 d1_databases 配置并重新部署',
      'db_not_configured',
    )
  }
  return env.DB
}

async function runMigrations(db: D1Database): Promise<void> {
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
        id         TEXT PRIMARY KEY,
        applied_at INTEGER NOT NULL
      )`,
    )
    .run()

  const appliedRes = await db
    .prepare('SELECT id FROM schema_migrations')
    .all<{ id: string }>()
  const applied = new Set((appliedRes.results ?? []).map((row) => row.id))

  for (const migration of MIGRATIONS) {
    if (applied.has(migration.id)) continue
    // 并发首次请求下使用 IF NOT EXISTS，保证 DDL 幂等
    if (typeof db.batch === 'function') {
      await db.batch(migration.statements.map((sql) => db.prepare(sql)))
    } else {
      for (const sql of migration.statements) {
        await db.prepare(sql).run()
      }
    }
    await db
      .prepare('INSERT OR IGNORE INTO schema_migrations (id, applied_at) VALUES (?, ?)')
      .bind(migration.id, Date.now())
      .run()
  }
}

export async function ensureSchemaForDb(db: D1Database): Promise<void> {
  if (readyDatabases.has(db)) return

  let pending = initLocks.get(db)
  if (!pending) {
    pending = runMigrations(db)
      .then(() => {
        readyDatabases.add(db)
      })
      .finally(() => {
        initLocks.delete(db)
      })
    initLocks.set(db, pending)
  }
  await pending
}

export async function ensureSchema(env: Env): Promise<D1Database> {
  const db = getD1(env)
  await ensureSchemaForDb(db)
  return db
}
