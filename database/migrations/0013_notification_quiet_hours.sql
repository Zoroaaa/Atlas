-- 通知静默时段与摘要频率（部署时由 d1 migrations apply 自动执行，生产不手动跑）
-- quiet_hours_start/end：本地小时 0-23；start = end 表示不启用静默时段
-- utc_offset_minutes：用户时区相对 UTC 的分钟偏移（东八区为 480）
-- digest_frequency：instant（默认，攒批后尽快发）| daily | weekly
ALTER TABLE notification_settings ADD COLUMN quiet_hours_start INTEGER;
ALTER TABLE notification_settings ADD COLUMN quiet_hours_end INTEGER;
ALTER TABLE notification_settings ADD COLUMN utc_offset_minutes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE notification_settings ADD COLUMN digest_frequency TEXT NOT NULL DEFAULT 'instant';
