#[test]
fn numeric_readers_do_not_deserialize_full_transcript_trees() {
    let jsonl_reader = include_str!("jsonl_parse.rs");
    assert!(!jsonl_reader.contains("from_slice::<Value>"));
    let opencode_reader = include_str!("opencode.rs");
    assert!(!opencode_reader.contains("from_str::<Value>"));
}
