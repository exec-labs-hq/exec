//! Planning driver edge cases: line endings, broken files, lifecycle gates, and fences.

use super::planning_driver_flow_tests::{doc, plan, ready};
use super::planning_driver_tests::Sandbox;

fn decision_doc(status: &str) -> String {
    format!(
        "---\nexec: doc/v1\nid: EXE-42\nkind: decision\nstatus: {status}\ntitle: Port choice\n\
         summary: Keep one shared port module\nupdated: 2026-10-02T14:02:00Z\n---\n\n\
         # Decision: Shared port module\n\n## Context\n\nTwo servers drift when configured separately.\n\n\
         ## Decision\n\nRead a single module from both servers so ports never diverge.\n\n\
         ## Consequences\n\n- Startup configuration lives in one tested file.\n"
    )
}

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

#[test]
fn unapproved_plan_cannot_jump_to_done_or_forge_approval_note() {
    let sandbox = Sandbox::new();
    sandbox.write("request.md", "Add one port.\n");
    for status in ["drafting", "planned"] {
        sandbox.write("plan.md", &plan(status, &["- [x] C1 Add module"]));
        let stderr = sandbox.err(&["set-status", "plan", "done"]);
        assert!(
            stderr.contains("cannot set done: plan.md is not approved"),
            "{status}: {stderr}"
        );
        let text = sandbox.read("plan.md");
        assert!(text.contains(&format!("status: {status}\n")), "{text}");
        assert!(
            text.contains("> Human approval required. Not approved yet."),
            "{text}"
        );
        assert!(!text.contains("> Approved by human."), "{text}");
    }

    sandbox.write(
        "technical-prd-01-x.md",
        &doc("technical-prd", "planned", &["- [x] C1 Add module"]),
    );
    let child_err = sandbox.err(&["set-status", "technical-prd-01-x", "done"]);
    assert!(
        child_err.contains("cannot set done: plan.md is not approved"),
        "{child_err}"
    );
}

#[test]
fn set_status_approved_validates_companion_prds_for_placeholders_and_grammar() {
    let sandbox = Sandbox::new();
    ready(&sandbox, "planned");
    sandbox.ok(&["create", "design-prd", "layout"]);

    let placeholder_err = sandbox.err(&["set-status", "plan", "approved"]);
    assert!(
        placeholder_err.contains("design-prd-01-layout.md")
            && placeholder_err.contains("still contains template placeholders"),
        "{placeholder_err}"
    );
    assert!(sandbox
        .read("plan.md")
        .contains("> Human approval required. Not approved yet."));

    sandbox.write(
        "design-prd-01-layout.md",
        &doc("design-prd", "planned", &["- [ ] C1 Check layout"]),
    );
    sandbox.write("technical-prd-01-port.md", "broken header\n");
    let invalid_err = sandbox.err(&["set-status", "plan", "approved"]);
    assert!(
        invalid_err.contains("technical-prd-01-port.md: header_delimiter"),
        "{invalid_err}"
    );

    sandbox.write(
        "technical-prd-01-port.md",
        &doc("technical-prd", "planned", &["- [ ] C1 Add port"]),
    );
    sandbox.ok(&["set-status", "plan", "approved"]);
    assert!(sandbox.read("plan.md").contains("status: approved\n"));
}

#[test]
fn reviewing_and_done_freeze_new_files_checklist_mutations_and_child_reopen() {
    let sandbox = Sandbox::new();
    ready(&sandbox, "approved");
    sandbox.write(
        "technical-prd-01-port.md",
        &doc("technical-prd", "building", &["- [x] C1 Verify port"]),
    );
    sandbox.write("decision-keep.md", &decision_doc("planned"));
    sandbox.ok(&["set-status", "plan", "building"]);
    sandbox.ok(&["checklist", "plan", "done", "C1"]);
    sandbox.ok(&["set-status", "plan", "reviewing"]);

    for parent_status in ["reviewing", "done"] {
        if parent_status == "done" {
            sandbox.ok(&["set-status", "plan", "done"]);
        }
        assert!(sandbox
            .ok(&["set-status", "plan", parent_status])
            .contains(&format!("already {parent_status}")));
        assert!(sandbox
            .ok(&["create", "technical-prd", "port"])
            .contains("technical-prd-01-port.md"));
        assert!(sandbox
            .ok(&["create", "decision", "keep"])
            .contains("decision-keep.md"));

        for (kind, slug) in [
            ("design-prd", "panel"),
            ("technical-prd", "extra"),
            ("decision", "other"),
            ("request", "extra"),
        ] {
            sandbox.err(&["create", kind, slug]);
        }

        for target in ["plan", "technical-prd-01-port"] {
            assert!(sandbox
                .err(&["checklist", target, "add", "Late scope"])
                .contains(&format!("plan.md is {parent_status}")));
            assert!(sandbox
                .err(&["checklist", target, "undo", "C1"])
                .contains(&format!("plan.md is {parent_status}")));
            assert!(sandbox
                .ok(&["checklist", target, "done", "C1"])
                .contains("already done"));
        }

        for child_status in ["drafting", "planned"] {
            assert!(sandbox
                .err(&["set-status", "technical-prd-01-port", child_status])
                .contains(&format!("plan.md is {parent_status}")));
        }
        sandbox.ok(&["set-status", "technical-prd-01-port", "done"]);
        assert!(sandbox
            .ok(&["set-status", "technical-prd-01-port", "done"])
            .contains("already done"));
        assert!(sandbox
            .err(&["set-status", "technical-prd-01-port", "building"])
            .contains(&format!("plan.md is {parent_status}")));
    }
}

#[test]
fn preserved_hand_approval_review_reopen_and_drafting_reset_succeed() {
    let sandbox = Sandbox::new();
    ready(&sandbox, "planned");
    let hand_approved = sandbox
        .read("plan.md")
        .replace("status: planned", "status: approved");
    sandbox.write("plan.md", &hand_approved);
    assert!(sandbox
        .read("plan.md")
        .contains("> Human approval required. Not approved yet."));

    sandbox.ok(&["set-status", "plan", "building"]);
    assert!(sandbox.read("plan.md").contains("> Approved by human."));
    sandbox.ok(&["checklist", "plan", "done", "C1"]);
    sandbox.ok(&["set-status", "plan", "done"]);
    assert!(sandbox.read("plan.md").contains("status: done\n"));
    assert!(sandbox.read("plan.md").contains("> Approved by human."));

    sandbox.ok(&["set-status", "plan", "drafting"]);
    assert!(sandbox
        .read("plan.md")
        .contains("> Human approval required. Not approved yet."));
    sandbox.ok(&["set-status", "plan", "approved"]);
    sandbox.ok(&["set-status", "plan", "building"]);
    sandbox.ok(&["set-status", "plan", "reviewing"]);
    sandbox.ok(&["set-status", "plan", "building"]);
    sandbox.ok(&["checklist", "plan", "add", "Address review feedback"]);
    sandbox.ok(&["checklist", "plan", "undo", "C1"]);
    sandbox.ok(&["checklist", "plan", "done", "C1"]);
    sandbox.ok(&["checklist", "plan", "done", "C2"]);
    sandbox.ok(&["set-status", "plan", "reviewing"]);
    sandbox.ok(&["set-status", "plan", "drafting"]);
    assert!(sandbox.read("plan.md").contains("status: drafting\n"));
}

#[test]
fn crlf_fenced_checklist_example_is_untouched_by_checklist_commands() {
    let sandbox = Sandbox::new();
    sandbox.write("request.md", "Add one port.\r\n");
    let body = concat!(
        "---\r\n",
        "exec: plan/v1\r\n",
        "id: EXE-42\r\n",
        "kind: feature\r\n",
        "status: building\r\n",
        "title: Port config\r\n",
        "summary: One port source for both servers\r\n",
        "updated: 2026-10-02T14:02:00Z\r\n",
        "---\r\n\r\n",
        "> Approved by human.\r\n\r\n",
        "# Plan: One port source\r\n\r\n",
        "## Outcome\r\n\r\nThe dev server and the websocket read one port.\r\n\r\n",
        "## Evidence\r\n\r\nTwo modules each hardcode a port today.\r\n\r\n",
        "```md\r\n",
        "## Checklist\r\n\r\n",
        "<!-- exec-checklist:v1 agent-managed -->\r\n",
        "- [ ] C1 Example step\r\n",
        "```\r\n\r\n",
        "## Ordered changes\r\n\r\n1. Add one config module. Proof: unit test.\r\n\r\n",
        "## Validation\r\n\r\n- Run the port tests.\r\n\r\n",
        "## Checklist\r\n\r\n",
        "<!-- exec-checklist:v1 agent-managed -->\r\n",
        "- [ ] C1 Real step\r\n",
    );
    sandbox.write("plan.md", body);

    sandbox.ok(&["checklist", "plan", "done", "C1"]);
    sandbox.ok(&["checklist", "plan", "add", "Second real step"]);
    let updated = sandbox.read("plan.md");
    assert!(updated.contains("- [ ] C1 Example step\r\n"), "{updated}");
    assert!(
        updated.ends_with("- [x] C1 Real step\r\n- [ ] C2 Second real step\r\n"),
        "{updated}"
    );
    assert_eq!(
        updated.matches('\n').count(),
        updated.matches("\r\n").count()
    );
}
