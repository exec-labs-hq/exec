-- +goose Up

-- Worker concurrency is a product constant owned by the orchestrator and the
-- machine, never an organization preference. The pinned columns and their
-- range checks carried no information and rejected the values the product
-- actually applies.
ALTER TABLE orchestration_settings DROP COLUMN max_active_workers;
ALTER TABLE orchestration_settings DROP COLUMN max_active_mutation_workers;

ALTER TABLE orchestration_settings
    ADD COLUMN rsi_swarm_enabled boolean NOT NULL DEFAULT false;

ALTER TABLE orchestration_roles
    ADD COLUMN can_delegate boolean NOT NULL DEFAULT false,
    ADD COLUMN client_request_id text
        CHECK (client_request_id IS NULL OR char_length(client_request_id) BETWEEN 8 AND 64);

CREATE UNIQUE INDEX orchestration_roles_org_client_request_idx
    ON orchestration_roles (organization_id, client_request_id)
    WHERE client_request_id IS NOT NULL;

-- +goose Down
DROP INDEX IF EXISTS orchestration_roles_org_client_request_idx;
ALTER TABLE orchestration_roles
    DROP COLUMN IF EXISTS client_request_id,
    DROP COLUMN IF EXISTS can_delegate;
ALTER TABLE orchestration_settings
    DROP COLUMN IF EXISTS rsi_swarm_enabled;
ALTER TABLE orchestration_settings
    ADD COLUMN max_active_workers integer NOT NULL DEFAULT 4
        CHECK (max_active_workers BETWEEN 1 AND 8);
ALTER TABLE orchestration_settings
    ADD COLUMN max_active_mutation_workers integer NOT NULL DEFAULT 1
        CHECK (max_active_mutation_workers BETWEEN 1 AND 2);
ALTER TABLE orchestration_settings ALTER COLUMN max_active_workers DROP DEFAULT;
ALTER TABLE orchestration_settings ALTER COLUMN max_active_mutation_workers DROP DEFAULT;
