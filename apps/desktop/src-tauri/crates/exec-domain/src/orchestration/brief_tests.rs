use super::brief::{
    assemble_opening_message, render_dependency_inputs, worker_brief, BriefIdentity, BriefKind,
    IsolationMode, MutationMode, OpeningSections, RoleProvenance,
};

fn sample_identity(
    mutation: MutationMode,
    isolation: IsolationMode,
    can_delegate: bool,
) -> BriefIdentity<'static> {
    BriefIdentity {
        path: "/root/impl_a",
        role_name: "Implementer",
        parent_path: "/root",
        can_delegate,
        mutation,
        isolation,
        holds_lease: mutation == MutationMode::Mutating,
        port_offset: if isolation == IsolationMode::Worktree {
            Some(20)
        } else {
            None
        },
    }
}

#[test]
fn brief_managed_contains_identity_hub_and_spoke_rules_and_lease_line() {
    let id = sample_identity(MutationMode::Mutating, IsolationMode::Shared, false);
    let text = worker_brief(&id, BriefKind::Managed);
    assert!(text.starts_with(
        "EXEC WORKER BRIEF\nYou are /root/impl_a, role Implementer, started by /root."
    ));
    assert!(text.contains("orchestration_send to=\"parent\" kind=\"result\""));
    assert!(text.contains("metrics={...}"));
    assert!(text.contains("Hub-and-spoke only: you cannot message siblings."));
    assert!(text.contains("You share your parent's worktree and hold its single write lease"));
    assert!(!text.contains("9. "));
}

#[test]
fn brief_shared_vs_worktree_lease_and_port_offset_lines() {
    let ro_shared = worker_brief(
        &sample_identity(MutationMode::ReadOnly, IsolationMode::Shared, false),
        BriefKind::Managed,
    );
    assert!(ro_shared.contains(
        "Your role is read-only in your parent's shared worktree. Do not edit, create, or delete files."
    ));
    assert!(!ro_shared.contains("EXEC_WORKER_PORT_OFFSET"));

    let ro_wt = worker_brief(
        &sample_identity(MutationMode::ReadOnly, IsolationMode::Worktree, false),
        BriefKind::Managed,
    );
    assert!(ro_wt.contains("Your role is read-only inside an isolated child worktree."));
    assert!(ro_wt.contains("EXEC_WORKER_PORT_OFFSET (+20)"));

    let mut_wt = worker_brief(
        &sample_identity(MutationMode::Mutating, IsolationMode::Worktree, false),
        BriefKind::Managed,
    );
    assert!(mut_wt.contains("You run in an isolated child worktree and hold its write lease"));
    assert!(mut_wt.contains("EXEC_WORKER_PORT_OFFSET (+20)"));
}

#[test]
fn brief_delegate_line_respects_worktree_nesting_ceiling() {
    let shared_lead = worker_brief(
        &sample_identity(MutationMode::Mutating, IsolationMode::Shared, true),
        BriefKind::Managed,
    );
    assert!(shared_lead.contains("9. You may delegate sub-tasks with orchestration_delegate"));
    assert!(shared_lead.contains("children_outstanding"));

    let wt_lead = worker_brief(
        &sample_identity(MutationMode::Mutating, IsolationMode::Worktree, true),
        BriefKind::Managed,
    );
    assert!(wt_lead.contains("worktree depth 1"));
    assert!(wt_lead.contains("nested_worktree_not_allowed"));
}

#[test]
fn brief_variants_fit_byte_limits() {
    for mutation in [MutationMode::ReadOnly, MutationMode::Mutating] {
        for isolation in [IsolationMode::Shared, IsolationMode::Worktree] {
            for can_delegate in [false, true] {
                let id = sample_identity(mutation, isolation, can_delegate);
                let managed = worker_brief(&id, BriefKind::Managed);
                assert!(
                    managed.len() <= 2_000,
                    "Managed brief len {} > 2000",
                    managed.len()
                );
                assert!(!managed.starts_with('-'));

                let term_tools = worker_brief(&id, BriefKind::TerminalTools);
                assert!(
                    term_tools.len() <= 1_500,
                    "TerminalTools brief len {} > 1500",
                    term_tools.len()
                );
                assert!(!term_tools.starts_with('-'));

                let term_obs = worker_brief(&id, BriefKind::TerminalObserved);
                assert!(
                    term_obs.len() <= 1_500,
                    "TerminalObserved brief len {} > 1500",
                    term_obs.len()
                );
                assert!(!term_obs.starts_with('-'));
            }
        }
    }
}

#[test]
fn brief_has_no_filesystem_path_runid_or_legacy_env() {
    for isolation in [IsolationMode::Shared, IsolationMode::Worktree] {
        for kind in [
            BriefKind::Managed,
            BriefKind::TerminalTools,
            BriefKind::TerminalObserved,
        ] {
            let id = sample_identity(MutationMode::Mutating, isolation, true);
            let text = worker_brief(&id, kind);
            for forbidden in [
                "execctl",
                ".exec/runs",
                "status.json",
                "/Users/",
                "/tmp/",
                "EXEC_MCP_TOKEN",
                "run_",
                "\u{2014}",
            ] {
                assert!(
                    !text.contains(forbidden),
                    "brief contained forbidden token {forbidden}"
                );
            }
        }
    }
}

#[test]
fn opening_message_order_is_brief_instructions_custom_inputs_task() {
    let inputs_json = serde_json::json!([
        {
            "name": "/root/mapper",
            "outcome": "ok",
            "text": "Found ring buffer in packages/engine/execd/src/ring.rs\nLine 42.",
            "metrics": { "p99_ns": 420 },
            "artifacts": ["bench/baseline.json"]
        }
    ])
    .to_string();
    let message = assemble_opening_message(&OpeningSections {
        identity: sample_identity(MutationMode::Mutating, IsolationMode::Worktree, false),
        kind: BriefKind::Managed,
        provenance: RoleProvenance::Settings,
        role_instructions: "Prefer cache-aligned atomics.",
        role_skill_body: Some("Always run cargo test before reporting."),
        dependency_inputs_json: Some(&inputs_json),
        task: "Optimize ring.rs push/pop latency.",
    });

    let brief_pos = message.find("EXEC WORKER BRIEF").unwrap();
    let role_pos = message
        .find("ROLE: Implementer (set up by your person in Settings)")
        .unwrap();
    let skill_pos = message.find("ROLE SKILL:").unwrap();
    let inputs_pos = message.find("INPUTS - results of earlier items").unwrap();
    let task_pos = message.find("Your task:\n\nOptimize ring.rs").unwrap();

    assert!(brief_pos < role_pos);
    assert!(role_pos < skill_pos);
    assert!(skill_pos < inputs_pos);
    assert!(inputs_pos < task_pos);
    assert!(message.contains("| from /root/mapper (ok): Found ring buffer"));
    assert!(message.contains("| Line 42."));
    assert!(message.contains("| metrics: {\"p99_ns\":420}"));
    assert!(message.contains("| artifacts: bench/baseline.json"));
    assert!(render_dependency_inputs(Some("[]")).is_none());
}

#[test]
fn a_dependent_that_was_given_the_first_part_of_a_result_is_told_where_the_rest_is() {
    let inputs = serde_json::json!([{
        "name": "/root/survey", "outcome": "ok", "text": "Landscape: three vendors.",
        "reportId": "rpt_0123456789abcdef", "reportChars": 9000
    }])
    .to_string();
    let rendered = render_dependency_inputs(Some(&inputs)).unwrap();
    assert!(rendered.contains("| from /root/survey (ok): Landscape: three vendors."));
    assert!(
        rendered.contains("first 25 of 9000 characters")
            && rendered.contains("report rpt_0123456789abcdef")
            && rendered.contains("orchestration_report"),
        "{rendered}"
    );
}

#[test]
fn a_result_shown_whole_has_no_clipping_line_and_a_long_one_is_never_cut_again_here() {
    let whole = serde_json::json!([{
        "name": "/root/a", "outcome": "ok", "text": "All of it.",
        "reportId": "rpt_0123456789abcdef", "reportChars": 10
    }])
    .to_string();
    assert!(!render_dependency_inputs(Some(&whole))
        .unwrap()
        .contains("orchestration_report"));
    let stored = "y".repeat(2_000);
    let long = serde_json::json!([{ "name": "/root/b", "text": stored }]).to_string();
    let shown = render_dependency_inputs(Some(&long)).unwrap();
    let line = shown
        .lines()
        .find(|l| l.starts_with("| from /root/b"))
        .unwrap();
    assert_eq!(
        line.matches('y').count(),
        2_000,
        "the brief shows what was stored"
    );
    assert!(
        !shown.contains("orchestration_report"),
        "nothing was left out, so nothing is said"
    );
}
