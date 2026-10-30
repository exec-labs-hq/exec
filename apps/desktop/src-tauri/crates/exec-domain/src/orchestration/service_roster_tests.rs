//! A roster too big to list is a digest, and one state of it is read page by page.

use super::service_delegate_fixture::{delegation, role, Delegation, ROOT_CONVERSATION};
use crate::store::orchestration::{Status, StatusQuery};

const NOW: i64 = 1_700_000_000_000;

fn ask(d: &Delegation, conversation: &str, query: StatusQuery) -> Status {
    d.service
        .status(
            conversation,
            &StatusQuery {
                roster: true,
                ..query
            },
            NOW,
        )
        .unwrap()
}

#[test]
fn many_children_come_as_a_digest_and_a_narrowed_call_pages_through_one_state() {
    let d = delegation();
    d.sources.set(|s| s.machine_running_ceiling = 3);
    let items: Vec<_> = (0..30)
        .map(|n| role(&format!("r{n:02}"), "reviewer"))
        .collect();
    d.delegate(items).unwrap();

    let digest = ask(&d, ROOT_CONVERSATION, StatusQuery::default());
    assert!(digest.roster.is_empty(), "too many to list");
    let queued = digest
        .digest
        .iter()
        .find(|row| row.state == "queued")
        .unwrap();
    assert_eq!(queued.count, 30);
    assert_eq!(queued.sample.len(), 3);
    assert!(digest.omitted_roster_rows >= 30);

    let query = |page| StatusQuery {
        path: Some("/root".into()),
        state: Some("queued".into()),
        page,
        limit: Some(20),
        ..StatusQuery::default()
    };
    let first = ask(&d, ROOT_CONVERSATION, query(None));
    assert_eq!(first.roster.len(), 20);
    let next = ask(&d, ROOT_CONVERSATION, query(first.page.clone()));
    assert_eq!(next.roster.len(), 10, "the rest, in the same stable order");
    assert!(next.page.is_none());
    let mut all: Vec<_> = first
        .roster
        .iter()
        .chain(&next.roster)
        .map(|r| r.path.clone())
        .collect();
    let sorted = {
        let mut s = all.clone();
        s.sort();
        s
    };
    all.dedup();
    assert_eq!(all.len(), 30);
    assert_eq!(
        all, sorted,
        "oldest first, which is the order they were asked"
    );
    let too_many = d.service.status(
        ROOT_CONVERSATION,
        &StatusQuery {
            roster: true,
            limit: Some(51),
            path: Some("/root".into()),
            state: Some("queued".into()),
            ..StatusQuery::default()
        },
        NOW,
    );
    assert_eq!(too_many.unwrap_err().details["field"], "limit");
}
