-- Mortix 管理中心 / 同步服务 初始数据结构

CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE,
  display_name  TEXT,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'user',      -- 'admin' | 'installer' | 'user'
  status        TEXT NOT NULL DEFAULT 'active',    -- 'active' | 'disabled'
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  last_login_at INTEGER
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  user_agent TEXT
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS apps (
  id                TEXT PRIMARY KEY,
  visibility        TEXT NOT NULL DEFAULT 'protected', -- 'public' | 'protected' | 'private'
  tags_json         TEXT NOT NULL DEFAULT '[]',
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL,
  created_by        TEXT
);

-- 版本表：当前只保留/发布最新版本，但结构已预留未来多版本能力
CREATE TABLE IF NOT EXISTS app_versions (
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
  status           TEXT NOT NULL DEFAULT 'published', -- 'published' | 'archived'
  created_at       INTEGER NOT NULL,
  created_by       TEXT,
  UNIQUE (app_id, version)
);

CREATE INDEX IF NOT EXISTS idx_app_versions_app ON app_versions(app_id, is_current);

-- 应用授权：protected 应用授予安装权限；private 应用授予可见 + 安装权限
CREATE TABLE IF NOT EXISTS app_grants (
  user_id    TEXT NOT NULL,
  app_id     TEXT NOT NULL,
  granted_by TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, app_id)
);

CREATE INDEX IF NOT EXISTS idx_app_grants_app ON app_grants(app_id);

-- 增量同步变更日志信封（服务端不解析 payload 业务结构）
CREATE TABLE IF NOT EXISTS sync_changes (
  seq         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     TEXT NOT NULL,
  app_id      TEXT NOT NULL,
  collection  TEXT NOT NULL,
  record_id   TEXT NOT NULL,
  rev         INTEGER NOT NULL,
  op          TEXT NOT NULL,                       -- 'upsert' | 'delete'
  payload     TEXT,
  updated_at  INTEGER NOT NULL,
  client_id   TEXT NOT NULL,
  event_id    TEXT NOT NULL,
  UNIQUE (user_id, event_id)
);

CREATE INDEX IF NOT EXISTS idx_sync_changes_pull ON sync_changes(user_id, app_id, seq);

-- 当前最新态快照（便于导出 / 未来对接 ERP，不用回放日志）
CREATE TABLE IF NOT EXISTS sync_records (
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

CREATE INDEX IF NOT EXISTS idx_sync_records_user_app ON sync_records(user_id, app_id);
