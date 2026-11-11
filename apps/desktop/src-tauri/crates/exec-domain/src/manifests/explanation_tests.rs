use serde_json::{json, Value};

use super::explanation::{BoardScript, ClearPolicy, OpKind, MAX_BOARD_BYTES};
use super::explanation_validate::validate_board;

fn step(id: &str, ops: Value) -> Value {
    json!({ "id": id, "say": "This side is B.", "anchor": { "type": "board" }, "ops": ops })
}

fn script(steps: Value) -> Vec<u8> {
    serde_json::to_vec(&json!({ "schema": 1, "steps": steps })).unwrap()
}

fn one(op: Value) -> Result<BoardScript, String> {
    validate_board(&script(json!([step("s1", json!([op]))])))
}

fn rejected(result: Result<BoardScript, String>) -> String {
    result.expect_err("script should be rejected")
}

/// One valid example of every operation. It also pins `OPS`: an operation added to the enum
/// without its field list fails here instead of in front of a user.
fn samples() -> Vec<Value> {
    vec![
        json!({ "op": "line", "from": [0.1, 0.1], "to": [0.5, 0.5] }),
        json!({ "op": "arrow", "from": [0.1, 0.1], "to": [0.5, 0.5] }),
        json!({ "op": "trace", "from": [0.1, 0.1], "to": [0.5, 0.5], "durMs": 600, "cue": 0.2 }),
        json!({ "op": "polyline", "points": [[0.1, 0.1], [0.2, 0.3]] }),
        json!({ "op": "polygon", "points": [[0.1, 0.1], [0.3, 0.1], [0.2, 0.3]] }),
        json!({ "op": "rect", "rect": [0.1, 0.1, 0.2, 0.2] }),
        json!({ "op": "ellipse", "rect": [0.1, 0.1, 0.2, 0.2] }),
        json!({ "op": "path", "points": [[0.1, 0.1], [0.2, 0.3], [0.4, 0.2]] }),
        json!({ "op": "text", "at": [0.5, 0.5], "text": "A squared" }),
        json!({ "op": "label", "at": [0.5, 0.5], "text": "leg A equals 4" }),
        json!({ "op": "pointer", "at": [0.5, 0.5], "label": "Start here" }),
        json!({ "op": "highlight", "rect": [0.1, 0.1, 0.2, 0.2] }),
        json!({ "op": "ring", "rect": [0.1, 0.1, 0.2, 0.2] }),
        json!({ "op": "clear" }),
        json!({ "op": "square_on_segment", "from": [0.2, 0.6], "to": [0.5, 0.6], "side": "right", "label": "area 16" }),
        json!({ "op": "angle_arc", "vertex": [0.2, 0.6], "from": [0.5, 0.6], "to": [0.2, 0.3] }),
        json!({ "op": "right_angle", "vertex": [0.2, 0.6], "from": [0.5, 0.6], "to": [0.2, 0.3] }),
        json!({ "op": "brace", "from": [0.2, 0.6], "to": [0.5, 0.6], "label": "4" }),
        json!({ "op": "underline", "from": [0.2, 0.6], "to": [0.5, 0.6] }),
        json!({ "op": "dimension", "from": [0.2, 0.6], "to": [0.5, 0.6], "label": "4 cm" }),
    ]
}

#[test]
fn every_operation_has_a_valid_example() {
    for sample in samples() {
        let name = sample["op"].as_str().unwrap().to_owned();
        one(sample).unwrap_or_else(|error| panic!("{name}: {error}"));
    }
}

#[test]
fn erase_needs_an_earlier_op_id() {
    let named = json!({ "op": "line", "id": "side-a", "from": [0.1, 0.1], "to": [0.5, 0.5] });
    let erase = json!({ "op": "erase", "target": "side-a" });
    assert!(validate_board(&script(json!([step("s1", json!([named, erase]))]))).is_ok());
    // The target may live in an earlier step.
    let first = step("s1", json!([named]));
    let second = step("s2", json!([erase]));
    assert!(validate_board(&script(json!([first, second]))).is_ok());
    assert!(rejected(one(erase.clone())).contains("not an earlier op id"));
    // Defined later than the erase is still not earlier.
    let late = step("s1", json!([erase, named]));
    assert!(validate_board(&script(json!([late]))).is_err());
}

#[test]
fn the_contract_is_strict() {
    assert!(rejected(one(json!({ "op": "swirl" }))).contains("unknown op \"swirl\""));
    let misspelled = json!({ "op": "line", "from": [0.1, 0.1], "to": [0.5, 0.5], "dur": 300 });
    assert!(rejected(one(misspelled)).contains("no field \"dur\""));
    let bad_top =
        serde_json::to_vec(&json!({ "schema": 1, "steps": [step("s1", json!([]))], "x": 1 }));
    assert!(validate_board(&bad_top.unwrap()).is_err());
    let mut extra = step("s1", json!([]));
    extra["mood"] = json!("happy");
    assert!(validate_board(&script(json!([extra]))).is_err());
    let schema2 = serde_json::to_vec(&json!({ "schema": 2, "steps": [step("s1", json!([]))] }));
    assert!(rejected(validate_board(&schema2.unwrap())).contains("schema must be 1"));
    assert!(validate_board(b"not json").is_err());
    assert!(validate_board(b"{\"schema\":1}").is_err());
    let oversized = vec![b' '; MAX_BOARD_BYTES + 1];
    assert!(rejected(validate_board(&oversized)).contains("larger than"));
}

#[test]
fn an_unknown_op_name_is_never_echoed_in_full() {
    let hostile = "x".repeat(5000);
    let message = rejected(one(json!({ "op": hostile })));
    assert!(message.len() < 600, "error grew to {} bytes", message.len());
}

#[test]
fn counts_are_bounded_at_the_edge() {
    let steps = |count: usize| {
        script(Value::Array(
            (0..count)
                .map(|i| step(&format!("s{i}"), json!([])))
                .collect(),
        ))
    };
    assert!(validate_board(&steps(40)).is_ok());
    assert!(validate_board(&steps(41)).is_err());
    assert!(validate_board(&steps(0)).is_err());
    let ops = |count: usize| {
        let list: Vec<Value> = (0..count).map(|_| json!({ "op": "clear" })).collect();
        validate_board(&script(json!([step("s1", Value::Array(list))])))
    };
    assert!(ops(24).is_ok());
    assert!(ops(25).is_err());
    let points = |count: usize| {
        let list: Vec<Value> = (0..count).map(|_| json!([0.5, 0.5])).collect();
        one(json!({ "op": "polyline", "points": list }))
    };
    assert!(points(64).is_ok());
    assert!(points(65).is_err());
    assert!(points(1).is_err());
    let polygon = one(json!({ "op": "polygon", "points": [[0.1, 0.1], [0.2, 0.2]] }));
    assert!(polygon.is_err(), "a polygon needs three points");
}

#[test]
fn text_is_bounded_and_printable() {
    let say = |text: &str| {
        let mut s = step("s1", json!([]));
        s["say"] = json!(text);
        validate_board(&script(json!([s])))
    };
    assert!(say(&"a".repeat(400)).is_ok());
    assert!(say(&"a".repeat(401)).is_err());
    assert!(say("   ").is_err());
    assert!(say("one\u{0007}two").is_err());
    let label = |text: &str| one(json!({ "op": "label", "at": [0.5, 0.5], "text": text }));
    assert!(label(&"a".repeat(40)).is_ok());
    assert!(label(&"a".repeat(41)).is_err());
    let text = |len: usize| one(json!({ "op": "text", "at": [0.5, 0.5], "text": "a".repeat(len) }));
    assert!(text(120).is_ok());
    assert!(text(121).is_err());
}

#[test]
fn ids_are_lowercase_bounded_and_unique() {
    assert!(validate_board(&script(json!([step(&"a".repeat(48), json!([]))]))).is_ok());
    assert!(validate_board(&script(json!([step(&"a".repeat(49), json!([]))]))).is_err());
    assert!(validate_board(&script(json!([step("Upper", json!([]))]))).is_err());
    assert!(validate_board(&script(json!([step("", json!([]))]))).is_err());
    let duplicate = script(json!([step("s1", json!([])), step("s1", json!([]))]));
    assert!(rejected(validate_board(&duplicate)).contains("used twice"));
    let line = |id: &str| json!({ "op": "line", "id": id, "from": [0.1, 0.1], "to": [0.5, 0.5] });
    let twice = script(json!([step("s1", json!([line("a"), line("a")]))]));
    assert!(rejected(validate_board(&twice)).contains("used twice"));
}

#[test]
fn coordinates_must_be_inside_the_unit_square_and_distinct() {
    let line = |to: [f64; 2]| one(json!({ "op": "line", "from": [0.0, 0.0], "to": to }));
    assert!(line([1.0, 1.0]).is_ok());
    assert!(line([1.0001, 1.0]).is_err());
    assert!(line([-0.0001, 0.5]).is_err());
    assert!(one(json!({ "op": "line", "from": [0.5, 0.5], "to": [0.5, 0.5] })).is_err());
    let rect = |r: [f64; 4]| one(json!({ "op": "rect", "rect": r }));
    assert!(rect([0.5, 0.5, 0.5, 0.5]).is_ok());
    assert!(rect([0.5, 0.5, 0.6, 0.5]).is_err());
    assert!(rect([0.5, 0.5, 0.0, 0.2]).is_err());
    assert!(rect([0.5, 0.5, -0.1, 0.2]).is_err());
    let corner = one(
        json!({ "op": "right_angle", "vertex": [0.2, 0.2], "from": [0.2, 0.2], "to": [0.5, 0.2] }),
    );
    assert!(corner.is_err(), "a corner needs two real arms");
}

#[test]
fn timing_is_bounded() {
    let dur = |ms: u32| one(json!({ "op": "clear", "durMs": ms }));
    assert!(dur(99).is_err());
    assert!(dur(100).is_ok());
    assert!(dur(4000).is_ok());
    assert!(dur(4001).is_err());
    let cue = |c: f64| one(json!({ "op": "clear", "cue": c }));
    assert!(cue(0.0).is_ok());
    assert!(cue(1.0).is_ok());
    assert!(cue(1.01).is_err());
}

#[test]
fn expect_needs_a_frame_and_a_valid_frame_id() {
    let mut s = step("s1", json!([]));
    s["expect"] = json!({ "click": { "rect": [0.3, 0.3, 0.1, 0.1] } });
    assert!(rejected(validate_board(&script(json!([s.clone()])))).contains("frame anchor"));
    s["anchor"] = json!({ "type": "frame", "frameId": "frame_17" });
    assert!(validate_board(&script(json!([s.clone()]))).is_ok());
    s["anchor"] = json!({ "type": "frame", "frameId": "bad id!" });
    assert!(validate_board(&script(json!([s]))).is_err());
}

#[test]
fn clear_defaults_to_the_end_of_the_lesson() {
    let parsed = one(json!({ "op": "clear" })).unwrap();
    assert_eq!(parsed.steps[0].clear, ClearPolicy::End);
    let mut s = step("s1", json!([]));
    s["clear"] = json!("keep");
    let kept = validate_board(&script(json!([s]))).unwrap();
    assert_eq!(kept.steps[0].clear, ClearPolicy::Keep);
    assert!(matches!(parsed.steps[0].ops[0].kind, OpKind::Clear));
}
