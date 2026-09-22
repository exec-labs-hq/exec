#![allow(clippy::unwrap_used, clippy::expect_used)]

use super::*;

fn temporary_root() -> PathBuf {
    std::env::temp_dir().join(format!("exec-working-plan-test-{}", Uuid::new_v4()))
}

#[test]
fn ai_review_validation_binds_revision_identity_and_derives_stable_ids() {
    let raw = serde_json::json!({
        "schemaVersion": 1,
        "planRevisionId": "rev_1",
        "planDigest": "digest",
        "harnessId": "codex",
        "modelId": "gpt-5",
        "verdict": "changes_requested",
        "comments": [{
            "section": "Reliability",
            "selection": "retry forever",
            "severity": "high",
            "body": "Bound the retry budget."
        }]
    });
    let (verdict, comments) = validate_ai_review(
        serde_json::to_string(&raw).unwrap().as_bytes(),
        "rev_1",
        "digest",
        "codex",
        "gpt-5",
    )
    .unwrap();
    assert_eq!(verdict, "changes_requested");
    assert_eq!(comments.len(), 1);
    assert!(comments[0].id.starts_with("comment_"));

    assert_eq!(
        validate_ai_review(
            serde_json::to_string(&raw).unwrap().as_bytes(),
            "rev_2",
            "digest",
            "codex",
            "gpt-5",
        )
        .unwrap_err(),
        "stale_revision"
    );
}

#[test]
fn ai_review_validation_rejects_unknown_fields_and_duplicate_comments() {
    let unknown = br#"{"schemaVersion":1,"planRevisionId":"rev_1","planDigest":"digest","harnessId":"codex","modelId":"gpt-5","verdict":"approved","comments":[],"extra":true}"#;
    assert_eq!(
        validate_ai_review(unknown, "rev_1", "digest", "codex", "gpt-5").unwrap_err(),
        "parse_error"
    );
    let duplicate = serde_json::json!({
        "schemaVersion": 1,
        "planRevisionId": "rev_1",
        "planDigest": "digest",
        "harnessId": "codex",
        "modelId": "gpt-5",
        "verdict": "approved",
        "comments": [
            {"id":"same","section":"A","selection":"x","severity":"low","body":"one"},
            {"id":"same","section":"B","selection":"y","severity":"med","body":"two"}
        ]
    });
    assert_eq!(
        validate_ai_review(
            serde_json::to_string(&duplicate).unwrap().as_bytes(),
            "rev_1",
            "digest",
            "codex",
            "gpt-5",
        )
        .unwrap_err(),
        "duplicate_comment"
    );
}

#[cfg(unix)]
#[test]
fn ai_review_directory_rejects_symbolic_link_redirection() {
    use std::os::unix::fs::symlink;

    let root = temporary_root();
    let plan = root.join(".exec/goals/release-plan");
    let outside = temporary_root();
    fs::create_dir_all(&plan).unwrap();
    fs::create_dir_all(&outside).unwrap();
    symlink(&outside, plan.join("reviews")).unwrap();

    assert!(reviews_dir(&root, "release-plan", false).is_err());

    fs::remove_dir_all(root).unwrap();
    fs::remove_dir_all(outside).unwrap();
}

#[test]
fn prepare_rejects_duplicate_sub_plan_positions_and_ids() {
    let plan_doc = || PublishDocument {
        logical_path: "plan.md".to_string(),
        kind: "plan".to_string(),
        exec_task_id: None,
        body: "# Plan\n".to_string(),
    };
    let sub = |id: &str, position: i32| PublishSubPlan {
        exec_task_id: id.to_string(),
        title: "Task".to_string(),
        position,
        kind: "implementation".to_string(),
    };

    // Distinct ids that collide on position would overwrite one progress file.
    assert!(prepare(vec![plan_doc()], &[sub("t1", 0), sub("t2", 0)]).is_err());
    // A duplicate id is rejected regardless of position.
    assert!(prepare(vec![plan_doc()], &[sub("t1", 0), sub("t1", 1)]).is_err());
    // Unique ids and positions are accepted.
    assert!(prepare(vec![plan_doc()], &[sub("t1", 0), sub("t2", 1)]).is_ok());
}

#[test]
fn materialized_plan_read_refuses_a_file_larger_than_a_plan_may_be() {
    let root = temporary_root();
    let path = materialized_plan_path(&root, "ledger");
    fs::create_dir_all(path.parent().expect("plan directory")).expect("create");

    // An agent writes this file directly, so it can exceed what the writer
    // would ever accept. Handing that back would leave the editor holding a
    // document it is unable to save.
    fs::write(&path, "x".repeat(MAX_BODY_BYTES + 1)).expect("write oversized");
    assert!(
        read_working_plan_bytes(&root, "ledger").is_err(),
        "an oversized plan must be refused at the read boundary"
    );

    // The boundary itself still reads, so the limit is inclusive.
    fs::write(&path, "x".repeat(MAX_BODY_BYTES)).expect("write at limit");
    let result = read_working_plan_bytes(&root, "ledger").expect("a plan at the limit reads");
    assert_eq!(result.expect("body").len(), MAX_BODY_BYTES);

    fs::remove_dir_all(&root).ok();
}

#[test]
fn implementation_snapshot_is_revision_keyed_and_create_only() {
    let root = temporary_root();
    fs::create_dir_all(&root).unwrap();
    materialize_implementation_snapshot(&root, "release-plan", "rev_1", "# Plan\n").unwrap();
    // Retrying the same Run is a no-op when the durable bytes are exactly
    // the same, even when this worktree was checked out from a branch that
    // already contains the snapshot.
    materialize_implementation_snapshot(&root, "release-plan", "rev_1", "# Plan\n").unwrap();
    let path = root.join(".exec/goals/release-plan/implementation-snapshots/rev_1/plan.md");
    assert_eq!(fs::read_to_string(&path).unwrap(), "# Plan\n");
    let error =
        materialize_implementation_snapshot(&root, "release-plan", "rev_1", "# Different\n")
            .expect_err("a snapshot must never be silently overwritten");
    assert_eq!(error.code, "conflict");
    assert_eq!(fs::read_to_string(&path).unwrap(), "# Plan\n");
    assert_eq!(
        fs::read_to_string(root.join(".exec/.gitignore")).unwrap(),
        "goals/*/implementation-snapshots/\n"
    );
    assert!(!materialized_plan_path(&root, "release-plan").exists());

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn implementation_snapshot_ignore_preserves_existing_exec_rules() {
    let root = temporary_root();
    let exec_root = root.join(".exec");
    fs::create_dir_all(&exec_root).unwrap();
    fs::write(exec_root.join(".gitignore"), "reviews/\n").unwrap();

    materialize_implementation_snapshot(&root, "release-plan", "rev_1", "# Plan\n").unwrap();
    materialize_implementation_snapshot(&root, "release-plan", "rev_1", "# Plan\n").unwrap();

    assert_eq!(
        fs::read_to_string(exec_root.join(".gitignore")).unwrap(),
        "reviews/\ngoals/*/implementation-snapshots/\n"
    );

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn plan_notes_are_replaced_whole_and_removed_when_the_plan_has_none() {
    let root = temporary_root();
    let path = plan_notes_path(&root, "release-plan");

    // A projection is never merged: the second write must leave the first
    // nowhere on disk, or a resolved thread would linger for a harness.
    write_plan_notes(&root, "release-plan", "# Comments\n\nfirst\n").unwrap();
    write_plan_notes(&root, "release-plan", "# Comments\n\nsecond\n").unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), "# Comments\n\nsecond\n");

    // No comments means no file at all, so a plan nobody commented on adds
    // nothing to the repository. Removing it twice must stay successful.
    write_plan_notes(&root, "release-plan", "").unwrap();
    assert!(!path.exists());
    write_plan_notes(&root, "release-plan", "").unwrap();

    // The materialized plan is a different file with a different owner:
    // writing notes must never disturb it.
    let plan_path = materialized_plan_path(&root, "release-plan");
    fs::create_dir_all(plan_path.parent().unwrap()).unwrap();
    fs::write(&plan_path, "# Plan\n").unwrap();
    write_plan_notes(&root, "release-plan", "# Comments\n").unwrap();
    assert_eq!(
        fs::read_to_string(materialized_plan_path(&root, "release-plan")).unwrap(),
        "# Plan\n"
    );

    // Nothing is left behind by the atomic staging step.
    let leftovers: Vec<_> = fs::read_dir(path.parent().unwrap())
        .unwrap()
        .filter_map(|entry| entry.ok())
        .map(|entry| entry.file_name().to_string_lossy().to_string())
        .filter(|name| name.ends_with(".tmp"))
        .collect();
    assert!(
        leftovers.is_empty(),
        "staging files left behind: {leftovers:?}"
    );

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn plan_notes_have_no_size_limit() {
    let root = temporary_root();
    // A review conversation is as long as the team made it. The plan body
    // limit exists because plan.md is a spec; notes are a record.
    let body = "note\n".repeat(MAX_BODY_BYTES);
    write_plan_notes(&root, "release-plan", &body).unwrap();
    assert_eq!(
        fs::read_to_string(plan_notes_path(&root, "release-plan"))
            .unwrap()
            .len(),
        body.len()
    );
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn materialized_plan_read_reports_absence_rather_than_failing() {
    let root = temporary_root();
    assert!(read_working_plan_bytes(&root, "ledger")
        .expect("absence is normal")
        .is_none());
}

#[test]
fn current_revision_pointer_cannot_escape_the_plan_directory() {
    let root = temporary_root();
    let plan_root = root.join(".exec/goals/release-plan");
    fs::create_dir_all(&plan_root).unwrap();
    fs::write(
        plan_root.join("current.json"),
        r#"{"planRevisionId":"../../outside"}"#,
    )
    .unwrap();

    let error = current_revision_dir(&root, "release-plan")
        .expect_err("a revision pointer must be one safe path segment");
    assert_eq!(error.kind(), io::ErrorKind::InvalidData);

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn repository_scaffolding_is_idempotent_and_preserves_user_instructions() {
    let root = temporary_root();
    fs::create_dir_all(&root).unwrap();
    let agents = root.join("AGENTS.md");
    fs::write(&agents, "# User instructions\n\nKeep this paragraph.\n").unwrap();

    assert!(scaffold_repository(&root).unwrap());
    assert!(!scaffold_repository(&root).unwrap());
    assert!(root.join(".exec/config.json").exists());
    assert!(root.join(".exec/README.md").exists());
    assert!(root.join(".exec/goals").is_dir());
    assert!(fs::read_to_string(root.join(".exec/.gitignore"))
        .unwrap()
        .lines()
        .any(|line| line == "runs/"));
    let instructions = fs::read_to_string(agents).unwrap();
    assert!(instructions.contains("Keep this paragraph."));
    assert_eq!(instructions.matches(MANAGED_BLOCK_START).count(), 1);
    assert_eq!(instructions.matches(MANAGED_BLOCK_END).count(), 1);

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn malformed_managed_markers_fail_without_rewriting_user_file() {
    let root = temporary_root();
    fs::create_dir_all(&root).unwrap();
    let agents = root.join("AGENTS.md");
    let original = format!("before\n{MANAGED_BLOCK_START}\nafter\n");
    fs::write(&agents, &original).unwrap();

    let error = scaffold_repository(&root).expect_err("an incomplete marker pair must fail");
    assert_eq!(error.code, "exec_scaffold_conflict");
    assert_eq!(fs::read_to_string(agents).unwrap(), original);
    assert!(!root.join(".exec").exists());

    fs::remove_dir_all(root).unwrap();
}

/// A confirmed plan on disk is `plan.md` plus `reviews/`. It has no
/// `current.json`, so the manifest scan that recovery used to rely on finds
/// nothing there. The slug must still resolve, or the workspace Plan tab
/// never appears for the plan the person is actually working on.
#[test]
fn a_confirmed_plan_without_a_revision_manifest_still_resolves_its_slug() {
    let root = temporary_root();
    let slug = "change-the-package-name-c5ac71";
    let plan_dir = root.join(".exec").join(GOALS_DIR).join(slug);
    fs::create_dir_all(plan_dir.join("reviews")).unwrap();
    fs::write(plan_dir.join("plan.md"), "# Plan\n").unwrap();

    assert!(
        read_current(&root, slug).is_err(),
        "precondition: the manifest scan cannot read this layout",
    );
    assert_eq!(
        resolve_plan_slug(&root, "plan_eccf5ef8"),
        Some(slug.to_string()),
        "one plan directory in a worktree is unambiguous by construction",
    );

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn slug_resolution_refuses_to_guess_between_two_unidentified_plans() {
    let root = temporary_root();
    for slug in ["first-plan-aaaaaa", "second-plan-bbbbbb"] {
        let dir = root.join(".exec").join(GOALS_DIR).join(slug);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("plan.md"), "# Plan\n").unwrap();
    }

    // A wrong slug would read another plan's declaration and name the wrong
    // task, which is worse than showing nothing.
    assert_eq!(resolve_plan_slug(&root, "plan_eccf5ef8"), None);

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn slug_resolution_prefers_an_exact_manifest_match_over_the_only_directory() {
    let root = temporary_root();
    let document = PreparedDoc {
        logical_path: "plan.md".to_string(),
        kind: "plan".to_string(),
        exec_task_id: None,
        body: "# Plan\n".to_string(),
        digest: digest_hex(b"# Plan\n"),
    };
    write_revision(
        &root,
        "identified-plan-aaaaaa",
        "plan_wanted",
        "rev_1",
        std::slice::from_ref(&document),
        &[],
        "aggregate",
        "tree",
    )
    .unwrap();
    let other = root.join(".exec").join(GOALS_DIR).join("bare-plan-bbbbbb");
    fs::create_dir_all(&other).unwrap();
    fs::write(other.join("plan.md"), "# Plan\n").unwrap();

    assert_eq!(
        resolve_plan_slug(&root, "plan_wanted"),
        Some("identified-plan-aaaaaa".to_string()),
    );
    // And it does not fall back to the bare directory for an unrelated plan.
    assert_eq!(resolve_plan_slug(&root, "plan_other"), None);

    fs::remove_dir_all(root).unwrap();
}

#[test]
fn binding_recovery_skips_a_plan_found_in_multiple_active_worktrees() {
    let first_root = temporary_root();
    let second_root = temporary_root();
    let document = PreparedDoc {
        logical_path: "plan.md".to_string(),
        kind: "plan".to_string(),
        exec_task_id: None,
        body: "# Plan\n".to_string(),
        digest: digest_hex(b"# Plan\n"),
    };
    for root in [&first_root, &second_root] {
        write_revision(
            root,
            "release-plan",
            "plan_1",
            "rev_1",
            std::slice::from_ref(&document),
            &[],
            "aggregate",
            "tree",
        )
        .unwrap();
    }
    let thread = |id: &str, root: &Path| Thread {
        id: id.to_string(),
        repository_id: Some("repo_1".to_string()),
        kind: crate::store::ThreadKind::Repository,
        title: id.to_string(),
        branch: id.to_string(),
        worktree_path: root.to_string_lossy().into_owned(),
        last_active: 0,
        pinned: false,
        created_at: 0,
        updated_at: 0,
        state: "active".to_string(),
        archive_commit: None,
        archived_at: None,
    };
    assert!(unambiguous_bindings(scan_active_worktrees(&[
        thread("wt-1", &first_root),
        thread("wt-2", &second_root),
    ]))
    .is_empty());

    fs::remove_dir_all(first_root).unwrap();
    fs::remove_dir_all(second_root).unwrap();
}
