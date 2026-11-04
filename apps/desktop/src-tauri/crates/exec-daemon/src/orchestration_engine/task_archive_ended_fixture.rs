//! Actual owned ledger plus an attached scripted native Host, with an ended child.
use super::super::super::tests::{item, setup, Harness, NOW};
use exec_domain::harness_host::protocol::{
    AcknowledgedResult, HarnessFailure, HarnessFailureCode, HarnessRequest, HarnessResponse,
};
use exec_domain::harness_host::runtime::{
    test_support::{install_scripted_peer, RequestOperations},
    HarnessHostRuntime,
};
use exec_domain::orchestration::service::DelegateRequest;
use exec_domain::store::ledger::{
    AppendItem, ContentOrigin, ConversationState, ItemKind, ItemSource,
};
use exec_domain::tasks::{TaskArchiveCloseFuture, TaskArchiveLease, TaskArchiveSupervisor};
use std::sync::Arc;

pub struct Fixture {
    pub h: Harness,
    pub host: Arc<HarnessHostRuntime>,
    pub child: String,
    pub worker: String,
    personal: bool,
    _temporary: tempfile::TempDir,
}

impl Fixture {
    pub fn new(scope: &str) -> Self {
        let h = setup();
        let accepted = h
            .service
            .delegate(
                &h.root_conv,
                &DelegateRequest {
                    items: vec![item("ended", "Inspect the document")],
                    window: None,
                },
                NOW,
            )
            .unwrap();
        assert_eq!(h.engine.launch_pass(NOW + 1).unwrap(), 1);
        if scope != "project" {
            h.store
                .lock_connection()
                .unwrap()
                .execute_batch(
                    "UPDATE threads SET kind='task',repository_id=NULL,branch='';
                 UPDATE runs SET repository_id=NULL;",
                )
                .unwrap();
        }
        if scope == "personal" {
            h.store
                .lock_connection()
                .unwrap()
                .execute(
                    "UPDATE conversations SET purpose='personal' WHERE id=?1",
                    [&h.root_conv],
                )
                .unwrap();
            h.store.lock_connection().unwrap().execute_batch(
                "CREATE TRIGGER marker_requires_closed_children BEFORE UPDATE OF archived_at ON conversations
                 WHEN NEW.id='conv-root' AND NEW.archived_at IS NOT NULL AND (NEW.state<>'closed' OR EXISTS(
                   SELECT 1 FROM conversations child WHERE child.thread_id=NEW.thread_id AND child.user_id=NEW.user_id
                     AND child.id<>NEW.id AND child.state<>'closed'))
                 BEGIN SELECT RAISE(FAIL,'Every attached conversation must close before the marker'); END;",
            ).unwrap();
        }
        let child = h.managed.created.lock().unwrap()[0].conversation_id.clone();
        let worker = accepted.receipts[0].worker_id.clone();
        assert!(h
            .store
            .settle_worker_attempt(&worker, 1, "stopped", Some("user_stopped"), NOW + 2)
            .unwrap());
        h.store
            .set_conversation_state("user-1", &child, ConversationState::Working, NOW / 1000)
            .unwrap();
        h.store
            .append_item(AppendItem {
                id: "retained-history",
                conversation_id: &child,
                user_id: "user-1",
                source: ItemSource::Host,
                kind: ItemKind::Summary,
                native_event_id: None,
                turn_id: None,
                parent_item_id: None,
                content_origin: ContentOrigin::SystemGenerated,
                rights_basis: "unknown",
                text_content: Some("Retain the ended worker history"),
                payload_json: None,
                now: NOW / 1000,
            })
            .unwrap();
        let temporary = tempfile::tempdir().unwrap();
        let host = Arc::new(HarnessHostRuntime::new(
            h.store.clone(),
            temporary.path().join("artifacts"),
            None,
            "test".into(),
        ));
        Self {
            h,
            host,
            child,
            worker,
            personal: scope == "personal",
            _temporary: temporary,
        }
    }

    pub async fn attach(&self, failed_close: bool) -> RequestOperations {
        self.attach_with_close(failed_close, false, false).await
    }

    pub async fn attach_wrong_ack(&self) -> RequestOperations {
        self.attach_with_close(false, true, false).await
    }

    pub async fn attach_for_live_stop(&self) -> RequestOperations {
        self.attach_with_close(false, false, true).await
    }

    async fn attach_with_close(
        &self,
        failed_close: bool,
        wrong_ack: bool,
        live: bool,
    ) -> RequestOperations {
        let mut ids = vec![self.child.clone(), self.h.root_conv.clone()];
        ids.sort();
        let mut responses = ids.iter().map(|id| ready(id)).collect::<Vec<_>>();
        if live {
            let db = self.h.store.lock_connection().unwrap();
            let mut query = db.prepare("SELECT child_conversation_id FROM orchestration_worker_attempts WHERE state IN ('admitting','running') AND child_conversation_id IS NOT NULL ORDER BY worker_id").unwrap();
            let targets = query.query_map([], |row| row.get::<_, String>(0)).unwrap();
            responses.extend(targets.map(|id| ack(&id.unwrap())));
        }
        if failed_close {
            responses.push(Err(HarnessFailure {
                code: HarnessFailureCode::InternalError,
                message: "The coding agent stop is not confirmed. Try again.".into(),
                retryable: true,
            }));
        } else if wrong_ack {
            responses.push(ack("unrelated-conversation"));
        } else {
            let closing = if self.personal {
                ids.clone()
            } else {
                vec![self.h.root_conv.clone()]
            };
            responses.extend(closing.iter().map(|id| ack(id)));
        }
        let (_, operations) = install_scripted_peer(&self.host, "user-1", responses);
        for id in &ids {
            let request: HarnessRequest = serde_json::from_value(serde_json::json!({
                "op":"session.create","sessionId":id,"threadId":"thread-1",
                "harnessId":"codex","worktreePath":"/tmp/vox"
            }))
            .unwrap();
            self.host
                .clone()
                .request("user-1".into(), request)
                .await
                .unwrap();
        }
        let attached = self.host.current_session_ids("user-1").unwrap();
        assert!(ids.iter().all(|id| attached.contains(id)));
        operations
    }

    pub fn supervisor(&self) -> Supervisor {
        self.supervisor_with_engine(self.h.engine.clone())
    }

    pub fn supervisor_with_engine(
        &self,
        engine: Arc<super::super::super::OrchestrationEngine>,
    ) -> Supervisor {
        Supervisor {
            engine,
            host: self.host.clone(),
            handle: tokio::runtime::Handle::current(),
        }
    }

    pub fn state(&self, cid: &str) -> String {
        self.h
            .store
            .lock_connection()
            .unwrap()
            .query_row("SELECT state FROM conversations WHERE id=?1", [cid], |r| {
                r.get(0)
            })
            .unwrap()
    }

    pub fn truth(&self) -> (String, i64, Option<String>, Option<i64>, String, i64) {
        self.h
            .store
            .lock_connection()
            .unwrap()
            .query_row(
                "SELECT a.state,a.generation,a.failure_code,a.ended_at_ms,
               (SELECT text_content FROM conversation_items WHERE id='retained-history'),
               (SELECT COUNT(*) FROM worktree_write_leases WHERE holder_worker_id=a.worker_id)
             FROM orchestration_worker_attempts a WHERE worker_id=?1 AND generation=1",
                [&self.worker],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                    ))
                },
            )
            .unwrap()
    }
}

fn ready(id: &str) -> Result<HarnessResponse, HarnessFailure> {
    Ok(serde_json::from_value(serde_json::json!({"op":"session.ready","reused":false,
        "binding":{"sessionId":id,"threadId":"thread-1","harnessId":"codex","nativeSessionId":"native",
            "modelId":null,"worktreePath":"/tmp/vox","adapterVersion":"test","bindingGeneration":1,"phase":"ready"},
        "capabilities":{"authentication":"both","modelSelection":"new_session","commandDiscovery":"dynamic",
            "executableCommands":true,"approvals":"native_interactive","persistentSessions":true,"interrupt":true,
            "questions":true,"pluginsOrExtensions":true,"terminalAssistantContract":"required","nativeReconciliation":"full"},
        "models":[],"commands":[]
    })).unwrap())
}

fn ack(id: &str) -> Result<HarnessResponse, HarnessFailure> {
    Ok(HarnessResponse::AcknowledgedResult(AcknowledgedResult {
        op: "acknowledged".into(),
        session_id: Some(id.into()),
    }))
}

pub struct Supervisor {
    engine: Arc<super::super::super::OrchestrationEngine>,
    host: Arc<HarnessHostRuntime>,
    handle: tokio::runtime::Handle,
}
struct Lease {
    _guard: tokio::sync::OwnedRwLockWriteGuard<()>,
}
impl TaskArchiveLease for Lease {}
impl TaskArchiveSupervisor for Supervisor {
    fn close_task_conversation<'a>(
        &'a self,
        user: &'a str,
        thread: &'a str,
        chat: &'a str,
    ) -> TaskArchiveCloseFuture<'a> {
        Box::pin(async move {
            let (engine, host, handle) =
                (self.engine.clone(), self.host.clone(), self.handle.clone());
            let (user, thread, chat) = (user.to_owned(), thread.to_owned(), chat.to_owned());
            let guard = tokio::task::spawn_blocking(move || {
                engine.close_task_for_archive(host, &handle, &user, &thread, &chat)
            })
            .await
            .unwrap()?;
            Ok(Box::new(Lease { _guard: guard }) as Box<dyn TaskArchiveLease>)
        })
    }
}
