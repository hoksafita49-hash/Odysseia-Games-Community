-- Y-0.3 私人房。仅服务端可读取快照、事件和摘要。一个账户只占一个席位。
CREATE TABLE private_room (
  id uuid PRIMARY KEY,
  revision bigint NOT NULL CHECK (revision>0),
  snapshot jsonb NOT NULL
);
CREATE TABLE private_seat (
  account_id uuid PRIMARY KEY REFERENCES account(id),
  room_id uuid NOT NULL REFERENCES private_room(id) ON DELETE CASCADE,
  seat smallint NOT NULL CHECK (seat BETWEEN 0 AND 3),
  UNIQUE(room_id,seat)
);
CREATE TABLE private_event (
  room_id uuid NOT NULL,
  revision bigint NOT NULL,
  event jsonb NOT NULL,
  PRIMARY KEY(room_id,revision)
);
CREATE TABLE private_receipt (
  account_id uuid NOT NULL REFERENCES account(id),
  action_id uuid NOT NULL,
  digest text NOT NULL,
  room_id uuid NOT NULL,
  revision bigint NOT NULL,
  PRIMARY KEY(account_id,action_id)
);
