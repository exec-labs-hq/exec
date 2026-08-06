-- +goose Up
CREATE TABLE users (
    id text PRIMARY KEY CHECK (id ~ '^user_[A-Za-z0-9]+$'),
    email text NOT NULL DEFAULT '',
    email_verified boolean NOT NULL DEFAULT false,
    display_name text NOT NULL DEFAULT '',
    given_name text NOT NULL DEFAULT '',
    family_name text NOT NULL DEFAULT '',
    avatar_url text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz,
    CONSTRAINT users_email_normalized CHECK (email = lower(email))
);

CREATE INDEX users_email_idx ON users(email) WHERE deleted_at IS NULL AND email <> '';

CREATE TABLE clerk_webhook_deliveries (
    svix_id text PRIMARY KEY,
    event_type text NOT NULL,
    received_at timestamptz NOT NULL DEFAULT now(),
    processed_at timestamptz NOT NULL DEFAULT now()
);

-- +goose Down
DROP TABLE IF EXISTS clerk_webhook_deliveries;
DROP TABLE IF EXISTS users;
