//! A done header is insufficient evidence that the approved work is complete.
use super::*;

fn folder(checklist: &str) -> (tempfile::TempDir, std::path::PathBuf) {
    let root = tempfile::tempdir().unwrap();
    let directory = root.path().join("EXE-7-port-config");
    std::fs::create_dir(&directory).unwrap();
    std::fs::write(directory.join("plan.md"), format!(
        "---\nexec: plan/v1\nid: EXE-7\nkind: feature\nstatus: done\ntitle: Port\nsummary: Move it.\nupdated: 2026-10-02T14:02:00Z\n---\n\n> Approved by human.\n\n{checklist}"
    )).unwrap();
    (root, directory)
}

#[test]
fn a_done_header_cannot_hide_an_unchecked_item() {
    let (_root, directory) = folder(
        "## Checklist\n\n<!-- exec-checklist:v1 agent-managed -->\n- [x] C1 One\n- [ ] C2 Two\n",
    );
    let progress = read_progress(&directory).unwrap();
    assert_eq!((progress.done, progress.total), (1, 2));
    assert!(
        !progress.is_done(),
        "unchecked work must prevent achievement"
    );
}

#[test]
fn a_malformed_checklist_is_unknown_instead_of_empty() {
    for checklist in [
        "## Checklist\n\n- [x] C1 Missing marker\n",
        "## Checklist\n\n<!-- exec-checklist:v1 agent-managed -->\n- [x] C1 One\n- [x] C1 Duplicate\n",
        "## Checklist\n\n<!-- exec-checklist:v1 agent-managed -->\n- [x] C1 One\n## Checklist\n",
    ] {
        let (_root, directory) = folder(checklist);
        assert_eq!(read_progress(&directory), None, "{checklist}");
    }
}

#[test]
fn a_done_header_with_every_item_checked_remains_complete() {
    let (_root, directory) = folder(
        "## Checklist\n\n<!-- exec-checklist:v1 agent-managed -->\n- [x] C1 One\n- [x] C2 Two\n",
    );
    assert!(read_progress(&directory).unwrap().is_done());
}
