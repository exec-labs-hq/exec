//! End to end: a session written in an agent's real format is imported through the real
//! importer into the database with its conversation and its project.
//!
//! These guard the defects found when every installed agent was checked against its own
//! files: Claude Code chats with no text and no project, Cursor and Qwen Code sessions never
//! found, OpenCode's database never read, and Codex's compressed sessions never opened.

use exec_memoryd::db::queries_source::upsert_source;
use exec_memoryd::db::DbHandle;
use exec_memoryd::queue::reconcile::run_reconcile_source;
use std::fs::{create_dir_all, write};
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use tempfile::tempdir;

/// What the app shows for a chat: whether it has a project, and its conversation text.
#[derive(Debug)]
struct Chat {
    session: String,
    has_project: bool,
    texts: Vec<String>,
}

struct Fixture {
    _tmp: tempfile::TempDir,
    home: PathBuf,
    /// A working folder that is a git checkout, so it resolves to a project.
    repo: PathBuf,
    db: Arc<DbHandle>,
}

impl Fixture {
    async fn new() -> Self {
        let tmp = tempdir().unwrap();
        let root = std::fs::canonicalize(tmp.path()).unwrap();
        let config = memory_v2::daemon_config(&root);
        let home = root.join("fake_home");
        let repo = root.join("work").join("vox-app");
        create_dir_all(&home).unwrap();
        create_dir_all(repo.join(".git")).unwrap();
        let db = Arc::new(DbHandle::open(&config.db_path).unwrap());
        db.with_write(|conn| {
            run_migrations(conn).unwrap();
            Ok(())
        })
        .await
        .unwrap();
        Self {
            _tmp: tmp,
            home,
            repo,
            db,
        }
    }

    /// Runs the importer for `harness` and returns the chats it stored, plus how many events
    /// a second, unchanged scan imported.
    async fn import(&self, harness: &str) -> (Vec<Chat>, usize) {
        let harness_owned = harness.to_string();
        let source_id = self
            .db
            .with_write(move |conn| {
                upsert_source(
                    conn,
                    &harness_owned,
                    "local_filesystem",
                    &format!("harness_{harness_owned}"),
                    true,
                    "tools_and_output",
                )
            })
            .await
            .unwrap();
        let scan = || {
            run_reconcile_source(
                self.db.clone(),
                &source_id,
                &self.home,
                Arc::new(AtomicBool::new(false)),
                |_, _| {},
            )
        };
        scan().await.unwrap();
        let again = scan().await.unwrap();
        (self.chats().await, again)
    }

    async fn chats(&self) -> Vec<Chat> {
        self.db
            .with_read(|conn| {
                let mut stmt = conn
                    .prepare("SELECT id, native_session_id, project_id FROM trajectories ORDER BY native_session_id")
                    .unwrap();
                let rows: Vec<(String, String, Option<String>)> = stmt
                    .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                    .unwrap()
                    .collect::<Result<_, _>>()
                    .unwrap();
                let mut chats = Vec::new();
                for (id, session, project) in rows {
                    let mut events = conn
                        .prepare("SELECT content_redacted FROM trajectory_events WHERE trajectory_id = ?1 AND content_redacted IS NOT NULL ORDER BY sequence")
                        .unwrap();
                    let texts = events
                        .query_map([&id], |r| r.get::<_, String>(0))
                        .unwrap()
                        .collect::<Result<_, _>>()
                        .unwrap();
                    chats.push(Chat { session, has_project: project.is_some(), texts });
                }
                Ok(chats)
            })
            .await
            .unwrap()
    }

    fn repo(&self) -> &str {
        self.repo.to_str().unwrap()
    }
}

/// `/a/b-c/d` as Cursor and Qwen Code write it into a directory name.
fn encoded_dir(path: &Path) -> String {
    let mut out = String::new();
    let mut pending = false;
    for c in path.to_string_lossy().chars() {
        if c.is_ascii_alphanumeric() {
            if pending && !out.is_empty() {
                out.push('-');
            }
            pending = false;
            out.push(c);
        } else {
            pending = true;
        }
    }
    out
}

#[tokio::test]
async fn claude_code_chat_has_its_conversation_and_its_project() {
    let fx = Fixture::new().await;
    let dir = fx
        .home
        .join(".claude")
        .join("projects")
        .join(encoded_dir(&fx.repo));
    create_dir_all(&dir).unwrap();
    let rows = [
        r#"{"type":"last-prompt","sessionId":"s1"}"#.to_string(),
        format!(r#"{{"type":"user","message":{{"role":"user","content":"Why is the build red?"}},"uuid":"u1","timestamp":"2026-10-13T18:22:58.393Z","cwd":"{}","sessionId":"s1"}}"#, fx.repo()),
        r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"Checking the logs."}]},"uuid":"a1","timestamp":"2026-10-13T18:22:59.000Z","sessionId":"s1"}"#.to_string(),
    ];
    write(dir.join("s1.jsonl"), rows.join("\n") + "\n").unwrap();

    let (chats, rescan) = fx.import("claude_code").await;
    assert_eq!(chats.len(), 1);
    assert!(
        chats[0].has_project,
        "the project comes from the session's cwd, not the encoded folder name"
    );
    assert_eq!(
        chats[0].texts,
        ["Why is the build red?", "Checking the logs."]
    );
    assert_eq!(rescan, 0);
}

#[tokio::test]
async fn cursor_transcript_is_found_and_tied_to_its_project() {
    let fx = Fixture::new().await;
    let dir = fx
        .home
        .join(".cursor")
        .join("projects")
        .join(encoded_dir(&fx.repo))
        .join("agent-transcripts")
        .join("s1");
    create_dir_all(&dir).unwrap();
    let rows = [
        r#"{"role":"user","message":{"content":[{"type":"text","text":"<user_query>\nTurn this into a canvas\n</user_query>"}]}}"#,
        r#"{"role":"assistant","message":{"content":[{"type":"text","text":"On it."}]}}"#,
    ];
    write(dir.join("s1.jsonl"), rows.join("\n") + "\n").unwrap();

    let (chats, rescan) = fx.import("cursor").await;
    assert_eq!(chats.len(), 1);
    assert!(
        chats[0].has_project,
        "the encoded directory name is matched to the real folder"
    );
    assert_eq!(chats[0].texts, ["Turn this into a canvas", "On it."]);
    assert_eq!(rescan, 0);
}

#[tokio::test]
async fn qwen_code_chat_under_its_project_folder_is_imported() {
    let fx = Fixture::new().await;
    let dir = fx
        .home
        .join(".qwen")
        .join("projects")
        .join(encoded_dir(&fx.repo))
        .join("chats");
    create_dir_all(&dir).unwrap();
    let rows = [
        format!(r#"{{"uuid":"r1","sessionId":"s1","timestamp":"2026-10-18T18:58:19.895Z","type":"user","provenance":"real_user","cwd":"{}","message":{{"role":"user","parts":[{{"text":"Read the README"}}]}}}}"#, fx.repo()),
        r#"{"uuid":"r2","sessionId":"s1","timestamp":"2026-10-18T18:58:20.000Z","type":"assistant","message":{"role":"model","parts":[{"text":"It says vox."}]}}"#.to_string(),
    ];
    write(dir.join("s1.jsonl"), rows.join("\n") + "\n").unwrap();
    write(dir.join("s1.runtime.json"), "{}").unwrap();

    let (chats, rescan) = fx.import("qwen_code").await;
    assert_eq!(chats.len(), 1);
    assert!(chats[0].has_project);
    assert_eq!(chats[0].texts, ["Read the README", "It says vox."]);
    assert_eq!(rescan, 0);
}

#[tokio::test]
async fn opencode_sessions_are_read_from_its_database() {
    let fx = Fixture::new().await;
    let data = fx.home.join(".local").join("share").join("opencode");
    create_dir_all(&data).unwrap();
    let conn = rusqlite::Connection::open(data.join("opencode.db")).unwrap();
    conn.execute_batch(
        "CREATE TABLE session (id text PRIMARY KEY, project_id text NOT NULL, parent_id text, directory text NOT NULL, title text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL);
         CREATE TABLE message (id text PRIMARY KEY, session_id text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL);
         CREATE TABLE part (id text PRIMARY KEY, message_id text NOT NULL, session_id text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL);",
    )
    .unwrap();
    conn.execute("INSERT INTO session VALUES ('ses_1', 'global', NULL, ?1, 'New session - 2026-10-17T19:00:40.817Z', 1792349351732, 1792349352115)", [fx.repo()]).unwrap();
    conn.execute(r#"INSERT INTO message VALUES ('msg_1', 'ses_1', 1792349351970, 1792349351970, '{"role":"user"}')"#, []).unwrap();
    conn.execute(r#"INSERT INTO message VALUES ('msg_2', 'ses_1', 1792349351983, 1792349351983, '{"role":"assistant"}')"#, []).unwrap();
    conn.execute(r#"INSERT INTO part VALUES ('prt_1', 'msg_1', 'ses_1', 1792349351970, 1792349351970, '{"type":"text","text":"Fix the build"}')"#, []).unwrap();
    conn.execute(r#"INSERT INTO part VALUES ('prt_2', 'msg_2', 'ses_1', 1792349358058, 1792349358058, '{"type":"text","text":"Done."}')"#, []).unwrap();
    drop(conn);

    let (chats, rescan) = fx.import("opencode").await;
    assert_eq!(chats.len(), 1);
    assert!(chats[0].has_project);
    assert_eq!(chats[0].texts, ["Fix the build", "Done."]);
    assert_eq!(
        rescan, 0,
        "the database cursor leaves an unchanged session alone"
    );
}

#[tokio::test]
async fn codex_session_compressed_by_codex_is_still_imported() {
    use ruzstd::encoding::{compress_to_vec, CompressionLevel};
    let fx = Fixture::new().await;
    let dir = fx
        .home
        .join(".codex")
        .join("sessions")
        .join("2026")
        .join("10")
        .join("03");
    create_dir_all(&dir).unwrap();
    let rollout = format!(
        "{}\n{}\n",
        format_args!(
            r#"{{"timestamp":"2026-10-03T17:03:28.730Z","type":"session_meta","payload":{{"id":"01a1","cwd":"{}"}}}}"#,
            fx.repo()
        ),
        r#"{"timestamp":"2026-10-03T17:03:30.000Z","type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"Fix the retry test"}]}}"#,
    );
    write(
        dir.join("rollout-2026-10-03T22-33-28-01a1.jsonl.zst"),
        compress_to_vec(rollout.as_bytes(), CompressionLevel::Fastest),
    )
    .unwrap();

    let (chats, rescan) = fx.import("codex").await;
    assert_eq!(chats.len(), 1);
    assert_eq!(chats[0].session, "rollout-2026-10-03T22-33-28-01a1");
    assert!(chats[0].has_project);
    assert_eq!(chats[0].texts, ["Fix the retry test"]);
    assert_eq!(rescan, 0);
}

#[path = "support/memory_v2.rs"]
mod memory_v2;

use memory_v2::configure_persisted as run_migrations;
