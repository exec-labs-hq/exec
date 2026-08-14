use std::collections::HashMap;
use std::fs::{File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;
use unicode_segmentation::UnicodeSegmentation;
use uuid::Uuid;

use crate::auth::AuthService;
use crate::reliability::ServiceError;
use crate::store::work::{WorkContextRecord, WorkWorkspacePage};
use crate::store::{Store, Thread, ThreadKind};

const WORK_COMMAND_TIMEOUT: Duration = Duration::from_secs(30);
const SELECTION_TTL: Duration = Duration::from_secs(5 * 60);
const SELECTION_CAPACITY: usize = 64;
const CONTEXT_FILE_LIMIT: u64 = 10 * 1024 * 1024;
const COPY_BUFFER_BYTES: usize = 64 * 1024;
const INSTRUCTION_BYTES: usize = 100_000;
const PROJECT_NAME_GRAPHEMES: usize = 80;
const CATEGORY_GRAPHEMES: usize = 80;
const INSTRUCTIONS_FILE: &str = "AGENTS.md";
const CONTEXT_DIRECTORY: &str = "context";

pub(crate) struct WorkService {
    root: PathBuf,
    selections: Mutex<HashMap<String, SelectionToken>>,
}

struct SelectionToken {
    user_id: String,
    project_id: String,
    path: PathBuf,
    display_name: String,
    media_type: String,
    byte_count: u64,
    sha256: [u8; 32],
    expires_at: Instant,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkProjectDetail {
    id: String,
    name: String,
    category: String,
    instructions: String,
    context_revision: i64,
    context_items: Vec<WorkContextRecord>,
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn load_work_workspace(
    service: State<'_, Arc<WorkService>>,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
    cursor: Option<String>,
    limit: i64,
) -> Result<WorkWorkspacePage, ServiceError> {
    let user_id = current_user(&auth)?;
    let service = service.inner().clone();
    let store = store.inner().clone();
    run_work(move || {
        let inbox = match store.work_inbox(&user_id).map_err(internal_work_error)? {
            Some(inbox) => inbox,
            None => {
                let scope_id = Uuid::new_v4().to_string();
                let scope = service.new_scope(&scope_id).map_err(internal_work_error)?;
                let now = chrono::Utc::now().timestamp();
                let candidate = Thread {
                    id: scope_id,
                    repository_id: None,
                    kind: ThreadKind::WorkInbox,
                    title: "Tasks".into(),
                    branch: String::new(),
                    worktree_path: scope.path.to_string_lossy().into_owned(),
                    last_active: now,
                    pinned: false,
                    created_at: now,
                    updated_at: now,
                    state: "active".into(),
                    archive_commit: None,
                    archived_at: None,
                };
                let (inbox, inserted) = store
                    .ensure_work_inbox(&user_id, &candidate)
                    .map_err(internal_work_error)?;
                if inserted {
                    scope.commit();
                }
                inbox
            }
        };
        service
            .resolve_execution_directory(&inbox)
            .map_err(internal_work_error)?;
        store
            .work_workspace_page(&user_id, &inbox.id, cursor.as_deref(), limit)
            .map_err(|error| {
                if error == "Work project cursor is malformed" {
                    ServiceError::new(
                        "invalid_cursor",
                        "The project list could not continue. Reload it and try again.",
                        true,
                    )
                } else {
                    internal_work_error(error)
                }
            })
    })
    .await
}

impl WorkService {
    pub(crate) fn new(root: PathBuf) -> Result<Self, String> {
        create_private_directory(&root)?;
        let root = root
            .canonicalize()
            .map_err(|_| "managed Work root is unavailable".to_string())?;
        Ok(Self {
            root,
            selections: Mutex::new(HashMap::new()),
        })
    }

    fn new_scope(&self, scope_id: &str) -> Result<OwnedScopeDirectory, String> {
        validate_scope_id(scope_id)?;
        let path = self.root.join(scope_id);
        if path.exists() {
            return Err("managed Work scope already exists".to_string());
        }
        create_private_directory(&path)?;
        let canonical = path
            .canonicalize()
            .map_err(|_| "managed Work scope is unavailable".to_string())?;
        if canonical.parent() != Some(self.root.as_path()) {
            let _ = std::fs::remove_dir(&canonical);
            return Err("managed Work scope escaped its root".to_string());
        }
        create_private_directory(&canonical.join(CONTEXT_DIRECTORY))?;
        atomic_replace(
            &canonical,
            &canonical.join(INSTRUCTIONS_FILE),
            b"# Exec Work project\n",
        )?;
        Ok(OwnedScopeDirectory {
            root: self.root.clone(),
            path: canonical,
            committed: false,
        })
    }

    pub(crate) fn resolve_execution_directory(&self, thread: &Thread) -> Result<PathBuf, String> {
        if !matches!(thread.kind, ThreadKind::WorkProject | ThreadKind::WorkInbox)
            || thread.repository_id.is_some()
            || !thread.branch.is_empty()
        {
            return Err("invalid Work scope".to_string());
        }
        validate_scope_id(&thread.id)?;
        let expected = self.root.join(&thread.id);
        if Path::new(&thread.worktree_path) != expected {
            return Err("managed Work scope path does not match its identity".to_string());
        }
        let canonical = expected
            .canonicalize()
            .map_err(|_| "managed Work scope is unavailable".to_string())?;
        if canonical.parent() != Some(self.root.as_path()) {
            return Err("managed Work scope escaped its root".to_string());
        }
        Ok(canonical)
    }

    fn issue_selection(
        &self,
        user_id: String,
        project_id: String,
        selected: PathBuf,
    ) -> Result<String, ServiceError> {
        let metadata = selected
            .symlink_metadata()
            .map_err(|_| context_error("The selected file is unavailable."))?;
        if metadata.file_type().is_symlink() || !metadata.is_file() {
            return Err(context_error("Select a regular file."));
        }
        if metadata.len() > CONTEXT_FILE_LIMIT {
            return Err(context_error("Select a file smaller than 10 MiB."));
        }
        let (display_name, media_type) = classify_context_file(&selected)?;
        let canonical = selected
            .canonicalize()
            .map_err(|_| context_error("The selected file is unavailable."))?;
        let (sha256, byte_count) = hash_bounded_file(&canonical)?;
        let token_id = Uuid::new_v4().to_string();
        let now = Instant::now();
        let mut selections = self
            .selections
            .lock()
            .map_err(|_| ServiceError::internal())?;
        selections.retain(|_, token| token.expires_at > now);
        if selections.len() >= SELECTION_CAPACITY {
            return Err(ServiceError::new(
                "context_selection_busy",
                "Too many file selections are open. Finish one and try again.",
                true,
            ));
        }
        selections.insert(
            token_id.clone(),
            SelectionToken {
                user_id,
                project_id,
                path: canonical,
                display_name,
                media_type,
                byte_count,
                sha256,
                expires_at: now + SELECTION_TTL,
            },
        );
        Ok(token_id)
    }

    fn consume_selection(
        &self,
        token_id: &str,
        user_id: &str,
        project_id: &str,
    ) -> Result<SelectionToken, ServiceError> {
        let now = Instant::now();
        let mut selections = self
            .selections
            .lock()
            .map_err(|_| ServiceError::internal())?;
        selections.retain(|_, token| token.expires_at > now);
        let token = selections.remove(token_id).ok_or_else(selection_expired)?;
        if token.user_id != user_id || token.project_id != project_id {
            return Err(selection_expired());
        }
        Ok(token)
    }
}

struct OwnedScopeDirectory {
    root: PathBuf,
    path: PathBuf,
    committed: bool,
}

impl OwnedScopeDirectory {
    fn commit(mut self) -> PathBuf {
        self.committed = true;
        self.path.clone()
    }
}

impl Drop for OwnedScopeDirectory {
    fn drop(&mut self) {
        if self.committed || self.path.parent() != Some(self.root.as_path()) {
            return;
        }
        if let Err(error) = std::fs::remove_dir_all(&self.path) {
            if error.kind() != std::io::ErrorKind::NotFound {
                eprintln!("[work] failed to clean an uncommitted managed scope: {error}");
            }
        }
    }
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn create_work_project(
    service: State<'_, Arc<WorkService>>,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
    name: String,
    category: String,
) -> Result<WorkProjectDetail, ServiceError> {
    let user_id = current_user(&auth)?;
    let name = validate_label(name, PROJECT_NAME_GRAPHEMES, "Enter a project name.")?;
    let category = validate_label(category, CATEGORY_GRAPHEMES, "Choose a shorter category.")?;
    let service = service.inner().clone();
    let store = store.inner().clone();
    run_work(move || {
        let project_id = Uuid::new_v4().to_string();
        let scope = service
            .new_scope(&project_id)
            .map_err(internal_work_error)?;
        let now = chrono::Utc::now().timestamp();
        let thread = Thread {
            id: project_id,
            repository_id: None,
            kind: ThreadKind::WorkProject,
            title: name,
            branch: String::new(),
            worktree_path: scope.path.to_string_lossy().into_owned(),
            last_active: now,
            pinned: false,
            created_at: now,
            updated_at: now,
            state: "active".into(),
            archive_commit: None,
            archived_at: None,
        };
        store
            .insert_work_project(&user_id, &thread, &category)
            .map_err(internal_work_error)?;
        scope.commit();
        project_detail(&store, &user_id, &thread.id)
    })
    .await
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn get_work_project(
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
    project_id: String,
) -> Result<WorkProjectDetail, ServiceError> {
    let user_id = current_user(&auth)?;
    validate_scope_id(&project_id).map_err(|_| project_not_found())?;
    let store = store.inner().clone();
    run_work(move || project_detail(&store, &user_id, &project_id)).await
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn save_work_project_instructions(
    service: State<'_, Arc<WorkService>>,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
    project_id: String,
    instructions: String,
    expected_revision: i64,
) -> Result<WorkProjectDetail, ServiceError> {
    let user_id = current_user(&auth)?;
    if instructions.len() > INSTRUCTION_BYTES || expected_revision < 0 {
        return Err(context_error("Project instructions are too long."));
    }
    let service = service.inner().clone();
    let store = store.inner().clone();
    run_work(move || {
        store
            .save_work_instructions(
                &user_id,
                &project_id,
                &instructions,
                expected_revision,
                chrono::Utc::now().timestamp(),
            )
            .map_err(|error| {
                if error == "work project revision conflict" {
                    ServiceError::new(
                        "project_changed",
                        "This project changed elsewhere. Reload it and try again.",
                        true,
                    )
                } else {
                    project_not_found()
                }
            })?;
        materialize_project_context(&service, &store, &user_id, &project_id)?;
        project_detail(&store, &user_id, &project_id)
    })
    .await
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn pick_work_context_file(
    app: AppHandle,
    service: State<'_, Arc<WorkService>>,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
    project_id: String,
) -> Result<Option<String>, ServiceError> {
    let user_id = current_user(&auth)?;
    let lookup_store = store.inner().clone();
    let lookup_user = user_id.clone();
    let lookup_project = project_id.clone();
    run_work(move || {
        lookup_store
            .work_project(&lookup_user, &lookup_project)
            .map_err(internal_work_error)?
            .ok_or_else(project_not_found)?;
        Ok(())
    })
    .await?;

    let (sender, receiver) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title("Add project context")
        .pick_file(move |path| {
            let selected = path
                .map(|value| {
                    value
                        .into_path()
                        .map_err(|_| context_error("The selected file is unavailable."))
                })
                .transpose();
            let _ = sender.send(selected);
        });
    let Some(selected) = receiver
        .await
        .map_err(|_| context_error("The file picker closed unexpectedly."))??
    else {
        return Ok(None);
    };
    let service = service.inner().clone();
    run_work(move || {
        service
            .issue_selection(user_id, project_id, selected)
            .map(Some)
    })
    .await
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn import_work_context_file(
    service: State<'_, Arc<WorkService>>,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
    project_id: String,
    selection_token: String,
) -> Result<WorkProjectDetail, ServiceError> {
    let user_id = current_user(&auth)?;
    let service = service.inner().clone();
    let store = store.inner().clone();
    run_work(move || {
        let token = service.consume_selection(&selection_token, &user_id, &project_id)?;
        let project = store
            .work_project(&user_id, &project_id)
            .map_err(internal_work_error)?
            .ok_or_else(project_not_found)?;
        let scope = service
            .resolve_execution_directory(&project.thread)
            .map_err(internal_work_error)?;
        let context_id = Uuid::new_v4().to_string();
        let storage_name = format!("{}-{}", context_id, safe_file_name(&token.display_name));
        let relative_path = format!("{CONTEXT_DIRECTORY}/{storage_name}");
        let destination = scope.join(&relative_path);
        copy_selected_context(&scope, &destination, &token)?;
        let now = chrono::Utc::now().timestamp();
        let item = WorkContextRecord {
            id: context_id,
            display_name: token.display_name,
            media_type: token.media_type,
            byte_count: i64::try_from(token.byte_count)
                .map_err(|_| context_error("The selected file is too large."))?,
            sha256: hex_digest(&token.sha256),
            relative_path,
            created_at: now,
        };
        if let Err(error) = store.insert_work_context_item(&user_id, &project_id, &item, now) {
            let _ = std::fs::remove_file(&destination);
            return Err(if error == "work project context limit reached" {
                context_error("This project already has the maximum saved context.")
            } else {
                internal_work_error(error)
            });
        }
        if let Err(error) = materialize_project_context(&service, &store, &user_id, &project_id) {
            let _ = store.remove_work_context_item(&user_id, &project_id, &item.id, now);
            let _ = std::fs::remove_file(&destination);
            return Err(error);
        }
        project_detail(&store, &user_id, &project_id)
    })
    .await
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn remove_work_context_item(
    service: State<'_, Arc<WorkService>>,
    store: State<'_, Arc<Store>>,
    auth: State<'_, Arc<AuthService>>,
    project_id: String,
    context_id: String,
) -> Result<WorkProjectDetail, ServiceError> {
    let user_id = current_user(&auth)?;
    let service = service.inner().clone();
    let store = store.inner().clone();
    run_work(move || {
        let project = store
            .work_project(&user_id, &project_id)
            .map_err(internal_work_error)?
            .ok_or_else(project_not_found)?;
        let removed = store
            .remove_work_context_item(
                &user_id,
                &project_id,
                &context_id,
                chrono::Utc::now().timestamp(),
            )
            .map_err(internal_work_error)?;
        if let Some((item, _)) = removed {
            let scope = service
                .resolve_execution_directory(&project.thread)
                .map_err(internal_work_error)?;
            if let Ok(path) = resolve_context_path(&scope, &item.relative_path) {
                let _ = std::fs::remove_file(path);
            }
            materialize_project_context(&service, &store, &user_id, &project_id)?;
        }
        project_detail(&store, &user_id, &project_id)
    })
    .await
}

fn project_detail(
    store: &Store,
    user_id: &str,
    project_id: &str,
) -> Result<WorkProjectDetail, ServiceError> {
    let scope = store
        .work_project(user_id, project_id)
        .map_err(internal_work_error)?
        .ok_or_else(project_not_found)?;
    let context_items = store
        .work_context_items(user_id, project_id)
        .map_err(internal_work_error)?;
    Ok(WorkProjectDetail {
        id: scope.thread.id,
        name: scope.thread.title,
        category: scope.category,
        instructions: scope.instructions,
        context_revision: scope.context_revision,
        context_items,
    })
}

fn materialize_project_context(
    service: &WorkService,
    store: &Store,
    user_id: &str,
    project_id: &str,
) -> Result<(), ServiceError> {
    let project = store
        .work_project(user_id, project_id)
        .map_err(internal_work_error)?
        .ok_or_else(project_not_found)?;
    let items = store
        .work_context_items(user_id, project_id)
        .map_err(internal_work_error)?;
    let scope = service
        .resolve_execution_directory(&project.thread)
        .map_err(internal_work_error)?;
    let mut body = String::from("# Exec Work project\n\n");
    if !project.instructions.trim().is_empty() {
        body.push_str("## Project instructions\n\n");
        body.push_str(&project.instructions);
        body.push('\n');
    }
    if !items.is_empty() {
        body.push_str(
            "\n## Project context\n\nUse these saved project files when they are relevant:\n\n",
        );
        for item in items {
            body.push_str("- `");
            body.push_str(&item.relative_path.replace('`', ""));
            body.push_str("` - ");
            body.push_str(&item.display_name.replace(['\r', '\n', '`'], ""));
            body.push('\n');
        }
    }
    atomic_replace(&scope, &scope.join(INSTRUCTIONS_FILE), body.as_bytes())
        .map_err(internal_work_error)
}

fn copy_selected_context(
    scope: &Path,
    destination: &Path,
    token: &SelectionToken,
) -> Result<(), ServiceError> {
    let metadata = token
        .path
        .symlink_metadata()
        .map_err(|_| selection_expired())?;
    if metadata.file_type().is_symlink() || !metadata.is_file() {
        return Err(selection_expired());
    }
    let mut source = File::open(&token.path).map_err(|_| selection_expired())?;
    let temporary = scope
        .join(CONTEXT_DIRECTORY)
        .join(format!(".import-{}.tmp", Uuid::new_v4()));
    let mut output =
        private_file(&temporary).map_err(|_| context_error("The file could not be added."))?;
    let mut hasher = Sha256::new();
    let mut copied = 0_u64;
    let mut promoted = false;
    let mut buffer = vec![0_u8; COPY_BUFFER_BYTES];
    let result = (|| -> Result<(), ServiceError> {
        loop {
            let read = source.read(&mut buffer).map_err(|_| selection_expired())?;
            if read == 0 {
                break;
            }
            copied = copied.saturating_add(read as u64);
            if copied > CONTEXT_FILE_LIMIT {
                return Err(selection_expired());
            }
            hasher.update(&buffer[..read]);
            output
                .write_all(&buffer[..read])
                .map_err(|_| context_error("The file could not be added."))?;
        }
        let digest: [u8; 32] = hasher.finalize().into();
        if copied != token.byte_count || digest != token.sha256 {
            return Err(selection_expired());
        }
        output
            .sync_all()
            .map_err(|_| context_error("The file could not be added."))?;
        std::fs::rename(&temporary, destination)
            .map_err(|_| context_error("The file could not be added."))?;
        promoted = true;
        sync_directory(destination.parent().unwrap_or(scope))?;
        Ok(())
    })();
    drop(output);
    if result.is_err() {
        let _ = std::fs::remove_file(&temporary);
        if promoted {
            let _ = std::fs::remove_file(destination);
        }
    }
    result
}

fn classify_context_file(path: &Path) -> Result<(String, String), ServiceError> {
    let display_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty())
        .ok_or_else(|| context_error("The selected file name is unavailable."))?
        .to_string();
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let media_type = match extension.as_str() {
        "txt" => "text/plain",
        "md" | "markdown" => "text/markdown",
        "csv" => "text/csv",
        "json" => "application/json",
        "yaml" | "yml" => "application/yaml",
        "pdf" => "application/pdf",
        "rtf" => "application/rtf",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        _ => {
            return Err(context_error(
                "Choose a document, text, data, or presentation file.",
            ))
        }
    };
    Ok((display_name, media_type.into()))
}

fn hash_bounded_file(path: &Path) -> Result<([u8; 32], u64), ServiceError> {
    let mut file =
        File::open(path).map_err(|_| context_error("The selected file is unavailable."))?;
    let mut hasher = Sha256::new();
    let mut total = 0_u64;
    let mut buffer = vec![0_u8; COPY_BUFFER_BYTES];
    loop {
        let read = file
            .read(&mut buffer)
            .map_err(|_| context_error("The selected file could not be read."))?;
        if read == 0 {
            break;
        }
        total = total.saturating_add(read as u64);
        if total > CONTEXT_FILE_LIMIT {
            return Err(context_error("Select a file smaller than 10 MiB."));
        }
        hasher.update(&buffer[..read]);
    }
    Ok((hasher.finalize().into(), total))
}

fn atomic_replace(scope: &Path, destination: &Path, bytes: &[u8]) -> Result<(), String> {
    if destination.parent() != Some(scope) {
        return Err("managed file destination escaped its scope".to_string());
    }
    let temporary = scope.join(format!(".write-{}.tmp", Uuid::new_v4()));
    let mut file = private_file(&temporary).map_err(|error| error.to_string())?;
    let result = (|| -> Result<(), String> {
        file.write_all(bytes).map_err(|error| error.to_string())?;
        file.sync_all().map_err(|error| error.to_string())?;
        std::fs::rename(&temporary, destination).map_err(|error| error.to_string())?;
        sync_directory(scope).map_err(|error| error.message)?;
        Ok(())
    })();
    drop(file);
    if result.is_err() {
        let _ = std::fs::remove_file(&temporary);
    }
    result
}

fn resolve_context_path(scope: &Path, relative_path: &str) -> Result<PathBuf, String> {
    let relative = Path::new(relative_path);
    let components: Vec<_> = relative.components().collect();
    if components.len() != 2
        || components[0] != Component::Normal(CONTEXT_DIRECTORY.as_ref())
        || !matches!(components[1], Component::Normal(_))
    {
        return Err("invalid managed context path".to_string());
    }
    Ok(scope.join(relative))
}

fn safe_file_name(value: &str) -> String {
    let filtered: String = value
        .chars()
        .filter(|character| {
            !character.is_control() && !matches!(character, '/' | '\\' | ':' | '\0')
        })
        .take(120)
        .collect();
    let filtered = filtered.trim().trim_matches('.');
    if filtered.is_empty() {
        "context".into()
    } else {
        filtered.into()
    }
}

fn validate_label(
    value: String,
    maximum: usize,
    message: &'static str,
) -> Result<String, ServiceError> {
    let value = value.trim();
    if value.is_empty()
        || value.graphemes(true).count() > maximum
        || value.chars().any(char::is_control)
    {
        return Err(ServiceError::new("invalid_project", message, false));
    }
    Ok(value.to_string())
}

fn validate_scope_id(value: &str) -> Result<(), String> {
    let parsed = Uuid::parse_str(value).map_err(|_| "invalid Work scope identity".to_string())?;
    if parsed.to_string() != value {
        return Err("invalid Work scope identity".to_string());
    }
    Ok(())
}

fn create_private_directory(path: &Path) -> Result<(), String> {
    if path.exists() {
        if !path.is_dir() {
            return Err("managed Work path is not a directory".to_string());
        }
    } else {
        let mut builder = std::fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.create(path).map_err(|error| error.to_string())?;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700))
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

fn private_file(path: &Path) -> Result<File, std::io::Error> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(path)
}

fn sync_directory(path: &Path) -> Result<(), ServiceError> {
    #[cfg(unix)]
    {
        let directory =
            File::open(path).map_err(|_| context_error("The project folder is unavailable."))?;
        directory
            .sync_all()
            .map_err(|_| context_error("The project folder could not be updated."))?;
    }
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

fn hex_digest(bytes: &[u8; 32]) -> String {
    let mut encoded = String::with_capacity(64);
    for byte in bytes {
        use std::fmt::Write as _;
        let _ = write!(encoded, "{byte:02x}");
    }
    encoded
}

async fn run_work<T, F>(work: F) -> Result<T, ServiceError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, ServiceError> + Send + 'static,
{
    let task = tauri::async_runtime::spawn_blocking(work);
    tokio::time::timeout(WORK_COMMAND_TIMEOUT, task)
        .await
        .map_err(|_| {
            ServiceError::new(
                "timed_out",
                "The project did not finish updating in time. Try again.",
                true,
            )
        })?
        .map_err(|_| ServiceError::internal())?
}

fn current_user(auth: &AuthService) -> Result<String, ServiceError> {
    auth.current_user_id().ok_or_else(|| {
        ServiceError::new(
            "authentication_required",
            "Sign in to manage Work projects.",
            false,
        )
    })
}

fn project_not_found() -> ServiceError {
    ServiceError::new(
        "project_not_found",
        "This project is no longer available.",
        false,
    )
}

fn selection_expired() -> ServiceError {
    ServiceError::new(
        "context_selection_expired",
        "That file selection expired. Choose the file again.",
        true,
    )
}

fn context_error(message: &'static str) -> ServiceError {
    ServiceError::new("context_unavailable", message, true)
}

fn internal_work_error(_error: String) -> ServiceError {
    ServiceError::internal()
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TemporaryDirectory(PathBuf);

    impl TemporaryDirectory {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!("exec-work-test-{}", Uuid::new_v4()));
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for TemporaryDirectory {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn managed_scope_is_private_contained_and_cleaned_before_commit() {
        let temporary = TemporaryDirectory::new();
        let service = WorkService::new(temporary.0.join("work_scopes")).unwrap();
        let scope_id = Uuid::new_v4().to_string();
        let scope_path = {
            let scope = service.new_scope(&scope_id).unwrap();
            assert_eq!(scope.path.parent(), Some(service.root.as_path()));
            assert!(scope.path.join(INSTRUCTIONS_FILE).is_file());
            assert!(scope.path.join(CONTEXT_DIRECTORY).is_dir());
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                assert_eq!(
                    scope.path.metadata().unwrap().permissions().mode() & 0o777,
                    0o700
                );
            }
            scope.path.clone()
        };
        assert!(!scope_path.exists());
        assert!(service.new_scope("../../outside").is_err());
    }

    #[test]
    fn selection_tokens_are_bound_single_use_and_expiring() {
        let temporary = TemporaryDirectory::new();
        let source = temporary.0.join("brief.txt");
        std::fs::write(&source, b"private context").unwrap();
        let service = WorkService::new(temporary.0.join("work_scopes")).unwrap();

        let mismatch = service
            .issue_selection("user-1".into(), "project-1".into(), source.clone())
            .unwrap();
        assert!(service
            .consume_selection(&mismatch, "user-2", "project-1")
            .is_err());
        assert!(service
            .consume_selection(&mismatch, "user-1", "project-1")
            .is_err());

        let expired = service
            .issue_selection("user-1".into(), "project-1".into(), source.clone())
            .unwrap();
        service
            .selections
            .lock()
            .unwrap()
            .get_mut(&expired)
            .unwrap()
            .expires_at = Instant::now() - Duration::from_secs(1);
        assert!(service
            .consume_selection(&expired, "user-1", "project-1")
            .is_err());

        let valid = service
            .issue_selection("user-1".into(), "project-1".into(), source)
            .unwrap();
        assert!(service
            .consume_selection(&valid, "user-1", "project-1")
            .is_ok());
        assert!(service
            .consume_selection(&valid, "user-1", "project-1")
            .is_err());
    }

    #[test]
    fn selection_capacity_refuses_without_evicting_a_live_token() {
        let temporary = TemporaryDirectory::new();
        let source = temporary.0.join("brief.txt");
        std::fs::write(&source, b"private context").unwrap();
        let service = WorkService::new(temporary.0.join("work_scopes")).unwrap();
        let mut tokens = Vec::new();
        for _ in 0..SELECTION_CAPACITY {
            tokens.push(
                service
                    .issue_selection("user-1".into(), "project-1".into(), source.clone())
                    .unwrap(),
            );
        }
        assert!(service
            .issue_selection("user-1".into(), "project-1".into(), source)
            .is_err());
        assert!(service
            .consume_selection(&tokens[0], "user-1", "project-1")
            .is_ok());
    }

    #[test]
    fn changed_selection_is_rejected_without_leaving_a_destination() {
        let temporary = TemporaryDirectory::new();
        let source = temporary.0.join("brief.txt");
        std::fs::write(&source, b"first version").unwrap();
        let service = WorkService::new(temporary.0.join("work_scopes")).unwrap();
        let token_id = service
            .issue_selection("user-1".into(), "project-1".into(), source.clone())
            .unwrap();
        let token = service
            .consume_selection(&token_id, "user-1", "project-1")
            .unwrap();
        std::fs::write(&source, b"substituted version").unwrap();
        let scope = service.new_scope(&Uuid::new_v4().to_string()).unwrap();
        let destination = scope.path.join(CONTEXT_DIRECTORY).join("saved.txt");

        assert!(copy_selected_context(&scope.path, &destination, &token).is_err());
        assert!(!destination.exists());
        let temporary_files = std::fs::read_dir(scope.path.join(CONTEXT_DIRECTORY))
            .unwrap()
            .count();
        assert_eq!(temporary_files, 0);
    }

    #[test]
    fn context_paths_accept_only_one_owned_context_child() {
        let scope = Path::new("/managed/scope");
        assert_eq!(
            resolve_context_path(scope, "context/brief.txt").unwrap(),
            scope.join("context/brief.txt")
        );
        for unsafe_path in [
            "brief.txt",
            "context/nested/brief.txt",
            "context/../brief.txt",
            "../context/brief.txt",
        ] {
            assert!(resolve_context_path(scope, unsafe_path).is_err());
        }
    }

    #[test]
    fn materialized_instructions_reference_only_durable_context_rows() {
        let temporary = TemporaryDirectory::new();
        let service = WorkService::new(temporary.0.join("work_scopes")).unwrap();
        let store = Store::open_in_memory().unwrap();
        store
            .upsert_user(&crate::auth::PublicUser {
                id: "user-1".into(),
                email: "person@example.com".into(),
                email_verified: true,
                display_name: "Person".into(),
                given_name: "Person".into(),
                family_name: String::new(),
                avatar_url: String::new(),
            })
            .unwrap();
        let project_id = Uuid::new_v4().to_string();
        let scope = service.new_scope(&project_id).unwrap();
        let path = scope.path.clone();
        let thread = Thread {
            id: project_id.clone(),
            repository_id: None,
            kind: ThreadKind::WorkProject,
            title: "Launch plan".into(),
            branch: String::new(),
            worktree_path: path.to_string_lossy().into_owned(),
            last_active: 1,
            pinned: false,
            created_at: 1,
            updated_at: 1,
            state: "active".into(),
            archive_commit: None,
            archived_at: None,
        };
        store
            .insert_work_project("user-1", &thread, "Planning")
            .unwrap();
        scope.commit();
        store
            .save_work_instructions(
                "user-1",
                &project_id,
                "Use the approved launch assumptions.",
                0,
                2,
            )
            .unwrap();
        let item = WorkContextRecord {
            id: "context-1".into(),
            display_name: "brief.md".into(),
            media_type: "text/markdown".into(),
            byte_count: 5,
            sha256: "digest".into(),
            relative_path: "context/context-1-brief.md".into(),
            created_at: 2,
        };
        std::fs::write(path.join(&item.relative_path), b"brief").unwrap();
        store
            .insert_work_context_item("user-1", &project_id, &item, 3)
            .unwrap();

        materialize_project_context(&service, &store, "user-1", &project_id).unwrap();

        let instructions = std::fs::read_to_string(path.join(INSTRUCTIONS_FILE)).unwrap();
        assert!(instructions.contains("Use the approved launch assumptions."));
        assert!(instructions.contains("`context/context-1-brief.md` - brief.md"));
        assert!(!instructions.contains("digest"));
    }

    #[cfg(unix)]
    #[test]
    fn selection_rejects_symbolic_links() {
        use std::os::unix::fs::symlink;

        let temporary = TemporaryDirectory::new();
        let source = temporary.0.join("brief.txt");
        let link = temporary.0.join("brief-link.txt");
        std::fs::write(&source, b"private context").unwrap();
        symlink(&source, &link).unwrap();
        let service = WorkService::new(temporary.0.join("work_scopes")).unwrap();
        assert!(service
            .issue_selection("user-1".into(), "project-1".into(), link)
            .is_err());
    }
}
