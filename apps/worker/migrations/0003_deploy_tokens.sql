-- 用户级 Deploy Token：用于在应用 GitHub CI 中直接上传/更新应用

CREATE TABLE IF NOT EXISTS deploy_tokens (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  name         TEXT NOT NULL,
  token_hash   TEXT NOT NULL UNIQUE,
  token_prefix TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  last_used_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_deploy_tokens_user ON deploy_tokens(user_id);
