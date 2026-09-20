use std::future::Future;
use std::pin::Pin;
use std::sync::Mutex;

use super::*;

#[derive(Debug, Eq, PartialEq)]
struct CapturedRequest {
    method: String,
    segments: Vec<String>,
    query: Vec<(String, String)>,
}

struct CapturingGateway {
    body: Vec<u8>,
    requests: Mutex<Vec<CapturedRequest>>,
}

impl CapturingGateway {
    fn with_body(body: &str) -> Self {
        Self {
            body: body.as_bytes().to_vec(),
            requests: Mutex::new(Vec::new()),
        }
    }

    fn request(&self) -> CapturedRequest {
        self.requests.lock().unwrap().pop().unwrap()
    }
}

impl CloudGateway for CapturingGateway {
    fn send_bytes<'a>(
        &'a self,
        request: Request<'a>,
    ) -> Pin<Box<dyn Future<Output = Result<Vec<u8>, ServiceError>> + Send + 'a>> {
        self.requests.lock().unwrap().push(CapturedRequest {
            method: request.method.as_str().to_string(),
            segments: request.segments.iter().map(ToString::to_string).collect(),
            query: request
                .query
                .iter()
                .map(|(name, value)| ((*name).to_string(), value.clone()))
                .collect(),
        });
        let body = self.body.clone();
        Box::pin(async move { Ok(body) })
    }
}

const GOAL_PAGE: &str = r#"
{
  "goals": [{
    "id": "goal_1",
    "organizationId": "org_acme",
    "cloudRepositoryId": "repo_1",
    "ownerUserId": "user_1",
    "key": "EXE-1",
    "slug": "reduce-flaky-tests",
    "title": "Reduce flaky tests",
    "objective": "Find and fix the flakiest test.",
    "origin": "schedule",
    "plan": {"id": "plan_1", "title": "Release checklist"},
    "priority": "high",
    "schedule": {"localTime": "09:00", "weekdays": 31, "timezone": "UTC"},
    "scheduleState": "enabled",
    "maxRunSeconds": 600,
    "version": 3,
    "createdAt": "2026-09-19T10:00:00Z",
    "updatedAt": "2026-09-19T11:00:00Z",
    "repositoryName": "vox",
    "canonicalRemote": "github.com/exec/vox",
    "repositoryOrigin": "remote",
    "latestRun": {
      "id": "run_1",
      "organizationId": "org_acme",
      "goalId": "goal_1",
      "goalVersion": 3,
      "attemptNo": 2,
      "trigger": "schedule",
      "phase": "running",
      "progressSummary": "Review the rollout checks.",
      "scheduledFor": "2026-09-19T09:00:00Z",
      "startedAt": "2026-09-19T09:01:00Z",
      "version": 4,
      "projectedAt": "2026-09-19T09:01:00Z",
      "createdAt": "2026-09-19T09:00:00Z"
    }
  }],
  "nextCursor": "cursor_2"
}
"#;

#[tokio::test]
async fn list_goals_uses_the_cloud_repository_id_and_bounded_page() {
    let gateway = CapturingGateway::with_body(GOAL_PAGE);
    let page = list_goals(
        &gateway,
        "org_acme",
        GoalListRequest {
            cloud_repository_id: Some("repo_1".into()),
            cursor: Some("cursor_1".into()),
            limit: Some(10_000),
        },
    )
    .await
    .unwrap();

    assert_eq!(page.goals.len(), 1);
    assert_eq!(page.goals[0].cloud_repository_id, "repo_1");
    assert_eq!(page.goals[0].latest_run.as_ref().unwrap().attempt_no, 2);
    assert_eq!(page.next_cursor.as_deref(), Some("cursor_2"));
    assert_eq!(
        gateway.request(),
        CapturedRequest {
            method: "GET".into(),
            segments: vec!["v1", "organizations", "org_acme", "goals"]
                .into_iter()
                .map(String::from)
                .collect(),
            query: vec![
                ("project".into(), "repo_1".into()),
                ("cursor".into(), "cursor_1".into()),
                ("limit".into(), "100".into()),
            ],
        }
    );
}

#[tokio::test]
async fn list_goals_refuses_unbounded_or_noncanonical_request_values() {
    let gateway = CapturingGateway::with_body(GOAL_PAGE);
    for request in [
        GoalListRequest {
            cloud_repository_id: Some("vox".into()),
            ..GoalListRequest::default()
        },
        GoalListRequest {
            cursor: Some("x".repeat(MAX_CURSOR_BYTES + 1)),
            ..GoalListRequest::default()
        },
    ] {
        let error = list_goals(&gateway, "org_acme", request).await.unwrap_err();
        assert_eq!(error.code, "invalid_request");
    }
    let error = list_goals(&gateway, "org_../../etc", GoalListRequest::default())
        .await
        .unwrap_err();
    assert_eq!(error.code, "invalid_request");
    assert!(gateway.requests.lock().unwrap().is_empty());
}

#[tokio::test]
async fn list_goals_refuses_a_projection_from_another_organization() {
    let gateway = CapturingGateway::with_body(&GOAL_PAGE.replace("org_acme", "org_other"));

    let error = list_goals(&gateway, "org_acme", GoalListRequest::default())
        .await
        .unwrap_err();

    assert_eq!(error.code, "cloud_response_invalid");
}

#[test]
fn cloud_goal_types_refuse_local_execution_fields() {
    let payload = GOAL_PAGE.replace("\"latestRun\": {", "\"workerCount\": 2, \"latestRun\": {");
    assert!(serde_json::from_str::<GoalPageEnvelope>(&payload).is_err());
}
