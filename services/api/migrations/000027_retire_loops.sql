-- +goose Up

-- First retirement release: cloud Loop readers and writers are removed in code.
-- Older API instances still need this schema during a rolling deployment, and
-- an application rollback needs their rows. Keep both tables intact through
-- the rollback window. A later numbered migration may drop them only after all
-- older instances are drained and data retention/restore has been approved.
SELECT 1;

-- +goose Down

-- This compatibility checkpoint changes no schema or data in either direction.
SELECT 1;
