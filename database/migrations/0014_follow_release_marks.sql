-- 0014: 即将发售提醒的按用户去重标记
-- 说明：同一用户、同一作品、同一提醒节点（T-7 / T-3 / T-1）只提醒一次；
-- 合并推送后不再依赖 notifications.dedup_key 里的单作品记录。

CREATE TABLE IF NOT EXISTS follow_release_marks (
    user_id TEXT NOT NULL,
    work_key TEXT NOT NULL,                     -- <watch_key>:<作品 code>
    days_left INTEGER NOT NULL,                 -- 7 / 3 / 1
    notified_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, work_key, days_left),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_follow_release_marks_notified
    ON follow_release_marks(notified_at);
