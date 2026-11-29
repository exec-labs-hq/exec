use super::*;

#[test]
fn studio_metadata_reads_and_lists_only_bounded_documents() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    let workspace = root.join("worktree");
    let docs = workspace.join(".exec/studio");
    std::fs::create_dir_all(&docs).unwrap();
    let scope = CallerScope {
        user_id: "fixture-user".into(),
        project_id: "fixture-project".into(),
        thread_id: "fixture-thread".into(),
        conversation_id: None,
        run_id: None,
        worktree: workspace,
    };
    let store = Arc::new(Store::open_in_memory().unwrap());
    let canvas = CanvasEditorManager::new(
        &root.join("private-studio"),
        store,
        Arc::new(exec_domain::event_sink::NullEventSink),
    );
    let normal = json!({"id":"cp_a", "title":"Ordinary Canvas", "kind":"canvas"});
    std::fs::write(docs.join("cp_a.json"), serde_json::to_vec(&normal).unwrap()).unwrap();
    let large = json!({"id":"cp_b", "title":"Another Canvas", "kind":"canvas",
        "description":"x".repeat(5 * 1024 * 1024)});
    std::fs::write(docs.join("cp_b.json"), serde_json::to_vec(&large).unwrap()).unwrap();

    assert_eq!(canvas.load_doc(&scope, "cp_a").unwrap(), normal);
    assert!(canvas.load_doc(&scope, "cp_b").is_err());
    let listed = canvas.list_for_scope(&scope);
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0]["canvas"], "cp_a");
}

#[test]
fn bounded_studio_writes_keep_the_previous_document_when_serialization_exceeds_the_limit() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    let relative = studio_fs::doc_relative("cp_abc").unwrap();
    let initial = json!({"id":"cp_abc","title":"Initial"});
    studio_fs::write_document(&root, &relative, &initial).unwrap();
    let oversized = json!({"id":"cp_abc","title":"x".repeat(5 * 1024 * 1024)});
    assert!(studio_fs::write_document(&root, &relative, &oversized).is_err());
    assert_eq!(studio_fs::read_document(&root, "cp_abc").unwrap(), initial);
}

#[test]
fn native_ffmpeg_publishes_a_real_mp4_at_the_scoped_fallback_destination() {
    let Ok(_) = crate::linux_media::resolve_bin("EXEC_FFMPEG_BIN", &["ffmpeg"]) else {
        return;
    };
    let Ok(_) = crate::linux_media::resolve_bin("EXEC_FFPROBE_BIN", &["ffprobe"]) else {
        return;
    };
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    let scope = CallerScope {
        user_id: "fixture-user".into(),
        project_id: "fixture-project".into(),
        thread_id: "fixture-thread".into(),
        conversation_id: None,
        run_id: None,
        worktree: root.clone(),
    };
    let canvas = CanvasEditorManager::new(
        &root.join("private-studio"),
        Arc::new(Store::open_in_memory().unwrap()),
        Arc::new(exec_domain::event_sink::NullEventSink),
    );
    canvas
        .save_doc(
            &scope,
            "cp_abc",
            &json!({"id":"cp_abc","kind":"video","timeline":{}}),
        )
        .unwrap();
    let args = json!({"canvas":"cp_abc"});
    let reply = canvas
        .execute_video_tool(&scope, "video_render_start", args.as_object().unwrap())
        .unwrap()
        .value;
    assert_eq!(reply["state"], "done", "{reply}");
    let path = Path::new(reply["output"]["file"].as_str().unwrap());
    assert_eq!(path.parent(), Some(root.join(".exec/studio").as_path()));
    let probe = crate::linux_media::ffprobe::probe_file(path).unwrap();
    assert_eq!(probe["width"], 1280);
    assert_eq!(probe["height"], 720);
}
