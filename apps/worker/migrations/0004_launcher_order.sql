-- 每个用户保存自己的启动台应用排序
CREATE TABLE IF NOT EXISTS user_launcher_order (
  user_id    TEXT PRIMARY KEY,
  order_json TEXT NOT NULL DEFAULT '[]',
  updated_at INTEGER NOT NULL
);
