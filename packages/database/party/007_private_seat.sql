-- 仅六款独立库。玩法人数仍由服务端裁定，006 留给钱包。
ALTER TABLE public.private_seat
  DROP CONSTRAINT private_seat_seat_check,
  ADD CONSTRAINT private_seat_party_check CHECK (seat BETWEEN 0 AND 4);
