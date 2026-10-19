use std::sync::Arc;

use super::super::index::{ProviderOutcome, ProviderReport};
use super::super::integrations::{EnabledIntegration, SessionSourceKind};
use super::super::types::{
    AgentSessionReason, CatalogStatus, CoverageState, RepositoryIdentity, ResumeAvailability,
    RowOrigin, MAX_SNAPSHOTS,
};
use super::pagination::encode_cursor;
use super::projection::status_of;
use super::*;

fn context(conversations: Vec<ExecConversationRow>) -> RefreshContext {
    let enabled_integrations = ["codex", "pi"]
        .into_iter()
        .map(|id| {
            let (session_source, usage_source) = super::super::integrations::capabilities(id);
            EnabledIntegration {
                id: id.to_string(),
                display_name: id.to_string(),
                session_source,
                usage_source,
            }
        })
        .collect();
    RefreshContext {
        key: SnapshotKey {
            user_id: "user-1".into(),
            repository_id: "repo-1".into(),
        },
        identity: RepositoryIdentity {
            device: 1,
            inode: 2,
        },
        home: std::env::temp_dir().join(format!("exec-catalog-{}", uuid::Uuid::new_v4().simple())),
        enabled_integrations,
        active_thread_id: Some("thread-1".into()),
        threads: vec![ThreadRef {
            thread_id: "thread-1".into(),
            worktree_path: std::env::temp_dir(),
        }],
        conversations,
        conversations_truncated: false,
        launchable_terminal_agents: vec!["antigravity".into()],
        launchable_managed_resume_providers: vec!["codex".into()],
    }
}

fn conversation(id: &str, native: Option<&str>, updated_at: i64) -> ExecConversationRow {
    ExecConversationRow {
        conversation_id: id.into(),
        thread_id: "thread-1".into(),
        title: format!("Conversation {id}"),
        harness_id: "codex".into(),
        native_session_id: native.map(|value| value.to_string()),
        updated_at,
    }
}

#[test]
fn pi_exec_conversation_merges_with_its_session_file_locator() {
    // Pi's transcript identifies this session by UUID, but its documented
    // resume RPC takes the session-file path. The path is what the Pi
    // adapter gives to Exec, so an Exec conversation must consume this
    // provider entry instead of appearing alongside it.
    let home =
        std::env::temp_dir().join(format!("exec-catalog-pi-{}", uuid::Uuid::new_v4().simple()));
    let worktree = home.join("worktree");
    let source = home.join(".pi/agent/sessions/project/session.jsonl");
    std::fs::create_dir_all(source.parent().expect("session parent")).expect("session directory");
    std::fs::create_dir_all(worktree.join(".git")).expect("worktree directory");
    std::fs::write(
            &source,
            format!(
                "{{\"type\":\"session\",\"version\":3,\"id\":\"01a07a41\",\"cwd\":\"{}\"}}\n{{\"type\":\"message\",\"message\":{{\"role\":\"user\",\"content\":\"Original Pi prompt\"}}}}\n",
                worktree.display()
            ),
        )
        .expect("Pi fixture");

    let mut refresh_context = context(vec![ExecConversationRow {
        conversation_id: "conversation-a".into(),
        thread_id: "thread-1".into(),
        title: "Continue from Codex: Codex 01a07a41.".into(),
        harness_id: "pi".into(),
        native_session_id: Some(source.display().to_string()),
        updated_at: 20,
    }]);
    refresh_context.home = home.clone();
    let identity =
        super::super::repository_match::resolve_identity(&worktree).expect("worktree identity");
    refresh_context.identity = identity;
    refresh_context.threads = vec![ThreadRef {
        thread_id: "thread-1".into(),
        worktree_path: worktree,
    }];

    let catalog = AgentSessionCatalog::new();
    let snapshot = catalog.refresh(refresh_context);

    let indexed_entry = catalog.index.entry(&source).expect("indexed Pi source");
    assert_eq!(indexed_entry.repository, Some(identity));
    assert_eq!(indexed_entry.resume_locator, source.display().to_string());
    let indexed = catalog.index.rows_for(identity);
    assert_eq!(indexed.len(), 1, "the Pi source belongs to this repository");

    assert_eq!(snapshot.rows.len(), 1, "one Pi session gets one row");
    assert_eq!(snapshot.rows[0].origin, RowOrigin::Exec);
    assert_eq!(
        snapshot.rows[0].source_path.as_deref(),
        Some(source.as_path())
    );

    let _ = std::fs::remove_dir_all(home);
}

#[test]
fn older_exec_rows_for_one_provider_session_are_not_repeated() {
    let catalog = AgentSessionCatalog::new();
    let snapshot = catalog.refresh(context(vec![
        conversation("newest", Some("same-session"), 200),
        conversation("older", Some("same-session"), 100),
    ]));

    assert_eq!(snapshot.rows.len(), 1);
    assert_eq!(snapshot.rows[0].conversation_id.as_deref(), Some("newest"));
}

#[test]
fn exec_conversations_are_listed_without_any_provider_files() {
    let catalog = AgentSessionCatalog::new();
    let snapshot = catalog.refresh(context(vec![
        conversation("a", Some("native-a"), 200),
        conversation("b", None, 100),
    ]));
    assert_eq!(snapshot.rows.len(), 2);
    assert!(snapshot
        .rows
        .iter()
        .all(|row| row.origin == RowOrigin::Exec));
    // Newest first.
    assert_eq!(snapshot.rows[0].conversation_id.as_deref(), Some("a"));
    assert_eq!(snapshot.status, CatalogStatus::Ready);
}

#[test]
fn a_disabled_exec_harness_cannot_bypass_the_settings_scope() {
    let catalog = AgentSessionCatalog::new();
    let mut hidden = conversation("hidden", None, 100);
    hidden.harness_id = "antigravity".into();

    let snapshot = catalog.refresh(context(vec![hidden]));

    assert!(snapshot.rows.is_empty());
    assert_eq!(snapshot.status, CatalogStatus::Empty);
}

#[test]
fn an_enabled_custom_exec_harness_keeps_its_settings_identity() {
    let catalog = AgentSessionCatalog::new();
    let mut custom = conversation("custom", None, 100);
    custom.harness_id = "terminal:custom:local_agent".into();
    let mut refresh = context(vec![custom]);
    refresh.enabled_integrations = vec![EnabledIntegration {
        id: "terminal:custom:local_agent".into(),
        display_name: "Local agent".into(),
        session_source: SessionSourceKind::Unsupported,
        usage_source: super::super::integrations::UsageSourceKind::Unsupported,
    }];

    let snapshot = catalog.refresh(refresh);

    assert_eq!(snapshot.rows.len(), 1);
    assert_eq!(
        snapshot.rows[0].integration_id,
        "terminal:custom:local_agent"
    );
    assert_eq!(
        page(&snapshot, None, Some(1)).rows[0].agent_id,
        "terminal:custom:local_agent"
    );
    assert_eq!(snapshot.coverage[0].state, CoverageState::Ready);
}

#[test]
fn an_exec_conversation_without_a_provider_session_cannot_offer_terminal_resume() {
    let catalog = AgentSessionCatalog::new();
    let snapshot = catalog.refresh(context(vec![conversation("a", None, 1)]));
    assert_eq!(snapshot.rows[0].resume, ResumeAvailability::Unavailable);
    assert_eq!(
        snapshot.rows[0].resume_reason,
        Some(AgentSessionReason::ResumeUnsupported)
    );
}

#[test]
fn tokens_are_unique_and_scoped_to_their_snapshot() {
    let catalog = AgentSessionCatalog::new();
    let first = catalog.refresh(context(vec![conversation("a", None, 1)]));
    let token = first.rows[0].token.clone();
    assert!(first.row(&token).is_some());

    let second = catalog.refresh(context(vec![conversation("a", None, 1)]));
    assert!(
        second.row(&token).is_none(),
        "a stale token must not resolve"
    );
    assert_ne!(first.generation, second.generation);
}

#[test]
fn find_row_for_user_resolves_across_user_snapshots_but_refuses_other_users() {
    let catalog = AgentSessionCatalog::new();
    let mut first_ctx = context(vec![conversation("a", None, 1)]);
    first_ctx.key.user_id = "user-1".into();
    first_ctx.key.repository_id = "repo-a".into();
    let first = catalog.refresh(first_ctx);
    let token = first.rows[0].token.clone();

    // Resolves for user-1 across scopes
    let found = catalog.find_row_for_user("user-1", &token);
    assert!(found.is_some());
    assert_eq!(found.unwrap().1.token, token);

    // Refuses for another user
    let forbidden = catalog.find_row_for_user("user-2", &token);
    assert!(forbidden.is_none());
}

#[test]
fn only_the_newest_snapshots_are_retained() {
    let catalog = AgentSessionCatalog::new();
    for index in 0..(MAX_SNAPSHOTS + 3) {
        let mut context = context(vec![conversation("a", None, 1)]);
        context.key.repository_id = format!("repo-{index}");
        catalog.refresh(context);
    }
    let key = |repository: &str| SnapshotKey {
        user_id: "user-1".into(),
        repository_id: repository.into(),
    };
    assert!(catalog.snapshot(&key("repo-0")).is_none());
    assert!(catalog
        .snapshot(&key(&format!("repo-{}", MAX_SNAPSHOTS + 2)))
        .is_some());
}

#[test]
fn a_snapshot_is_never_served_to_another_account() {
    let catalog = AgentSessionCatalog::new();
    catalog.refresh(context(vec![conversation("a", None, 1)]));

    let other = SnapshotKey {
        user_id: "user-2".into(),
        repository_id: "repo-1".into(),
    };
    // The repository id is the same string for both accounts. Only the user
    // half of the key keeps one person's rows away from the next.
    assert!(catalog.snapshot(&other).is_none());

    let mine = SnapshotKey {
        user_id: "user-1".into(),
        repository_id: "repo-1".into(),
    };
    assert!(catalog.snapshot(&mine).is_some());
    catalog.forget_user("user-1");
    assert!(catalog.snapshot(&mine).is_none());
}

#[test]
fn a_second_refresh_that_arrived_during_the_first_adopts_its_result() {
    let catalog = Arc::new(AgentSessionCatalog::new());
    let first = catalog.refresh(context(vec![conversation("a", None, 1)]));
    // A caller whose request predates the published snapshot must rebuild;
    // one that arrives afterwards adopts it rather than walking every
    // provider directory again.
    let second = catalog.refresh(context(vec![conversation("a", None, 1)]));
    assert_ne!(first.generation, second.generation);
    let third = catalog.snapshot(&second.key).expect("published");
    assert_eq!(third.generation, second.generation);
}

#[test]
fn a_store_that_had_to_truncate_is_reported_as_partial() {
    let catalog = AgentSessionCatalog::new();
    let mut context = context(vec![conversation("a", None, 1)]);
    context.conversations_truncated = true;
    let snapshot = catalog.refresh(context);
    assert_eq!(snapshot.status, CatalogStatus::Partial);
    assert_eq!(snapshot.reason, Some(AgentSessionReason::SourceLimited));
}

#[test]
fn paging_walks_the_snapshot_once_and_then_stops() {
    let catalog = AgentSessionCatalog::new();
    let rows: Vec<ExecConversationRow> = (0..7)
        .map(|index| conversation(&format!("c{index}"), None, 100 - index))
        .collect();
    let snapshot = catalog.refresh(context(rows));

    let first = page(&snapshot, None, Some(3));
    assert_eq!(first.rows.len(), 3);
    let cursor = first.next_cursor.clone().expect("more pages");
    let second = page(&snapshot, Some(&cursor), Some(3));
    assert_eq!(second.rows.len(), 3);
    let third = page(&snapshot, second.next_cursor.as_deref(), Some(3));
    assert_eq!(third.rows.len(), 1);
    assert!(third.next_cursor.is_none());
}

#[test]
fn a_cursor_from_a_replaced_generation_reports_the_change() {
    let catalog = AgentSessionCatalog::new();
    let first = catalog.refresh(context(vec![conversation("a", None, 1)]));
    let stale = encode_cursor(first.generation.wrapping_sub(1), 0);
    let result = page(&first, Some(&stale), Some(10));
    assert_eq!(result.status, CatalogStatus::Changed);
    assert_eq!(result.reason, Some(AgentSessionReason::CatalogChanged));
    assert!(result.rows.is_empty());
}

#[test]
fn a_malformed_cursor_is_refused_rather_than_reset_to_page_one() {
    let catalog = AgentSessionCatalog::new();
    let snapshot = catalog.refresh(context(vec![conversation("a", None, 1)]));
    for cursor in ["", "abc", "1", ":", "9:notanumber", &"9".repeat(200)] {
        let result = page(&snapshot, Some(cursor), Some(10));
        assert_eq!(result.status, CatalogStatus::Changed, "cursor {cursor:?}");
    }
}

#[test]
fn an_empty_repository_is_empty_and_not_failed() {
    let catalog = AgentSessionCatalog::new();
    let snapshot = catalog.refresh(context(Vec::new()));
    assert_eq!(snapshot.status, CatalogStatus::Empty);
    assert!(snapshot.reason.is_none());
}

#[test]
fn truncation_is_reported_rather_than_silent() {
    let (status, reason) = status_of(
        &[ProviderReport {
            provider_id: "codex",
            outcome: ProviderOutcome::Complete,
            examined: 1,
            parsed: 1,
            admitted: 1,
            omitted: 0,
        }],
        false,
        true,
    );
    assert_eq!(status, CatalogStatus::Partial);
    assert_eq!(reason, Some(AgentSessionReason::SourceLimited));
}

#[test]
fn one_failed_provider_leaves_the_others_usable() {
    let (status, reason) = status_of(
        &[
            ProviderReport {
                provider_id: "codex",
                outcome: ProviderOutcome::Complete,
                examined: 3,
                parsed: 1,
                admitted: 1,
                omitted: 0,
            },
            ProviderReport {
                provider_id: "pi",
                outcome: ProviderOutcome::Failed(AgentSessionReason::SourcePermissionDenied),
                examined: 0,
                parsed: 0,
                admitted: 0,
                omitted: 0,
            },
        ],
        false,
        false,
    );
    assert_eq!(status, CatalogStatus::Partial);
    assert_eq!(reason, Some(AgentSessionReason::SourcePermissionDenied));
}

#[test]
fn an_uninstalled_provider_never_produces_an_error_banner() {
    let (status, reason) = status_of(
        &[ProviderReport {
            provider_id: "claude_code",
            outcome: ProviderOutcome::Absent,
            examined: 0,
            parsed: 0,
            admitted: 0,
            omitted: 0,
        }],
        true,
        false,
    );
    assert_eq!(status, CatalogStatus::Empty);
    assert!(reason.is_none());
}
