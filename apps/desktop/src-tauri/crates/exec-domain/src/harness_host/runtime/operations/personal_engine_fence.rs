//! A prepared message cannot cross a later engine selection for the same durable bot.
use super::super::*;

pub(super) fn changed() -> ServiceError {
    ServiceError::new(
        "bot_engine_changed",
        "This bot's agent or model changed. Your draft was kept. Send it again when you're ready.",
        true,
    )
}

pub(super) fn validate_expected(
    runtime: &HarnessHostRuntime,
    user: &str,
    binding: &ConversationBinding,
    harness: Option<&str>,
    model: Option<&str>,
    generation: Option<i64>,
) -> Result<(), ServiceError> {
    if harness.is_some_and(|id| id != binding.harness_id)
        || (harness.is_some()
            && model.is_some()
            && binding.selected_model_id.is_some()
            && model != binding.selected_model_id.as_deref())
    {
        return Err(changed());
    }
    if let Some(generation) = generation {
        let state = runtime.state.lock().map_err(|_| ServiceError::internal())?;
        let current = match &*state {
            RuntimeState::Running { user_id, bridge } if user_id == user => {
                bridge.durable_ready(&binding.id)
            }
            _ => None,
        };
        if current.is_none_or(|ready| ready.binding.binding_generation != generation) {
            return Err(changed());
        }
    }
    Ok(())
}

pub(super) async fn validate_prepared(
    runtime: &Arc<HarnessHostRuntime>,
    user: &str,
    prepared: &ConversationBinding,
) -> Result<(), ServiceError> {
    let (store, owner, id) = (runtime.store.clone(), user.to_owned(), prepared.id.clone());
    let current = run_ledger(move || store.active_conversation_binding(&owner, &id))
        .await?
        .ok_or_else(changed)?;
    if current.harness_id != prepared.harness_id
        || current.selected_model_id != prepared.selected_model_id
        || current.native_session_id != prepared.native_session_id
        || current.adapter_version != prepared.adapter_version
    {
        return Err(changed());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::session_send_request_tests::{fixture, input, send};
    use super::*;
    use crate::harness_host::runtime::operations::session_send;
    use crate::harness_host::runtime::resume_harness_session_serialized;
    use std::sync::atomic::Ordering;

    fn command() -> super::super::session_interaction::SessionCommandInput {
        super::super::session_interaction::SessionCommandInput {
            conversation_id: "conversation-1".into(),
            command_id: "do".into(),
            command_slash: "/do".into(),
            argument_text: None,
            expected_harness_id: Some("codex".into()),
            expected_model_id: None,
            expected_binding_generation: Some(1),
        }
    }

    #[tokio::test]
    async fn personal_engine_command_shares_the_send_slot_before_recording_or_invoking() {
        let f = fixture(false);
        let _claim = f
            .runtime
            .claim_send("user-1", "conversation-1")
            .await
            .unwrap();
        let error = super::super::session_interaction::harness_session_invoke_command(
            f.runtime.clone(),
            "user-1".into(),
            command(),
        )
        .await
        .unwrap_err();
        assert_eq!(error.code, "conversation_busy");
        assert_eq!(f.count.load(Ordering::SeqCst), 0);
        let count: i64 = f
            .runtime
            .store
            .lock_connection()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM conversation_turns", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(count, 0);
    }

    #[tokio::test]
    async fn personal_engine_stale_command_is_refused_and_current_command_still_runs() {
        let f = fixture(false);
        let mut stale = command();
        stale.expected_binding_generation = Some(99);
        assert_eq!(
            super::super::session_interaction::harness_session_invoke_command(
                f.runtime.clone(),
                "user-1".into(),
                stale
            )
            .await
            .unwrap_err()
            .code,
            "bot_engine_changed"
        );
        assert_eq!(f.count.load(Ordering::SeqCst), 0);
        assert!(
            super::super::session_interaction::harness_session_invoke_command(
                f.runtime.clone(),
                "user-1".into(),
                command()
            )
            .await
            .is_ok()
        );
        assert_eq!(f.count.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn personal_engine_stale_harness_or_generation_is_refused_before_recording_or_sending() {
        for mismatch in ["harness", "generation"] {
            let f = fixture(false);
            let mut request = input();
            request.expected_harness_id = Some(
                if mismatch == "harness" {
                    "copilot"
                } else {
                    "codex"
                }
                .into(),
            );
            request.expected_binding_generation =
                Some(if mismatch == "generation" { 2 } else { 1 });
            let error = send(&f, request).await.unwrap_err();
            assert_eq!(error.code, "bot_engine_changed");
            assert_eq!(f.count.load(Ordering::SeqCst), 0);
            let count: i64 = f
                .runtime
                .store
                .lock_connection()
                .unwrap()
                .query_row("SELECT COUNT(*) FROM conversation_turns", [], |row| {
                    row.get(0)
                })
                .unwrap();
            assert_eq!(count, 0);
        }
    }

    #[tokio::test]
    async fn personal_engine_preparation_cannot_cross_a_later_engine_update() {
        let f = fixture(false);
        f.runtime
            .store
            .lock_connection()
            .unwrap()
            .execute_batch(
                "UPDATE threads SET kind='task',repository_id=NULL,branch='' WHERE id='thread-1';\
             UPDATE conversations SET purpose='personal' WHERE id='conversation-1';",
            )
            .unwrap();
        let binding = f
            .runtime
            .store
            .active_conversation_binding("user-1", "conversation-1")
            .unwrap()
            .unwrap();
        f.runtime
            .store
            .update_personal_engine("user-1", "conversation-1", "copilot", None)
            .unwrap();
        assert_eq!(
            validate_prepared(&f.runtime, "user-1", &binding)
                .await
                .unwrap_err()
                .code,
            "bot_engine_changed"
        );
        assert_eq!(f.count.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn resumed_personal_bot_accepts_send_with_its_resumed_binding_generation() {
        use crate::harness_host::runtime::operations::personal_bot::{self, PersonalBotCreate};
        let bot_id = "11111111-1111-4111-8111-111111111111";
        let directory = tempfile::tempdir().unwrap();
        let store = Arc::new(crate::store::tests::store_with_conversation());
        let runtime = Arc::new(HarnessHostRuntime::new(
            store.clone(),
            directory.path().join("artifacts"),
            None,
            "test".into(),
        ));
        let tasks = Arc::new(TaskService::new(directory.path().join("tasks")).unwrap());
        let created = personal_bot::create(
            runtime.clone(),
            tasks.clone(),
            "user-1".into(),
            PersonalBotCreate {
                source_thread_id: None,
                conversation_id: bot_id.into(),
                harness_id: "codex".into(),
                model_id: None,
                title: "Voice Bot".into(),
                description: String::new(),
                appearance: "mint".into(),
            },
        )
        .await
        .unwrap();
        assert!(created.ok);
        store
            .lock_connection()
            .unwrap()
            .execute(
                "UPDATE conversations SET native_session_id='native-1',adapter_version='test',state='idle' WHERE id=?1",
                [bot_id],
            )
            .unwrap();
        let worktree = store
            .thread("user-1", bot_id)
            .unwrap()
            .unwrap()
            .worktree_path;
        let resumed: SessionReadyResult = serde_json::from_value(serde_json::json!({
            "op":"session.ready","reused":false,
            "binding":{"sessionId":bot_id,"threadId":bot_id,"harnessId":"codex","nativeSessionId":"native-1",
                "modelId":null,"worktreePath":worktree,"adapterVersion":"test","bindingGeneration":2,"phase":"ready"},
            "capabilities":{"authentication":"both","modelSelection":"new_session","commandDiscovery":"dynamic",
                "executableCommands":true,"approvals":"native_interactive","persistentSessions":true,"interrupt":true,
                "questions":true,"pluginsOrExtensions":true,"terminalAssistantContract":"required","nativeReconciliation":"full"},
            "models":[],"commands":[]
        }))
        .unwrap();
        let (bridge, count) = crate::harness_host::bridge::scripted_response_bridge(vec![
            Ok(HarnessResponse::SessionReadyResult(resumed)),
            Ok(HarnessResponse::AcknowledgedResult(AcknowledgedResult {
                op: "acknowledged".into(),
                session_id: Some(bot_id.into()),
            })),
        ]);
        *runtime.state.lock().unwrap() = RuntimeState::Running {
            user_id: "user-1".into(),
            bridge,
        };
        let ready = resume_harness_session_serialized(
            runtime.clone(),
            tasks.clone(),
            "user-1".into(),
            bot_id.into(),
            None,
        )
        .await
        .unwrap();
        assert_eq!(ready.binding.binding_generation, 2);
        let mut request = input();
        request.conversation_id = bot_id.into();
        request.expected_harness_id = Some("codex".into());
        request.expected_binding_generation = Some(2);
        session_send::harness_session_send(
            session_send::SessionSendContext {
                runtime,
                user_id: "user-1".into(),
                tasks,
                sessions: crate::agent_sessions::AgentSessionService::new(),
                native_caller: None,
            },
            request,
        )
        .await
        .expect("a resumed personal bot must accept sends under its resumed binding generation");
        assert_eq!(count.load(Ordering::SeqCst), 2);
    }
}
