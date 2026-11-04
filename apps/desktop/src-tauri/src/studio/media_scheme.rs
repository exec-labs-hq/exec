//! Console-only, asynchronous image reads with bounded workers and capabilities.
mod cors;
mod ranges;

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
const MAX_RESPONSE_BYTES: usize = 8 * 1024 * 1024;
type Responder = Arc<Mutex<Option<UriSchemeResponder>>>;

pub(crate) fn handle(
    context: UriSchemeContext<'_, Wry>,
    request: Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let reply = Arc::new(Mutex::new(Some(responder)));
    let protected = reply.clone();
    let outcome = catch_unwind(AssertUnwindSafe(|| {
        if !super::popout::is_studio_window(context.webview_label()) {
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
        let reference = match request_reference(context.webview_label(), &request) {
            Ok(reference) => reference,
            Err(code) => return respond_console(&reply, status(code)),
        };
        let Ok(permit) = state.media.workers.clone().try_acquire_owned() else {
            return respond_console(&reply, status(StatusCode::SERVICE_UNAVAILABLE));
        };
        let reply = reply.clone();
        tauri::async_runtime::spawn(async move {
            // A task panic is turned into a response; it cannot strand the OS request.
            let result =
                tauri::async_runtime::spawn(serve(state, reference, request, permit)).await;
            let response = match result {
                Ok(Ok(response)) => response,
                Ok(Err(_)) => status(StatusCode::FORBIDDEN),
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
    reference: (String, String, String),
    request: Request<Vec<u8>>,
    permit: tokio::sync::OwnedSemaphorePermit,
) -> Result<Response<Vec<u8>>, ServiceError> {
    let deadline = Deadline::command();
    let (project, grant) =
        authority::project_readable(&state, &reference.0, None, deadline).await?;
    let registry = state.media.clone();
    let hash = reference.1;
    let ext = reference.2;
    let range = request
        .headers()
        .get(header::RANGE)
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);
    let admitted = project.clone();
    let generation = project
        .generation
        .load(std::sync::atomic::Ordering::Acquire);
    let response = state
        .blocking(deadline, Duration::from_secs(42), move || {
            // Cancellation of the async waiter does not release capacity while disk I/O still runs.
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
                builder =
                    builder.header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{size}"));
            }
            builder.body(bytes).map_err(|_| errors::unavailable())
        })
        .await?;
    let latest = authority::authorize(&state, &grant.thread_id, deadline).await?;
    authority::same_grant(&grant, &latest)?;
    state.require_epoch(grant.local_epoch)?;
    require_current_project(&admitted, generation, state.project(&reference.0, None))?;
    Ok(response)
}

fn request_reference(
    label: &str,
    request: &Request<Vec<u8>>,
) -> Result<(String, String, String), StatusCode> {
    if !super::popout::is_studio_window(label) {
        return Err(StatusCode::FORBIDDEN);
    }
    if request.method() != tauri::http::Method::GET {
        return Err(StatusCode::METHOD_NOT_ALLOWED);
    }
    reference(request).ok_or(StatusCode::FORBIDDEN)
}

fn require_current_project(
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

fn reference(request: &Request<Vec<u8>>) -> Option<(String, String, String)> {
    let uri = request.uri();
    let (project, file) = if uri.host() == Some("exec-studio.localhost") {
        uri.path().strip_prefix('/')?.split_once('/')?
    } else {
        (uri.host()?, uri.path().strip_prefix('/')?)
    };
    let (hash, ext) = file.split_once('.')?;
    if !manifest::project_id(project) || !manifest::image_reference(hash, ext) {
        return None;
    }
    Some((project.to_owned(), hash.to_owned(), ext.to_owned()))
}

/// Every answer to the Console webview carries the CORS rules of contracts 8.6.2.
fn respond_console(reply: &Responder, response: Response<Vec<u8>>) {
    respond(reply, cors::with_cors(response));
}

fn respond(reply: &Responder, response: Response<Vec<u8>>) {
    if let Some(reply) = reply
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .take()
    {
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
