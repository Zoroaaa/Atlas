-- JavDB 同步执行日志：每轮抓取一条，detail 存各通道结果（JSON）
CREATE TABLE IF NOT EXISTS javdb_sync_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job TEXT NOT NULL,
  status TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  duration_ms INTEGER,
  items INTEGER NOT NULL DEFAULT 0,
  message TEXT,
  detail TEXT
);

CREATE INDEX IF NOT EXISTS idx_javdb_sync_log_started ON javdb_sync_log (started_at DESC);
CREATE INDEX IF NOT EXISTS idx_javdb_sync_log_job ON javdb_sync_log (job, started_at DESC);
