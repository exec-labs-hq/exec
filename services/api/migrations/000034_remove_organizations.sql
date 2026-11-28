-- +goose Up

-- Exec is for individuals only. Organizations, memberships, invitations, and
-- every table owned by an organization are removed. No deployed database holds
-- data worth keeping, so existing organization-owned rows are discarded rather
-- than migrated to an owner.

-- Retired, organization-owned products nothing reads any more.
DROP SCHEMA IF EXISTS retired_plans CASCADE;
DROP TABLE IF EXISTS loop_run_summaries;
DROP TABLE IF EXISTS loops;
DROP TABLE IF EXISTS cloud_repositories;

-- Organization administration state.
DROP TABLE IF EXISTS organization_mutations;
DROP TABLE IF EXISTS organization_audit_events;
DROP TABLE IF EXISTS organization_domains;
DROP TABLE IF EXISTS organization_invitations;
DROP TABLE IF EXISTS organization_memberships;

-- Delegation configuration belongs to the person who authored it. Rows owned
-- by an organization have no person to move to, so they are discarded.
TRUNCATE orchestration_role_candidates, orchestration_roles, orchestration_skills,
    orchestration_builtin_role_candidates, orchestration_settings;

-- Dropping organizations also drops every foreign key that still points at it.
DROP TABLE IF EXISTS organizations CASCADE;

ALTER TABLE orchestration_settings RENAME COLUMN organization_id TO user_id;
ALTER TABLE orchestration_settings
    ADD CONSTRAINT orchestration_settings_user_id_fkey
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE orchestration_skills RENAME COLUMN organization_id TO user_id;
ALTER TABLE orchestration_skills
    ADD CONSTRAINT orchestration_skills_user_id_fkey
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER INDEX orchestration_skills_org_idx RENAME TO orchestration_skills_user_idx;

ALTER TABLE orchestration_roles RENAME COLUMN organization_id TO user_id;
ALTER TABLE orchestration_roles RENAME COLUMN skill_org_id TO skill_user_id;
ALTER TABLE orchestration_roles
    ADD CONSTRAINT orchestration_roles_user_id_fkey
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE orchestration_roles
    RENAME CONSTRAINT orchestration_roles_skill_same_org TO orchestration_roles_skill_same_user;
ALTER INDEX orchestration_roles_org_idx RENAME TO orchestration_roles_user_idx;

ALTER TABLE orchestration_builtin_role_candidates RENAME COLUMN organization_id TO user_id;
ALTER TABLE orchestration_builtin_role_candidates
    ADD CONSTRAINT orchestration_builtin_role_candidates_user_id_fkey
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

-- Constraint and index names generated from the old column names.
ALTER TABLE orchestration_skills
    RENAME CONSTRAINT orchestration_skills_organization_id_id_key TO orchestration_skills_user_id_id_key;
ALTER TABLE orchestration_skills
    RENAME CONSTRAINT orchestration_skills_organization_id_slug_key TO orchestration_skills_user_id_slug_key;
ALTER TABLE orchestration_roles
    RENAME CONSTRAINT orchestration_roles_organization_id_id_key TO orchestration_roles_user_id_id_key;
ALTER TABLE orchestration_roles
    RENAME CONSTRAINT orchestration_roles_organization_id_slug_key TO orchestration_roles_user_id_slug_key;
ALTER TABLE orchestration_roles
    RENAME CONSTRAINT orchestration_roles_skill_org_id_skill_id_fkey TO orchestration_roles_skill_user_id_skill_id_fkey;
ALTER INDEX orchestration_roles_org_client_request_idx RENAME TO orchestration_roles_user_client_request_idx;

-- Usage is owned by the user alone. The ownership epoch only distinguished
-- organization-stamped rows from user-only rows.
DROP INDEX IF EXISTS inference_requests_unowned_idx;
DROP INDEX IF EXISTS inference_requests_org_user_time_idx;
DROP INDEX IF EXISTS inference_requests_org_time_idx;
ALTER TABLE inference_requests DROP COLUMN IF EXISTS ownership_epoch;
ALTER TABLE inference_requests DROP COLUMN IF EXISTS organization_id;

ALTER TABLE app_activity DROP COLUMN IF EXISTS organization_id;

-- +goose Down

-- Removing organizations is a product decision, not a reversible schema
-- change: the dropped tables and their rows cannot be reconstructed.
-- +goose StatementBegin
DO $$
BEGIN
    RAISE EXCEPTION '000034: organizations were removed and cannot be restored by a rollback';
END $$;
-- +goose StatementEnd
