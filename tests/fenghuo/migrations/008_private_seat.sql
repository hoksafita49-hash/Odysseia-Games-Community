-- 仅供烽火三国隔离库从 007 向前升级。各玩法及房型另按开桌规格限制席位。
ALTER TABLE public.private_seat
  DROP CONSTRAINT private_seat_party_check,
  ADD CONSTRAINT private_seat_fenghuo_check CHECK (seat BETWEEN 0 AND 7);
