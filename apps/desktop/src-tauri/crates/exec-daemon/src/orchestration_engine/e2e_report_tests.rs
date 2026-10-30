//! A result longer than a message crosses the real socket, ledger, and dependency start whole.

use serde_json::json;

use super::e2e_fixture::E2e;

fn item(name: &str, role: &str) -> serde_json::Value {
    json!({"name": name, "role": role, "task": format!("Do {name}.")})
}

fn survey(chars: usize) -> String {
    let line = "Vendor facts that matter to the builder. ";
    line.repeat(chars / line.len() + 1)[..chars].to_string()
}

#[test]
fn e2e_a_long_result_reaches_a_dependent_as_its_first_part_and_the_dependent_can_read_the_rest() {
    let e2e = E2e::new();
    let mut root = e2e.root();
    let mut builder = item("build", "implementer");
    builder["dependsOn"] = json!(["research"]);
    let receipt = root.call(
        "orchestration_delegate",
        json!({"items": [item("research", "investigator"), builder]}),
    );
    assert_eq!(receipt["totals"]["accepted"], 2, "{receipt}");
    e2e.tick();

    let report = survey(9_000);
    let mut researcher = e2e.worker("/root/research");
    let sent = researcher.call(
        "orchestration_send",
        json!({"to": "parent", "kind": "result", "outcome": "ok", "text": report, "key": "r1"}),
    );
    let id = sent["reportId"]
        .as_str()
        .expect("accepted and kept")
        .to_string();
    e2e.tick();

    // The builder starts with the first part and is told, in plain words, what it was not given.
    let prompts = e2e.managed.prompts.lock().unwrap().clone();
    let opening = &prompts.last().unwrap().1;
    assert!(opening.contains("INPUTS"), "{opening}");
    assert!(
        opening.contains("The whole result is report") && opening.contains(&id),
        "{opening}"
    );
    assert!(
        opening.contains("first 2000 of 9000 characters"),
        "{opening}"
    );

    // It reads the rest through the tool, and what it reads is exactly what was sent.
    let mut reader = e2e.worker("/root/build");
    let (mut joined, mut offset) = (String::new(), 0u64);
    loop {
        let page = reader.call("orchestration_report", json!({"id": id, "offset": offset}));
        joined.push_str(page["text"].as_str().unwrap_or_else(|| panic!("{page}")));
        match page["nextOffset"].as_u64() {
            Some(next) => offset = next,
            None => break,
        }
    }
    assert_eq!(joined, report);
}
