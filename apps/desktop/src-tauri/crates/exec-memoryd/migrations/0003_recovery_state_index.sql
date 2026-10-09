-- Recovery queries visit unfinished operations without scanning completed history.
CREATE INDEX memory_write_operations_state_idx
ON memory_write_operations(state,created_at,operation_id);
