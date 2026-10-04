//! Planning driver edge cases: line endings, broken files, and recovery.

use super::planning_driver_flow_tests::{doc, plan, ready};
use super::planning_driver_tests::Sandbox;

#[test]
fn edits_keep_crlf_line_endings() {
    let sandbox = Sandbox::new();
    ready(&sandbox, "planned");
    sandbox.write(
        "plan.md",
        &plan("planned", &["- [ ] C1 Add module"]).replace('\n', "\r\n"),
    );

    sandbox.ok(&["checklist", "plan", "add", "Second"]);
    sandbox.ok(&["set-status", "plan", "approved"]);
    let text = sandbox.read("plan.md");
    assert!(text.contains("status: approved\r\n") && text.contains("- [ ] C2 Second\r\n"));
    assert_eq!(text.matches('\n').count(), text.matches("\r\n").count());
}

#[test]
fn any_status_can_return_to_drafting_even_from_a_broken_body() {
    let sandbox = Sandbox::new();
    ready(&sandbox, "approved");
    let broken = sandbox.read("plan.md").replace("C1 Add", "C0 Add");
    sandbox.write("plan.md", &broken);
    sandbox.ok(&["set-status", "plan", "drafting"]);
    assert!(sandbox.read("plan.md").contains("status: drafting\n"));

    sandbox.write("plan.md", "no header at all\n");
    assert!(sandbox
        .err(&["set-status", "plan", "drafting"])
        .contains("by hand first"));
    assert_eq!(sandbox.read("plan.md"), "no header at all\n");
}

#[test]
fn an_invalid_file_cannot_move_to_any_status_but_drafting() {
    let sandbox = Sandbox::new();
    ready(&sandbox, "approved");
    let broken =
        doc("technical-prd", "planned", &["- [ ] C1 Add module"]).replace("C1 Add", "C0 Add");
    sandbox.write("technical-prd-01-x.md", &broken);

    let stderr = sandbox.err(&["set-status", "technical-prd-01-x", "building"]);
    assert!(stderr.contains("checklist_item"), "{stderr}");
    assert_eq!(sandbox.read("technical-prd-01-x.md"), broken);
}
