//! Managed repository mutations. These commands accept ownership quickly and run
//! all external tools through the supervised process runner.

use std::env;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use tauri::{AppHandle, Manager, State};

use crate::auth::AuthService;
use crate::exec::scaffold_repository;
use crate::harness_host::runtime::{close_thread_sessions_for_archive, HarnessHostRuntime};
use crate::operation::policy;
use crate::operation::process::{self, ProcessFailure, ProcessFailureKind, ProcessSpec};
use crate::operation::{
    emit_progress, emit_terminal, OperationCancellation, OperationKind, OperationManager,
    OperationSnapshot, OperationState,
};
use crate::pty::{close_thread_ptys_for_archive, PtyManager};
use crate::reliability::ServiceError;
use crate::store::{Repository, Store, Thread, ThreadKind};
use crate::workspace_paths;

/// Generate a short, human-readable thread ID: "wt-" followed by 5 base-36
/// characters (a-z + 0-9), giving ~60 million unique values. The caller is
/// responsible for checking the store and retrying on the rare collision.
fn gen_thread_id() -> String {
    let bytes = uuid::Uuid::new_v4();
    let b = bytes.as_bytes();
    let mut n = u64::from(u32::from_le_bytes([b[0], b[1], b[2], b[3]]));
    const ALPHABET: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let mut slug = [0u8; 5];
    for ch in slug.iter_mut().rev() {
        *ch = ALPHABET[(n % 36) as usize];
        n /= 36;
    }
    format!("wt-{}", std::str::from_utf8(&slug).unwrap())
}

fn safe_error(code: &str, message: &str, retryable: bool) -> ServiceError {
    ServiceError::new(code, message, retryable)
}

fn signed_in_user(auth: &AuthService) -> Result<String, ServiceError> {
    auth.current_user_id().ok_or_else(|| {
        safe_error(
            "authentication_required",
            "Sign in to manage repositories.",
            false,
        )
    })
}

fn db_error() -> ServiceError {
    safe_error(
        "unavailable",
        "The local repository database is unavailable.",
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
        "The operation stopped, but Exec could not remove the incomplete folder.",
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

/// Extract the default branch only from Git's symbolic remote-HEAD form.
/// Other output is treated as unavailable rather than becoming a ref argument.
fn remote_default_branch(output: &str) -> Option<String> {
    let branch = output.trim().strip_prefix("origin/")?;
    valid_branch_name(branch).then(|| branch.to_string())
}

#[cfg(test)]
mod default_branch_tests {
    use super::{remote_default_branch, valid_branch_name};

    #[test]
    fn remote_head_parser_accepts_only_a_safe_origin_branch() {
        assert_eq!(
            remote_default_branch("origin/trunk\n"),
            Some("trunk".to_string())
        );
        assert_eq!(
            remote_default_branch("origin/release/2026.08\n"),
            Some("release/2026.08".to_string())
        );
        assert_eq!(remote_default_branch("upstream/main\n"), None);
        assert_eq!(remote_default_branch("origin/../unsafe\n"), None);
    }

    #[test]
    fn branch_validation_rejects_git_revision_syntax() {
        assert!(valid_branch_name("release/2026.08"));
        assert!(!valid_branch_name("main^{commit}"));
        assert!(!valid_branch_name("--upload-pack=unsafe"));
        assert!(!valid_branch_name("topic..main"));
    }
}

fn valid_branch_name(branch: &str) -> bool {
    !branch.is_empty()
        && branch.len() <= 512
        && !branch.starts_with('-')
        && !branch.contains("..")
        && !branch.ends_with('.')
        && branch.chars().all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '/' | '_' | '-' | '.')
        })
}

/// Prefer the discovered remote default, then the repository's persisted
/// branch. Fetch failure is an offline condition, not permission to invent a
/// base; a cancelled fetch remains terminal.
async fn resolve_worktree_base(
    app: &AppHandle,
    operation_id: &str,
    repository: &Path,
    persisted_default: &str,
    cancellation: OperationCancellation,
) -> Result<String, ServiceError> {
    let remote_head = git_command(
        app,
        operation_id,
        Some(repository),
        vec![
            "symbolic-ref".into(),
            "--quiet".into(),
            "--short".into(),
            "refs/remotes/origin/HEAD".into(),
        ],
        Some(cancellation.clone()),
        policy::WORKTREE,
        "discover_default_branch",
        "Reading the default branch…",
    )
    .await
    .ok()
    .and_then(|output| remote_default_branch(&output.stdout));
    let default_branch = remote_head.unwrap_or_else(|| persisted_default.to_string());
    if !valid_branch_name(&default_branch) {
        return Err(safe_error(
            "invalid_repository",
            "The repository default branch could not be determined.",
            false,
        ));
    }

    if let Err(failure) = git_command(
        app,
        operation_id,
        Some(repository),
        vec!["fetch".into(), "origin".into()],
        Some(cancellation.clone()),
        policy::WORKTREE,
        "fetch_default_branch",
        "Checking for the latest default branch…",
    )
    .await
    {
        if matches!(failure.kind, ProcessFailureKind::Cancelled) {
            return Err(failure.error);
        }
    }

    let remote_ref = format!("origin/{default_branch}");
    let remote_exists = git_command(
        app,
        operation_id,
        Some(repository),
        vec![
            "rev-parse".into(),
            "--verify".into(),
            format!("{remote_ref}^{{commit}}").into(),
        ],
        Some(cancellation.clone()),
        policy::WORKTREE,
        "resolve_worktree_base",
        "Resolving the worktree base…",
    )
    .await
    .is_ok();
    if remote_exists {
        return Ok(remote_ref);
    }
    let local_exists = git_command(
        app,
        operation_id,
        Some(repository),
        vec![
            "rev-parse".into(),
            "--verify".into(),
            format!("{default_branch}^{{commit}}").into(),
        ],
        Some(cancellation),
        policy::WORKTREE,
        "resolve_worktree_base",
        "Resolving the worktree base…",
    )
    .await
    .is_ok();
    if local_exists {
        Ok(default_branch)
    } else {
        Err(safe_error(
            "worktree_base_unavailable",
            "Exec could not find the repository's default branch. Connect to the repository remote, then try again.",
            true,
        ))
    }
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
        policy::REGISTER_REPOSITORY,
        "inspect_repository",
        "Inspecting repository…",
    )
    .await
    .map(|output| output.stdout.trim() == "true")
    .unwrap_or(false)
}

/// Remove only the repository metadata this operation created.
///
/// Scoped to `<repository>/.git` and only ever called when the folder was proven
/// not to be a repository beforehand, so user files are never deleted.
async fn cleanup_created_repository(path: &Path) -> bool {
    let git_dir = path.join(".git");
    match tokio::time::timeout(
        policy::REGISTER_REPOSITORY.cleanup_timeout,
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
            policy::REGISTER_REPOSITORY,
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
                policy::REGISTER_REPOSITORY,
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
                policy::REGISTER_REPOSITORY,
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
        policy::REGISTER_REPOSITORY,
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
            policy::REGISTER_REPOSITORY,
            "initialize_repository",
            "Adding repository files…",
        )
        .await?;
        git_command(
            app,
            operation_id,
            Some(path),
            vec![
                "-c".into(),
                "user.name=Exec".into(),
                "-c".into(),
                "user.email=exec@localhost".into(),
                "commit".into(),
                "--allow-empty".into(),
                "-m".into(),
                "Initialize repository".into(),
            ],
            Some(cancellation.clone()),
            policy::REGISTER_REPOSITORY,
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
        policy::REGISTER_REPOSITORY,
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
                policy::REGISTER_REPOSITORY,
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
) -> Result<Repository, ServiceError> {
    let canonical = path
        .canonicalize()
        .map_err(|_| io_error("The repository folder is unavailable."))?;
    let canonical_string = canonical.to_string_lossy().into_owned();
    let lookup_store = store.clone();
    let lookup_user = user_id.clone();
    let lookup_path = canonical_string.clone();
    if let Some(existing) = tauri::async_runtime::spawn_blocking(move || {
        lookup_store.repository_by_path(&lookup_user, &lookup_path)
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
    let outcome = build_and_persist_repository(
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
        // removed; repository files are never touched.
        if !cleanup_created_repository(&canonical).await {
            return Err(ServiceError::new(
                "cleanup_failed",
                "Opening the repository stopped, but Exec could not remove the Git repository it created. Your files were not changed.",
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
async fn build_and_persist_repository(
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
) -> Result<Repository, ServiceError> {
    let base_branch = ensure_repository(app, operation_id, canonical, cancellation, was_repository)
        .await
        .map_err(|failure| failure.error)?;
    let now = chrono::Utc::now().timestamp();
    let repository = Repository {
        id: uuid::Uuid::new_v4().to_string(),
        name: canonical
            .file_name()
            .and_then(|name| name.to_str())
            .filter(|name| !name.is_empty())
            .unwrap_or("Repository")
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
    let inserted = repository.clone();
    tauri::async_runtime::spawn_blocking(move || {
        insert_store.insert_repository(&insert_user, &inserted)
    })
    .await
    .map_err(|_| db_error())?
    .map_err(|_| db_error())?;
    Ok(repository)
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
    if let Some(context) = app.try_state::<Arc<exec_fatal_record::SentinelContextWriter>>() {
        context.publish("operation.settled_success");
    }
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
    if let Some(context) = app.try_state::<Arc<exec_fatal_record::SentinelContextWriter>>() {
        context.publish("operation.settled_failure");
    }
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
    if let Some(context) = app.try_state::<Arc<exec_fatal_record::SentinelContextWriter>>() {
        context.publish("operation.admitted");
    }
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
            Ok(repository) => finish_success(&task_app, &id, &repository, "Repository cloned."),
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
pub async fn start_register_repository(
    app: AppHandle,
    path: String,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
) -> Result<OperationSnapshot, ServiceError> {
    let user_id = signed_in_user(&auth)?;
    let canonical = PathBuf::from(path)
        .canonicalize()
        .map_err(|_| io_error("The repository folder is unavailable."))?;
    let (snapshot, cancellation) = accept(
        &app,
        OperationKind::RegisterRepository,
        Some(canonical.to_string_lossy().into_owned()),
        "Opening repository…",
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
            Ok(repository) => finish_success(&task_app, &id, &repository, "Repository opened."),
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

fn validate_repository_name(name: &str) -> Result<String, ServiceError> {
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
            "Repository names may contain only letters, numbers, '-' and '_'.",
            false,
        ))
    }
}

fn validate_template_repository_name(template: &str, name: &str) -> Result<(), ServiceError> {
    if template == "nextjs" && name != name.to_ascii_lowercase() {
        return Err(safe_error(
            "invalid_input",
            "Next.js repository names must use lowercase letters, numbers, '-' and '_'.",
            false,
        ));
    }
    Ok(())
}

/// GUI applications do not reliably inherit the interactive shell's PATH.
/// Add only well-known system and package-manager locations for the current
/// platform, then execute the resolved binary directly rather than a shell.
///
/// This is the *static* safety net. `login_env` prefers the person's real login
/// `PATH` and appends this list behind it, so a machine using a version manager
/// resolves correctly even when its shim directory is not enumerated here.
/// Keep this list to locations that are conventional and stable; guessing at
/// per-user layouts belongs in the login snapshot, not in a compiled constant.
pub(crate) fn developer_tool_paths() -> Vec<PathBuf> {
    let mut paths = env::var_os("PATH")
        .as_deref()
        .map(env::split_paths)
        .into_iter()
        .flatten()
        .collect::<Vec<_>>();

    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    let platform_paths = [
        PathBuf::from("/usr/bin"),
        PathBuf::from("/bin"),
        PathBuf::from("/usr/sbin"),
        PathBuf::from("/sbin"),
        PathBuf::from("/usr/local/bin"),
    ];
    #[cfg(target_os = "macos")]
    let platform_paths = {
        let mut p = vec![
            PathBuf::from("/usr/bin"),
            PathBuf::from("/bin"),
            PathBuf::from("/usr/sbin"),
            PathBuf::from("/sbin"),
            PathBuf::from("/usr/local/bin"),
            PathBuf::from("/opt/homebrew/bin"),
        ];
        if let Some(home) = env::var_os("HOME").map(PathBuf::from) {
            p.push(home.join(".local/bin"));
            p.push(home.join(".cargo/bin"));
            p.push(home.join("bin"));
        }
        p
    };
    #[cfg(target_os = "linux")]
    let platform_paths = {
        let mut p = vec![
            PathBuf::from("/usr/bin"),
            PathBuf::from("/bin"),
            PathBuf::from("/usr/sbin"),
            PathBuf::from("/sbin"),
            PathBuf::from("/usr/local/bin"),
            PathBuf::from("/home/linuxbrew/.linuxbrew/bin"),
            PathBuf::from("/snap/bin"),
        ];
        if let Some(home) = env::var_os("HOME").map(PathBuf::from) {
            p.push(home.join(".local/bin"));
            p.push(home.join(".cargo/bin"));
            p.push(home.join("bin"));
        }
        p
    };
    #[cfg(target_os = "windows")]
    let platform_paths = [
        env::var_os("ProgramFiles")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\Program Files"))
            .join("nodejs"),
        env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\Users\Default\AppData\Local"))
            .join(r"Microsoft\WindowsApps"),
        env::var_os("APPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\Users\Default\AppData\Roaming"))
            .join("npm"),
    ];

    for path in platform_paths {
        if !paths.contains(&path) {
            paths.push(path);
        }
    }

    // Per-user tool directories. Every coding CLI Exec can launch as a Terminal
    // agent is distributed through one of these, and none of them is ever on a
    // GUI process's inherited PATH.
    //
    // Version-manager *shim* directories are included; their versioned install
    // roots are not, because picking a version out of one is the manager's job
    // and a wrong guess is worse than a miss.
    if let Some(home) = env::var_os("HOME").map(PathBuf::from) {
        for relative in [
            ".local/bin",              // pipx, pip --user, uv
            ".bun/bin",                // bun
            ".cargo/bin",              // rustup
            ".volta/bin",              // volta shims
            ".asdf/shims",             // asdf shims
            ".local/share/mise/shims", // mise shims
            ".deno/bin",               // deno
            "go/bin",                  // go install
        ] {
            let path = home.join(relative);
            if !paths.contains(&path) {
                paths.push(path);
            }
        }
    }
    paths
}

fn developer_tool_names(name: &str) -> Vec<OsString> {
    #[cfg(target_os = "windows")]
    {
        vec![
            format!("{name}.exe").into(),
            format!("{name}.cmd").into(),
            format!("{name}.bat").into(),
        ]
    }
    #[cfg(not(target_os = "windows"))]
    {
        vec![name.into()]
    }
}

fn resolve_developer_tool(name: &str) -> Option<PathBuf> {
    developer_tool_paths().into_iter().find_map(|directory| {
        developer_tool_names(name)
            .into_iter()
            .map(|candidate| directory.join(candidate))
            .find(|candidate| candidate.is_file())
    })
}

fn require_developer_tool(name: &str, message: &str) -> Result<PathBuf, ServiceError> {
    resolve_developer_tool(name).ok_or_else(|| safe_error("tool_unavailable", message, false))
}

fn developer_tool_path_env() -> OsString {
    env::join_paths(developer_tool_paths())
        .unwrap_or_else(|_| env::var_os("PATH").unwrap_or_default())
}

fn scaffold_setup_failure(failure: ProcessFailure, message: &'static str) -> ServiceError {
    match failure.kind {
        ProcessFailureKind::Spawn | ProcessFailureKind::Exit => {
            safe_error("scaffold_failed", message, true)
        }
        _ => failure.error,
    }
}

async fn tool_command(
    app: &AppHandle,
    operation_id: &str,
    program: OsString,
    args: Vec<OsString>,
    cwd: &Path,
    cancellation: OperationCancellation,
) -> Result<process::ProcessOutput, ProcessFailure> {
    process::run(
        ProcessSpec::new(program, policy::SCAFFOLD)
            .args(args)
            .cwd(cwd)
            .env("PATH", developer_tool_path_env())
            .on_progress(progress_callback(
                app.clone(),
                operation_id.to_string(),
                "scaffold",
                "Creating repository files…",
            )),
        Some(cancellation),
    )
    .await
}

fn available_runtime_installer() -> Option<String> {
    if resolve_developer_tool("brew").is_some() {
        return Some("homebrew".into());
    }
    #[cfg(target_os = "windows")]
    if resolve_developer_tool("winget").is_some() {
        return Some("winget".into());
    }
    None
}

fn runtime_install_command(
    requirement: &str,
    installer: &str,
) -> Result<(PathBuf, Vec<OsString>), ServiceError> {
    match installer {
        "homebrew" => Ok((
            require_developer_tool("brew", "Homebrew is not available.")?,
            vec![
                "install".into(),
                if requirement == "node" {
                    "node"
                } else {
                    "python"
                }
                .into(),
            ],
        )),
        #[cfg(target_os = "windows")]
        "winget" => Ok((
            require_developer_tool("winget", "Windows Package Manager is not available.")?,
            vec![
                "install".into(),
                "--id".into(),
                if requirement == "node" {
                    "OpenJS.NodeJS.LTS"
                } else {
                    "Python.Python.3.12"
                }
                .into(),
                "--exact".into(),
                "--accept-package-agreements".into(),
                "--accept-source-agreements".into(),
            ],
        )),
        _ => Err(safe_error(
            "installer_unavailable",
            "No supported installer is available.",
            false,
        )),
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScaffoldRequirements {
    pub node_available: bool,
    pub python_available: bool,
    pub installer: Option<String>,
}

fn supported_template(template: &str) -> bool {
    matches!(template, "empty" | "nextjs" | "fastapi")
}

#[tauri::command(rename_all = "snake_case")]
pub fn check_scaffold_requirements(template: String) -> Result<ScaffoldRequirements, ServiceError> {
    if !supported_template(&template) {
        return Err(safe_error(
            "invalid_input",
            "Choose a supported repository template.",
            false,
        ));
    }
    Ok(ScaffoldRequirements {
        node_available: resolve_developer_tool("node").is_some()
            && resolve_developer_tool("npx").is_some(),
        python_available: resolve_developer_tool("python3").is_some(),
        installer: available_runtime_installer(),
    })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn start_install_scaffold_requirement(
    app: AppHandle,
    requirement: String,
    installer: String,
    auth: State<'_, Arc<AuthService>>,
) -> Result<OperationSnapshot, ServiceError> {
    let _user_id = signed_in_user(&auth)?;
    if !matches!(requirement.as_str(), "node" | "python") {
        return Err(safe_error(
            "invalid_input",
            "Choose a supported installation action.",
            false,
        ));
    }
    if available_runtime_installer().as_deref() != Some(installer.as_str()) {
        return Err(safe_error(
            "installer_unavailable",
            "The selected installer is no longer available.",
            false,
        ));
    }
    let (program, args) = runtime_install_command(&requirement, &installer)?;
    let (snapshot, cancellation) = accept(
        &app,
        OperationKind::InstallRuntime,
        None,
        if requirement == "node" {
            "Installing Node.js…"
        } else {
            "Installing Python…"
        },
    )?;
    let id = snapshot.id.clone();
    let task_app = app.clone();
    tauri::async_runtime::spawn(async move {
        let result = tool_command(
            &task_app,
            &id,
            program.into_os_string(),
            args,
            Path::new("/"),
            cancellation,
        )
        .await;
        match result {
            Ok(_) => finish_success(&task_app, &id, &serde_json::json!({}), "Installation complete."),
            Err(failure) => finish_failure(
                &task_app,
                &id,
                process_terminal(&failure),
                scaffold_setup_failure(
                    failure,
                    "The installation could not be completed. Check your internet connection and try again.",
                ),
            ),
        }
    });
    Ok(snapshot)
}

fn create_empty_repository(target: &Path) -> Result<(), ServiceError> {
    std::fs::create_dir(target)
        .map_err(|_| io_error("The repository folder could not be created."))?;
    let name = target
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("Repository");
    std::fs::write(
        target.join("README.md"),
        format!("# {name}\n\nCreated with Exec Quick start.\n"),
    )
    .map_err(|_| io_error("The repository README could not be written."))?;
    std::fs::write(
        target.join(".gitignore"),
        ".DS_Store\n.env\n.env.local\nnode_modules/\n__pycache__/\n.venv/\n",
    )
    .map_err(|_| io_error("The repository ignore file could not be written."))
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
    let name = validate_repository_name(&name)?;
    if !supported_template(&template) {
        return Err(safe_error(
            "invalid_input",
            "Choose a supported repository template.",
            false,
        ));
    }
    validate_template_repository_name(&template, &name)?;
    let parent = PathBuf::from(parent)
        .canonicalize()
        .map_err(|_| io_error("The parent folder is unavailable."))?;
    let target = parent.join(&name);
    if target.exists() {
        return Err(safe_error(
            "conflict",
            "A folder with this repository name already exists here.",
            false,
        ));
    }
    let nextjs = if template == "nextjs" {
        require_developer_tool(
            "node",
            "Next.js requires Node.js 20.9 or later. Install Node.js from nodejs.org, then restart Exec.",
        )?;
        Some(require_developer_tool(
            "npx",
            "Next.js requires Node.js 20.9 or later. Install Node.js from nodejs.org, then restart Exec.",
        )?)
    } else {
        None
    };
    let python = if template == "fastapi" {
        Some(require_developer_tool(
            "python3",
            "FastAPI requires Python 3.10 or later. Install Python from python.org, then restart Exec.",
        )?)
    } else {
        None
    };
    let (snapshot, cancellation) = accept(
        &app,
        OperationKind::ScaffoldRepository,
        Some(target.to_string_lossy().into_owned()),
        "Starting repository creation…",
    )?;
    let id = snapshot.id.clone();
    let task_app = app.clone();
    let task_store = store.inner().clone();
    tauri::async_runtime::spawn(async move {
        let scaffold_result: Result<(), ServiceError> = match template.as_str() {
            "empty" => {
                let create_target = target.clone();
                tauri::async_runtime::spawn_blocking(move || create_empty_repository(&create_target))
                    .await
                    .map_err(|_| ServiceError::internal())
                    .and_then(|result| result)
            }
            "nextjs" => tool_command(
                &task_app,
                &id,
                nextjs.expect("Next.js tool preflight must provide npx").into_os_string(),
                vec![
                    "--yes".into(), "create-next-app@latest".into(), name.clone().into(),
                    "--typescript".into(), "--tailwind".into(), "--eslint".into(),
                    "--app".into(), "--use-npm".into(),
                ],
                &parent,
                cancellation.clone(),
            )
            .await
            .map(|_| ())
            .map_err(|failure| {
                scaffold_setup_failure(
                    failure,
                    "Couldn't create the Next.js repository. Check your internet connection and try again.",
                )
            }),
            "fastapi" => async {
                tokio::fs::create_dir(&target)
                    .await
                    .map_err(|_| io_error("The FastAPI repository folder could not be created."))?;
                let python = python.expect("FastAPI tool preflight must provide Python");
                tool_command(
                    &task_app,
                    &id,
                    python.into_os_string(),
                    vec!["-m".into(), "venv".into(), ".venv".into()],
                    &target,
                    cancellation.clone(),
                )
                .await
                .map_err(|failure| {
                    scaffold_setup_failure(
                        failure,
                        "Couldn't set up Python for this FastAPI repository. Install Python 3.10 or later, then try again.",
                    )
                })?;
                tool_command(
                    &task_app,
                    &id,
                    target.join(".venv/bin/python").into_os_string(),
                    vec!["-m".into(), "pip".into(), "install".into(), "fastapi".into(), "uvicorn".into()],
                    &target,
                    cancellation.clone(),
                )
                .await
                .map_err(|failure| {
                    scaffold_setup_failure(
                        failure,
                        "Couldn't install the FastAPI dependencies. Check your internet connection and try again.",
                    )
                })?;
                let main_path = target.join("main.py");
                let requirements_path = target.join("requirements.txt");
                let ignore_path = target.join(".gitignore");
                tauri::async_runtime::spawn_blocking(move || {
                    std::fs::write(main_path, "from fastapi import FastAPI\n\napp = FastAPI()\n\n\n@app.get(\"/\")\ndef read_root() -> dict[str, str]:\n    return {\"message\": \"Hello from Exec\"}\n")?;
                    std::fs::write(requirements_path, "fastapi\nuvicorn\n")?;
                    std::fs::write(ignore_path, ".venv/\n__pycache__/\n")
                })
                .await
                .map_err(|_| ServiceError::internal())?
                .map_err(|_| io_error("The FastAPI starter files could not be written."))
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
            Ok(repository) => finish_success(&task_app, &id, &repository, "Repository created."),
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
    repository_id: String,
    title: String,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
) -> Result<OperationSnapshot, ServiceError> {
    let user_id = signed_in_user(&auth)?;
    let lookup_store = store.inner().clone();
    let lookup_user = user_id.clone();
    let lookup_repository = repository_id.clone();
    let repository = tauri::async_runtime::spawn_blocking(move || {
        lookup_store.repository(&lookup_user, &lookup_repository)
    })
    .await
    .map_err(|_| db_error())?
    .map_err(|_| db_error())?
    .ok_or_else(|| safe_error("not_found", "The repository no longer exists.", false))?;
    let thread_id = loop {
        let candidate = gen_thread_id();
        let check_store = store.inner().clone();
        let check_user = user_id.clone();
        let check_candidate = candidate.clone();
        let existing = tauri::async_runtime::spawn_blocking(move || {
            check_store.thread(&check_user, &check_candidate)
        })
        .await
        .map_err(|_| db_error())?
        .map_err(|_| db_error())?;
        if existing.is_none() {
            break candidate;
        }
    };
    let branch = thread_id.clone();
    // A worktree is identified by its durable tag, not a temporary chat title.
    // This keeps both the visible row and the on-disk directory free of an
    // unhelpful "Untitled" placeholder.
    let thread_title = if title.trim().is_empty() {
        thread_id.clone()
    } else {
        title.trim().to_string()
    };
    let repo = PathBuf::from(&repository.path);
    let worktree_path = workspace_paths::allocate_worktree_path(
        &workspace_paths::visible_roots(&app)?,
        &repository,
        &thread_id,
    );
    if worktree_path.exists() {
        return Err(safe_error(
            "worktree_conflict",
            "Exec found an existing thread workspace at the selected location.",
            false,
        ));
    }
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
        let base = match resolve_worktree_base(
            &task_app,
            &id,
            &repo,
            &repository.base_branch,
            cancellation.clone(),
        )
        .await
        {
            Ok(base) => base,
            Err(error) => {
                let state = if error.code == "cancelled" {
                    OperationState::Cancelled
                } else {
                    OperationState::Failed
                };
                finish_failure(&task_app, &id, state, error);
                return;
            }
        };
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
                "-b".into(),
                branch.clone().into(),
                worktree_path.as_os_str().to_owned(),
                base.into(),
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
        let scaffold_path = worktree_path.clone();
        let scaffold =
            tauri::async_runtime::spawn_blocking(move || scaffold_repository(&scaffold_path))
                .await
                .map_err(|_| ServiceError::internal())
                .and_then(|result| result.map(|_| ()));
        if let Err(error) = scaffold {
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
                vec!["branch".into(), "-D".into(), branch.clone().into()],
                None,
                policy::WORKTREE,
                "cleanup",
                "Cleaning incomplete branch…",
            )
            .await
            .is_ok();
            let error = if worktree_cleaned && branch_cleaned {
                error
            } else {
                cleanup_warning(&worktree_path)
            };
            finish_failure(&task_app, &id, OperationState::Failed, error);
            return;
        }
        let now = chrono::Utc::now().timestamp();
        let thread = Thread {
            id: thread_id,
            repository_id: Some(repository.id),
            kind: ThreadKind::Repository,
            title: thread_title,
            branch: branch.clone(),
            worktree_path: worktree_path.to_string_lossy().into_owned(),
            last_active: now,
            pinned: false,
            created_at: now,
            updated_at: now,
            state: "active".into(),
            archive_commit: None,
            archived_at: None,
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
                    "The workspace could not be saved, and cleanup was incomplete. Existing repository files were not changed; review the incomplete thread workspace before retrying.",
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
struct ArchivedThreadResult {
    thread_id: String,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ArchiveReceipt<'a> {
    thread_id: &'a str,
    repository_id: &'a str,
    repository_name: &'a str,
    branch: &'a str,
    worktree_path: &'a str,
    archive_ref: &'a str,
    archive_commit: &'a str,
    archived_at: i64,
}

fn archive_ref(thread_id: &str) -> Result<String, ServiceError> {
    if thread_id.is_empty()
        || thread_id.contains('/')
        || thread_id.contains('\\')
        || thread_id == "."
        || thread_id == ".."
    {
        return Err(safe_error(
            "invalid_thread",
            "The thread workspace could not be archived.",
            false,
        ));
    }
    Ok(format!("refs/exec-archive-heads/{thread_id}"))
}

async fn write_archive_receipt(
    path: &Path,
    receipt: &ArchiveReceipt<'_>,
) -> Result<(), ServiceError> {
    if let Some(parent) = path.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|_| io_error("The archive metadata folder could not be created."))?;
    }
    let json = serde_json::to_vec_pretty(receipt)
        .map_err(|_| io_error("The archive metadata could not be prepared."))?;
    let tmp = path.with_extension("json.tmp");
    tokio::fs::write(&tmp, json)
        .await
        .map_err(|_| io_error("The archive metadata could not be written."))?;
    tokio::fs::rename(&tmp, path)
        .await
        .map_err(|_| io_error("The archive metadata could not be saved."))?;
    Ok(())
}

async fn archive_commit(
    app: &AppHandle,
    operation_id: &str,
    worktree: &Path,
    cancellation: OperationCancellation,
    thread_id: &str,
) -> Result<String, ProcessFailure> {
    let status = git_command(
        app,
        operation_id,
        Some(worktree),
        vec!["status".into(), "--porcelain=v1".into()],
        Some(cancellation.clone()),
        policy::WORKTREE,
        "archive_status",
        "Checking workspace changes…",
    )
    .await?;
    if !status.stdout.trim().is_empty() {
        git_command(
            app,
            operation_id,
            Some(worktree),
            vec!["add".into(), "-A".into()],
            Some(cancellation.clone()),
            policy::WORKTREE,
            "archive_snapshot",
            "Saving workspace changes…",
        )
        .await?;
        git_command(
            app,
            operation_id,
            Some(worktree),
            vec![
                "-c".into(),
                "user.name=Exec".into(),
                "-c".into(),
                "user.email=exec@localhost".into(),
                "commit".into(),
                "--no-verify".into(),
                "-m".into(),
                format!("Archive thread {thread_id}").into(),
            ],
            Some(cancellation.clone()),
            policy::WORKTREE,
            "archive_snapshot",
            "Saving workspace changes…",
        )
        .await?;
    }
    let head = git_command(
        app,
        operation_id,
        Some(worktree),
        vec!["rev-parse".into(), "--verify".into(), "HEAD".into()],
        Some(cancellation),
        policy::WORKTREE,
        "archive_snapshot",
        "Recording archive point…",
    )
    .await?;
    Ok(head.stdout.trim().to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn start_archive_worktree(
    app: AppHandle,
    thread_id: String,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
    runtime: State<'_, Arc<HarnessHostRuntime>>,
    ptys: State<'_, Arc<PtyManager>>,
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
    if thread.kind != ThreadKind::Repository {
        return Err(safe_error(
            "not_found",
            "The thread no longer exists.",
            false,
        ));
    }
    let lookup_store = store.inner().clone();
    let lookup_user = user_id.clone();
    let repository_id = thread.repository_id.clone().ok_or_else(db_error)?;
    let lookup_repository_id = repository_id.clone();
    let repository = tauri::async_runtime::spawn_blocking(move || {
        lookup_store.repository(&lookup_user, &lookup_repository_id)
    })
    .await
    .map_err(|_| db_error())?
    .map_err(|_| db_error())?
    .ok_or_else(|| safe_error("not_found", "The repository no longer exists.", false))?;
    let archive_ref = archive_ref(&thread.id)?;
    let receipt_path = workspace_paths::allocate_archive_receipt_path(
        &workspace_paths::private_roots(&app)?,
        &repository,
        &thread.id,
    );
    let (snapshot, cancellation) = accept(
        &app,
        OperationKind::ArchiveWorktree,
        Some(thread.worktree_path.clone()),
        "Archiving thread workspace…",
    )?;
    let id = snapshot.id.clone();
    let task_app = app.clone();
    let task_store = store.inner().clone();
    let task_runtime = runtime.inner().clone();
    let task_ptys = ptys.inner().clone();
    tauri::async_runtime::spawn(async move {
        let repo = PathBuf::from(&repository.path);
        let worktree = PathBuf::from(&thread.worktree_path);
        let mark_store = task_store.clone();
        let mark_user = user_id.clone();
        let mark_thread = thread.id.clone();
        let marked = tauri::async_runtime::spawn_blocking(move || {
            mark_store.mark_thread_archiving(&mark_user, &mark_thread)
        })
        .await;
        if !matches!(marked, Ok(Ok(()))) {
            finish_failure(&task_app, &id, OperationState::Failed, db_error());
            return;
        }

        // State changes first so late work observes a closed admission door;
        // the exclusive lease then waits for only requests that were admitted
        // before that durable transition.
        let _archive_admission = task_runtime
            .admit_thread_archive(&user_id, &thread.id)
            .await;

        if let Ok(snapshot) = task_app.state::<OperationManager>().progress(
            &id,
            "stopping_sessions",
            "Stopping active coding sessions…",
            None,
        ) {
            let _ = emit_progress(&task_app, &snapshot);
        }
        if let Err(error) =
            close_thread_sessions_for_archive(task_runtime, user_id.clone(), thread.id.clone())
                .await
        {
            let restore_store = task_store.clone();
            let restore_user = user_id.clone();
            let restore_thread = thread.id.clone();
            let _ = tauri::async_runtime::spawn_blocking(move || {
                restore_store.restore_thread_active(&restore_user, &restore_thread)
            })
            .await;
            finish_failure(&task_app, &id, OperationState::Failed, error);
            return;
        }

        // Release AI reviews while the repository is still reachable. This is
        // the last moment a captured tree can be unpinned, and the exported
        // copies of this worktree's source have no reason to outlive it.
        //
        // A failure stops the archive. Removing the worktree afterwards would
        // strand a ref in the person's repository and an exported copy of their
        // source that nothing can name any more, so the thread is restored and
        // the person is asked to try again.
        if !crate::review::release_worktree_reviews(&task_app, &user_id, &thread.id, &worktree)
            .await
        {
            let restore_store = task_store.clone();
            let restore_user = user_id.clone();
            let restore_thread = thread.id.clone();
            let _ = tauri::async_runtime::spawn_blocking(move || {
                restore_store.restore_thread_active(&restore_user, &restore_thread)
            })
            .await;
            finish_failure(
                &task_app,
                &id,
                OperationState::Failed,
                ServiceError::new(
                    "worktree_archive_incomplete",
                    "This workspace could not be archived. Try again.",
                    true,
                ),
            );
            return;
        }

        let close_ptys = tauri::async_runtime::spawn_blocking({
            let ptys = task_ptys;
            let app = task_app.clone();
            let user_id = user_id.clone();
            let thread_id = thread.id.clone();
            move || close_thread_ptys_for_archive(app, &ptys, &user_id, &thread_id)
        })
        .await;
        if !matches!(close_ptys, Ok(Ok(()))) {
            let restore_store = task_store.clone();
            let restore_user = user_id.clone();
            let restore_thread = thread.id.clone();
            let _ = tauri::async_runtime::spawn_blocking(move || {
                restore_store.restore_thread_active(&restore_user, &restore_thread)
            })
            .await;
            finish_failure(
                &task_app,
                &id,
                OperationState::Failed,
                ServiceError::internal(),
            );
            return;
        }

        let commit =
            match archive_commit(&task_app, &id, &worktree, cancellation.clone(), &thread.id).await
            {
                Ok(commit) => commit,
                Err(failure) => {
                    let restore_store = task_store.clone();
                    let restore_user = user_id.clone();
                    let restore_thread = thread.id.clone();
                    let _ = tauri::async_runtime::spawn_blocking(move || {
                        restore_store.restore_thread_active(&restore_user, &restore_thread)
                    })
                    .await;
                    finish_failure(&task_app, &id, process_terminal(&failure), failure.error);
                    return;
                }
            };

        let update_ref = git_command(
            &task_app,
            &id,
            Some(&repo),
            vec![
                "update-ref".into(),
                archive_ref.clone().into(),
                commit.clone().into(),
            ],
            Some(cancellation.clone()),
            policy::WORKTREE,
            "archive_ref",
            "Recording archive point…",
        )
        .await;
        if let Err(failure) = update_ref {
            let restore_store = task_store.clone();
            let restore_user = user_id.clone();
            let restore_thread = thread.id.clone();
            let _ = tauri::async_runtime::spawn_blocking(move || {
                restore_store.restore_thread_active(&restore_user, &restore_thread)
            })
            .await;
            finish_failure(&task_app, &id, process_terminal(&failure), failure.error);
            return;
        }

        let checkpoint_store = task_store.clone();
        let checkpoint_user = user_id.clone();
        let checkpoint_thread = thread.id.clone();
        let checkpoint_commit = commit.clone();
        let checkpoint = tauri::async_runtime::spawn_blocking(move || {
            checkpoint_store.checkpoint_thread_archive_commit(
                &checkpoint_user,
                &checkpoint_thread,
                &checkpoint_commit,
            )
        })
        .await;
        if !matches!(checkpoint, Ok(Ok(()))) {
            let restore_store = task_store.clone();
            let restore_user = user_id.clone();
            let restore_thread = thread.id.clone();
            let _ = tauri::async_runtime::spawn_blocking(move || {
                restore_store.restore_thread_active(&restore_user, &restore_thread)
            })
            .await;
            finish_failure(&task_app, &id, OperationState::Failed, db_error());
            return;
        }

        let archived_at = chrono::Utc::now().timestamp();
        let receipt = ArchiveReceipt {
            thread_id: &thread.id,
            repository_id: &repository_id,
            repository_name: &repository.name,
            branch: &thread.branch,
            worktree_path: &thread.worktree_path,
            archive_ref: &archive_ref,
            archive_commit: &commit,
            archived_at,
        };
        if let Err(error) = write_archive_receipt(&receipt_path, &receipt).await {
            let restore_store = task_store.clone();
            let restore_user = user_id.clone();
            let restore_thread = thread.id.clone();
            let _ = tauri::async_runtime::spawn_blocking(move || {
                restore_store.restore_thread_active(&restore_user, &restore_thread)
            })
            .await;
            finish_failure(&task_app, &id, OperationState::Failed, error);
            return;
        }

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
            "archive_worktree",
            "Removing active workspace folder…",
        )
        .await;
        if let Err(failure) = remove {
            let restore_store = task_store.clone();
            let restore_user = user_id.clone();
            let restore_thread = thread.id.clone();
            let _ = tauri::async_runtime::spawn_blocking(move || {
                restore_store.restore_thread_active(&restore_user, &restore_thread)
            })
            .await;
            finish_failure(&task_app, &id, process_terminal(&failure), failure.error);
            return;
        }

        let archive_store = task_store;
        let archive_user = user_id;
        let archive_thread = thread.id.clone();
        let archive_result = tauri::async_runtime::spawn_blocking(move || {
            archive_store.finish_thread_archive(
                &archive_user,
                &archive_thread,
                &commit,
                archived_at,
            )
        })
        .await;
        if !matches!(archive_result, Ok(Ok(()))) {
            finish_failure(&task_app, &id, OperationState::Failed, db_error());
            return;
        }

        finish_success(
            &task_app,
            &id,
            &ArchivedThreadResult {
                thread_id: thread.id,
            },
            "Thread workspace archived.",
        );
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
            repository_name("https://github.com/example/exec.git").unwrap(),
            "exec"
        );
        for url in [
            "https://token@github.com/example/exec.git",
            "https://user:secret@github.com/example/exec.git",
            "file:///tmp/repo",
            "https://github.com/example/..",
        ] {
            assert!(repository_name(url).is_err(), "accepted {url}");
        }
    }

    /// Cancelling registration of a plain folder must remove the repository Exec
    /// created without touching anything the user owns.
    #[tokio::test]
    async fn created_repository_cleanup_removes_only_git_metadata() {
        let root = std::env::temp_dir().join(format!("exec-register-{}", uuid::Uuid::new_v4()));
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
    fn gui_tool_path_includes_system_shell_and_package_manager_locations() {
        let paths = developer_tool_paths();
        for required in ["/usr/bin", "/bin", "/opt/homebrew/bin", "/usr/local/bin"] {
            assert!(
                paths.contains(&PathBuf::from(required)),
                "missing {required}"
            );
        }
    }

    #[test]
    fn repository_names_are_single_safe_path_components() {
        assert_eq!(validate_repository_name("my-app").unwrap(), "my-app");
        for name in ["", ".hidden", "../escape", "two words", "a/b"] {
            assert!(validate_repository_name(name).is_err(), "accepted {name}");
        }
    }

    #[test]
    fn nextjs_names_reject_uppercase_before_starting_the_cli() {
        assert!(validate_template_repository_name("nextjs", "App-001-nextjs").is_err());
        assert!(validate_template_repository_name("nextjs", "app-001-nextjs").is_ok());
        assert!(validate_template_repository_name("fastapi", "App-001").is_ok());
    }
}
