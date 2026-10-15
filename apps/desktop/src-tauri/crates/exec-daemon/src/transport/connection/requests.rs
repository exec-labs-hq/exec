//! Request admission and shared dispatch for every authenticated connection.

use std::sync::mpsc::{self, Receiver, SyncSender, TrySendError};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use exec_domain::reliability::ServiceError;
use exec_protocol::{UnaryRequest, EXEC_PROTOCOL_VERSION};

use crate::delegation::AuthorizedDelegation;
use crate::dispatch::{dispatch_unary, RequestContext};
use crate::protocol_io::{failure, operation_wire_name, protocol_to_json, success};
use crate::services::Services;
use crate::supervise::Shutdown;
use crate::transport::connection::model::{
    ConnectionAccess, ConnectionJob, ConnectionRequest, FrameContext, OutboundFrame,
    PrincipalSource,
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
        access: context.access.clone(),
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
        access: context.access.clone(),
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
) -> SyncSender<ConnectionJob> {
    let (sender, receiver) = mpsc::sync_channel(MAX_QUEUED_REQUESTS);
    let receiver = Arc::new(Mutex::new(receiver));
    for _ in 0..REQUEST_WORKERS {
        let services = services.clone();
        let controls = controls.clone();
        let shutdown = shutdown.clone();
        let receiver = receiver.clone();
        let stream_requests = stream_requests.clone();
        thread::spawn(move || {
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
    let Some(principal) =
        resolve_principal(services, &job.principal, &job.connection_id, &job.access)
    else {
        return failure(
            correlation_id,
            &ServiceError::new("signed_out", "Sign in to continue.", false),
        );
    };
    let payload = protocol_to_json(&request.operation.payload);
    match &job.access {
        ConnectionAccess::Shell => dispatch(services, principal, job, name, payload, None),
        ConnectionAccess::Delegated(actor) => match services.delegations.authorize(
            actor,
            &principal,
            services.store.as_ref(),
            &name,
            payload,
            services.now_ms(),
        ) {
            Ok(AuthorizedDelegation {
                payload,
                filter_status_to_worker,
            }) => dispatch(
                services,
                principal,
                job,
                name,
                payload,
                Some((actor.as_ref(), filter_status_to_worker)),
            ),
            Err(error) => failure(correlation_id, &error),
        },
    }
}

/// Dispatch one file-channel operation through the same delegated admission
/// boundary used by the authenticated local connection.
///
/// The file channel authenticates its signed envelope before calling this
/// helper.  This function deliberately owns only the existing delegated
/// authorization and operation dispatch, so a file request cannot drift from
/// the socket path's role, scope, and payload rules.
pub(crate) fn dispatch_verified_delegated_file(
    services: &Services,
    actor: &crate::delegation::DelegatedActor,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let principal = services
        .session
        .principal()
        .unwrap_or_else(|| actor.principal.clone());
    let AuthorizedDelegation {
        payload,
        filter_status_to_worker,
    } = services.delegations.authorize(
        actor,
        &principal,
        services.store.as_ref(),
        name,
        payload,
        services.now_ms(),
    )?;
    let context = RequestContext {
        principal,
        // File-channel operations have no renderer-owned connection.  The
        // worker and request id remain in the durable request receipt; this
        // subscriber id is only a bounded event-routing fallback.
        subscriber_id: format!("file-worker:{}", actor.worker_id),
        delegated_actor: Some(actor.clone()),
        control: None,
    };
    let result = dispatch_unary(services, &context, name, payload)?;
    Ok(if filter_status_to_worker {
        super::status_for_worker(result, &actor.worker_id)
    } else {
        result
    })
}

fn dispatch(
    services: &Services,
    principal: exec_domain::VerifiedPrincipal,
    job: &ConnectionJob,
    name: String,
    payload: serde_json::Value,
    delegated: Option<(&crate::delegation::DelegatedActor, bool)>,
) -> exec_protocol::UnaryResponse {
    let correlation_id = match &job.request {
        ConnectionRequest::Unary(request) => request.correlation_id.clone(),
        ConnectionRequest::Stream(_) => unreachable!("unary dispatch requires a unary request"),
    };
    let context = RequestContext {
        principal,
        subscriber_id: job.subscriber_id.clone(),
        delegated_actor: delegated.map(|(actor, _)| actor.clone()),
        control: None,
    };
    match dispatch_unary(services, &context, &name, payload) {
        Ok(result) => success(
            correlation_id,
            delegated
                .filter(|(_, filter)| *filter)
                .map_or(result.clone(), |(actor, _)| {
                    super::status_for_worker(result, &actor.worker_id)
                }),
        ),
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
        match &job.access {
            ConnectionAccess::Delegated(_) => Err(ServiceError::new(
                "unauthorized",
                "This worker is not allowed to do that.",
                false,
            )),
            ConnectionAccess::Shell => {
                resolve_principal(services, &job.principal, &job.connection_id, &job.access)
                    .ok_or_else(|| ServiceError::new("signed_out", "Sign in to continue.", false))
                    .and_then(|principal| {
                        let name = request.operation.to_string();
                        let payload = protocol_to_json(&request.payload);
                        let context = RequestContext {
                            principal,
                            subscriber_id: job.subscriber_id.clone(),
                            delegated_actor: None,
                            control: Some(crate::dispatch::RequestControl {
                                cancelled,
                                received_at: job.received_at,
                            }),
                        };
                        if crate::dispatch::pty::supports(&name) {
                            crate::dispatch::pty::dispatch_stream(
                                services, &context, &name, payload,
                            )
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
            }
        }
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
    access: &ConnectionAccess,
) -> Option<exec_domain::VerifiedPrincipal> {
    let principal = match source {
        PrincipalSource::LocalSession if matches!(access, ConnectionAccess::Delegated(_)) => {
            services.session.principal().or_else(|| {
                if let ConnectionAccess::Delegated(actor) = access {
                    Some(actor.principal.clone())
                } else {
                    None
                }
            })
        }
        PrincipalSource::LocalSession => services.session.principal_for(connection_id),
        #[cfg(feature = "remote-test-harness")]
        PrincipalSource::Authenticated(principal) => return Some(principal.clone()),
    };
    principal.filter(|principal| services.accounts.permits(&principal.user_id))
}
