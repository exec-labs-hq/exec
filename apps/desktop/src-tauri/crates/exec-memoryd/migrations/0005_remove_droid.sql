-- Droid is no longer a built-in agent. Memory cannot sync or manage a source whose agent
-- does not exist, so what an earlier version imported for it is removed rather than left
-- as a source with no actions and chats with no agent name.
--
-- Order matters because foreign keys are enforced:
--  1. Chat jobs refer to a chat by subject_id only, so they go before the chats.
--  2. A candidate lesson keeps its text and loses only the link to the removed chat.
--  3. Deleting the chats cascades to their events and evidence; the search index is
--     virtual and does not cascade, so its rows are removed first.
--  4. Deleting the source cascades to its cursor, status, queue jobs and gaps.
DELETE FROM sync_queue
  WHERE subject_id IN (SELECT id FROM trajectories WHERE harness_id = 'droid');

UPDATE memory_candidates SET source_trajectory_id = NULL
  WHERE source_trajectory_id IN (SELECT id FROM trajectories WHERE harness_id = 'droid');

DELETE FROM trajectory_fts
  WHERE trajectory_id IN (SELECT id FROM trajectories WHERE harness_id = 'droid');

DELETE FROM trajectories WHERE harness_id = 'droid';

DELETE FROM sources WHERE harness_id = 'droid';
