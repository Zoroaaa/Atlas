-- JavDB 网页会话：cookie 只存 AES-GCM 密文，密钥由 RANKINGS_IMPORT_SECRET 派生
CREATE TABLE IF NOT EXISTS javdb_session (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  cookie_enc TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER
);

-- 本地助手一次性上传令牌：只存 SHA-256 哈希，10 分钟过期且单次使用
CREATE TABLE IF NOT EXISTS javdb_upload_token (
  token_hash TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);
