use std::collections::HashMap;
use std::path::PathBuf;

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
        let path = self.0.join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, content).unwrap();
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

#[tokio::test]
async fn repository_fingerprint_detects_a_plan_session_write() {
    let repository = TestRepository::new().await;
    repository.write("README.md", "before\n");
    repository.git(&["add", "README.md"]).await;
    repository.git(&["commit", "-qm", "initial"]).await;

    let before = repository_fingerprint(&repository.0).await.unwrap();
    repository.write("README.md", "after\n");
    let after = repository_fingerprint(&repository.0).await.unwrap();

    assert_ne!(before, after);
}

#[test]
fn parses_nul_delimited_git_records_without_losing_rename_counts() {
    let counts = parse_numstat("3\t1\tsrc/a b.rs\x001\t0\t\x00old name.txt\x00new name.txt\x00");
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
