//! Unsaved canvases (contracts 11.11) against disposable grant roots.
use super::*;
use std::fs;

struct Fixture {
    /// The disposable home: holds `exec/worktrees/repo-1/thread` and `exec/drafts/repo-1/thread`.
    root: PathBuf,
    worktree: PathBuf,
    grant: Grant,
}
impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("studio-drafts-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let worktree = root.join("exec/worktrees/repo-1/thread");
        fs::create_dir_all(&worktree).unwrap();
        let grant = Grant {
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

    /// A valid manifest in `folder`, as the host writes it.
    fn manifest(folder: &Path, id: &str, title: &str) {
        let manifest = serde_json::json!({
            "schema": 1, "id": id, "title": title, "createdAt": "2026-10-11T00:00:00Z",
            "engine": "exec-studio@1", "root": "root",
            "pages": [{"id": "page", "name": "Page 1", "file": "pages/001-page-1.jsonl"}],
            "media": [],
        });
        fs::write(folder.join("canvas.json"), manifest.to_string()).unwrap();
    }

    fn draft(&self, title: &str, id: &str) -> String {
        let (folder, slug) = create_folder(&self.grant, Root::Drafts, title).unwrap();
        Self::manifest(&folder, id, title);
        fs::write(folder.join("marker.txt"), b"kept").unwrap();
        slug
    }

    fn saved(&self, slug: &str, id: &str) {
        let folder = self.worktree.join("canvases").join(slug);
        fs::create_dir_all(&folder).unwrap();
        Self::manifest(&folder, id, "Saved");
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

const ID: &str = "cp_aaaa-1111";
const OTHER: &str = "cp_bbbb-2222";

#[test]
fn a_new_draft_lives_outside_the_worktree_and_leaves_its_canvases_folder_untouched() {
    let fixture = Fixture::new();
    let slug = fixture.draft("Landing page", ID);
    assert_eq!(slug, "landing-page");
    assert!(fixture
        .root
        .join("exec/drafts/repo-1/thread/canvases/landing-page/canvas.json")
        .is_file());
    assert!(!fixture.worktree.join("canvases").exists());
}

#[test]
fn a_slug_is_only_ever_resolved_inside_the_root_it_was_opened_from() {
    let fixture = Fixture::new();
    let draft = fixture.draft("Only draft", ID);
    fixture.saved("only-saved", OTHER);
    assert!(project(&fixture.grant, Root::Saved, &draft).is_err());
    assert!(project(&fixture.grant, Root::Drafts, "only-saved").is_err());
    assert!(project(&fixture.grant, Root::Drafts, &draft).is_ok());
    assert!(project(&fixture.grant, Root::Saved, "only-saved").is_ok());
}

#[test]
fn publishing_moves_the_whole_draft_into_canvases_under_a_name_from_its_title() {
    let fixture = Fixture::new();
    let draft = fixture.draft("Landing page", ID);
    let slug = publish_draft(&fixture.grant, &draft, ID).unwrap();
    assert_eq!(slug, "landing-page");
    let saved = fixture.worktree.join("canvases/landing-page");
    assert_eq!(manifest::read(&saved).unwrap().id, ID);
    assert_eq!(fs::read(saved.join("marker.txt")).unwrap(), b"kept");
    assert!(!fixture
        .root
        .join("exec/drafts/repo-1/thread/canvases/landing-page")
        .exists());
}

#[test]
fn publishing_never_replaces_a_saved_canvas_and_takes_the_next_free_name() {
    let fixture = Fixture::new();
    fixture.saved("landing-page", OTHER);
    let draft = fixture.draft("Landing page", ID);
    let slug = publish_draft(&fixture.grant, &draft, ID).unwrap();
    assert_eq!(slug, "landing-page-2");
    assert_eq!(
        manifest::read(&fixture.worktree.join("canvases/landing-page"))
            .unwrap()
            .id,
        OTHER
    );
    assert_eq!(
        manifest::read(&fixture.worktree.join("canvases/landing-page-2"))
            .unwrap()
            .id,
        ID
    );
}

#[test]
fn publishing_the_wrong_canvas_id_or_a_forged_slug_moves_nothing() {
    let fixture = Fixture::new();
    let draft = fixture.draft("Landing page", ID);
    assert!(publish_draft(&fixture.grant, &draft, OTHER).is_err());
    for forged in ["../design", "..", "nested/x", "Landing"] {
        assert!(
            publish_draft(&fixture.grant, forged, ID).is_err(),
            "{forged}"
        );
    }
    assert!(project(&fixture.grant, Root::Drafts, &draft).is_ok());
    assert!(!fixture.worktree.join("canvases").exists());
}

#[test]
fn discarding_removes_only_the_named_draft() {
    let fixture = Fixture::new();
    let keep = fixture.draft("Keep me", OTHER);
    let drop = fixture.draft("Drop me", ID);
    fixture.saved("saved", "cp_cccc-3333");
    discard_draft(&fixture.grant, &drop, OTHER).unwrap();
    assert!(project(&fixture.grant, Root::Drafts, &drop).is_ok());
    discard_draft(&fixture.grant, &drop, ID).unwrap();
    assert!(project(&fixture.grant, Root::Drafts, &drop).is_err());
    assert!(project(&fixture.grant, Root::Drafts, &keep).is_ok());
    assert!(fixture
        .worktree
        .join("canvases/saved/canvas.json")
        .is_file());
}

#[test]
fn discarding_a_draft_that_is_gone_or_replaced_succeeds_without_touching_what_is_there() {
    let fixture = Fixture::new();
    let replacement = fixture.draft("Replacement", OTHER);
    // The folder this tab named now holds a different canvas: that canvas is not ours to remove.
    discard_draft(&fixture.grant, &replacement, ID).unwrap();
    assert_eq!(
        manifest::read(
            &fixture
                .root
                .join("exec/drafts/repo-1/thread/canvases")
                .join(&replacement)
        )
        .unwrap()
        .id,
        OTHER
    );
    // Nothing left to remove, whether the folder or the whole drafts root is gone.
    discard_draft(&fixture.grant, "never-created", ID).unwrap();
    discard_draft(&Fixture::new().grant, "untitled-canvas", ID).unwrap();
}

#[test]
fn discarding_still_refuses_a_forged_slug_or_an_unreadable_manifest() {
    let fixture = Fixture::new();
    let draft = fixture.draft("Broken", ID);
    for forged in ["../design", "..", "nested/x", "Landing"] {
        assert!(
            discard_draft(&fixture.grant, forged, ID).is_err(),
            "{forged}"
        );
    }
    let manifest = fixture
        .root
        .join("exec/drafts/repo-1/thread/canvases")
        .join(&draft)
        .join("canvas.json");
    fs::write(&manifest, b"{ not json").unwrap();
    assert!(discard_draft(&fixture.grant, &draft, ID).is_err());
    assert!(manifest.is_file());
}

#[test]
fn publishing_carries_the_draft_wiring_and_replaces_a_stale_saved_one() {
    let fixture = Fixture::new();
    let draft = fixture.draft("Landing page", ID);
    let draft_wiring = wiring(&fixture.grant, Root::Drafts, &draft).unwrap();
    fs::write(draft_wiring.join("generations.jsonl"), b"records").unwrap();
    let stale = wiring(&fixture.grant, Root::Saved, "landing-page").unwrap();
    fs::write(stale.join("generations.jsonl"), b"stale").unwrap();
    fs::write(stale.join("leftover"), b"stale").unwrap();
    let slug = publish_draft(&fixture.grant, &draft, ID).unwrap();
    let saved = fixture.worktree.join(".exec/design").join(&slug);
    assert_eq!(
        fs::read(saved.join("generations.jsonl")).unwrap(),
        b"records"
    );
    assert!(!saved.join("leftover").exists());
    assert!(!draft_wiring.exists());
}

#[test]
fn publishing_a_draft_without_wiring_still_saves_it() {
    let fixture = Fixture::new();
    let draft = fixture.draft("Landing page", ID);
    let slug = publish_draft(&fixture.grant, &draft, ID).unwrap();
    assert_eq!(
        manifest::read(&fixture.worktree.join("canvases").join(slug))
            .unwrap()
            .id,
        ID
    );
}

#[test]
fn discarding_a_draft_removes_its_wiring() {
    let fixture = Fixture::new();
    let draft = fixture.draft("Drop me", ID);
    let draft_wiring = wiring(&fixture.grant, Root::Drafts, &draft).unwrap();
    fs::write(draft_wiring.join("generations.jsonl"), b"records").unwrap();
    discard_draft(&fixture.grant, &draft, ID).unwrap();
    assert!(!draft_wiring.exists());
}

#[path = "drafts_isolation_tests.rs"]
mod drafts_isolation_tests;
#[path = "editor_tests.rs"]
mod editor_tests;
