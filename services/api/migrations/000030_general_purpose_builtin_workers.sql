-- +goose Up

-- Widen only the role_id allowlist from four to eight built-in workers.
-- Existing rows, including customized routes, are untouched.
ALTER TABLE orchestration_builtin_role_candidates
    DROP CONSTRAINT orchestration_builtin_role_candidates_role_id_check;
ALTER TABLE orchestration_builtin_role_candidates
    ADD CONSTRAINT orchestration_builtin_role_candidates_role_id_check
    CHECK (role_id IN (
        'builtin_planner', 'builtin_implementer', 'builtin_reviewer', 'builtin_investigator',
        'builtin_writer', 'builtin_analyst', 'builtin_designer', 'builtin_verifier'));

-- +goose Down

-- Downgrade intentionally DELETES saved routes for the four newer roles
-- (writer, analyst, designer, verifier): the restored CHECK cannot hold them,
-- and the older app has no such roles. Rows for the original four are preserved.
DELETE FROM orchestration_builtin_role_candidates
    WHERE role_id IN ('builtin_writer', 'builtin_analyst', 'builtin_designer', 'builtin_verifier');
ALTER TABLE orchestration_builtin_role_candidates
    DROP CONSTRAINT orchestration_builtin_role_candidates_role_id_check;
ALTER TABLE orchestration_builtin_role_candidates
    ADD CONSTRAINT orchestration_builtin_role_candidates_role_id_check
    CHECK (role_id IN ('builtin_planner', 'builtin_implementer', 'builtin_reviewer', 'builtin_investigator'));
