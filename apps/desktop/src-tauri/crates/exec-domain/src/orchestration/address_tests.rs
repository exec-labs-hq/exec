use super::address::{is_valid_name, AddressError, AgentPath, MAX_PATH_CHARS};
use super::message::Relation;

fn path(text: &str) -> AgentPath {
    AgentPath::parse(text).unwrap()
}

#[test]
fn the_grammar_accepts_root_and_up_to_four_segments() {
    for text in ["/root", "/root/a", "/root/api_map/scan", "/root/a/b/c/d"] {
        assert_eq!(path(text).as_str(), text);
    }
    assert_eq!(path("/root").depth(), 0);
    assert_eq!(path("/root/a/b/c/d").depth(), 4);
}

#[test]
fn the_grammar_refuses_everything_else() {
    let cases = [
        ("", AddressError::NotAPath),
        ("root", AddressError::NotAPath),
        ("/roots", AddressError::NotAPath),
        ("/rootx/a", AddressError::NotAPath),
        ("/root/", AddressError::BadName),
        ("/root//a", AddressError::BadName),
        ("/root/A", AddressError::BadName),
        ("/root/1a", AddressError::BadName),
        ("/root/_a", AddressError::BadName),
        ("/root/a-b", AddressError::BadName),
        ("/root/a b", AddressError::BadName),
        ("/root/\u{e9}", AddressError::BadName),
        ("/root/a/", AddressError::BadName),
        ("/root/a/b/c/d/e", AddressError::TooDeep),
    ];
    for (text, error) in cases {
        assert_eq!(AgentPath::parse(text), Err(error), "{text:?}");
    }
}

#[test]
fn a_name_is_one_letter_then_up_to_thirty_one_more() {
    assert!(is_valid_name("a"));
    assert!(is_valid_name(&format!("a{}", "9".repeat(31))));
    assert!(!is_valid_name(&format!("a{}", "9".repeat(32))));
    assert!(!is_valid_name(""));
}

#[test]
fn the_whole_path_is_bounded() {
    let name = format!("a{}", "b".repeat(30));
    let long = format!("/root/{name}/{name}/{name}/{name}");
    assert!(long.len() > MAX_PATH_CHARS);
    assert_eq!(AgentPath::parse(&long), Err(AddressError::TooLong));
    assert!(path("/root").child(&name).is_ok());
}

#[test]
fn parent_name_and_child_walk_the_tree() {
    let leaf = path("/root/a/b");
    assert_eq!(leaf.name(), Some("b"));
    assert_eq!(leaf.parent(), Some(path("/root/a")));
    assert_eq!(path("/root").name(), None);
    assert_eq!(path("/root").parent(), None);
    assert_eq!(path("/root").child("a"), Ok(path("/root/a")));
    assert_eq!(path("/root").child("A"), Err(AddressError::BadName));
    assert_eq!(path("/root/a/b/c/d").child("e"), Err(AddressError::TooDeep));
}

#[test]
fn ancestry_is_by_whole_segments() {
    assert!(path("/root").is_ancestor_of(&path("/root/a/b")));
    assert!(path("/root/a").is_ancestor_of(&path("/root/a/b")));
    assert!(!path("/root/a").is_ancestor_of(&path("/root/a")));
    assert!(!path("/root/a").is_ancestor_of(&path("/root/ab")));
    assert!(!path("/root/a/b").is_ancestor_of(&path("/root/a")));
}

#[test]
fn only_a_parent_and_its_direct_child_are_related() {
    let root = path("/root");
    let a = path("/root/a");
    let b = path("/root/b");
    let leaf = path("/root/a/x");
    assert_eq!(a.relation_to(&root), Some(Relation::Child));
    assert_eq!(root.relation_to(&a), Some(Relation::Parent));
    assert_eq!(a.relation_to(&b), None, "siblings");
    assert_eq!(leaf.relation_to(&root), None, "a grandchild");
    assert_eq!(root.relation_to(&leaf), None, "a grandparent");
    assert_eq!(a.relation_to(&a), None, "itself");
}
