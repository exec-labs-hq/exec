#![allow(clippy::unwrap_used, clippy::expect_used)]

use super::types::{self, session_error, AgentSessionReason};

#[test]
fn every_reason_code_is_namespaced_and_carries_no_detail() {
    for reason in [
        AgentSessionReason::SourceUnavailable,
        AgentSessionReason::SourcePermissionDenied,
        AgentSessionReason::SourceChanged,
        AgentSessionReason::SourceFormatChanged,
        AgentSessionReason::SourceLimited,
        AgentSessionReason::RepositoryUnavailable,
        AgentSessionReason::WorkingCopyUnavailable,
        AgentSessionReason::ResumeUnsupported,
        AgentSessionReason::DestinationUnavailable,
        AgentSessionReason::CatalogChanged,
        AgentSessionReason::TimedOut,
        AgentSessionReason::Internal,
    ] {
        let error = session_error(reason);
        assert!(error.code.starts_with(types::AGENT_SESSION_ERROR_PREFIX));
        assert!(
            !error.message.contains('/'),
            "no path may reach the message"
        );
    }
}
