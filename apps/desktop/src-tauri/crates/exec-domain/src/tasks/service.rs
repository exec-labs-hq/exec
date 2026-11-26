use std::collections::HashSet;
use std::path::{Path, PathBuf};

use uuid::Uuid;

use crate::store::ledger::NewConversationBinding;
use crate::store::{Store, Thread, ThreadKind};

pub struct TaskService {
    pub(super) root: PathBuf,
}

impl TaskService {
    pub fn new(root: PathBuf) -> Result<Self, String> {
        create_private_directory(&root)?;
        let root = root
            .canonicalize()
            .map_err(|_| "managed Task root is unavailable".to_string())?;
        Ok(Self { root })
    }

    /// A private, empty folder where model catalogs are read when no bot or Project is chosen yet.
    /// It sits beside the managed bot folders so boot cleanup of unowned bot folders never touches it.
    pub fn model_discovery_directory(&self) -> Result<PathBuf, String> {
        let parent = self
            .root
            .parent()
            .ok_or_else(|| "managed Task root is unavailable".to_string())?;
        let path = parent.join("model-discovery");
        create_model_discovery_directory(&path)?;
        if path.canonicalize().ok().as_ref() != Some(&path) {
            return Err("model discovery folder is unavailable".to_string());
        }
        Ok(path)
    }

    pub(super) fn new_scope(&self, scope_id: &str) -> Result<OwnedScopeDirectory, String> {
        validate_scope_id(scope_id)?;
        let path = self.root.join(scope_id);
        if path.exists() {
            return Err("managed Task scope already exists".to_string());
        }
        create_private_directory(&path)?;
        let canonical = path
            .canonicalize()
            .map_err(|_| "managed Task scope is unavailable".to_string())?;
        if canonical.parent() != Some(self.root.as_path()) {
            let _ = std::fs::remove_dir(&canonical);
            return Err("managed Task scope escaped its root".to_string());
        }
        Ok(OwnedScopeDirectory {
            root: self.root.clone(),
            path: canonical,
            committed: false,
        })
    }

    /// Create a bot chat: its own Task thread (id `binding.thread_id`, a
    /// canonical UUID), private folder, and `purpose = 'personal'` conversation.
    /// The thread and conversation commit in one transaction after the folder
    /// exists, and the folder is removed if they are not kept. A retry of the
    /// same request returns the same thread and a changed request (including
    /// the initially selected model) is refused. Nothing is copied from the
    /// legacy shared scope. Resolve the folder with `resolve_execution_directory`.
    pub fn create_personal_conversation(
        &self,
        store: &Store,
        binding: NewConversationBinding<'_>,
    ) -> Result<Thread, String> {
        self.create_personal_with_profile(store, binding, None)
    }

    pub fn create_personal_with_profile(
        &self,
        store: &Store,
        binding: NewConversationBinding<'_>,
        profile: Option<&crate::store::tasks::PersonalBotProfile>,
    ) -> Result<Thread, String> {
        validate_scope_id(binding.thread_id)?;
        let thread_id = binding.thread_id;
        // An identical retry returns the committed thread. A changed request
        // is refused before any folder is touched.
        let existing = match profile {
            Some(profile) => store.personal_bot_creation_retry(&binding, profile)?,
            None => store.personal_creation_retry(&binding)?,
        };
        if let Some(thread) = existing {
            return self.checked(thread);
        }
        let directory = self.new_scope(thread_id)?;
        let now = binding.now;
        let candidate = Thread {
            loop_info: None,
            id: thread_id.to_string(),
            repository_id: None,
            kind: ThreadKind::Task,
            title: binding.title.to_string(),
            branch: String::new(),
            worktree_path: directory.path.to_string_lossy().into_owned(),
            last_active: now,
            pinned: false,
            created_at: now,
            updated_at: now,
            state: "active".into(),
            archive_commit: None,
            archived_at: None,
        };
        let (thread, created) =
            store.create_personal_task_with_profile(binding, &candidate, profile)?;
        if created {
            directory.commit();
        }
        self.checked(thread)
    }

    fn checked(&self, thread: Thread) -> Result<Thread, String> {
        self.resolve_execution_directory(&thread)?;
        Ok(thread)
    }

    pub fn resolve_execution_directory(&self, thread: &Thread) -> Result<PathBuf, String> {
        if thread.kind != ThreadKind::Task
            || thread.repository_id.is_some()
            || !thread.branch.is_empty()
        {
            return Err("invalid Task scope".to_string());
        }
        validate_scope_id(&thread.id)?;
        let expected = self.root.join(&thread.id);
        if Path::new(&thread.worktree_path) != expected {
            return Err("managed Task scope path does not match its identity".to_string());
        }
        // The folder itself must be a real directory, never a link, and must
        // be exactly this thread's entry: a link to a sibling stays inside the
        // root but would hand out another chat's files.
        let is_real_directory = std::fs::symlink_metadata(&expected)
            .map(|metadata| metadata.is_dir())
            .unwrap_or(false);
        let canonical = expected
            .canonicalize()
            .map_err(|_| "managed Task scope is unavailable".to_string())?;
        if !is_real_directory || canonical != expected {
            return Err("managed Task scope escaped its root".to_string());
        }
        Ok(canonical)
    }

    pub fn reconcile_orphans(&self, store: &Store) -> Result<(), String> {
        let live_paths = store
            .live_task_scope_paths()?
            .into_iter()
            .map(PathBuf::from)
            .collect::<HashSet<_>>();
        for entry in std::fs::read_dir(&self.root).map_err(|error| error.to_string())? {
            let entry = match entry {
                Ok(entry) => entry,
                Err(error) => {
                    tracing::warn!(target: "tasks", kind = ?error.kind(), "skipped one managed scope during cleanup");
                    continue;
                }
            };
            let metadata = match entry.metadata() {
                Ok(metadata) => metadata,
                Err(error) => {
                    tracing::warn!(target: "tasks", kind = ?error.kind(), "skipped one managed scope during cleanup");
                    continue;
                }
            };
            if !metadata.is_dir() {
                continue;
            }
            let path = entry.path();
            if path.parent() != Some(self.root.as_path()) || live_paths.contains(&path) {
                continue;
            }
            if let Err(error) = std::fs::remove_dir_all(&path) {
                tracing::warn!(target: "tasks", kind = ?error.kind(), "skipped one orphaned managed scope during cleanup");
            }
        }
        Ok(())
    }
}

pub(super) struct OwnedScopeDirectory {
    root: PathBuf,
    pub(super) path: PathBuf,
    committed: bool,
}

impl OwnedScopeDirectory {
    pub(super) fn commit(mut self) -> PathBuf {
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
                tracing::warn!(target: "tasks", kind = ?error.kind(), "failed to clean an uncommitted managed scope");
            }
        }
    }
}

fn validate_scope_id(value: &str) -> Result<(), String> {
    let parsed = Uuid::parse_str(value).map_err(|_| "invalid Task scope identity".to_string())?;
    if parsed.to_string() != value {
        return Err("invalid Task scope identity".to_string());
    }
    Ok(())
}

fn create_private_directory(path: &Path) -> Result<(), String> {
    if path.exists() {
        if !path.is_dir() {
            return Err("managed Task path is not a directory".to_string());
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

fn create_model_discovery_directory(path: &Path) -> Result<(), String> {
    let mut builder = std::fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    match builder.create(path) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
        Err(error) => return Err(error.to_string()),
    }
    let metadata = path.symlink_metadata().map_err(|error| error.to_string())?;
    if !metadata.is_dir() {
        return Err("model discovery path is not a directory".to_string());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};

        // SAFETY: geteuid has no preconditions.
        if metadata.uid() != unsafe { libc::geteuid() } {
            return Err("model discovery directory has a different owner".to_string());
        }
        if metadata.mode() & 0o777 != 0o700 {
            let directory = std::fs::OpenOptions::new()
                .read(true)
                .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW)
                .open(path)
                .map_err(|error| error.to_string())?;
            let opened = directory.metadata().map_err(|error| error.to_string())?;
            if (opened.dev(), opened.ino(), opened.uid())
                != (metadata.dev(), metadata.ino(), metadata.uid())
            {
                return Err("model discovery directory changed".to_string());
            }
            directory
                .set_permissions(std::fs::Permissions::from_mode(0o700))
                .map_err(|error| error.to_string())?;
        }
    }
    Ok(())
}
