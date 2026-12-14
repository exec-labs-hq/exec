use super::*;

#[allow(clippy::too_many_arguments)]
pub(super) async fn git_command(
    operations: &Arc<dyn Operations>,
    operation_id: &str,
    repo: Option<&Path>,
    args: Vec<OsString>,
    cancellation: Option<OperationCancellation>,
    operation_policy: policy::OperationPolicy,
    phase: &'static str,
    message: &'static str,
) -> Result<process::ProcessOutput, ProcessFailure> {
    let _ = operations.progress(operation_id, phase, message);
    let mut all_args = Vec::new();
    if let Some(repo) = repo {
        all_args.push(OsString::from("-C"));
        all_args.push(repo.as_os_str().to_owned());
    }
    all_args.extend(args);
    process::run(
        ProcessSpec::new("git", operation_policy)
            .args(all_args)
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GCM_INTERACTIVE", "Never")
            .env("GIT_SSH_COMMAND", "ssh -o BatchMode=yes")
            .on_progress(progress_callback(
                operations.clone(),
                operation_id.to_string(),
                phase,
                message,
            )),
        cancellation,
    )
    .await
}
