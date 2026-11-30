-- 本地库全文检索索引（FTS5 外部内容模式）：
-- 加速 /api/library/search 按标题、番号、演员、标签、发行商的检索，
-- 避免大表下 LIKE '%...%' 全表扫描消耗 D1 Rows Read 配额。
-- 全部语句幂等，可安全在已有生产库上执行。

CREATE VIRTUAL TABLE IF NOT EXISTS data_records_fts USING fts5(
  title,
  code,
  actors,
  tags,
  publisher,
  content='data_records',
  content_rowid='rowid',
  tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS trg_data_records_fts_ai
AFTER INSERT ON data_records
BEGIN
  INSERT INTO data_records_fts(rowid, title, code, actors, tags, publisher)
  VALUES (new.rowid, new.title, new.code, new.actors, new.tags, new.publisher);
END;

CREATE TRIGGER IF NOT EXISTS trg_data_records_fts_ad
AFTER DELETE ON data_records
BEGIN
  INSERT INTO data_records_fts(data_records_fts, rowid, title, code, actors, tags, publisher)
  VALUES ('delete', old.rowid, old.title, old.code, old.actors, old.tags, old.publisher);
END;

CREATE TRIGGER IF NOT EXISTS trg_data_records_fts_au
AFTER UPDATE OF title, code, actors, tags, publisher ON data_records
BEGIN
  INSERT INTO data_records_fts(data_records_fts, rowid, title, code, actors, tags, publisher)
  VALUES ('delete', old.rowid, old.title, old.code, old.actors, old.tags, old.publisher);
  INSERT INTO data_records_fts(rowid, title, code, actors, tags, publisher)
  VALUES (new.rowid, new.title, new.code, new.actors, new.tags, new.publisher);
END;

INSERT INTO data_records_fts(data_records_fts) VALUES('rebuild');
