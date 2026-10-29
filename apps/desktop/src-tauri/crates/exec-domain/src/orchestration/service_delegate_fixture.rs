//! A delegating root over a real ledger, for the delegate tests.

use std::sync::Arc;

use rusqlite::params;
use serde_json::json;

use super::delegate::DelegateReply;
use super::delegate_item::DelegateItem;
use super::message::{MessageKind, Outcome};
use super::outgoing::Outgoing;
use super::refusal::ServiceRefusal;
use super::service::{DelegateRequest, Ending, Finalized, OrchestrationService};
use super::service_fixture::{ports, FakeSources, Fakes};
use super::types::SwarmIsolation;
use crate::store::orchestration::message_fixture::{Swarm, NOW};
use crate::store::orchestration::send_fixture::bound_swarm;
use crate::store::orchestration::{Bind, SendReceipt};

pub(super) const ROOT_CONVERSATION: &str = "conversation-1";

pub(super) struct Delegation {
    pub(super) swarm: Swarm,
    pub(super) service: OrchestrationService,
    pub(super) sources: Arc<FakeSources>,
    pub(super) fakes: Fakes,
}

pub(super) fn delegation() -> Delegation {
    let swarm = bound_swarm();
    let (ports, fakes) = ports(&swarm.store);
    let service = OrchestrationService::new(swarm.store.clone(), ports);
    Delegation {
        swarm,
        service,
        sources: fakes.sources.clone(),
        fakes,
    }
}

/// A read-only built-in role item.
pub(super) fn role(name: &str, role: &str) -> DelegateItem {
    DelegateItem {
        name: Some(name.into()),
        role: Some(role.into()),
        spec: None,
        task: format!("Do the {name} work."),
        title: None,
        agent: None,
        isolation: SwarmIsolation::Shared,
        base_commit_sha: None,
        depends_on: Vec::new(),
        key: None,
    }
}

pub(super) fn writer(name: &str) -> DelegateItem {
    role(name, "implementer")
}

pub(super) fn racer(name: &str) -> DelegateItem {
    DelegateItem {
        isolation: SwarmIsolation::Worktree,
        ..role(name, "implementer")
    }
}

pub(super) fn adhoc(name: &str, mutation: &str) -> DelegateItem {
    DelegateItem {
        role: None,
        spec: Some(json!({ "instructions": "Check it.", "agent": "codex", "mutation": mutation })),
        ..role(name, "unused")
    }
}

impl Delegation {
    pub(super) fn delegate_from(
        &self,
        conversation: &str,
        items: Vec<DelegateItem>,
        window: Option<u32>,
    ) -> Result<DelegateReply, ServiceRefusal> {
        self.service
            .delegate(conversation, &DelegateRequest { items, window }, NOW)
    }

    pub(super) fn delegate(
        &self,
        items: Vec<DelegateItem>,
    ) -> Result<DelegateReply, ServiceRefusal> {
        self.delegate_from(ROOT_CONVERSATION, items, None)
    }

    pub(super) fn code(&self, items: Vec<DelegateItem>) -> &'static str {
        self.delegate(items).unwrap_err().code
    }

    pub(super) fn count(&self, sql: &str) -> i64 {
        self.swarm.count(sql)
    }

    /// Make `/root/a` a lead that may delegate, so a nested call can be tried.
    pub(super) fn make_lead(&self, worker_id: &str) {
        self.swarm
            .store
            .lock_connection()
            .unwrap()
            .execute(
                "UPDATE orchestration_workers SET role = 'orchestrator', mutation_capability = 'mutating'
                 WHERE id = ?1",
                params![worker_id],
            )
            .unwrap();
    }
}

/// What an engine does for a worker the dispatcher started.
impl Delegation {
    /// The conversation a worker speaks from once bound.
    pub(super) fn conversation_of(&self, worker_id: &str) -> String {
        format!("conv-{worker_id}")
    }

    /// Bind the worker's first attempt to a conversation of its own, with tools if asked.
    pub(super) fn bind(&self, worker_id: &str, tools: bool) -> Option<String> {
        let conversation = self.conversation_of(worker_id);
        self.swarm
            .store
            .lock_connection()
            .unwrap()
            .execute(
                "INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at)
                 VALUES(?1,'thread-1','user-1','Worker','codex','generated',1,1)",
                params![conversation],
            )
            .unwrap();
        let bound = self
            .swarm
            .store
            .orchestration_bind(
                worker_id,
                1,
                &conversation,
                None,
                tools.then_some(NOW + 3_600_000),
                NOW,
            )
            .unwrap();
        match bound {
            Bind::Bound { secret } => secret,
            Bind::Stale => panic!("the first bind of {worker_id} lost"),
        }
    }

    /// Record that the engine made the isolated worker's worktree.
    pub(super) fn seed(&self, worker_id: &str) {
        self.swarm
            .store
            .orchestration_record_seeded(
                worker_id,
                1,
                &format!("/tmp/rsi/{worker_id}"),
                &"a".repeat(40),
                &"b".repeat(40),
            )
            .unwrap();
    }

    pub(super) fn say(
        &self,
        worker_id: &str,
        to: &str,
        kind: MessageKind,
        key: &str,
        commit: Option<&str>,
    ) -> Result<SendReceipt, ServiceRefusal> {
        let outgoing = Outgoing {
            to: to.into(),
            kind,
            text: format!("{kind:?} {key}"),
            re: None,
            interrupt: false,
            artifacts: vec![],
            outcome: (kind == MessageKind::Result).then_some(Outcome::Ok),
            metrics: None,
            key: key.into(),
        };
        self.service
            .send(&self.conversation_of(worker_id), &outgoing, commit, NOW)
    }

    pub(super) fn finalize(
        &self,
        worker_id: &str,
        ending: Ending,
    ) -> Result<Finalized, ServiceRefusal> {
        self.service.finalize(worker_id, 1, ending, NOW + 10)
    }

    /// Start `items` and bind each started worker, as the engine would. Returns the worker ids.
    pub(super) fn start(&self, items: Vec<DelegateItem>) -> Vec<String> {
        let reply = self.delegate(items).unwrap();
        reply
            .receipts
            .iter()
            .map(|receipt| {
                if receipt.state == super::delegate::ReceiptState::Starting {
                    self.bind(&receipt.worker_id, true);
                }
                receipt.worker_id.clone()
            })
            .collect()
    }

    pub(super) fn text(&self, sql: &str) -> String {
        self.swarm
            .store
            .lock_connection()
            .unwrap()
            .query_row(sql, [], |r| r.get(0))
            .unwrap()
    }
}
