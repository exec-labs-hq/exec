//! Agent instructions at the daemon boundary: a project thread resolves to its worktree, saved Studio
//! scopes resolve inside their thread folder without CLAUDE.md, and bot threads without a scope are refused.
use super::super::personal_resources::{call, personal};
use super::super::{context, studio::native};
use serde_json::json;

static METRIC_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

struct ResetMetrics;

impl Drop for ResetMetrics {
    fn drop(&mut self) {
        exec_runtime_metrics::set_enabled(false);
        let _ = exec_runtime_metrics::drain();
    }
}

fn read_for(
    fixture: &super::super::Seeded,
    payload: serde_json::Value,
) -> Result<serde_json::Value, String> {
    call(
        fixture,
        &context("user-1"),
        "read_agent_instructions",
        payload,
    )
}

fn save_for(
    fixture: &super::super::Seeded,
    payload: serde_json::Value,
) -> Result<serde_json::Value, String> {
    call(
        fixture,
        &context("user-1"),
        "save_agent_instructions",
        payload,
    )
}

fn worktree_of(fixture: &super::super::Seeded, thread_id: &str) -> std::path::PathBuf {
    let raw: String = fixture
        .daemon
        .services
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT worktree_path FROM threads WHERE id=?1",
            [thread_id],
            |row| row.get(0),
        )
        .unwrap();
    std::path::PathBuf::from(raw)
}

#[test]
fn a_bot_thread_without_a_studio_scope_is_refused() {
    let fixture = native();
    let (thread, folder) = personal(&fixture);
    assert_eq!(
        read_for(&fixture, json!({"thread_id": thread})),
        Err("workspace_unavailable".into())
    );
    assert_eq!(
        save_for(
            &fixture,
            json!({"thread_id": thread, "content": "You triage my inbox.\n"})
        ),
        Err("workspace_unavailable".into())
    );
    assert!(!folder.join("AGENTS.md").exists());
    assert!(!folder.join("CLAUDE.md").exists());
}

#[test]
fn a_project_saves_into_its_worktree_and_keeps_the_managed_block() {
    let fixture = native();
    let worktree = worktree_of(&fixture, "thread-1");
    let absent = read_for(&fixture, json!({"thread_id": "thread-1"})).unwrap();
    assert_eq!(
        absent,
        json!({"content": "", "exists": false, "sha256": null})
    );

    let block = "<!-- BEGIN EXEC (managed) -->\nExec\n<!-- END EXEC (managed) -->";
    std::fs::write(worktree.join("AGENTS.md"), format!("Old.\n\n{block}\n")).unwrap();

    let read = read_for(&fixture, json!({"thread_id": "thread-1"})).unwrap();
    assert_eq!(read["content"], "Old.");
    assert_eq!(read["exists"], true);
    let sha = read["sha256"]
        .as_str()
        .expect("existing AGENTS.md reports sha256");
    assert_eq!(sha.len(), 64);
    assert!(sha.chars().all(|ch| ch.is_ascii_hexdigit()));

    let stale = "0000000000000000000000000000000000000000000000000000000000000000";
    assert_eq!(
        save_for(
            &fixture,
            json!({"thread_id": "thread-1", "content": "Stale.", "expected_sha256": stale})
        ),
        Err("conflict".into())
    );

    let saved = save_for(
        &fixture,
        json!({"thread_id": "thread-1", "content": "New.", "expected_sha256": sha}),
    )
    .unwrap();
    assert_eq!(saved["content"], "New.");
    assert_eq!(saved["exists"], true);
    assert!(saved["sha256"]
        .as_str()
        .is_some_and(|next| next.len() == 64 && next != sha));
    assert_eq!(
        std::fs::read_to_string(worktree.join("AGENTS.md")).unwrap(),
        format!("New.\n\n{block}\n")
    );
    assert_eq!(
        std::fs::read_to_string(worktree.join("CLAUDE.md")).unwrap(),
        "@AGENTS.md\n"
    );
}

#[test]
fn other_callers_unknown_threads_and_supplied_paths_are_refused() {
    let fixture = native();
    let (thread, folder) = personal(&fixture);
    let other = context("user-2");
    assert!(call(
        &fixture,
        &other,
        "save_agent_instructions",
        json!({"thread_id": "thread-1", "content": "x"})
    )
    .is_err());
    assert!(save_for(&fixture, json!({"thread_id": "missing", "content": "x"})).is_err());
    assert_eq!(
        save_for(
            &fixture,
            json!({"thread_id": thread, "content": "x", "path": folder})
        ),
        Err("invalid_request".into())
    );
    assert!(!folder.join("AGENTS.md").exists());
}

#[test]
fn a_saved_canvas_keeps_its_own_style_and_an_unsaved_one_is_refused() {
    let fixture = native();
    let (thread, folder) = personal(&fixture);
    let canvas = folder.join("canvases/landing");
    std::fs::create_dir_all(&canvas).unwrap();
    std::fs::write(canvas.join("canvas.json"), "{}").unwrap();
    let scope = json!({"surface": "canvas", "slug": "landing"});

    let saved = save_for(
        &fixture,
        json!({"thread_id": thread, "scope": scope, "content": "Calm, lots of white space."}),
    )
    .unwrap();
    assert_eq!(saved["content"], "Calm, lots of white space.");
    assert!(canvas.join("AGENTS.md").exists());
    assert!(!canvas.join("CLAUDE.md").exists());
    assert!(!folder.join("AGENTS.md").exists());
    assert!(!folder.join("CLAUDE.md").exists());
    let read = read_for(&fixture, json!({"thread_id": thread, "scope": scope})).unwrap();
    assert_eq!(read["content"], "Calm, lots of white space.");

    let too_long = save_for(
        &fixture,
        json!({"thread_id": thread, "scope": scope, "content": "x".repeat(8_001)}),
    )
    .unwrap_err();
    assert_eq!(too_long, "instructions_too_large");

    for bad_scope in [
        json!({"surface": "canvas", "slug": "draft-only"}),
        json!({"surface": "editor", "slug": "landing"}),
        json!({"surface": "canvas", "slug": "../landing"}),
    ] {
        let refused = save_for(
            &fixture,
            json!({"thread_id": thread, "scope": bad_scope, "content": "x"}),
        )
        .unwrap_err();
        assert_eq!(refused, "style_unavailable");
    }
}

#[test]
fn ssh_allows_project_instructions_and_refuses_studio_scope() {
    let mut fixture = native();
    fixture.daemon.services.headless_runner = true;
    let canvas = worktree_of(&fixture, "thread-1").join("canvases/landing");
    std::fs::create_dir_all(&canvas).unwrap();
    std::fs::write(canvas.join("canvas.json"), "{}").unwrap();
    let scope = json!({"surface": "canvas", "slug": "landing"});

    assert_eq!(
        read_for(&fixture, json!({"thread_id": "thread-1", "scope": scope})),
        Err("local_only".into())
    );
    assert_eq!(
        save_for(
            &fixture,
            json!({"thread_id": "thread-1", "scope": scope, "content": "Calm."})
        ),
        Err("local_only".into())
    );

    save_for(
        &fixture,
        json!({"thread_id": "thread-1", "content": "Remote project rule."}),
    )
    .unwrap();
    let read = read_for(&fixture, json!({"thread_id": "thread-1"})).unwrap();
    assert_eq!(read["content"], "Remote project rule.");
}

#[test]
fn every_finished_save_is_counted_by_what_it_belongs_to_and_how_it_ended() {
    let _guard = METRIC_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _reset = ResetMetrics;
    exec_runtime_metrics::set_enabled(true);
    let _ = exec_runtime_metrics::drain();
    let fixture = native();
    let (bot_thread, folder) = personal(&fixture);
    let canvas = folder.join("canvases/landing");
    std::fs::create_dir_all(&canvas).unwrap();
    std::fs::write(canvas.join("canvas.json"), "{}").unwrap();

    let expect_counted = |target: &str, outcome: &str| {
        let batch = exec_runtime_metrics::drain().expect("metric sample recorded");
        assert!(
            batch.samples.iter().any(|sample| {
                sample.name == exec_runtime_metrics::INSTRUCTIONS_SAVES_TOTAL
                    && sample.labels.get("target").map(String::as_str) == Some(target)
                    && sample.labels.get("outcome").map(String::as_str) == Some(outcome)
            }),
            "expected ({target}, {outcome}) in {:?}",
            batch.samples
        );
    };

    save_for(
        &fixture,
        json!({"thread_id": "thread-1", "content": "Be brief."}),
    )
    .unwrap();
    expect_counted("project", "saved");

    save_for(
        &fixture,
        json!({"thread_id": "thread-1", "content": "<!-- BEGIN EXEC (managed) -->"}),
    )
    .unwrap_err();
    expect_counted("project", "refused");

    save_for(&fixture, json!({"thread_id": bot_thread, "scope": {"surface": "canvas", "slug": "landing"}, "content": "Calm."})).unwrap();
    expect_counted("canvas", "saved");

    assert_eq!(
        save_for(
            &fixture,
            json!({"thread_id": bot_thread, "scope": {"surface": "canvas", "slug": "draft-only"}, "content": "x"})
        ),
        Err("style_unavailable".into())
    );
    expect_counted("canvas", "refused");

    assert_eq!(
        save_for(&fixture, json!({"thread_id": bot_thread, "content": "x"})),
        Err("workspace_unavailable".into())
    );
    expect_counted("project", "refused");
}
