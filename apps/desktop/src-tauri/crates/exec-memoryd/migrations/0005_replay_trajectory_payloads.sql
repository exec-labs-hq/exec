-- Re-read source logs after result summaries became retained trajectory payloads.
-- Event revisions replace old active rows at the logical-event boundary.
DELETE FROM source_cursors;
