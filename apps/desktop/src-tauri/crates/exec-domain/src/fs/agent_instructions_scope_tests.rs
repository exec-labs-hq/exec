use super::*;

fn saved(base: &Path, collection: &str, slug: &str) -> PathBuf {
    let folder = base.join(collection).join(slug);
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join(CANVAS_MANIFEST), "{}").unwrap();
    folder
}

#[test]
fn a_saved_canvas_and_video_resolve_to_their_own_folders() {
    let temp = tempfile::tempdir().unwrap();
    let canvas = saved(temp.path(), "canvases", "landing");
    let video = saved(temp.path(), "editor", "launch");
    assert_eq!(
        studio_folder(temp.path(), StudioSurface::Canvas, "landing").unwrap(),
        canvas
    );
    assert_eq!(
        studio_folder(temp.path(), StudioSurface::Editor, "launch").unwrap(),
        video
    );
}

#[test]
fn a_surface_never_reaches_the_other_collection() {
    let temp = tempfile::tempdir().unwrap();
    saved(temp.path(), "canvases", "landing");
    assert!(studio_folder(temp.path(), StudioSurface::Editor, "landing").is_err());
}

#[test]
fn unsaved_traversing_and_malformed_names_are_refused() {
    let temp = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(temp.path().join("canvases/bare")).unwrap();
    saved(temp.path(), "canvases", "landing");
    for slug in ["missing", "bare", "", "..", "../landing", "a/b", "Landing"] {
        let error = studio_folder(temp.path(), StudioSurface::Canvas, slug).unwrap_err();
        assert_eq!(error.code, "style_unavailable", "{slug}");
    }
}

#[cfg(unix)]
#[test]
fn a_linked_folder_or_collection_is_never_followed() {
    let temp = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    saved(outside.path(), "canvases", "landing");
    std::os::unix::fs::symlink(
        outside.path().join("canvases"),
        temp.path().join("canvases"),
    )
    .unwrap();
    assert!(studio_folder(temp.path(), StudioSurface::Canvas, "landing").is_err());
    let base = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(base.path().join("editor")).unwrap();
    std::os::unix::fs::symlink(
        outside.path().join("canvases/landing"),
        base.path().join("editor/launch"),
    )
    .unwrap();
    assert!(studio_folder(base.path(), StudioSurface::Editor, "launch").is_err());
}

#[cfg(unix)]
#[test]
fn pinned_studio_folder_stays_on_original_inode_after_symlink_swap() {
    use crate::fs::{
        read_agent_instructions_in, save_agent_instructions_in, SaveInstructionsOptions,
    };

    let temp = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    std::fs::write(outside.path().join("AGENTS.md"), "Outside secret.\n").unwrap();
    saved(temp.path(), "canvases", "landing");

    let pinned = studio_folder_pinned(temp.path(), StudioSurface::Canvas, "landing").unwrap();
    let moved = temp.path().join("canvases/landing_moved");
    std::fs::rename(temp.path().join("canvases/landing"), &moved).unwrap();
    std::os::unix::fs::symlink(outside.path(), temp.path().join("canvases/landing")).unwrap();

    let saved_style = save_agent_instructions_in(
        &pinned,
        "Pinned canvas style.",
        SaveInstructionsOptions {
            expected_sha256: None,
            check_expected_sha256: true,
            write_claude_import: false,
            max_bytes: MAX_STYLE_BYTES,
        },
        &|| Ok(()),
    )
    .unwrap();
    assert_eq!(saved_style.content, "Pinned canvas style.");
    assert_eq!(
        read_agent_instructions_in(&pinned).unwrap().content,
        "Pinned canvas style."
    );
    assert_eq!(
        std::fs::read_to_string(moved.join("AGENTS.md")).unwrap(),
        "Pinned canvas style.\n"
    );
    assert!(!moved.join("CLAUDE.md").exists());
    assert_eq!(
        std::fs::read_to_string(outside.path().join("AGENTS.md")).unwrap(),
        "Outside secret.\n"
    );
    assert!(!outside.path().join("CLAUDE.md").exists());
}
