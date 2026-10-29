//! The message fixture's tree with each worker bound to a conversation of its own.

use rusqlite::params;

use super::message_fixture::{swarm, Agent, Swarm, NOW};
use super::send::SendReceipt;
use crate::orchestration::message::{MessageKind, Outcome};
use crate::orchestration::outgoing::Outgoing;
use crate::orchestration::refusal::ServiceRefusal;

/// The conversation an agent speaks from: the root's own, or `conv-<name>`.
pub(crate) fn conversation_of(swarm: &Swarm, agent: &Agent) -> String {
    if agent.id == swarm.root.id {
        "conversation-1".to_string()
    } else {
        format!("conv-{}", agent.id)
    }
}

/// A tree whose workers `a`, `b`, and `leaf` each have a running attempt.
pub(crate) fn bound_swarm() -> Swarm {
    let swarm = swarm();
    {
        let connection = swarm.store.lock_connection().unwrap();
        for agent in [&swarm.a, &swarm.b, &swarm.leaf] {
            let conversation = conversation_of(&swarm, agent);
            connection
                .execute(
                    "INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at)
                     VALUES(?1,'thread-1','user-1','Worker','codex','generated',1,1)",
                    params![conversation],
                )
                .unwrap();
            connection
                .execute(
                    "INSERT INTO orchestration_worker_attempts(
                       worker_id,generation,candidate_position,interface_mode,harness_id,
                       child_conversation_id,state,may_have_mutated,started_at_ms)
                     VALUES(?1,1,0,'managed','codex',?2,'running',0,1)",
                    params![agent.id, conversation],
                )
                .unwrap();
        }
    }
    swarm
}

pub(crate) fn outgoing(to: &str, kind: MessageKind, key: &str) -> Outgoing {
    Outgoing {
        to: to.into(),
        kind,
        text: format!("{kind:?} {key}"),
        re: None,
        interrupt: false,
        artifacts: vec![],
        outcome: (kind == MessageKind::Result).then_some(Outcome::Ok),
        metrics: None,
        key: key.into(),
    }
}

impl Swarm {
    /// Send as `from`, in a write transaction like the service's.
    pub(crate) fn say(
        &self,
        from: &Agent,
        outgoing: &Outgoing,
    ) -> Result<SendReceipt, ServiceRefusal> {
        self.say_at(from, outgoing, None, NOW)
    }

    pub(crate) fn say_at(
        &self,
        from: &Agent,
        outgoing: &Outgoing,
        commit: Option<&str>,
        now_ms: i64,
    ) -> Result<SendReceipt, ServiceRefusal> {
        self.store
            .orchestration_send(&conversation_of(self, from), outgoing, commit, now_ms)
    }

    pub(crate) fn code(&self, from: &Agent, outgoing: &Outgoing) -> &'static str {
        self.say(from, outgoing).unwrap_err().code
    }

    pub(crate) fn exec(&self, sql: &str, args: impl rusqlite::Params) {
        self.store
            .lock_connection()
            .unwrap()
            .execute(sql, args)
            .unwrap();
    }
}
