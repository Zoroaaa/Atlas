-- Atlas 数据库迁移 0018 · 在线播放平台
--
-- owner_id IS NULL 为系统平台（管理员维护，所有用户可见），否则为用户私有平台（仅本人可见）。
-- category 预留内容类别维度：当前只有 jav，后续其它搜索类别接入时直接复用本表。
-- 本表为新建表，下列默认平台使用 INSERT OR IGNORE，不会覆盖任何已调整的线上配置。

CREATE TABLE IF NOT EXISTS "play_platforms" (
    id TEXT PRIMARY KEY,
    category TEXT NOT NULL DEFAULT 'jav',
    name TEXT NOT NULL,
    url_template TEXT NOT NULL,
    trailing_slash INTEGER NOT NULL DEFAULT 0,
    display_order INTEGER NOT NULL DEFAULT 999,
    is_active INTEGER NOT NULL DEFAULT 1,
    owner_id TEXT REFERENCES users (id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_play_platforms_visible
    ON play_platforms(category, owner_id, is_active, display_order);

-- 现有前端硬编码的 6 个平台转为系统平台，保持原有展示顺序
INSERT OR IGNORE INTO "play_platforms" ("id", "category", "name", "url_template", "trailing_slash", "display_order", "is_active", "owner_id", "created_at", "updated_at") VALUES
    ('missav', 'jav', 'MissAV', 'https://missav.ws/cn/search/{code}', 0, 1, 1, NULL, CAST(strftime('%s', 'now') AS INTEGER) * 1000, CAST(strftime('%s', 'now') AS INTEGER) * 1000),
    ('supjav', 'jav', 'SupJav', 'https://supjav.com/zh/?s={code}', 0, 2, 1, NULL, CAST(strftime('%s', 'now') AS INTEGER) * 1000, CAST(strftime('%s', 'now') AS INTEGER) * 1000),
    ('njavtv', 'jav', 'NJAVTV', 'https://njavtv.com/cn/search/{code}', 0, 3, 1, NULL, CAST(strftime('%s', 'now') AS INTEGER) * 1000, CAST(strftime('%s', 'now') AS INTEGER) * 1000),
    ('123av', 'jav', '123AV', 'https://123av.com/cn/search?keyword={code}', 0, 4, 1, NULL, CAST(strftime('%s', 'now') AS INTEGER) * 1000, CAST(strftime('%s', 'now') AS INTEGER) * 1000),
    ('javguru', 'jav', 'JavGuru', 'https://jav.guru/?s={code}', 0, 5, 1, NULL, CAST(strftime('%s', 'now') AS INTEGER) * 1000, CAST(strftime('%s', 'now') AS INTEGER) * 1000),
    ('jable', 'jav', 'Jable', 'https://jable.tv/search/{code}/', 1, 6, 1, NULL, CAST(strftime('%s', 'now') AS INTEGER) * 1000, CAST(strftime('%s', 'now') AS INTEGER) * 1000);
