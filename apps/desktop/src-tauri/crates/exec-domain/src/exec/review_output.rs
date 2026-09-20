//! Private AI-review output preparation, validation, and cleanup.

use super::*;

/// Resolve and authorize the worktree a plan review will read and write inside.
///
/// Separate from the command above because the native coordinator needs the
/// same authorization without an IPC frame around it. Keeping one function
/// means a coordinator-started review can never reach a directory the renderer
/// would have been refused.
pub async fn registered_plan_root(
    slug: &str,
    run_id: &str,
    worktree_path: String,
    store: Arc<Store>,
    user_id: String,
) -> Result<PathBuf, ServiceError> {
    if !valid_slug(slug) || !valid_bounded_id(run_id) {
        return Err(invalid_request());
    }
    registered_root(worktree_path, store, user_id).await
}

/// Create the review output location and report the exact input identity.
///
/// The returned revision and digest are read from disk, never from the caller,
/// so a review can only ever be attributed to content this machine actually
/// confirmed.
pub async fn prepare_plan_review_output(
    root: PathBuf,
    slug: String,
    run_id: String,
) -> Result<AIReviewPreparation, ServiceError> {
    tokio::task::spawn_blocking(move || {
        let (manifest, _) = read_current(&root, &slug).map_err(|_| disk_error())?;
        let directory = reviews_dir(&root, &slug, true).map_err(|_| disk_error())?;
        fsync_dir(&directory).map_err(|_| disk_error())?;
        Ok(AIReviewPreparation {
            relative_path: format!(".exec/{GOALS_DIR}/{slug}/reviews/{run_id}.json"),
            plan_revision_id: manifest.plan_revision_id,
            plan_digest: manifest.aggregate_digest,
        })
    })
    .await
    .map_err(|_| ServiceError::internal())?
}

/// Exactly what one reviewer's output must claim to be accepted.
///
/// Grouped rather than passed loose because these five values are one fact -
/// the input this run was given - and separating them is how a caller ends up
/// validating a reviewer's output against another reviewer's identity.
#[derive(Debug, Clone)]
pub struct PlanReviewExpectation {
    pub plan_revision_id: String,
    pub plan_digest: String,
    pub harness_id: String,
    pub model_id: String,
    /// This run's own allotment, never the batch ceiling.
    pub comment_limit: usize,
}

/// One reviewer's validated output, read from disk.
///
/// Returns the reason code on every failure path so the coordinator can settle
/// the run with a stable, non-sensitive code instead of turning arbitrary
/// harness output into user-facing text.
pub async fn read_plan_review_output(
    root: PathBuf,
    slug: String,
    run_id: String,
    expected: PlanReviewExpectation,
) -> Result<(String, Vec<AIReviewCommentPayload>), &'static str> {
    tokio::task::spawn_blocking(move || {
        let path = reviews_dir(&root, &slug, false)
            .map_err(|_| "output_unreadable")?
            .join(format!("{run_id}.json"));
        let bytes = read_bounded(&path, MAX_AI_REVIEW_BYTES).map_err(|error| {
            if error.kind() == io::ErrorKind::InvalidData {
                "output_too_large"
            } else {
                "output_unreadable"
            }
        })?;
        validate_ai_review_within(
            &bytes,
            &expected.plan_revision_id,
            &expected.plan_digest,
            &expected.harness_id,
            &expected.model_id,
            expected.comment_limit,
        )
    })
    .await
    .unwrap_or(Err("output_unreadable"))
}

/// Erase one reviewer's raw output, reporting whether it is actually gone.
///
/// Raw harness output is never retained past ingestion: it is untrusted, it is
/// unbounded in content, and everything worth keeping has already been
/// validated into bounded comments. A missing file is success, because the goal
/// is absence rather than deletion - but a file that could not be removed is a
/// failure the caller must not paper over by retiring its recovery journal.
pub async fn discard_plan_review_output(root: PathBuf, slug: String, run_id: String) -> bool {
    tokio::task::spawn_blocking(move || {
        let Ok(directory) = reviews_dir(&root, &slug, false) else {
            // No reviews directory means no raw output to erase.
            return true;
        };
        match fs::remove_file(directory.join(format!("{run_id}.json"))) {
            Ok(()) => true,
            Err(error) => error.kind() == io::ErrorKind::NotFound,
        }
    })
    .await
    .unwrap_or(false)
}

/// Erase raw review output that no run in this batch owns.
///
/// A run settled from outside its own task - Stop on a queued reviewer, or
/// recovery after a restart - cannot locate its raw output, because the journal
/// deliberately holds no source path. This is where that is put right: the next
/// review of the same plan knows the directory, so it removes every result file
/// that does not belong to the batch about to start and reports which runs
/// those were, so their journal rows can finally be retired.
pub async fn discard_foreign_plan_review_outputs(
    root: PathBuf,
    slug: String,
    keep: Vec<String>,
) -> Vec<String> {
    tokio::task::spawn_blocking(move || {
        let Ok(directory) = reviews_dir(&root, &slug, false) else {
            return Vec::new();
        };
        let Ok(entries) = fs::read_dir(&directory) else {
            return Vec::new();
        };
        let mut removed = Vec::new();
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            // Only this batch's own result documents. A mediated proposal lives
            // in the same directory under a different suffix and is a person's
            // pending work, not an abandoned artifact.
            let Some(run_id) = name.strip_suffix(".json") else {
                continue;
            };
            if run_id.ends_with(".proposed") || keep.iter().any(|kept| kept == run_id) {
                continue;
            }
            if fs::remove_file(entry.path()).is_ok() {
                removed.push(run_id.to_string());
            }
        }
        removed
    })
    .await
    .unwrap_or_default()
}
