//! Generation status for the MCP `canvas_generation_status` tool (contracts 13.2). It is an
//! immediate Host read; with `wait_s` it waits at most 25 seconds on the registry's change
//! notification. The status is read BEFORE sleeping and again after each wake-up, the
//! notification is only a hint, and no wait ever happens inside the Host's serialized queue.

use std::sync::Arc;
use std::time::{Duration, Instant};

use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};

use crate::studio::{
    deadline::Deadline,
    host::errors,
    manifest, media_registry,
    state::{Project, StudioState},
    validation,
};

pub(crate) const MAX_WAIT: Duration = Duration::from_secs(25);

pub(crate) fn is_terminal(status: &Value) -> bool {
    matches!(
        status.get("state").and_then(Value::as_str),
        Some("done" | "failed" | "cancelled")
    )
}

/// Bounded status; a partial failure must identify exactly its retained delivered nodes.
pub(crate) fn valid(status: &Value) -> bool {
    let number = |key: &str| status.get(key).and_then(Value::as_u64);
    let state = status.get("state").and_then(Value::as_str);
    let (Some(done), Some(total)) = (number("done"), number("total")) else {
        return false;
    };
    let valid_partial = status.get("partial").is_none_or(|partial| {
        partial.as_bool() == Some(true)
            && state == Some("failed")
            && done > 0
            && done < total
            && status
                .get("nodeIds")
                .and_then(Value::as_array)
                .is_some_and(|ids| ids.len() as u64 == done && ids.iter().all(Value::is_string))
    });
    let valid_kind = status.get("kind").is_none_or(|kind| {
        matches!(
            kind.as_str(),
            Some("image" | "music" | "voice" | "sfx" | "transcribe")
        )
    });
    let valid_clip = status.get("clip").is_none_or(|clip| {
        matches!(
            status.get("kind").and_then(Value::as_str),
            Some("music" | "voice" | "sfx")
        ) && clip.as_str().is_some_and(|id| validation::id(id).is_ok())
    });
    let valid_assets = status.get("assets").is_none_or(|assets| {
        state == Some("done")
            && total == 1
            && status.get("clip").is_none()
            && assets.as_array().is_some_and(|assets| {
                assets.len() == 1
                    && valid_asset(status.get("kind").and_then(Value::as_str), &assets[0])
            })
    });
    let valid_elapsed = status
        .get("elapsedS")
        .is_none_or(|elapsed| elapsed.as_u64().is_some());
    let valid_items = status.get("items").is_none_or(|items| {
        items.as_array().is_some_and(|arr| {
            arr.len() <= 4
                && arr.iter().all(|item| {
                    item.get("node").and_then(Value::as_str).is_some()
                        && item.get("state").and_then(Value::as_str).is_some()
                })
        })
    });
    matches!(
        state,
        Some("pending" | "running" | "done" | "failed" | "cancelled")
    ) && (1..=4).contains(&total)
        && done <= total
        && valid_partial
        && valid_kind
        && valid_clip
        && valid_assets
        && valid_elapsed
        && valid_items
        && (state != Some("done") || done == total)
        && status
            .get("nodeIds")
            .is_none_or(|ids| ids.as_array().is_some_and(|ids| ids.len() <= 4))
}

fn valid_asset(kind: Option<&str>, asset: &Value) -> bool {
    let Some(fields) = asset.as_object() else {
        return false;
    };
    let text = |key| fields.get(key).and_then(Value::as_str);
    let number = |key| fields.get(key).and_then(Value::as_u64);
    let (Some(hash), Some(ext), Some(mime)) = (text("hash"), text("ext"), text("mime")) else {
        return false;
    };
    if media_registry::mime(ext) != Some(mime) {
        return false;
    }
    match kind {
        Some("image") => {
            fields.len() == 5
                && manifest::image_reference(hash, ext)
                && ["width", "height"].iter().all(|key| {
                    number(*key)
                        .is_some_and(|value| (1..=media_registry::MAX_IMAGE_SIDE).contains(&value))
                })
        }
        Some("music" | "sfx" | "voice") => {
            fields.len() == 4
                && manifest::audio_reference(hash, ext)
                && number("durationMs")
                    .is_some_and(|duration| (1..=9_007_199_254_740_991).contains(&duration))
        }
        _ => false,
    }
}

/// `deadline` must cover the requested wait plus one Host read; the caller owns it.
pub(crate) async fn wait(
    state: &Arc<StudioState>,
    project: &Arc<Project>,
    generation_id: &str,
    wait_s: Option<u64>,
    deadline: Deadline,
) -> Result<Value, ServiceError> {
    validation::id(generation_id)?;
    let until = Instant::now() + Duration::from_secs(wait_s.unwrap_or(0)).min(MAX_WAIT);
    loop {
        // Enable the wake-up BEFORE reading so a change between read and sleep is not missed.
        let changed = state.generations.changed.notified();
        tokio::pin!(changed);
        changed.as_mut().enable();
        let status = crate::studio::commands::call(
            state,
            project,
            "generation.status",
            json!({"projectId":project.id,"generationId":generation_id}),
            deadline,
        )
        .await?;
        if !valid(&status) {
            return Err(errors::unavailable());
        }
        let left = until.saturating_duration_since(Instant::now());
        if is_terminal(&status) || left.is_zero() {
            return Ok(status);
        }
        tokio::select! {
            _ = &mut changed => {}
            _ = tokio::time::sleep(left) => {}
        }
    }
}
