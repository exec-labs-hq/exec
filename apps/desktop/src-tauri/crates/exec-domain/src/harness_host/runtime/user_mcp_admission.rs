//! A configured tool never widens a delegated, automated, or read-only agent's authority.
use super::*;

pub(super) async fn configuration(
    runtime: &Arc<HarnessHostRuntime>,
    user: &str,
    conversation: &str,
    harness: &str,
    policy: &Option<protocol::HarnessFilePolicy>,
    explicit_grant: bool,
    caller: Option<UserMcpCaller>,
) -> Result<Option<String>, ServiceError> {
    if explicit_grant || matches!(policy, Some(protocol::HarnessFilePolicy::ReadOnly)) {
        return Ok(None);
    }
    let Some(caller) = caller else {
        return Ok(None);
    };
    let (user, conversation, harness) =
        (user.to_owned(), conversation.to_owned(), harness.to_owned());
    let runtime = runtime.clone();
    tokio::task::spawn_blocking(move || {
        if !caller.valid() {
            return Err(caller_unavailable());
        }
        let admitted = eligible(&runtime.store, &user, &conversation)?;
        if !admitted {
            return Ok(None);
        }
        let config = super::user_mcp::config(runtime.secrets.as_ref(), &user, &harness)?;
        if !caller.valid() || !eligible(&runtime.store, &user, &conversation)? {
            return Err(caller_unavailable());
        }
        Ok(config)
    })
    .await
    .map_err(|_| ServiceError::internal())?
}
/// A remote caller cannot reuse a person's already connected tool-bearing agent.
pub fn require_caller(
    store: &Store,
    user: &str,
    conversation: &str,
    caller: Option<&UserMcpCaller>,
) -> Result<(), ServiceError> {
    if caller.is_some_and(UserMcpCaller::valid) {
        return Ok(());
    }
    let marked: bool = store.lock_connection().map_err(|_| ServiceError::internal())?
        .query_row("SELECT EXISTS(SELECT 1 FROM user_mcp_conversations WHERE conversation_id=?1 AND user_id=?2)",
            [conversation, user], |row| row.get(0)).map_err(|_| ServiceError::internal())?;
    if marked {
        return Err(caller_unavailable());
    }
    Ok(())
}
fn caller_unavailable() -> ServiceError {
    ServiceError::new(
        "not_allowed",
        "Open this chat in Exec to use its connected tools.",
        false,
    )
}
/// Conversation `c` is not personal and was never adopted by automation, a worker or an external client.
/// Marking and later admission both use this one definition so they cannot drift apart.
pub(super) const PERSON_OWNED: &str = "c.purpose IS NULL AND NOT EXISTS(SELECT 1 FROM orchestration_worker_attempts AS a JOIN orchestration_workers AS w ON w.id=a.worker_id JOIN runs AS r ON r.id=w.run_id
        WHERE a.child_conversation_id=c.id AND (w.parent_worker_id IS NOT NULL OR r.trigger<>'chat'))
    AND NOT EXISTS(SELECT 1 FROM runs AS r WHERE r.parent_conversation_id=c.id AND r.trigger<>'chat')
    AND NOT EXISTS(SELECT 1 FROM mcp_conversation_capabilities AS cap WHERE cap.conversation_id=c.id AND cap.external_session_id IS NOT NULL)";

pub(super) fn eligible(
    store: &Store,
    user: &str,
    conversation: &str,
) -> Result<bool, ServiceError> {
    store.lock_connection().map_err(|_| ServiceError::internal())?
            .query_row(&format!("SELECT EXISTS(SELECT 1 FROM conversations AS c JOIN threads AS t ON t.id=c.thread_id WHERE c.id=?1 AND c.user_id=?2 AND c.deleted_at IS NULL AND t.loop_id IS NULL
                AND EXISTS(SELECT 1 FROM user_mcp_conversations AS owner WHERE owner.conversation_id=c.id AND owner.user_id=c.user_id)
                AND {PERSON_OWNED})"),
                [conversation, user], |row| row.get(0)).map_err(|_| ServiceError::internal())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::orchestration::message_fixture::swarm;
    #[test]
    fn user_mcp_admission_allows_persons_chat_but_not_automated_roots_or_workers() {
        let fixture = swarm();
        assert!(!eligible(&fixture.store, "user-1", "conversation-1").unwrap());
        fixture
            .store
            .lock_connection()
            .unwrap()
            .execute(
                "INSERT INTO user_mcp_conversations VALUES('conversation-1','user-1')",
                [],
            )
            .unwrap();
        assert!(eligible(&fixture.store, "user-1", "conversation-1").unwrap());
        assert!(!eligible(&fixture.store, "other", "conversation-1").unwrap());
        fixture
            .store
            .lock_connection()
            .unwrap()
            .execute(
                "UPDATE runs SET trigger='manual' WHERE id=?1",
                [&fixture.run_id],
            )
            .unwrap();
        assert!(!eligible(&fixture.store, "user-1", "conversation-1").unwrap());
        fixture
            .store
            .lock_connection()
            .unwrap()
            .execute(
                "UPDATE runs SET trigger='chat' WHERE id=?1",
                [&fixture.run_id],
            )
            .unwrap();
        let db = fixture.store.lock_connection().unwrap();
        db.execute_batch("INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at)
            VALUES('worker-chat','thread-1','user-1','Worker','codex','generated',1,1);").unwrap();
        db.execute("INSERT INTO orchestration_worker_attempts(worker_id,generation,candidate_position,interface_mode,harness_id,child_conversation_id,state,may_have_mutated,started_at_ms)
            VALUES(?1,1,0,'managed','codex','worker-chat','running',0,1)", [&fixture.a.id]).unwrap();
        db.execute("INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('other','other@example.com',1,1)", []).unwrap();
        db.execute("UPDATE user_mcp_conversations SET user_id='other' WHERE conversation_id='conversation-1'", []).unwrap();
        drop(db);
        assert!(!eligible(&fixture.store, "user-1", "conversation-1").unwrap());
        assert!(!eligible(&fixture.store, "user-1", "worker-chat").unwrap());
        fixture
            .store
            .lock_connection()
            .unwrap()
            .execute(
                "UPDATE orchestration_workers SET parent_worker_id=NULL WHERE run_id=?1",
                [&fixture.run_id],
            )
            .unwrap();
        fixture
            .store
            .lock_connection()
            .unwrap()
            .execute("DELETE FROM runs WHERE id=?1", [&fixture.run_id])
            .unwrap();
        assert!(!eligible(&fixture.store, "user-1", "worker-chat").unwrap());
    }
    #[test]
    fn user_mcp_automated_adoption_permanently_revokes_owner_marker() {
        let fixture = swarm();
        let db = fixture.store.lock_connection().unwrap();
        db.execute(
            "INSERT INTO user_mcp_conversations VALUES('conversation-1','user-1')",
            [],
        )
        .unwrap();
        db.execute(
            "UPDATE runs SET trigger='manual' WHERE id=?1",
            [&fixture.run_id],
        )
        .unwrap();
        let markers: i64 = db
            .query_row("SELECT COUNT(*) FROM user_mcp_conversations", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(markers, 0);
        db.execute(
            "UPDATE orchestration_workers SET parent_worker_id=NULL WHERE run_id=?1",
            [&fixture.run_id],
        )
        .unwrap();
        db.execute("DELETE FROM runs WHERE id=?1", [&fixture.run_id])
            .unwrap();
        drop(db);
        assert!(!eligible(&fixture.store, "user-1", "conversation-1").unwrap());
    }

    #[test]
    fn user_mcp_marked_chat_cannot_be_resumed_by_non_native_caller() {
        let fixture = swarm();
        fixture
            .store
            .lock_connection()
            .unwrap()
            .execute(
                "INSERT INTO user_mcp_conversations VALUES('conversation-1','user-1')",
                [],
            )
            .unwrap();
        assert!(require_caller(&fixture.store, "user-1", "conversation-1", None).is_err());
        assert!(require_caller(
            &fixture.store,
            "user-1",
            "conversation-1",
            Some(&UserMcpCaller::new(|| true))
        )
        .is_ok());
    }
    #[test]
    fn user_mcp_worker_adoption_is_permanent_and_marker_requires_matching_owner() {
        let fixture = swarm();
        let db = fixture.store.lock_connection().unwrap();
        db.execute_batch("INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('other','other@example.com',1,1);
            INSERT INTO user_mcp_conversations VALUES('conversation-1','other');").unwrap();
        drop(db);
        assert!(!eligible(&fixture.store, "user-1", "conversation-1").unwrap());
        let db = fixture.store.lock_connection().unwrap();
        db.execute("UPDATE user_mcp_conversations SET user_id='user-1'", [])
            .unwrap();
        // An existing owner's chat is adopted as a delegated worker after creation.
        db.execute("INSERT INTO orchestration_worker_attempts(worker_id,generation,candidate_position,interface_mode,harness_id,child_conversation_id,state,may_have_mutated,started_at_ms)
            VALUES(?1,1,0,'managed','codex','conversation-1','running',0,1)", [&fixture.a.id]).unwrap();
        let markers: i64 = db
            .query_row("SELECT COUNT(*) FROM user_mcp_conversations", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(markers, 0);
        db.execute(
            "UPDATE orchestration_workers SET parent_worker_id=NULL WHERE run_id=?1",
            [&fixture.run_id],
        )
        .unwrap();
        db.execute("DELETE FROM runs WHERE id=?1", [&fixture.run_id])
            .unwrap();
        drop(db);
        assert!(!eligible(&fixture.store, "user-1", "conversation-1").unwrap());
    }
}

#[cfg(test)]
#[path = "user_mcp_snapshot_tests.rs"]
mod snapshot_tests;
