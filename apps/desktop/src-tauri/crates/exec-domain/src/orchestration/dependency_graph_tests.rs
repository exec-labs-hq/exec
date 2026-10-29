use super::*;

fn node(name: &str, depends_on: &[&str]) -> Node {
    Node {
        name: name.into(),
        depends_on: depends_on.iter().map(|d| d.to_string()).collect(),
    }
}

fn none() -> BTreeSet<String> {
    BTreeSet::new()
}

fn code(result: Result<(), ServiceRefusal>) -> &'static str {
    result.unwrap_err().code
}

#[test]
fn independent_and_chained_items_are_fine() {
    let nodes = [node("a", &[]), node("b", &["a"]), node("c", &["a", "b"])];
    assert_eq!(check(&nodes, &none()), Ok(()));
}

#[test]
fn an_item_may_wait_on_an_earlier_call() {
    let existing: BTreeSet<String> = ["earlier".to_string()].into();
    assert_eq!(check(&[node("a", &["earlier"])], &existing), Ok(()));
}

#[test]
fn a_name_is_used_once_across_the_call_and_earlier_calls() {
    assert_eq!(
        code(check(&[node("a", &[]), node("a", &[])], &none())),
        "duplicate_name"
    );
    let existing: BTreeSet<String> = ["a".to_string()].into();
    assert_eq!(code(check(&[node("a", &[])], &existing)), "duplicate_name");
    let refusal = check(&[node("a", &[]), node("a", &[])], &none()).unwrap_err();
    assert_eq!(refusal.details["name"], "a");
    assert!(refusal.details["hint"]
        .as_str()
        .unwrap()
        .contains("name or key"));
}

#[test]
fn an_unknown_dependency_is_named() {
    let refusal = check(&[node("a", &["ghost"])], &none()).unwrap_err();
    assert_eq!(refusal.code, "unknown_dependency");
    assert_eq!(refusal.details["dependsOn"], "ghost");
}

#[test]
fn a_cycle_is_refused_whatever_its_length() {
    assert_eq!(code(check(&[node("a", &["a"])], &none())), "cycle");
    assert_eq!(
        code(check(&[node("a", &["b"]), node("b", &["a"])], &none())),
        "cycle"
    );
    let ring = [
        node("a", &["c"]),
        node("b", &["a"]),
        node("c", &["b"]),
        node("d", &[]),
    ];
    assert_eq!(code(check(&ring, &none())), "cycle");
}

#[test]
fn a_diamond_is_not_a_cycle() {
    let nodes = [
        node("a", &[]),
        node("b", &["a"]),
        node("c", &["a"]),
        node("d", &["b", "c"]),
    ];
    assert_eq!(check(&nodes, &none()), Ok(()));
}
