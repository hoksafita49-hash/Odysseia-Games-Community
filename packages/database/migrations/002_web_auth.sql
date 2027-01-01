-- 只保存摘要及策略层提供的密文。会话轮换后旧摘要仅可用于注销同一链。
CREATE TABLE oauth_transaction (
  state_hash text PRIMARY KEY CHECK (state_hash ~ '^[0-9a-f]{64}$'),
  pre_hash text NOT NULL CHECK (pre_hash ~ '^[0-9a-f]{64}$'),
  verifier_box text NOT NULL CHECK (length(verifier_box) BETWEEN 1 AND 4096),
  binding text NOT NULL CHECK (length(binding) BETWEEN 1 AND 512),
  destination text NOT NULL CHECK (destination IN ('home','invite')),
  invitation_ref text CHECK (invitation_ref ~ '^[A-Za-z0-9_-]{22,128}$'),
  expires_at timestamptz NOT NULL,
  CHECK ((destination='invite') = (invitation_ref IS NOT NULL))
);
CREATE INDEX oauth_expiry ON oauth_transaction(expires_at);

CREATE TABLE web_session (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES account(id),
  auth_ver bigint NOT NULL CHECK (auth_ver > 0),
  current_hash text UNIQUE NOT NULL CHECK (current_hash ~ '^[0-9a-f]{64}$'),
  payload_box text NOT NULL CHECK (length(payload_box) BETWEEN 1 AND 16384),
  idle_until timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  CHECK (idle_until <= expires_at)
);
CREATE INDEX web_session_account ON web_session(account_id);
CREATE INDEX web_session_expiry ON web_session(idle_until);
CREATE TABLE web_session_key (
  digest text PRIMARY KEY CHECK (digest ~ '^[0-9a-f]{64}$'),
  session_id uuid NOT NULL REFERENCES web_session(id) ON DELETE CASCADE
);
CREATE INDEX web_session_key_parent ON web_session_key(session_id);
