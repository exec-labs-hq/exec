//! SQL fragments shared by every Task reader, so visibility and scope rules
//! have exactly one definition.

/// A Task conversation the person sees. Worker child conversations of a Swarm
/// run live in the same Task thread and must never be listed. A coordinator's
/// own root attempt is bookkeeping and remains visible. Alias: `conversation`.
pub(crate) const VISIBLE_TASK_CONVERSATION_SQL: &str = "NOT EXISTS ( \
     SELECT 1 FROM orchestration_worker_attempts AS attempt \
     WHERE attempt.child_conversation_id = conversation.id AND NOT EXISTS ( \
       SELECT 1 FROM orchestration_workers AS worker \
       JOIN runs AS run ON run.id = worker.run_id \
       WHERE worker.id = attempt.worker_id AND worker.parent_worker_id IS NULL \
         AND worker.role = 'orchestrator' AND run.parent_conversation_id = conversation.id))";

/// A Task thread that belongs to one personal chat: it holds a conversation
/// with `purpose = 'personal'`. Creation inserts both in one transaction, so no
/// unmarked personal thread exists. Alias: `thread`.
pub(super) const PERSONAL_TASK_THREAD_SQL: &str = "EXISTS ( \
     SELECT 1 FROM conversations AS chat \
     WHERE chat.thread_id = thread.id AND chat.purpose = 'personal')";
