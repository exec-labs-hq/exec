use std::path::Path;
use std::time::{Duration, Instant};

use crate::operation::{
    policy::OperationPolicy,
    process::{self, ProcessFailureKind, ProcessSpec},
};
use crate::reliability::ServiceError;

#[derive(Clone)]
pub(super) struct Budget(Instant);
impl Budget {
    pub fn new() -> Self {
        Self(Instant::now() + Duration::from_secs(30))
    }
    pub fn policy(&self) -> Result<OperationPolicy, ServiceError> {
        let remaining = self.0.saturating_duration_since(Instant::now());
        if remaining < Duration::from_secs(1) {
            return Err(ServiceError::new(
                "hosting_deadline_elapsed",
                "This hosting request took too long. Refresh and try again.",
                true,
            ));
        }
        Ok(OperationPolicy {
            inactivity_timeout: remaining.min(Duration::from_secs(12)),
            hard_timeout: remaining,
            cancel_grace: Duration::from_secs(1),
            cleanup_timeout: Duration::from_secs(2),
        })
    }
}

pub(super) fn invalid() -> ServiceError {
    ServiceError::new(
        "invalid_input",
        "Check the pull request details and try again.",
        false,
    )
}
pub(super) fn unavailable() -> ServiceError {
    ServiceError::new(
        "github_unavailable",
        "Couldn't reach GitHub. Check your connection and try again.",
        true,
    )
}

pub(super) async fn gh(
    root: &Path,
    args: Vec<String>,
    budget: &Budget,
) -> Result<String, ServiceError> {
    let (output, truncated) = gh_excerpt(root, args, budget).await?;
    if truncated {
        return Err(ServiceError::new(
            "github_response_too_large",
            "This GitHub response is too large. Open the pull request on GitHub to continue.",
            false,
        ));
    }
    Ok(output)
}

pub(super) async fn gh_excerpt(
    root: &Path,
    args: Vec<String>,
    budget: &Budget,
) -> Result<(String, bool), ServiceError> {
    let spec = ProcessSpec::new("gh", budget.policy()?)
        .args(args)
        .cwd(root)
        .env("GH_HOST", "github.com")
        .env("GH_PROMPT_DISABLED", "1")
        .env("GH_PAGER", "cat")
        .env("GH_BROWSER", "false")
        .output_limit_bytes(8 * 1024 * 1024);
    match process::run(spec, None).await {
        Ok(output) => Ok((output.stdout, output.stdout_truncated)),
        Err(failure) => {
            let private = failure
                .output
                .as_ref()
                .map(|o| o.stderr.as_str())
                .unwrap_or("");
            if failure.kind == ProcessFailureKind::Spawn {
                Err(ServiceError::new(
                    "github_cli_missing",
                    "Install GitHub CLI and run gh auth login to connect pull requests.",
                    false,
                ))
            } else if matches!(
                failure.kind,
                ProcessFailureKind::HardTimeout
                    | ProcessFailureKind::InactivityTimeout
                    | ProcessFailureKind::Cancelled
                    | ProcessFailureKind::Termination
            ) {
                Err(ServiceError::new(
                    "github_timeout",
                    "GitHub took too long to respond. Refresh to check the latest state.",
                    true,
                ))
            } else if private.contains("gh auth login") || private.contains("HTTP 401") {
                Err(ServiceError::new(
                    "github_sign_in",
                    "Run gh auth login to connect your GitHub account, then try again.",
                    false,
                ))
            } else if private.contains("HTTP 403") {
                Err(ServiceError::new("github_permission", "Your GitHub account cannot perform this action. Check repository access and try again.", false))
            } else if private.contains("HTTP 404") {
                Err(ServiceError::new(
                    "github_not_found",
                    "This GitHub item is unavailable. Refresh and check your repository access.",
                    false,
                ))
            } else if private.contains("HTTP 409")
                || private.contains("HTTP 422")
                || private.contains("HTTP 405")
            {
                Err(ServiceError::new("github_action_blocked", "GitHub couldn't apply this action. Refresh the pull request and check its requirements before trying again.", false))
            } else {
                Err(unavailable())
            }
        }
    }
}

pub(super) async fn api(
    root: &Path,
    method: &str,
    endpoint: &str,
    payload: Option<&serde_json::Value>,
    budget: &Budget,
) -> Result<serde_json::Value, ServiceError> {
    use std::io::Write;
    let mut args = vec![
        "api".into(),
        "--hostname".into(),
        "github.com".into(),
        "--method".into(),
        method.into(),
        endpoint.into(),
    ];
    let mut input = None;
    if let Some(payload) = payload {
        let mut file = tempfile::NamedTempFile::new().map_err(|_| unavailable())?;
        serde_json::to_writer(file.as_file_mut(), payload).map_err(|_| invalid())?;
        file.flush().map_err(|_| unavailable())?;
        args.extend(["--input".into(), file.path().to_string_lossy().into_owned()]);
        input = Some(file);
    }
    let mutating = method != "GET"
        && (endpoint != "graphql"
            || payload
                .and_then(|v| v["query"].as_str())
                .is_some_and(|q| q.trim_start().starts_with("mutation")));
    let text = gh(root, args, budget)
        .await
        .map_err(|error| mutation_error(error, mutating))?;
    drop(input);
    if text.trim().is_empty() {
        return Ok(serde_json::json!({}));
    }
    let value: serde_json::Value =
        serde_json::from_str(&text).map_err(|_| mutation_error(unavailable(), mutating))?;
    if value.get("errors").is_some() {
        return Err(mutation_error(unavailable(), mutating));
    }
    Ok(value)
}

pub(super) fn mutation_error(error: ServiceError, mutating: bool) -> ServiceError {
    if mutating && matches!(error.code.as_str(), "github_unavailable" | "github_timeout") {
        ServiceError::new(
            "github_outcome_unknown",
            "GitHub may have completed this action. Refresh and check before trying again.",
            false,
        )
    } else {
        error
    }
}
