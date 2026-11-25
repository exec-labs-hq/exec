//! Request admission and shared dispatch for every authenticated connection.

use std::sync::mpsc::{self, Receiver, SyncSender, TrySendError};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use exec_domain::reliability::ServiceError;
use exec_protocol::{UnaryRequest, EXEC_PROTOCOL_VERSION};

use crate::dispatch::{dispatch_unary, RequestContext};
use crate::protocol_io::{failure, operation_wire_name, protocol_to_json, success};
use crate::services::Services;
use crate::supervise::Shutdown;
use crate::transport::connection::model::{
    ConnectionJob, ConnectionRequest, FrameContext, OutboundFrame, PrincipalSource,
};
use crate::transport::connection::outbound::send_control;
use crate::transport::policy;
use crate::transport::stream::StreamRequests;

const MAX_QUEUED_REQUESTS: usize = 32;
const REQUEST_WORKERS: usize = 4;

pub(super) fn enqueue_unary(
    request: UnaryRequest,
    context: &FrameContext<'_>,
) -> std::io::Result<()> {
    let correlation_id = request.correlation_id.clone();
    let job = ConnectionJob {
        request: ConnectionRequest::Unary(request),
        received_at: Instant::now(),
        connection_id: context.connection_id.to_owned(),
        subscriber_id: context.subscriber_id.to_owned(),
        principal: context.principal.clone(),
        remote_test: context.remote_test,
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

pub(super) fn enqueue_stream(
    request: exec_protocol::generated::StreamRequest,
    context: &FrameContext<'_>,
) -> std::io::Result<()> {
    if !context.stream_requests.reserve(&request.request_id) {
        return send_control(
            context.controls,
            &super::frames::stream_failure(
                request.request_id,
                ServiceError::new(
                    "duplicate_request",
                    "This terminal request is already active.",
                    false,
                ),
            ),
        );
    }
    let request_id = request.request_id.clone();
    let job = ConnectionJob {
        request: ConnectionRequest::Stream(request),
        received_at: Instant::now(),
        connection_id: context.connection_id.to_owned(),
        subscriber_id: context.subscriber_id.to_owned(),
        principal: context.principal.clone(),
        remote_test: context.remote_test,
    };
    match context.jobs.try_send(job) {
        Ok(()) => Ok(()),
        Err(TrySendError::Full(_)) => {
            let _ = context.stream_requests.cancel(&request_id);
            send_control(
                context.controls,
                &super::frames::stream_failure(
                    request_id,
                    ServiceError::new("resource_busy", "Exec is busy. Try again.", true),
                ),
            )
        }
        Err(TrySendError::Disconnected(_)) => {
            let _ = context.stream_requests.cancel(&request_id);
            Err(std::io::Error::new(
                std::io::ErrorKind::BrokenPipe,
                "request workers stopped",
            ))
        }
    }
}

pub(super) fn start_request_workers(
    services: Services,
    controls: SyncSender<OutboundFrame>,
    shutdown: Arc<Shutdown>,
    stream_requests: Arc<StreamRequests>,
    cleanup_consumer: Arc<crate::worktree_cleanup::WorktreeConsumer>,
) -> SyncSender<ConnectionJob> {
    let (sender, receiver) = mpsc::sync_channel(MAX_QUEUED_REQUESTS);
    let receiver = Arc::new(Mutex::new(receiver));
    for _ in 0..REQUEST_WORKERS {
        let services = services.clone();
        let controls = controls.clone();
        let shutdown = shutdown.clone();
        let receiver = receiver.clone();
        let stream_requests = stream_requests.clone();
        let cleanup_consumer = cleanup_consumer.clone();
        thread::spawn(move || {
            let _cleanup_consumer = cleanup_consumer;
            request_worker(receiver, services, controls, shutdown, stream_requests)
        });
    }
    sender
}

fn request_worker(
    receiver: Arc<Mutex<Receiver<ConnectionJob>>>,
    services: Services,
    controls: SyncSender<OutboundFrame>,
    shutdown: Arc<Shutdown>,
    stream_requests: Arc<StreamRequests>,
) {
    loop {
        let next = receiver
            .lock()
            .map_err(|_| ())
            .and_then(|receiver| receiver.recv().map_err(|_| ()));
        let Ok(job) = next else {
            return;
        };
        if shutdown.is_requested() {
            return;
        }
        let response = match job.request {
            ConnectionRequest::Unary(ref request) => Some(OutboundFrame::Unary(unary_response(
                &services, &job, request,
            ))),
            ConnectionRequest::VoiceRecord { .. } => {
                super::voice_records::outbound(&services, &job)
            }
            ConnectionRequest::Stream(ref request) => {
                stream_response(&services, &job, request, stream_requests.as_ref())
                    .map(OutboundFrame::Control)
            }
        };
        if let Some(response) = response {
            if controls.try_send(response).is_err() {
                return;
            }
        }
    }
}

fn unary_response(
    services: &Services,
    job: &ConnectionJob,
    request: &UnaryRequest,
) -> exec_protocol::UnaryResponse {
    let correlation_id = request.correlation_id.clone();
    if request.version != i64::from(EXEC_PROTOCOL_VERSION) {
        return failure(
            correlation_id,
            &ServiceError::new(
                "unsupported_operation",
                "This daemon speaks a different protocol version.",
                false,
            ),
        );
    }
    if request.deadline_ms > 0
        && job.received_at.elapsed() >= Duration::from_millis(request.deadline_ms.unsigned_abs())
    {
        return failure(
            correlation_id,
            &ServiceError::new(
                "timed_out",
                "The request did not start in time. Try again.",
                true,
            ),
        );
    }
    let name = operation_wire_name(&request.operation.name);
    if job.remote_test && !policy::allows_remote_unary(&name) {
        return failure(correlation_id, &policy::local_only_error());
    }
    if name == "finish_mcp_work" {
        return match crate::dispatch::finish_native_mcp_work(
            services,
            &job.connection_id,
            protocol_to_json(&request.operation.payload),
        ) {
            Ok(result) => success(correlation_id, result),
            Err(error) => failure(correlation_id, &error),
        };
    }
    let Some(principal) = resolve_principal(services, &job.principal, &job.connection_id) else {
        return failure(
            correlation_id,
            &ServiceError::new("signed_out", "Sign in to continue.", false),
        );
    };
    let payload = protocol_to_json(&request.operation.payload);
    dispatch(services, principal, job, correlation_id, name, payload)
}

fn dispatch(
    services: &Services,
    principal: exec_domain::VerifiedPrincipal,
    job: &ConnectionJob,
    correlation_id: String,
    name: String,
    payload: serde_json::Value,
) -> exec_protocol::UnaryResponse {
    let context = RequestContext {
        principal,
        subscriber_id: job.subscriber_id.clone(),
        control: None,
    };
    match dispatch_unary(services, &context, &name, payload) {
        Ok(result) => success(correlation_id, result),
        Err(error) => failure(correlation_id, &error),
    }
}

fn stream_response(
    services: &Services,
    job: &ConnectionJob,
    request: &exec_protocol::generated::StreamRequest,
    stream_requests: &StreamRequests,
) -> Option<serde_json::Value> {
    let cancelled = stream_requests.begin(&request.request_id)?;
    let request_id = request.request_id.clone();
    let outcome = if job.remote_test {
        Err(policy::local_only_error())
    } else {
        resolve_principal(services, &job.principal, &job.connection_id)
            .ok_or_else(|| ServiceError::new("signed_out", "Sign in to continue.", false))
            .and_then(|principal| {
                let name = request.operation.to_string();
                let payload = protocol_to_json(&request.payload);
                let context = RequestContext {
                    principal,
                    subscriber_id: job.subscriber_id.clone(),
                    control: Some(crate::dispatch::RequestControl {
                        cancelled,
                        received_at: job.received_at,
                    }),
                };
                if crate::dispatch::pty::supports(&name) {
                    crate::dispatch::pty::dispatch_stream(services, &context, &name, payload)
                } else if crate::dispatch::canvas_stream::supports(&name) {
                    crate::dispatch::canvas_stream::dispatch_canvas_stream(
                        services, &context, &name, payload,
                    )
                } else if crate::dispatch::harness_stream::supports(&name) {
                    crate::dispatch::harness_stream::dispatch_stream(
                        services, &context, &name, payload,
                    )
                } else {
                    Err(ServiceError::new(
                        "unsupported_operation",
                        format!("This daemon build does not serve the operation '{name}'."),
                        false,
                    ))
                }
            })
    };
    stream_requests.finish(&request_id).then(|| match outcome {
        Ok(result) => super::frames::stream_success(request_id, result),
        Err(error) => super::frames::stream_failure(request_id, error),
    })
}

fn resolve_principal(
    services: &Services,
    source: &PrincipalSource,
    connection_id: &str,
) -> Option<exec_domain::VerifiedPrincipal> {
    let principal = match source {
        PrincipalSource::LocalSession => services.session.principal_for(connection_id),
        #[cfg(feature = "remote-test-harness")]
        PrincipalSource::Authenticated(principal) => return Some(principal.clone()),
    };
    principal.filter(|principal| services.accounts.permits(&principal.user_id))
}

#[cfg(test)]
#[path = "requests/cleanup_tests.rs"]
mod cleanup_tests;
