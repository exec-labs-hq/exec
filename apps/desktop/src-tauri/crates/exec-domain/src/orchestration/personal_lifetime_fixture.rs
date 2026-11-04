//! S09 native ledger proof only; settings/eligibility ports do not start providers.
use std::sync::Arc;

use super::delegate::{DelegateReply, ReceiptState};
use super::message::MessageKind;
use super::service::{DelegateRequest, Ending, OrchestrationService};
use super::service_delegate_fixture::role;
use super::service_fixture::ports;
use crate::store::ledger::NewConversationBinding;
use crate::store::orchestration::send_fixture::outgoing;
use crate::store::orchestration::{Bind, ControlRunRequest};
use crate::store::Store;
use crate::tasks::TaskService;

pub(super) const NOW: i64 = 1_700_000_000_000;

pub(super) struct Chat {
    pub id: String,
    pub thread: String,
    pub run: String,
    root: String,
}

pub(super) struct Fixture {
    pub store: Arc<Store>,
    pub service: OrchestrationService,
    tasks: TaskService,
    database: std::path::PathBuf,
    _root: tempfile::TempDir,
}

impl Fixture {
    pub fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        let database = root.path().join("s09.sqlite");
        let store = Arc::new(Store::open(&database).unwrap());
        store.lock_connection().unwrap().execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','s09@example.com',1,1);",
        ).unwrap();
        let tasks = TaskService::new(root.path().join("scopes")).unwrap();
        let service = OrchestrationService::new(store.clone(), ports(&store).0);
        Self {
            store,
            service,
            tasks,
            database,
            _root: root,
        }
    }

    pub fn chat(&self, title: &str) -> Chat {
        let id = uuid::Uuid::new_v4().to_string();
        let thread = uuid::Uuid::new_v4().to_string();
        self.tasks
            .create_personal_conversation(
                &self.store,
                NewConversationBinding {
                    id: &id,
                    thread_id: &thread,
                    user_id: "user-1",
                    title,
                    title_source: "generated",
                    harness_id: "codex",
                    selected_model_id: None,
                    adapter_version: None,
                    transcript_protocol: "v2",
                    now: NOW / 1000,
                },
            )
            .unwrap();
        assert!(self
            .store
            .set_conversation_swarm_enabled("user-1", &id, true)
            .unwrap());
        let root = self
            .store
            .ensure_control_run(ControlRunRequest {
                user_id: "user-1",
                thread_id: &thread,
                conversation_id: &id,
                objective: title,
                now_ms: NOW,
            })
            .unwrap();
        assert_eq!(
            self.count("SELECT item_budget FROM runs WHERE id=?1", &root.run_id),
            1000
        );
        Chat {
            id,
            thread,
            run: root.run_id,
            root: root.worker_id,
        }
    }

    pub fn delegate(&self, chat: &Chat, name: &str, role_id: &str, now: i64) -> DelegateReply {
        let mut item = role(name, role_id);
        item.key = Some(name.to_string());
        self.service
            .delegate(
                &chat.id,
                &DelegateRequest {
                    items: vec![item],
                    window: None,
                },
                now,
            )
            .unwrap()
    }

    pub fn start(&self, chat: &Chat, name: &str, role_id: &str, now: i64) -> (String, String) {
        let reply = self.delegate(chat, name, role_id, now);
        assert_eq!((reply.totals.accepted, reply.totals.queued), (1, 0));
        assert_eq!(reply.receipts[0].state, ReceiptState::Starting);
        let worker = reply.receipts[0].worker_id.clone();
        let harness:String = self.store.lock_connection().unwrap().query_row(
            "SELECT harness_id FROM orchestration_worker_attempts WHERE worker_id=?1 AND generation=1", [&worker], |row|row.get(0),
        ).unwrap();
        let conversation = uuid::Uuid::new_v4().to_string();
        self.store
            .create_conversation_binding(NewConversationBinding {
                id: &conversation,
                thread_id: &chat.thread,
                user_id: "user-1",
                title: "Worker",
                title_source: "generated",
                harness_id: &harness,
                selected_model_id: None,
                adapter_version: None,
                transcript_protocol: "v2",
                now: now / 1000,
            })
            .unwrap();
        assert!(matches!(
            self.store
                .orchestration_bind(&worker, 1, &conversation, None, Some(now + 43_200_000), now)
                .unwrap(),
            Bind::Bound { secret: Some(_) }
        ));
        (worker, conversation)
    }

    pub fn finish(&self, worker: &str, conversation: &str, body: &str, now: i64) -> Option<String> {
        let mut result = outgoing("parent", MessageKind::Result, "s09-result");
        result.text = body.into();
        let sent = self.service.send(conversation, &result, None, now).unwrap();
        assert!(sent.settled);
        assert_eq!(
            sent.delivered[0].message.result_source,
            Some(super::message::ResultSource::Reported)
        );
        assert_eq!(
            sent.delivered[0].message.outcome,
            Some(super::message::Outcome::Ok)
        );
        let finalized = self
            .service
            .finalize(worker, 1, Ending::Reported, now + 1)
            .unwrap();
        assert!(finalized.ended);
        sent.delivered[0].message.report_id.clone()
    }

    pub fn same_run(&self, chat: &Chat, now: i64) {
        let current = self
            .store
            .ensure_control_run(ControlRunRequest {
                user_id: "user-1",
                thread_id: &chat.thread,
                conversation_id: &chat.id,
                objective: "Continue",
                now_ms: now,
            })
            .unwrap();
        assert_eq!(
            (current.run_id, current.worker_id),
            (chat.run.clone(), chat.root.clone())
        );
        assert_eq!(
            self.count(
                "SELECT COUNT(*) FROM runs WHERE parent_conversation_id=?1",
                &chat.id
            ),
            1
        );
    }

    pub fn count(&self, sql: &str, id: &str) -> i64 {
        self.store
            .lock_connection()
            .unwrap()
            .query_row(sql, [id], |row| row.get(0))
            .unwrap()
    }

    pub fn reopen(&mut self) {
        let store = Arc::new(Store::open(&self.database).unwrap());
        self.service = OrchestrationService::new(store.clone(), ports(&store).0);
        self.store = store;
    }
}
