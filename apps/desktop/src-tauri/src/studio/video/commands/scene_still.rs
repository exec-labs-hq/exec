//! `studio_scene_still`: renders one frame of one scene of the current cut, registers it, and links it to the board.
//! The request names the scene and the revision the person is looking at; the Host refuses a stale one.
use std::sync::Arc;
use std::time::Duration;

use crate::ui_webview::CallerWebview;
use exec_domain::reliability::ServiceError;
use serde::Deserialize;
use serde_json::Value;
use tauri::ipc::{InvokeBody, Request};
use tauri::State;

use super::timeline::check_timeline_edit_fence;
use crate::studio::{
    authority,
    commands::{admission_with_deadline, call},
    host::errors,
    manifest,
    state::StudioState,
    validation,
    video::{
        helper::{resolve_helper_binary, HelperConfig},
        scene_still::{render_scene_still, SceneStillRequest},
    },
};

/// Shorter than the UI's 45 s watchdog, so the command answers before the watchdog fires.
const STILL_DEADLINE: Duration = Duration::from_secs(40);
const MAX_STILL_FRAME: u64 = 60 * 60 * 60;

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct SceneStillArgs {
    pub(crate) project_id: String,
    pub(crate) client_id: String,
    pub(crate) scene_id: String,
    pub(crate) expected_revision: String,
    pub(crate) at_f: u64,
}

pub(crate) fn valid_revision(value: &str) -> bool {
    value.strip_prefix("sr2:").is_some_and(|hex| {
        hex.len() == 16
            && hex
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    })
}

pub(crate) fn decode_scene_still_args(body: &InvokeBody) -> Result<SceneStillArgs, ServiceError> {
    let args: SceneStillArgs = match body {
        InvokeBody::Json(value) => {
            serde_json::from_value(value.clone()).map_err(|_| errors::invalid())?
        }
        InvokeBody::Raw(_) => return Err(errors::invalid()),
    };
    if !manifest::project_id(&args.project_id)
        || validation::id(&args.client_id).is_err()
        || validation::id(&args.scene_id).is_err()
        || !valid_revision(&args.expected_revision)
        || args.at_f > MAX_STILL_FRAME
    {
        return Err(errors::invalid());
    }
    Ok(args)
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_scene_still(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    request: Request<'_>,
) -> Result<Value, ServiceError> {
    let args = decode_scene_still_args(request.body())?;
    let (deadline, _admission) = admission_with_deadline(&webview, &state, STILL_DEADLINE).await?;
    let (project, grant) =
        authority::project(&state, &args.project_id, Some(&args.client_id), deadline).await?;
    state.require_epoch(grant.local_epoch)?;
    let host_generation = state.host.generation();
    let fence = || async {
        let current = state.project(&args.project_id, Some(&args.client_id))?;
        let active = current
            .clients
            .lock()
            .map_err(|_| errors::unavailable())?
            .get(&args.client_id)
            .is_some_and(|binding| binding.active(host_generation));
        check_timeline_edit_fence(&project, &current, &grant, active, host_generation)
    };
    fence().await?;
    let executable = resolve_helper_binary().map_err(|_| {
        ServiceError::new(
            "engine_unavailable",
            "Media processing is unavailable in this build.",
            false,
        )
    })?;
    let config = HelperConfig::new(executable, state.app_data_dir.clone());
    let (st, pr, fence_ref) = (&*state, &project, &fence);
    render_scene_still(
        SceneStillRequest {
            config: &config,
            jobs: &state.jobs,
            project_id: &args.project_id,
            project_directory: &project.directory,
            client_id: &args.client_id,
            actor: &grant.actor,
            local_epoch: grant.local_epoch,
            scene_id: &args.scene_id,
            expected_revision: &args.expected_revision,
            at_f: args.at_f,
            deadline,
        },
        |op, body| async move {
            // Only the commit writes the board, so only it takes the single writer slot. Capture never blocks edits.
            let _slot = if op == "timeline.still_commit" {
                let slot = tokio::time::timeout(
                    deadline.remaining(STILL_DEADLINE)?,
                    pr.timeline_write.clone().acquire_owned(),
                )
                .await
                .map_err(|_| errors::timeout())?
                .map_err(|_| errors::unavailable())?;
                fence_ref().await?;
                Some(slot)
            } else {
                None
            };
            call(st, pr, op, body, deadline).await
        },
        fence,
        |hash, ext| {
            if ext.eq_ignore_ascii_case("woff2") {
                state.media.resolve_font_path(&project, hash)
            } else {
                state.media.resolve_media_path(&project, hash, ext)
            }
        },
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn decode(value: Value) -> Result<SceneStillArgs, ServiceError> {
        decode_scene_still_args(&InvokeBody::Json(value))
    }

    #[test]
    fn scene_still_args_name_the_scene_and_its_reviewed_revision() {
        let id = "cp_11111111-1111-1111-1111-111111111111";
        let ok = json!({"project_id": id, "client_id": "client-a", "scene_id": "s2", "expected_revision": "sr2:0123456789abcdef", "at_f": 135});
        assert_eq!(decode(ok.clone()).unwrap().at_f, 135);
        for (key, bad) in [
            ("at_f", json!(-1)),
            ("at_f", json!(216_001)),
            ("project_id", json!("nope")),
            ("scene_id", json!("")),
            ("expected_revision", json!("pr1:0123456789abcdef")),
            ("expected_revision", json!("sr2:xyz")),
        ] {
            let mut body = ok.clone();
            body[key] = bad;
            assert!(decode(body).is_err(), "{key}");
        }
        let mut extra = ok.clone();
        extra["path"] = json!("/x");
        assert!(decode(extra).is_err());
        let mut missing = ok;
        missing.as_object_mut().unwrap().remove("scene_id");
        assert!(decode(missing).is_err());
        assert!(decode_scene_still_args(&InvokeBody::Raw(vec![1])).is_err());
    }
}
