use super::*;
use std::fs;

fn canvas(root: &Path, source: &str) -> std::path::PathBuf {
    let path = root.join("canvases/demo");
    let hash = "a".repeat(40);
    fs::create_dir_all(path.join("media/aa")).unwrap();
    fs::write(path.join(format!("media/aa/{hash}.png")), b"image").unwrap();
    fs::write(
        path.join("canvas.json"),
        serde_json::to_vec(&serde_json::json!({
            "id":"cp_abc", "title":"Demo", "media":[{"hash":hash,"ext":"png","source":source}]
        }))
        .unwrap(),
    )
    .unwrap();
    path
}

#[test]
fn generation_catalog_lists_saved_and_derived_drafts_without_imported_media() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp
        .path()
        .canonicalize()
        .unwrap()
        .join("exec/worktrees/repo/thread");
    let saved = canvas(&root, "generated");
    let drafts = crate::paths::drafts_path_for_worktree(&root).unwrap();
    canvas(&drafts, "generated");
    let page = list_library_generations(&root, Some("thread"));
    assert_eq!(page.generations.len(), 2);
    assert!(page.generations.iter().any(|item| item.draft));
    assert!(page.generations.iter().any(|item| !item.draft));
    assert!(page
        .generations
        .iter()
        .all(|item| item.thread_id.as_deref() == Some("thread")));
    assert!(!page.unavailable);
    fs::remove_file(saved.join("canvas.json")).unwrap();
    canvas(&root, "imported");
    assert_eq!(
        list_library_generations(&root, Some("thread"))
            .generations
            .len(),
        1
    );
}

#[cfg(unix)]
#[test]
fn generation_catalog_refuses_symlinked_files_and_private_draft_roots() {
    let temp = tempfile::tempdir().unwrap();
    let base = temp.path().canonicalize().unwrap();
    let root = base.join("exec/worktrees/repo/thread");
    let saved = canvas(&root, "generated");
    let image = saved.join(format!("media/aa/{}.png", "a".repeat(40)));
    fs::remove_file(&image).unwrap();
    fs::write(base.join("secret.png"), b"secret").unwrap();
    std::os::unix::fs::symlink(base.join("secret.png"), image).unwrap();
    let drafts = crate::paths::drafts_path_for_worktree(&root).unwrap();
    fs::create_dir_all(drafts.parent().unwrap()).unwrap();
    std::os::unix::fs::symlink(&root, &drafts).unwrap();
    let page = list_library_generations(&root, Some("thread"));
    assert!(page.generations.is_empty());
    assert!(page.unavailable);
}

#[test]
fn generation_catalog_accepts_studio_manifest_size_and_refuses_oversized_files() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    let saved = canvas(&root, "generated");
    let manifest = saved.join("canvas.json");
    let bytes = fs::read(&manifest).unwrap();
    let mut padded = bytes;
    padded.resize(MAX_MANIFEST_BYTES as usize, b' ');
    fs::write(&manifest, &padded).unwrap();
    assert_eq!(list_library_generations(&root, None).generations.len(), 1);
    padded.push(b' ');
    fs::write(&manifest, padded).unwrap();
    let page = list_library_generations(&root, None);
    assert!(page.generations.is_empty());
    assert!(page.unavailable);
}

#[test]
fn generation_catalog_includes_generated_video_and_audio_but_not_imports() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    let saved = canvas(&root, "generated");
    let mut media = Vec::new();
    for (index, ext) in ["mp4", "m4v", "mov", "mp3", "wav", "aac", "m4a", "aiff"]
        .iter()
        .enumerate()
    {
        let hash = format!("{index:040x}");
        fs::create_dir_all(saved.join(format!("media/{}", &hash[..2]))).unwrap();
        fs::write(
            saved.join(format!("media/{}/{hash}.{ext}", &hash[..2])),
            b"media",
        )
        .unwrap();
        media.push(serde_json::json!({"hash":hash,"ext":ext,"source":"generated"}));
    }
    media.push(serde_json::json!({"hash":"f".repeat(40),"ext":"mp4","source":"imported"}));
    fs::write(
        saved.join("canvas.json"),
        serde_json::to_vec(&serde_json::json!({
            "id":"cp_abc", "media":media
        }))
        .unwrap(),
    )
    .unwrap();
    let page = list_library_generations(&root, None);
    assert_eq!(page.generations.len(), 8);
    assert!(!page.unavailable);
}

#[test]
fn generation_catalog_names_each_file_by_its_canvas_and_length() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    let saved = canvas(&root, "generated");
    let hash = "b".repeat(40);
    fs::create_dir_all(saved.join("media/bb")).unwrap();
    fs::write(saved.join(format!("media/bb/{hash}.mp3")), b"audio").unwrap();
    let mut manifest: serde_json::Value =
        serde_json::from_slice(&fs::read(saved.join("canvas.json")).unwrap()).unwrap();
    manifest["media"].as_array_mut().unwrap().push(
        serde_json::json!({"hash":hash,"ext":"mp3","source":"generated","durationMs":42_000}),
    );
    fs::write(
        saved.join("canvas.json"),
        serde_json::to_vec(&manifest).unwrap(),
    )
    .unwrap();
    let page = list_library_generations(&root, None);
    let by_name = |name: &str| {
        page.generations
            .iter()
            .find(|g| g.name.ends_with(name))
            .unwrap()
    };
    assert_eq!(by_name(".mp3").canvas_title.as_deref(), Some("Demo"));
    assert_eq!(by_name(".mp3").duration_ms, Some(42_000));
    assert_eq!(by_name(".png").duration_ms, None);
}

#[test]
fn generation_catalog_scans_saved_and_draft_editor_projects() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp
        .path()
        .canonicalize()
        .unwrap()
        .join("exec/worktrees/repo/thread");
    let write_editor = |base: &Path, id: &str, byte: u8| {
        let path = base.join("editor/launch-video");
        let hash = format!("{byte:02x}").repeat(20);
        fs::create_dir_all(path.join(format!("media/{}", &hash[..2]))).unwrap();
        fs::write(
            path.join(format!("media/{}/{hash}.mp3", &hash[..2])),
            b"audio",
        )
        .unwrap();
        fs::write(
            path.join("canvas.json"),
            serde_json::to_vec(&serde_json::json!({
                "id": id,
                "title": "Launch Video",
                "media": [{"hash": hash, "ext": "mp3", "source": "generated", "durationMs": 15_000}],
                "timeline": {"tracks": [], "clips": []}
            }))
            .unwrap(),
        )
        .unwrap();
    };
    write_editor(&root, "cp_ed_saved", 0x11);
    let drafts = crate::paths::drafts_path_for_worktree(&root).unwrap();
    write_editor(&drafts, "cp_ed_draft", 0x22);

    let page = list_library_generations(&root, Some("thread"));
    assert_eq!(page.generations.len(), 2);
    assert!(page
        .generations
        .iter()
        .any(|g| !g.draft && g.canvas_id == "cp_ed_saved"));
    assert!(page
        .generations
        .iter()
        .any(|g| g.draft && g.canvas_id == "cp_ed_draft"));
    assert!(page
        .generations
        .iter()
        .all(|g| g.duration_ms == Some(15_000)));
    assert!(!page.unavailable);
}
