//! Duplicate dispatch retains its stage until the original accepted request settles.
use std::sync::Arc;
use std::time::Duration;

use crate::ui_webview::CallerWebview;
use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};
use tauri::State;

use super::super::admission;
use crate::studio::state::StudioState;
use crate::studio::{
    authority, duplicate_stage::DuplicateStage, file_job::FileJob, file_operations::Kind, files,
    host::errors, manifest,
};

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_project_duplicate(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    thread_id: String,
    project_id: String,
    client_id: String,
    title: String,
) -> Result<Value, ServiceError> {
    let title = files::title(&title)?.to_owned();
    let (deadline, _admission) = admission(&webview, &state).await?;
    let (project, grant) =
        authority::project(&state, &project_id, Some(&client_id), deadline).await?;
    if grant.thread_id != thread_id {
        return Err(errors::invalid());
    }
    let host_lease = state.host.owned_lease();
    let generation = project
        .generation
        .load(std::sync::atomic::Ordering::Acquire);
    let connection = state
        .host
        .current_connection(grant.local_epoch, generation)
        .ok_or_else(errors::unavailable)?;
    let operation = state.file_operations.start(
        project_id,
        Some(client_id),
        &grant,
        Kind::DuplicateCanvas,
        false,
    )?;
    let token = operation.token.clone();
    let job = Arc::new(FileJob {
        state: state.inner().clone(),
        project,
        operation: operation.clone(),
        connection,
        deadline,
        _lease: host_lease,
    });
    tauri::async_runtime::spawn(async move {
        operation.finish(duplicate(job, title).await);
    });
    Ok(json!({"state":"pending","operationToken":token}))
}

async fn duplicate(job: Arc<FileJob>, title: String) -> Result<Value, ServiceError> {
    let _lease = job.state.host.owned_lease();
    job.check().await?;
    let owner = job.operation.retain_work()?;
    let permit = job
        .state
        .io
        .clone()
        .try_acquire_owned()
        .map_err(|_| errors::busy())?;
    let worker = job.clone();
    let checked_title = title.clone();
    let (stage, slug, wiring_dir) = tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        worker.check_effect()?;
        let grant = &worker.operation.grant;
        let slug = choose_slug(grant, &checked_title)?;
        // Both content and wiring stay private to this operation until content publication wins.
        let stage = Arc::new(DuplicateStage::create(grant)?);
        let wiring_dir = stage.wiring_directory().to_owned();
        if let Err(error) = worker.check_effect() {
            let _ = stage.cleanup_after_settlement();
            return Err(error);
        }
        Ok::<_, ServiceError>((stage, slug, wiring_dir))
    })
    .await
    .map_err(|_| errors::unavailable())??;
    let dispatched=async {
        job.check().await?;
        job.connection.request(job.state.host.next_request_id()?,"project.duplicate",json!({
            "projectId":job.project.id,"clientId":job.operation.client_id,"projectDir":stage.directory(),
            "wiringDir":wiring_dir,"slug":slug,"title":title,"stageLease":{"token":stage.token}}),
            job.deadline.remaining(Duration::from_secs(30))?)
    }.await;
    let ticket = match dispatched {
        Ok(ticket) => ticket,
        Err(error) => {
            let io = job
                .state
                .io
                .clone()
                .acquire_owned()
                .await
                .map_err(|_| errors::unavailable())?;
            tauri::async_runtime::spawn_blocking(move || {
                let (_owner, _io) = (owner, io);
                stage.cleanup_after_settlement()
            })
            .await
            .map_err(|_| errors::unavailable())??;
            return Err(error);
        }
    };
    let operation = job.operation.clone();
    let connection = job.connection.clone();
    let io = job.state.io.clone();
    crate::studio::duplicate_settlement::settle_duplicate_call(stage,ticket,connection,operation,owner,io,move|stage,value|async move {
        job.check().await?;
        let id=value.get("projectId").and_then(Value::as_str).filter(|id|manifest::project_id(id)).ok_or_else(errors::unavailable)?.to_owned();
        if value.as_object().is_none_or(|map|map.len()!=2) || value.get("slug").and_then(Value::as_str)!=Some(slug.as_str()) {
            return Err(errors::unavailable());
        }
        let worker=job.clone();let checked_slug=slug.clone();let checked_id=id.clone();
        let permit=job.state.io.clone().try_acquire_owned().map_err(|_|errors::busy())?;
        tauri::async_runtime::spawn_blocking(move|| {
            let _permit=permit;
            worker.check_effect()?;
            if manifest::read(stage.directory())?.id!=checked_id {return Err(errors::invalid());}
            stage.publish(&checked_slug)?;
            Ok::<_,ServiceError>(())
        }).await.map_err(|_|errors::unavailable())??;
        job.check().await?;
        Ok(json!({"kind":"duplicate_canvas","projectId":id,"dirLabel":files::dir_label(files::Root::Saved,&slug),"slug":slug}))
    }).await
}

fn choose_slug(grant: &authority::Grant, title: &str) -> Result<String, ServiceError> {
    let root = files::root(grant, files::Root::Saved, true)?;
    let mut base = String::new();
    for character in title.chars() {
        if character.is_ascii_alphanumeric() {
            base.push(character.to_ascii_lowercase());
        } else if !base.is_empty() && !base.ends_with('-') {
            base.push('-');
        }
    }
    base.truncate(64);
    base = base.trim_matches('-').to_owned();
    if base.is_empty() {
        base = "canvas".into();
    }
    for index in 1..=100_000 {
        let suffix = if index == 1 {
            String::new()
        } else {
            format!("-{index}")
        };
        let prefix = &base[..base.len().min(64 - suffix.len())];
        let candidate = format!("{}{suffix}", prefix.trim_end_matches('-'));
        match root.join(&candidate).symlink_metadata() {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(candidate),
            Err(_) => return Err(errors::invalid()),
            Ok(_) => {}
        }
    }
    Err(errors::busy())
}
