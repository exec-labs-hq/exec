//! Managed project mutations. These commands accept ownership quickly and run
//! all external tools through the supervised process runner.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use tauri::{AppHandle, Manager, State};

use crate::auth::AuthService;
use crate::operation::policy;
use crate::operation::process::{self, ProcessFailure, ProcessFailureKind, ProcessSpec};
use crate::operation::{
    emit_progress, emit_terminal, OperationCancellation, OperationKind, OperationManager,
    OperationSnapshot, OperationState,
};
use crate::reliability::ServiceError;
use crate::store::{Project, Store, Thread};

fn safe_error(code: &str, message: &str, retryable: bool) -> ServiceError {
    ServiceError::new(code, message, retryable)
}

fn signed_in_user(auth: &AuthService) -> Result<String, ServiceError> {
    auth.current_user_id().ok_or_else(|| {
        safe_error(
            "authentication_required",
            "Sign in to manage projects.",
            false,
        )
    })
}

fn db_error() -> ServiceError {
    safe_error(
        "unavailable",
        "The local project database is unavailable.",
        true,
    )
}

fn io_error(message: &str) -> ServiceError {
    safe_error("io_failed", message, true)
}

async fn cleanup_owned(path: &Path, timeout: std::time::Duration) -> bool {
    match tokio::time::timeout(timeout, tokio::fs::remove_dir_all(path)).await {
        Ok(Ok(())) => true,
        Ok(Err(error)) => error.kind() == std::io::ErrorKind::NotFound,
        Err(_) => false,
    }
}

fn cleanup_warning(_path: &Path) -> ServiceError {
    ServiceError::new(
        "io_failed",
        "The operation stopped, but Vox could not remove the incomplete folder.",
        false,
    )
    .with_action(
        crate::reliability::SuggestedActionKind::RevealPath,
        "Reveal folder",
    )
}

fn progress_callback(
    app: AppHandle,
    operation_id: String,
    phase: &'static str,
    message: &'static str,
) -> process::ProgressCallback {
    Arc::new(move |_| {
        let manager = app.state::<OperationManager>();
        if let Ok(snapshot) = manager.progress(&operation_id, phase, message, None) {
            let _ = emit_progress(&app, &snapshot);
        }
    })
}

#[allow(clippy::too_many_arguments)]
async fn git_command(
    app: &AppHandle,
    operation_id: &str,
    repo: Option<&Path>,
    args: Vec<OsString>,
    cancellation: Option<OperationCancellation>,
    operation_policy: policy::OperationPolicy,
    phase: &'static str,
    message: &'static str,
) -> Result<process::ProcessOutput, ProcessFailure> {
    let mut all_args = Vec::new();
    if let Some(repo) = repo {
        all_args.push(OsString::from("-C"));
        all_args.push(repo.as_os_str().to_owned());
    }
    all_args.extend(args);
    process::run(
        ProcessSpec::new("git", operation_policy)
            .args(all_args)
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GCM_INTERACTIVE", "Never")
            .env("GIT_SSH_COMMAND", "ssh -o BatchMode=yes")
            .on_progress(progress_callback(
                app.clone(),
                operation_id.to_string(),
                phase,
                message,
            )),
        cancellation,
    )
    .await
}

/// True when `path` is already inside a Git work tree.
///
/// Probed separately from [`ensure_repository`] so the caller knows whether a
/// later `git init` made the resulting `.git` directory operation-owned, and
/// therefore safe to remove during compensation.
async fn is_repository(
    app: &AppHandle,
    operation_id: &str,
    path: &Path,
    cancellation: OperationCancellation,
) -> bool {
    git_command(
        app,
        operation_id,
        Some(path),
        vec!["rev-parse".into(), "--is-inside-work-tree".into()],
        Some(cancellation),
        policy::REGISTER_PROJECT,
        "inspect_repository",
        "Inspecting repository…",
    )
    .await
    .map(|output| output.stdout.trim() == "true")
    .unwrap_or(false)
}

/// Remove only the repository metadata this operation created.
///
/// Scoped to `<project>/.git` and only ever called when the folder was proven
/// not to be a repository beforehand, so user files are never deleted.
async fn cleanup_created_repository(path: &Path) -> bool {
    let git_dir = path.join(".git");
    match tokio::time::timeout(
        policy::REGISTER_PROJECT.cleanup_timeout,
        tokio::fs::remove_dir_all(&git_dir),
    )
    .await
    {
        Ok(Ok(())) => true,
        Ok(Err(error)) => error.kind() == std::io::ErrorKind::NotFound,
        Err(_) => false,
    }
}

async fn ensure_repository(
    app: &AppHandle,
    operation_id: &str,
    path: &Path,
    cancellation: OperationCancellation,
    was_repository: bool,
) -> Result<String, ProcessFailure> {
    if !was_repository {
        let init = git_command(
            app,
            operation_id,
            Some(path),
            vec!["init".into(), "-b".into(), "main".into()],
            Some(cancellation.clone()),
            policy::REGISTER_PROJECT,
            "initialize_repository",
            "Initializing Git repository…",
        )
        .await;
        if init.is_err() {
            git_command(
                app,
                operation_id,
                Some(path),
                vec!["init".into()],
                Some(cancellation.clone()),
                policy::REGISTER_PROJECT,
                "initialize_repository",
                "Initializing Git repository…",
            )
            .await?;
            git_command(
                app,
                operation_id,
                Some(path),
                vec!["branch".into(), "-M".into(), "main".into()],
                Some(cancellation.clone()),
                policy::REGISTER_PROJECT,
                "initialize_repository",
                "Creating the main branch…",
            )
            .await?;
        }
    }

    let head = git_command(
        app,
        operation_id,
        Some(path),
        vec!["rev-parse".into(), "--verify".into(), "HEAD".into()],
        Some(cancellation.clone()),
        policy::REGISTER_PROJECT,
        "inspect_repository",
        "Inspecting repository history…",
    )
    .await;
    if head.is_err() {
        git_command(
            app,
            operation_id,
            Some(path),
            vec!["add".into(), "-A".into()],
            Some(cancellation.clone()),
            policy::REGISTER_PROJECT,
            "initialize_repository",
            "Adding project files…",
        )
        .await?;
        git_command(
            app,
            operation_id,
            Some(path),
            vec![
                "-c".into(),
                "user.name=Vox".into(),
                "-c".into(),
                "user.email=vox@localhost".into(),
                "commit".into(),
                "--allow-empty".into(),
                "-m".into(),
                "Initialize project".into(),
            ],
            Some(cancellation.clone()),
            policy::REGISTER_PROJECT,
            "initialize_repository",
            "Creating the initial commit…",
        )
        .await?;
    }

    let branch = git_command(
        app,
        operation_id,
        Some(path),
        vec![
            "symbolic-ref".into(),
            "--quiet".into(),
            "--short".into(),
            "HEAD".into(),
        ],
        Some(cancellation.clone()),
        policy::REGISTER_PROJECT,
        "inspect_repository",
        "Reading the current branch…",
    )
    .await;
    match branch {
        Ok(output) if !output.stdout.trim().is_empty() => Ok(output.stdout.trim().to_string()),
        _ => {
            git_command(
                app,
                operation_id,
                Some(path),
                vec!["branch".into(), "-f".into(), "main".into(), "HEAD".into()],
                Some(cancellation),
                policy::REGISTER_PROJECT,
                "initialize_repository",
                "Creating the main branch…",
            )
            .await?;
            Ok("main".into())
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn register_path(
    app: &AppHandle,
    operation_id: &str,
    store: Arc<Store>,
    user_id: String,
    path: PathBuf,
    origin: &'static str,
    remote_url: Option<String>,
    cancellation: OperationCancellation,
) -> Result<Project, ServiceError> {
    let canonical = path
        .canonicalize()
        .map_err(|_| io_error("The project folder is unavailable."))?;
    let canonical_string = canonical.to_string_lossy().into_owned();
    let lookup_store = store.clone();
    let lookup_user = user_id.clone();
    let lookup_path = canonical_string.clone();
    if let Some(existing) = tauri::async_runtime::spawn_blocking(move || {
        lookup_store.project_by_path(&lookup_user, &lookup_path)
    })
    .await
    .map_err(|_| db_error())?
    .map_err(|_| db_error())?
    {
        return Ok(existing);
    }

    // Probed before any mutation so compensation knows whether the `.git`
    // directory belongs to this operation or to the user.
    let was_repository = is_repository(app, operation_id, &canonical, cancellation.clone()).await;
    let outcome = build_and_persist_project(
        app,
        operation_id,
        store,
        user_id,
        &canonical,
        canonical_string,
        origin,
        remote_url,
        cancellation,
        was_repository,
    )
    .await;
    if outcome.is_err() && !was_repository {
        // Cancelling or failing registration must leave the user's folder exactly
        // as it was. Only the repository metadata this operation created is
        // removed; project files are never touched.
        if !cleanup_created_repository(&canonical).await {
            return Err(ServiceError::new(
                "cleanup_failed",
                "Opening the project stopped, but Vox could not remove the Git repository it created. Your files were not changed.",
                false,
            )
            .with_action(
                crate::reliability::SuggestedActionKind::RevealPath,
                "Reveal folder",
            ));
        }
    }
    outcome
}

#[allow(clippy::too_many_arguments)]
async fn build_and_persist_project(
    app: &AppHandle,
    operation_id: &str,
    store: Arc<Store>,
    user_id: String,
    canonical: &Path,
    canonical_string: String,
    origin: &'static str,
    remote_url: Option<String>,
    cancellation: OperationCancellation,
    was_repository: bool,
) -> Result<Project, ServiceError> {
    let base_branch = ensure_repository(app, operation_id, canonical, cancellation, was_repository)
        .await
        .map_err(|failure| failure.error)?;
    let now = chrono::Utc::now().timestamp();
    let project = Project {
        id: uuid::Uuid::new_v4().to_string(),
        name: canonical
            .file_name()
            .and_then(|name| name.to_str())
            .filter(|name| !name.is_empty())
            .unwrap_or("Project")
            .to_string(),
        path: canonical_string,
        base_branch,
        origin: origin.into(),
        remote_url,
        color: Some("orange".into()),
        avatar_url: None,
        created_at: now,
        updated_at: now,
    };
    let insert_store = store;
    let insert_user = user_id;
    let inserted = project.clone();
    tauri::async_runtime::spawn_blocking(move || {
        insert_store.insert_project(&insert_user, &inserted)
    })
    .await
    .map_err(|_| db_error())?
    .map_err(|_| db_error())?;
    Ok(project)
}

fn process_terminal(failure: &ProcessFailure) -> OperationState {
    match failure.kind {
        ProcessFailureKind::Cancelled => OperationState::Cancelled,
        ProcessFailureKind::InactivityTimeout | ProcessFailureKind::HardTimeout => {
            OperationState::TimedOut
        }
        _ => OperationState::Failed,
    }
}

fn finish_success<T: serde::Serialize>(app: &AppHandle, id: &str, value: &T, message: &str) {
    let manager = app.state::<OperationManager>();
    let result = serde_json::to_value(value).ok();
    if let Ok(transition) = manager.finish(
        id,
        OperationState::Succeeded,
        "complete",
        message,
        None,
        result,
    ) {
        if transition.committed {
            let _ = emit_terminal(app, &transition.snapshot);
        }
    }
}

fn finish_failure(app: &AppHandle, id: &str, state: OperationState, error: ServiceError) {
    let manager = app.state::<OperationManager>();
    let phase = match state {
        OperationState::Cancelled => "cancelled",
        OperationState::TimedOut => "timed_out",
        _ => "failed",
    };
    let message = error.message.clone();
    if let Ok(transition) = manager.finish(id, state, phase, message, Some(error), None) {
        if transition.committed {
            let _ = emit_terminal(app, &transition.snapshot);
        }
    }
}

fn accept(
    app: &AppHandle,
    kind: OperationKind,
    target: Option<String>,
    message: &str,
) -> Result<(OperationSnapshot, OperationCancellation), ServiceError> {
    let manager = app.state::<OperationManager>();
    let started = manager.start(kind, target, "starting", message)?;
    emit_progress(app, &started.snapshot)?;
    Ok((started.snapshot, started.cancellation))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn start_clone(
    app: AppHandle,
    url: String,
    location: String,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
) -> Result<OperationSnapshot, ServiceError> {
    let user_id = signed_in_user(&auth)?;
    let name = repository_name(&url)?;
    let parent = PathBuf::from(location)
        .canonicalize()
        .map_err(|_| io_error("The clone location is unavailable."))?;
    if !parent.is_dir() {
        return Err(io_error("The clone location is not a folder."));
    }
    let target = parent.join(name);
    if target.exists() {
        return Err(safe_error(
            "conflict",
            "A folder with this repository name already exists here.",
            false,
        ));
    }
    let (snapshot, cancellation) = accept(
        &app,
        OperationKind::CloneRepository,
        Some(target.to_string_lossy().into_owned()),
        "Starting repository clone…",
    )?;
    let id = snapshot.id.clone();
    let task_app = app.clone();
    let task_store = store.inner().clone();
    tauri::async_runtime::spawn(async move {
        let clone = git_command(
            &task_app,
            &id,
            None,
            vec![
                "clone".into(),
                "--progress".into(),
                "--".into(),
                url.clone().into(),
                target.as_os_str().to_owned(),
            ],
            Some(cancellation.clone()),
            policy::GIT_CLONE,
            "clone",
            "Cloning repository…",
        )
        .await;
        if let Err(failure) = clone {
            let state = process_terminal(&failure);
            let cleaned = cleanup_owned(&target, policy::GIT_CLONE.cleanup_timeout).await;
            let error = if cleaned {
                failure.error
            } else {
                cleanup_warning(&target)
            };
            finish_failure(&task_app, &id, state, error);
            return;
        }
        match register_path(
            &task_app,
            &id,
            task_store,
            user_id,
            target.clone(),
            "github",
            Some(url),
            cancellation,
        )
        .await
        {
            Ok(project) => finish_success(&task_app, &id, &project, "Repository cloned."),
            Err(error) => {
                let state = if error.code == "cancelled" {
                    OperationState::Cancelled
                } else {
                    OperationState::Failed
                };
                let cleaned = cleanup_owned(&target, policy::GIT_CLONE.cleanup_timeout).await;
                finish_failure(
                    &task_app,
                    &id,
                    state,
                    if cleaned {
                        error
                    } else {
                        cleanup_warning(&target)
                    },
                );
            }
        }
    });
    Ok(snapshot)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn start_register_project(
    app: AppHandle,
    path: String,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
) -> Result<OperationSnapshot, ServiceError> {
    let user_id = signed_in_user(&auth)?;
    let canonical = PathBuf::from(path)
        .canonicalize()
        .map_err(|_| io_error("The project folder is unavailable."))?;
    let (snapshot, cancellation) = accept(
        &app,
        OperationKind::RegisterProject,
        Some(canonical.to_string_lossy().into_owned()),
        "Opening project…",
    )?;
    let id = snapshot.id.clone();
    let task_app = app.clone();
    let task_store = store.inner().clone();
    tauri::async_runtime::spawn(async move {
        match register_path(
            &task_app,
            &id,
            task_store,
            user_id,
            canonical,
            "local",
            None,
            cancellation,
        )
        .await
        {
            Ok(project) => finish_success(&task_app, &id, &project, "Project opened."),
            Err(error) => {
                let state = if error.code == "cancelled" {
                    OperationState::Cancelled
                } else if error.code.contains("timed_out") {
                    OperationState::TimedOut
                } else {
                    OperationState::Failed
                };
                finish_failure(&task_app, &id, state, error);
            }
        }
    });
    Ok(snapshot)
}

fn repository_name(url: &str) -> Result<String, ServiceError> {
    if !(url.starts_with("https://") || url.starts_with("ssh://")) {
        return Err(safe_error(
            "invalid_input",
            "Enter an HTTPS or SSH Git repository URL.",
            false,
        ));
    }
    let authority = url
        .split_once("://")
        .map(|(_, rest)| rest.split('/').next().unwrap_or(""))
        .unwrap_or("");
    if authority.is_empty()
        || (url.starts_with("https://") && authority.contains('@'))
        || authority
            .split_once('@')
            .is_some_and(|(userinfo, _)| userinfo.contains(':'))
    {
        return Err(safe_error(
            "invalid_input",
            "Repository URLs must not contain embedded credentials.",
            false,
        ));
    }
    url.trim_end_matches('/')
        .rsplit('/')
        .next()
        .map(|name| name.trim_end_matches(".git"))
        .filter(|name| !name.is_empty() && *name != "." && *name != "..")
        .map(str::to_string)
        .ok_or_else(|| safe_error("invalid_input", "Enter a valid Git repository URL.", false))
}

fn validate_project_name(name: &str) -> Result<String, ServiceError> {
    let name = name.trim();
    let valid = !name.is_empty()
        && name.len() <= 80
        && !name.starts_with('.')
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_');
    if valid {
        Ok(name.to_string())
    } else {
        Err(safe_error(
            "invalid_input",
            "Project names may contain only letters, numbers, '-' and '_'.",
            false,
        ))
    }
}

async fn tool_command(
    app: &AppHandle,
    operation_id: &str,
    program: &'static str,
    args: Vec<OsString>,
    cwd: &Path,
    cancellation: OperationCancellation,
) -> Result<process::ProcessOutput, ProcessFailure> {
    process::run(
        ProcessSpec::new(program, policy::SCAFFOLD)
            .args(args)
            .cwd(cwd)
            .on_progress(progress_callback(
                app.clone(),
                operation_id.to_string(),
                "scaffold",
                "Creating project files…",
            )),
        Some(cancellation),
    )
    .await
}

fn create_empty_project(target: &Path) -> Result<(), ServiceError> {
    std::fs::create_dir(target)
        .map_err(|_| io_error("The project folder could not be created."))?;
    let name = target
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("Project");
    std::fs::write(
        target.join("README.md"),
        format!("# {name}\n\nCreated with Vox Quick start.\n"),
    )
    .map_err(|_| io_error("The project README could not be written."))?;
    std::fs::write(
        target.join(".gitignore"),
        ".DS_Store\n.env\n.env.local\nnode_modules/\n__pycache__/\n.venv/\n",
    )
    .map_err(|_| io_error("The project ignore file could not be written."))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn start_scaffold(
    app: AppHandle,
    name: String,
    parent: String,
    template: String,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
) -> Result<OperationSnapshot, ServiceError> {
    let user_id = signed_in_user(&auth)?;
    let name = validate_project_name(&name)?;
    if !matches!(template.as_str(), "empty" | "nextjs" | "fastapi") {
        return Err(safe_error(
            "invalid_input",
            "Choose a supported project template.",
            false,
        ));
    }
    let parent = PathBuf::from(parent)
        .canonicalize()
        .map_err(|_| io_error("The parent folder is unavailable."))?;
    let target = parent.join(&name);
    if target.exists() {
        return Err(safe_error(
            "conflict",
            "A folder with this project name already exists here.",
            false,
        ));
    }
    let (snapshot, cancellation) = accept(
        &app,
        OperationKind::ScaffoldProject,
        Some(target.to_string_lossy().into_owned()),
        "Starting project creation…",
    )?;
    let id = snapshot.id.clone();
    let task_app = app.clone();
    let task_store = store.inner().clone();
    tauri::async_runtime::spawn(async move {
        let scaffold_result: Result<(), ServiceError> = match template.as_str() {
            "empty" => {
                let create_target = target.clone();
                tauri::async_runtime::spawn_blocking(move || create_empty_project(&create_target))
                    .await
                    .map_err(|_| ServiceError::internal())
                    .and_then(|result| result)
            }
            "nextjs" => tool_command(
                &task_app,
                &id,
                "npx",
                vec![
                    "--yes".into(), "create-next-app@latest".into(), name.clone().into(),
                    "--typescript".into(), "--tailwind".into(), "--eslint".into(),
                    "--app".into(), "--use-npm".into(), "--yes".into(),
                ],
                &parent,
                cancellation.clone(),
            )
            .await
            .map(|_| ())
            .map_err(|failure| failure.error),
            "fastapi" => async {
                tool_command(
                    &task_app,
                    &id,
                    "uv",
                    vec!["init".into(), "--app".into(), name.clone().into()],
                    &parent,
                    cancellation.clone(),
                )
                .await
                .map_err(|failure| failure.error)?;
                tool_command(
                    &task_app,
                    &id,
                    "uv",
                    vec![
                        "add".into(), "--project".into(), target.as_os_str().to_owned(),
                        "fastapi".into(), "uvicorn".into(),
                    ],
                    &parent,
                    cancellation.clone(),
                )
                .await
                .map_err(|failure| failure.error)?;
                let main_path = target.join("main.py");
                tauri::async_runtime::spawn_blocking(move || {
                    std::fs::write(main_path, "from fastapi import FastAPI\n\napp = FastAPI()\n\n\n@app.get(\"/\")\ndef read_root() -> dict[str, str]:\n    return {\"message\": \"Hello from Vox\"}\n")
                })
                .await
                .map_err(|_| ServiceError::internal())?
                .map_err(|_| io_error("The FastAPI entry point could not be written."))
            }
            .await,
            _ => unreachable!(),
        };
        if let Err(error) = scaffold_result {
            let cleaned = cleanup_owned(&target, policy::SCAFFOLD.cleanup_timeout).await;
            let state = if error.code == "cancelled" {
                OperationState::Cancelled
            } else if error.code.contains("timed_out") {
                OperationState::TimedOut
            } else {
                OperationState::Failed
            };
            finish_failure(
                &task_app,
                &id,
                state,
                if cleaned {
                    error
                } else {
                    cleanup_warning(&target)
                },
            );
            return;
        }
        match register_path(
            &task_app,
            &id,
            task_store,
            user_id,
            target.clone(),
            "scaffold",
            None,
            cancellation,
        )
        .await
        {
            Ok(project) => finish_success(&task_app, &id, &project, "Project created."),
            Err(error) => {
                let cleaned = cleanup_owned(&target, policy::SCAFFOLD.cleanup_timeout).await;
                let state = if error.code == "cancelled" {
                    OperationState::Cancelled
                } else if error.code.contains("timed_out") {
                    OperationState::TimedOut
                } else {
                    OperationState::Failed
                };
                finish_failure(
                    &task_app,
                    &id,
                    state,
                    if cleaned {
                        error
                    } else {
                        cleanup_warning(&target)
                    },
                );
            }
        }
    });
    Ok(snapshot)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn start_create_worktree(
    app: AppHandle,
    project_id: String,
    title: String,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
) -> Result<OperationSnapshot, ServiceError> {
    let user_id = signed_in_user(&auth)?;
    let lookup_store = store.inner().clone();
    let lookup_user = user_id.clone();
    let lookup_project = project_id.clone();
    let project = tauri::async_runtime::spawn_blocking(move || {
        lookup_store.project(&lookup_user, &lookup_project)
    })
    .await
    .map_err(|_| db_error())?
    .map_err(|_| db_error())?
    .ok_or_else(|| safe_error("not_found", "The project no longer exists.", false))?;
    let thread_id = uuid::Uuid::new_v4().to_string();
    let branch = format!("vox/thread/{thread_id}");
    let repo = PathBuf::from(&project.path);
    let parent = repo
        .parent()
        .ok_or_else(|| io_error("The project folder has no parent."))?;
    let worktree_path = parent
        .join(".vox-threads")
        .join(&project.id)
        .join(&thread_id);
    let (snapshot, cancellation) = accept(
        &app,
        OperationKind::CreateWorktree,
        Some(worktree_path.to_string_lossy().into_owned()),
        "Creating thread workspace…",
    )?;
    let id = snapshot.id.clone();
    let task_app = app.clone();
    let task_store = store.inner().clone();
    tauri::async_runtime::spawn(async move {
        if let Some(container) = worktree_path.parent() {
            if tokio::fs::create_dir_all(container).await.is_err() {
                finish_failure(
                    &task_app,
                    &id,
                    OperationState::Failed,
                    io_error("The thread workspace folder could not be created."),
                );
                return;
            }
        }
        let add = git_command(
            &task_app,
            &id,
            Some(&repo),
            vec![
                "worktree".into(),
                "add".into(),
                "-B".into(),
                branch.clone().into(),
                worktree_path.as_os_str().to_owned(),
                project.base_branch.clone().into(),
            ],
            Some(cancellation.clone()),
            policy::WORKTREE,
            "create_worktree",
            "Creating thread workspace…",
        )
        .await;
        if let Err(failure) = add {
            finish_failure(&task_app, &id, process_terminal(&failure), failure.error);
            return;
        }
        let now = chrono::Utc::now().timestamp();
        let thread = Thread {
            id: thread_id,
            project_id: project.id,
            title: if title.trim().is_empty() {
                "Untitled".into()
            } else {
                title.trim().into()
            },
            branch: branch.clone(),
            worktree_path: worktree_path.to_string_lossy().into_owned(),
            last_active: now,
            pinned: false,
            created_at: now,
            updated_at: now,
        };
        let insert_store = task_store.clone();
        let insert_user = user_id.clone();
        let inserted = thread.clone();
        let insert = tauri::async_runtime::spawn_blocking(move || {
            insert_store.insert_thread(&insert_user, &inserted)
        })
        .await;
        if !matches!(insert, Ok(Ok(()))) {
            let worktree_cleaned = git_command(
                &task_app,
                &id,
                Some(&repo),
                vec![
                    "worktree".into(),
                    "remove".into(),
                    "--force".into(),
                    worktree_path.as_os_str().to_owned(),
                ],
                None,
                policy::WORKTREE,
                "cleanup",
                "Cleaning incomplete workspace…",
            )
            .await
            .is_ok();
            let branch_cleaned = git_command(
                &task_app,
                &id,
                Some(&repo),
                vec!["branch".into(), "-D".into(), branch.into()],
                None,
                policy::WORKTREE,
                "cleanup",
                "Cleaning incomplete branch…",
            )
            .await
            .is_ok();
            let error = if worktree_cleaned && branch_cleaned {
                db_error()
            } else {
                ServiceError::new(
                    "cleanup_failed",
                    "The workspace could not be saved, and cleanup was incomplete. Existing project files were not changed; review the incomplete thread workspace before retrying.",
                    false,
                )
            };
            finish_failure(&task_app, &id, OperationState::Failed, error);
            return;
        }
        finish_success(&task_app, &id, &thread, "Thread workspace created.");
    });
    Ok(snapshot)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct RemovedThreadResult {
    thread_id: String,
}

#[tauri::command(rename_all = "snake_case")]
pub async fn start_remove_worktree(
    app: AppHandle,
    thread_id: String,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
) -> Result<OperationSnapshot, ServiceError> {
    let user_id = signed_in_user(&auth)?;
    let lookup_store = store.inner().clone();
    let lookup_user = user_id.clone();
    let lookup_thread = thread_id.clone();
    let thread = tauri::async_runtime::spawn_blocking(move || {
        lookup_store.thread(&lookup_user, &lookup_thread)
    })
    .await
    .map_err(|_| db_error())?
    .map_err(|_| db_error())?
    .ok_or_else(|| safe_error("not_found", "The thread no longer exists.", false))?;
    let lookup_store = store.inner().clone();
    let lookup_user = user_id.clone();
    let project_id = thread.project_id.clone();
    let project = tauri::async_runtime::spawn_blocking(move || {
        lookup_store.project(&lookup_user, &project_id)
    })
    .await
    .map_err(|_| db_error())?
    .map_err(|_| db_error())?
    .ok_or_else(|| safe_error("not_found", "The project no longer exists.", false))?;
    let (snapshot, cancellation) = accept(
        &app,
        OperationKind::RemoveWorktree,
        Some(thread.worktree_path.clone()),
        "Removing thread workspace…",
    )?;
    let id = snapshot.id.clone();
    let task_app = app.clone();
    let task_store = store.inner().clone();
    tauri::async_runtime::spawn(async move {
        let repo = PathBuf::from(project.path);
        let worktree = PathBuf::from(&thread.worktree_path);
        let remove = git_command(
            &task_app,
            &id,
            Some(&repo),
            vec![
                "worktree".into(),
                "remove".into(),
                "--force".into(),
                worktree.as_os_str().to_owned(),
            ],
            Some(cancellation.clone()),
            policy::WORKTREE,
            "remove_worktree",
            "Removing thread workspace…",
        )
        .await;
        if let Err(failure) = remove {
            finish_failure(&task_app, &id, process_terminal(&failure), failure.error);
            return;
        }
        // Once the worktree is gone, finish consistency cleanup even if a late
        // cancellation arrives; otherwise the user is left with a hidden row
        // and an orphan branch. This phase is still bounded by WORKTREE policy.
        let branch_cleanup = git_command(
            &task_app,
            &id,
            Some(&repo),
            vec!["branch".into(), "-D".into(), thread.branch.clone().into()],
            None,
            policy::WORKTREE,
            "remove_branch",
            "Removing thread branch…",
        )
        .await;
        let delete_store = task_store;
        let delete_user = user_id;
        let deleted_id = thread.id.clone();
        let delete_result = tauri::async_runtime::spawn_blocking(move || {
            delete_store.soft_delete_thread(&delete_user, &deleted_id)
        })
        .await;
        if !matches!(delete_result, Ok(Ok(()))) {
            finish_failure(&task_app, &id, OperationState::Failed, db_error());
            return;
        }
        if branch_cleanup.is_err() {
            finish_failure(
                &task_app,
                &id,
                OperationState::Failed,
                safe_error(
                    "process_failed",
                    "The workspace was removed, but its Git branch could not be cleaned up.",
                    false,
                ),
            );
        } else {
            finish_success(
                &task_app,
                &id,
                &RemovedThreadResult {
                    thread_id: thread.id,
                },
                "Thread workspace removed.",
            );
        }
    });
    Ok(snapshot)
}

// Legacy commands remain registered only until their React callers migrate in
// T6; they are removed before this feature reaches verification.

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repository_urls_reject_credentials_and_unsafe_names() {
        assert_eq!(
            repository_name("https://github.com/example/vox.git").unwrap(),
            "vox"
        );
        for url in [
            "https://token@github.com/example/vox.git",
            "https://user:secret@github.com/example/vox.git",
            "file:///tmp/repo",
            "https://github.com/example/..",
        ] {
            assert!(repository_name(url).is_err(), "accepted {url}");
        }
    }

    /// Cancelling registration of a plain folder must remove the repository Vox
    /// created without touching anything the user owns.
    #[tokio::test]
    async fn created_repository_cleanup_removes_only_git_metadata() {
        let root = std::env::temp_dir().join(format!("vox-register-{}", uuid::Uuid::new_v4()));
        let git_dir = root.join(".git");
        std::fs::create_dir_all(git_dir.join("objects")).unwrap();
        std::fs::write(git_dir.join("HEAD"), "ref: refs/heads/main\n").unwrap();
        std::fs::write(root.join("user-notes.md"), "do not delete me").unwrap();
        std::fs::create_dir(root.join("src")).unwrap();
        std::fs::write(root.join("src/main.rs"), "fn main() {}").unwrap();

        assert!(cleanup_created_repository(&root).await);

        assert!(!git_dir.exists(), "operation-created .git must be removed");
        assert_eq!(
            std::fs::read_to_string(root.join("user-notes.md")).unwrap(),
            "do not delete me",
            "user files must never be deleted by compensation"
        );
        assert!(root.join("src/main.rs").exists());

        // Idempotent: a second pass with nothing to remove still succeeds.
        assert!(cleanup_created_repository(&root).await);

        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn project_names_are_single_safe_path_components() {
        assert_eq!(validate_project_name("my-app").unwrap(), "my-app");
        for name in ["", ".hidden", "../escape", "two words", "a/b"] {
            assert!(validate_project_name(name).is_err(), "accepted {name}");
        }
    }
}
