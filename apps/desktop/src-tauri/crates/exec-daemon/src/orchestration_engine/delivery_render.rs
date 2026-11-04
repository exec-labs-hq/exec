//! How a stored swarm message becomes the prompt an agent reads.

use exec_domain::orchestration::envelope::{Envelope, From};
use exec_domain::orchestration::message::SenderKind;
use exec_domain::store::orchestration::MessageRow;

#[cfg(test)]
#[path = "personal_answer_render_tests.rs"]
mod personal_answer_render_tests;

pub(super) fn render_row(r: &MessageRow) -> String {
    let path = (r.from_kind == SenderKind::Agent).then(|| r.from_path.clone());
    Envelope {
        id: r.message_id.clone(),
        seq: r.run_seq,
        from: From {
            kind: r.from_kind,
            path,
            role: None,
            title: None,
        },
        to_path: r.to_path.clone(),
        relation: r.relation,
        kind: r.kind,
        authority: r.authority,
        re_message_id: r.re_message_id.clone(),
        interrupt: r.interrupt,
        text: r.text.clone(),
        artifacts: serde_json::from_str(&r.artifacts_json).unwrap_or_default(),
        outcome: r.outcome,
        result_source: r.result_source,
        event: r.event,
        metrics: r
            .metrics_json
            .as_deref()
            .and_then(|t| serde_json::from_str(t).ok()),
        created_at_ms: r.created_at_ms,
    }
    .render()
}
