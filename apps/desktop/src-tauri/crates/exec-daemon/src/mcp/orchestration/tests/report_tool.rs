//! A result longer than a message is kept whole, and read back through its own tool.

use serde_json::{json, Value};

use super::support::{code_of, fixture, Fixture};

fn long_text(chars: usize) -> String {
    (0..chars)
        .map(|i| char::from(b'a' + (i % 26) as u8))
        .collect()
}

fn send_result(f: &Fixture, text: &str) -> Value {
    f.call(
        "conv-a",
        "send",
        "orchestration_send",
        json!({ "to": "parent", "kind": "result", "outcome": "ok", "text": text, "key": "r1" }),
    )
    .unwrap()
}

#[test]
fn a_result_over_four_thousand_characters_is_accepted_and_its_sender_is_told_where_it_is_kept() {
    let f = fixture();
    let short = f
        .call(
            "conv-a",
            "again",
            "orchestration_send",
            json!({ "to": "parent", "kind": "status", "text": "still going", "key": "s1" }),
        )
        .unwrap();
    assert!(
        short.get("reportId").is_none(),
        "a short message keeps no report"
    );
    let sent = send_result(&f, &long_text(9_000));
    let id = sent["reportId"]
        .as_str()
        .expect("the sender is told the id");
    assert!(id.starts_with("rpt_"), "{sent}");
}

#[test]
fn the_parent_reads_the_whole_result_page_by_page_and_the_pages_are_exactly_what_was_sent() {
    let f = fixture();
    let text = long_text(30_000);
    let id = send_result(&f, &text)["reportId"]
        .as_str()
        .unwrap()
        .to_string();
    let (mut joined, mut offset, mut pages) = (String::new(), 0u64, 0);
    loop {
        let page = f
            .root(
                "orchestration_report",
                json!({ "id": id, "offset": offset }),
            )
            .unwrap();
        assert_eq!(
            (page["chars"].as_u64(), page["from"].as_str()),
            (Some(30_000), Some("/root/a"))
        );
        joined.push_str(page["text"].as_str().unwrap());
        pages += 1;
        match page["nextOffset"].as_u64() {
            Some(next) => offset = next,
            None => break,
        }
    }
    assert_eq!((joined, pages), (text, 3));
}

#[test]
fn the_message_the_parent_receives_carries_the_first_part_and_the_id_so_it_knows_to_look() {
    let f = fixture();
    let id = send_result(&f, &long_text(9_000))["reportId"]
        .as_str()
        .unwrap()
        .to_string();
    let inbox = f
        .root("orchestration_status", json!({}))
        .unwrap()
        .to_string();
    assert!(
        inbox.contains(&id) && inbox.contains("orchestration_report"),
        "{inbox}"
    );
}

#[test]
fn asking_for_a_report_that_is_not_there_or_in_the_wrong_shape_is_refused_plainly() {
    let f = fixture();
    let refused = |args: Value| code_of(&f.root("orchestration_report", args).unwrap_err());
    assert_eq!(refused(json!({ "id": "rpt_nosuchreport" })), "not_found");
    assert_eq!(refused(json!({})), "invalid_arguments");
    assert_eq!(
        refused(json!({ "id": "rpt_x", "limit": 5 })),
        "invalid_arguments"
    );
    assert_eq!(
        refused(json!({ "id": "rpt_nosuchreport", "offset": -1 })),
        "invalid_arguments"
    );
}

#[test]
fn only_a_result_may_be_long_and_the_tool_says_how_long_in_its_own_description() {
    let f = fixture();
    let refused = f
        .call(
            "conv-a",
            "q",
            "orchestration_send",
            json!({ "to": "parent", "kind": "question", "text": long_text(4_001), "key": "q1" }),
        )
        .unwrap_err();
    assert_eq!(code_of(&refused), "invalid_arguments");
    let tools = exec_mcp_hub::Provider::catalog(&*f.provider);
    let send = tools
        .iter()
        .find(|t| t.name == "orchestration_send")
        .unwrap();
    assert_eq!(send.input_schema["properties"]["text"]["maxLength"], 60_000);
    assert!(send.description.contains("60000"));
}
