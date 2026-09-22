//! Shared daemon protocol types without desktop framework dependencies.
//!
//! `protocol.ts` is the source of truth. Cargo builds the Rust bindings from
//! its generated schema, while the small modules here only expose transport
//! glue and never duplicate a wire shape.

#[allow(clippy::all, dead_code)]
pub mod generated {
    include!(concat!(env!("OUT_DIR"), "/exec_protocol.generated.rs"));
}

pub mod envelope;
pub mod stream;

pub use generated::{
    CoreEventName, DeliveryClass, ExecProtocolSchema, FileControlError, FileControlPlaneSchema,
    FileControlReply, FileControlReplyFailure, FileControlReplySuccess, FileControlRequest,
    FileControlWorkerEvent, FileControlWorkerState, FileControlWorkerStatus, StreamClientFrame,
    StreamEvent, StreamServerFrame, StreamSnapshot, StreamTerminal, TerminalError,
    TerminalErrorCode, UnaryOperation, UnaryRequest, UnaryResponse,
};

include!("protocol_version.generated.rs");

pub const CRATE_PURPOSE: &str = "shared daemon protocol contracts";

#[cfg(test)]
mod tests {
    use std::str::FromStr;

    use super::{CoreEventName, EXEC_PROTOCOL_VERSION};

    #[test]
    fn generated_event_vocabulary_is_wire_stable_and_closed() {
        assert_ne!(EXEC_PROTOCOL_VERSION, 0);
        assert_eq!(CoreEventName::PtyData.to_string(), "pty-data");
        assert_eq!(
            CoreEventName::from_str("exec://orchestration-changed").unwrap(),
            CoreEventName::ExecOrchestrationChanged
        );
        assert!(CoreEventName::from_str("unknown:event").is_err());
    }
}
