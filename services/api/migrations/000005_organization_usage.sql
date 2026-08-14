-- +goose Up

-- Expand step for organization-scoped usage ownership.
--
-- Forward-only expand / write-new / backfill / read-new / contract ordering is
-- used deliberately even though only local development data exists today. The
-- column stays nullable here so the current user-scoped writer keeps working
-- while the organization-aware desktop writer is landed. A later contract
-- migration adds NOT NULL once a backfill check reports zero unowned
-- non-legacy rows.
ALTER TABLE inference_requests
    ADD COLUMN organization_id text REFERENCES organizations(id) ON DELETE SET NULL;

-- Rows written before organization ownership existed. Classified explicitly so
-- the future contract step can distinguish "legacy, provably unownable" from
-- "a new writer forgot to stamp ownership".
ALTER TABLE inference_requests
    ADD COLUMN ownership_epoch text NOT NULL DEFAULT 'organization'
        CHECK (ownership_epoch IN ('legacy_user_only', 'organization'));

-- Everything already stored predates organization ownership.
UPDATE inference_requests SET ownership_epoch = 'legacy_user_only';

CREATE INDEX inference_requests_org_time_idx
    ON inference_requests(organization_id, created_at DESC)
    WHERE organization_id IS NOT NULL;
CREATE INDEX inference_requests_org_user_time_idx
    ON inference_requests(organization_id, user_id, created_at DESC)
    WHERE organization_id IS NOT NULL;
-- Backfill/contract readiness probe: unowned rows that are not legacy.
CREATE INDEX inference_requests_unowned_idx
    ON inference_requests(created_at)
    WHERE organization_id IS NULL AND ownership_epoch <> 'legacy_user_only';

-- +goose Down
DROP INDEX IF EXISTS inference_requests_unowned_idx;
DROP INDEX IF EXISTS inference_requests_org_user_time_idx;
DROP INDEX IF EXISTS inference_requests_org_time_idx;
ALTER TABLE inference_requests DROP COLUMN IF EXISTS ownership_epoch;
ALTER TABLE inference_requests DROP COLUMN IF EXISTS organization_id;
