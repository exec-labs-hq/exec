//! Retained native identity is allowed only for historical voice accounting.
use crate::client::connect::write_locked;
use crate::client::{DaemonClient, DaemonClientError};
use crate::protocol_io::protocol_to_json;
use crate::wire::{ClientTransportFrame, WirePrincipal};
use exec_protocol::UnaryResponse;
use std::sync::atomic::Ordering;
use std::time::Duration;

impl DaemonClient {
    /// The caller is the trusted native recorder, not a webview or ordinary operation payload.
    pub fn record_voice(
        &self,
        principal: WirePrincipal,
        record: serde_json::Value,
    ) -> Result<serde_json::Value, DaemonClientError> {
        if !self.supports_native_session {
            return Err(DaemonClientError::transport(
                "Voice accounting requires a native connection.",
            ));
        }
        let correlation_id = format!(
            "{}-voice-{}",
            self.connection_id,
            self.next_correlation.fetch_add(1, Ordering::Relaxed)
        );
        let waiter = self.pending.register(correlation_id.clone());
        let frame = ClientTransportFrame::VoiceRecord {
            correlation_id: correlation_id.clone(),
            principal,
            record,
        };
        if let Err(error) = write_locked(&self.writer, &frame) {
            self.pending.abandon(&correlation_id);
            return Err(error);
        }
        match waiter.recv_timeout(Duration::from_secs(5)) {
            Ok(UnaryResponse::Success(success)) => Ok(protocol_to_json(&success.result)),
            Ok(UnaryResponse::Failure(failure)) => Err(DaemonClientError::Operation(failure.error)),
            Err(_) => {
                self.pending.abandon(&correlation_id);
                Err(DaemonClientError::transport(
                    "Voice accounting did not finish in time.",
                ))
            }
        }
    }
}

#[cfg(test)]
#[path = "voice_records_tests.rs"]
mod tests;
