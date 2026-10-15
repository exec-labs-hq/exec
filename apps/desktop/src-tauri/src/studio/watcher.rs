//! Bounded metadata callback and content-based own-write suppression.
use std::collections::BTreeSet;
use std::future::Future;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Weak};
use std::time::Duration;

use exec_domain::reliability::ServiceError;
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use serde_json::json;
use sha2::{Digest, Sha256};
use tokio::sync::{mpsc, watch};

use super::{
    authority, commands,
    deadline::Deadline,
    file_io, files,
    host::errors,
    manifest,
    state::{Project, StudioState},
};

pub(crate) struct ProjectWatcher {
    _watcher: RecommendedWatcher,
    stop: watch::Sender<bool>,
}
impl Drop for ProjectWatcher {
    fn drop(&mut self) {
        let _ = self.stop.send(true);
    }
}

pub(crate) fn start(
    state: Weak<StudioState>,
    project: Weak<Project>,
) -> Result<ProjectWatcher, ServiceError> {
    let current = project.upgrade().ok_or_else(errors::unavailable)?;
    let directory = current.directory.clone();
    let root = directory.clone();
    let (sender, receiver) = mpsc::channel(128);
    let overflow = Arc::new(AtomicBool::new(false));
    let dropped = overflow.clone();
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
        let _ = catch_unwind(AssertUnwindSafe(|| {
            let message = event.ok().map(|event| {
                event
                    .paths
                    .into_iter()
                    .take(1_001)
                    .filter_map(|path| {
                        path.strip_prefix(&root)
                            .ok()
                            .map(|name| name.to_string_lossy().into_owned())
                    })
                    .collect::<Vec<_>>()
            });
            if sender.try_send(message).is_err() {
                dropped.store(true, Ordering::Release);
            }
        }));
    })
    .map_err(|_| errors::unavailable())?;
    watcher
        .watch(&directory, RecursiveMode::Recursive)
        .map_err(|_| errors::unavailable())?;
    // Parent observation preserves deletion/recreation detection after a watched folder vanishes.
    watcher
        .watch(
            directory.parent().ok_or_else(errors::invalid)?,
            RecursiveMode::NonRecursive,
        )
        .map_err(|_| errors::unavailable())?;
    let (stop, stopped) = watch::channel(false);
    tauri::async_runtime::spawn(run(state, project, receiver, overflow, stopped));
    Ok(ProjectWatcher {
        _watcher: watcher,
        stop,
    })
}

async fn run(
    state: Weak<StudioState>,
    project: Weak<Project>,
    mut receiver: mpsc::Receiver<Option<Vec<String>>>,
    overflow: Arc<AtomicBool>,
    mut stopped: watch::Receiver<bool>,
) {
    let mut pending = BTreeSet::new();
    let mut rescan = false;
    let mut missing = false;
    let mut ticks = tokio::time::interval(Duration::from_millis(300));
    ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        tokio::select! {
            changed=stopped.changed()=>{if changed.is_err() || *stopped.borrow() {return;}},
            item=receiver.recv()=>{
                let Some(item)=item else {return;};
                match item {
                    Some(paths)=>for path in paths {
                        if path.is_empty() {rescan=true;}
                        else if persisted_file(&path) {pending.insert(path);}
                        else if path=="pages" {rescan=true;}
                        if pending.len()>1_000 {pending.clear();rescan=true;break;}
                    },
                    None=>rescan=true,
                }
            },
            _=ticks.tick()=>{
                rescan|=overflow.swap(false,Ordering::AcqRel);
                if pending.is_empty() && !rescan {continue;}
                let Some(state)=state.upgrade() else {return;};
                let Some(project)=project.upgrade() else {return;};
                if state.require_epoch(project.grant.local_epoch).is_err() {return;}
                let deadline=Deadline::command();
                let Ok(((current,_),requested,scan))=authorize_changes(&mut pending,&mut rescan,
                    authority::project(&state,&project.id,None,deadline)).await else {continue;};
                if !Arc::ptr_eq(&current,&project) {return;}
                let files=changed(&state,&project,requested,scan,deadline).await;
                if !state.project(&project.id,None).is_ok_and(|current|Arc::ptr_eq(&current,&project)) {return;}
                match files {
                    Err(error) if error.code=="studio_project_missing"=>{
                        if !missing && state.require_epoch(project.grant.local_epoch).is_ok() {
                            super::popout::emit_studio(&state.app,"studio://project-state",json!({"projectId":project.id,"state":"missing"}));
                            missing=true;
                        }
                    },
                    Ok(paths) if !paths.is_empty()=>{
                        if commands::call(&state,&project,"files.changed",json!({"projectId":project.id,"paths":paths}),deadline).await.is_err()
                            && state.require_epoch(project.grant.local_epoch).is_ok() {
                            super::popout::emit_studio(&state.app,"studio://save-failed",json!({"projectId":project.id,
                                "message":"A canvas file is unavailable. Your saved work is still available."}));
                        }
                    },
                    Err(error) if matches!(error.code.as_str(),"busy"|"timeout")=>rescan=true,
                    _=>{},
                }
            },
        }
    }
}

async fn changed(
    state: &Arc<StudioState>,
    project: &Arc<Project>,
    mut paths: BTreeSet<String>,
    rescan: bool,
    deadline: Deadline,
) -> Result<Vec<String>, ServiceError> {
    let grant = project.grant.clone();
    let slug = project.slug.clone();
    let root = project.root;
    let hashes = project
        .saved_hashes
        .lock()
        .map_err(|_| errors::unavailable())?
        .clone();
    state
        .blocking(deadline, Duration::from_secs(42), move || {
            let directory = files::project(&grant, root, &slug)?;
            if rescan {
                paths.extend(hashes.keys().cloned());
                paths.insert(manifest::FILE.to_owned());
                if let Ok(manifest) = manifest::read(&directory) {
                    paths.extend(manifest.pages.into_iter().map(|page| page.file));
                }
            }
            if paths.len() > 1_002 {
                return Err(errors::too_large());
            }
            Ok(paths
                .into_iter()
                .filter(|file| {
                    let limit = if file == manifest::FILE {
                        manifest::MANIFEST_LIMIT
                    } else {
                        32 * 1024 * 1024
                    };
                    match file_io::read(&directory, Path::new(file), limit) {
                        Ok(bytes) => {
                            hashes.get(file) != Some(&format!("{:x}", Sha256::digest(&bytes)))
                        }
                        Err(_) => true,
                    }
                })
                .collect())
        })
        .await
}

pub(crate) fn persisted_file(value: &str) -> bool {
    if value == manifest::FILE {
        return true;
    }
    let Some(file) = value
        .strip_prefix("pages/")
        .and_then(|name| name.strip_suffix(".jsonl"))
    else {
        return false;
    };
    let Some((index, slug)) = file.split_once('-') else {
        return false;
    };
    (3..=6).contains(&index.len())
        && index.bytes().all(|byte| byte.is_ascii_digit())
        && !slug.is_empty()
        && !slug.starts_with('-')
        && !slug.ends_with('-')
        && slug.split('-').all(|part| {
            !part.is_empty()
                && part
                    .bytes()
                    .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit())
        })
}

async fn authorize_changes<T, F>(
    pending: &mut BTreeSet<String>,
    rescan: &mut bool,
    authorization: F,
) -> Result<(T, BTreeSet<String>, bool), ServiceError>
where
    F: Future<Output = Result<T, ServiceError>>,
{
    let current = authorization.await?;
    let paths = std::mem::take(pending);
    let scan = std::mem::take(rescan);
    Ok((current, paths, scan))
}

#[cfg(test)]
mod tests;
