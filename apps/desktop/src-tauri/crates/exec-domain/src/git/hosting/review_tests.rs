use serde_json::json;

#[test]
fn default_branch_is_owned_by_the_base_repository_instead_of_a_ui_guess() {
    assert_eq!(
        super::identity::default_branch(&json!({"default_branch":"trunk"})).unwrap(),
        "trunk"
    );
    assert!(super::identity::default_branch(&json!({})).is_err());
    assert!(super::identity::default_branch(&json!({"default_branch":""})).is_err());
}

#[test]
fn editing_metadata_does_not_overwrite_a_concurrent_title_or_body_change() {
    let pr = json!({"title":"Original title","body":"Original body"});
    assert!(super::edit::unchanged(&pr, "Original title", "Original body").is_ok());
    assert_eq!(
        super::edit::unchanged(&pr, "Old title", "Original body")
            .unwrap_err()
            .code,
        "github_pr_changed"
    );
    assert!(super::edit::unchanged(&pr, "Original title", "Old body").is_err());
}

#[test]
fn selected_remote_patches_preserve_hunks_and_report_unavailable_or_oversized_files() {
    let patch = "@@ -1 +1 @@\n-old\n+new";
    let result = super::files::patch_result(&json!({"filename":"src/code.rs","patch":patch}));
    assert_eq!(result["patch"], patch);
    assert_eq!(result["tooLarge"], false);
    let binary = super::files::patch_result(&json!({"filename":"image.png"}));
    assert_eq!(binary["tooLarge"], true);
    let large = super::files::patch_result(&json!({"patch":"語".repeat(200_000)}));
    assert_eq!(large["tooLarge"], true);
    assert_eq!(large["patch"], "");
}

#[test]
fn edit_contract_requires_original_metadata_and_create_requires_viewed_head() {
    assert!(serde_json::from_value::<super::PullRequestAction>(
        json!({"kind":"edit","number":1,"title":"Title","body":"Body"})
    )
    .is_err());
    assert!(serde_json::from_value::<super::PullRequestAction>(
        json!({"kind":"create","title":"Title","body":"Body","base":"trunk","draft":false})
    )
    .is_err());
}

#[test]
fn unrelated_upstream_and_rename_only_files_do_not_block_review() {
    let unrelated =
        crate::reliability::ServiceError::new("github_remote_required", "Unrelated remote", false);
    assert_eq!(
        super::identity::optional_upstream(Err(unrelated)).unwrap(),
        None
    );
    let rename = super::files::patch_result(&json!({"status":"renamed","changes":0}));
    assert_eq!(rename["tooLarge"], false);
    let expired =
        crate::reliability::ServiceError::new("github_deadline_elapsed", "Not sent", true);
    assert_eq!(
        super::process::mutation_error(expired, true).code,
        "github_deadline_elapsed"
    );
}
