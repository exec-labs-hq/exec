//! Bounded cleanup state is carried in the latest existing Run timeline event.

use serde::{Deserialize, Serialize};

pub(super) const MAX_ATTEMPTS: u8 = 3;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ArchiveStage {
    #[default]
    Ready,
    Reserved,
    Running,
    Waiting,
    Failed,
    Done,
    Exhausted,
}

impl ArchiveStage {
    pub(super) fn code(self) -> &'static str {
        match self {
            Self::Ready => "archive_ready",
            Self::Reserved => "archive_attempt",
            Self::Running => "archive_started",
            Self::Waiting => "archive_waiting",
            Self::Failed => "archive_failed",
            Self::Done => "archive_done",
            Self::Exhausted => "archive_exhausted",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub struct ArchiveLedger {
    pub stage: ArchiveStage,
    pub attempt: u8,
    pub attempt_at_ms: i64,
    pub not_before_ms: i64,
    pub operation_id: Option<String>,
}

pub(super) fn decode(text: Option<&str>) -> Option<ArchiveLedger> {
    let Some(text) = text else {
        return Some(ArchiveLedger::default());
    };
    let value: ArchiveLedger = serde_json::from_str(text).ok()?;
    (value.attempt <= MAX_ATTEMPTS).then_some(value)
}

// json_each sees only validated JSON, and duplicate/unknown frozen cleanup
// tags fail closed. A legacy launch with no cleanup tag uses its saved Loop.
pub(super) const ELIGIBLE: &str = r#"
 SELECT run.id,run.user_id,thread.id,thread.state,event.seq,event.text
 FROM runs AS run
 JOIN loops AS lp ON lp.id=run.loop_id AND lp.user_id=run.user_id
 JOIN threads AS thread ON thread.id=run.thread_id AND thread.user_id=run.user_id
   AND thread.repository_id=run.repository_id AND thread.kind='repository'
   AND thread.deleted_at IS NULL
 JOIN repositories AS repo ON repo.id=run.repository_id AND repo.user_id=run.user_id AND repo.deleted_at IS NULL
 LEFT JOIN loop_run_events AS event ON event.run_id=run.id AND event.seq=(
   SELECT MAX(seq) FROM loop_run_events WHERE run_id=run.id AND kind='archive')
 WHERE run.phase='settled' AND run.outcome='succeeded' AND run.verdict='achieved'
   AND run.pursuit_id IS NOT NULL AND thread.state IN ('active','archiving','archived')
   AND EXISTS(SELECT 1 FROM agent_start_requests AS request
       WHERE request.conversation_id=run.parent_conversation_id AND request.user_id=run.user_id
         AND request.thread_id=thread.id AND request.repository_id=repo.id AND request.closed_at_ms IS NOT NULL)
   AND NOT EXISTS(SELECT 1 FROM runs AS live WHERE live.thread_id=thread.id AND live.phase<>'settled')
   AND NOT EXISTS(SELECT 1 FROM agent_start_requests AS live
       WHERE live.thread_id=thread.id AND live.closed_at_ms IS NULL AND live.state<>'failed')
   AND CASE
     WHEN run.start_spec_json IS NULL THEN lp.delete_workspace_on_achieved=1
     WHEN json_valid(run.start_spec_json) THEN CASE
       WHEN EXISTS(SELECT 1 FROM json_each(run.start_spec_json,'$.tags') WHERE value LIKE 'archive-achieved:%')
       THEN (SELECT COUNT(*) FROM json_each(run.start_spec_json,'$.tags') WHERE value LIKE 'archive-achieved:%')=1
         AND EXISTS(SELECT 1 FROM json_each(run.start_spec_json,'$.tags') WHERE value='archive-achieved:true')
       ELSE lp.delete_workspace_on_achieved=1 END
     ELSE 0 END
"#;
