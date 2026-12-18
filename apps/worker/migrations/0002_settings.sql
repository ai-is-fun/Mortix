-- 管理员通过管理中心覆盖的系统设置（不存在时回退到环境变量默认值）

CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
