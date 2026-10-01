//! Daemon-owned execution loop for the optional memory-search reranker.

use std::time::Duration;

use exec_mcp_protocol::tool::{ErrorCode, ToolError};
use exec_memory_protocol::responses::MemorySearchPage;
use exec_memory_protocol::{JudgeError, MemoryOp, MemoryResult, SearchStep};

use super::provider::MemoryProvider;

const RERANK_TIMEOUT: Duration = Duration::from_millis(2_500);

impl MemoryProvider {
    pub(super) fn drive_search(&self, op: MemoryOp) -> Result<MemorySearchPage, ToolError> {
        let mut step = self.query_search(op)?;
        loop {
            match step {
                SearchStep::Done { page } => return Ok(page),
                SearchStep::NeedsRerank { state, request } => {
                    let result = match self.judge.clone() {
                        Some(judge) => tokio::task::block_in_place(|| {
                            self.runtime.block_on(async move {
                                match tokio::time::timeout(RERANK_TIMEOUT, judge.run(request)).await
                                {
                                    Ok(result) => result,
                                    Err(_) => Err(JudgeError::Timeout),
                                }
                            })
                        }),
                        None => Err(JudgeError::Unavailable),
                    };
                    step = self.query_search(MemoryOp::SearchFinish { state, result })?;
                }
            }
        }
    }

    fn query_search(&self, op: MemoryOp) -> Result<SearchStep, ToolError> {
        let result = tokio::task::block_in_place(|| self.runtime.block_on(self.manager.query(op)))
            .map_err(|error| ToolError::new(ErrorCode::ToolFailed, error.message))?;
        match result {
            MemoryResult::SearchStep(step) => Ok(step),
            MemoryResult::Search(page) => Ok(SearchStep::Done { page }),
            _ => Err(ToolError::new(ErrorCode::ToolFailed, "Unexpected result")),
        }
    }
}
