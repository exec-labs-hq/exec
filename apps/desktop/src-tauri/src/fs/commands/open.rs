use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use tauri::State;

use crate::auth::AuthService;
use crate::fs::{
    current_user, ensure_registered_path, run_finite_fs, workspace_entry_path, workspace_worktree,
};
use crate::reliability::ServiceError;
use crate::store::Store;

async fn registered_file_path(
    path: String,
    store: Arc<Store>,
    user_id: String,
) -> Result<PathBuf, ServiceError> {
    run_finite_fs(move || {
        let roots = store
            .registered_roots(&user_id)
            .map_err(|_| ServiceError::internal())?;
        ensure_registered_path(Path::new(&path), &roots)
            .map_err(|_| super::super::fs_error("The repository file is unavailable."))
    })
    .await
}

async fn open_registered_path(
    path: String,
    reveal: bool,
    store: Arc<Store>,
    user_id: String,
) -> Result<(), ServiceError> {
    let canonical = registered_file_path(path, store, user_id).await?;
    #[cfg(target_os = "macos")]
    let (program, args): (&str, Vec<OsString>) = if reveal {
        ("open", vec!["-R".into(), canonical.as_os_str().to_owned()])
    } else {
        ("open", vec![canonical.as_os_str().to_owned()])
    };
    #[cfg(target_os = "windows")]
    if !reveal {
        return crate::windows_shell::open_path(canonical.as_os_str()).map_err(|_| {
            ServiceError::new(
                "unavailable",
                "The file could not be opened externally.",
                true,
            )
        });
    }
    #[cfg(target_os = "windows")]
    let (program, args): (&str, Vec<OsString>) = (
        "explorer",
        vec!["/select,".into(), canonical.as_os_str().to_owned()],
    );
    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    let (program, args): (&str, Vec<OsString>) = if reveal {
        (
            "xdg-open",
            vec![canonical
                .parent()
                .unwrap_or(&canonical)
                .as_os_str()
                .to_owned()],
        )
    } else {
        ("xdg-open", vec![canonical.as_os_str().to_owned()])
    };
    crate::operation::process::run(
        crate::operation::process::ProcessSpec::new(program, crate::operation::policy::FINITE_GIT)
            .args(args)
            .output_limit_bytes(64 * 1024),
        None,
    )
    .await
    .map(|_| ())
    .map_err(|_| {
        ServiceError::new(
            "unavailable",
            "The file could not be opened externally.",
            true,
        )
    })
}

#[tauri::command]
pub async fn reveal_path(
    path: String,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
) -> Result<(), ServiceError> {
    open_registered_path(path, true, store.inner().clone(), current_user(&auth)?).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn reveal_workspace_entry(
    thread_id: String,
    path: String,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
) -> Result<(), ServiceError> {
    let user_id = current_user(&auth)?;
    let store = store.inner().clone();
    let source = run_finite_fs(move || {
        let worktree = workspace_worktree(&store, &user_id, &thread_id)?;
        workspace_entry_path(&worktree, Path::new(&path))
    })
    .await?;
    #[cfg(target_os = "macos")]
    let (program, args): (&str, Vec<OsString>) = (
        "/usr/bin/open",
        vec!["-R".into(), source.as_os_str().to_owned()],
    );
    #[cfg(not(target_os = "macos"))]
    let (program, args): (&str, Vec<OsString>) = (
        "xdg-open",
        vec![source.parent().unwrap_or(&source).as_os_str().to_owned()],
    );
    crate::operation::process::run(
        crate::operation::process::ProcessSpec::new(program, crate::operation::policy::FINITE_GIT)
            .args(args)
            .output_limit_bytes(64 * 1024),
        None,
    )
    .await
    .map(|_| ())
    .map_err(|_| {
        ServiceError::new(
            "unavailable",
            "The item could not be shown in Finder.",
            true,
        )
    })
}

#[tauri::command]
pub async fn open_path_external(
    path: String,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
) -> Result<(), ServiceError> {
    open_registered_path(path, false, store.inner().clone(), current_user(&auth)?).await
}
