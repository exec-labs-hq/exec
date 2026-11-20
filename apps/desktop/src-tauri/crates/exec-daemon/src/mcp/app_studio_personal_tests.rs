//! A personal chat's own Canvas calls may name only its folder; nothing else widens (a child of `studio_tests`).
use exec_domain::orchestration::types::OrchestrationAccess;
use exec_domain::store::ledger::NewConversationBinding;
use exec_domain::store::mcp_capabilities::CapabilityGrant;
use exec_mcp_hub::{ConversationScope, Principal};
use serde_json::json;

use super::support::{lab, lab_with, Hello, Lab, NATIVE};

/// A personal chat with a live capability: its thread, folder and the principal its calls carry.
fn personal_chat(lab: &Lab) -> (String, String, Principal) {
    let services = &lab.daemon.services;
    let thread = uuid::Uuid::new_v4().to_string();
    let conversation = uuid::Uuid::new_v4().to_string();
    let created = services
        .tasks
        .create_personal_conversation(
            &services.store,
            NewConversationBinding {
                id: &conversation,
                thread_id: &thread,
                user_id: "user-1",
                title: "Chat",
                title_source: "generated",
                harness_id: "codex",
                selected_model_id: None,
                adapter_version: None,
                transcript_protocol: "v2",
                now: 2,
            },
        )
        .unwrap();
    let now = services.now_ms();
    let secret = services
        .store
        .issue_conversation_capability(
            "user-1",
            &thread,
            &conversation,
            &CapabilityGrant {
                run_id: None,
                orchestration: OrchestrationAccess::None,
                deadline_at_ms: now + 3_600_000,
            },
            now,
        )
        .unwrap();
    let scope = services
        .store
        .verify_conversation_capability(&secret, now)
        .unwrap()
        .expect("a live capability");
    let principal = Principal::Conversation(ConversationScope {
        user_id: scope.user_id,
        thread_id: scope.thread_id,
        conversation_id: scope.conversation_id,
        run_id: scope.run_id,
        orchestration: exec_mcp_hub::OrchestrationAccess::None,
        capability_id: scope.capability_id,
    });
    (thread, created.worktree_path, principal)
}

fn create_in(worktree: &str) -> serde_json::Value {
    json!({"create": {"title": "T", "worktree": worktree}})
}

#[test]
fn a_personal_chats_canvas_call_is_granted_its_own_folder_only() {
    let lab = lab();
    let (thread, folder, principal) = personal_chat(&lab);
    let _own = lab.hold("own", "canvas_open", principal.clone(), create_in(&folder));
    let granted = lab
        .authorize(NATIVE, json!({"call_id": "own", "worktree": folder}))
        .unwrap();
    assert_eq!(granted["thread_id"], json!(thread));
    assert_eq!(granted["worktree_path"], json!(folder));
    assert_eq!(granted["roots"], json!([folder]));
    // The same call can never name a project worktree, and a project call never names the folder.
    let _project = lab.hold(
        "project",
        "canvas_open",
        principal,
        create_in(&lab.worktree),
    );
    assert_eq!(
        lab.authorize(
            NATIVE,
            json!({"call_id": "project", "worktree": lab.worktree})
        ),
        Err("workspace_unavailable".into())
    );
    let _project_call = lab.hold(
        "p2",
        "canvas_open",
        lab.principal.clone(),
        create_in(&folder),
    );
    assert!(lab
        .authorize(NATIVE, json!({"call_id": "p2", "worktree": folder}))
        .is_err());
}

#[test]
fn the_unnarrowed_worktree_listing_and_an_archived_chat_never_include_the_personal_folder() {
    let lab = lab();
    let (thread, folder, principal) = personal_chat(&lab);
    let _list = lab.hold("list", "canvas_list", lab.principal.clone(), json!({}));
    let listed = lab.worktrees("list").unwrap();
    assert!(!listed.to_string().contains(&folder), "{listed}");
    let _own = lab.hold("own", "canvas_open", principal, create_in(&folder));
    lab.daemon
        .services
        .store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE conversations SET archived_at=9 WHERE thread_id=?1",
            [&thread],
        )
        .unwrap();
    assert!(lab
        .authorize(NATIVE, json!({"call_id": "own", "worktree": folder}))
        .is_err());
}

fn create_without_target() -> serde_json::Value {
    json!({"create": {"title": "QA layout"}})
}

#[test]
fn a_personal_chat_create_with_no_target_is_granted_its_own_folder() {
    // A personal chat's session announces no workspace, so native sends no create target.
    let lab = lab_with(Hello::Absent);
    let (thread, folder, principal) = personal_chat(&lab);
    let _own = lab.hold("own", "canvas_open", principal, create_without_target());
    let granted = lab.authorize(NATIVE, json!({"call_id": "own"})).unwrap();
    assert_eq!(granted["thread_id"], json!(thread));
    assert_eq!(granted["worktree_path"], json!(folder));
    assert_eq!(granted["roots"], json!([folder]));
}

#[test]
fn a_create_with_no_target_is_denied_for_project_foreign_and_archived_scopes() {
    // A personal chat's session announces no workspace, so native sends no create target.
    let lab = lab_with(Hello::Absent);
    let (thread, _folder, principal) = personal_chat(&lab);
    // A project chat names no personal folder, so there is nothing to derive.
    let _project = lab.hold(
        "project",
        "canvas_open",
        lab.principal.clone(),
        create_without_target(),
    );
    assert!(lab
        .authorize(NATIVE, json!({"call_id": "project"}))
        .is_err());
    // A personal call may not claim a path outside its folder, with or without the target.
    let _foreign = lab.hold(
        "foreign",
        "canvas_open",
        principal.clone(),
        create_in(&lab.foreign),
    );
    assert!(lab
        .authorize(
            NATIVE,
            json!({"call_id": "foreign", "worktree": lab.foreign})
        )
        .is_err());
    let _own = lab.hold("own", "canvas_open", principal, create_without_target());
    lab.daemon
        .services
        .store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE conversations SET archived_at=9 WHERE thread_id=?1",
            [&thread],
        )
        .unwrap();
    assert!(
        lab.authorize(NATIVE, json!({"call_id": "own"})).is_err(),
        "an archived chat derives no target"
    );
}

#[test]
fn private_canvas_retained_calls_keep_project_and_bots_in_separate_roots() {
    let lab = lab_with(Hello::Absent);
    let (bot_thread, bot_folder, bot) = personal_chat(&lab);
    let (_, another_folder, another) = personal_chat(&lab);
    let _create = lab.hold(
        "create",
        "canvas_open",
        bot.clone(),
        json!({"create":{"title":"Note","draft":true}}),
    );
    let _edit = lab.hold(
        "edit",
        "canvas_apply",
        bot.clone(),
        json!({"canvas":"cp_1","name":"edit_drawing"}),
    );
    let _list = lab.hold(
        "list",
        "canvas_list",
        bot.clone(),
        json!({"include_drafts":true}),
    );
    let _discover = lab.hold("discover", "canvas_tools", bot, json!({}));
    let _other = lab.hold(
        "another",
        "canvas_open",
        another,
        json!({"create":{"title":"Note","draft":true}}),
    );
    let _project = lab.hold(
        "project",
        "canvas_open",
        lab.principal.clone(),
        json!({"create":{"title":"Note","draft":true}}),
    );
    let create = |call_id| lab.authorize(NATIVE, json!({"call_id":call_id,"draft":true}));

    let listing = lab.worktrees("list").unwrap();
    assert_eq!(listing["allow_drafts"], true);
    assert_eq!(listing["worktrees"].as_array().unwrap().len(), 1);
    assert_eq!(listing["worktrees"][0]["worktree_path"], bot_folder);
    let discovery = lab.worktrees("discover").unwrap();
    assert_eq!(discovery["worktrees"], json!([]));
    assert_eq!(
        discovery["drawing"],
        json!({"reads":true,"writes":true,"history":true})
    );
    assert_eq!(create("create").unwrap()["roots"], json!([bot_folder]));
    assert_eq!(create("another").unwrap()["roots"], json!([another_folder]));
    assert_eq!(create("project").unwrap()["roots"], json!([lab.worktree]));
    assert!(lab
        .authorize(
            NATIVE,
            json!({"call_id":"create","draft":true,"worktree":lab.worktree})
        )
        .is_err());
    assert!(lab
        .authorize(
            "foreign-subscriber",
            json!({"call_id":"create","draft":true})
        )
        .is_err());
    assert!(lab.authorize(NATIVE, json!({"call_id":"create"})).is_err());
    assert!(lab
        .authorize(
            NATIVE,
            json!({"call_id":"edit","draft":true,"canvas":"cp_1","worktree":another_folder})
        )
        .is_err());
    assert_eq!(
        lab.authorize(
            NATIVE,
            json!({"call_id":"edit","draft":true,"canvas":"cp_1","worktree":bot_folder})
        )
        .unwrap()["roots"],
        json!([bot_folder])
    );
    lab.daemon
        .services
        .store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE conversations SET archived_at=9 WHERE thread_id=?1",
            [&bot_thread],
        )
        .unwrap();
    assert!(create("create").is_err());
    assert!(create("another").is_ok());
    assert_eq!(
        lab.worktrees("discover").unwrap()["drawing"],
        json!({"reads":false,"writes":false,"history":false}),
        "legacy targetless discovery stays available without any archived drawing capabilities"
    );
}
