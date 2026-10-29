//! A Run with a small agent tree, for the ledger tests.

use std::sync::Arc;

use rusqlite::params;

use super::{insert_message, ControlRunRequest, InsertOutcome, MessageRow, NewMessage, Sender};
use crate::orchestration::message::{
    Authority, MessageKind, Outcome, Relation, ResultSource, SenderKind, SystemEvent,
};
use crate::store::Store;

pub(crate) const NOW: i64 = 1_700_000_000_000;

#[derive(Debug, Clone)]
pub(crate) struct Agent {
    pub id: String,
    pub path: String,
}

/// `/root` with children `/root/a` and `/root/b`, and `/root/a/leaf` below `a`.
pub(crate) struct Swarm {
    pub store: Arc<Store>,
    pub run_id: String,
    pub root: Agent,
    pub a: Agent,
    pub b: Agent,
    pub leaf: Agent,
}

pub(crate) fn swarm() -> Swarm {
    let store = Arc::new(Store::open_in_memory().expect("in-memory store"));
    store
        .lock_connection()
        .expect("store connection")
        .execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at)
               VALUES('user-1','person@example.com',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
               VALUES('repo-1','user-1','Exec','local','/tmp/exec-swarm','main',1,1);
             INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
               VALUES('thread-1','repo-1','user-1','Swarm',1,1,1,'main','/tmp/exec-swarm');
             INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at,swarm_enabled)
               VALUES('conversation-1','thread-1','user-1','Swarm','codex','generated',1,1,1);",
        )
        .expect("fixture rows");
    let control = store
        .ensure_control_run(ControlRunRequest {
            user_id: "user-1",
            thread_id: "thread-1",
            conversation_id: "conversation-1",
            objective: "Coordinate the work.",
            now_ms: NOW,
        })
        .expect("control root");
    let root = Agent {
        id: control.worker_id,
        path: "/root".into(),
    };
    let child = |name: &str, parent: &Agent| {
        let agent = Agent {
            id: format!("worker-{name}"),
            path: format!("{}/{name}", parent.path),
        };
        store
            .lock_connection()
            .unwrap()
            .execute(
                "INSERT INTO orchestration_workers(
                   id,run_id,role_id,role_name,planner,mutation_capability,title,task,state,
                   current_generation,created_at_ms,updated_at_ms,parent_worker_id,role,name,path
                 ) VALUES(?1,?2,'builtin_investigator','Investigator',0,'read_only','Child','Look.',
                          'active',1,1,1,?3,'worker',?4,?5)",
                params![agent.id, control.run_id, parent.id, name, agent.path],
            )
            .expect("child worker");
        agent
    };
    let a = child("a", &root);
    let b = child("b", &root);
    let leaf = child("leaf", &a);
    Swarm {
        store,
        run_id: control.run_id,
        root,
        a,
        b,
        leaf,
    }
}

impl Swarm {
    /// A message from `from` to `to`. The relation, authority, and the result
    /// fields the table requires follow from `kind`; tests override the rest.
    pub(crate) fn message<'a>(
        &'a self,
        from: &'a Agent,
        to: &'a Agent,
        kind: MessageKind,
        text: &'a str,
        key: &'a str,
    ) -> NewMessage<'a> {
        let is_result = kind == MessageKind::Result;
        NewMessage {
            run_id: &self.run_id,
            from: Sender {
                kind: SenderKind::Agent,
                worker_id: Some(&from.id),
                generation: Some(1),
                path: &from.path,
            },
            to_worker_id: &to.id,
            to_path: &to.path,
            // The relation is what the sender is to the recipient: the shorter
            // path is the parent, so a message up the tree comes from a child.
            relation: if to.path.len() < from.path.len() {
                Relation::Child
            } else {
                Relation::Parent
            },
            kind,
            authority: match kind {
                MessageKind::Directive | MessageKind::Answer => Authority::Directive,
                _ => Authority::Advisory,
            },
            re_message_id: None,
            interrupt: false,
            outcome: is_result.then_some(Outcome::Ok),
            metrics_json: None,
            text,
            artifacts_json: "[]",
            idempotency_key: key,
            event: None,
            about_worker_id: None,
            result_source: is_result.then_some(ResultSource::Reported),
            report_id: None,
            now_ms: NOW,
        }
    }

    /// Append inside a transaction, as a service does, and return the outcome.
    pub(crate) fn send(&self, new: &NewMessage<'_>) -> InsertOutcome {
        let mut guard = self.store.lock_connection().unwrap();
        let transaction = guard
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .unwrap();
        let outcome = insert_message(&transaction, new).unwrap();
        transaction.commit().unwrap();
        outcome
    }

    /// Append and return the stored row, failing the test on a refusal or a replay.
    pub(crate) fn insert(&self, new: &NewMessage<'_>) -> MessageRow {
        match self.send(new) {
            InsertOutcome::Inserted(row) => row,
            other => panic!("expected an inserted message, got {other:?}"),
        }
    }

    /// A lifecycle fact from the system to the root about worker `a`.
    pub(crate) fn system_status(&self, event: SystemEvent, key: &str) -> InsertOutcome {
        self.send(&NewMessage {
            from: Sender {
                kind: SenderKind::System,
                worker_id: None,
                generation: None,
                path: "system",
            },
            relation: Relation::System,
            event: Some(event),
            about_worker_id: Some(&self.a.id),
            ..self.message(&self.a, &self.root, MessageKind::Status, "event", key)
        })
    }

    pub(crate) fn count(&self, sql: &str) -> i64 {
        self.store
            .lock_connection()
            .unwrap()
            .query_row(sql, [], |row| row.get(0))
            .unwrap()
    }
}
