//! Console-only, asynchronous media reads with bounded workers and capabilities.
mod cors;
mod derived;
mod export_serve;
pub(crate) mod fast_path;
pub(super) mod generated_audio_serve;
pub(in crate::studio) mod motion;
#[cfg(test)]
mod playback_mix_228;
mod ranges;

pub(crate) use fast_path::AvWorkerPool;
use motion::require_current_project;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::{Arc, Mutex};
use std::time::Duration;

#[cfg(test)]
use exec_domain::reliability::ServiceError;
use tauri::http::{header, Request, Response, StatusCode};
use tauri::{Manager, UriSchemeContext, UriSchemeResponder, Wry};

#[cfg(test)]
use super::state::Project;
use super::{authority, deadline::Deadline, manifest, state::StudioState};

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
    Motion {
        project: String,
        hash: String,
    },
    Font {
        project: String,
        hash: String,
    },
    Export {
        project: String,
        handle: String,
    },
    GeneratedAudio {
        project: String,
        id: String,
    },
}

impl SchemeTarget {
    fn project_id(&self) -> &str {
        match self {
            Self::Original { project, .. }
            | Self::Derived { project, .. }
            | Self::Motion { project, .. }
            | Self::Font { project, .. }
            | Self::Export { project, .. }
            | Self::GeneratedAudio { project, .. } => project,
        }
    }

    fn hash(&self) -> &str {
        match self {
            Self::Original { hash, .. }
            | Self::Derived { hash, .. }
            | Self::Motion { hash, .. }
            | Self::Font { hash, .. } => hash,
            Self::Export { handle, .. } => handle,
            Self::GeneratedAudio { id, .. } => id,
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
        if let SchemeTarget::Export { project, handle } = target {
            export_serve::spawn_export_response(
                state,
                label,
                project,
                handle,
                range_header(&request),
                &reply,
            );
            return;
        }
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
    let audio_scope = if matches!(target, SchemeTarget::GeneratedAudio { .. }) {
        if !project.root.is_editor() {
            return Err(StatusCode::FORBIDDEN);
        }
        Some(super::generated_audio::scope(&state, &grant).map_err(|_| StatusCode::FORBIDDEN)?)
    } else {
        None
    };
    let allow_read_only = should_reauthorize_read_only(&grant);
    let range = range_header(&request);
    let admitted = project.clone();
    let generation = project
        .generation
        .load(std::sync::atomic::Ordering::Acquire);
    let registry = state.media.clone();
    let outcome = state
        .blocking(deadline, Duration::from_secs(42), move || {
            let _permit = permit;
            Ok(match (target, audio_scope) {
                (SchemeTarget::GeneratedAudio { id, .. }, Some(scope)) => {
                    generated_audio_serve::read_response(&scope, &id, range.as_deref())
                }
                (target, _) => {
                    motion::serve_target_blocking(&registry, &project, target, range.as_deref())
                }
            })
        })
        .await
        .map_err(|_| StatusCode::FORBIDDEN)?;
    let response = outcome?;
    let latest = if allow_read_only {
        authority::authorize_readable_observed(
            &state,
            &grant.thread_id,
            deadline,
            super::authority_observation::AuthorityClock::inert(),
        )
        .await
    } else {
        authority::authorize(&state, &grant.thread_id, deadline).await
    }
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
pub(crate) fn read_motion_blob_for_tests(
    project: &Project,
    hash: &str,
) -> Result<Response<Vec<u8>>, StatusCode> {
    motion::read_motion_response(project, hash)
}

#[cfg(test)]
pub(crate) fn parse_motion_uri_for_tests(
    label: &str,
    request: &Request<Vec<u8>>,
) -> Result<(), StatusCode> {
    match request_target(label, request)? {
        SchemeTarget::Motion { .. } => Ok(()),
        _ => Err(StatusCode::FORBIDDEN),
    }
}
pub(super) fn should_reauthorize_read_only(grant: &authority::Grant) -> bool {
    grant.read_only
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
