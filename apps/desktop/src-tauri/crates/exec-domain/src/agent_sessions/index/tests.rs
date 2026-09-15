impl SessionIndex {
    /// The indexed facts for one path, if it is still indexed.
    pub fn entry(&self, path: &Path) -> Option<IndexEntry> {
        self.state.lock().ok()?.usable.get(path).cloned()
    }
}

use super::walk::order_children;
use super::*;
use crate::agent_sessions::providers::adapter;
use std::fs;
use std::time::Duration;

fn temp_home(name: &str) -> PathBuf {
    let base = std::env::temp_dir().join(format!(
        "exec-index-{}-{}",
        name,
        uuid::Uuid::new_v4().simple()
    ));
    fs::create_dir_all(&base).expect("temp home");
    base
}

fn write_codex_session(home: &Path, id: &str, cwd: &Path) -> PathBuf {
    let directory = home.join(".codex/sessions/2026/09/07");
    fs::create_dir_all(&directory).expect("session directory");
    let path = directory.join(format!("rollout-{id}.jsonl"));
    fs::write(
            &path,
            format!(
                "{{\"type\":\"session_meta\",\"payload\":{{\"session_id\":\"{id}\",\"cwd\":\"{}\"}}}}\n\
                 {{\"type\":\"response_item\",\"payload\":{{\"type\":\"message\",\"role\":\"user\",\"content\":[{{\"type\":\"input_text\",\"text\":\"Fix the session list\"}}]}}}}\n",
                cwd.display()
            ),
        )
        .expect("write session");
    path
}

fn repository(home: &Path, name: &str) -> PathBuf {
    let work = home.join(name);
    fs::create_dir_all(work.join(".git")).expect("git dir");
    work
}

fn deadline() -> Instant {
    Instant::now() + Duration::from_millis(super::super::types::PROVIDER_DEADLINE_MS as u64)
}

#[test]
fn date_named_children_are_visited_newest_first() {
    let mut directories = vec![PathBuf::from("2026"), PathBuf::from("2025")];
    let mut files = vec![
        PathBuf::from("rollout-2026-09-07T10-00-00.jsonl"),
        PathBuf::from("rollout-2026-09-07T12-00-00.jsonl"),
    ];

    order_children(&mut directories, &mut files);

    // `walk` uses `pop`, so the final directory is the first visited.
    assert_eq!(directories.pop(), Some(PathBuf::from("2026")));
    assert_eq!(
        files,
        vec![
            PathBuf::from("rollout-2026-09-07T12-00-00.jsonl"),
            PathBuf::from("rollout-2026-09-07T10-00-00.jsonl"),
        ]
    );
}

#[test]
fn a_warm_refresh_reparses_nothing() {
    let home = temp_home("warm");
    let work = repository(&home, "vox");
    write_codex_session(&home, "one", &work);
    let codex = adapter("codex").expect("codex adapter");
    let index = SessionIndex::new();

    let cold = index.refresh_provider(codex, &home, deadline());
    assert_eq!(cold.parsed, 1);
    let warm = index.refresh_provider(codex, &home, deadline());
    assert_eq!(warm.examined, 1);
    assert_eq!(warm.parsed, 0, "an unchanged file must not be reopened");

    let _ = fs::remove_dir_all(&home);
}

#[test]
fn rows_are_filtered_by_repository_identity() {
    let home = temp_home("filter");
    let mine = repository(&home, "vox");
    let other = repository(&home, "other");
    write_codex_session(&home, "mine", &mine);
    write_codex_session(&home, "other", &other);
    let codex = adapter("codex").expect("codex adapter");
    let index = SessionIndex::new();
    index.refresh_provider(codex, &home, deadline());

    let identity = super::super::repository_match::resolve_identity(&mine).expect("identity");
    let rows = index.rows_for(identity);
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].provider_session_id, "mine");

    let _ = fs::remove_dir_all(&home);
}

#[test]
fn a_deleted_session_leaves_the_index_after_a_complete_refresh() {
    let home = temp_home("prune");
    let work = repository(&home, "vox");
    let path = write_codex_session(&home, "gone", &work);
    let codex = adapter("codex").expect("codex adapter");
    let index = SessionIndex::new();
    index.refresh_provider(codex, &home, deadline());
    assert!(index.entry(&path).is_some());

    fs::remove_file(&path).expect("delete session");
    index.refresh_provider(codex, &home, deadline());
    assert!(index.entry(&path).is_none());

    let _ = fs::remove_dir_all(&home);
}

#[test]
fn a_missing_provider_directory_is_absent_and_not_a_failure() {
    let home = temp_home("absent");
    let codex = adapter("codex").expect("codex adapter");
    let index = SessionIndex::new();
    let report = index.refresh_provider(codex, &home, deadline());
    assert_eq!(report.outcome, ProviderOutcome::Absent);
    let _ = fs::remove_dir_all(&home);
}

#[test]
fn malformed_and_oversized_files_are_rejected_without_panicking() {
    let home = temp_home("hostile");
    let directory = home.join(".codex/sessions/2026/09/07");
    fs::create_dir_all(&directory).expect("directory");
    fs::write(directory.join("rollout-a.jsonl"), "not json at all\n").expect("garbage");
    fs::write(directory.join("rollout-b.jsonl"), vec![0u8; 4096]).expect("binary");
    fs::write(
        directory.join("rollout-c.jsonl"),
        format!(
            "{{\"type\":\"session_meta\",\"payload\":{{\"session_id\":\"{}\"}}}}\n",
            "x".repeat(9000)
        ),
    )
    .expect("oversized field");

    let codex = adapter("codex").expect("codex adapter");
    let index = SessionIndex::new();
    let report = index.refresh_provider(codex, &home, deadline());
    assert_eq!(report.examined, 3);
    assert!(index
        .rows_for(RepositoryIdentity {
            device: 0,
            inode: 0
        })
        .is_empty());

    // Rejections are remembered, so a second pass opens none of them again.
    let second = index.refresh_provider(codex, &home, deadline());
    assert_eq!(second.admitted, 0);

    let _ = fs::remove_dir_all(&home);
}

#[test]
fn a_changed_file_is_reparsed() {
    let home = temp_home("changed");
    let work = repository(&home, "vox");
    let path = write_codex_session(&home, "first", &work);
    let codex = adapter("codex").expect("codex adapter");
    let index = SessionIndex::new();
    index.refresh_provider(codex, &home, deadline());

    // Same path, different content and therefore a different fingerprint.
    fs::write(
            &path,
            format!(
                "{{\"type\":\"session_meta\",\"payload\":{{\"session_id\":\"second\",\"cwd\":\"{}\"}}}}\n\
                 {{\"type\":\"response_item\",\"payload\":{{\"type\":\"message\",\"role\":\"user\",\"content\":[{{\"type\":\"input_text\",\"text\":\"Fix the session list\"}}]}}}}\n",
                work.display()
            ),
        )
        .expect("rewrite");
    let report = index.refresh_provider(codex, &home, deadline());
    assert_eq!(report.admitted, 1);
    assert_eq!(
        index.entry(&path).expect("entry").provider_session_id,
        "second"
    );

    let _ = fs::remove_dir_all(&home);
}

#[test]
fn shallow_roots_are_refused() {
    assert!(!is_admissible_root(Path::new("/")));
    assert!(!is_admissible_root(Path::new("/Users")));
    assert!(!is_admissible_root(Path::new("relative/path")));
    assert!(is_admissible_root(Path::new("/Users/x/.codex/sessions")));
}

/// Codex records its identity before replaying instructions and other
/// machine context. A large replay can consume the whole bounded title
/// window before the first authored prompt appears. That is still a real
/// provider session for this repository, and its stable native id gives
/// the catalog an honest fallback name.
#[test]
fn indexes_a_codex_session_when_its_first_prompt_is_beyond_the_title_window() {
    let home = temp_home("codex-large-preamble");
    let work = repository(&home, "vox");
    let directory = home.join(".codex/sessions/2026/09/07");
    fs::create_dir_all(&directory).expect("session directory");
    let path = directory.join("rollout-large-preamble.jsonl");
    fs::write(
            &path,
            format!(
                "{{\"type\":\"session_meta\",\"payload\":{{\"session_id\":\"large-preamble\",\"cwd\":\"{}\"}}}}\n{{\"type\":\"response_item\",\"payload\":{{\"type\":\"message\",\"role\":\"developer\",\"content\":[{{\"type\":\"input_text\",\"text\":\"{}\"}}]}}}}\n",
                work.display(),
                "x".repeat((MAX_HEADER_BYTES as usize) + 1),
            ),
        )
        .expect("write session");

    let codex = adapter("codex").expect("codex adapter");
    let index = SessionIndex::new();
    index.refresh_provider(codex, &home, deadline());

    let identity = super::super::repository_match::resolve_identity(&work).expect("identity");
    assert!(
        index.entry(&path).is_some(),
        "a complete provider identity remains indexable without a prompt title"
    );
    assert_eq!(index.rows_for(identity).len(), 1);

    let _ = fs::remove_dir_all(&home);
}
