use std::fs;

use exec_domain::VerifiedPrincipal;

use crate::dispatch::RequestContext;

#[path = "filesystem/isolated_tests.rs"]
mod isolated;

#[path = "filesystem/personal_resources_tests.rs"]
mod personal_resources;

#[path = "filesystem/personal_resource_write_tests.rs"]
mod personal_resource_writes;

#[path = "filesystem/studio_tests.rs"]
mod studio;

#[path = "filesystem/library_preview_tests.rs"]
mod library_preview;

pub(in crate::dispatch) fn context(user: &str) -> RequestContext {
    RequestContext {
        principal: VerifiedPrincipal {
            user_id: user.to_string(),
            organization_id: None,
            organization_role: None,
        },
        subscriber_id: "test-subscriber".to_string(),
        control: None,
    }
}

/// Struct fields drop in declaration order, so the daemon releases its files
/// before the temporary directory is removed.
pub(in crate::dispatch) struct Seeded {
    pub(in crate::dispatch) daemon: crate::boot::Daemon,
    pub(in crate::dispatch) _guard: tempfile::TempDir,
}

pub(in crate::dispatch) fn seeded() -> Seeded {
    let guard = tempfile::tempdir().unwrap();
    let scratch = guard.path().canonicalize().unwrap();
    let worktree = scratch.join("worktree");
    fs::create_dir_all(worktree.join(".exec/reviews")).unwrap();
    fs::write(worktree.join("README.md"), "readme\n").unwrap();
    fs::write(worktree.join(".exec/reviews/r.md"), "report\n").unwrap();
    let daemon = crate::boot::boot(&scratch.join("data")).unwrap();
    daemon
        .services
        .store
        .lock_connection()
        .unwrap()
        .execute_batch(&format!(
            "INSERT INTO users(id,email,updated_at,last_seen_at)
               VALUES('user-1','a@example.test',1,1),('user-2','b@example.test',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
               VALUES('repo-1','user-1','Exec','local','{path}','main',1,1);
             INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
               VALUES('thread-1','repo-1','user-1','Chat',1,1,1,'main','{path}');",
            path = worktree.display()
        ))
        .unwrap();
    Seeded {
        daemon,
        _guard: guard,
    }
}

fn resolve(
    fixture: &Seeded,
    user: &str,
    thread: &str,
    relative: &str,
) -> Result<serde_json::Value, String> {
    super::dispatch(
        &fixture.daemon.services,
        &context(user),
        "resolve_workspace_file_link",
        serde_json::json!({ "thread_id": thread, "relative_path": relative }),
    )
    .map_err(|error| error.code.to_string())
}

#[test]
fn library_inventory_is_read_only_owned_and_rejects_renderer_paths() {
    let fixture = seeded();
    let services = &fixture.daemon.services;
    let request = serde_json::json!({"repository_id":"repo-1","thread_id":"thread-1"});
    let page = super::dispatch(
        services,
        &context("user-1"),
        "library_list_files",
        request.clone(),
    )
    .unwrap();
    assert_eq!(page["files"].as_array().unwrap().len(), 2);
    assert_eq!(page["truncated"], false);
    let envelope = serde_json::json!({ "id": 1, "result": page });
    let mut wire = Vec::new();
    crate::transport::frame::write_frame(&mut wire, &envelope).unwrap();
    let mut cursor = std::io::Cursor::new(wire);
    assert_eq!(
        crate::transport::frame::read_frame(&mut cursor)
            .unwrap()
            .as_ref(),
        Some(&envelope)
    );
    let worktree = fixture
        ._guard
        .path()
        .canonicalize()
        .unwrap()
        .join("worktree");
    let deep_dir = worktree.join("docs").join("a".repeat(120));
    fs::create_dir_all(&deep_dir).unwrap();
    for idx in 0..520 {
        fs::write(deep_dir.join(format!("note-{idx:04}.md")), "# Note\n").unwrap();
    }
    let capped = super::dispatch(
        services,
        &context("user-1"),
        "library_list_files",
        request.clone(),
    )
    .unwrap();
    assert_eq!(capped["files"].as_array().unwrap().len(), 500);
    assert_eq!(capped["truncated"], true);
    let capped_envelope = serde_json::json!({ "id": 2, "result": capped });
    let mut capped_wire = Vec::new();
    crate::transport::frame::write_frame(&mut capped_wire, &capped_envelope).unwrap();
    let mut capped_cursor = std::io::Cursor::new(capped_wire);
    assert_eq!(
        crate::transport::frame::read_frame(&mut capped_cursor)
            .unwrap()
            .as_ref(),
        Some(&capped_envelope)
    );
    assert!(super::dispatch(services, &context("user-2"), "library_list_files", request).is_err());
    assert!(super::dispatch(
        services,
        &context("user-1"),
        "library_list_files",
        serde_json::json!({"repository_id":"repo-1","path":"/tmp"})
    )
    .is_err());
}

/// Regression: this operation used to be a shell command that read a Store the
/// shell never owns, so every call failed before reaching the filesystem and a
/// review finding could not open its file.
#[test]
fn a_workspace_link_resolves_a_file_through_the_daemon() {
    let fixture = seeded();
    assert!(super::supports("resolve_workspace_file_link"));

    let entry = resolve(&fixture, "user-1", "thread-1", "README.md").unwrap();
    assert_eq!(entry["name"], "README.md");
    assert_eq!(entry["kind"], "file");
    let nested = resolve(&fixture, "user-1", "thread-1", ".exec/reviews/r.md").unwrap();
    assert_eq!(nested["name"], "r.md");
}

#[test]
fn a_missing_or_unsafe_link_resolves_to_nothing_and_foreign_threads_are_refused() {
    let fixture = seeded();
    for relative in ["missing.md", "../outside.md", "/etc/passwd", ".exec"] {
        assert_eq!(
            resolve(&fixture, "user-1", "thread-1", relative).unwrap(),
            serde_json::Value::Null,
            "{relative}"
        );
    }
    assert_eq!(
        resolve(&fixture, "user-2", "thread-1", "README.md").unwrap_err(),
        "workspace_unavailable"
    );
}

fn call(
    fixture: &Seeded,
    user: &str,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, String> {
    crate::dispatch::dispatch_unary(&fixture.daemon.services, &context(user), name, payload)
        .map_err(|error| error.code.to_string())
}

/// Regression: `open_document` and the open/reveal commands read a Store the
/// shell never owns. The daemon now authorizes the path for the shell.
#[test]
fn a_document_path_is_authorized_with_the_roots_it_is_rechecked_against() {
    let fixture = seeded();
    let root = fixture
        ._guard
        .path()
        .canonicalize()
        .unwrap()
        .join("worktree");
    let readme = root.join("README.md");
    let grant = call(
        &fixture,
        "user-1",
        "authorize_document_path",
        serde_json::json!({ "path": readme }),
    )
    .unwrap();
    assert_eq!(grant["path"], readme.to_string_lossy().as_ref());
    assert_eq!(grant["roots"], serde_json::json!([root.to_string_lossy()]));

    for path in [
        fixture
            ._guard
            .path()
            .join("data")
            .to_string_lossy()
            .into_owned(),
        "/etc/passwd".into(),
    ] {
        assert_eq!(
            call(
                &fixture,
                "user-1",
                "authorize_document_path",
                serde_json::json!({ "path": path })
            )
            .unwrap_err(),
            "io_failed"
        );
    }
    assert_eq!(
        call(
            &fixture,
            "user-2",
            "authorize_document_path",
            serde_json::json!({ "path": readme })
        )
        .unwrap_err(),
        "io_failed"
    );
}

#[test]
fn open_and_reveal_refuse_paths_the_user_does_not_own_before_any_native_effect() {
    let fixture = seeded();
    for name in ["reveal_path", "open_path_external"] {
        assert!(crate::dispatch::is_supported(name));
        assert_eq!(
            call(
                &fixture,
                "user-1",
                name,
                serde_json::json!({ "path": "/etc/passwd" })
            )
            .unwrap_err(),
            "io_failed",
            "{name}"
        );
    }
    assert!(crate::dispatch::is_supported("reveal_workspace_entry"));
    assert_eq!(
        call(
            &fixture,
            "user-2",
            "reveal_workspace_entry",
            serde_json::json!({ "thread_id": "thread-1", "path": "README.md" })
        )
        .unwrap_err(),
        "workspace_unavailable"
    );
}

#[test]
fn library_generated_images_are_owned_read_only_and_not_imported_media() {
    let fixture = seeded();
    let root = fixture
        ._guard
        .path()
        .canonicalize()
        .unwrap()
        .join("worktree");
    let canvas = root.join("canvases/demo");
    let hash = "a".repeat(40);
    fs::create_dir_all(canvas.join("media/aa")).unwrap();
    fs::write(canvas.join(format!("media/aa/{hash}.png")), b"image").unwrap();
    fs::write(
        canvas.join("canvas.json"),
        serde_json::to_vec(&serde_json::json!({
            "id":"cp_abc", "title":"Demo", "media":[
                {"hash":hash,"ext":"png","source":"generated"},
                {"hash":"b".repeat(40),"ext":"png","source":"imported"}
            ]
        }))
        .unwrap(),
    )
    .unwrap();
    let request = serde_json::json!({"repository_id":"repo-1","thread_id":"thread-1"});
    let page = super::dispatch(
        &fixture.daemon.services,
        &context("user-1"),
        "library_list_generations",
        request.clone(),
    )
    .unwrap();
    let images = page["generations"].as_array().unwrap();
    assert_eq!(images.len(), 1);
    assert_eq!(
        images[0]["path"],
        canvas
            .join(format!("media/aa/{hash}.png"))
            .to_string_lossy()
            .as_ref()
    );
    assert!(images[0]["updatedAt"].as_u64().unwrap() > 0);
    assert_eq!(page["unavailable"], false);
    assert!(super::dispatch(
        &fixture.daemon.services,
        &context("user-2"),
        "library_list_generations",
        request
    )
    .is_err());
    assert!(super::dispatch(
        &fixture.daemon.services,
        &context("user-1"),
        "library_list_generations",
        serde_json::json!({"repository_id":"repo-1","path":"/tmp"})
    )
    .is_err());
}
