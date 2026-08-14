use std::collections::{BTreeMap, HashMap};
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::Serialize;

use crate::auth::AuthService;
use crate::fs::ensure_registered_path;
use crate::operation::policy;
use crate::operation::process::{self, ProcessFailure, ProcessSpec};
use crate::reliability::ServiceError;
use crate::store::Store;

const GIT_READ_OUTPUT_LIMIT: usize = 8 * 1024 * 1024;

fn auth_error() -> ServiceError {
    ServiceError::new(
        "authentication_required",
        "Sign in to access repository files.",
        false,
    )
}

fn db_error() -> ServiceError {
    ServiceError::new(
        "unavailable",
        "The local repository database is unavailable.",
        true,
    )
}

fn path_error() -> ServiceError {
    ServiceError::new(
        "permission_denied",
        "The requested path is outside the registered repository.",
        false,
    )
}

async fn registered_root(
    path: String,
    store: Arc<Store>,
    user_id: String,
) -> Result<PathBuf, ServiceError> {
    tauri::async_runtime::spawn_blocking(move || {
        let roots = store.registered_roots(&user_id).map_err(|_| db_error())?;
        ensure_registered_path(Path::new(&path), &roots).map_err(|_| path_error())
    })
    .await
    .map_err(|_| ServiceError::internal())?
}

async fn git_output(repo: &Path, args: Vec<OsString>) -> Result<String, ProcessFailure> {
    let mut command_args = vec![OsString::from("-C"), repo.as_os_str().to_owned()];
    command_args.extend(args);
    process::run(
        ProcessSpec::new("git", policy::FINITE_GIT)
            .args(command_args)
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GCM_INTERACTIVE", "Never")
            .env("GIT_SSH_COMMAND", "ssh -o BatchMode=yes")
            .output_limit_bytes(GIT_READ_OUTPUT_LIMIT),
        None,
    )
    .await
    .map(|output| output.stdout)
}

async fn git(repo: &Path, args: &[&str]) -> Result<String, ServiceError> {
    git_raw(repo, args)
        .await
        .map(|output| output.trim().to_string())
}

/// Machine-oriented Git output must not be trimmed because `-z` makes record
/// boundaries explicit and file names may themselves contain whitespace.
async fn git_raw(repo: &Path, args: &[&str]) -> Result<String, ServiceError> {
    git_output(repo, args.iter().map(OsString::from).collect())
        .await
        .map_err(|failure| failure.error)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangeEntry {
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub previous_path: Option<String>,
    pub status: char,
    pub additions: u64,
    pub deletions: u64,
}

fn parse_numstat(value: &str) -> HashMap<String, (u64, u64)> {
    let mut counts = HashMap::new();
    let mut records = value.split_terminator('\0');
    while let Some(record) = records.next() {
        let mut fields = record.splitn(3, '\t');
        let additions = fields
            .next()
            .and_then(|value| value.parse().ok())
            .unwrap_or(0);
        let deletions = fields
            .next()
            .and_then(|value| value.parse().ok())
            .unwrap_or(0);
        let Some(path) = fields.next() else {
            continue;
        };
        if path.is_empty() {
            // `--numstat -z` encodes a rename as one empty-path count record
            // followed by the source and destination paths. Status rows use the
            // destination identity, so the counts must use it too.
            let _source = records.next();
            if let Some(destination) = records.next() {
                counts.insert(destination.to_string(), (additions, deletions));
            }
        } else {
            counts.insert(path.to_string(), (additions, deletions));
        }
    }
    counts
}

fn parse_status(porcelain: &str, counts: &HashMap<String, (u64, u64)>) -> Vec<ChangeEntry> {
    let mut changes = Vec::new();
    let mut records = porcelain.split_terminator('\0');
    while let Some(record) = records.next() {
        if record.len() < 4 || !record.is_char_boundary(3) {
            continue;
        }
        let code = &record[..2];
        let path = record[3..].to_string();
        let previous_path = if code.contains('R') || code.contains('C') {
            // Porcelain `-z` puts the destination in this record and the source
            // in the following record, with no quoting or arrow syntax.
            records.next().map(str::to_string)
        } else {
            None
        };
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
        let (additions, deletions) = counts.get(&path).copied().unwrap_or((0, 0));
        changes.push(ChangeEntry {
            path,
            previous_path,
            status,
            additions,
            deletions,
        });
    }
    changes.sort_by(|left, right| left.path.cmp(&right.path));
    changes
}

async fn git_status_at(worktree: &Path) -> Result<Vec<ChangeEntry>, ServiceError> {
    let porcelain = git_raw(
        worktree,
        &[
            "-c",
            "core.quotepath=false",
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=all",
        ],
    )
    .await?;
    let head_exists = match git_output(
        worktree,
        ["rev-parse", "--verify", "HEAD"]
            .into_iter()
            .map(OsString::from)
            .collect(),
    )
    .await
    {
        Ok(_) => true,
        Err(failure) if missing_object(&failure) => false,
        Err(failure) => return Err(failure.error),
    };
    let numstat = if head_exists {
        git_raw(worktree, &["diff", "--numstat", "-z", "HEAD", "--"]).await?
    } else {
        // An unborn repository has no HEAD tree. `--cached` compares the index
        // with Git's empty tree, while untracked files are counted below.
        git_raw(worktree, &["diff", "--cached", "--numstat", "-z", "--"]).await?
    };
    let mut changes = parse_status(&porcelain, &parse_numstat(&numstat));

    // Git numstat omits untracked content. Count lines off the async runtime and
    // cap the read; T8 replaces this with metadata-first file APIs.
    for change in &mut changes {
        if change.status != 'U' {
            continue;
        }
        let path = worktree.join(&change.path);
        change.additions = tauri::async_runtime::spawn_blocking(move || {
            std::fs::metadata(&path)
                .ok()
                .filter(|metadata| metadata.len() <= 25 * 1024 * 1024)
                .and_then(|_| std::fs::read_to_string(path).ok())
                .map(|content| content.lines().count() as u64)
                .unwrap_or(0)
        })
        .await
        .unwrap_or(0);
    }
    Ok(changes)
}

async fn git_review_at(
    worktree: &Path,
    base_branch: &str,
) -> Result<Vec<ChangeEntry>, ServiceError> {
    let merge_base = git(worktree, &["merge-base", "HEAD", base_branch]).await?;
    let names = git(worktree, &["diff", "--name-status", &merge_base, "--"]).await?;
    let numstat = git_raw(worktree, &["diff", "--numstat", "-z", &merge_base, "--"]).await?;
    let counts = parse_numstat(&numstat);
    let mut by_path = BTreeMap::new();
    for line in names.lines() {
        let fields = line.split('\t').collect::<Vec<_>>();
        let code = fields.first().copied().unwrap_or("M");
        let path = fields.last().copied().unwrap_or("").to_string();
        if path.is_empty() {
            continue;
        }
        let status = match code.chars().next().unwrap_or('M') {
            'A' => 'A',
            'D' => 'D',
            'R' => 'R',
            _ => 'M',
        };
        let previous_path = (status == 'R')
            .then(|| fields.get(1).copied().map(str::to_string))
            .flatten();
        let (additions, deletions) = counts.get(&path).copied().unwrap_or((0, 0));
        by_path.insert(
            path.clone(),
            ChangeEntry {
                path,
                previous_path,
                status,
                additions,
                deletions,
            },
        );
    }
    for change in git_status_at(worktree).await? {
        by_path.entry(change.path.clone()).or_insert(change);
    }
    Ok(by_path.into_values().collect())
}

fn safe_git_ref(value: &str) -> Result<&str, ServiceError> {
    if value.is_empty() || value.starts_with('-') || value.chars().any(char::is_whitespace) {
        return Err(ServiceError::new(
            "invalid_input",
            "The base branch is invalid.",
            false,
        ));
    }
    Ok(value)
}

fn safe_relative_path(path: &str) -> Result<&Path, ServiceError> {
    let relative = Path::new(path);
    if !relative.is_absolute()
        && relative
            .components()
            .all(|component| matches!(component, std::path::Component::Normal(_)))
    {
        Ok(relative)
    } else {
        Err(ServiceError::new(
            "invalid_input",
            "The repository-relative path is invalid.",
            false,
        ))
    }
}

fn missing_object(failure: &ProcessFailure) -> bool {
    failure.output.as_ref().is_some_and(|output| {
        let detail = format!("{}\n{}", output.stdout, output.stderr);
        detail.contains("does not exist")
            || detail.contains("exists on disk, but not in")
            || detail.contains("Not a valid object name")
            || detail.contains("Needed a single revision")
    })
}

async fn file_at_spec(root: &Path, spec: String) -> Result<Option<String>, ServiceError> {
    match git_output(root, vec!["show".into(), spec.into()]).await {
        Ok(content) => Ok(Some(content)),
        Err(failure) if missing_object(&failure) => Ok(None),
        Err(failure) => Err(failure.error),
    }
}

#[tauri::command(rename_all = "snake_case")]
pub async fn git_status(
    worktree_path: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<Vec<ChangeEntry>, ServiceError> {
    let user_id = auth.current_user_id().ok_or_else(auth_error)?;
    let root = registered_root(worktree_path, store.inner().clone(), user_id).await?;
    git_status_at(&root).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn git_review_status(
    worktree_path: String,
    base_branch: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<Vec<ChangeEntry>, ServiceError> {
    let user_id = auth.current_user_id().ok_or_else(auth_error)?;
    let root = registered_root(worktree_path, store.inner().clone(), user_id).await?;
    git_review_at(&root, safe_git_ref(&base_branch)?).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn git_file_head(
    worktree_path: String,
    rel_path: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<Option<String>, ServiceError> {
    let user_id = auth.current_user_id().ok_or_else(auth_error)?;
    let root = registered_root(worktree_path, store.inner().clone(), user_id).await?;
    let relative = safe_relative_path(&rel_path)?;
    file_at_spec(&root, format!("HEAD:{}", relative.to_string_lossy())).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn git_file_base(
    worktree_path: String,
    base_branch: String,
    rel_path: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<Option<String>, ServiceError> {
    let user_id = auth.current_user_id().ok_or_else(auth_error)?;
    let root = registered_root(worktree_path, store.inner().clone(), user_id).await?;
    let relative = safe_relative_path(&rel_path)?;
    let merge_base = git(&root, &["merge-base", "HEAD", safe_git_ref(&base_branch)?]).await?;
    file_at_spec(
        &root,
        format!("{merge_base}:{}", relative.to_string_lossy()),
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TestRepository(PathBuf);

    impl TestRepository {
        async fn new() -> Self {
            let path = std::env::temp_dir().join(format!("exec-git-test-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&path).unwrap();
            let repository = Self(path);
            repository.git(&["init", "-q"]).await;
            repository
                .git(&["config", "user.email", "git-tests@exec.local"])
                .await;
            repository
                .git(&["config", "user.name", "Exec Git Tests"])
                .await;
            repository
        }

        async fn git(&self, args: &[&str]) {
            git(&self.0, args).await.unwrap();
        }

        fn write(&self, path: &str, content: &str) {
            std::fs::write(self.0.join(path), content).unwrap();
        }
    }

    impl Drop for TestRepository {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn parses_status_and_numstat_without_filesystem_io() {
        let counts = parse_numstat("3\t1\tsrc/main.rs\0");
        let changes = parse_status(" M src/main.rs\0?? new.txt\0", &counts);
        assert_eq!(changes[0].path, "new.txt");
        assert_eq!(changes[0].status, 'U');
        assert_eq!(changes[1].additions, 3);
        assert_eq!(changes[1].deletions, 1);
    }

    #[test]
    fn validates_refs_and_relative_paths() {
        assert!(safe_git_ref("main").is_ok());
        assert!(safe_git_ref("--evil").is_err());
        assert!(safe_relative_path("src/main.rs").is_ok());
        assert!(safe_relative_path("../secret").is_err());
        assert!(safe_relative_path("/tmp/secret").is_err());
    }

    #[test]
    fn parses_nul_delimited_git_records_without_losing_rename_counts() {
        let counts =
            parse_numstat("3\t1\tsrc/a b.rs\x001\t0\t\x00old name.txt\x00new name.txt\x00");
        assert_eq!(counts.get("src/a b.rs"), Some(&(3, 1)));
        assert_eq!(counts.get("new name.txt"), Some(&(1, 0)));

        let changes = parse_status(
            " M src/a b.rs\0RM new name.txt\0old name.txt\0?? notes\t2026.txt\0",
            &counts,
        );
        assert_eq!(changes.len(), 3);
        assert_eq!(changes[0].path, "new name.txt");
        assert_eq!(changes[0].status, 'R');
        assert_eq!(changes[0].additions, 1);
        assert_eq!(changes[1].path, "notes\t2026.txt");
        assert_eq!(changes[1].status, 'U');
        assert_eq!(changes[2].path, "src/a b.rs");
        assert_eq!(changes[2].deletions, 1);
    }

    #[tokio::test]
    async fn real_repository_status_preserves_counts_and_arbitrary_file_names() {
        let repository = TestRepository::new().await;
        repository.write("package.json", "{\n  \"name\": \"before\"\n}\n");
        repository.write("old name.txt", "one\ntwo\n");
        repository.write("staged.txt", "before\n");
        repository.git(&["add", "."]).await;
        repository.git(&["commit", "-qm", "initial"]).await;

        repository.write("package.json", "{\n  \"name\": \"after\"\n}\nextra\n");
        repository
            .git(&["mv", "old name.txt", "new name.txt"])
            .await;
        repository.write("new name.txt", "one\ntwo\nthree\n");
        repository.write("staged.txt", "before\nafter\n");
        repository.git(&["add", "staged.txt"]).await;
        repository.write("notes\t2026.txt", "first\nsecond\n");

        let changes = git_status_at(&repository.0).await.unwrap();
        let by_path = changes
            .into_iter()
            .map(|change| (change.path.clone(), change))
            .collect::<HashMap<_, _>>();

        assert_eq!(by_path["package.json"].status, 'M');
        assert_eq!(by_path["package.json"].additions, 2);
        assert_eq!(by_path["package.json"].deletions, 1);
        assert_eq!(by_path["new name.txt"].status, 'R');
        assert_eq!(
            by_path["new name.txt"].previous_path.as_deref(),
            Some("old name.txt")
        );
        assert_eq!(by_path["new name.txt"].additions, 1);
        assert_eq!(by_path["staged.txt"].additions, 1);
        assert_eq!(by_path["notes\t2026.txt"].status, 'U');
        assert_eq!(by_path["notes\t2026.txt"].additions, 2);
    }

    #[tokio::test]
    async fn repository_without_a_first_commit_still_reports_changes() {
        let repository = TestRepository::new().await;
        repository.write("package.json", "{\n  \"name\": \"new\"\n}\n");

        let changes = git_status_at(&repository.0).await.unwrap();

        assert_eq!(changes.len(), 1);
        assert_eq!(changes[0].path, "package.json");
        assert_eq!(changes[0].status, 'U');
        assert_eq!(changes[0].additions, 3);
    }
}
