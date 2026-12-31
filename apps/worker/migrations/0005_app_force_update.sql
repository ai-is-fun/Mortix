-- 管理员在管理中心按应用开启强制更新（应用侧无需在清单中声明）
ALTER TABLE apps ADD COLUMN force_update INTEGER NOT NULL DEFAULT 0;
