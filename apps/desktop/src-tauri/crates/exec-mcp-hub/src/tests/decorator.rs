//! The `inbox: N unread` trailer appears only when the count moves, and only for
//! sessions that may take part in a swarm.

use std::sync::atomic::Ordering;

use serde_json::{json, Value};

use super::orchestration_support::{hub_with_inbox, open};
use super::support::Agent;

/// Call an available tool and return the text of every content block of the result.
fn tool_texts(agent: &mut Agent, id: u64, tool: &str) -> Vec<String> {
    agent.call(id, tool, json!({}));
    let reply = agent.receive();
    assert_eq!(reply["result"]["isError"], false, "{reply}");
    reply["result"]["content"]
        .as_array()
        .unwrap()
        .iter()
        .map(|block| block["text"].as_str().unwrap().to_owned())
        .collect()
}

fn texts(agent: &mut Agent, id: u64) -> Vec<String> {
    tool_texts(agent, id, "open_tool")
}

fn trailer_of(texts: &[String]) -> Option<&str> {
    texts
        .iter()
        .map(String::as_str)
        .find(|t| t.starts_with("inbox: "))
}

#[test]
fn the_trailer_is_added_when_the_count_changes_and_not_when_it_does_not() {
    let (hub, _, unread) = hub_with_inbox();
    let mut member = open(&hub, "member");

    assert_eq!(
        trailer_of(&texts(&mut member, 1)),
        None,
        "an empty inbox is silent"
    );

    unread.store(3, Ordering::SeqCst);
    let changed = texts(&mut member, 2);
    assert_eq!(trailer_of(&changed), Some("inbox: 3 unread"));
    assert_eq!(
        changed.len(),
        2,
        "the trailer is one extra block after the result"
    );

    assert_eq!(
        trailer_of(&texts(&mut member, 3)),
        None,
        "the same count is not repeated"
    );

    unread.store(0, Ordering::SeqCst);
    assert_eq!(trailer_of(&texts(&mut member, 4)), Some("inbox: 0 unread"));
}

#[test]
fn each_session_hears_about_a_change_once_for_itself() {
    let (hub, _, unread) = hub_with_inbox();
    unread.store(2, Ordering::SeqCst);
    let mut first = open(&hub, "delegate");
    let mut second = open(&hub, "delegate-run");

    assert_eq!(trailer_of(&texts(&mut first, 1)), Some("inbox: 2 unread"));
    assert_eq!(trailer_of(&texts(&mut second, 1)), Some("inbox: 2 unread"));
    assert_eq!(trailer_of(&texts(&mut first, 2)), None);
}

#[test]
fn sessions_without_an_inbox_never_see_it() {
    let (hub, _, unread) = hub_with_inbox();
    unread.store(5, Ordering::SeqCst);
    for token in ["none", "readback"] {
        let mut agent = open(&hub, token);
        let tool = if token == "readback" {
            "orchestration_send"
        } else {
            "open_tool"
        };
        assert_eq!(
            trailer_of(&tool_texts(&mut agent, 1, tool)),
            None,
            "{token}"
        );
    }
}

#[test]
fn a_failed_call_carries_no_trailer() {
    let (hub, _, unread) = hub_with_inbox();
    unread.store(4, Ordering::SeqCst);
    let mut member = open(&hub, "member");
    member.call(1, "no_such_tool", json!({}));
    let reply: Value = member.receive();
    let text = reply.to_string();
    assert!(!text.contains("inbox:"), "{text}");
}
