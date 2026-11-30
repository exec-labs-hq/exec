//! Fail-before-fix tests for bounded Studio open styles and filesystem safety.
use std::fs;
use std::path::PathBuf;

use super::*;

struct Fixture {
    root: PathBuf,
    grant: Grant,
}

impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("studio-open-style-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let grant = Grant {
            read_only: false,
            thread_id: "thread".into(),
            actor: "person:test".into(),
            local_epoch: 1,
            account_epoch: 1,
            worktree: root.clone(),
            roots: vec![root.to_string_lossy().into_owned()],
        };
        Self { root, grant }
    }

    fn project_dir(&self, collection: &str, slug: &str) -> PathBuf {
        let dir = self.root.join(collection).join(slug);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("canvas.json"), b"{}").unwrap();
        dir
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

#[test]
fn bounded_respects_max_style_bytes_hides_agents_md_and_never_splits_crlf() {
    assert_eq!(super::bounded("Calm.".into(), "canvases/a"), "Calm.");

    let utf8_cut = super::bounded("\u{e9}".repeat(MAX_STYLE_BYTES), "canvases/a");
    assert!(utf8_cut.len() <= MAX_STYLE_BYTES);
    assert!(!utf8_cut.contains("AGENTS.md"));

    let slug = "a".repeat(64);
    let folder = format!("canvases/{slug}");
    let cut = super::bounded("x".repeat(MAX_STYLE_BYTES + 500), &folder);
    assert!(cut.len() <= MAX_STYLE_BYTES);
    assert!(!cut.contains("AGENTS.md"));

    let kept = cut.bytes().take_while(|&b| b == b'x').count();
    assert!(kept > 0 && kept <= MAX_STYLE_BYTES);

    let straddling = format!(
        "{}\r\n{}",
        "x".repeat(kept - 1),
        "y".repeat(MAX_STYLE_BYTES)
    );
    let crlf_cut = super::bounded(straddling, &folder);
    assert!(crlf_cut.len() <= MAX_STYLE_BYTES);
    assert!(!crlf_cut.contains("AGENTS.md"));
    assert!(!crlf_cut.split('\n').next().unwrap().ends_with('\r'));
    assert!(!crlf_cut.contains('\r'));
}

#[test]
fn read_loads_saved_canvas_and_video_styles_refuses_symlinks_and_bounds_oversized_files() {
    let fixture = Fixture::new();

    let canvas = fixture.project_dir("canvases", "landing");
    fs::write(canvas.join("AGENTS.md"), "Calm, generous margins.\n").unwrap();
    assert_eq!(
        super::read(&fixture.grant, Root::Saved, "landing").as_deref(),
        Some("Calm, generous margins.")
    );

    let video = fixture.project_dir("editor", "teaser");
    fs::write(video.join("AGENTS.md"), "Brisk cuts, warm grain.\n").unwrap();
    assert_eq!(
        super::read(&fixture.grant, Root::EditorSaved, "teaser").as_deref(),
        Some("Brisk cuts, warm grain.")
    );

    #[cfg(unix)]
    {
        let linked = fixture.project_dir("canvases", "linked");
        let outside = fixture.root.join("outside-style.md");
        fs::write(&outside, "Secret.\n").unwrap();
        std::os::unix::fs::symlink(&outside, linked.join("AGENTS.md")).unwrap();
        assert_eq!(super::read(&fixture.grant, Root::Saved, "linked"), None);
    }

    let huge = fixture.project_dir("canvases", "huge");
    fs::write(huge.join("AGENTS.md"), "a".repeat(150_000)).unwrap();
    let cut = super::read(&fixture.grant, Root::Saved, "huge")
        .expect("hand-edited oversized style is bounded on open");
    assert!(cut.len() <= MAX_STYLE_BYTES);
    assert!(!cut.contains("AGENTS.md"));
    assert!(cut.starts_with("aaaa"));
}
