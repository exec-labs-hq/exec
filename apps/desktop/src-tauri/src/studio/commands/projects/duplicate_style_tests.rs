//! Duplicating a saved canvas or video copies its `AGENTS.md` style notes without creating `CLAUDE.md`.
use std::fs;
use std::path::PathBuf;

use super::{choose_slug, copy_style_notes, saved_root_for};
use crate::studio::{authority, duplicate_stage::DuplicateStage, files};

struct Fixture {
    root: PathBuf,
    worktree: PathBuf,
    grant: authority::Grant,
}

impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("studio-dup-style-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let worktree = root.join("exec/worktrees/repo-1/thread");
        fs::create_dir_all(&worktree).unwrap();
        let grant = authority::Grant {
            read_only: false,
            thread_id: "thread".into(),
            actor: "person:test".into(),
            local_epoch: 1,
            account_epoch: 1,
            worktree: worktree.clone(),
            roots: vec![root.to_string_lossy().into_owned()],
        };
        Self {
            root,
            worktree,
            grant,
        }
    }

    fn saved_project(&self, collection: &str, slug: &str, style: Option<&str>) -> PathBuf {
        let dir = self.worktree.join(collection).join(slug);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("canvas.json"), b"{}").unwrap();
        if let Some(style) = style {
            fs::write(dir.join("AGENTS.md"), style).unwrap();
        }
        dir
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

#[test]
fn duplicating_saved_canvas_and_video_copies_style_notes_without_claude_md() {
    let fixture = Fixture::new();
    fixture.saved_project("canvases", "landing", Some("Calm palette, Swiss grid.\n"));
    fixture.saved_project("editor", "teaser", Some("Warm film grain, crisp cuts.\n"));
    fixture.saved_project("canvases", "plain", None);

    for (source_root, source_slug, title, expected_dir, expected_style) in [
        (
            files::Root::Saved,
            "landing",
            "Landing Copy",
            "canvases/landing-copy",
            Some("Calm palette, Swiss grid.\n"),
        ),
        (
            files::Root::EditorSaved,
            "teaser",
            "Teaser Copy",
            "editor/teaser-copy",
            Some("Warm film grain, crisp cuts.\n"),
        ),
        (
            files::Root::Saved,
            "plain",
            "Plain Copy",
            "canvases/plain-copy",
            None,
        ),
    ] {
        let saved_root = saved_root_for(source_root);
        let dest_slug = choose_slug(&fixture.grant, saved_root, title).unwrap();
        let stage = DuplicateStage::create_in(&fixture.grant, saved_root).unwrap();
        fs::write(stage.directory().join("canvas.json"), b"{}").unwrap();
        copy_style_notes(
            &fixture.grant,
            source_root,
            source_slug,
            stage.directory(),
            &|| Ok(()),
        )
        .unwrap();
        stage.publish(&dest_slug).unwrap();

        let published = fixture.worktree.join(expected_dir);
        assert!(published.join("canvas.json").is_file());
        assert!(!published.join("CLAUDE.md").exists());
        match expected_style {
            Some(style) => {
                assert_eq!(
                    fs::read_to_string(published.join("AGENTS.md")).unwrap(),
                    style
                );
            }
            None => {
                assert!(!published.join("AGENTS.md").exists());
            }
        }
    }
}
