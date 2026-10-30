use super::address::AgentPath;
use super::authority::{authorize, Refusal, Request, Sender, Verdict};
use super::message::{Authority, MessageKind, Relation};

fn path(text: &str) -> AgentPath {
    AgentPath::parse(text).unwrap()
}

fn request<'a>(sender: Sender<'a>, recipient: &'a AgentPath, kind: MessageKind) -> Request<'a> {
    Request {
        sender,
        recipient,
        kind,
        interrupt: false,
        answers_permission_prompt: false,
    }
}

fn verdict(relation: Relation, authority: Authority) -> Result<Verdict, Refusal> {
    Ok(Verdict {
        relation,
        authority,
    })
}

#[test]
fn a_child_reports_to_its_parent_and_its_words_are_advice() {
    let (root, child) = (path("/root"), path("/root/a"));
    for kind in [
        MessageKind::Status,
        MessageKind::Question,
        MessageKind::Hint,
        MessageKind::Result,
    ] {
        assert_eq!(
            authorize(&request(Sender::Agent(&child), &root, kind)),
            verdict(Relation::Child, Authority::Advisory),
            "{kind:?}"
        );
    }
    for kind in [MessageKind::Directive, MessageKind::Answer] {
        assert_eq!(
            authorize(&request(Sender::Agent(&child), &root, kind)),
            Err(Refusal::NotAllowedKind),
            "a child cannot give {kind:?}"
        );
    }
}

#[test]
fn a_parent_orders_its_child_but_a_hint_stays_advice() {
    let (root, child) = (path("/root"), path("/root/a"));
    let ask = |kind| authorize(&request(Sender::Agent(&root), &child, kind));
    assert_eq!(
        ask(MessageKind::Directive),
        verdict(Relation::Parent, Authority::Directive)
    );
    assert_eq!(
        ask(MessageKind::Answer),
        verdict(Relation::Parent, Authority::Directive)
    );
    assert_eq!(
        ask(MessageKind::Hint),
        verdict(Relation::Parent, Authority::Advisory)
    );
    for kind in [
        MessageKind::Status,
        MessageKind::Question,
        MessageKind::Result,
    ] {
        assert_eq!(ask(kind), Err(Refusal::NotAllowedKind), "{kind:?}");
    }
}

#[test]
fn siblings_and_other_branches_cannot_talk() {
    let (a, b) = (path("/root/a"), path("/root/b"));
    let cousin = path("/root/b/x");
    let root = path("/root");
    let deep = path("/root/a/x");
    for (from, to) in [(&a, &b), (&a, &cousin), (&deep, &root)] {
        assert_eq!(
            authorize(&request(Sender::Agent(from), to, MessageKind::Hint)),
            Err(Refusal::NotRelated),
            "{from} -> {to}"
        );
    }
}

#[test]
fn an_agent_cannot_address_itself_or_anyone_below_a_direct_child() {
    let (root, a, deep) = (path("/root"), path("/root/a"), path("/root/a/x"));
    for (from, to) in [(&root, &deep), (&a, &a), (&root, &root)] {
        assert_eq!(
            authorize(&request(Sender::Agent(from), to, MessageKind::Directive)),
            Err(Refusal::InvalidRecipient),
            "{from} -> {to}"
        );
    }
}

#[test]
fn a_person_may_order_any_agent() {
    let leaf = path("/root/a/b/c");
    for kind in [
        MessageKind::Directive,
        MessageKind::Answer,
        MessageKind::Hint,
    ] {
        assert_eq!(
            authorize(&request(Sender::User, &leaf, kind)),
            verdict(Relation::User, Authority::Directive),
            "{kind:?}"
        );
    }
    assert_eq!(
        authorize(&request(Sender::User, &leaf, MessageKind::Result)),
        Err(Refusal::NotAllowedKind)
    );
}

#[test]
fn the_system_announces_and_never_orders() {
    let root = path("/root");
    for kind in [
        MessageKind::Status,
        MessageKind::Hint,
        MessageKind::Question,
    ] {
        assert_eq!(
            authorize(&request(Sender::System, &root, kind)),
            verdict(Relation::System, Authority::Advisory),
            "{kind:?}"
        );
    }
    assert_eq!(
        authorize(&request(Sender::System, &root, MessageKind::Directive)),
        Err(Refusal::NotAllowedKind)
    );
}

#[test]
fn only_a_directive_may_interrupt() {
    let (root, child) = (path("/root"), path("/root/a"));
    let interrupting = |kind| Request {
        interrupt: true,
        ..request(Sender::Agent(&root), &child, kind)
    };
    assert!(authorize(&interrupting(MessageKind::Directive)).is_ok());
    assert_eq!(
        authorize(&interrupting(MessageKind::Hint)),
        Err(Refusal::NotAllowedKind)
    );
}

#[test]
fn only_a_person_may_approve_a_permission_prompt() {
    let (root, child) = (path("/root"), path("/root/a"));
    let permission = |sender| Request {
        answers_permission_prompt: true,
        ..request(sender, &child, MessageKind::Answer)
    };
    assert_eq!(
        authorize(&permission(Sender::Agent(&root))),
        Err(Refusal::PersonOnly),
        "not even the parent"
    );
    assert!(authorize(&permission(Sender::User)).is_ok());
}

#[test]
fn every_refusal_has_a_distinct_wire_code() {
    let codes: Vec<_> = [
        Refusal::NotRelated,
        Refusal::InvalidRecipient,
        Refusal::NotAllowedKind,
        Refusal::PersonOnly,
    ]
    .map(Refusal::code)
    .into();
    assert_eq!(
        codes,
        [
            "not_related",
            "invalid_recipient",
            "not_allowed_kind",
            "person_only"
        ]
    );
}
