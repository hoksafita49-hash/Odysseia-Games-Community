-- 同一序列记录事务首次落库和撤权的先后，避免跨进程时钟漂移或同毫秒歧义。
-- 既有事务没有发起序号，不补造撤权后的授权证明。
CREATE SEQUENCE web_auth_order AS bigint CACHE 1;
ALTER TABLE oauth_transaction ADD COLUMN authorization_order bigint;
ALTER TABLE oauth_transaction ALTER COLUMN authorization_order SET DEFAULT nextval('web_auth_order');

-- 保留原摘要和注销索引至原空闲期限。失效行不能持有密文或继续使用。
ALTER TABLE web_session
  ADD COLUMN upstream_revoked_order bigint CHECK (upstream_revoked_order > 0),
  ALTER COLUMN payload_box DROP NOT NULL,
  ADD CONSTRAINT web_session_credential_state
    CHECK ((upstream_revoked_order IS NULL) = (payload_box IS NOT NULL));
