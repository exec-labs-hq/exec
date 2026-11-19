use std::collections::VecDeque;
use std::future::Future;
use std::pin::Pin;
use std::sync::Mutex;

use std::collections::BTreeSet;

use super::{get_skill, list_skill_summaries, preview_of, skill_bodies, SkillReads};
use crate::cloud_api::{CloudGateway, Request};
use crate::reliability::ServiceError;

const ORG: &str = "org_abc123";

/// Answers queued responses in order and records `path?query` of every request.
struct Gateway {
    responses: Mutex<VecDeque<Result<Vec<u8>, ServiceError>>>,
    seen: Mutex<Vec<String>>,
}

impl Gateway {
    fn new(responses: Vec<Result<Vec<u8>, ServiceError>>) -> Self {
        Self {
            responses: Mutex::new(responses.into()),
            seen: Mutex::new(Vec::new()),
        }
    }
    fn seen(&self) -> Vec<String> {
        self.seen.lock().unwrap().clone()
    }
}

impl CloudGateway for Gateway {
    fn send_bytes<'a>(
        &'a self,
        request: Request<'a>,
    ) -> Pin<Box<dyn Future<Output = Result<Vec<u8>, ServiceError>> + Send + 'a>> {
        let query: Vec<String> = request
            .query
            .iter()
            .map(|(k, v)| format!("{k}={v}"))
            .collect();
        self.seen.lock().unwrap().push(format!(
            "{}?{}",
            request.segments.join("/"),
            query.join("&")
        ));
        let next = self
            .responses
            .lock()
            .unwrap()
            .pop_front()
            .expect("response");
        Box::pin(async move { next })
    }
}

fn ok(json: &str) -> Result<Vec<u8>, ServiceError> {
    Ok(json.as_bytes().to_vec())
}

fn err(code: &str) -> Result<Vec<u8>, ServiceError> {
    Err(ServiceError::new(code, "safe", false))
}

const ROW: &str =
    r#""id":"skill_1","name":"Review","slug":"review","createdAt":"t0","updatedAt":"t1""#;

#[tokio::test]
async fn summary_reads_ask_for_the_summary_view_and_never_need_a_body() {
    let gateway = Gateway::new(vec![ok(&format!(
        r#"{{"skills":[{{{ROW},"preview":"Review steps"}}]}}"#
    ))]);
    let skills = list_skill_summaries(&gateway, ORG, SkillReads::Summary)
        .await
        .unwrap();
    assert_eq!(skills[0].preview, "Review steps");
    assert_eq!(
        gateway.seen(),
        ["v1/organizations/org_abc123/orchestration/skills?projection=summary"]
    );
}

#[tokio::test]
async fn full_reads_keep_the_previous_request_and_derive_the_preview_locally() {
    let body = format!("\n \t\nFirst line\n{}", "x".repeat(900));
    let json = format!(
        r#"{{"skills":[{{{ROW},"body":{}}}]}}"#,
        serde_json::to_string(&body).unwrap()
    );
    let gateway = Gateway::new(vec![ok(&json)]);
    let skills = list_skill_summaries(&gateway, ORG, SkillReads::Full)
        .await
        .unwrap();
    assert_eq!(
        gateway.seen(),
        ["v1/organizations/org_abc123/orchestration/skills?"]
    );
    assert!(skills[0].preview.starts_with("First line\n"));
    assert_eq!(skills[0].preview.chars().count(), 512);
}

#[tokio::test]
async fn an_older_gateway_that_ignores_the_summary_view_still_lists() {
    let json = format!(r#"{{"skills":[{{{ROW},"body":"  Do the thing"}}]}}"#);
    let gateway = Gateway::new(vec![ok(&json)]);
    let skills = list_skill_summaries(&gateway, ORG, SkillReads::Summary)
        .await
        .unwrap();
    assert_eq!(skills[0].preview, "Do the thing");
}

#[test]
fn a_preview_never_splits_a_character() {
    let text = "é".repeat(600);
    assert_eq!(preview_of(&text).chars().count(), 512);
    assert_eq!(preview_of("   \n"), "");
}

#[tokio::test]
async fn one_body_is_fetched_by_id_when_the_gateway_has_the_detail_route() {
    let gateway = Gateway::new(vec![ok(&format!(r#"{{{ROW},"body":"All of it"}}"#))]);
    let skill = get_skill(&gateway, ORG, "skill_1", SkillReads::Summary)
        .await
        .unwrap();
    assert_eq!(skill.body, "All of it");
    assert_eq!(
        gateway.seen(),
        ["v1/organizations/org_abc123/orchestration/skills/skill_1?"]
    );
}

#[tokio::test]
async fn a_missing_skill_is_unavailable_without_listing_every_body() {
    let gateway = Gateway::new(vec![err("not_found")]);
    let error = get_skill(&gateway, ORG, "skill_9", SkillReads::Summary)
        .await
        .unwrap_err();
    assert_eq!(error.code, "skill_unavailable");
    assert_eq!(gateway.seen().len(), 1);
}

#[tokio::test]
async fn an_older_gateway_without_the_detail_route_falls_back_to_the_full_list() {
    let list = format!(r#"{{"skills":[{{{ROW},"body":"From the list"}}]}}"#);
    let gateway = Gateway::new(vec![err("cloud_request_failed"), ok(&list)]);
    let skill = get_skill(&gateway, ORG, "skill_1", SkillReads::Summary)
        .await
        .unwrap();
    assert_eq!(skill.body, "From the list");
    assert_eq!(gateway.seen().len(), 2);
}

#[tokio::test]
async fn other_failures_are_reported_and_never_trigger_a_second_request() {
    let gateway = Gateway::new(vec![err("signed_out")]);
    let error = get_skill(&gateway, ORG, "skill_1", SkillReads::Summary)
        .await
        .unwrap_err();
    assert_eq!(error.code, "signed_out");
    assert_eq!(gateway.seen().len(), 1);
}

#[tokio::test]
async fn the_disabled_mode_reads_only_the_full_list() {
    let list = format!(r#"{{"skills":[{{{ROW},"body":"Body"}}]}}"#);
    let gateway = Gateway::new(vec![ok(&list)]);
    let skill = get_skill(&gateway, ORG, "skill_1", SkillReads::Full)
        .await
        .unwrap();
    assert_eq!(skill.body, "Body");
    assert_eq!(
        gateway.seen(),
        ["v1/organizations/org_abc123/orchestration/skills?"]
    );
}

#[tokio::test]
async fn an_unknown_skill_in_the_full_list_is_unavailable() {
    let gateway = Gateway::new(vec![ok(r#"{"skills":[]}"#)]);
    let error = get_skill(&gateway, ORG, "skill_1", SkillReads::Full)
        .await
        .unwrap_err();
    assert_eq!(error.code, "skill_unavailable");
}

#[tokio::test]
async fn role_bodies_are_fetched_only_for_referenced_skills_and_skip_deleted_ones() {
    let gateway = Gateway::new(vec![
        ok(&format!(r#"{{{ROW},"body":"Kept"}}"#)),
        err("not_found"),
    ]);
    let wanted = BTreeSet::from(["skill_1", "skill_2"]);
    let bodies = skill_bodies(&gateway, ORG, &wanted, SkillReads::Summary)
        .await
        .unwrap();
    assert_eq!(bodies.len(), 1);
    assert_eq!(bodies["skill_1"], "Kept");
    assert_eq!(
        gateway.seen().len(),
        2,
        "one detail read per referenced skill"
    );
}

#[tokio::test]
async fn no_referenced_skill_means_no_request_and_the_disabled_mode_makes_one_list() {
    let gateway = Gateway::new(vec![]);
    let none = BTreeSet::new();
    assert!(skill_bodies(&gateway, ORG, &none, SkillReads::Summary)
        .await
        .unwrap()
        .is_empty());
    assert!(gateway.seen().is_empty());

    let list = format!(r#"{{"skills":[{{{ROW},"body":"Body"}}]}}"#);
    let gateway = Gateway::new(vec![ok(&list)]);
    let wanted = BTreeSet::from(["skill_1", "skill_2"]);
    let bodies = skill_bodies(&gateway, ORG, &wanted, SkillReads::Full)
        .await
        .unwrap();
    assert_eq!(bodies["skill_1"], "Body");
    assert_eq!(gateway.seen().len(), 1);
}
