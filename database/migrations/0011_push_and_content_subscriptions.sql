-- 0011: Web Push 订阅、按类型推送偏好、关键词/系列/制作商订阅
-- 说明：全部 IF NOT EXISTS，迁移可重复执行；不修改 0005 的既有通知表结构。

CREATE TABLE IF NOT EXISTS push_subscriptions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    endpoint TEXT NOT NULL UNIQUE,              -- 浏览器推送端点，同一浏览器只保留一条
    p256dh TEXT NOT NULL,                       -- 订阅公钥（base64url）
    auth TEXT NOT NULL,                         -- 认证密钥（base64url）
    user_agent TEXT,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER,                       -- 最近一次成功推送
    fail_count INTEGER NOT NULL DEFAULT 0,      -- 连续失败次数，成功推送清零
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON push_subscriptions(user_id);

-- Web Push 按类型开关：默认关闭，避免没主动开启的用户被推送打扰
CREATE TABLE IF NOT EXISTS notification_push_preferences (
    user_id TEXT NOT NULL,
    type TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, type),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS content_subscriptions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('keyword', 'series', 'publisher')),
    value TEXT NOT NULL,                        -- 归一化后的匹配值
    label TEXT NOT NULL DEFAULT '',             -- 展示名（用户输入原文）
    notify_in_app INTEGER NOT NULL DEFAULT 1,   -- 只控制站内；推送/邮件走各自偏好
    created_at INTEGER NOT NULL,
    last_checked_at INTEGER NOT NULL DEFAULT 0,
    UNIQUE (user_id, kind, value),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- 定时任务按 last_checked_at 取最早到期的订阅
CREATE INDEX IF NOT EXISTS idx_content_subscriptions_due ON content_subscriptions(last_checked_at);
