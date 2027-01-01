CREATE TABLE account (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    discord_id text COLLATE "C" NOT NULL UNIQUE,
    auth_ver bigint NOT NULL DEFAULT 1 CHECK (auth_ver > 0),
    banned_until timestamptz,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT account_discord_id_canonical CHECK (
        discord_id ~ '^[1-9][0-9]{0,19}$' AND
        (length(discord_id) < 20 OR discord_id <= '18446744073709551615')
    )
);
