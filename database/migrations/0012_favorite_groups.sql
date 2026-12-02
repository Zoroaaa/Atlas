-- 0012: 收藏分组
-- 说明：分组元数据与「收藏 → 分组」归属拆成两张表，不改 user_favorites 既有结构。
-- 约束：仅使用 CREATE ... IF NOT EXISTS，全新库与已升级库均可重复执行。
-- 归属表以 favorite_id 为主键，一件收藏最多属于一个分组；分组被删除时归属行级联清理，
-- 收藏本身保留并回到「未分组」。

CREATE TABLE IF NOT EXISTS user_favorite_groups (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL CHECK (length(trim(name)) > 0),
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
);

-- 同一用户不允许同名分组（忽略大小写），避免出现两个「默认」难以区分
CREATE UNIQUE INDEX IF NOT EXISTS idx_favorite_groups_user_name
    ON user_favorite_groups(user_id, name COLLATE NOCASE);

CREATE INDEX IF NOT EXISTS idx_favorite_groups_user_order
    ON user_favorite_groups(user_id, sort_order, created_at);

CREATE TABLE IF NOT EXISTS user_favorite_group_items (
    favorite_id TEXT PRIMARY KEY,
    group_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (favorite_id) REFERENCES user_favorites (id) ON DELETE CASCADE,
    FOREIGN KEY (group_id) REFERENCES user_favorite_groups (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_favorite_group_items_user_group
    ON user_favorite_group_items(user_id, group_id);

CREATE INDEX IF NOT EXISTS idx_favorite_group_items_group
    ON user_favorite_group_items(group_id);

CREATE TRIGGER IF NOT EXISTS update_favorite_groups_timestamp
    AFTER UPDATE ON user_favorite_groups
    FOR EACH ROW
    BEGIN
        UPDATE user_favorite_groups SET updated_at = strftime('%s', 'now') * 1000 WHERE id = NEW.id;
    END;
