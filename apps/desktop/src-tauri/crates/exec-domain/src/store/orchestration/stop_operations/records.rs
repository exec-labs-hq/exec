use super::{StopOperationCause, StopScope, StopTarget};

pub(super) struct OperationHeader {
    pub operation_id: String,
    pub run_id: String,
    pub target_worker_id: String,
    pub target_generation: i64,
    pub scope: String,
    pub cause: String,
    pub state: String,
    pub target_count: i64,
    pub user_id: String,
    pub thread_id: String,
}

pub(super) struct OperationInsert<'a> {
    pub run_id: &'a str,
    pub target_worker_id: &'a str,
    pub target_generation: i64,
    pub scope: StopScope,
    pub cause: StopOperationCause,
    pub targets: &'a [StopTarget],
    pub now_ms: i64,
}
