-- +goose Up
-- Product usage that Prometheus cannot answer: who was active, and which surfaces each person has
-- ever used. Prometheus keeps fleet-wide rates with no identity; these two tables carry the
-- per-person facts (DAU, retention, activation) and are read by Grafana through Postgres.
--
-- Both tables are written only from a verified desktop metric batch, and both go with the person
-- when their account is deleted.

-- One row per person, install, and UTC day on which that install reported usage. The server clock
-- decides the day, because a client clock cannot be trusted for a retention curve.
CREATE TABLE app_activity (
    day date NOT NULL,
    user_id text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    install_id uuid NOT NULL,
    -- The organization that was active in the session, a label and never an authority.
    organization_id text CHECK (organization_id IS NULL OR length(organization_id) BETWEEN 1 AND 64),
    app_version text NOT NULL CHECK (length(app_version) BETWEEN 1 AND 32),
    os text NOT NULL CHECK (os IN ('macos', 'windows', 'linux', 'other')),
    features text[] NOT NULL DEFAULT '{}' CHECK (cardinality(features) <= 64),
    first_seen_at timestamptz NOT NULL DEFAULT now(),
    last_seen_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (day, user_id, install_id)
);

CREATE INDEX app_activity_user_day_idx ON app_activity (user_id, day);

-- The first day a person used each surface: the activation funnel without a second event stream.
CREATE TABLE app_feature_first_use (
    user_id text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    feature text NOT NULL CHECK (feature ~ '^[a-z0-9_]{1,32}$'),
    first_day date NOT NULL,
    PRIMARY KEY (user_id, feature)
);

-- +goose Down
DROP TABLE IF EXISTS app_feature_first_use;
DROP TABLE IF EXISTS app_activity;
