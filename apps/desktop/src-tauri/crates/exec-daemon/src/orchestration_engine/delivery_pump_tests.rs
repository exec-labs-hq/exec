#[path = "delivery_backlog_tests.rs"]
mod backlog;
#[path = "delivery_host_tests.rs"]
mod host;
#[path = "personal_wake_tests.rs"]
mod personal_wake;
#[path = "delivery_wake_tests.rs"]
mod wake;

use exec_domain::cloud_api::orchestration::{Role, RoleCandidate};
use exec_domain::orchestration::envelope::Envelope;
use exec_domain::orchestration::message::MessageKind;
use exec_domain::orchestration::outgoing::Outgoing;
use exec_domain::orchestration::service::DelegateRequest;
use exec_domain::orchestration::terminal::{Activity, PromptKind};
use exec_domain::store::orchestration::StatusQuery;

use super::delivery_pump::{
    delivery_by_id, PendingDelivery, INTERRUPT_UNCERTAIN_NOTE, LANE_D_MAX_BODY_CHARS,
    LANE_D_RATE_WINDOW_MS,
};
use super::executor_terminal::set_terminal_prompt_state;
use super::tests::{item, setup, Harness, NOW};

fn msg(to: &str, kind: MessageKind, text: &str, key: &str, interrupt: bool) -> Outgoing {
    Outgoing {
        to: to.into(),
        kind,
        text: text.into(),
        re: None,
        interrupt,
        artifacts: vec![],
        outcome: None,
        metrics: None,
        key: key.into(),
    }
}

fn send_raw(h: &Harness, conv: &str, m: &Outgoing, now: i64) -> String {
    let out = h.service.send(conv, m, None, now).unwrap();
    out.delivered[0].message.message_id.clone()
}

fn send_dir(h: &Harness, to: &str, text: &str, key: &str, now: i64) -> String {
    let m = msg(to, MessageKind::Directive, text, key, false);
    send_raw(h, &h.root_conv, &m, now)
}

fn send_int(h: &Harness, to: &str, text: &str, key: &str, now: i64) -> String {
    let m = msg(to, MessageKind::Directive, text, key, true);
    send_raw(h, &h.root_conv, &m, now)
}

fn send_hint(h: &Harness, to: &str, text: &str, key: &str, now: i64) -> String {
    let m = msg(to, MessageKind::Hint, text, key, false);
    send_raw(h, &h.root_conv, &m, now)
}

fn row(h: &Harness, mid: &str) -> PendingDelivery {
    delivery_by_id(&h.store, mid).unwrap().unwrap()
}

fn inbox_read(h: &Harness, cid: &str, since: Option<i64>, now: i64) -> (i64, Vec<Envelope>) {
    let q = StatusQuery {
        inbox: true,
        since,
        ..Default::default()
    };
    let ib = h.service.status(cid, &q, now).unwrap().inbox.unwrap();
    (ib.cursor, ib.entries)
}

fn set_composer(h: &Harness, wid: &str, act: Activity, now: i64) {
    set_terminal_prompt_state(&h.store, wid, 1, act, PromptKind::Composer, now).unwrap();
}

fn spawn_one(h: &Harness, name: &str, agent: &str) -> String {
    let is_term = agent == "droid" || agent.starts_with("terminal:");
    let mode = if is_term { "terminal" } else { "managed" };
    let slug = format!("role_{name}");
    let cand = RoleCandidate {
        position: 0,
        interface_mode: mode.into(),
        harness_id: agent.into(),
        model_id: None,
        model_effort: None,
    };
    h.sources.custom_roles.lock().unwrap().push(Role {
        id: slug.clone(),
        built_in: false,
        slug: slug.clone(),
        name: slug.clone(),
        summary: "s".into(),
        instructions: "i".into(),
        mutation_capability: "read_only".into(),
        planner_capability: false,
        can_delegate: false,
        skill_id: None,
        candidates: vec![cand],
    });
    let mut it = item(name, "work");
    it.role = Some(slug);
    let req = DelegateRequest {
        items: vec![it],
        window: Some(1),
    };
    let out = h.service.delegate(&h.root_conv, &req, NOW).unwrap();
    h.engine.tick(NOW + 1).unwrap();
    out.receipts[0].worker_id.clone()
}

fn cid_of(h: &Harness) -> String {
    h.managed.created.lock().unwrap()[0].conversation_id.clone()
}

#[test]
fn inject_falls_back_to_in_band_when_turn_mismatches() {
    let h = setup();
    let _wid = spawn_one(&h, "child", "codex");
    let cid = cid_of(&h);
    backlog::open_turn(&h, &cid);
    let mut exp = h.managed.expected_turn_ids.lock().unwrap();
    exp.insert(cid.clone(), "turn-mismatch".into());
    drop(exp);
    let mid = send_dir(&h, "child", "focus on auth", "k1", NOW + 2);
    assert_eq!(h.engine.delivery_pump_pass(NOW + 3).unwrap(), 0);
    assert!(h.managed.injected.lock().unwrap().is_empty());
    let r = row(&h, &mid);
    assert_eq!(r.lane.as_deref(), Some("in_band"));
    assert_eq!(r.delivered_at_ms, None);
    let (cur, _) = inbox_read(&h, &cid, None, NOW + 4);
    let _ = inbox_read(&h, &cid, Some(cur), NOW + 5);
    h.engine.delivery_pump_pass(NOW + 6).unwrap();
    assert_eq!(row(&h, &mid).delivered_at_ms, Some(NOW + 6));
}

#[test]
fn delivery_pump_preserves_run_seq_order_per_recipient() {
    let h = setup();
    let _wid = spawn_one(&h, "child", "codex");
    let cid = cid_of(&h);
    let qm = msg("parent", MessageKind::Question, "branch?", "q1", false);
    let qid = send_raw(&h, &cid, &qm, NOW + 2);
    let mut ans = msg("child", MessageKind::Answer, "use main", "a1", false);
    ans.re = Some(qid);
    let first = send_hint(&h, "child", "tip", "h1", NOW + 3);
    let second = send_raw(&h, &h.root_conv, &ans, NOW + 4);
    assert_eq!(h.engine.delivery_pump_pass(NOW + 5).unwrap(), 0);
    assert!(h.managed.injected.lock().unwrap().is_empty());
    let (r1, r2) = (row(&h, &first), row(&h, &second));
    assert_eq!(r1.lane.as_deref(), Some("in_band"));
    assert_eq!(r2.lane.as_deref(), Some("in_band"));
    assert_eq!(r2.delivered_at_ms, None);
}

#[test]
fn interrupt_directive_interrupts_then_delivers() {
    let h = setup();
    let _wid = spawn_one(&h, "child", "codex");
    let cid = cid_of(&h);
    h.managed.prompts.lock().unwrap().clear();
    let mid = send_int(&h, "child", "pivot now", "i1", NOW + 2);
    assert_eq!(h.engine.delivery_pump_pass(NOW + 3).unwrap(), 1);
    assert_eq!(*h.managed.stopped.lock().unwrap(), vec![(cid, true)]);
    let prompts = h.managed.prompts.lock().unwrap().clone();
    assert_eq!(prompts.len(), 1);
    assert!(prompts[0].1.contains("pivot now"));
    let r = row(&h, &mid);
    assert_eq!(r.lane.as_deref(), Some("wake"));
    assert_eq!(r.interrupt_started_at_ms, Some(NOW + 3));
    assert!(!r.delivery_uncertain);
    assert_eq!(r.delivered_at_ms, Some(NOW + 3));
}

#[test]
fn crash_after_interrupt_does_not_interrupt_twice() {
    let h = setup();
    let _wid = spawn_one(&h, "child", "codex");
    let cid = cid_of(&h);
    h.managed.prompts.lock().unwrap().clear();
    *h.managed.fail_next_prompt.lock().unwrap() = 1;
    let mid = send_int(&h, "child", "halt work", "i2", NOW + 2);
    assert_eq!(h.engine.delivery_pump_pass(NOW + 3).unwrap(), 0);
    assert_eq!(h.managed.stopped.lock().unwrap().len(), 1);
    assert_eq!(row(&h, &mid).interrupt_started_at_ms, Some(NOW + 3));
    assert_eq!(row(&h, &mid).delivered_at_ms, None);
    assert_eq!(h.engine.delivery_pump_pass(NOW + 4).unwrap(), 1);
    assert_eq!(h.managed.stopped.lock().unwrap().len(), 1);
    let done = row(&h, &mid);
    assert!(done.delivery_uncertain);
    assert_eq!(done.delivered_at_ms, Some(NOW + 4));
    let prompts = h.managed.prompts.lock().unwrap().clone();
    assert!(prompts[0].1.contains(INTERRUPT_UNCERTAIN_NOTE));
    let (_, entries) = inbox_read(&h, &cid, None, NOW + 5);
    let has_note = entries
        .iter()
        .any(|m| m.text.contains(INTERRUPT_UNCERTAIN_NOTE));
    assert!(has_note);
}

#[test]
fn lane_d_types_only_on_positive_waiting_or_idle_at_composer_prompt() {
    let h = setup();
    let wid = spawn_one(&h, "term", "droid");
    let mid = send_dir(&h, "term", "inspect logs", "t1", NOW + 2);
    assert_eq!(h.engine.delivery_pump_pass(NOW + 3).unwrap(), 0);
    assert!(h.terminal.typed_inputs.lock().unwrap().is_empty());
    let (act, pk) = (Activity::WaitingInput, PromptKind::Permission);
    set_terminal_prompt_state(&h.store, &wid, 1, act, pk, NOW + 4).unwrap();
    assert_eq!(h.engine.delivery_pump_pass(NOW + 5).unwrap(), 0);
    assert!(h.terminal.typed_inputs.lock().unwrap().is_empty());
    h.engine
        .on_terminal_output(&wid, 1, "droid", "done\n\u{2502} >", NOW + 6)
        .unwrap();
    assert_eq!(h.engine.delivery_pump_pass(NOW + 7).unwrap(), 1);
    let typed = h.terminal.typed_inputs.lock().unwrap().clone();
    assert_eq!(typed.len(), 1);
    assert!(typed[0].1.ends_with('\r'));
    assert_eq!(row(&h, &mid).lane.as_deref(), Some("pty_input"));
}

#[test]
fn lane_d_queues_hint_and_status_and_types_only_directive_and_answer() {
    let h = setup();
    let wid = spawn_one(&h, "term", "droid");
    set_composer(&h, &wid, Activity::Idle, NOW + 2);
    let hint = send_hint(&h, "term", "optional tip", "th1", NOW + 3);
    let dir = send_dir(&h, "term", "run test", "td2", NOW + 4);
    assert_eq!(h.engine.delivery_pump_pass(NOW + 5).unwrap(), 1);
    assert_eq!(row(&h, &hint).delivered_at_ms, None);
    assert_eq!(row(&h, &dir).lane.as_deref(), Some("pty_input"));
}

#[test]
fn lane_d_rate_and_length_bounds() {
    let h = setup();
    let wid = spawn_one(&h, "term", "droid");
    set_composer(&h, &wid, Activity::WaitingInput, NOW + 2);
    let m1 = send_dir(&h, "term", "step one", "r1", NOW + 3);
    let m2 = send_dir(&h, "term", "step two", "r2", NOW + 4);
    let long_body = "x".repeat(LANE_D_MAX_BODY_CHARS + 10);
    let m3 = send_dir(&h, "term", "placeholder", "r3", NOW + 5);
    let q = "UPDATE orchestration_messages SET text = ?2 WHERE message_id = ?1";
    let conn = h.store.lock_connection().unwrap();
    conn.execute(q, (&m3, &long_body)).unwrap();
    drop(conn);
    assert_eq!(h.engine.delivery_pump_pass(NOW + 10).unwrap(), 1);
    assert!(row(&h, &m1).delivered_at_ms.is_some());
    assert!(row(&h, &m2).delivered_at_ms.is_none());
    let t_early = NOW + 10 + LANE_D_RATE_WINDOW_MS - 1;
    assert_eq!(h.engine.delivery_pump_pass(t_early).unwrap(), 0);
    let t2 = NOW + 10 + LANE_D_RATE_WINDOW_MS;
    assert_eq!(h.engine.delivery_pump_pass(t2).unwrap(), 1);
    assert!(row(&h, &m2).delivered_at_ms.is_some());
    let t3 = t2 + LANE_D_RATE_WINDOW_MS;
    assert_eq!(h.engine.delivery_pump_pass(t3).unwrap(), 0);
    assert!(row(&h, &m3).delivered_at_ms.is_none());
}

#[test]
fn terminal_with_forwarded_token_uses_in_band_tools() {
    use exec_domain::store::orchestration::PersonSend;
    let h = setup();
    let wid = spawn_one(&h, "curated", "terminal:curated:codex");
    set_composer(&h, &wid, Activity::WaitingInput, NOW + 2);
    let mid = send_dir(&h, "curated", "use mcp", "tc1", NOW + 3);
    assert_eq!(h.engine.delivery_pump_pass(NOW + 4).unwrap(), 0);
    assert!(h.terminal.typed_inputs.lock().unwrap().is_empty());
    assert_eq!(row(&h, &mid).lane.as_deref(), Some("in_band"));

    let (act, pk) = (Activity::WaitingInput, PromptKind::Permission);
    h.store
        .record_terminal_activity(&wid, 1, "waiting_input", NOW + 5)
        .unwrap();
    set_terminal_prompt_state(&h.store, &wid, 1, act, pk, NOW + 6).unwrap();
    let q_sql = "SELECT message_id FROM orchestration_messages WHERE kind='question'";
    let qid: String = h
        .store
        .lock_connection()
        .unwrap()
        .query_row(q_sql, [], |r| r.get(0))
        .unwrap();
    let ps = PersonSend {
        run_id: h.run_id.clone(),
        to: "/root/curated".into(),
        kind: MessageKind::Answer,
        text: "y".into(),
        re: Some(qid),
        interrupt: false,
        key: "pa1".into(),
    };
    let sent = h.service.person_send("user-1", &ps, NOW + 7).unwrap();
    assert_eq!(h.engine.delivery_pump_pass(NOW + 8).unwrap(), 1);
    assert_eq!(h.terminal.typed_inputs.lock().unwrap()[0].1, "y\r");
    assert_eq!(
        row(&h, &sent.message.message_id).lane.as_deref(),
        Some("pty_input")
    );
}
