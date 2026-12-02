use std::future::Future;
use std::pin::Pin;
use std::sync::Mutex;

use exec_domain::cloud_api::orchestration::{RoleCandidateInput, RoleInput};
use exec_domain::cloud_api::{CloudGateway, Request};
use exec_domain::orchestration::builtins::built_in_role;
use exec_domain::reliability::ServiceError;
use serde_json::json;

use super::{delete_role_with, save_role_with, RoleArgs, SaveRoleArgs};

#[derive(Default)]
struct RecordingGateway {
    calls: Mutex<Vec<(String, String)>>,
}

impl CloudGateway for RecordingGateway {
    fn send_bytes<'a>(
        &'a self,
        request: Request<'a>,
    ) -> Pin<Box<dyn Future<Output = Result<Vec<u8>, ServiceError>> + Send + 'a>> {
        let method = request.method.as_str().to_owned();
        let path = format!("/{}", request.segments.join("/"));
        self.calls
            .lock()
            .unwrap()
            .push((method.clone(), path.clone()));
        Box::pin(async move {
            if method == "PUT" && path.starts_with("/v1/orchestration/builtin-role-routes/") {
                let role_id = path.rsplit('/').next().unwrap();
                return Ok(serde_json::to_vec(&json!({
                    "roleId": role_id,
                    "candidates": [{
                        "position": 0,
                        "interfaceMode": "managed",
                        "harnessId": "codex",
                        "modelId": null,
                        "modelEffort": null
                    }]
                }))
                .unwrap());
            }
            if method == "DELETE" {
                return Ok(Vec::new()); // 204 No Content
            }
            Ok(serde_json::to_vec(&json!({
                "id": "role-custom-1",
                "builtIn": false,
                "slug": "custom-reader",
                "name": "Custom Reader",
                "summary": "Reads code",
                "instructions": "Inspect files",
                "mutationCapability": "read_only",
                "plannerCapability": false,
                "canDelegate": false,
                "skillId": null,
                "candidates": [{
                    "position": 0,
                    "interfaceMode": "managed",
                    "harnessId": "codex",
                    "modelId": null,
                    "modelEffort": null
                }]
            }))
            .unwrap())
        })
    }
}

fn input_from_builtin(role_id: &str, candidates: Vec<RoleCandidateInput>) -> RoleInput {
    let role = built_in_role(role_id).unwrap();
    RoleInput {
        id: Some(role.id),
        name: role.name,
        summary: role.summary,
        instructions: role.instructions,
        mutation_capability: role.mutation_capability,
        planner_capability: role.planner_capability,
        can_delegate: role.can_delegate,
        skill_id: role.skill_id,
        client_request_id: None,
        candidates,
    }
}

#[test]
fn save_builtin_route_marks_route_customized_and_delete_role_resets_builtin_planner() {
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let gateway = RecordingGateway::default();

    let saved = save_role_with(
        rt.handle(),
        &gateway,
        SaveRoleArgs {
            role: input_from_builtin(
                "builtin_planner",
                vec![RoleCandidateInput {
                    interface_mode: "managed".into(),
                    harness_id: "codex".into(),
                    model_id: None,
                    model_effort: None,
                }],
            ),
        },
    )
    .unwrap();
    assert_eq!(saved["routeCustomized"], json!(true));
    assert!(saved.get("routeDegraded").is_none());

    delete_role_with(
        rt.handle(),
        &gateway,
        RoleArgs {
            role_id: "builtin_planner".into(),
        },
    )
    .unwrap();
    delete_role_with(
        rt.handle(),
        &gateway,
        RoleArgs {
            role_id: "custom-role-uuid".into(),
        },
    )
    .unwrap();

    let calls = gateway.calls.lock().unwrap().clone();
    assert_eq!(
        calls,
        vec![
            (
                "PUT".into(),
                "/v1/orchestration/builtin-role-routes/builtin_planner".into()
            ),
            (
                "DELETE".into(),
                "/v1/orchestration/builtin-role-routes/builtin_planner".into()
            ),
            (
                "DELETE".into(),
                "/v1/orchestration/roles/custom-role-uuid".into()
            ),
        ]
    );
}

#[test]
fn read_only_roles_reject_opencode_and_terminal_candidates_before_network_calls() {
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let gateway = RecordingGateway::default();

    for invalid_candidate in [
        RoleCandidateInput {
            interface_mode: "managed".into(),
            harness_id: "opencode".into(),
            model_id: None,
            model_effort: None,
        },
        RoleCandidateInput {
            interface_mode: "terminal".into(),
            harness_id: "codex".into(),
            model_id: None,
            model_effort: None,
        },
    ] {
        // Built-in read-only role (`builtin_reviewer`)
        let err = save_role_with(
            rt.handle(),
            &gateway,
            SaveRoleArgs {
                role: input_from_builtin("builtin_reviewer", vec![invalid_candidate.clone()]),
            },
        )
        .unwrap_err();
        assert_eq!(err.code, "invalid_request");

        // Custom read-only role
        let custom_err = save_role_with(
            rt.handle(),
            &gateway,
            SaveRoleArgs {
                role: RoleInput {
                    id: None,
                    name: "Custom Reviewer".into(),
                    summary: "Reviews".into(),
                    instructions: "Read only".into(),
                    mutation_capability: "read_only".into(),
                    planner_capability: false,
                    can_delegate: false,
                    skill_id: None,
                    client_request_id: None,
                    candidates: vec![invalid_candidate],
                },
            },
        )
        .unwrap_err();
        assert_eq!(custom_err.code, "invalid_request");
    }

    assert!(
        gateway.calls.lock().unwrap().is_empty(),
        "rejected read-only candidates must never hit the cloud API"
    );
}
