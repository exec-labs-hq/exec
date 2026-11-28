//! A client request ID scopes a durable purchase claim to the verified principal.
use std::sync::Arc;

use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use super::{parse, Start, Wire};
use crate::studio::{
    commands,
    deadline::Deadline,
    generation::job::Recheck,
    host::errors,
    state::{Project, StudioState},
    validation,
};

pub(super) fn valid_asset_request(wire: &Wire, count: u8) -> bool {
    if !wire.asset_only {
        return wire.request_id.is_none();
    }
    wire.request_id.as_deref().is_some_and(|id| {
        !id.is_empty()
            && id.len() <= 128
            && id
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"_-".contains(&byte))
    }) && wire.kind.is_some()
        && wire.media_kind() != "transcribe"
        && count == 1
        && wire.mode.as_deref().is_none_or(|mode| mode == "create")
        && wire.target.is_none()
        && wire.near.is_none()
        && wire.group.is_none()
        && wire.at.is_none()
        && wire.place.is_none()
        && (wire.media_kind() != "image" || wire.refs.as_ref().is_none_or(Vec::is_empty))
}

pub(in super::super) fn request_claim(
    user: &str,
    organization: Option<&str>,
    project_id: &str,
    start: &Start,
) -> Result<Option<Value>, ServiceError> {
    let Start::Fresh(request) = start else {
        return Ok(None);
    };
    if request.get("assetOnly").and_then(Value::as_bool) != Some(true) {
        return Ok(None);
    }
    let (wire, _) = parse(request)?;
    make_claim(
        user,
        organization,
        project_id,
        wire.request_id.as_deref().ok_or_else(errors::invalid)?,
        request,
    )
    .map(Some)
}

fn make_claim(
    user: &str,
    organization: Option<&str>,
    project_id: &str,
    request_id: &str,
    request: &Value,
) -> Result<Value, ServiceError> {
    let mut body = request.clone();
    body.as_object_mut()
        .ok_or_else(errors::invalid)?
        .remove("requestId");
    body.sort_all_objects();
    let key = json!([user, organization, project_id, request_id]);
    Ok(json!({
        "key": format!("{:x}", Sha256::digest(key.to_string())),
        "fingerprint": format!("{:x}", Sha256::digest(body.to_string())),
    }))
}

pub(in super::super) fn replay_output(reply: &Value) -> Result<Option<Value>, ServiceError> {
    let Some(replay) = reply.get("replay") else {
        return Ok(None);
    };
    let id = replay.as_str().ok_or_else(errors::unavailable)?;
    validation::id(id)?;
    Ok(Some(
        json!({"generationId":id,"placeholders":[],"filled":[]}),
    ))
}

pub(in super::super) async fn find_asset_replay(
    state: &Arc<StudioState>,
    project: &Arc<Project>,
    claim: &Value,
    recheck: Option<&Recheck>,
    deadline: Deadline,
) -> Result<Option<Value>, ServiceError> {
    // A replay may join an existing paid job even at the concurrency limit or during a
    // provider catalog outage. The serialized begin still makes the authoritative claim.
    let reply = commands::call_checked(
        state,
        project,
        "generation.asset_replay",
        json!({"projectId":project.id,"assetClaim":claim}),
        deadline,
        |deadline| async move {
            if let Some(recheck) = recheck {
                recheck(deadline).await?;
            }
            Ok(())
        },
    )
    .await
    .map_err(|failure| failure.error)?;
    replay_output(&reply)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn video_asset_claim_validation_and_fingerprint() {
        use super::super::parse;
        let request = json!({
            "assetOnly": true, "kind": "image", "prompt": "Paint a landscape",
            "requestId": "opening-v1", "params": {"seed": 12, "quality": "high"}
        });
        assert!(parse(&request).is_ok());
        for (field, value) in [
            ("requestId", json!("bad/id")),
            ("place", json!({"start":0})),
            ("count", json!(2)),
            ("refs", json!(["asset"])),
            ("kind", json!("transcribe")),
        ] {
            let mut invalid = request.clone();
            invalid[field] = value;
            assert!(parse(&invalid).is_err(), "accepted {field}");
        }
        let claim =
            make_claim("alice", Some("design"), "cp_scene", "opening-v1", &request).unwrap();
        let other_account =
            make_claim("bob", Some("design"), "cp_scene", "opening-v1", &request).unwrap();
        assert_ne!(claim["key"], other_account["key"]);
        let other_project =
            make_claim("alice", Some("design"), "cp_other", "opening-v1", &request).unwrap();
        assert_ne!(claim["key"], other_project["key"]);
        let request_in_different_order = json!({
            "prompt": "Paint a landscape", "assetOnly": true, "params": {"quality": "high", "seed": 12},
            "kind": "image", "requestId": "opening-v1"
        });
        assert_eq!(
            claim,
            make_claim(
                "alice",
                Some("design"),
                "cp_scene",
                "opening-v1",
                &request_in_different_order
            )
            .unwrap()
        );
        let mut changed = request;
        changed["prompt"] = json!("Paint an ocean");
        let changed_claim =
            make_claim("alice", Some("design"), "cp_scene", "opening-v1", &changed).unwrap();
        assert_eq!(claim["key"], changed_claim["key"]);
        assert_ne!(claim["fingerprint"], changed_claim["fingerprint"]);
    }
}
