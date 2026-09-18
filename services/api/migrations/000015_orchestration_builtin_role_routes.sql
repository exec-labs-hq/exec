-- +goose Up

-- Product-default role definitions remain in the desktop binary. This table
-- stores only a workspace's ordered coding-agent route for each such role.
CREATE TABLE orchestration_builtin_role_candidates (
    organization_id text NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    role_id         text NOT NULL CHECK (role_id IN ('builtin_planner', 'builtin_implementer', 'builtin_reviewer', 'builtin_investigator')),
    position        integer NOT NULL CHECK (position >= 0 AND position < 2),
    interface_mode  text NOT NULL CHECK (interface_mode IN ('managed', 'terminal')),
    harness_id      text NOT NULL CHECK (length(harness_id) BETWEEN 1 AND 64),
    model_id        text,
    model_effort    text CHECK (length(model_effort) BETWEEN 1 AND 64),
    PRIMARY KEY (organization_id, role_id, position)
);

-- +goose Down

DROP TABLE IF EXISTS orchestration_builtin_role_candidates;
