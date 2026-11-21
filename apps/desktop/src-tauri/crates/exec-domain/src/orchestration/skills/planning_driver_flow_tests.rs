//! Planning driver commands and status gates.

use super::planning_driver_tests::{Sandbox, FOLDER};

const CHECKLIST: &str = "\n## Checklist\n\n<!-- exec-checklist:v1 agent-managed -->\n";

pub(super) fn plan(status: &str, items: &[&str]) -> String {
    let note = if matches!(status, "approved" | "building" | "done") {
        "> Approved by human."
    } else {
        "> Human approval required. Not approved yet."
    };
    format!(
        "---\nexec: plan/v1\nid: EXE-42\nkind: feature\nstatus: {status}\ntitle: Port config\nsummary: One port source for both servers\nupdated: 2026-10-02T14:02:00Z\n---\n\n{note}\n\n# Plan: One port source\n\n## Outcome\n\nThe dev server and the websocket read one port.\n\n## Evidence\n\nTwo modules each hardcode a port today.\n\n## Ordered changes\n\n1. Add one config module. Proof: unit test.\n\n## Validation\n\n- Run the port tests.\n{CHECKLIST}{}",
        items.iter().map(|item| format!("{item}\n")).collect::<String>()
    )
}

pub(super) fn doc(kind: &str, status: &str, items: &[&str]) -> String {
    let (heading, sections) = match kind {
        "technical-prd" => ("Technical PRD: Port module", "## Decision\n\nUse one module.\n\n## Current evidence\n\nTwo modules each hardcode a port today.\n\n## Verification\n\n- Run the port tests and the e2e check.\n"),
        _ => ("Design PRD: Port panel", "## User outcome\n\nA person sees one port.\n\n## States\n\nDefault and error states are described here.\n\n## Visual verification\n\n- Check light and dark captures.\n"),
    };
    format!(
        "---\nexec: doc/v1\nid: EXE-42\nkind: {kind}\nstatus: {status}\ntitle: Port doc\nsummary: One port source for both servers\nupdated: 2026-10-02T14:02:00Z\n---\n\n# {heading}\n\n{sections}{CHECKLIST}{}",
        items.iter().map(|item| format!("{item}\n")).collect::<String>()
    )
}

pub(super) fn ready(sandbox: &Sandbox, status: &str) {
    sandbox.write("request.md", "Add one port.\n");
    sandbox.write(
        "plan.md",
        &plan(status, &["- [ ] C1 Add src/config/port.ts"]),
    );
}

#[test]
fn init_prints_the_folder_and_status_lists_each_file() {
    let sandbox = Sandbox::new();
    ready(&sandbox, "drafting");
    sandbox.write("decision-queue.md", "not a header\n");

    assert_eq!(
        sandbox.ok(&["init"]).trim(),
        sandbox.dir().to_str().unwrap()
    );
    assert_eq!(
        sandbox.ok(&["status"]),
        "plan.md feature drafting 0/1\nrequest.md request - -\ndecision-queue.md invalid header_delimiter -\n"
    );
}

#[test]
fn validate_accepts_a_complete_plan_and_rejects_the_unedited_template() {
    let sandbox = Sandbox::new();
    ready(&sandbox, "drafting");
    assert!(sandbox.ok(&["validate"]).contains("valid"));

    for kind in ["technical-prd", "design-prd", "decision"] {
        sandbox.ok(&["create", kind, "port-config"]);
    }
    let stderr = sandbox.err(&["validate"]);
    for name in [
        "technical-prd-01-port-config.md",
        "design-prd-01-port-config.md",
        "decision-port-config.md",
    ] {
        assert!(
            stderr.contains(&format!("{name}: still contains template placeholders")),
            "{stderr}"
        );
    }
}

#[test]
fn create_numbers_files_is_idempotent_and_validates_the_slug() {
    let sandbox = Sandbox::new();
    ready(&sandbox, "drafting");

    let first = sandbox.ok(&["create", "technical-prd", "port-config"]);
    assert!(first
        .trim()
        .ends_with(&format!("{FOLDER}/technical-prd-01-port-config.md")));
    assert_eq!(
        sandbox.ok(&["create", "technical-prd", "port-config"]),
        first
    );
    assert!(sandbox
        .ok(&["create", "technical-prd", "second"])
        .contains("technical-prd-02-second.md"));
    assert!(sandbox
        .ok(&["create", "design-prd", "ui"])
        .contains("design-prd-01-ui.md"));

    let text = sandbox.read("technical-prd-01-port-config.md");
    assert!(
        text.contains("id: EXE-42\nkind: technical-prd\nstatus: drafting\ntitle: Port config\n")
    );
    assert!(!text.contains("{{"));
    for slug in ["../x", "Upper", "a b", ""] {
        sandbox.err(&["create", "technical-prd", slug]);
    }
    sandbox.err(&["create", "plan", "x"]);
    let leftovers: Vec<_> = std::fs::read_dir(sandbox.dir())
        .unwrap()
        .map(|e| e.unwrap().file_name())
        .filter(|n| n.to_str().unwrap().ends_with(".tmp"))
        .collect();
    assert!(leftovers.is_empty(), "{leftovers:?}");
}

#[test]
fn planned_needs_every_file_valid() {
    let sandbox = Sandbox::new();
    ready(&sandbox, "drafting");
    sandbox.ok(&["create", "technical-prd", "port-config"]);

    let stderr = sandbox.err(&["set-status", "plan", "planned"]);
    assert!(
        stderr.contains("technical-prd-01-port-config.md"),
        "{stderr}"
    );
    assert!(sandbox.read("plan.md").contains("status: drafting"));

    sandbox.write(
        "technical-prd-01-port-config.md",
        &doc("technical-prd", "drafting", &["- [ ] C1 Add module"]),
    );
    sandbox.ok(&["set-status", "plan", "planned"]);
    let text = sandbox.read("plan.md");
    assert!(text.contains("status: planned\n"));
    assert!(text.contains("\n\n> Human approval required. Not approved yet.\n"));
    assert!(!text.contains("updated: 2026-10-02T14:02:00Z"));
}

#[test]
fn approval_note_and_status_follow_the_flow() {
    let sandbox = Sandbox::new();
    ready(&sandbox, "planned");

    sandbox.ok(&["set-status", "plan", "approved"]);
    let text = sandbox.read("plan.md");
    assert!(text.contains("status: approved\n") && text.contains("\n> Approved by human.\n"));
    assert!(sandbox
        .ok(&["set-status", "plan", "approved"])
        .contains("already approved"));
    sandbox.ok(&["set-status", "plan", "drafting"]);
    assert!(sandbox
        .read("plan.md")
        .contains("\n> Human approval required. Not approved yet.\n"));
    assert!(sandbox
        .err(&["set-status", "plan", "shipped"])
        .contains("status must be"));
}

#[test]
fn approved_and_reviewing_are_only_for_plan_md() {
    let sandbox = Sandbox::new();
    ready(&sandbox, "planned");
    sandbox.write(
        "technical-prd-01-x.md",
        &doc("technical-prd", "planned", &["- [ ] C1 Add module"]),
    );
    for status in ["approved", "reviewing"] {
        assert!(sandbox
            .err(&["set-status", "technical-prd-01-x", status])
            .contains("only for plan"));
    }
    sandbox.ok(&["set-status", "technical-prd-01-x.md", "drafting"]);
}

#[test]
fn building_is_refused_until_plan_md_is_approved() {
    let sandbox = Sandbox::new();
    ready(&sandbox, "planned");
    sandbox.write(
        "technical-prd-01-x.md",
        &doc("technical-prd", "planned", &["- [ ] C1 Add module"]),
    );
    assert!(sandbox
        .err(&["set-status", "plan", "building"])
        .contains("not approved"));
    assert!(sandbox
        .err(&["set-status", "technical-prd-01-x", "building"])
        .contains("not approved"));
    assert!(sandbox.read("plan.md").contains("status: planned"));

    // A person approves by editing the file; the driver accepts that.
    let edited = sandbox
        .read("plan.md")
        .replace("status: planned", "status: approved");
    sandbox.write("plan.md", &edited);
    sandbox.ok(&["set-status", "plan", "building"]);
    assert!(sandbox.read("plan.md").contains("status: building\n"));
    assert_eq!(
        sandbox.ok(&["set-status", "plan", "building"]),
        "plan.md is already building\n"
    );
    sandbox.ok(&["set-status", "technical-prd-01-x", "building"]);
    assert!(sandbox
        .read("technical-prd-01-x.md")
        .contains("status: building\n"));
}

#[test]
fn reviewing_requires_building_and_a_complete_checklist() {
    let sandbox = Sandbox::new();
    ready(&sandbox, "approved");
    sandbox.ok(&["checklist", "plan", "done", "C1"]);
    let change = |status| sandbox.ok(&["set-status", "plan", status]);
    let refuse_review = || sandbox.err(&["set-status", "plan", "reviewing"]);
    assert!(refuse_review().contains("start building first"));
    change("building");
    sandbox.write(
        "technical-prd-01-x.md",
        &doc("technical-prd", "building", &["- [ ] C1 Verify module"]),
    );
    assert!(refuse_review().contains("technical-prd-01-x.md C1"));
    sandbox.ok(&["checklist", "technical-prd-01-x", "done", "C1"]);
    assert_eq!(change("reviewing"), "plan.md reviewing\n");
    assert!(sandbox.read("plan.md").contains("\n> Approved by human.\n"));
    assert_eq!(change("reviewing"), "plan.md is already reviewing\n");
    assert_eq!(change("building"), "plan.md building\n");
    assert_eq!(change("reviewing"), "plan.md reviewing\n");
    assert_eq!(change("done"), "plan.md done\n");
}

#[test]
fn done_is_refused_while_any_item_in_any_file_is_unchecked() {
    let sandbox = Sandbox::new();
    ready(&sandbox, "building");
    sandbox.write("plan.md", &plan("building", &["- [x] C1 Add module"]));
    sandbox.write(
        "design-prd-01-ui.md",
        &doc(
            "design-prd",
            "building",
            &["- [x] C1 Draw it", "- [ ] C2 Check dark mode"],
        ),
    );

    let stderr = sandbox.err(&["set-status", "plan", "done"]);
    assert!(stderr.contains("design-prd-01-ui.md C2"), "{stderr}");
    sandbox.ok(&["checklist", "design-prd-01-ui", "done", "C2"]);
    sandbox.ok(&["set-status", "plan", "done"]);
    assert!(sandbox.read("plan.md").contains("status: done\n"));
}

#[test]
fn checklist_add_done_and_undo_edit_one_line_and_keep_the_file_valid() {
    let sandbox = Sandbox::new();
    ready(&sandbox, "building");

    assert!(sandbox
        .ok(&["checklist", "plan", "add", "  Change dev server  "])
        .contains("C2 added"));
    sandbox.ok(&["checklist", "plan", "done", "C1"]);
    assert!(sandbox
        .ok(&["checklist", "plan", "done", "C1"])
        .contains("already done"));
    let text = sandbox.read("plan.md");
    assert!(
        text.ends_with("- [x] C1 Add src/config/port.ts\n- [ ] C2 Change dev server\n"),
        "{text}"
    );
    sandbox.ok(&["checklist", "plan", "undo", "C1"]);
    assert!(sandbox
        .read("plan.md")
        .contains("- [ ] C1 Add src/config/port.ts"));
    assert!(!sandbox
        .read("plan.md")
        .contains("updated: 2026-10-02T14:02:00Z"));

    for args in [
        vec!["checklist", "plan", "done", "C9"],
        vec!["checklist", "plan", "done", "1"],
        vec!["checklist", "plan", "add", ""],
        vec!["checklist", "request", "add", "x"],
        vec!["checklist", "plan", "nope", "C1"],
    ] {
        sandbox.err(&args);
    }
    sandbox.err(&["checklist", "plan", "add", &"z".repeat(101)]);
    sandbox.err(&["checklist", "plan", "add", "two\nlines"]);
}

#[test]
fn checklist_cannot_grow_past_thirty_items() {
    let sandbox = Sandbox::new();
    ready(&sandbox, "building");
    for index in 2..=30 {
        sandbox.ok(&["checklist", "plan", "add", &format!("Item {index}")]);
    }
    assert!(sandbox
        .err(&["checklist", "plan", "add", "One too many"])
        .contains("checklist_count"));
}
