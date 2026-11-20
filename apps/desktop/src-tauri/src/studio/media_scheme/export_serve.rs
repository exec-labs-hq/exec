//! Range serving for registered export viewer handles (`exec-studio://<project>/export/<handle>.mp4`).
use std::sync::Arc;

use tauri::http::{header, Response, StatusCode};

use super::fast_path::MAX_AV_RESPONSE_BYTES;
use super::{ranges, respond_console, status, Responder};
use crate::studio::media_registry::export_handle::ExportViewerEntry;
use crate::studio::{popout, state::StudioState};

pub(super) fn spawn_export_response(
    state: Arc<StudioState>,
    label: &str,
    project: String,
    handle: String,
    range: Option<String>,
    reply: &Responder,
) {
    let label = label.to_owned();
    let reply = reply.clone();
    tauri::async_runtime::spawn(async move {
        let res =
            tauri::async_runtime::spawn(serve_export_target(state, label, project, handle, range))
                .await;
        let response = match res {
            Ok(Ok(r)) => r,
            Ok(Err(c)) => status(c),
            Err(_) => status(StatusCode::INTERNAL_SERVER_ERROR),
        };
        respond_console(&reply, response);
    });
}

pub(super) fn build_export_range_response(
    entry: &ExportViewerEntry,
    epoch: u64,
    range: Option<&str>,
) -> Result<Response<Vec<u8>>, StatusCode> {
    let size = entry.size();
    let (start, end, partial) = match range {
        Some(spec) => {
            let (s, e) = ranges::parse_range_capped(spec, size, MAX_AV_RESPONSE_BYTES)
                .ok_or(StatusCode::RANGE_NOT_SATISFIABLE)?;
            (s, e, true)
        }
        None => (
            0,
            size.saturating_sub(1).min(MAX_AV_RESPONSE_BYTES as u64 - 1),
            size > MAX_AV_RESPONSE_BYTES as u64,
        ),
    };
    let length = (end - start + 1) as usize;
    let bytes = entry
        .read(epoch, start, length)
        .map_err(|_| StatusCode::FORBIDDEN)?;
    let mut builder = Response::builder()
        .status(if partial {
            StatusCode::PARTIAL_CONTENT
        } else {
            StatusCode::OK
        })
        .header(header::CONTENT_TYPE, "video/mp4")
        .header(header::CONTENT_LENGTH, bytes.len())
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CACHE_CONTROL, "no-store")
        .header("X-Content-Type-Options", "nosniff");
    if partial {
        builder = builder.header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{size}"));
    }
    builder
        .body(bytes)
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)
}

pub(super) async fn serve_export_target(
    state: Arc<StudioState>,
    label: String,
    project_id: String,
    handle: String,
    range: Option<String>,
) -> Result<Response<Vec<u8>>, StatusCode> {
    if !popout::is_studio_window(&label) {
        return Err(StatusCode::FORBIDDEN);
    }
    let current_epoch = || -> Result<u64, StatusCode> {
        let epoch = state.auth.transition_epoch();
        state
            .require_epoch(epoch)
            .map_err(|_| StatusCode::FORBIDDEN)?;
        Ok(epoch)
    };
    let epoch = current_epoch()?;
    let entry = state
        .media
        .resolve_export_handle(&project_id, &handle, epoch)
        .map_err(|_| StatusCode::FORBIDDEN)?;

    let permit = state.av_workers.acquire().await?;
    let epoch = current_epoch()?;
    let read_entry = entry.clone();
    let response = tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        build_export_range_response(&read_entry, epoch, range.as_deref())
    })
    .await
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)??;

    current_epoch()?;
    Ok(response)
}
