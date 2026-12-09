-- JavDB 登录 cookie 过期提醒：记录上次提醒时间，用于 8 小时重复提醒去重
ALTER TABLE javdb_session ADD COLUMN notice_sent_at INTEGER;
