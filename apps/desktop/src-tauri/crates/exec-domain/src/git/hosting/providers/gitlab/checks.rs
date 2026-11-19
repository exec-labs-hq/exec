use super::super::super::checks::PullRequestCheckLogRequest;
use super::super::{client::Client, identity::ProviderRepository};
use super::{normalize, support::*};
use crate::reliability::ServiceError;
use serde_json::{json, Value};

pub(super) async fn verify_pipeline(
    client: &Client,
    number: u64,
    run: u64,
    current: &Value,
) -> Result<(), ServiceError> {
    if run == 0 || run > 9_007_199_254_740_991 {
        return Err(invalid());
    }
    for page in 1..=100 {
        let response = client
            .request(
                "GET",
                &list(&format!("merge_requests/{number}/pipelines"), page),
                None,
            )
            .await?;
        let rows = array(&response)?;
        if let Some(pipeline) = rows
            .iter()
            .find(|pipeline| pipeline["id"].as_u64() == Some(run))
        {
            if pipeline["sha"] != current["sha"] {
                return Err(ServiceError::new(
                    "provider_head_changed",
                    "This pipeline belongs to an older revision. Refresh the merge request.",
                    true,
                ));
            }
            return Ok(());
        }
        if rows.len() < 100 {
            return Err(ServiceError::new(
                "provider_check_missing",
                "This pipeline is not part of the merge request. Refresh its checks.",
                false,
            ));
        }
    }
    Err(unsupported(
        "This merge request has too many pipelines to search here. Open its checks on GitLab.",
    ))
}

pub async fn check_log(
    client: &Client,
    _repo: &ProviderRepository,
    request: &PullRequestCheckLogRequest,
) -> Result<Value, ServiceError> {
    let current = mr(client, request.number).await?;
    verify_pipeline(client, request.number, request.run_id, &current).await?;
    let response = client
        .request(
            "GET",
            &format!(
                "pipelines/{}/jobs?scope%5B%5D=failed&per_page=100",
                request.run_id
            ),
            None,
        )
        .await?;
    let jobs = array(&response)?;
    if jobs.is_empty() {
        return Ok(
            json!({"text":"This pipeline has no failed jobs with logs.","truncated":false,"state":"noFailedJobs"}),
        );
    }
    let mut output = String::new();
    let mut truncated = jobs.len() > 8;
    for job in jobs.iter().take(8) {
        let id = job["id"]
            .as_u64()
            .filter(|id| *id > 0)
            .ok_or_else(malformed)?;
        let (trace, trace_truncated) = client
            .request_text_excerpt("GET", &format!("jobs/{id}/trace"))
            .await?;
        truncated |= trace_truncated;
        output.push_str(&format!("{}\n", normalize::text(job, "name")));
        output.push_str(&trace);
        output.push('\n');
        if output.len() > 32_000 {
            truncated = true;
            break;
        }
    }
    let (text, clipped) = super::super::super::checks::excerpt(&output);
    Ok(json!({"text":text,"truncated":truncated||clipped}))
}
