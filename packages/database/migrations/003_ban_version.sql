-- 封禁生效后即使自然到期，旧会话也不得凭原版本复活。
CREATE FUNCTION account_guard_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.auth_ver < OLD.auth_ver THEN
    RAISE EXCEPTION '授权版本不可回退';
  END IF;
  IF NEW.banned_until IS DISTINCT FROM OLD.banned_until AND NEW.banned_until > clock_timestamp() THEN
    NEW.auth_ver := greatest(NEW.auth_ver, OLD.auth_ver + 1);
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER account_guard_version BEFORE UPDATE OF banned_until, auth_ver ON account
FOR EACH ROW EXECUTE FUNCTION account_guard_version();
