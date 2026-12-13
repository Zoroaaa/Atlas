-- 0019: 推荐候选召回的部分索引
--
-- findJavCandidatesBySeeds 需要在「JAV + active + 详情完整 + 有番号」集合内按
-- last_updated_at 倒序取最近 N 条候选。没有该索引时 SQLite 只能以 FTS 为驱动表，
-- 把全部命中行回表后再整体排序，生产单次读取约 3 万行。
-- 约束：索引的 WHERE 必须与查询的过滤条件逐字一致，SQLite 才会把它用于排序与提前终止。
-- 全部语句幂等，可在已有生产库上重复执行。
CREATE INDEX IF NOT EXISTS idx_data_records_jav_recent
  ON data_records(last_updated_at DESC)
  WHERE record_type = 'jav' AND status = 'active' AND detail_completed = 1 AND code IS NOT NULL;
