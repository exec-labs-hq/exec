//! A narrow accounting lane: trusted native history never inherits a replacement account.
use super::model::{ConnectionJob, ConnectionRequest, FrameContext, OutboundFrame};
use super::outbound::send_control;
use crate::protocol_io::{failure, success};
use crate::services::Services;
use crate::wire::ClientTransportFrame;
use exec_domain::reliability::ServiceError;
use exec_protocol::UnaryResponse;
use std::sync::mpsc::TrySendError;
use std::time::{Duration, Instant};

pub(super) fn enqueue(frame: serde_json::Value, context: &FrameContext<'_>) -> std::io::Result<()> {
    let Ok(ClientTransportFrame::VoiceRecord {
        correlation_id,
        principal,
        record,
    }) = serde_json::from_value(frame)
    else {
        return Ok(());
    };
    if correlation_id.is_empty()
        || correlation_id.len() > 256
        || !super::session_publication::valid_principal(&principal)
    {
        return send_control(
            context.controls,
            &failure(
                correlation_id,
                &ServiceError::new("invalid_request", "That voice record is not valid.", false),
            ),
        );
    }
    let job = ConnectionJob {
        request: ConnectionRequest::VoiceRecord {
            correlation_id: correlation_id.clone(),
            principal: principal.into_verified(),
            record,
        },
        received_at: Instant::now(),
        connection_id: context.connection_id.to_owned(),
        subscriber_id: context.subscriber_id.to_owned(),
        principal: context.principal.clone(),
        class: context.class,
    };
    match context.jobs.try_send(job) {
        Ok(()) => Ok(()),
        Err(TrySendError::Full(_)) => send_control(
            context.controls,
            &failure(
                correlation_id,
                &ServiceError::new("resource_busy", "Exec is busy. Try again.", true),
            ),
        ),
        Err(TrySendError::Disconnected(_)) => Err(std::io::Error::new(
            std::io::ErrorKind::BrokenPipe,
            "request workers stopped",
        )),
    }
}

pub(super) fn response(
    services: &Services,
    job: &ConnectionJob,
    correlation: &str,
    principal: &exec_domain::VerifiedPrincipal,
    record: serde_json::Value,
) -> UnaryResponse {
    // Active account authority is deliberately not borrowed for immutable historical accounting.
    // The physical native channel must still be current. No other operation can use this principal.
    if !job.class.accepts_native_control()
        || !services.session.is_native_connection(&job.connection_id)
    {
        return failure(
            correlation.to_owned(),
            &ServiceError::new("unauthorized", "That voice record is unavailable.", false),
        );
    }
    if job.received_at.elapsed() > Duration::from_secs(5) {
        return failure(
            correlation.to_owned(),
            &ServiceError::new("timed_out", "That voice record took too long.", true),
        );
    }
    match crate::dispatch::voice::record_native(services, principal.clone(), record) {
        Ok(()) => success(correlation.to_owned(), serde_json::Value::Null),
        Err(error) => failure(correlation.to_owned(), &error),
    }
}

pub(super) fn outbound(services: &Services, job: &ConnectionJob) -> Option<OutboundFrame> {
    let ConnectionRequest::VoiceRecord {
        correlation_id,
        principal,
        record,
    } = &job.request
    else {
        return None;
    };
    Some(OutboundFrame::Unary(response(
        services,
        job,
        correlation_id,
        principal,
        record.clone(),
    )))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::transport::connection::model::PrincipalSource;
    use crate::transport::policy::ConnectionClass;

    #[test]
    fn historical_accounting_never_grants_authority_to_an_unbound_or_remote_channel() {
        let root = tempfile::tempdir().unwrap();
        let daemon = crate::boot::boot_test_fixture(root.path()).unwrap();
        let principal = exec_domain::VerifiedPrincipal {
            user_id: "invented".into(),
            organization_id: None,
            organization_role: None,
        };
        for class in [
            ConnectionClass::LocalNative,
            ConnectionClass::SshRunner,
            ConnectionClass::RemoteTest,
        ] {
            let job = ConnectionJob {
                request: ConnectionRequest::VoiceRecord {
                    correlation_id: "r".into(),
                    principal: principal.clone(),
                    record: serde_json::Value::Null,
                },
                received_at: Instant::now(),
                connection_id: "unbound".into(),
                subscriber_id: "unbound".into(),
                principal: PrincipalSource::LocalSession,
                class,
            };
            assert!(matches!(
                response(
                    &daemon.services,
                    &job,
                    "r",
                    &principal,
                    serde_json::Value::Null
                ),
                UnaryResponse::Failure(_)
            ));
        }
    }
}
