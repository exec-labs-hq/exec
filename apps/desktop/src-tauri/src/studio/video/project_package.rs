//! Publish a retained, validated Editor snapshot as a separate offline project folder.
use std::future::Future;
use std::path::Path;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant};

use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};
use tauri::Manager;

use super::commands::export_types::{check_export_surface, ensure_export_folder_granted};
use crate::studio::{
    authority, deadline::Deadline, duplicate_stage::DuplicateStage, file_settlement, folder_names,
    host::errors, manifest, state::Project, state::StudioState,
};

const STAGE_BUDGET: Duration = Duration::from_secs(40);
const SETTLEMENT_MARGIN: Duration = Duration::from_secs(3);

struct PrivateStage {
    stage: Arc<DuplicateStage>,
    io: Arc<tokio::sync::Semaphore>,
}

impl Drop for PrivateStage {
    fn drop(&mut self) {
        // A detached settlement task holds the last reference if the call timed out.
        // Do not put directory traversal or removal on the UI/async thread.
        let stage = self.stage.clone();
        let io = self.io.clone();
        tauri::async_runtime::spawn(async move {
            if let Ok(permit) = io.acquire_owned().await {
                let _ = tauri::async_runtime::spawn_blocking(move || {
                    let _permit = permit;
                    if stage.directory().exists() {
                        if let Err(error) = stage.cleanup_after_settlement() {
                            tracing::warn!(target: "video-project-package", code = %error.code, "project package stage could not be cleaned");
                        }
                    }
                }).await;
            }
        });
    }
}

pub(in crate::studio) struct PackageRequest {
    pub project: Arc<Project>,
    pub client_id: String,
    pub caller_actor: Option<String>,
    pub folder: Option<String>,
    pub deadline: Deadline,
}

pub(in crate::studio) async fn save<Fut>(
    state: &Arc<StudioState>,
    request: PackageRequest,
    recheck: impl Fn(Deadline) -> Fut,
) -> Result<Value, ServiceError>
where
    Fut: Future<Output = Result<(), ServiceError>> + Send,
{
    let started = Instant::now();
    let result = save_inner(state, request, recheck).await;
    let outcome = match &result {
        Ok(_) => "done",
        Err(err) if err.code == "timeout" => "timeout",
        Err(err)
            if matches!(
                err.code.as_str(),
                "busy" | "agent_busy" | "not_allowed" | "forbidden" | "invalid_arguments"
            ) =>
        {
            "refused"
        }
        Err(_) => "failed",
    };
    exec_runtime_metrics::inc(
        exec_runtime_metrics::VIDEO_PROJECT_PACKAGES_TOTAL,
        &[("outcome", outcome)],
    );
    exec_runtime_metrics::observe(
        exec_runtime_metrics::VIDEO_PROJECT_PACKAGE_DURATION_SECONDS,
        started.elapsed().as_secs_f64(),
        &[],
    );
    if let Err(error) = &result {
        tracing::warn!(target: "video-project-package", code = %error.code, "project package could not be saved");
    }
    result
}

async fn save_inner<Fut>(
    state: &Arc<StudioState>,
    request: PackageRequest,
    recheck: impl Fn(Deadline) -> Fut,
) -> Result<Value, ServiceError>
where
    Fut: Future<Output = Result<(), ServiceError>> + Send,
{
    let PackageRequest {
        project,
        client_id,
        caller_actor,
        folder,
        deadline,
    } = request;
    check_export_surface(&project)?;
    let epoch = project.grant.local_epoch;
    let _lease = state.host.owned_lease();
    let stage = state
        .blocking(deadline, STAGE_BUDGET, {
            let state = state.clone();
            move || {
                let selected = ensure_export_folder_granted(folder.as_deref())?;
                let folder = selected.map_or_else(
                    || {
                        state
                            .app
                            .path()
                            .download_dir()
                            .map_err(|_| errors::unavailable())
                    },
                    Ok,
                )?;
                let stage = DuplicateStage::create_for_package(folder)?;
                Ok(Arc::new(PrivateStage {
                    stage: Arc::new(stage),
                    io: state.io.clone(),
                }))
            }
        })
        .await?;
    recheck(deadline).await?;
    let generation = project.generation.load(Ordering::Acquire);
    let connection = state
        .host
        .current_connection(epoch, generation)
        .ok_or_else(errors::unavailable)?;
    let outer = deadline.remaining(STAGE_BUDGET)?;
    let budget = outer
        .saturating_sub(SETTLEMENT_MARGIN)
        .max(Duration::from_millis(250));
    let mut payload = json!({
        "projectId": project.id,
        "clientId": client_id,
        "stageDirectory": stage.stage.directory(),
        "stageLease": {"token": stage.stage.token},
    });
    if let Some(actor) = caller_actor {
        payload["callerActor"] = json!(actor);
    }
    let ticket = connection.request(
        state.host.next_request_id()?,
        "project.packageVideo",
        payload,
        budget,
    )?;
    let (sender, receiver) = tokio::sync::oneshot::channel();
    let (stage_hold, host) = (stage.clone(), connection.clone());
    tauri::async_runtime::spawn(async move {
        let settlement = file_settlement::settle(ticket, &host);
        tokio::pin!(settlement);
        match tokio::time::timeout(outer, &mut settlement).await {
            Ok(result) => {
                let _ = sender.send(result);
            }
            Err(_) => {
                host.fail(errors::timeout());
                let _ = sender.send(Err(errors::timeout()));
                let _ = settlement.await;
            }
        }
        drop(stage_hold);
    });
    let reply = receiver
        .await
        .map_err(|_| errors::unavailable())?
        .map_err(package_error)?;
    let (retained, current) =
        authority::project_readable(state, &project.id, Some(&client_id), deadline).await?;
    authority::same_grant(&project.grant, &current)?;
    if !Arc::ptr_eq(&retained, &project) {
        return Err(errors::unavailable());
    }
    recheck(deadline).await?;
    let permit = state
        .io
        .clone()
        .try_acquire_owned()
        .map_err(|_| errors::busy())?;
    let state = state.clone();
    let (sender, receiver) = tokio::sync::oneshot::channel();
    tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        let result = (|| {
            stage.stage.verify()?;
            let snapshot = validate_reply(stage.stage.directory(), &project.id, &reply)?;
            state.auth.commit_in_epoch(epoch, || {
                deadline.remaining(STAGE_BUDGET)?;
                if sender.is_closed() || state.host.current_connection(epoch, generation).is_none()
                {
                    return Err(errors::unavailable());
                }
                stage.stage.publish_package(&snapshot.folder_name)?;
                Ok(())
            })?;
            Ok(json!({
                "folderName": snapshot.folder_name,
                "snapshotHash": snapshot.hash,
                "durationFrames": reply["durationFrames"],
                "fps": reply["fps"],
            }))
        })();
        let _ = sender.send(result);
    });
    // Once the worker begins the atomic rename, report its actual outcome.
    receiver.await.map_err(|_| errors::unavailable())?
}

fn package_error(error: ServiceError) -> ServiceError {
    let message = match error.code.as_str() {
        "agent_busy" => "The agent is still editing the timeline.",
        "busy" => "Wait for media generation or the other project save to finish.",
        "corrupt_media" => "Replace the missing or changed media before saving the project folder.",
        "invalid_arguments" | "conflict" => {
            "Finish pending media and fix timeline issues before saving the project folder."
        }
        "limit" => "This project is too large to save as a folder.",
        "timeout" => "Saving the project folder took too long. Try again.",
        _ => "The project folder could not be saved. Try again.",
    };
    ServiceError::new(error.code, message, error.retryable)
}

struct Snapshot<'a> {
    hash: &'a str,
    folder_name: String,
}

fn validate_reply<'a>(
    stage: &Path,
    project_id: &str,
    reply: &'a Value,
) -> Result<Snapshot<'a>, ServiceError> {
    let found = manifest::read(stage)?;
    if found.id != project_id
        || !crate::studio::files::has_video_timeline(&found)
        || reply["title"].as_str() != Some(found.title.as_str())
    {
        return Err(errors::unavailable());
    }
    let hash = reply["snapshotHash"]
        .as_str()
        .filter(|hash| {
            hash.len() == 64
                && hash
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        })
        .ok_or_else(errors::unavailable)?;
    if !reply["durationFrames"].as_u64().is_some_and(|n| n > 0)
        || !matches!(reply["fps"].as_u64(), Some(24 | 25 | 30 | 60))
    {
        return Err(errors::unavailable());
    }
    let stem = folder_names::clean_export_stem(&found.title);
    let unique = uuid::Uuid::new_v4().simple().to_string();
    let folder_name = format!("{stem}-{}.exec-motion", &unique[..8]);
    Ok(Snapshot { hash, folder_name })
}
