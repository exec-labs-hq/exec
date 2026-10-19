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
    for (index, ext) in ["mp4", "webm", "mov", "mp3", "wav", "ogg", "m4a", "flac"]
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
