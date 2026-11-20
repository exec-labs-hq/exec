//! Console-only, asynchronous media reads with bounded workers and capabilities.
mod cors;
mod derived;
pub(crate) mod fast_path;
#[cfg(test)]
mod playback_mix_228;
mod ranges;

pub(crate) use fast_path::AvWorkerPool;

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use exec_domain::reliability::ServiceError;
use tauri::http::{header, Request, Response, StatusCode};
use tauri::{Manager, UriSchemeContext, UriSchemeResponder, Wry};

use super::{
    authority,
    deadline::Deadline,
    host::errors,
    manifest,
    state::{Project, StudioState},
};

pub(crate) const SCHEME: &str = "exec-studio";
pub(super) const MAX_RESPONSE_BYTES: usize = 8 * 1024 * 1024;
type Responder = Arc<Mutex<Option<UriSchemeResponder>>>;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum SchemeTarget {
    Original {
        project: String,
        hash: String,
        ext: String,
        kind: manifest::MediaKind,
    },
    Derived {
        project: String,
        hash: String,
        file: String,
    },
}

impl SchemeTarget {
    fn project_id(&self) -> &str {
        match self {
            Self::Original { project, .. } | Self::Derived { project, .. } => project,
        }
    }

    fn hash(&self) -> &str {
        match self {
            Self::Original { hash, .. } | Self::Derived { hash, .. } => hash,
        }
    }
}

pub(crate) fn handle(
    context: UriSchemeContext<'_, Wry>,
    request: Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let reply = Arc::new(Mutex::new(Some(responder)));
    let protected = reply.clone();
    let outcome = catch_unwind(AssertUnwindSafe(|| {
        let label = context.webview_label();
        if !super::popout::is_studio_window(label) {
            return respond(&reply, status(StatusCode::FORBIDDEN));
        }
        if request.method() == tauri::http::Method::OPTIONS {
            return respond_console(&reply, cors::preflight());
        }
        if request.method() != tauri::http::Method::GET {
            return respond_console(&reply, status(StatusCode::METHOD_NOT_ALLOWED));
        }
        let Some(state) = context
            .app_handle()
            .try_state::<Arc<StudioState>>()
            .map(|state| state.inner().clone())
        else {
            return respond_console(&reply, status(StatusCode::SERVICE_UNAVAILABLE));
        };
        let target = match request_target(label, &request) {
            Ok(target) => target,
            Err(code) => return respond_console(&reply, status(code)),
        };
        if fast_path::is_av_target(&target) {
            let Some(token) = (match fast_path::extract_lease_token(&request) {
                Ok(token) => token,
                Err(code) => return respond_console(&reply, status(code)),
            }) else {
                return respond_console(&reply, status(StatusCode::FORBIDDEN));
            };
            let range = range_header(&request);
            let label = label.to_owned();
            let reply = reply.clone();
            tauri::async_runtime::spawn(async move {
                let result = tauri::async_runtime::spawn(fast_path::serve_state_leased(
                    state, label, target, range, token,
                ))
                .await;
                let response = match result {
                    Ok(Ok(response)) => response,
                    Ok(Err(code)) => status(code),
                    Err(_) => status(StatusCode::INTERNAL_SERVER_ERROR),
                };
                respond_console(&reply, response);
            });
            return;
        }
        let Ok(permit) = state.media.workers.clone().try_acquire_owned() else {
            return respond_console(&reply, status(StatusCode::SERVICE_UNAVAILABLE));
        };
        let reply = reply.clone();
        tauri::async_runtime::spawn(async move {
            // A task panic is turned into a response; it cannot strand the OS request.
            let result = tauri::async_runtime::spawn(serve(state, target, request, permit)).await;
            let response = match result {
                Ok(Ok(response)) => response,
                Ok(Err(code)) => status(code),
                Err(_) => status(StatusCode::INTERNAL_SERVER_ERROR),
            };
            respond_console(&reply, response);
        });
    }));
    if outcome.is_err() {
        respond(&protected, status(StatusCode::INTERNAL_SERVER_ERROR));
    }
}

async fn serve(
    state: Arc<StudioState>,
    target: SchemeTarget,
    request: Request<Vec<u8>>,
    permit: tokio::sync::OwnedSemaphorePermit,
) -> Result<Response<Vec<u8>>, StatusCode> {
    let deadline = Deadline::command();
    let project_id = target.project_id().to_owned();
    let (project, grant) = authority::project_readable(&state, &project_id, None, deadline)
        .await
        .map_err(|_| StatusCode::FORBIDDEN)?;
    let range = range_header(&request);
    let admitted = project.clone();
    let generation = project
        .generation
        .load(std::sync::atomic::Ordering::Acquire);
    let response = match target {
        SchemeTarget::Original { hash, ext, .. } => {
            let registry = state.media.clone();
            state
                .blocking(deadline, Duration::from_secs(42), move || {
                    let _permit = permit;
                    let media = registry.resolve(&project, &hash, &ext)?;
                    let size = media.size();
                    let requested = range
                        .as_deref()
                        .and_then(|range| ranges::parse_range(range, size));
                    let (start, end, partial) = match requested {
                        Some((start, end)) => (start, end, true),
                        None => (
                            0,
                            size.saturating_sub(1).min(MAX_RESPONSE_BYTES as u64 - 1),
                            size > MAX_RESPONSE_BYTES as u64,
                        ),
                    };
                    let length = (end - start + 1) as usize;
                    let bytes = media.read(start, length)?;
                    let mut builder = Response::builder()
                        .status(if partial {
                            StatusCode::PARTIAL_CONTENT
                        } else {
                            StatusCode::OK
                        })
                        .header(header::CONTENT_TYPE, media.mime)
                        .header(header::CONTENT_LENGTH, bytes.len())
                        .header(header::ACCEPT_RANGES, "bytes")
                        .header(header::CACHE_CONTROL, "no-store")
                        .header("X-Content-Type-Options", "nosniff");
                    if partial {
                        builder = builder
                            .header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{size}"));
                    }
                    builder.body(bytes).map_err(|_| errors::unavailable())
                })
                .await
                .map_err(|_| StatusCode::FORBIDDEN)?
        }
        SchemeTarget::Derived { hash, file, .. } => {
            let outcome = state
                .blocking(deadline, Duration::from_secs(42), move || {
                    let _permit = permit;
                    Ok(derived::read_derived_response(
                        &project,
                        &hash,
                        &file,
                        range.as_deref(),
                    ))
                })
                .await
                .map_err(|_| StatusCode::FORBIDDEN)?;
            outcome?
        }
    };
    let latest = authority::authorize(&state, &grant.thread_id, deadline)
        .await
        .map_err(|_| StatusCode::FORBIDDEN)?;
    authority::same_grant(&grant, &latest).map_err(|_| StatusCode::FORBIDDEN)?;
    state
        .require_epoch(grant.local_epoch)
        .map_err(|_| StatusCode::FORBIDDEN)?;
    require_current_project(&admitted, generation, state.project(&project_id, None))
        .map_err(|_| StatusCode::FORBIDDEN)?;
    Ok(response)
}

fn range_header(request: &Request<Vec<u8>>) -> Option<String> {
    request
        .headers()
        .get(header::RANGE)
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned)
}

fn request_target(label: &str, request: &Request<Vec<u8>>) -> Result<SchemeTarget, StatusCode> {
    if !super::popout::is_studio_window(label) {
        return Err(StatusCode::FORBIDDEN);
    }
    if request.method() != tauri::http::Method::GET {
        return Err(StatusCode::METHOD_NOT_ALLOWED);
    }
    derived::parse_target(request).ok_or(StatusCode::FORBIDDEN)
}

#[cfg(test)]
fn request_reference(
    label: &str,
    request: &Request<Vec<u8>>,
) -> Result<(String, String, String), StatusCode> {
    match request_target(label, request)? {
        SchemeTarget::Original {
            project,
            hash,
            ext,
            kind: manifest::MediaKind::Image,
        } => Ok((project, hash, ext)),
        SchemeTarget::Original { .. } | SchemeTarget::Derived { .. } => Err(StatusCode::FORBIDDEN),
    }
}

pub(super) fn require_current_project(
    admitted: &Arc<Project>,
    generation: u64,
    current: Result<Arc<Project>, ServiceError>,
) -> Result<(), ServiceError> {
    let current = current?;
    if !Arc::ptr_eq(&current, admitted)
        || current
            .generation
            .load(std::sync::atomic::Ordering::Acquire)
            != generation
    {
        return Err(errors::unavailable());
    }
    Ok(())
}

fn respond_console(reply: &Responder, response: Response<Vec<u8>>) {
    respond(reply, cors::with_cors(response));
}

fn respond(reply: &Responder, response: Response<Vec<u8>>) {
    if let Some(reply) = reply.lock().unwrap_or_else(|e| e.into_inner()).take() {
        let _ = catch_unwind(AssertUnwindSafe(|| reply.respond(response)));
    }
}

fn status(code: StatusCode) -> Response<Vec<u8>> {
    let mut response = Response::new(Vec::new());
    *response.status_mut() = code;
    response
}

#[cfg(test)]
#[path = "media_scheme/tests.rs"]
mod tests;

#[cfg(test)]
#[path = "media_scheme/replay_harness_test.rs"]
mod replay_harness_test;

#[cfg(test)]
#[path = "media_scheme/lease_replay_tests.rs"]
mod lease_replay_tests;
