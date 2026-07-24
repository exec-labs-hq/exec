use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::sync::Arc;

use serde::Serialize;

use crate::auth::AuthService;
use crate::fs::ensure_registered_path;
use crate::store::{Project, Store, Thread};

fn command_output(mut command: Command) -> Result<Output, String> {
    let output = command.output().map_err(|error| error.to_string())?;
    if output.status.success() {
        return Ok(output);
    }
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let detail = if stderr.is_empty() { stdout } else { stderr };
    Err(if detail.is_empty() {
        "git command failed".into()
    } else {
        format!("git command failed: {detail}")
    })
}

fn git_raw(repo: &Path, args: &[&str]) -> Result<String, String> {
    let mut command = Command::new("git");
    command.arg("-C").arg(repo).args(args);
    command_output(command).map(|output| String::from_utf8_lossy(&output.stdout).into_owned())
}

pub(crate) fn git(repo: &Path, args: &[&str]) -> Result<String, String> {
    git_raw(repo, args).map(|output| output.trim().into())
}

fn git_with_paths(repo: &Path, args: &[&str], paths: &[&Path]) -> Result<String, String> {
    let mut command = Command::new("git");
    command.arg("-C").arg(repo).args(args);
    for path in paths {
        command.arg(path);
    }
    command_output(command).map(|output| String::from_utf8_lossy(&output.stdout).trim().into())
}

pub(crate) fn ensure_repository(path: &Path) -> Result<String, String> {
    if !path.is_dir() {
        return Err("project folder does not exist".into());
    }
    if git(path, &["rev-parse", "--is-inside-work-tree"]).as_deref() != Ok("true") {
        // `-b main` avoids platform-dependent init.defaultBranch values.
        if git(path, &["init", "-b", "main"]).is_err() {
            git(path, &["init"])?;
            git(path, &["branch", "-M", "main"])?;
        }
    }

    // A worktree needs a commit to branch from. A newly initialized folder has
    // an unborn branch, so commit its current files (or an empty tree). Example:
    // opening a non-git folder with `README.md` must copy that file into every
    // first-generation thread worktree.
    if git(path, &["rev-parse", "--verify", "HEAD"]).is_err() {
        git(path, &["add", "-A"])?;
        git(
            path,
            &[
                "-c",
                "user.name=Vox",
                "-c",
                "user.email=vox@localhost",
                "commit",
                "--allow-empty",
                "-m",
                "Initialize project",
            ],
        )?;
    }

    match git(path, &["symbolic-ref", "--quiet", "--short", "HEAD"]) {
        Ok(branch) if !branch.is_empty() => Ok(branch),
        _ => {
            // Detached HEAD has no branch name. Preserve its commit by creating
            // `main`; future thread worktrees can now use a stable base ref.
            git(path, &["branch", "-f", "main", "HEAD"])?;
            Ok("main".into())
        }
    }
}

pub(crate) fn register_project_at(
    store: &Store,
    user_id: &str,
    path: &Path,
    origin: &str,
    remote_url: Option<String>,
) -> Result<Project, String> {
    let canonical = path
        .canonicalize()
        .map_err(|_| "project folder is unavailable".to_string())?;
    let canonical_string = canonical.to_string_lossy().into_owned();
    if let Some(existing) = store.project_by_path(user_id, &canonical_string)? {
        return Ok(existing);
    }
    let base_branch = ensure_repository(&canonical)?;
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
    store.insert_project(user_id, &project)?;
    Ok(project)
}

#[tauri::command]
pub fn register_project(
    path: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<Project, String> {
    let user_id = auth
        .current_user_id()
        .ok_or_else(|| "signed_out".to_string())?;
    register_project_at(&store, &user_id, Path::new(&path), "local", None)
}

#[tauri::command]
pub fn clone_repo(
    url: String,
    location: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<Project, String> {
    let user_id = auth
        .current_user_id()
        .ok_or_else(|| "signed_out".to_string())?;
    let name = repository_name(&url)?;
    let parent = Path::new(&location);
    if !parent.is_dir() {
        return Err("clone location does not exist".into());
    }
    let target = parent.join(name);
    if target.exists() {
        return Err(format!("a folder named '{}' already exists here", name));
    }
    let mut command = Command::new("git");
    command.arg("clone").arg("--").arg(&url).arg(&target);
    command_output(command)?;
    register_project_at(&store, &user_id, &target, "github", Some(url))
}

fn repository_name(url: &str) -> Result<&str, String> {
    if !(url.starts_with("https://") || url.starts_with("ssh://")) {
        return Err("enter an HTTPS or SSH git repository URL".into());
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
        return Err("repository URLs must not contain embedded credentials".into());
    }
    url.trim_end_matches('/')
        .rsplit('/')
        .next()
        .map(|name| name.trim_end_matches(".git"))
        .filter(|name| !name.is_empty() && *name != "." && *name != "..")
        .ok_or_else(|| "enter a valid git repository URL".into())
}

fn create_worktree(
    store: &Store,
    user_id: &str,
    project_id: &str,
    title: &str,
) -> Result<Thread, String> {
    let project = store
        .project(user_id, project_id)?
        .ok_or_else(|| "unknown project".to_string())?;
    let id = uuid::Uuid::new_v4().to_string();
    let branch = format!("vox/thread/{id}");
    let repo = Path::new(&project.path);
    let parent = repo
        .parent()
        .ok_or_else(|| "project folder has no parent".to_string())?;
    // Example: `/code/vox` stores thread `abc` at
    // `/code/.vox-threads/<project-id>/abc`, outside the repository itself.
    let worktree_path = parent.join(".vox-threads").join(&project.id).join(&id);
    if let Some(container) = worktree_path.parent() {
        std::fs::create_dir_all(container).map_err(|error| error.to_string())?;
    }
    git_with_paths(
        repo,
        &["worktree", "add", "-B", &branch],
        &[&worktree_path, Path::new(&project.base_branch)],
    )?;

    let now = chrono::Utc::now().timestamp();
    let thread = Thread {
        id,
        project_id: project.id,
        title: if title.trim().is_empty() {
            "Untitled".into()
        } else {
            title.trim().into()
        },
        branch,
        worktree_path: worktree_path.to_string_lossy().into_owned(),
        last_active: now,
        pinned: false,
        created_at: now,
        updated_at: now,
    };
    if let Err(error) = store.insert_thread(user_id, &thread) {
        let _ = git_with_paths(repo, &["worktree", "remove", "--force"], &[&worktree_path]);
        let _ = git(repo, &["branch", "-D", &thread.branch]);
        return Err(error);
    }
    Ok(thread)
}

#[tauri::command]
pub fn create_thread_worktree(
    project_id: String,
    title: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<Thread, String> {
    let user_id = auth
        .current_user_id()
        .ok_or_else(|| "signed_out".to_string())?;
    create_worktree(&store, &user_id, &project_id, &title)
}

fn remove_worktree(store: &Store, user_id: &str, thread_id: &str) -> Result<(), String> {
    let thread = store
        .thread(user_id, thread_id)?
        .ok_or_else(|| "unknown thread".to_string())?;
    let project = store
        .project(user_id, &thread.project_id)?
        .ok_or_else(|| "unknown project".to_string())?;
    let repo = Path::new(&project.path);
    let worktree = PathBuf::from(&thread.worktree_path);

    // Cleanup is deliberately best-effort: a manually deleted worktree must
    // not leave an immortal rail row. The soft-delete remains the source of
    // truth and `git worktree prune` repairs stale administrative metadata.
    if let Err(error) = git_with_paths(repo, &["worktree", "remove", "--force"], &[&worktree]) {
        eprintln!("[git] worktree removal warning: {error}");
        let _ = std::fs::remove_dir_all(&worktree);
        let _ = git(repo, &["worktree", "prune"]);
    }
    if let Err(error) = git(repo, &["branch", "-D", &thread.branch]) {
        eprintln!("[git] branch removal warning: {error}");
    }
    store.soft_delete_thread(user_id, thread_id)
}

#[tauri::command]
pub fn remove_thread_worktree(
    thread_id: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<(), String> {
    let user_id = auth
        .current_user_id()
        .ok_or_else(|| "signed_out".to_string())?;
    remove_worktree(&store, &user_id, &thread_id)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangeEntry {
    pub path: String,
    pub status: char,
    pub additions: u64,
    pub deletions: u64,
}

fn git_status_at(worktree: &Path) -> Result<Vec<ChangeEntry>, String> {
    let porcelain = git(
        worktree,
        &[
            "-c",
            "core.quotepath=false",
            "status",
            "--porcelain=v1",
            "--untracked-files=all",
        ],
    )?;
    let numstat = git(worktree, &["diff", "--numstat", "HEAD", "--"])?;
    let mut counts = std::collections::HashMap::new();
    for line in numstat.lines() {
        let mut fields = line.splitn(3, '\t');
        let additions = fields
            .next()
            .and_then(|value| value.parse().ok())
            .unwrap_or(0);
        let deletions = fields
            .next()
            .and_then(|value| value.parse().ok())
            .unwrap_or(0);
        if let Some(path) = fields.next() {
            counts.insert(path.to_string(), (additions, deletions));
        }
    }

    let mut changes = Vec::new();
    for line in porcelain.lines().filter(|line| line.len() >= 3) {
        let code = &line[..2];
        let raw_path = line[3..].trim_matches('"');
        let path = raw_path
            .rsplit(" -> ")
            .next()
            .unwrap_or(raw_path)
            .to_string();
        let status = if code == "??" || code.contains('U') {
            'U'
        } else if code.contains('R') {
            'R'
        } else if code.contains('A') {
            'A'
        } else if code.contains('D') {
            'D'
        } else {
            'M'
        };
        let (mut additions, deletions) = counts.get(&path).copied().unwrap_or((0, 0));
        if status == 'U' {
            additions = std::fs::read_to_string(worktree.join(&path))
                .map(|content| content.lines().count() as u64)
                .unwrap_or(0);
        }
        changes.push(ChangeEntry {
            path,
            status,
            additions,
            deletions,
        });
    }
    changes.sort_by(|left, right| left.path.cmp(&right.path));
    Ok(changes)
}

fn git_review_at(worktree: &Path, base_branch: &str) -> Result<Vec<ChangeEntry>, String> {
    let merge_base = git(worktree, &["merge-base", "HEAD", base_branch])?;
    let names = git(worktree, &["diff", "--name-status", &merge_base, "--"])?;
    let numstat = git(worktree, &["diff", "--numstat", &merge_base, "--"])?;
    let mut counts = std::collections::HashMap::new();
    for line in numstat.lines() {
        let mut fields = line.splitn(3, '\t');
        let additions = fields
            .next()
            .and_then(|value| value.parse().ok())
            .unwrap_or(0);
        let deletions = fields
            .next()
            .and_then(|value| value.parse().ok())
            .unwrap_or(0);
        if let Some(path) = fields.next() {
            counts.insert(path.to_string(), (additions, deletions));
        }
    }
    let mut by_path = std::collections::BTreeMap::new();
    for line in names.lines() {
        let mut fields = line.split('\t');
        let code = fields.next().unwrap_or("M");
        let path = fields.next_back().unwrap_or("").to_string();
        if path.is_empty() {
            continue;
        }
        let status = match code.chars().next().unwrap_or('M') {
            'A' => 'A',
            'D' => 'D',
            'R' => 'R',
            _ => 'M',
        };
        let (additions, deletions) = counts.get(&path).copied().unwrap_or((0, 0));
        by_path.insert(
            path.clone(),
            ChangeEntry {
                path,
                status,
                additions,
                deletions,
            },
        );
    }
    // Include untracked files, which `git diff` intentionally omits.
    for change in git_status_at(worktree)? {
        by_path.entry(change.path.clone()).or_insert(change);
    }
    Ok(by_path.into_values().collect())
}

#[tauri::command]
pub fn git_status(
    worktree_path: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<Vec<ChangeEntry>, String> {
    let user_id = auth
        .current_user_id()
        .ok_or_else(|| "signed_out".to_string())?;
    let root = ensure_registered_path(
        Path::new(&worktree_path),
        &store.registered_roots(&user_id)?,
    )?;
    git_status_at(&root)
}

#[tauri::command]
pub fn git_review_status(
    worktree_path: String,
    base_branch: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<Vec<ChangeEntry>, String> {
    let user_id = auth
        .current_user_id()
        .ok_or_else(|| "signed_out".to_string())?;
    let root = ensure_registered_path(
        Path::new(&worktree_path),
        &store.registered_roots(&user_id)?,
    )?;
    git_review_at(&root, safe_git_ref(&base_branch)?)
}

fn safe_git_ref(value: &str) -> Result<&str, String> {
    if value.is_empty() || value.starts_with('-') || value.chars().any(char::is_whitespace) {
        return Err("invalid base branch".into());
    }
    Ok(value)
}

fn safe_relative_path(path: &str) -> Result<&Path, String> {
    let relative = Path::new(path);
    let safe = !relative.is_absolute()
        && relative
            .components()
            .all(|component| matches!(component, std::path::Component::Normal(_)));
    if safe {
        Ok(relative)
    } else {
        Err("invalid worktree-relative path".into())
    }
}

#[tauri::command]
pub fn git_file_head(
    worktree_path: String,
    rel_path: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<Option<String>, String> {
    let user_id = auth
        .current_user_id()
        .ok_or_else(|| "signed_out".to_string())?;
    let root = ensure_registered_path(
        Path::new(&worktree_path),
        &store.registered_roots(&user_id)?,
    )?;
    let relative = safe_relative_path(&rel_path)?;
    let spec = format!("HEAD:{}", relative.to_string_lossy());
    match git_raw(&root, &["show", &spec]) {
        Ok(content) => Ok(Some(content)),
        Err(error)
            if error.contains("does not exist in 'HEAD'")
                || error.contains("exists on disk, but not in") =>
        {
            Ok(None)
        }
        Err(error) => Err(error),
    }
}

#[tauri::command]
pub fn git_file_base(
    worktree_path: String,
    base_branch: String,
    rel_path: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<Option<String>, String> {
    let user_id = auth
        .current_user_id()
        .ok_or_else(|| "signed_out".to_string())?;
    let root = ensure_registered_path(
        Path::new(&worktree_path),
        &store.registered_roots(&user_id)?,
    )?;
    let relative = safe_relative_path(&rel_path)?;
    let merge_base = git(&root, &["merge-base", "HEAD", safe_git_ref(&base_branch)?])?;
    let spec = format!("{merge_base}:{}", relative.to_string_lossy());
    match git_raw(&root, &["show", &spec]) {
        Ok(content) => Ok(Some(content)),
        Err(error)
            if error.contains("does not exist") || error.contains("exists on disk, but not in") =>
        {
            Ok(None)
        }
        Err(error) => Err(error),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::PublicUser;

    fn temp_dir() -> PathBuf {
        let path = std::env::temp_dir().join(format!("vox-git-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&path).unwrap();
        path
    }

    fn seed_user(store: &Store) {
        store
            .upsert_user(&PublicUser {
                id: "user-1".into(),
                email: "dev@example.com".into(),
                email_verified: true,
                display_name: "Dev".into(),
                given_name: "D".into(),
                family_name: "Ev".into(),
                avatar_url: String::new(),
                locale: "en".into(),
            })
            .unwrap();
    }

    #[test]
    fn initializes_repo_and_creates_isolated_thread_worktrees() {
        let store = Store::open_in_memory().unwrap();
        seed_user(&store);
        let root = temp_dir();
        let repo = root.join("project");
        std::fs::create_dir(&repo).unwrap();
        std::fs::write(repo.join("README.md"), "base").unwrap();

        let project = register_project_at(&store, "user-1", &repo, "local", None).unwrap();
        assert_eq!(project.base_branch, "main");
        let first = create_worktree(&store, "user-1", &project.id, "First").unwrap();
        let second = create_worktree(&store, "user-1", &project.id, "Second").unwrap();
        assert_ne!(first.worktree_path, second.worktree_path);
        assert!(Path::new(&first.worktree_path).join("README.md").exists());
        std::fs::write(
            Path::new(&first.worktree_path).join("only-first.txt"),
            "one\n",
        )
        .unwrap();
        assert!(!Path::new(&second.worktree_path)
            .join("only-first.txt")
            .exists());
        let changes = git_status_at(Path::new(&first.worktree_path)).unwrap();
        assert_eq!(changes.len(), 1);
        assert_eq!(changes[0].path, "only-first.txt");
        assert_eq!(changes[0].status, 'U');
        assert_eq!(changes[0].additions, 1);

        remove_worktree(&store, "user-1", &first.id).unwrap();
        assert!(!Path::new(&first.worktree_path).exists());
        assert!(store.thread("user-1", &first.id).unwrap().is_none());
        remove_worktree(&store, "user-1", &second.id).unwrap();
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn accepts_only_explicit_remote_urls() {
        assert_eq!(
            repository_name("https://github.com/org/repo.git").unwrap(),
            "repo"
        );
        assert!(repository_name("--upload-pack=evil").is_err());
        assert!(repository_name("http://github.com/org/repo.git").is_err());
        assert!(repository_name("https://token@github.com/org/repo.git").is_err());
        assert!(repository_name("ssh://user:secret@host/org/repo.git").is_err());
        assert!(repository_name("/tmp/local-repo").is_err());
        assert!(safe_git_ref("main").is_ok());
        assert!(safe_git_ref("--help").is_err());
        assert!(safe_relative_path("src/main.rs").is_ok());
        assert!(safe_relative_path("../secret").is_err());
        assert!(safe_relative_path("/etc/passwd").is_err());
    }
}
