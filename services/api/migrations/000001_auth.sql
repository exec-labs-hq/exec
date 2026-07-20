-- +goose Up
CREATE TABLE users (
    id uuid PRIMARY KEY,
    email text NOT NULL,
    email_verified boolean NOT NULL DEFAULT false,
    display_name text NOT NULL DEFAULT '',
    given_name text NOT NULL DEFAULT '',
    family_name text NOT NULL DEFAULT '',
    avatar_url text NOT NULL DEFAULT '',
    locale text NOT NULL DEFAULT '',
    status text NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'disabled', 'deleted')),
    last_login_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz,
    CONSTRAINT users_email_normalized CHECK (email = lower(email)),
    CONSTRAINT users_deleted_state CHECK (
        (status = 'deleted' AND deleted_at IS NOT NULL) OR
        (status <> 'deleted' AND deleted_at IS NULL)
    )
);
CREATE UNIQUE INDEX users_email_unique_active ON users (email) WHERE deleted_at IS NULL;

CREATE TABLE auth_identities (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider text NOT NULL,
    issuer text NOT NULL,
    provider_subject text NOT NULL,
    provider_email text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (provider, issuer, provider_subject)
);
CREATE INDEX auth_identities_user_id_idx ON auth_identities(user_id);

CREATE TABLE auth_sessions (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    refresh_token_hash bytea NOT NULL CHECK (octet_length(refresh_token_hash) = 32),
    previous_refresh_token_hash bytea CHECK (
        previous_refresh_token_hash IS NULL OR octet_length(previous_refresh_token_hash) = 32
    ),
    previous_refresh_valid_until timestamptz,
    rotation_counter bigint NOT NULL DEFAULT 0 CHECK (rotation_counter >= 0),
    device_id text NOT NULL DEFAULT '',
    device_name text NOT NULL DEFAULT '',
    refresh_expires_at timestamptz NOT NULL,
    absolute_expires_at timestamptz NOT NULL,
    last_used_at timestamptz NOT NULL DEFAULT now(),
    revoked_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT auth_sessions_expiry_order CHECK (refresh_expires_at <= absolute_expires_at),
    CONSTRAINT auth_sessions_previous_pair CHECK (
        (previous_refresh_token_hash IS NULL) = (previous_refresh_valid_until IS NULL)
    )
);
CREATE INDEX auth_sessions_user_active_idx
    ON auth_sessions(user_id, refresh_expires_at, absolute_expires_at)
    WHERE revoked_at IS NULL;

CREATE TABLE auth_login_codes (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code_hash bytea NOT NULL UNIQUE CHECK (octet_length(code_hash) = 32),
    expires_at timestamptz NOT NULL,
    consumed_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX auth_login_codes_expiry_idx ON auth_login_codes(expires_at);

-- +goose Down
DROP TABLE IF EXISTS auth_login_codes;
DROP TABLE IF EXISTS auth_sessions;
DROP TABLE IF EXISTS auth_identities;
DROP TABLE IF EXISTS users;
